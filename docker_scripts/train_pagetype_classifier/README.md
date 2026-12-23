# Page-type classifier training

The site uses **version 3**. On 15 test volumes it reaches **97.15 % accuracy** and a
**macro F1 of 0.943**; `cover` is the weakest class (F1 0.835). The older 99.49 % figure
below comes from volume 7 alone, which also selected the checkpoint: it is not a test
score and must not be quoted.

## V3 — comparaison toutes séries sur pagetype_v2

Depuis la racine, en PowerShell (Python 3.14, RTX 5090, prévoir environ
6 Go pour les crops et sorties, hors environnement). Utiliser un dossier
de sortie neuf : les runs existants ne sont pas écrasés par l'entraînement.

```powershell
$datasets = Join-Path (Split-Path (Get-Location) -Parent) 'poneglyph-datasets'
$out = "$datasets/pagetype_v3_replay"
$t = 'docker_scripts/train_pagetype_classifier'
python -m venv "$out/.venv"
$p = "$out/.venv/Scripts/python.exe"
& $p -m pip install torch==2.11.0 torchvision==0.26.0 --index-url https://download.pytorch.org/whl/cu128
& $p -m pip install timm==1.0.32 onnx==1.24.0 onnxruntime==1.32.0 onnxscript==0.7.2 numpy==2.5.5 Pillow==13.0.0
& $p -c "import torch; print(torch.cuda.get_device_name(),torch.ones(32,device='cuda').sum().item())"
mkdir "$out/weights", "$out/baseline"
foreach ($id in 'mobilenetv4_conv_small.e2400_r224_in1k','mobilenetv3_large_100.ra_in1k','mobilenetv3_small_100.lamb_in1k') {
    curl.exe -fL "https://huggingface.co/timm/$id/resolve/main/model.safetensors" -o "$out/weights/$id.safetensors"
}
curl.exe -fL 'https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier/resolve/5830f91ae3524a7a9da8d33a7a1b5242b677e5f1/page_type_classifier.onnx' -o "$out/baseline/page_type_classifier.onnx"
& $p "$t/prepare_v3.py" "$datasets/pagetype_v2" $out
& $p -u "$t/train_v3.py" $out --epochs 10 --seed 42 --batch 256
& $p -u "$t/score_v3.py" $out
```

Le cache RGB uint8 de 256² est chargé en VRAM. `split.json` fixe 106 tomes
d'apprentissage, 8 de validation et 15 de test, dont T07. Les ensembles
sont disjoints par tome ; aucune série n'est entièrement exclue du train.
Les poids ImageNet sont contrôlés par SHA-256. Le seed ne garantit pas
l'identité bit à bit des calculs CUDA. `--runs v4 v4-title v3-large control-small`
permet de limiter les deux dernières commandes à certains modèles (ajouter
`baseline` au scoring pour inclure la référence).

La sélection par run maximise le macro-F1 de validation, puis minimise
les suppressions erronées, puis maximise le F1 cover. `v4-title` sépare
les titres de chapitre et doubles pages de titre des couvertures externes,
puis additionne leurs masses de probabilité dans le graphe (log-sum-exp).
Les quatre ONNX FP32 gardent le contrat v1 décrit ci-dessous. Le scoring
réexécute les ONNX sur les mêmes crops de test, ajoute `test` aux
`metrics.json` et écrit les logits dans l'ordre de `pages.json` → `test`.
Le seuil de suppression est strictement supérieur à 0,90 ; le sommaire
choisi est le plus probable parmi les candidats à au moins 0,80.
Les mesures Pillow/ORT CPU ne remplacent pas une validation Canvas/WebGPU.

## Historical MobileNetV3-Small workflow

Fine-tunes a light `MobileNetV3-Small` classifier for the page types labelled
by `scripts/pagetype_labelizer`:

- `cover`
- `story_page`
- `annexe`
- `summary`

The training set is read directly from the labelizer dataset. Original CBZ
archives are never read during training: only the extracted page images and
their `labels.json` are used.

## First baseline

From the repository root:

```powershell
python docker_scripts/train_pagetype_classifier/train.py `
  --held-out-volume "One Piece T07" `
  --epochs 25 `
  --batch-size 64
```

The held-out volume is never used for gradient updates, but it selects the checkpoint:
it is a validation set. `train_final.py` must not train on it.

## Outputs

Each run is written to `runs/<timestamp>/`:

- `best.pt`: selected checkpoint (highest macro F1, then cover F1, on the held-out tome)
- `last.pt`: checkpoint at the final epoch
- `metrics.json`: full validation report and training configuration
- `history.json`: per-epoch losses and metrics
- `page_type_classifier.onnx`: static FP32 ONNX model
- `page_type_classifier.metadata.json`: class order and preprocessing contract

The exported ONNX graph has a single `input` tensor `[1, 3, 224, 224]` and a
`logits` output `[1, 4]`. Preprocessing is RGB, resize to `256`, center crop
to `224`, then ImageNet mean/std normalization. This model remains deliberately
small enough for a later `onnxruntime-web` WebGPU/WASM worker.

## Important interpretation

This baseline has only a few dozen `cover` examples. Read the held-out cover
recall and confusion matrix as an early signal, not a release metric. Keep
labelling diverse tomes, covers, color pages, title spreads and annexes before
freezing a browser threshold.

## Final model after validation

Once a held-out-volume run has selected an epoch count, train the deployment
candidate on every labelled page except the validation tome. This deliberately
has no new validation claim: its evidence remains the referenced held-out run.

```powershell
python docker_scripts/train_pagetype_classifier/train_final.py `
  --selection-metrics docker_scripts/train_pagetype_classifier/runs/<validation-run>/metrics.json `
  --epochs <best_epoch>
```

## Historical dataset and validation (One Piece volumes 1 to 7)

- **Hugging Face Model:** [Remidesbois/poneglyph-mobilenetv3-page-classifier](https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier)

### Dataset Annoté (1 415 pages)

| Tome | Total Pages | Story Page | Annexe | Cover | Summary |
| :--- | :---: | :---: | :---: | :---: | :---: |
| One Piece T01 | 210 | 187 | 15 | 7 | 1 |
| One Piece T02 | 211 | 167 | 33 | 10 | 1 |
| One Piece T03 | 213 | 172 | 31 | 9 | 1 |
| One Piece T04 | 196 | 165 | 21 | 9 | 1 |
| One Piece T05 | 196 | 164 | 22 | 9 | 1 |
| One Piece T06 | 193 | 158 | 25 | 9 | 1 |
| **One Piece T07 (validation)** | **196** | **164** | **22** | **9** | **1** |
| **TOTAL** | **1 415** | **1 177** | **169** | **62** | **7** |

### Validation metrics (volume 7, 196 pages)

This volume selected the checkpoint, so these values are optimistic.

- **Accuracy:** **99.49%** (195 / 196)
- **Macro F1:** **0.9845**
- **Loss:** **0.0476**

| Classe | Support | Précision | Rappel | F1-Score |
| :--- | :---: | :---: | :---: | :---: |
| `annexe` | 22 | 100.0% | 100.0% | 1.000 |
| `summary` | 1 | 100.0% | 100.0% | 1.000 |
| `story_page` | 164 | 99.39% | 100.0% | 0.997 |
| `cover` | 9 | 100.0% | 88.89% | 0.941 |

#### Matrice de Confusion

```
               Classes Prédites
               cover   story_page   annexe   summary
cover            8         1           0        0
story_page       0       164           0        0
annexe           0         0          22        0
summary          0         0           0        1
```

