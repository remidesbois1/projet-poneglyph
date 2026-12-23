# Annotateur de Lignes de Bulles (One Piece / Poneglyph)

Outil d'annotation haute productivité conçu pour créer et corriger les boîtes englobantes des lignes de texte à l'intérieur des bulles de manga, afin de ré-entraîner le détecteur de lignes **YOLO26n** (utilisé en amont de **PP-OCRv6** dans [`Remidesbois/poneglyph-ppocrv6-small-line-rec-fr`](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr)).

---

## 🚀 Démarrage Rapide

Préparation, une seule fois, depuis la racine du projet :

```powershell
python -m pip install -r scripts/bubble_line_annotator/requirements.txt
npm install   # fournit onnxruntime-web, utilisé par la détection dans le navigateur
```

Le détecteur est téléchargé au premier lancement, à une révision fixe, puis vérifié
par son empreinte SHA-256. Les images et le fichier `bubble_line_annotations.json`
contiennent des textes de l'œuvre : ils restent locaux, hors de git. Sauvegardez ce
fichier dans un stockage privé, c'est la seule copie des annotations.

Pour récupérer les bulles validées sans l'export Falcon local :

```powershell
python scripts/bubble_line_annotator/sync_bubbles.py
python scripts/bubble_line_annotator/annotator.py --dataset scripts/bubble_line_annotator/dataset
```

### Option 1 : Double-clic sous Windows
Double-cliquez simplement sur :
```powershell
scripts/bubble_line_annotator/start_annotator.bat
```

### Option 2 : Ligne de commande
Depuis la racine du projet :
```powershell
python scripts/bubble_line_annotator/annotator.py
```
L'outil démarre un serveur local haute performance et ouvre automatiquement votre navigateur sur **`http://127.0.0.1:8765`**.

Options en ligne de commande :
- `--port 8765` : modifier le port local (auto-détection du prochain port libre si occupé).
- `--dataset chemin/vers/dossier` : charger un dossier d'images de bulles spécifique (par défaut, détecte automatiquement les 9 707 bulles locales de `docker_scripts/finetune_falcon_ocr/dataset`).
- `--annotations chemin/annotations.json` : spécifier le fichier JSON de sauvegarde.
- `--no-browser` : ne pas ouvrir automatiquement la fenêtre du navigateur.

---

## 🎨 Philosophie UI / UX & Fonctionnalités

Conçu pour permettre d'annoter des centaines de bulles en un temps record avec un confort visuel maximal :

1. **Rien n'est pré-fait par défaut** :
   - Lorsque vous arrivez sur une bulle non encore annotée, elle est vierge (aucune boîte fantôme non désirée).
2. **Bouton « Annoter automatiquement » (Raccourci `A` ou `Espace`)** :
   - Exécute le modèle de base ONNX (`bubble_line_detector_yolo26n.onnx`) directement dans le navigateur via WebGPU/WASM (ou via le backend) en ~15 ms.
   - Les boîtes détectées sont dédupliquées par NMS, ordonnées de haut en bas, et apparaissent prêtes à être corrigées.
3. **Édition chirurgicale & intuitive** :
   - **Tracer** : Cliquez et glissez sur l'image pour tracer une nouvelle boîte de ligne.
   - **Redimensionner** : 8 poignées interactives (coins et côtés) avec curseurs directionnels.
   - **Déplacer** : Cliquez et glissez l'intérieur de la boîte, ou ajustez au pixel près avec les flèches du clavier (`↑`, `↓`, `←`, `→` de 1px, ou avec `Shift` de 5px).
   - **Scinder (`S`)** : Divise la boîte sélectionnée horizontalement en 2 lignes (très utile quand le modèle a fusionné 2 lignes).
   - **Fusionner (`M`)** : Fusionne 2 boîtes en une seule englobante.
   - **Trier (`T`)** : Réordonne instantanément les lignes de haut en bas.
4. **Prévisualisation Stitched PP-OCRv6 en direct** :
   - Affiche en temps réel le crop horizontal reconstitué tel qu'il sera fourni au modèle OCR PP-OCRv6 (lignes découpées et concaténées de gauche à droite).
   - Permet de vérifier immédiatement si du texte est rogné ou si les marges sont trop serrées.
5. **Affichage du texte cible (Transcript)** :
   - Présente le texte réel de la bulle pour savoir instantanément combien de lignes et quels mots sont attendus.
6. **Sauvegarde atomique & Annuler/Rétablir** :
   - Sauvegarde automatique en temps réel dans `scripts/bubble_line_annotator/bubble_line_annotations.json`.
   - Historique complet (`Ctrl+Z` / `Ctrl+Y`).

---

## ⌨️ Raccourcis Clavier

| Raccourci | Action |
|---|---|
| <kbd>A</kbd> ou <kbd>Espace</kbd> | **Annoter automatiquement** la bulle avec le modèle YOLO |
| <kbd>D</kbd> ou <kbd>→</kbd> | **Bulle suivante** (sauvegarde automatique) |
| <kbd>Q</kbd> ou <kbd>←</kbd> | **Bulle précédente** (sauvegarde automatique) |
| <kbd>V</kbd> | **Valider** la bulle et passer à la suivante |
| <kbd>X</kbd> | Marquer la bulle comme **vide / sans texte** |
| <kbd>Suppr</kbd> / <kbd>Retour</kbd> | **Supprimer** la ligne sélectionnée |
| <kbd>S</kbd> | **Scinder** la boîte en 2 lignes |
| <kbd>M</kbd> | **Fusionner** les lignes |
| <kbd>T</kbd> | **Trier** l'ordre de lecture (haut → bas) |
| <kbd>C</kbd> | **Effacer tout** sur cette bulle |
| <kbd>F</kbd> | **Adapter** l'image à l'écran (Fit zoom) |
| <kbd>Molette</kbd> | **Zoom** centré sur la souris |
| <kbd>Espace</kbd> + Clic-glisser | **Déplacer la vue** (panoramique) |
| <kbd>Flèches</kbd> | Déplacer la boîte de 1px (avec Shift: 5px) |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | **Annuler** (Undo) |
| <kbd>Ctrl</kbd> + <kbd>Y</kbd> | **Rétablir** (Redo) |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Forcer la sauvegarde |
| <kbd>?</kbd> | Afficher l'aide des raccourcis |

---

## 📦 Exportation et Ré-entraînement

### 1. Exporter le dataset YOLO
Dans l'interface, cliquez sur le bouton vert **« Exporter YOLO »** (ou lancez en ligne de commande `python scripts/bubble_line_annotator/export_yolo.py`).

Cela génère l'arborescence standard directement exploitable dans `scripts/bubble_line_dataset/dataset` :
```text
scripts/bubble_line_dataset/dataset/
├── images/
│   ├── train/
│   ├── val/
│   └── test/
├── labels/
│   ├── train/
│   ├── val/
│   └── test/
└── data.yaml
```

La répartition suit celle du dataset source (tomes entiers). Les bulles de test
restent dans `test/` et ne servent jamais à l'entraînement.

Chaque fichier de label contient les coordonnées normalisées YOLO pour la classe `0` (`line`) :
```text
0 0.501234 0.324567 0.852100 0.184500
```

### 2. Lancer le ré-entraînement du détecteur
Lancez le conteneur Docker dédié, qui monte le dataset exporté :
```powershell
docker_scripts\train_bubble_line_detector\build_image.bat
docker_scripts\train_bubble_line_detector\run_pipeline.bat --epochs 100 --imgsz 1024 --batch 16
```

