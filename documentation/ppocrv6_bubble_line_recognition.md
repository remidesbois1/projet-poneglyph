# PP-OCRv6 : reconnaissance des bulles par lignes

Ce document décrit le modèle OCR local du navigateur, `ppocrv6Line`, publié dans
[`Remidesbois/poneglyph-ppocrv6-small-line-rec-fr`](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr).

Il est composé de deux graphes ONNX :

- `bubble_line_detector_yolo26n.onnx` détecte les lignes de texte d'une bulle ;
- `ppocrv6_bubble_line_rec_webgpu.onnx` lit la bulle reconstruite en une seule ligne.

![Vue d'ensemble du pipeline](assets/ppocrv6_line_rec_pipeline/pipeline_overview.png)

## Version en service

Le reconnaisseur a été réentraîné le **3 novembre 2026** par
[`docker_scripts/retrain_ppocr_pipeline`](../docker_scripts/retrain_ppocr_pipeline/README.md),
qui contient le protocole, les valeurs exactes et la procédure de reproduction. Le détecteur
de lignes n'a pas changé ; seul son seuil a baissé.

Test historique : 129 pages, 1 221 bulles. Ces pages avaient déjà été examinées lors
d'audits précédents : ce n'est pas un test sur un nouveau tome.

| Mesure | Avant | En service |
|---|---:|---:|
| CER sur bulles de référence, après post-traitement | 1,069 % | **0,904 %** |
| Textes exacts | 1 015 / 1 221 | **1 038 / 1 221** |
| CER depuis les pages entières | 1,624 % | **1,014 %** |
| Bulles manquées | 12 | **4** |

Le worker (`frontend/src/workers/ocr.worker.js`) applique :

| Réglage | Valeur |
|---|---:|
| Seuil du détecteur de lignes (`PPOCR_LINE_CONF`) | 0,10 |
| Déduplication des lignes (IoU) | 0,75 |
| Marge autour d'une ligne | 2 px |
| Espace entre deux lignes assemblées | 8 px |
| Hauteur d'entrée | 48 px |
| Largeur d'entrée | 960 à 3 200 px |
| Fond | gris `#808080` |

Le principal défaut restant est la **perte d'une ligne avant la lecture** : le reconnaisseur
ne peut pas signaler une ligne que le détecteur n'a pas vue. Les annotations de lignes
se font avec [`scripts/bubble_line_annotator`](../scripts/bubble_line_annotator/README.md) et
servent à réentraîner le détecteur avec `docker_scripts/train_bubble_line_detector`.

La comparaison avec les autres modèles est expliquée dans [`ml_evaluation.md`](ml_evaluation.md).

## Historique : run du 29 juin 2026

Cette partie décrit l'ancienne version. Ses réglages et ses scores ne sont plus ceux du site.

### Résultats du run du 29 juin 2026

| Mesure | Ancien modèle | Nouveau modèle |
|---|---:|---:|
| CER validation publié | 3.7388% | 1.9204% |
| Exact-match validation | 66.64% | 71.62% |
| CER test | non publié | 1.7097% |
| Exact-match test | non publié | 71.21% |
| Bulles exportées | 7797 / 7843 | 7821 / 7843 |
| Bulles sans ligne détectée | 46 | 22 |
| Doublons de lignes détectés | 0 | 0 |

Le gain principal vient de la combinaison suivante :

- nouveau détecteur de lignes YOLO26n entraîné en `1280px` ;
- seuil de détection plus permissif (`conf=0.20`) ;
- déduplication des lignes par NMS dédiée (`line_nms_iou=0.75`) ;
- fine-tune PP-OCRv6 repris depuis la release précédente, avec backbone dégelé ;
- sur-échantillonnage et pondération plus forts pour les textes courts (`2.5`).

### Données

1. Les bulles validées sont récupérées depuis Supabase avec leur texte cible.
2. Chaque image source est traitée par le YOLO de lignes.
3. Les boîtes de lignes trop proches sont dédupliquées.
4. Les lignes sont triées gauche-droite puis assemblées en une image horizontale.
5. Cette image devient l'exemple d'entraînement PP-OCRv6.

Exemples de crops reconstruits :

![Exemples de crops assemblés](assets/ppocrv6_line_rec_pipeline/stitched_crop_examples.png)

Statistiques du dataset reconstruit :

| Split | Images |
|---|---:|
| Train | 5411 |
| Validation | 1191 |
| Test | 1219 |

Paramètres de conversion :

| Paramètre | Valeur |
|---|---:|
| YOLO image size | 1280 |
| YOLO confidence | 0.20 |
| YOLO IoU | 0.45 |
| Line NMS IoU | 0.75 |
| Padding ligne | 2 px |
| Gap entre lignes | 8 px |

### Entraînement

Le run PPOCRv6 final a été lancé depuis `docker_scripts/finetune_paddleocr_line_rec`, avec le nouveau détecteur monté en `/workspace/line_detector`.

Configuration retenue :

| Réglage | Valeur |
|---|---:|
| Base model | `PaddlePaddle/PP-OCRv6_medium_rec_safetensors` |
| Resume | release HF précédente |
| Epochs | 8 |
| Batch size | 2 |
| Gradient accumulation | 8 |
| Effective batch size | 16 |
| Image size | 48 x 1024 |
| Learning rate | 8e-6 |
| Backbone learning rate | 8e-7 |
| Scheduler | cosine |
| Warmup ratio | 0.05 |
| Backbone training | activé |
| AMP | activé |
| Short text max len | 12 |
| Short oversample | 2.5 |
| Short loss weight | 2.5 |

Courbes de validation :

![Courbes d'entraînement](assets/ppocrv6_line_rec_pipeline/training_curves.png)

Le meilleur checkpoint est l'époque 8 :

| Métrique validation | Valeur |
|---|---:|
| CER global | 2.0302% |
| Exact-match | 71.93% |
| CER textes courts | 14.3083% |
| CER textes moyens | 1.9506% |
| CER dialogue | 1.1129% |

### Détecteur de lignes

Métriques principales :

| Backend | mAP50 | mAP50-95 |
|---|---:|---:|
| PyTorch | 99.50% | 89.27% |
| ONNX | 99.50% | 88.99% |

![Courbes YOLO](assets/ppocrv6_line_rec_pipeline/yolo_training_results.png)

### Analyse des erreurs

Le modèle était alors très bon sur les bulles longues et les dialogues. Les erreurs restantes étaient concentrées sur les bruitages et segments très courts : cris, ponctuation seule, onomatopées, et variations de casse.

### Export ONNX

Validation export :

| Test | Résultat |
|---|---:|
| Samples de parité PyTorch / ONNX | 12 |
| Texte identique | oui |
| Max absolute diff | 6.03199e-05 |
| Taille recognizer ONNX | 73.02 Mo |
| Taille YOLO ONNX | 9.83 Mo |
