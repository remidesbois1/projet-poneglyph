# -*- coding: utf-8 -*-
"""Annotateur de lignes de bulles pour One Piece / Poneglyph.

Lance un serveur web local ultra-rapide avec une interface moderne,
détection YOLO automatique intégrée et export vers YOLO format prêt à l'entraînement.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
SCRIPT_DIR = Path(__file__).resolve().parent
WEB_DIR = SCRIPT_DIR / "web"
MODELS_DIR = SCRIPT_DIR / "models"
MODEL_FILE = MODELS_DIR / "bubble_line_detector_yolo26n.onnx"
HF_MODEL_URL = (
    "https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/resolve/"
    "a6dddec384c76a1ac3c2125f92403e775a3929d7/onnx/bubble_line_detector_yolo26n.onnx"
)
MODEL_SHA256 = "b8a7d12cbb65ce4028cd1b49fabf01b14a0ca3f28ff9509387524f648f183505"
# The browser runtime comes from `npm install` at the repository root: it is not versioned here.
ORT_DIST = ROOT_DIR / "node_modules" / "onnxruntime-web" / "dist"
DEFAULT_ANNOTATIONS = SCRIPT_DIR / "bubble_line_annotations.json"
DEFAULT_DATASET = ROOT_DIR / "docker_scripts" / "finetune_falcon_ocr" / "dataset"
DEFAULT_EXPORT_DIR = ROOT_DIR / "scripts" / "bubble_line_dataset" / "dataset"

_ONNX_SESSION = None

def get_onnx_session():
    global _ONNX_SESSION
    if _ONNX_SESSION is None and MODEL_FILE.exists():
        try:
            import onnxruntime as ort
            # Use CPUExecutionProvider for instant, crash-free execution
            _ONNX_SESSION = ort.InferenceSession(str(MODEL_FILE), providers=["CPUExecutionProvider"])
        except Exception as e:
            print(f"[WARN] onnxruntime python non disponible : {e}")
            _ONNX_SESSION = None
    return _ONNX_SESSION

def run_yolo_detection(image_path: Path, conf: float = 0.20, iou: float = 0.75, pad: int = 2) -> list[dict[str, Any]]:
    session = get_onnx_session()
    if session is not None:
        try:
            from PIL import Image
            import numpy as np

            im = Image.open(image_path).convert("RGB")
            img_w, img_h = im.size
            target = 1024
            scale = min(target / img_w, target / img_h)
            nw = int(round(img_w * scale))
            nh = int(round(img_h * scale))
            pad_x = (target - nw) / 2
            pad_y = (target - nh) / 2

            resized = im.resize((nw, nh), Image.Resampling.BILINEAR)
            canvas = Image.new("RGB", (target, target), (128, 128, 128))
            canvas.paste(resized, (int(round(pad_x)), int(round(pad_y))))

            arr = np.array(canvas, dtype=np.float32) / 255.0
            arr = np.transpose(arr, (2, 0, 1))
            arr = np.expand_dims(arr, 0)

            out = session.run(None, {"images": arr})[0]
            raw = out[0]
            boxes = []
            for row in raw:
                score = float(row[4])
                if score < conf:
                    continue
                x1 = max(0.0, min((float(row[0]) - pad_x) / scale, float(img_w)))
                y1 = max(0.0, min((float(row[1]) - pad_y) / scale, float(img_h)))
                x2 = max(0.0, min((float(row[2]) - pad_x) / scale, float(img_w)))
                y2 = max(0.0, min((float(row[3]) - pad_y) / scale, float(img_h)))

                x1 = max(0.0, x1 - pad)
                y1 = max(0.0, y1 - pad)
                x2 = min(float(img_w), x2 + pad)
                y2 = min(float(img_h), y2 + pad)
                if (x2 - x1) >= 3 and (y2 - y1) >= 3:
                    boxes.append({
                        "id": f"line_{len(boxes) + 1}",
                        "x1": round(x1),
                        "y1": round(y1),
                        "x2": round(x2),
                        "y2": round(y2),
                        "conf": round(score, 3),
                    })

            # Deduplication
            kept = []
            boxes.sort(key=lambda b: b["conf"], reverse=True)
            for b in boxes:
                overlap = False
                for k in kept:
                    xA = max(b["x1"], k["x1"])
                    yA = max(b["y1"], k["y1"])
                    xB = min(b["x2"], k["x2"])
                    yB = min(b["y2"], k["y2"])
                    inter = max(0, xB - xA) * max(0, yB - yA)
                    union = (b["x2"] - b["x1"]) * (b["y2"] - b["y1"]) + (k["x2"] - k["x1"]) * (k["y2"] - k["y1"]) - inter
                    if union > 0 and (inter / union) >= iou:
                        overlap = True
                        break
                if not overlap:
                    kept.append(b)

            kept.sort(key=lambda b: (b["y1"] + b["y2"]) / 2)
            return kept
        except Exception as e:
            print(f"[WARN] Inférence Python a échoué: {e}, repli sur Node.js")

    # Node.js fallback
    detect_script = SCRIPT_DIR / "detect_cli.js"
    if detect_script.exists():
        try:
            proc = subprocess.run(
                ["node", str(detect_script), str(image_path), str(conf), str(iou), str(pad)],
                capture_output=True,
                text=True,
                timeout=15,
            )
            if proc.returncode == 0:
                res = json.loads(proc.stdout.strip())
                return res.get("boxes", [])
        except Exception as e:
            print(f"[WARN] Repli Node.js a échoué: {e}")

    return []


class BubbleDatasetManager:
    """Gère le chargement, l'indexation et la persistance des bulles et de leurs annotations."""

    def __init__(self, dataset_dir: Path, annotations_file: Path = DEFAULT_ANNOTATIONS):
        self.dataset_dir = dataset_dir
        self.annotations_file = annotations_file
        self.bubbles: list[dict[str, Any]] = []
        self.bubbles_by_id: dict[str, dict[str, Any]] = {}
        self.annotations: dict[str, dict[str, Any]] = {}
        self.lock = threading.Lock()

        self.load_annotations()
        self.scan_dataset()

    def load_annotations(self):
        if self.annotations_file.exists():
            try:
                with self.annotations_file.open("r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.annotations = data.get("annotations", {})
            except Exception as e:
                print(f"[WARN] Erreur lecture {self.annotations_file}: {e}")
                self.annotations = {}
        else:
            self.annotations = {}

    def save_annotations(self):
        with self.lock:
            payload = {
                "dataset_source": str(self.dataset_dir),
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "stats": self.get_stats(),
                "annotations": self.annotations,
            }
            tmp_path = self.annotations_file.with_suffix(".tmp")
            with tmp_path.open("w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
                f.write("\n")
            tmp_path.replace(self.annotations_file)

    def scan_dataset(self):
        with self.lock:
            self.bubbles = []
            self.bubbles_by_id = {}

            if not self.dataset_dir.exists():
                print(f"[WARN] Dossier dataset introuvable: {self.dataset_dir}")
                return

            # Check if metadata.jsonl files exist (e.g. from train/val/test splits)
            metadata_files = list(self.dataset_dir.glob("**/metadata.jsonl"))
            if metadata_files:
                for meta_path in sorted(metadata_files):
                    try:
                        with meta_path.open("r", encoding="utf-8") as f:
                            for line in f:
                                line = line.strip()
                                if not line:
                                    continue
                                item = json.loads(line)
                                b_id = str(item.get("id"))
                                if b_id in self.bubbles_by_id:
                                    continue

                                # Merge with saved annotations if any
                                saved = self.annotations.get(b_id, {})
                                status = saved.get("status", "unannotated")
                                lines = saved.get("lines", [])

                                bubble_record = {
                                    "id": b_id,
                                    "page_id": str(item.get("page_id", "")),
                                    "image_file": item.get("image_file", ""),
                                    "text": item.get("text", ""),
                                    "width": item.get("width", 0),
                                    "height": item.get("height", 0),
                                    "split": item.get("split", meta_path.parent.name),
                                    "status": status,
                                    "lines": lines,
                                }
                                self.bubbles.append(bubble_record)
                                self.bubbles_by_id[b_id] = bubble_record
                    except Exception as e:
                        print(f"[WARN] Erreur lecture {meta_path}: {e}")

            # Check manifest.json
            elif (self.dataset_dir / "manifest.json").exists():
                try:
                    with (self.dataset_dir / "manifest.json").open("r", encoding="utf-8") as f:
                        data = json.load(f)
                    items = data if isinstance(data, list) else data.get("samples", [])
                    for item in items:
                        b_id = str(item.get("id"))
                        saved = self.annotations.get(b_id, {})
                        bubble_record = {
                            "id": b_id,
                            "page_id": str(item.get("page_id", "")),
                            "image_file": item.get("image_file", ""),
                            "text": item.get("text", ""),
                            "width": item.get("width", 0),
                            "height": item.get("height", 0),
                            "split": item.get("split", "train"),
                            "status": saved.get("status", "unannotated"),
                            "lines": saved.get("lines", []),
                        }
                        self.bubbles.append(bubble_record)
                        self.bubbles_by_id[b_id] = bubble_record
                except Exception as e:
                    print(f"[WARN] Erreur manifest: {e}")

            # Fallback: scan directly for image files
            if not self.bubbles:
                img_extensions = {".png", ".jpg", ".jpeg", ".webp"}
                for root, _, files in os.walk(self.dataset_dir):
                    for file in files:
                        ext = Path(file).suffix.lower()
                        if ext in img_extensions:
                            full_path = Path(root) / file
                            rel_path = full_path.relative_to(self.dataset_dir)
                            b_id = full_path.stem
                            saved = self.annotations.get(b_id, {})
                            bubble_record = {
                                "id": b_id,
                                "page_id": "",
                                "image_file": str(rel_path).replace("\\", "/"),
                                "text": "",
                                "width": 0,
                                "height": 0,
                                "split": "train",
                                "status": saved.get("status", "unannotated"),
                                "lines": saved.get("lines", []),
                            }
                            self.bubbles.append(bubble_record)
                            self.bubbles_by_id[b_id] = bubble_record

            print(f"[INFO] {len(self.bubbles)} bulles indexées depuis {self.dataset_dir}")

    def get_stats(self) -> dict[str, int]:
        total = len(self.bubbles)
        validated = sum(1 for b in self.bubbles if b.get("status") == "validated")
        auto = sum(1 for b in self.bubbles if b.get("status") == "auto_detected")
        empty = sum(1 for b in self.bubbles if b.get("status") == "empty")
        lines_count = sum(len(b.get("lines", [])) for b in self.bubbles)

        return {
            "total": total,
            "validated": validated,
            "auto": auto,
            "empty": empty,
            "unannotated": total - (validated + auto + empty),
            "lines_count": lines_count,
        }

    def update_bubble_annotation(self, bubble_id: str, lines: list[dict], status: str) -> dict[str, Any]:
        with self.lock:
            bubble = self.bubbles_by_id.get(bubble_id)
            if not bubble:
                raise KeyError(f"Bulle {bubble_id} introuvable.")

            bubble["lines"] = lines
            bubble["status"] = status

            self.annotations[bubble_id] = {
                "id": bubble_id,
                "page_id": bubble.get("page_id"),
                "image_file": bubble.get("image_file"),
                "text": bubble.get("text"),
                "width": bubble.get("width"),
                "height": bubble.get("height"),
                "split": bubble.get("split"),
                "status": status,
                "lines": lines,
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }

        self.save_annotations()
        return bubble


class AnnotatorRequestHandler(SimpleHTTPRequestHandler):
    """Serveur HTTP gérant les fichiers statiques de l'UI et les endpoints d'API."""

    dataset_manager: BubbleDatasetManager

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # Static assets routing
        if path == "/":
            return self.serve_file(WEB_DIR / "index.html", "text/html")
        elif path == "/style.css":
            return self.serve_file(WEB_DIR / "style.css", "text/css")
        elif path == "/app.js":
            return self.serve_file(WEB_DIR / "app.js", "application/javascript")
        elif path == "/ort.all.min.js":
            return self.serve_file(ORT_DIST / "ort.all.min.js", "application/javascript")
        elif path.startswith("/wasm/"):
            filename = Path(path).name
            runtime_file = ORT_DIST / filename
            if filename.startswith("ort-wasm") and runtime_file.exists():
                return self.serve_file(runtime_file, "text/javascript" if filename.endswith(".mjs") else "application/wasm")
            return self.send_error(HTTPStatus.NOT_FOUND, "WASM file not found")
        elif path.startswith("/models/"):
            filename = Path(path).name
            model_file = MODELS_DIR / filename
            if model_file.exists():
                return self.serve_file(model_file, "application/octet-stream")
            return self.send_error(HTTPStatus.NOT_FOUND, "Model file not found")

        # API Endpoints
        elif path == "/api/status":
            stats = self.dataset_manager.get_stats()
            return self.send_json({
                "status": "ok",
                "stats": stats,
                "dataset_dir": str(self.dataset_manager.dataset_dir),
                "model_available": MODEL_FILE.exists(),
            })

        elif path == "/api/bubbles":
            page = int(query.get("page", [1])[0])
            limit = int(query.get("limit", [50])[0])
            filter_mode = query.get("filter", ["all"])[0]
            search = query.get("search", [""])[0].lower().strip()

            filtered = self.dataset_manager.bubbles

            # Filtering
            if filter_mode == "unannotated":
                filtered = [b for b in filtered if b.get("status") == "unannotated" and not b.get("lines")]
            elif filter_mode == "auto":
                filtered = [b for b in filtered if b.get("status") == "auto_detected"]
            elif filter_mode == "validated":
                filtered = [b for b in filtered if b.get("status") == "validated"]
            elif filter_mode == "empty":
                filtered = [b for b in filtered if b.get("status") == "empty"]

            # Search
            if search:
                filtered = [
                    b for b in filtered
                    if search in str(b.get("id")).lower()
                    or search in str(b.get("text", "")).lower()
                    or search in str(b.get("page_id", "")).lower()
                ]

            total = len(filtered)
            total_pages = max(1, (total + limit - 1) // limit)
            start_idx = (page - 1) * limit
            end_idx = start_idx + limit
            page_items = filtered[start_idx:end_idx]

            return self.send_json({
                "bubbles": page_items,
                "total": total,
                "page": page,
                "limit": limit,
                "totalPages": total_pages,
                "stats": self.dataset_manager.get_stats(),
                "source": Path(self.dataset_manager.dataset_dir).name,
            })

        elif path == "/api/bubble":
            b_id = query.get("id", [""])[0]
            bubble = self.dataset_manager.bubbles_by_id.get(b_id)
            if bubble:
                return self.send_json(bubble)
            return self.send_error(HTTPStatus.NOT_FOUND, f"Bulle {b_id} introuvable")

        elif path == "/api/image":
            file_param = query.get("file", [""])[0]
            if not file_param:
                return self.send_error(HTTPStatus.BAD_REQUEST, "Paramètre 'file' manquant")

            # Resolve image file in dataset dir
            img_path = self.dataset_manager.dataset_dir / file_param
            if not img_path.exists():
                img_path = self.dataset_manager.dataset_dir / Path(file_param).name
            if not img_path.exists():
                return self.send_error(HTTPStatus.NOT_FOUND, f"Image introuvable : {file_param}")

            mime_type, _ = mimetypes.guess_type(str(img_path))
            return self.serve_file(img_path, mime_type or "image/png")

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        content_length = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_length)
        try:
            body = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
        except Exception:
            body = {}

        if path == "/api/save":
            b_id = body.get("id")
            lines = body.get("lines", [])
            status = body.get("status", "unannotated")
            if not b_id:
                return self.send_error(HTTPStatus.BAD_REQUEST, "ID manquant")

            try:
                updated = self.dataset_manager.update_bubble_annotation(str(b_id), lines, status)
                return self.send_json({"status": "saved", "bubble": updated})
            except Exception as e:
                return self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, str(e))

        elif path == "/api/detect":
            b_id = body.get("id")
            conf = float(body.get("conf", 0.20))
            iou = float(body.get("iou", 0.75))
            pad = int(body.get("pad", 2))

            bubble = self.dataset_manager.bubbles_by_id.get(str(b_id))
            if not bubble:
                return self.send_json({"status": "error", "message": f"Bulle {b_id} introuvable", "boxes": []})

            rel_img = bubble.get("image_file")
            img_path = self.dataset_manager.dataset_dir / rel_img
            if not img_path.exists():
                img_path = self.dataset_manager.dataset_dir / Path(rel_img).name

            if not img_path.exists():
                return self.send_json({"status": "error", "message": f"Image {rel_img} introuvable", "boxes": []})

            try:
                boxes = run_yolo_detection(img_path, conf=conf, iou=iou, pad=pad)
                return self.send_json({"status": "ok", "boxes": boxes})
            except Exception as e:
                return self.send_json({"status": "error", "message": str(e), "boxes": []})

        elif path == "/api/export":
            out_dir = Path(body.get("output_dir") or DEFAULT_EXPORT_DIR)
            only_validated = bool(body.get("only_validated", False))

            try:
                from export_yolo import export_dataset
                summary = export_dataset(
                    annotations_file=self.dataset_manager.annotations_file,
                    output_dir=out_dir,
                    base_image_dir=self.dataset_manager.dataset_dir,
                    only_validated=only_validated,
                )
                return self.send_json(summary)
            except Exception as e:
                return self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, str(e))

        elif path == "/api/load_folder":
            folder = body.get("folder")
            if not folder:
                return self.send_error(HTTPStatus.BAD_REQUEST, "Dossier manquant")
            new_dir = Path(folder)
            if not new_dir.exists():
                return self.send_error(HTTPStatus.NOT_FOUND, f"Dossier introuvable : {folder}")

            self.dataset_manager.dataset_dir = new_dir
            self.dataset_manager.scan_dataset()
            return self.send_json({
                "status": "loaded",
                "total": len(self.dataset_manager.bubbles),
                "stats": self.dataset_manager.get_stats(),
            })

        self.send_error(HTTPStatus.NOT_FOUND, "Endpoint inconnu")

    def serve_file(self, file_path: Path, content_type: str):
        if not file_path.exists():
            return self.send_error(HTTPStatus.NOT_FOUND, f"Fichier {file_path.name} introuvable")

        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, obj: Any):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        # Silence verbose standard requests, log only errors or POSTs
        if args and str(args[0]).startswith("POST"):
            sys.stdout.write(f"  [API] {args[0]} - {args[1]}\n")


def find_free_port(start_port: int = 8765) -> int:
    port = start_port
    while port < start_port + 100:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
        port += 1
    return start_port


def ensure_model_downloaded():
    """Télécharge automatiquement le modèle ONNX de base s'il n'est pas encore en cache."""
    if MODEL_FILE.exists() and MODEL_FILE.stat().st_size > 1000000:
        return
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    print("[INFO] Téléchargement du modèle YOLO26n depuis Hugging Face...")
    print(f"       URL: {HF_MODEL_URL}")
    import urllib.request
    tmp_dest = MODEL_FILE.with_suffix(".tmp")
    try:
        urllib.request.urlretrieve(HF_MODEL_URL, tmp_dest)
        if hashlib.sha256(tmp_dest.read_bytes()).hexdigest() != MODEL_SHA256:
            raise ValueError("empreinte SHA-256 inattendue")
        tmp_dest.replace(MODEL_FILE)
        print(f"[INFO] Modèle téléchargé ({MODEL_FILE.stat().st_size / 1024 / 1024:.2f} MB)")
    except Exception as e:
        print(f"[WARN] Impossible de télécharger automatiquement le modèle : {e}")
        if tmp_dest.exists():
            tmp_dest.unlink()


def main():
    parser = argparse.ArgumentParser(description="Poneglyph - Annotateur de Lignes de Bulles")
    parser.add_argument("--port", type=int, default=8765, help="Port HTTP local (défaut: 8765)")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET, help="Dossier contenant les bulles")
    parser.add_argument("--annotations", type=Path, default=DEFAULT_ANNOTATIONS, help="Fichier JSON d'annotations")
    parser.add_argument("--no-browser", action="store_true", help="Ne pas ouvrir automatiquement le navigateur")
    args = parser.parse_args()

    port = find_free_port(args.port)
    dataset_dir = args.dataset if args.dataset.exists() else (SCRIPT_DIR / "dataset")
    ensure_model_downloaded()

    print()
    print("=" * 68)
    print("  PONEGLYPH - ANNOTATEUR DE LIGNES DE BULLES (ONE PIECE)")
    print("=" * 68)
    print(f"  Dossier bulles : {dataset_dir}")
    print(f"  Annotations    : {args.annotations}")
    print(f"  Modèle ONNX    : {'Présent' if MODEL_FILE.exists() else 'Téléchargement requis'}")
    print("=" * 68)

    manager = BubbleDatasetManager(dataset_dir=dataset_dir, annotations_file=args.annotations)
    AnnotatorRequestHandler.dataset_manager = manager

    server = ThreadingHTTPServer(("127.0.0.1", port), AnnotatorRequestHandler)
    url = f"http://127.0.0.1:{port}"

    print(f"\n  Interface prête : {url}\n")
    print("  Appuyez sur Ctrl+C pour arrêter le serveur.\n")

    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt du serveur.")
        server.server_close()


if __name__ == "__main__":
    main()

