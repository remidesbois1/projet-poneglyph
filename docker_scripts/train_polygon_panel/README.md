# Détecteur de cases (YOLO11-seg)

Entraîne le détecteur de cases à partir des annotations polygonales de
`scripts/polygon_case_annotator`. Le modèle utilisé par le site est
`panel_detector.onnx` dans
[`Remidesbois/poneglyph-readernet`](https://huggingface.co/Remidesbois/poneglyph-readernet).

Les pages ne sont jamais copiées dans l'image Docker : le dataset est monté au
lancement. `build_and_push.bat` refuse de construire ou de pousser une image qui
contiendrait des pages, des poids ou un fichier `.env`.

## Entraîner en local

```powershell
# 1. Exporter le dataset depuis l'annotateur (bouton « Exporter YOLO »)
python scripts/polygon_case_annotator/annotator.py
# 2. Construire l'image, vérifier, puis entraîner
$env:IMAGE = "yolo11-seg-panel-poneglyph:local"
python docker_scripts/common_training/docker_guard.py --dockerfile docker_scripts/train_polygon_panel/Dockerfile --context . --tag $env:IMAGE
docker_scripts\train_polygon_panel\run_pipeline.bat --dry-run
docker_scripts\train_polygon_panel\run_pipeline.bat
```

Sur RunPod, copier le dataset exporté sur un volume **privé** monté dans
`/workspace/dataset`, et définir `TRAINING_PROVIDER=runpod`, `RUNPOD_API_KEY`,
`RUNPOD_POD_ID` et `RUNPOD_TERMINATE_ON_EXIT=1` pour arrêter le pod à la fin.

Variables : `POLYGON_EPOCHS=100`, `POLYGON_IMGSZ=1504`, `POLYGON_BATCH=-1`,
`POLYGON_WORKERS=12`, `POLYGON_DEVICE=0`, `POLYGON_CACHE_RAM=1`.

## Évaluation

L'export répartit des tomes entiers entre `train`, `val` et `test`. `val` choisit le
checkpoint ; les scores publiés viennent de `test`. Sans page de test, ils viennent
de `val` et la fiche le dit. Les nombres de pages sont donnés par split.

## Publication

Désactivée par défaut. `POLYGON_SKIP_UPLOAD=0`, `HF_TOKEN` et `HF_REPO` publient
seulement `weights/best.pt`, `panel_detector.onnx`, `metrics_report.json` et la fiche,
dans un dépôt privé sauf si `HF_PRIVATE=0`. Les courbes, images de validation et
prédictions d'Ultralytics montrent les pages : elles restent dans `outputs/runs/`.
