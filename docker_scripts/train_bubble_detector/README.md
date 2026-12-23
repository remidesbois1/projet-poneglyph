# Expériences YOLO26 sur One Piece

Le workflow `experiment.py` entraîne un candidat local et conserve les preuves de la comparaison. Il ne publie aucun modèle : le détecteur en service est réentraîné et publié par `docker_scripts/retrain_ppocr_pipeline`.

## Données et protocole

- Source : base Supabase du projet, filtre vérifié `mangas.slug = one-piece` ; téléchargement des originaux HTTP ou R2 privé.
- Pagination par ID, indépendante de la limite de lignes Supabase. Pages et bulles sont lues séparément pour éviter de tronquer les relations imbriquées.
- Pages `completed` uniquement ; toutes leurs bulles actives doivent être `Validé`. Une page qui contient une bulle issue d'un consensus automatique jamais relu (`consensus_only`) est exclue en entier. Les bulles rejetées sont exclues. Aucune condition sur le texte.
- Les pages validées sans bulle servent de négatifs. Une page contenant une boîte invalide est exclue en entier. Les cadres débordants sont bornés à l'image et comptés.
- Snapshot local, reprise des téléchargements, PNG sans perte, déduplication des pixels identiques et contrôle des annotations contradictoires.
- Environ 70/15/15, par chapitres entiers, graine 42. Aucun ID de page, chapitre ou hash de pixels commun entre les splits. La déduplication exacte ne constitue pas un audit des quasi-doublons.
- YOLO26n officiel préentraîné sur COCO, 800 pixels, batch 32, AdamW choisi par Ultralytics, maximum 100 époques, patience 20. Aucun miroir des textes. La validation choisit le meilleur modèle avec la tête sans NMS destinée à l'export.
- Référence : `bubble_detector.onnx` réellement utilisé par `frontend/src/workers/detection.worker.js`, à la révision ReaderNet du registre. Sa provenance et son SHA-256 sont conservés. Son split d'apprentissage historique est inconnu.
- Évaluation commune sur CPU, ONNX FP32, même prétraitement OpenCV reproduisant la géométrie Canvas, seuil 0,45 et suppression des doublons à IoU 0,90. Ce proxy peut différer légèrement du redimensionnement Chromium ; le rapport ne prétend pas mesurer le navigateur.
- AP calculée sur les scores >= 0,001 ; précision, rappel, F1 et erreurs calculés au seuil indiqué. Un seuil complémentaire est choisi sur la validation uniquement, puis appliqué au test figé. Bootstrap apparié par chapitre pour l'écart F1.

## Environnement Windows local

L'expérience du 20 octobre 2026 utilise un environnement `.venv` séparé et les paquets PyTorch/CUDA déjà installés pour Poneglyph, rendus accessibles par un fichier `.pth`. Les installations ajoutées restent dans `.venv`. `environment.txt` conserve toutes les versions visibles. Le runtime observé était PyTorch 2.10.0+cu128, CUDA 12.8, RTX 5090 ; Ultralytics est fixé dans `requirements.txt`.

Pour un nouvel environnement, installer une version de PyTorch compatible avec le GPU avant les dépendances. Pour cette machine, les commandes suivantes utilisent l'environnement préparé. À exécuter depuis ce dossier :

```powershell
$env:PYTHONUTF8 = '1'
$python = '.venv/Scripts/python.exe'
$run = 'experiments/onepiece-20261020'
& $python experiment_data.py --run-dir $run
& $python -m unittest test_experiment -v
& $python experiment.py --run-dir $run --epochs 100 --batch 32 --workers 4 --patience 20
& $python finalize_experiment.py --run-dir $run
& $python experiment_report.py --run-dir $run --pdf ../../output/pdf/onepiece-yolo26n-20261020.pdf
```

La finalisation exige `training_complete.json`, exporte le meilleur modèle et évalue les deux artefacts. Avant une nouvelle expérience, préparer dans `<run>/baseline/` le fichier `bubble_detector.onnx` et `provenance.json` avec `url`, `repository` et `revision`, tirés du registre partagé. Les prédictions sont mises en cache avec le hash du modèle : un modèle différent ne peut pas réutiliser silencieusement des prédictions existantes.

En cas d'interruption de l'apprentissage, reprendre le même dossier avec `experiment.py --run-dir $run --resume`. Ne pas modifier les données ou les paramètres pendant la reprise. Pour une nouvelle configuration, choisir un autre dossier d'expérience.

Les variables Supabase et R2 sont lues dans les `.env` habituels ; aucune valeur secrète n'est inscrite dans les rapports. Les données, modèles, snapshots et logs restent ignorés par Git.

## Suivi et livrables

```powershell
node serve_experiment.cjs experiments/onepiece-20261020 8771
```

Ouvrir `http://127.0.0.1:8771/`. Pendant l'entraînement, `dashboard.html` s'actualise toutes les 20 secondes. Après génération, la racine affiche `report.html`. Le serveur écoute uniquement sur l'interface locale et ne sert que les rapports et illustrations autorisés.

- `dataset/manifest.json` : inventaire, nettoyage, coordonnées et splits.
- `source_snapshot.json` : copie locale des métadonnées source, avec références des originaux.
- `train/results.csv`, `args.yaml`, poids et logs : déroulement complet.
- `experiment.json`, `environment.txt` : configuration et versions.
- `evaluation/` : prédictions, métriques et erreurs par page ; `comparison.json` : synthèse.
- `artifacts/onepiece_bubble_yolo26n.pt` et `.onnx` : candidat exporté.
- `report.html`, `assets/`, rapport PDF : bilan et exemples choisis par règle explicite.

Les résultats chiffrés de l'expérience sont dans les rapports générés. Les modèles en service ne sont pas remplacés par ce workflow.

## Résolution et raffinement automatique

`--imgsz 1280 --batch 16` permet une seconde expérience sur le même split figé. Les images et labels sont réutilisés localement ; aucun nouveau téléchargement n'est nécessaire. Le contrôle `ablation_800train_1280infer.onnx` conserve les poids appris à 800 et change seulement la résolution d'inférence.

La boucle suivante attend la fin du départ à 1280, mesure les départs à 800 et 1280 en ONNX, puis affine celui qui a la meilleure mAP50-95 de validation :

```powershell
& $python improve_experiment.py --run-dir experiments/onepiece-improve-20261020 --source-run experiments/onepiece-1280-20261020 --reference-run experiments/onepiece-20261020 --rounds 3 --epochs 24
node serve_experiment.cjs experiments/onepiece-improve-20261020 8773
```

Le score de difficulté est `(4*FN50 + 2*FP50 + 2*FN75 + FN90) / sqrt(nombre_de_bulles+3)`, à confiance 0,45. Il est calculé exclusivement sur les pages d'apprentissage et leurs annotations humaines. Les 20 % de pages les plus difficiles passent jusqu'à 3 fois par époque et les 20 % suivants jusqu'à 2 fois ; aucune page sans erreur n'est surpondérée. Les pages négatives peuvent être renforcées si elles déclenchent des faux positifs. Les 935 pages uniques restent présentes.

Chaque passe utilise AdamW, un taux initial de 0,0001 divisé par deux à chaque nouvelle passe, la mosaïque désactivée, une faible translation et variation d'échelle, et un poids de localisation de 10. Promotion uniquement si la mAP50-95 de validation gagne plus de 0,0002, avec perte de F1 <= 0,001 et de rappel <= 0,002. Arrêt après deux passes sans progrès. Aucun minage ni choix de modèle sur le test.

L'analyse GPU utilise explicitement des listes de 8 images au maximum : Ultralytics considère une liste de chemins en mémoire comme un seul batch, indépendamment de l'argument `batch`. Le cache CUDA du processus d'analyse est limité à 60 % de la VRAM. Chaque lot est sauvegardé ; la commande peut reprendre après une interruption, et les apprentissages partiels reprennent `last.pt`. Les écritures JSON tolèrent les verrous brefs de Windows.

Après `selection_complete.json`, finaliser la sélection puis produire le rapport :

```powershell
& $python finalize_experiment.py --run-dir experiments/onepiece-improve-20261020
& $python experiment_report.py --run-dir experiments/onepiece-improve-20261020 --pdf ../../output/pdf/onepiece-yolo26n-raffinement-20261020.pdf
```

Le dossier final contient des copies des preuves de la passe retenue, avec leur provenance explicite dans `delivery_provenance.json`. Les autres passes et leurs décisions restent conservées. Le test déjà observé lors du premier bilan est déclaré comme suivi exploratoire ; il ne devient pas un nouveau test aveugle. Répéter les recherches sur la validation peut aussi la suradapter : une future confirmation devra employer de nouveaux chapitres annotés.

Un dernier essai peut adapter le meilleur checkpoint à une plus grande résolution, au lieu de repartir de COCO :

```powershell
& $python adapt_resolution.py --run-dir experiments/onepiece-improve-20261020 --imgsz 1280 --epochs 30
```

Cette commande peut attendre la fin de la boucle précédente. Elle mine à nouveau uniquement l'apprentissage à la nouvelle résolution, utilise un batch de 16, un taux de 0,0001 et une patience de 12, puis applique exactement les mêmes critères de promotion sur la validation. Attendre sa fin avant la finalisation du test. L'allocateur CUDA de l'entraînement est limité à 75 % de la VRAM ; l'analyse reste plafonnée à 60 % avec des lots explicites de 8.

Avant la finalisation, les checkpoints périodiques peuvent être départagés avec le prétraitement carré exact du proxy de l'application :

```powershell
& $python select_checkpoints.py --run-dir experiments/onepiece-improve-20261020
```

La validation interne du trainer construit des lots rectangulaires. Ce contrôle compare les checkpoints sauvegardés sur les mêmes 202 pages de validation, en GPU FP32, avec les fonctions partagées de redimensionnement, padding 128, arrondi et suppression des doublons. Les trois candidats admissibles les mieux classés au maximum sont confirmés par une évaluation ONNX complète sur CPU avant promotion. Le test ne participe jamais à ce choix. `checkpoint_scan.json` conserve chaque mesure et le checkpoint retenu est explicite dans la provenance finale.

Le rapport présente aussi un réglage complémentaire du seuil du modèle actuel, choisi sur la validation. `proposed_operating_point.json` est une proposition locale pour revue ; la configuration de l'application n'est pas modifiée.

## Comparaison de capacité : YOLO26s et YOLO26m

```powershell
& $python compare_scales.py --run-dir experiments/onepiece-scales-20261020
node serve_experiment.cjs experiments/onepiece-scales-20261020 8774
```

Cette étape réutilise exactement le manifeste et les listes du premier essai `onepiece-20261020`. Images et labels sont accessibles par jonctions locales ; aucun téléchargement ni nouveau split. Le SHA-256 du manifeste et la source sont conservés dans `dataset_provenance.json`. Le contrôleur refuse des partitions qui se chevauchent, un autre manga, un manifeste changé ou des listes différentes.

Les deux tailles partent de leurs poids officiels COCO et s'entraînent successivement : 800 px, batch physique 16, nominal 64, mêmes augmentations et graine 42 que le premier nano, maximum 100 époques et patience 20. Le premier nano avait un batch physique de 32 : l'accumulation nominale est identique, mais les statistiques de normalisation et le déroulement exact de l'optimisation peuvent différer. Cette comparaison ne fait encore ni minage ni distillation.

Le contrôleur surveille les entraînements déjà en cours et reprend `last.pt` en cas d'interruption. Le meilleur checkpoint natif de chaque taille, choisi sur la validation avec `nms=False`, est exporté en ONNX FP32 statique 800, opset 12, sortie `[1,300,6]`. Chaque export reçoit son vrai nom (`onepiece_bubble_yolo26s` ou `onepiece_bubble_yolo26m`) et sa provenance. Les vérifications de parité comparent PyTorch et ONNX sur trois pages de validation.

`comparison.json` compare les exports s et m, le nano réentraîné et le modèle actuel avec le même proxy carré de l'application. Chaque seuil complémentaire est choisi uniquement sur la validation. Le benchmark utilise 100 inférences CPU alternées à quatre threads après chauffe ; il ne mesure pas Chromium/WASM. Le test est celui déjà observé, donc exploratoire. Les poids ne sont pas publiés ni intégrés à l'application.

Après la comparaison et les vérifications d'export :

```powershell
& $python check_export_parity.py --run-dir experiments/onepiece-scales-20261020/yolo26s --model-name yolo26s
& $python check_export_parity.py --run-dir experiments/onepiece-scales-20261020/yolo26m --model-name yolo26m
& $python scale_report.py --run-dir experiments/onepiece-scales-20261020 --pdf ../../output/pdf/onepiece-yolo26sm-20261020.pdf
```

Le rapport conserve les résultats des quatre modèles, les courbes, les seuils, les erreurs, les intervalles de F1 par chapitre, les coûts CPU et des exemples favorables comme défavorables. La décision d'utiliser s directement ou de tester un teacher m reste appuyée sur ces mesures ; une grande taille ne constitue pas à elle seule une preuve de gain.
