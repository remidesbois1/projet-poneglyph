# Projet Poneglyph

Poneglyph est un projet de recherche et d’ingénierie consacré à l’indexation de mangas à l’échelle de la page et de la bulle. Le dépôt réunit l’application web, l’API, l’application de bureau et les pipelines nécessaires pour détecter les cases et les bulles, reconstruire l’ordre de lecture, transcrire le texte, valider les annotations et interroger le corpus.

L’instance publique sert de démonstration technique. Les images qui y sont accessibles sont fortement floutées en dehors des zones de texte ; l’interface n’est pas conçue pour remplacer la consultation de l’œuvre originale.

[Application](https://poneglyph.fr) · [Sandbox OCR](https://poneglyph.fr/sandbox) · [Contrat de l’API v2](https://api.poneglyph.fr/openapi.json) · [Confidentialité](https://poneglyph.fr/confidentialite)

## Périmètre

Poneglyph prend en charge les opérations suivantes :

- organisation des contenus par série, volume, chapitre, page et bulle ;
- import de chapitres, annotation, validation, modération et reprise des traitements interrompus ;
- détection des cases et des bulles, puis reconstruction de leur ordre de lecture ;
- OCR dans le navigateur, sur une machine locale ou au moyen de services distants configurables ;
- recherche textuelle, sémantique et par correspondance OCR d’une image ;
- exposition en lecture seule des données validées par une API publique ;
- export des jeux de données, entraînement, évaluation et publication versionnée des modèles.

Le logiciel peut gérer plusieurs séries. Les résultats publiés dans ce README portent toutefois uniquement sur les jeux de test et les protocoles indiqués dans le registre des modèles ; ils ne permettent pas d’extrapoler les performances à d’autres corpus ou mises en page.

## Architecture

| Répertoire | Responsabilité | Technologies principales |
| --- | --- | --- |
| `frontend/` | Interface web, recherche, annotation et inférence dans le navigateur | Next.js, React, Supabase, ONNX Runtime Web |
| `backend/` | API applicative et publique, imports, stockage, recherche et modération | Node.js, Express, Supabase, PostgreSQL, stockage objet R2 compatible S3 |
| `frontend/src-tauri/` | Application Windows et séparation entre l’interface distante et les commandes locales | Tauri 2, Rust |
| `desktop_backend/` | Serveur OCR local lancé et supervisé par Tauri | FastAPI, PyTorch, Transformers |
| `docker_scripts/` | Export des données, entraînement, évaluation et publication des modèles | Python, Docker |
| `packages/shared/` | Registre des modèles, prompts, limites communes et règles des lots OCR | JSON, Node.js |
| `packages/mcp/` | Serveurs MCP : lecture publique et transcription des chapitres par un assistant | Node.js, ONNX Runtime |
| `scripts/` | Génération et contrôle du registre, outils d’annotation | Node.js, Python |
| `documentation/` | Architecture, exploitation, protocoles, expériences et résultats générés | Markdown |

### Structure du projet

```
projet-poneglyph/
├── backend/                    # API Node.js / Express
├── desktop_backend/            # Backend Python OCR local (FastAPI)
├── docker_scripts/             # Scripts MLOps (fine-tuning)
├── documentation/              # Documentation technique
├── frontend/                   # Interface web Next.js et shell Tauri v2
├── packages/mcp/               # Serveurs MCP (lecture publique, transcription)
├── packages/shared/            # Registre des modèles, prompts et limites communes
├── scripts/                    # Registre et outils d'annotation
└── README.md
```

Les services, les données, les rôles et les frontières de confiance sont décrits dans [`documentation/architecture.md`](documentation/architecture.md).

La chaîne de traitement principale est la suivante :

```text
page
  -> détection des cases et des bulles
  -> reconstruction de l’ordre de lecture
  -> transcription OCR
  -> correction ou validation humaine
  -> indexation textuelle et vectorielle
  -> recherche et API
```

### Exécution des modèles

| Modèle | Usage | Lieu d’exécution | Clé ou compte nécessaire |
| --- | --- | --- | --- |
| ReaderNet | Cases, bulles et ordre de lecture | Navigateur | Aucun |
| Indra OCR, **par défaut** | Bulle, recherche par image | Navigateur (WASM, 6 Mo) | Aucun |
| PP-OCRv6 | Bulle | Navigateur (WebGPU ou WASM) | Aucun |
| LightOnOCR 3, Surya OCR 2, Falcon OCR | Bulle | Navigateur (WebGPU) | Aucun |
| LightOnOCR 3 BBox | Page entière | Navigateur (WebGPU) | Aucun |
| LightOnOCR 2, Surya OCR 2 | Bulle et page entière | Application de bureau | Aucun |
| GPT-5.6 Luna, GPT-6 Astra | OCR de page, descriptions | OpenAI, depuis l’application de bureau | Compte ChatGPT de l’utilisateur |
| Gemini | OCR et descriptions | Google | Clé Google de l’utilisateur |
| DeepSeek, GLM 5.3 | OCR de page | DeepSeek, Mistral | Clé de l’utilisateur |
| Voyage AI, Gemini | Recherche sémantique | Fournisseurs, depuis l’API | Clés du serveur |

Avec une clé ou un compte personnel, l’image est envoyée au fournisseur choisi, qui facture directement l’utilisateur. Les autres modèles d’OCR ne transmettent pas l’image.

Dans l’éditeur d’annotation, l’OCR de la page part toujours de la détection YOLO, qui fixe les bulles et leur ordre de lecture. Les modèles « bulles » lisent chaque bulle détectée ; les modèles « page entière » lisent la page et leurs boîtes sont ralliées aux bulles YOLO, les boîtes sans correspondance étant ignorées. Chaque bulle est ensuite validée avec toutes ses propositions. Une bulle tracée à la main n’utilise que les modèles « bulles ».

## Recherche

| Mode | Fonctionnement |
| --- | --- |
| Textuel | Recherche dans les bulles validées et leurs métadonnées. |
| Sémantique | Recherche vectorielle au niveau de la page, avec fusion des résultats Voyage AI et Gemini. Un mode local expérimental, [F2LLM](documentation/recherche-f2llm.md), calcule la requête dans le navigateur. |
| Image | OCR de l’image fournie, sélection de pages candidates, puis classement selon le texte reconnu et sa disposition. |

## Benchmarks publiés

Les valeurs ci-dessous sont générées depuis `packages/shared/src/model-registry.json`. Chaque résultat est rattaché à une révision de modèle, un jeu de données, un split, une date et un protocole. Deux valeurs ne doivent être comparées que lorsqu’elles décrivent la même tâche dans des conditions compatibles.

<details>
<summary>Afficher les résultats publiés</summary>

<!-- model-registry:start -->
> Tableau généré depuis `packages/shared/src/model-registry.json` (registre v1, 2026-12-23). Les protocoles complets sont publiés dans [la fiche de provenance](documentation/generated/model-benchmarks.md).

| Modèle | Résultat publié | Dataset et split | Date et échantillons | Matériel | Version et preuve |
|---|---|---|---|---|---|
| LightOnOCR 3 Poneglyph · WebGPU | CER WebGPU 0,394 % · WER WebGPU 1,410 % · Exact match WebGPU 92,25 % | Poneglyph frozen Surya single-bubble crops — test held out by page, previously evaluated for Surya and native LightOnOCR-3 | 2026-10-13 · 1 612 bulles | NVIDIA GeForce RTX 5090 32 GB / Chromium WebGPU (Blackwell) | [dd066c12c4dc](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/tree/dd066c12c4dcc990d71ebc78136e9c7c21c36522) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/blob/dd066c12c4dcc990d71ebc78136e9c7c21c36522/onnx/webgpu_metrics.json) |
| Indra OCR Poneglyph Bubble | CER 0,693 % · Exact match 88,53 % | Poneglyph validated reference bubble crops, same 1,221-bubble test as PP-OCRv6 Bubble Line — historical test held out by page, previously evaluated and inspected | 2026-11-05 · 1 221 bulles | CPU, onnxruntime-node 1.24.3 running the browser implementation (frontend/src/lib/indraOcr.js) | [fea60b579397](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/tree/fea60b5793979c05b483dd53e6536b920db6a17a) · [source](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/blob/fea60b5793979c05b483dd53e6536b920db6a17a/metrics/evaluation_20261105.json) |
| PP-OCRv6 Bubble Line | CER 0,904 % · Exact match 85,01 % | Poneglyph validated reference bubble crops reconstructed from production-detected text lines — historical test held out by page, previously evaluated and inspected | 2026-11-03 · 1 221 bulles | NVIDIA GeForce RTX 4090 24 GB, native PyTorch 2.8.0 CUDA FP32 | [a6dddec384c7](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/tree/a6dddec384c76a1ac3c2125f92403e775a3929d7) · [source](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/blob/a6dddec384c76a1ac3c2125f92403e775a3929d7/metrics/retraining_20261103.json) |
| LightOnOCR Poneglyph | CER 0,329 % · WER 1,200 % · Exact match 93,00 % | Poneglyph validated single-bubble crops — test held-out by page | 2026-07-31 · 1 128 bulles | Not recorded in the pinned artifact | [3d5181ce138e](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/tree/3d5181ce138e7d92132a741f1e54c3a9e602e129) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/blob/3d5181ce138e7d92132a741f1e54c3a9e602e129/benchmark_test.json) |
| Surya OCR 2 Poneglyph | CER 0,465 % · WER 1,823 % · Exact match 91,19 % · Token limit 0,00 % | Poneglyph validated single-bubble crops — test held-out by page | 2026-10-30 · 1 691 bulles | NVIDIA RTX 5090 32 GB | [24a589633c9c](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/tree/24a589633c9c4b57663bfc019b132f11b45f9eb8) · [source](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/blob/24a589633c9c4b57663bfc019b132f11b45f9eb8/benchmark_test.json) |
| Surya OCR 2 Poneglyph BBox | CER 1,49 % · WER 3,44 % · Mean IoU 92,36 % · Detection rate 98,38 % · F1@IoU 0.5 98,36 % · F1@IoU 0.75 96,67 % · Combined score 97,220 % · Avg inference 2,75 s | Poneglyph validated full pages with text-zone bounding boxes — test held-out by page | 2026-09-09 · 166 pages | NVIDIA GeForce RTX 5090 32 GB | [671cfe636722](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/tree/671cfe63672286ccfe629079a8d57f7ed967f3d5) · [source](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/blob/671cfe63672286ccfe629079a8d57f7ed967f3d5/benchmark_surya_bbox.json) |
| LightOnOCR 2 Poneglyph BBox | Page CER 5,61 % · Global mean IoU 65,00 % · F1@IoU 0.3 91,29 % · F1@IoU 0.5 79,62 % · F1@IoU 0.75 41,75 % · Exact bubble text 90,63 % · Bubble-text CER 1,15 % · Corrected combined score 82,571 % · Avg inference 6,18 s | Poneglyph validated full pages with text-zone bounding boxes — test held-out by page | 2026-09-09 · 221 pages | NVIDIA GeForce RTX 5090 32 GB | [fb35b7f4f99b](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/tree/fb35b7f4f99b282d5c2867d5cf23e66df0d03925) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/blob/fb35b7f4f99b282d5c2867d5cf23e66df0d03925/benchmark_lighton_bbox_corrected.json) |
| ReaderNet Panel Detector | mAP50 99,44 % · mAP50-95 98,39 % | Poneglyph weighted polygon panel dataset — validation held out by page, also used to select the checkpoint; no independent test | 2026-08-21 · 51 pages | NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb | [0f3cc90737d9](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/0f3cc90737d90d8c3810b7397c923a2fc7be24e9) · [source](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/panel_detector_metrics.json) |
| Poneglyph ReaderNet | Exact panel 95,65 % · Bubble position accuracy 96,62 % · Bubble assignment accuracy 100,00 % | Poneglyph polygon panels with bubbles from the shared YOLO26n detector — validation held out by page (51 pages), also used to select the ordering model; no independent test | 2026-08-27 · 138 cases | CPU offline ONNX scoring | [0f3cc90737d9](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/0f3cc90737d90d8c3810b7397c923a2fc7be24e9) · [source](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/shared_detector_comparison.json) |
| LightOnOCR 3 Poneglyph BBox | Native CER 1,07 % · Native WER 2,22 % · Exact bubble text 90,22 % · Exact page text 40,21 % · F1@IoU 0.5 98,75 % | Poneglyph validated full pages with text-zone bounding boxes — frozen test, previously evaluated and inspected | 2026-10-12 · 189 pages | NVIDIA GeForce RTX 5090 32 GB | [41570a243115](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/tree/41570a243115f8ed723c8fc8b761a5aa7735aa03) · servie : [b3ae1dac8ae4](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/tree/b3ae1dac8ae48a0f43a7b78dcc7aa8d48b97a63d) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/blob/41570a243115f8ed723c8fc8b761a5aa7735aa03/benchmark_native.json) |
| ReaderNet Bubble Detector | Matched bubbles 1217 · Unmatched predictions 9 | Poneglyph historical page-level split, annotated bubbles on full pages — historical test held out by page (129 pages), previously evaluated and inspected | 2026-11-03 · 1 221 bulles | CPU, ONNX Runtime Node 1.24.3 running the production worker functions | [0f3cc90737d9](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/0f3cc90737d90d8c3810b7397c923a2fc7be24e9) · [source](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/retraining_20261103.json) |
| Poneglyph MobileNetV3 · type de page | Macro F1 94,26 % · Accuracy 97,15 % | pagetype_v2, 129 volumes (One Piece T01-T100 and 29 volumes from other series) — test held out by volume (15 volumes) | 2026-12-21 · 2 985 pages | Not recorded in the pinned artifact | [1e6411cb32d9](https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier/tree/1e6411cb32d924617c717c5ee0206ae32d8c928a) · [source](https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier/blob/1e6411cb32d924617c717c5ee0206ae32d8c928a/metrics.json) |
<!-- model-registry:end -->

</details>

Le détail des protocoles et des artefacts est disponible dans [`documentation/generated/model-benchmarks.md`](documentation/generated/model-benchmarks.md). Le tableau ne doit pas être modifié manuellement.

## API publique

API Publique recommandée : `https://api.poneglyph.fr/v2`. Elle fournit un accès en lecture seule aux pages et aux bulles validées, dans le contexte explicite d’une série.

| Version | Statut | Base URL / Contrat |
| --- | --- | --- |
| **v2** | Stable, recommandée | `https://api.poneglyph.fr/v2` |
| **v1** | Dépréciée | Conservée pour compatibilité |

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/v2/series` | Séries publiées et leur identifiant (`slug`). |
| `GET` | `/v2/series/{seriesSlug}/volumes` | Volumes d’une série. |
| `GET` | `/v2/series/{seriesSlug}/volumes/{volumeNumber}/chapters` | Chapitres d’un volume. |
| `GET` | `/v2/series/{seriesSlug}/chapters/{chapterNumber}/pages/{pageNumber}` | Page et bulles validées d’un chapitre. |

```bash
curl https://api.poneglyph.fr/v2/series
curl https://api.poneglyph.fr/v2/series/one-piece/chapters/1/pages/3
```

Aucune clé n’est nécessaire. La limite est de 500 requêtes par 15 minutes et par adresse IP. Les listes utilisent `page` et `page_size`. Les liens et `image_url` sont relatifs à `https://api.poneglyph.fr`. Le [contrat OpenAPI 3.1](https://api.poneglyph.fr/openapi.json) constitue la référence pour les paramètres, les schémas de réponse et les erreurs. Sa cohérence avec les routes publiques est vérifiée en intégration continue.

La version `v1` est conservée pour compatibilité, mais elle est dépréciée et ne doit pas être utilisée pour une nouvelle intégration. Les images renvoyées publiquement sont fortement floutées hors des zones de bulles de texte.

## Développement local

### Prérequis

- Node.js 22.14 ou une version ultérieure, avec npm ;
- un projet Supabase, préparé en suivant [`documentation/database.md`](documentation/database.md) ;
- Python 3.10 ou une version ultérieure pour l’OCR local ;
- Rust pour l’application Tauri ;
- Windows et les outils nécessaires à NSIS pour produire l’installateur.

Le frontend et l’API peuvent être lancés sans compiler l’application de bureau. Les fonctions de stockage d’images nécessitent également un stockage objet compatible S3 ; la configuration de production utilise des buckets R2 séparés pour les pages privées et les ressources publiques.

### Installation

```bash
git clone https://github.com/remidesbois1/projet-poneglyph.git
cd projet-poneglyph
npm ci
```

Une seule installation, à la racine, suffit pour le frontend et l’API. Relancer `npm ci` dans un sous-dossier supprimerait les dépendances de l’autre.

### Configuration

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Renseigner les valeurs indiquées comme obligatoires dans [`backend/.env.example`](backend/.env.example) et [`frontend/.env.example`](frontend/.env.example). Les clés R2 sont nécessaires pour les images, `VOYAGE_API_KEY` et `GOOGLE_API_KEY` pour la recherche sémantique.

Si l’API locale utilise une base partagée, ajouter `CHAPTER_IMPORT_WORKER_ENABLED=false` : sinon, elle peut prendre en charge des imports réels.

### Démarrage

Dans deux terminaux, depuis la racine :

```bash
npm run dev:api
```

```bash
npm run dev:web
```

L’interface est alors disponible sur `http://localhost:3000` et l’API sur `http://localhost:3001`.

### Application de bureau

L’installation de Python, de PyTorch avec ou sans CUDA et des noyaux d’accélération est décrite dans [`desktop_backend/README.md`](desktop_backend/README.md). Sans ces noyaux, l’OCR fonctionne avec le moteur standard, plus lent.

Pour utiliser le frontend local dans l’application, lancer d’abord l’API et le frontend, puis :

```bash
npm run tauri dev --workspace=frontend
```

La fenêtre « Accès aux services IA » propose une connexion ChatGPT pour l’OCR de page. Le shell Rust gère cette session ; les jetons restent en mémoire et sont perdus à la fermeture.

Sous Windows, l’installateur NSIS se construit depuis la racine avec :

```powershell
.\build_desktop.ps1
```

La version de l’application est celle de `frontend/src-tauri/Cargo.toml`. L’option `-PyInstaller` ajoute un backend Python autonome, et la construction échoue s’il ne répond pas. Sans cette option, l’application utilise l’interpréteur Python disponible sur la machine. Voir [`documentation/desktop.md`](documentation/desktop.md).

### Vérifications

```bash
npm test                 # API, SQL (PGlite), frontend et MCP
npm run lint
npm run typecheck
npm run registry:check   # README et documents générés à jour
npm run build --workspace=frontend
```

Les tests Python et Rust, avec leurs dépendances, sont dans [`desktop_backend/README.md`](desktop_backend/README.md). La CI lance ces contrôles à chaque push et à chaque pull request. Les règles de contribution sont dans [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Modèles, entraînement et reproductibilité

`packages/shared/src/model-registry.json` est la source de vérité pour l’identité des modèles, leurs révisions, leurs licences et leurs résultats publiés. Les artefacts référencés sont épinglés à une révision précise ; les documents générés conservent le jeu de données, le split, le matériel, le protocole et la preuve associés à chaque mesure. Quand l’application exécute une autre révision que celle du benchmark, le tableau l’indique.

```bash
npm run registry          # régénère le tableau de ce README et les documents dérivés
npm run registry:verify   # compare le registre aux fichiers publiés sur Hugging Face
```

Les pipelines d’export, d’entraînement, d’évaluation et de publication se trouvent dans `docker_scripts/`. Les principaux pipelines possèdent leur propre README avec leurs entrées, leurs sorties et leur procédure d’exécution.

## Documentation technique

| Sujet | Document |
| --- | --- |
| Architecture, rôles et cycle de vie | [`documentation/architecture.md`](documentation/architecture.md) |
| Base de données, migrations et sauvegardes | [`documentation/database.md`](documentation/database.md) |
| Déploiement, contrôle et retour arrière | [`documentation/exploitation.md`](documentation/exploitation.md) |
| Reconstruction des descriptions avec Astra | [`documentation/reconstruction-astra.md`](documentation/reconstruction-astra.md) |
| Recherche locale F2LLM | [`documentation/recherche-f2llm.md`](documentation/recherche-f2llm.md) |
| Lots OCR d’un chapitre | [`documentation/ocr_batch_redesign.md`](documentation/ocr_batch_redesign.md) |
| Frontend | [`frontend/README.md`](frontend/README.md) |
| Serveurs MCP pour les assistants | [`packages/mcp/README.md`](packages/mcp/README.md) |
| Backend OCR de l’application de bureau | [`desktop_backend/README.md`](desktop_backend/README.md) |
| Application de bureau : construction et publication | [`documentation/desktop.md`](documentation/desktop.md) |
| OCR Indra dans le navigateur | [`documentation/indra_ocr_bubble.md`](documentation/indra_ocr_bubble.md) |
| OCR PP-OCRv6 dans le navigateur | [`documentation/ppocrv6_bubble_line_recognition.md`](documentation/ppocrv6_bubble_line_recognition.md) |
| OCR Surya dans le navigateur | [`documentation/surya_bubble_inference_20261030.md`](documentation/surya_bubble_inference_20261030.md) |
| OCR Falcon dans le navigateur | [`documentation/falcon_ocr_inference_20261030.md`](documentation/falcon_ocr_inference_20261030.md) |
| OCR DeepSeek avec une clé personnelle | [`documentation/deepseek-ocr.md`](documentation/deepseek-ocr.md) |
| OCR GLM avec une clé Mistral personnelle | [`documentation/glm-ocr.md`](documentation/glm-ocr.md) |
| Confiance de LightOnOCR 2 et Surya | [`documentation/ocr_confidence_lighton_surya_analysis.md`](documentation/ocr_confidence_lighton_surya_analysis.md) |
| Modèles d’ordre de lecture | [`documentation/reading_order_ml.md`](documentation/reading_order_ml.md) |
| Expériences sur l’ordre de lecture | [`documentation/reading_order_experiments.md`](documentation/reading_order_experiments.md) |
| Évaluation des modèles : jeux de test et règles | [`documentation/ml_evaluation.md`](documentation/ml_evaluation.md) |
| Provenance des benchmarks | [`documentation/generated/model-benchmarks.md`](documentation/generated/model-benchmarks.md) |
| Suivi des entraînements | [`docker_scripts/TRAINING_JOBS.md`](docker_scripts/TRAINING_JOBS.md) |

## Sécurité et données

Les pages sont référencées par des identifiants de stockage `r2://` et, en production, doivent résider dans un bucket privé. Leur exposition passe par des routes contrôlées. Les données traitées par le site et leurs destinataires sont décrits dans la page [Confidentialité](https://poneglyph.fr/confidentialite). Pour signaler une faille, suivre [`.github/SECURITY.md`](.github/SECURITY.md).

L’application de bureau télécharge les modèles à partir de révisions épinglées, vérifie leur taille et leur empreinte SHA-256 avant activation, charge les poids hors ligne et n’autorise pas l’exécution de code distant fourni par un dépôt de modèles. Les détails et les options de développement sont documentés dans [`desktop_backend/README.md`](desktop_backend/README.md).

## Licence et contenus tiers

Le code source et la documentation originaux sont distribués sous [licence MIT](LICENSE).

Cette licence ne couvre pas les scans, les images de pages, les jeux de données ou annotations dérivés d’œuvres protégées, les modèles et poids tiers, les polices, les éléments graphiques, les marques ni les autres contenus appartenant à leurs ayants droit. Les détecteurs de cases, de bulles et de lignes dérivent d’Ultralytics YOLO et restent sous AGPL-3.0. Consulter [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) ainsi que la licence propre à chaque modèle avant toute utilisation ou redistribution.

## Remerciements

Un immense merci à **Chip Huyen** pour son ouvrage **"AI Engineering"** (O'Reilly), source d'inspiration majeure pour l'orchestration, l'optimisation des performances et l'infrastructure hybride de ce projet.
