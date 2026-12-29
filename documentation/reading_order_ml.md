# Ordre de lecture : ReaderNet

Le navigateur calcule l'ordre de lecture avec
[`Remidesbois/poneglyph-readernet`](https://huggingface.co/Remidesbois/poneglyph-readernet),
en service depuis le 27 août 2026. La révision exacte et les empreintes des fichiers sont dans
`packages/shared/src/model-registry.json`. Le code est dans
`frontend/src/lib/readerNet.js`, exécuté par le worker du site et par le serveur MCP.

## Modèles

| Fichier | Rôle | Entraînement |
|---|---|---|
| `bubble_detector.onnx` | YOLO26n, détecte les bulles | [`retrain_ppocr_pipeline`](../docker_scripts/retrain_ppocr_pipeline/README.md) |
| `panel_detector.onnx` | YOLO11n-seg, détecte les cases | [`train_polygon_panel`](../docker_scripts/train_polygon_panel/README.md) |
| `ordering.onnx` | deux petits réseaux : ordre des cases (96 mesures par paire) et ordre des bulles d'une case (102 mesures) | [`train_reading_order`](../docker_scripts/train_reading_order/README.md) |

## Calcul de l'ordre

1. Détecter les cases et les bulles.
2. Pour chaque paire de cases `(A, B)`, dans les deux sens, estimer la probabilité que `A`
   soit lue avant `B`. Le score d'une case est la somme de ses probabilités ; l'ordre
   suit les scores décroissants.
3. Rattacher chaque bulle à la case qui contient son centre. Si plusieurs cases le
   contiennent, prendre la plus petite ; si aucune ne le contient, la plus proche.
4. Classer les bulles de la même façon, à l'intérieur de chaque case seulement. Aucun
   modèle ne trie les bulles de toute la page.
5. Sans modèle d'ordre ou sans case exploitable, trier les bulles de droite à gauche par
   bandes horizontales.

Le navigateur remplace le contour d'une case par son rectangle. Les scores mesurés avec les
polygones annotés sont donc légèrement différents de ceux du site.

Avec les OCR de page entière dans le cloud, l'ordre renvoyé par l'OCR est conservé : les
détections servent seulement à corriger les boîtes.

## Mesures

Sur les 51 pages de validation, avec les cases annotées :

| Mesure | Résultat |
|---|---:|
| Pages dont toutes les cases sont dans le bon ordre | 51 / 51 |
| Cases à plusieurs bulles entièrement dans le bon ordre, bulles du détecteur | 132 / 138 |
| Même mesure avec les rectangles utilisés par le site | 131 / 139 |
| Même mesure avec les cases détectées et les bulles annotées | 125 / 139 |

Ces pages ont aussi servi à choisir les modèles : ce n'est pas un test indépendant.

## Réentraîner

Les annotations sont faites avec
[`scripts/polygon_case_annotator`](../scripts/polygon_case_annotator/README.md). Le split de
chaque page y est enregistré et ne change plus. L'entraînement prend moins d'une minute
sur un processeur :

```powershell
python -m pip install -r docker_scripts/train_reading_order/requirements.txt
python docker_scripts/train_reading_order/train_rankers.py
python docker_scripts/package_readernet_models/build_package.py
```

`build_package.py` réunit les deux réseaux dans `ordering.onnx`, reprend les détecteurs publiés
en vérifiant leur empreinte, contrôle l'égalité numérique et écrit la fiche. Ajouter
`--publish` pour l'envoyer, puis inscrire la nouvelle révision dans le registre.

Le code d'entraînement d'origine avait été perdu. Il a été reconstruit à partir du modèle
publié : le nombre de paires et la normalisation sont identiques, et l'évaluation du modèle
en service redonne exactement 51/51 et 131/139. Un nouvel entraînement complet donne
51/51 et 131/138.

Après toute modification des mesures géométriques du worker, lancer
`node docker_scripts/train_reading_order/feature_parity.mjs` : le script compare le
worker au code Python.

L'ancien système (modèles OneShot, régression logistique) est décrit dans
[`reading_order_experiments.md`](reading_order_experiments.md).
