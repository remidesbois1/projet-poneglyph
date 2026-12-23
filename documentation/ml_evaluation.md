# Évaluer et publier les modèles

Règles communes aux pipelines de `docker_scripts/`. Le code partagé est dans
`docker_scripts/common_training/`.

## Comparer deux modèles

Deux scores se comparent seulement s'ils ont **le même protocole** et **les mêmes pages**, et
si aucun des deux modèles n'a vu ces pages pendant son entraînement ou sa sélection.

| Protocole | Usage | Règles |
|---|---|---|
| `bubble-cer-v1` | texte d'une bulle recadrée | erreurs totales divisées par le nombre total de caractères ; Unicode NFC et espaces regroupés ; casse, accents et ponctuation comptent ; aucun nettoyage de la réponse |
| `page-ocr-v1` | texte et boîtes d'une page | appariement un à un ; une bulle manquée ou inventée compte comme une erreur ; F1 à IoU 0,5 |
| `page-matched-v0` | anciennes fiches LightOn 2 et Surya 2 page | seulement les bulles appariées ; conservé pour retrouver les chiffres publiés |

L'intervalle à 95 % tire des **pages** au hasard, car les bulles d'une page se ressemblent.
Un écart plus petit que l'intervalle n'est pas un gain établi.

```powershell
cd docker_scripts
# Noter des sorties gardées en local. N'affiche que des totaux.
python -m common_training.metrics benchmark_a.json benchmark_b.json --common-only
```

## Répartition des pages

`common_training/split_manifest.json` répartit des **tomes entiers**. Les pages d'un même tome
partagent le lettrage, les noms et des répliques : les séparer page par page donne un
score trop flatteur.

| Usage | Tomes |
|---|---|
| Entraînement | One Piece 1, 2, 4, 5, 7, 8, 11 |
| Validation (réglages, choix du checkpoint, décision de publier) | One Piece 3, 10 |
| Test (rapport final seulement) | One Piece 6, 9 |
| Aveugle | One Piece 12, 13 ; Kaguya-sama 1 |

Un tome absent de la liste reçoit toujours le même usage, calculé à partir de son nom.
Ajouter un tome ne déplace jamais les autres.

Les modèles publiés avant ce découpage ont leurs propres répartitions par page, enregistrées
dans `historical_splits.json` (identifiants seulement). Pour réentraîner l'un d'eux à
partir de ses poids, définir `PONEGLYPH_HISTORICAL_SPLIT` avec son identifiant : ses pages
de test restent hors de l'entraînement.

### Recouvrements des modèles publiés

Pages de test d'un modèle déjà vues par un autre pendant son entraînement ou sa validation :

| Test de | Pages | Vues par | Déjà vues | Restantes |
|---|---:|---|---:|---:|
| Surya 2 page | 166 | LightOn 2 page | 131 | 35 |
| LightOn 2 page | 221 | Surya 2 page | 186 | 35 |
| LightOnOCR 3 page | 189 | LightOn 2 page | 138 | 51 |
| LightOn 2 bulle | 129 | Falcon bulle | 107 | 22 |
| Falcon bulle | 172 | Surya 2 bulle | 142 | 30 |

Les classements directs entre ces tests sont donc faux. Résultats recalculés sur les seules
pages propres aux deux modèles :

| Comparaison | Pages ou bulles | Premier | Second |
|---|---:|---:|---:|
| Surya 2 page / LightOn 2 page, CER `page-ocr-v1` | 35 pages | 1,31 % | 2,57 % |
| Même comparaison, F1 des boîtes à IoU 0,5 | 35 pages | 98,6 % | 81,4 % |
| LightOn 2 bulle / Falcon bulle, CER `bubble-cer-v1` | 197 bulles | 0,222 % | 0,572 % |

Sur leur test complet : LightOn 2 bulle 0,329 % [0,233 ; 0,439] sur 1 128 bulles ; Falcon bulle
0,526 % [0,398 ; 0,673] sur 1 501 bulles ; LightOn 2 page 2,36 % sur 221 pages ; Surya 2 page
1,75 % sur 166 pages.

## Tomes aveugles

One Piece 12 et 13 n'ont encore aucune bulle. Kaguya-sama 1 a 7 pages annotées, qui ont pu
servir à d'anciens modèles : à utiliser surtout pour voir le comportement sur une autre
série.

1. Annoter à la main, **sans afficher de prédiction**, toutes les bulles d'un tome, puis faire
   relire par une autre personne.
2. Vérifier que ces bulles ont la provenance `human_confirmed` ou `human_corrected`.
3. Figer le modèle, son seuil et son post-traitement sur la validation.
4. Mesurer une seule fois par modèle. Ne rien régler ensuite avec ce résultat.
5. Un tome utilisé pour un choix devient un tome de test ordinaire : en réserver un autre.

Les exports ne contiennent jamais ces tomes.

## Provenance des textes

Tous les exports lisent la vue `ocr_training_bubbles`. Elle retire les pages contenant un
texte accepté par accord de deux modèles et jamais relu (`consensus_only`) : sinon une
erreur commune aux deux modèles deviendrait une référence.

La plupart des anciennes bulles ont une provenance inconnue (`legacy_unknown`). Elles restent
utilisables pour l'entraînement ; le rapport d'export donne leur nombre.
`PONEGLYPH_HUMAN_ONLY=1` limite l'export à `ocr_human_ground_truth`, les bulles relues par un
humain. Leur nombre est encore trop faible pour un test.

## Ce qui peut être publié

Les planches, les bulles recadrées, les transcriptions et les prédictions restent privées.

- `publish_guard.py` envoie une liste explicite : poids, tokenizer, configuration, fiche et
  scores agrégés. Il refuse les images, les résultats par bulle et les secrets. Une
  courbe doit être nommée dans le code.
- `docker_guard.py` contrôle les fichiers qui entreraient dans une image Docker, puis l'image
  construite, avant de la pousser.
- Les prédictions complètes restent dans le dossier de sortie, dans `private_benchmarks/`
  ou `private_analysis/`.
- Chaque modèle publié indique le commit git du code, la révision du modèle de départ et
  l'empreinte du découpage.

La validation décide de publier. Le test sert au rapport.

## Reproduire un environnement

- Les modèles de départ sont fixés à un commit dans `common_training/pins.py`. Un modèle
  inconnu est refusé.
- `python docker_scripts/lock_requirements.py` fige toutes les versions Python d'un pipeline
  dans son `constraints.txt`, à la date du dernier entraînement publié. PyTorch et CUDA
  viennent de l'image de base.
- Les clés Supabase, R2, RunPod et Hugging Face ne sont pas transmises au processus
  d'entraînement. Si un modèle privé est nécessaire, définir `HF_READ_TOKEN` avec un
  jeton en lecture seule.

## État des pipelines

| Pipeline | État |
|---|---|
| `retrain_ppocr_pipeline` | actif : PP-OCRv6 et détecteur de bulles du site |
| `train_reading_order`, `train_polygon_panel`, `package_readernet_models` | actifs : ReaderNet |
| `finetune_lighton3_bubble_ocr`, `finetune_lighton3_ocr_bbox`, `finetune_surya_bubble_ocr` | actifs |
| `finetune_lighton_ocr`, `finetune_lighton_ocr_bbox`, `finetune_surya_ocr_bbox`, `finetune_falcon_ocr` | utilisables, modèles publiés |
| `train_pagetype_classifier` | actif : version 3 |
| `finetune_paddleocr_line_rec`, `train_bubble_line_detector` | utilisés par le réentraînement PP-OCR |
| `train_bubble_detector` | expériences locales, ne publie rien |

Les anciens pipelines `train_panel_detector`, `package_one_shot_models` et
`export_poneglyph_dataset` ont été supprimés ; leur code reste dans l'historique git.

## Tests

```powershell
python -m pip install -r docker_scripts/requirements-test.txt
python docker_scripts/run_cpu_tests.py            # scoreur, découpage, garde-fous, exports
node docker_scripts/train_reading_order/feature_parity.mjs
python docker_scripts/run_cpu_tests.py full       # demande aussi PyTorch et Transformers
```
