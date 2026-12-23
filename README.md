# Projet Poneglyph

Poneglyph est un projet de recherche et d’ingénierie consacré à l’indexation de mangas à l’échelle de la page et de la bulle. Le dépôt réunit l’application web, l’API, l’application de bureau et les pipelines nécessaires pour détecter les cases et les bulles, reconstruire l’ordre de lecture, transcrire le texte, valider les annotations et interroger le corpus.

L’instance publique sert de démonstration technique. Les images qui y sont accessibles sont fortement floutées en dehors des zones de texte ; l’interface n’est pas conçue pour remplacer la consultation de l’œuvre originale.

[Application](https://poneglyph.fr) · [Sandbox OCR](https://poneglyph.fr/sandbox) · [API v2](https://api.poneglyph.fr/v2) · [Contrat OpenAPI](https://api.poneglyph.fr/openapi.json)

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
| `shared/` et `scripts/` | Registre des modèles, limites communes et génération des documents | JSON, Node.js |
| `docs/` et `documentation/` | Protocoles, expériences, confidentialité et résultats générés | Markdown |

### Structure du projet

```
projet-poneglyph/
├── backend/                    # API Node.js / Express
├── desktop_backend/            # Backend Python OCR local (FastAPI)
├── docker_scripts/             # Scripts MLOps (fine-tuning)
├── documentation/              # Documentation technique
├── frontend/                   # Interface web Next.js et shell Tauri v2
├── shared/ et scripts/         # Registre des modèles et scripts d'utilitaires
└── README.md
```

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

| Environnement | Usage | Exécution |
| --- | --- | --- |
| Navigateur | Détection, ordre de lecture et OCR de bulles isolées | Workers dédiés, modèles ONNX, WebGPU lorsque disponible et fallback WASM |
| Application de bureau | OCR de pages entières ou de bulles isolées | Tauri, serveur FastAPI local, PyTorch et accélération matérielle lorsqu’elle est disponible |
| Services distants | OCR de secours, embeddings et réordonnancement | Routes serveur soumises aux contrôles d’accès et aux quotas, fournisseurs configurés par variables d’environnement |

Dans le navigateur, la détection repose sur des modèles distincts pour les cases, les bulles et leur ordre. L’OCR local par défaut est Indra OCR, un fine-tune des deux petits réseaux d’Indra (détecteur de lignes et reconnaissance CTC, 6 Mo au total) qui lit une bulle en une dizaine de millisecondes en WASM ; il sert aussi à la recherche par image. Le pipeline précédent, détecteur de lignes YOLO et reconnaissance PP-OCRv6, reste proposé, et LightOnOCR 3, Surya OCR 2 et Falcon OCR tournent aussi en WebGPU. L’application de bureau ajoute LightOnOCR 2 et Surya OCR 2, en version bulle et en version page entière (BBox). Plus massifs mais potentiellement meilleurs.

Dans l’éditeur d’annotation, l’OCR de la page part toujours de la détection YOLO, qui fixe les bulles et leur ordre de lecture. Les modèles « bulles » lisent chaque bulle détectée ; les modèles « page entière » lisent la page et leurs boîtes sont ralliées aux bulles YOLO, les boîtes sans correspondance étant ignorées. Chaque bulle est ensuite validée avec toutes ses propositions. Une bulle tracée à la main n’utilise que les modèles « bulles ».

## Recherche

| Mode | Fonctionnement |
| --- | --- |
| Textuel | Recherche dans les bulles validées et leurs métadonnées. |
| Sémantique | Recherche vectorielle au niveau de la page, avec fusion des résultats Voyage AI et Gemini. |
| Image | OCR de l’image fournie, sélection de pages candidates, puis classement selon le texte reconnu et sa disposition. |

## Benchmarks publiés

Les valeurs ci-dessous sont générées depuis `shared/model-registry.json`. Chaque résultat est rattaché à une révision de modèle, un jeu de données, un split, une date et un protocole. Deux valeurs ne doivent être comparées que lorsqu’elles décrivent la même tâche dans des conditions compatibles.

<details>
<summary>Afficher les résultats publiés</summary>

<!-- model-registry:start -->
> Tableau généré depuis `shared/model-registry.json` (registre v1, 2026-11-05). Les protocoles complets sont publiés dans [la fiche de provenance](documentation/generated/model-benchmarks.md).

| Modèle | Résultat publié | Dataset et split | Date et échantillons | Matériel | Version et preuve |
|---|---|---|---|---|---|
| LightOnOCR 3 Poneglyph · WebGPU | CER WebGPU 0,394 % · WER WebGPU 1,410 % · Exact match WebGPU 92,25 % | Poneglyph frozen Surya single-bubble crops — test held out by page, previously evaluated for Surya and native LightOnOCR-3 | 2026-10-13 · 1 612 | NVIDIA GeForce RTX 5090 32 GB / Chromium WebGPU (Blackwell) | [dd066c12c4dc](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/tree/dd066c12c4dcc990d71ebc78136e9c7c21c36522) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/blob/dd066c12c4dcc990d71ebc78136e9c7c21c36522/onnx/webgpu_metrics.json) |
| Indra OCR Poneglyph Bubble | CER 0,693 % · Exact match 88,53 % | Poneglyph validated reference bubble crops, same 1,221-bubble test as PP-OCRv6 Bubble Line — historical test held out by page, previously evaluated and inspected | 2026-11-05 · 1 221 | CPU, onnxruntime-node 1.24.3 running the browser implementation (frontend/src/lib/indraOcr.js) | [fea60b579397](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/tree/fea60b5793979c05b483dd53e6536b920db6a17a) · [source](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/blob/fea60b5793979c05b483dd53e6536b920db6a17a/metrics/evaluation_20261105.json) |
| PP-OCRv6 Bubble Line | CER 0,904 % · Exact match 85,01 % | Poneglyph validated reference bubble crops reconstructed from production-detected text lines — historical test held out by page, previously evaluated and inspected | 2026-11-03 · 1 221 | NVIDIA GeForce RTX 4090 24 GB, native PyTorch 2.8.0 CUDA FP32 | [a6dddec384c7](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/tree/a6dddec384c76a1ac3c2125f92403e775a3929d7) · [source](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/blob/a6dddec384c76a1ac3c2125f92403e775a3929d7/metrics/retraining_20261103.json) |
| LightOnOCR Poneglyph | CER 0,424 % · WER 1,405 % · Exact match 92,55 % | Poneglyph validated single-bubble crops — test held-out by page | 2026-07-01 · 1 128 | NVIDIA H100 | [3d5181ce138e](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/tree/3d5181ce138e7d92132a741f1e54c3a9e602e129) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/blob/3d5181ce138e7d92132a741f1e54c3a9e602e129/benchmark_test.json) |
| Surya OCR 2 Poneglyph | CER 0,465 % · WER 1,823 % · Exact match 91,19 % · Token limit 0,00 % | Poneglyph validated single-bubble crops — test held-out by page | 2026-10-30 · 1 691 | NVIDIA RTX 5090 32 GB | [24a589633c9c](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/tree/24a589633c9c4b57663bfc019b132f11b45f9eb8) · [source](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/blob/24a589633c9c4b57663bfc019b132f11b45f9eb8/benchmark_test.json) |
| Surya OCR 2 Poneglyph BBox | CER 1,49 % · WER 3,44 % · Mean IoU 92,36 % · Detection rate 98,38 % · F1@IoU 0.5 98,36 % · F1@IoU 0.75 96,67 % · Combined score 97,220 % · Avg inference 2,75 | Poneglyph validated full pages with text-zone bounding boxes — test held-out by page | 2026-09-09 · 166 | NVIDIA GeForce RTX 5090 32 GB | [671cfe636722](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/tree/671cfe63672286ccfe629079a8d57f7ed967f3d5) · [source](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/blob/671cfe63672286ccfe629079a8d57f7ed967f3d5/benchmark_surya_bbox.json) |
| LightOnOCR 2 Poneglyph BBox | Page CER 5,61 % · Global mean IoU 65,00 % · F1@IoU 0.3 91,29 % · F1@IoU 0.5 79,62 % · F1@IoU 0.75 41,75 % · Exact bubble text 90,63 % · Bubble-text CER 1,15 % · Corrected combined score 82,571 % · Avg inference 6,18 | Poneglyph validated full pages with text-zone bounding boxes — test held-out by page | 2026-09-09 · 221 | NVIDIA GeForce RTX 5090 32 GB | [fb35b7f4f99b](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/tree/fb35b7f4f99b282d5c2867d5cf23e66df0d03925) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/blob/fb35b7f4f99b282d5c2867d5cf23e66df0d03925/benchmark_lighton_bbox_corrected.json) |
| ReaderNet Panel Detector | mAP50 99,44 % · mAP50-95 98,39 % | Poneglyph weighted polygon panel dataset — validation held out by page | 2026-08-21 · 257 | NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb | [d97d4cd2903a](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/d97d4cd2903a7ebe49276a5269c4f3b7df608be7) · [source](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/d97d4cd2903a7ebe49276a5269c4f3b7df608be7/metrics/panel_detector_metrics.json) |
| Poneglyph ReaderNet | Exact panel 95,65 % · Bubble position accuracy 96,62 % · Bubble assignment accuracy 100,00 % | Poneglyph polygon panels with bubbles from the shared YOLO26n detector — validation held out by page | 2026-08-27 · 138 | CPU offline ONNX scoring | [0f3cc90737d9](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/0f3cc90737d90d8c3810b7397c923a2fc7be24e9) · [source](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/shared_detector_comparison.json) |
| LightOnOCR 3 Poneglyph BBox | Native CER 1,07 % · Native WER 2,22 % · Exact bubble text 90,22 % · Exact page text 40,21 % · F1@IoU 0.5 98,75 % | Poneglyph validated full pages with text-zone bounding boxes — frozen test, previously evaluated and inspected | 2026-10-12 · 189 | NVIDIA GeForce RTX 5090 32 GB | [41570a243115](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/tree/41570a243115f8ed723c8fc8b761a5aa7735aa03) · [source](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/blob/41570a243115f8ed723c8fc8b761a5aa7735aa03/benchmark_native.json) |
<!-- model-registry:end -->

</details>

Le détail des protocoles et des artefacts est disponible dans [`documentation/generated/model-benchmarks.md`](documentation/generated/model-benchmarks.md). Le tableau ne doit pas être modifié manuellement.

## API publique

API Publique recommandée : `https://api.poneglyph.fr/v2`. Elle fournit un accès en lecture seule aux pages et aux bulles validées, dans le contexte explicite d’une série.

| Version | Statut | Base URL / Contrat |
| --- | --- | --- |
| **v2** | Stable, recommandée | `https://api.poneglyph.fr/v2` |
| **v1** | Dépréciée | Conservée pour compatibilité |

| Méthode | Route v2 | Description |
| --- | --- | --- |
| `GET` | `/series/{seriesSlug}/volumes/{volumeNumber}/chapters` | Liste paginée des chapitres d’un volume. |
| `GET` | `/series/{seriesSlug}/chapters/{chapterNumber}/pages/{pageNumber}` | Page et bulles validées d’un chapitre. |

Les collections utilisent les paramètres `page` et `page_size`. Le [contrat OpenAPI 3.1](https://api.poneglyph.fr/openapi.json) constitue la référence pour les paramètres, les schémas de réponse et les erreurs. Sa cohérence avec les routes publiques est vérifiée en intégration continue.

La version `v1` est conservée pour compatibilité, mais elle est dépréciée et ne doit pas être utilisée pour une nouvelle intégration. Les images renvoyées publiquement sont fortement floutées hors des zones de bulles de texte.

## Développement local

### Prérequis

- Node.js 22.14 ou une version ultérieure ;
- npm ;
- un projet Supabase compatible avec le schéma et les migrations de `backend/sql/` ;
- Python 3.10 ou une version ultérieure pour l’OCR local ;
- Rust pour l’application Tauri ;
- Windows et les outils nécessaires à NSIS pour produire l’installateur.

Le frontend et l’API peuvent être lancés sans compiler l’application de bureau. Les fonctions de stockage d’images nécessitent également un stockage objet compatible S3 ; la configuration de production utilise des buckets R2 séparés pour les pages privées et les ressources publiques.

### Configuration minimale

Créer `backend/.env` :

```env
PORT=3001
SUPABASE_URL=...
SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
R2_BUCKET_NAME=...
R2_PAGES_BUCKET_NAME=... # bucket privé, sans domaine public
R2_ENDPOINT=...
R2_PUBLIC_URL=... # réservé aux couvertures publiques
GOOGLE_API_KEY=...
VOYAGE_API_KEY=...
OCR_BATCH_ENABLED=false # true après les migrations OCR, réservé aux Admins
```

Créer `frontend/.env.local` :


```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_BACKEND_URL=http://localhost:3001/api
```

Les traitements qui manipulent les pages nécessitent notamment `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` et `R2_PAGES_BUCKET_NAME`. La recherche sémantique distante utilise `VOYAGE_API_KEY` et `GOOGLE_API_KEY`.

### Reconstruction des descriptions avec Astra

Appliquer `backend/sql/2026-10-01_astra_semantic_rebuild.sql` dans Supabase, puis déployer le backend, le frontend et une nouvelle version de Poneglyph Desktop. Cette migration ajoute la provenance des descriptions et met à jour le prompt `page_description` existant s’il a été personnalisé. Les descriptions et vecteurs existants restent disponibles. Si la première version de cette migration a déjà été appliquée avec F2LLM obligatoire, appliquer aussi `backend/sql/2026-10-01_astra_rebuild_voyage_gemini.sql` pour que la reprise exige uniquement Voyage et Gemini.

Dans l’administration du manga courant, ouvrir la gestion des modèles/embeddings, se connecter à ChatGPT dans le profil Desktop et cliquer sur **Refaire descriptions + embeddings avec Astra**. La confirmation précise le périmètre et le quota utilisé. Astra utilise `gpt-6-astra`, le raisonnement `high` et la session OAuth ChatGPT ; aucune clé API OpenAI n’est nécessaire. Le serveur doit disposer d’une clé Voyage. Gemini utilise la clé serveur en priorité ; si l’appel échoue, il réessaie une fois avec la clé Gemini enregistrée dans le profil utilisateur, lorsqu’elle existe. Cette clé peut également servir si aucune clé Gemini serveur n’est configurée.

Le repli Gemini réutilise le même texte et la même image originale dans le même traitement, sans régénérer Astra ou Voyage. La clé personnelle est transmise uniquement aux routes admin du rebuild, dans un en-tête de requête ; elle n’est enregistrée ni dans les pages ni dans les journaux. La progression indique les pages enregistrées avec la clé personnelle. Si celle-ci est également refusée ou à court de quota, le batch suspend les nouveaux départs et conserve les descriptions Astra pour la reprise.

La session Supabase est renouvelée avant l’expiration et après un refus HTTP 401, avec un renouvellement partagé entre les pages parallèles. Les images privées, sauvegardes et statistiques réessaient une seule fois après ce refus ou une indisponibilité signalée par la vérification d’authentification, avant tout calcul d’embedding. Un refus réel des permissions admin (403) suspend le batch ; une panne Supabase est affichée séparément et ne demande pas de se reconnecter. Les pages enregistrées et les descriptions Astra en cache restent réutilisables à la reprise.

Toutes les pages sont candidates au premier passage, même si elles disposent déjà d’une description et de vecteurs. Chaque nouvelle description est validée, puis Voyage et Gemini multimodal sont recalculés avec le texte canonique (description, arc, personnages, dialogues validés). L’image originale privée est utilisée pour Astra et Gemini. Une seule mise à jour publie la description, les deux embeddings et la provenance, et invalide l’ancien vecteur F2LLM s’il existe.

ChatGPT reçoit directement les originaux JPEG/PNG/WebP/GIF. Les originaux AVIF sont décodés puis envoyés en PNG sans redimensionnement ni compression supplémentaire avec perte, pour les descriptions comme pour l’OCR. L’original stocké reste intact.

Le traitement utilise **3 pages simultanées par défaut**, avec un choix de 2 ou 3 avant le lancement. Chaque page avance indépendamment de l’image originale à la sauvegarde atomique ; l’interface affiche l’étape de toutes les pages en cours. **Arrêter** cesse de lancer de nouvelles pages et laisse finir les appels Astra et sauvegardes déjà lancés. Une erreur de quota ou de connexion suspend également les nouveaux départs et attend les pages déjà lancées. Relancer le bouton principal reprend les pages restantes d’après la provenance en base et la présence des deux vecteurs Voyage/Gemini. Les descriptions obtenues avant un échec d’embedding sont conservées dans le stockage local du même compte/manga pour éviter un nouvel appel Astra sur ce Desktop. **Tout recommencer, y compris les pages Astra** force explicitement un nouveau passage complet et abandonne ce cache. Garder l’application ouverte pendant le traitement.

### Démarrage

```bash
git clone https://github.com/remidesbois1/projet-poneglyph.git
cd projet-poneglyph
```

Dans un premier terminal :

```bash
cd backend
npm ci
npm run dev
```

Dans un second terminal, depuis la racine du dépôt :

```bash
cd frontend
npm ci
npm run dev
```

L’interface est alors disponible sur `http://localhost:3000` et l’API sur `http://localhost:3001`.

### Application de bureau

Installer les dépendances Python depuis la racine du dépôt :

```bash
python -m pip install -r desktop_backend/requirements.txt
```

Lancer Tauri en mode développement :

```bash
cd frontend
npm ci
npm run tauri dev
```

Dans l’application desktop, la fenêtre de configuration Gemini propose aussi une connexion ChatGPT. Cette session permet d’utiliser GPT-5.6 Luna pour l’extraction OCR d’une page entière. Le callback OAuth et les appels au backend Codex sont traités par le shell Rust afin d’éviter CORS ; les jetons restent en mémoire native et sont perdus à la fermeture de l’application.

Sous Windows, l’installateur NSIS se construit depuis la racine avec :

```powershell
.\build_desktop.ps1
```

L’option `-PyInstaller` ajoute la construction d’un backend Python autonome. Sans cette option, l’application utilise l’interpréteur Python disponible sur la machine.

### Vérifications

Depuis la racine du dépôt :

```bash
cd backend
npm test

cd ../frontend
npm test
npm run lint
npm run build

cd ..
node scripts/render-model-registry.mjs --check
```

## Modèles, entraînement et reproductibilité

`shared/model-registry.json` est la source de vérité pour l’identité des modèles, leurs révisions et leurs résultats publiés. Les artefacts référencés sont épinglés à une révision précise ; les documents générés conservent le jeu de données, le split, le matériel, le protocole et la preuve associés à chaque mesure.

Pour régénérer le tableau de ce README et les documents dérivés :

```bash
node scripts/render-model-registry.mjs
```

Les copies du registre présentes dans les contextes de build du frontend et du backend sont synchronisées par leurs commandes `npm run sync:shared`. Elles ne doivent pas devenir des sources indépendantes.

Les pipelines d’export, d’entraînement, d’évaluation et de publication se trouvent dans `docker_scripts/`. Les principaux pipelines possèdent leur propre README avec leurs entrées, leurs sorties et leur procédure d’exécution.

## Documentation technique

| Sujet | Document |
| --- | --- |
| OCR Indra dans le navigateur (évaluation, fine-tuning, intégration) | [`documentation/indra_ocr_bubble.md`](documentation/indra_ocr_bubble.md) |
| OCR PP-OCRv6 dans le navigateur | [`documentation/ppocrv6_bubble_line_recognition.md`](documentation/ppocrv6_bubble_line_recognition.md) |
| Modèles d’ordre de lecture | [`documentation/reading_order_ml.md`](documentation/reading_order_ml.md) |
| Expériences sur l’ordre de lecture | [`documentation/reading_order_experiments.md`](documentation/reading_order_experiments.md) |
| Transcription d’un chapitre par lot OCR | [`documentation/ocr_batch_redesign.md`](documentation/ocr_batch_redesign.md) |
| Provenance des benchmarks | [`documentation/generated/model-benchmarks.md`](documentation/generated/model-benchmarks.md) |
| Backend OCR de l’application de bureau | [`desktop_backend/README.md`](desktop_backend/README.md) |
| Suivi des entraînements | [`docker_scripts/TRAINING_JOBS.md`](docker_scripts/TRAINING_JOBS.md) |
| Confidentialité de la télémétrie de recherche | [`docs/search-telemetry-privacy.md`](docs/search-telemetry-privacy.md) |

## Sécurité et données

Les pages sont référencées par des identifiants de stockage `r2://` et, en production, doivent résider dans un bucket privé. Leur exposition passe par des routes contrôlées.

L’application de bureau télécharge les modèles à partir de révisions épinglées, vérifie leur taille et leur empreinte SHA-256 avant activation, charge les poids hors ligne et n’autorise pas l’exécution de code distant fourni par un dépôt de modèles. Les détails et les options de développement sont documentés dans [`desktop_backend/README.md`](desktop_backend/README.md).

## Licence et contenus tiers

Le code source et la documentation originaux sont distribués sous [licence MIT](LICENSE).

Cette licence ne couvre pas les scans, les images de pages, les jeux de données ou annotations dérivés d’œuvres protégées, les modèles et poids tiers, les polices, les éléments graphiques, les marques ni les autres contenus appartenant à leurs ayants droit. Consulter [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) ainsi que la licence propre à chaque modèle avant toute utilisation ou redistribution.

## Remerciements

Un immense merci à **Chip Huyen** pour son ouvrage **"AI Engineering"** (O'Reilly), source d'inspiration majeure pour l'orchestration, l'optimisation des performances et l'infrastructure hybride de ce projet.
