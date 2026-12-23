# Frontend

Site Next.js (App Router, JavaScript) et shell Tauri de l’application de bureau. L’installation et les variables sont décrites dans le [README principal](../README.md).

## Commandes

À lancer depuis la racine du dépôt :

```bash
npm run dev:web                      # http://localhost:3000
npm test --workspace=frontend
npm run lint
npm run typecheck
npm run build --workspace=frontend
```

`dev` et `build` copient d’abord les fichiers d’ONNX Runtime dans `public/onnx/`. Ce dossier est généré et ignoré par git.

## Organisation

| Dossier | Contenu |
| --- | --- |
| `src/app/` | Pages et routes serveur. `[mangaSlug]/(authenticated)/` demande une session |
| `src/app/api/` | Relais DeepSeek et Mistral, modèle de tri des pages |
| `src/components/` | Composants ; `ui/` contient les éléments de base |
| `src/context/`, `src/hooks/` | Session, série courante, workers, logique de l’éditeur |
| `src/lib/` | Client de l’API, moteurs OCR, logique sans React |
| `src/workers/` | Modèles exécutés hors du fil principal |
| `src-tauri/` | Application de bureau, en Rust |

Les tests sont à côté du code, en `*.test.js` ou `*.test.jsx`.

## Modèles dans le navigateur

| Worker | Usage |
| --- | --- |
| `detection.worker.js` | Cases, bulles et ordre de lecture (ReaderNet) |
| `indra.worker.js` | OCR par défaut, en WASM |
| `ocr.worker.js` | PP-OCRv6 |
| Workers Surya, Falcon et LightOnOCR 3 | OCR en WebGPU |
| `f2llm.worker.js` | Vecteur de la requête pour la recherche locale |

Les modèles viennent de Hugging Face, à la révision indiquée dans `packages/shared/src/model-registry.json`. Pour essayer une version locale, utiliser les variables `NEXT_PUBLIC_*_MODEL_BASE` de [`.env.example`](.env.example).

## Application de bureau

```bash
npm run tauri dev --workspace=frontend
```

L’application affiche le site et lance le serveur OCR de [`desktop_backend/`](../desktop_backend/README.md). Pour qu’elle utilise le frontend local, l’API locale et le frontend doivent déjà tourner.
