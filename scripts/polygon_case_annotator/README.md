# Annotateur de cases polygonales

Annote les cases d'une page en quadrilatères et leur ordre de lecture. Lancer depuis la racine du projet :

```powershell
python scripts/polygon_case_annotator/annotator.py
```

Pour que l’outil télécharge lui-même les pages depuis Supabase et les images
hébergées par les URLs Cloudflare R2 :

```powershell
pip install -r scripts/polygon_case_annotator/requirements.txt
python scripts/polygon_case_annotator/annotator.py --sync
```

Les variables `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` sont lues dans le `.env` du projet. Pour les références privées
`r2://`, les variables `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY` et `R2_PAGES_BUCKET_NAME` sont lues dans `backend/.env`. Les images sont mises en
cache dans le dossier du dataset et ne sont pas retéléchargées à chaque fois.
Le module autonome est aussi disponible via
`python scripts/polygon_case_annotator/sync_r2.py`.

## Répartition des pages

Chaque page garde son split (`train`, `val`, `test` ou `blind`) dans le fichier d'annotations.
Une page déjà annotée ne change jamais de split ; une nouvelle page suit celui de son
tome (`docker_scripts/common_training/split_manifest.json`). `Exporter YOLO` écrit ces
trois premiers dossiers. Les pages des tomes aveugles ne sont pas exportées.

`polygon_annotations.json` et `cache/` contiennent des données de l'œuvre : ils restent hors de
git. Le fichier d'annotations est unique : le sauvegarder dans un stockage privé.

## Entraîner les modèles

Après `Exporter YOLO` vers `scripts/polygon_case_annotator/dataset` :

```powershell
python scripts/polygon_case_annotator/train_polygon.py --epochs 100 --imgsz 1504 --batch 2
```

Le meilleur poids est copié dans `models/latest_polygon_seg.pt`. L'entraînement en conteneur
et la publication sont décrits dans `docker_scripts/train_polygon_panel`. L'ordre des cases
et des bulles s'entraîne avec `docker_scripts/train_reading_order`.

## Utilisation

- `Analyser page · ReaderNet` annote la page affichée avec le détecteur du site, téléchargé
  à une révision fixe puis vérifié.
- `Analyser page · dernier modèle local` utilise `--model`, ou le dernier poids entraîné.
- `Ajouter 4 points` crée un quadrilatère ; les sommets gardent l'ordre des clics.
- Glisser un sommet le déplace, avec un zoom centré sur lui ; glisser l'intérieur déplace
  la case.
- Un sommet s'accroche au pixel sombre le plus proche, dans un rayon de 8 pixels. `Maj`
  désactive cet aimant.
- `↑`, `↓` et le tri automatique règlent l'ordre de lecture.

Options :

```powershell
python scripts/polygon_case_annotator/annotator.py --dataset chemin/dataset.json --model chemin/best.pt
```
