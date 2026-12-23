# Reconstruire les descriptions avec Astra

Cette opération, réservée aux administrateurs, remplace la description et les vecteurs de recherche de toutes les pages d’une série. Elle utilise GPT-6 Astra (`gpt-6-astra`, raisonnement `high`) avec le compte ChatGPT connecté dans l’application de bureau.

## Avant de commencer

- La migration `backend/sql/2026-10-01_astra_semantic_rebuild.sql` est appliquée. Une base qui avait reçu une première version de ce fichier a aussi besoin de `2026-10-01_astra_rebuild_voyage_gemini.sql` ; une nouvelle installation n’en a pas besoin.
- L’API a une clé `VOYAGE_API_KEY`. Pour Gemini, elle a `GOOGLE_API_KEY`, ou l’administrateur a enregistré sa propre clé dans son profil.
- L’application de bureau est installée et connectée à ChatGPT. Aucune clé API OpenAI n’est nécessaire.

## Lancer

1. Dans l’application de bureau, ouvrir l’administration de la série, puis la gestion des modèles.
2. Se connecter à ChatGPT si besoin.
3. Choisir 2 ou 3 pages à la fois (3 par défaut).
4. Cliquer sur **Refaire descriptions + embeddings avec Astra** et lire la confirmation : elle indique le nombre de pages et le quota utilisé.

Au premier passage, toutes les pages sont traitées, même celles qui ont déjà une description. L’ancienne description reste en ligne jusqu’à l’enregistrement de la nouvelle.

## Ce qui se passe pour chaque page

1. L’image originale est lue dans le bucket privé. Un fichier AVIF est converti en PNG sans perte ; l’original stocké ne change pas.
2. Astra écrit la description, puis l’application en contrôle le format.
3. L’API calcule les vecteurs Voyage et Gemini à partir de la description, de l’arc, des personnages et des dialogues validés. Gemini reçoit aussi l’image.
4. Une seule écriture enregistre la description, les deux vecteurs et leur origine. Elle efface l’ancien vecteur F2LLM.

## Arrêter et reprendre

**Arrêter** ne lance plus de nouvelle page et laisse finir celles en cours. Le même bouton reprend ensuite les pages restantes. Une description obtenue avant un échec d’embedding est gardée dans le navigateur, donc Astra n’est pas appelé une seconde fois.

## En cas de problème

| Message ou symptôme | Cause | Action |
| --- | --- | --- |
| Quota ChatGPT atteint | Limite du compte | Attendre, puis relancer |
| Session expirée | Le renouvellement automatique a échoué | Se reconnecter, puis relancer |
| Accès refusé (403) | Le compte n’est pas administrateur | Changer de compte |
| Service Supabase indisponible | Panne temporaire | Relancer plus tard, sans se reconnecter |
| Échec Gemini | Clé du serveur refusée ou à court de quota | Enregistrer une clé Gemini personnelle dans le profil. L’application réessaie une fois avec elle et indique les pages concernées |

La clé Gemini personnelle est envoyée uniquement aux routes de reconstruction, dans un en-tête. Elle n’est enregistrée ni en base ni dans les journaux.

## Changer le prompt

Le prompt `page_description` se modifie dans l’administration. `{{series_title}}` y est remplacé par le titre de la série. Pour que les pages déjà traitées soient reprises, augmenter `DESCRIPTION_PROMPT_VERSION` dans `packages/shared/src/page-description.js` : toutes les pages seront alors à refaire, avec le quota correspondant.
