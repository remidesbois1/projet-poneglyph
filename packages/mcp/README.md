# MCP Poneglyph

Deux serveurs [MCP](https://modelcontextprotocol.io) pour utiliser Poneglyph depuis un assistant (Claude, Cursor, etc.).

| Serveur | Compte | Usage |
| --- | --- | --- |
| `user` | Aucun | Lire et chercher les textes validés, voir les pages **floutées** |
| `admin` | Compte du site | Transcrire un chapitre : OCR, correction, ordre, cadres, soumission |

Ils sont séparés pour que le serveur public ne puisse rien divulguer : il n’a jamais de jeton et n’appelle que quelques routes publiques. Les pages originales et les brouillons lui sont inaccessibles. Avec `admin`, c’est toujours l’API qui vérifie les droits du compte.

## Installation

Node.js 22.14 ou plus récent. Depuis la racine du dépôt :

```bash
npm ci
node packages/mcp/bin/poneglyph-mcp.js login    # serveur admin seulement
node packages/mcp/bin/poneglyph-mcp.js models   # facultatif : télécharge les modèles à l’avance (650 Mo)
```

`login` demande l’e-mail et le mot de passe. Seule la session est enregistrée, hors du dépôt ; elle se renouvelle seule. `logout` la supprime.

Dans la configuration du client, avec le chemin complet du dépôt :

```json
{
  "mcpServers": {
    "poneglyph": {
      "command": "node",
      "args": ["/chemin/projet-poneglyph/packages/mcp/bin/poneglyph-mcp.js", "user"]
    },
    "poneglyph-admin": {
      "command": "node",
      "args": ["/chemin/projet-poneglyph/packages/mcp/bin/poneglyph-mcp.js", "admin"]
    }
  }
}
```

Avec Claude Code : `claude mcp add poneglyph-admin -- node /chemin/projet-poneglyph/packages/mcp/bin/poneglyph-mcp.js admin`.

## Transcrire un chapitre

Demander « transcris le prochain chapitre », ou utiliser le prompt `annotate_chapter`. L’assistant suit ces étapes :

1. `library_status` trouve le chapitre, `run_ocr` détecte et lit toutes ses bulles.
2. Pour chaque page : `open_page` montre l’image et les lectures, `inspect_areas` agrandit les doutes, `save_page` enregistre toutes les bulles dans l’ordre.
3. `review_sheet` et `check_pages` servent à la relecture, `edit_bubbles` aux corrections.
4. `submit_pages` envoie les pages en validation.

`save_page` refuse d’écrire tant qu’une bulle détectée ou enregistrée n’est ni gardée ni écartée, ou qu’un désaccord entre les deux modèles n’est pas tranché. L’appeler deux fois ne crée pas de doublon.

Les règles d’écriture sont dans [`conventions.md`](conventions.md). Le serveur les donne à chaque assistant : modifier ce fichier suffit pour changer sa façon de transcrire.

### OCR

Les modèles sont ceux du site (ReaderNet, Indra et Falcon), exécutés sur le processeur de la machine : ni navigateur ni carte graphique. Compter 2 à 5 secondes par page.

En plus des bulles détectées, `open_page` liste des bulles **peut-être oubliées** (`p1`, `p2`…), trouvées de trois façons : page agrandie morceau par morceau, bulles noires, détections faibles. Les textes écrits à la main hors des bulles, et quelques bruitages collés au bord de leur bulle, restent invisibles pour tous les modèles : il faut regarder l’image.

## Outils

### Serveur `user`

| Outil | Rôle |
| --- | --- |
| `list_chapters` | Tomes et chapitres |
| `read_chapter` | Texte validé d’un chapitre, dans l’ordre de lecture |
| `search` | Recherche par mots ou par sens |
| `list_characters` | Personnages de la série |
| `view_page` | Page floutée hors des bulles |

### Serveur `admin`

| Outil | Rôle |
| --- | --- |
| `library_status`, `chapter_status` | Avancement de la série et d’un chapitre |
| `run_ocr` | Détection, ordre et lecture ; n’enregistre rien sur le site |
| `open_page`, `inspect_areas`, `review_sheet` | Voir une page, des détails agrandis, plusieurs pages relues |
| `save_page` | Enregistrer toutes les bulles d’une page |
| `edit_bubbles` | Modifier, ajouter, supprimer, réordonner |
| `check_pages`, `submit_pages` | Contrôler, puis envoyer en validation |
| `chapter_report` | Bilan du chapitre : ajouts, désaccords, score des modèles |
| `pending_pages`, `review_pages` | Pages à valider ; approuver les **publie** |
| `bubble_history` | Modifications d’une bulle |
| `save_page_description` | Description d’une page |
| `create_volume`, `import_chapter`, `import_status` | Ajouter un tome, importer un chapitre |
| `read_chapter`, `search`, `list_characters` | Comme sur le serveur `user` |

## Réglages

| Variable | Effet | Par défaut |
| --- | --- | --- |
| `PONEGLYPH_API_URL` | API à utiliser | `https://api.poneglyph.fr` |
| `PONEGLYPH_SERIES` | Série choisie quand la demande n’en précise pas | La seule série du site |
| `PONEGLYPH_MCP_HOME` | Dossier de la session, des brouillons et des modèles | Dossiers de l’utilisateur |
| `PONEGLYPH_SUPABASE_URL`, `PONEGLYPH_SUPABASE_ANON_KEY` | Renouvellement de la session | Lus dans `frontend/.env` |

Sans les deux réglages Supabase, la session expire au bout d’une heure. Ce sont les valeurs publiques du site : ne jamais mettre la clé `service_role`.

## Serveur `user` en HTTP

```bash
node packages/mcp/bin/poneglyph-mcp.js user --http 8787
```

L’adresse à donner au client est `http://127.0.0.1:8787/mcp`. Pour l’ouvrir à d’autres machines, ajouter `--host 0.0.0.0` et le placer derrière un proxy HTTPS avec une limite de requêtes : le serveur n’en a pas. Le serveur `admin` refuse le mode HTTP, car il agit avec votre compte.

## Tests

```bash
npm test --workspace=@poneglyph/mcp
```

Ils utilisent un faux site, sans réseau ni modèle, qui contrôle les requêtes avec les schémas de l’API.
