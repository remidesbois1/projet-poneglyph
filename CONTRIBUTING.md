# Contribuer

## Préparer l’environnement

Suivre la section « Développement local » du [README](README.md). Une seule installation suffit, à la racine : `npm ci`. Ne pas lancer `npm ci` dans `frontend/` ou `backend/`, car cela supprime les dépendances de l’autre.

N’utilisez jamais la base de production pour développer. Une API locale reliée à une base partagée peut prendre en charge de vrais imports ; `CHAPTER_IMPORT_WORKER_ENABLED=false` l’empêche.

## Avant de proposer une modification

```bash
npm test
npm run lint
npm run typecheck
npm run registry:check
```

La CI lance les mêmes contrôles, le build du site et les tests Python. Un changement de comportement est accompagné d’un test qui échouerait sans lui. Pour un seul fichier :

```bash
cd backend && node --import ./test/helpers/testEnv.js --test test/publicV2.test.js
cd frontend && npx vitest run src/lib/modelRegistry.test.js
```

## Règles du dépôt

- **Langue.** Interface et documentation du projet en français. Code, commentaires, contrat OpenAPI et fiches Hugging Face en anglais.
- **Types.** Le code est en JavaScript. Ajouter `// @ts-check` en tête d’un fichier de `packages/shared/src/` ou de `frontend/src/lib/` le fait vérifier par `npm run typecheck`.
- **Accès aux données.** Le frontend utilise Supabase pour l’authentification uniquement. Le reste passe par l’API.
- **Modèles.** Changer un résultat ou une révision dans `packages/shared/src/model-registry.json`, puis lancer `npm run registry`. `npm run registry:verify` compare le registre aux fichiers publiés sur Hugging Face.
- **Migrations.** Voir [`documentation/database.md`](documentation/database.md). Une migration appliquée n’est plus modifiée.
- **Données protégées.** Aucune page de manga, aucun jeu de données et aucun poids de modèle dans git ou dans une image Docker. Les jeux de données sont montés en volume.
- **Secrets.** Aucune clé dans le dépôt, les tests, les journaux ou les captures d’écran.

## Commits

Une phrase en anglais, à l’impératif, qui dit ce que le commit change : `Reject expired sessions before reading the page`. Pas de préfixe de type. Un commit contient une seule modification et ses tests. Le corps du message explique la raison quand elle n’est pas évidente.

## Failles de sécurité

Ne pas ouvrir de ticket public. Voir [`.github/SECURITY.md`](.github/SECURITY.md).
