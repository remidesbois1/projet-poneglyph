# Ordre de lecture (ReaderNet)

Entraîne les deux réseaux de `ordering.onnx` : l'ordre des cases d'une page et l'ordre
des bulles d'une case. Le fonctionnement et les mesures sont dans
[`documentation/reading_order_ml.md`](../../documentation/reading_order_ml.md).

```powershell
python -m pip install -r docker_scripts/train_reading_order/requirements.txt
python docker_scripts/train_reading_order/train_rankers.py
```

Entrées, créées par `scripts/polygon_case_annotator` et gardées hors de git :

- `polygon_annotations.json` : contours et ordre des cases, avec le split de chaque page ;
- `cache/dataset.json` : boîtes et ordre des bulles.

D'autres chemins se donnent avec `--annotations` et `--bubbles`. Un processeur suffit, en
moins d'une minute.

Sorties dans `outputs/{panel,bubble}_order/` : le modèle ONNX et `metrics.json`. Le checkpoint
est choisi sur `val` ; seule la partie `test` donne une mesure indépendante.

```powershell
# Noter un modèle déjà fusionné, avec les contours annotés puis avec les rectangles du site
python docker_scripts/train_reading_order/train_rankers.py --evaluate ordering.onnx
python docker_scripts/train_reading_order/train_rankers.py --evaluate ordering.onnx --boxes
# Fusionner et préparer la publication
python docker_scripts/package_readernet_models/build_package.py
```

`features.py` reproduit les mesures géométriques de `frontend/src/lib/readerNet.js`. Le test
`feature_parity.mjs` exécute ce module et échoue si les deux codes diffèrent. Après un
changement voulu du module : modifier `features.py`, lancer `node feature_parity.mjs --write`,
puis réentraîner.
