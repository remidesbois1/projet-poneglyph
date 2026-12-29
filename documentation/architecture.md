# Architecture

## Services

```text
Navigateur ──► Cloudflare ──► proxy Coolify ──┬──► frontend Next.js (port 3000)
Application Tauri (charge le même site)       └──► API Express (port 3001)
      │                                                  │
      └──► serveur OCR local (FastAPI)                   ├──► Supabase : PostgreSQL, Auth
                                                         ├──► Cloudflare R2 : pages privées, couvertures publiques
                                                         └──► Voyage AI et Google : embeddings et classement
```

| Élément | Rôle | Point d’entrée |
| --- | --- | --- |
| `frontend/` | Site, éditeur d’annotation, modèles exécutés dans le navigateur | `src/app/` |
| `backend/` | API de l’application, API publique, imports | `src/index.js` (processus), `src/app.js` (routes) |
| `packages/shared/` | Limites d’entrée, prompts, registre des modèles, règles des lots OCR | `src/index.js` |
| `packages/mcp/` | Serveurs MCP lancés sur la machine de l’utilisateur ; ils passent par l’API | `bin/poneglyph-mcp.js` |
| `frontend/src-tauri/` | Shell de bureau : lancement du serveur OCR, session ChatGPT | `src/main.rs` |
| `desktop_backend/` | OCR local sur carte graphique | `local_ocr_server.py` |
| `docker_scripts/` | Entraînement, évaluation, export et publication des modèles | un README par pipeline |

## Données

```text
mangas ─► tomes ─► chapitres ─► pages ─► bulles
```

Une page porte l’adresse de son image (`r2://…`), sa description et ses vecteurs. Une bulle porte sa zone, son texte et sa place dans l’ordre de lecture. Le schéma et les migrations sont décrits dans [`database.md`](database.md).

### Rôles

| Rôle | Droits |
| --- | --- |
| `User` | Propose des bulles et modifie les siennes tant que la page n’est pas soumise. |
| `Modo` | Valide ou refuse les bulles et les pages, enregistre les descriptions. |
| `Admin` | Tous les droits : imports, séries, réglages d’IA, lots OCR, correction d’une page déjà validée. |

Le rôle est dans `profiles`. L’affichage du site s’en sert pour masquer des boutons, mais seule la vérification de l’API et des fonctions PostgreSQL protège les données.

### Cycle de vie

```text
Page   not_started ─► in_progress ─► pending_review ─► completed
                          ▲                │
                          └──── refus ─────┘

Bulle  Proposé ─► Validé
              └─► Rejeté
```

- La première bulle fait passer la page à `in_progress`.
- Le contributeur soumet la page ; elle passe à `pending_review` et n’est plus modifiable par lui.
- L’approbation d’une page valide aussi ses bulles encore proposées. Le refus la renvoie à `in_progress`, avec un commentaire.
- Seules les bulles `Validé` sont publiques, cherchables et envoyées aux modèles d’embedding.

## Frontières de confiance

- **Navigateur et Supabase.** Le frontend parle à Supabase directement pour l’authentification uniquement. Toute autre lecture ou écriture passe par l’API ; ne pas ajouter de nouvel accès direct à une table.
- **API et Supabase.** L’API utilise la clé `service_role`, qui ignore les règles RLS. Chaque route vérifie donc elle-même la session et le rôle.
- **Images.** Les originaux sont dans un bucket privé. Le public reçoit une version floutée hors des bulles.
- **Clés d’IA personnelles.** Elles restent dans le navigateur. Les relais DeepSeek et Mistral du site les transmettent sans les conserver.
- **Serveurs MCP.** Le serveur public n’a pas de jeton et n’appelle que des routes publiques. Le serveur d’annotation agit avec la session d’un compte, gardée hors du dépôt ; l’API vérifie ses droits comme pour le site.
- **Application de bureau.** La page distante n’accède qu’aux commandes Tauri autorisées. Les modèles sont vérifiés par taille et SHA-256 avant chargement.

## Modèles

Le [registre](../packages/shared/src/model-registry.json) contient, pour chaque modèle, le dépôt, la révision, la licence, le statut et le benchmark. `artifact.revision` est la révision mesurée. Quand le navigateur exécute une autre révision, elle figure dans `batch.executions[].artifactRevision` ou `browser.revision`, et les documents générés l’affichent.

| Statut | Sens | Sortie |
| --- | --- | --- |
| `default` | Choisi sans action de l’utilisateur | Remplacé quand un autre modèle fait mieux sur le même jeu de test |
| `alternative` | Proposé dans l’interface | Retiré s’il est moins bon, plus lourd et sans usage propre |
| `experimental` | Proposé, sans résultat indépendant publié | Mesuré sur un test réservé, sinon retiré |
| `retired` | Plus proposé, gardé pour relire d’anciens lots | Supprimé quand aucun lot n’y fait référence |

L’application de bureau garde un manifeste séparé, `desktop_backend/model_registry.json`, avec les empreintes de chaque fichier. Un test vérifie que ses dépôts et révisions sont ceux du registre.

Les prompts sont dans `packages/shared/src/llm-prompts.json` et peuvent être remplacés depuis l’administration. `{{series_title}}` y est remplacé par le titre de la série.
