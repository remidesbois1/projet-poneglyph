from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

os.environ["PYTHONUNBUFFERED"] = "1"
sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)

SCRIPT_DIR = Path(__file__).resolve().parent
load_dotenv(SCRIPT_DIR / ".env")
load_dotenv(SCRIPT_DIR.parent / ".env")
# The image is flat; in the repository common_training is one level up.
sys.path[:0] = [str(SCRIPT_DIR), str(SCRIPT_DIR.parent)]
from common_training.artifacts import source_revision  # noqa: E402
from common_training.env import env_bool, step_environment, training_job_id, training_provider  # noqa: E402
from common_training.provider import provider_from_env  # noqa: E402
from common_training.publish_guard import publish_folder  # noqa: E402

DATASET_DIR = Path(os.getenv("POLYGON_DATASET_DIR", "/workspace/dataset"))
OUTPUT_DIR = Path(os.getenv("POLYGON_OUTPUT_DIR", "/workspace/outputs_polygon_panel"))
HF_REPO = os.getenv("HF_REPO", "Remidesbois/poneglyph-panel-detector-fr")
DEFAULT_MODEL = os.getenv("POLYGON_MODEL", "yolo11n-seg.pt")
_FLAT = SCRIPT_DIR / "train_polygon.py"
TRAIN_SCRIPT = str(_FLAT if _FLAT.exists() else SCRIPT_DIR.parents[1] / "scripts/polygon_case_annotator/train_polygon.py")


def json_safe(value: Any) -> Any:
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, dict):
        return {str(k): json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    if hasattr(value, "item"):
        try:
            return value.item()
        except Exception:
            return str(value)
    if hasattr(value, "tolist"):
        try:
            return json_safe(value.tolist())
        except Exception:
            return str(value)
    return value


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(json_safe(payload), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def run_step(label: str, script: str, *args: str) -> None:
    print(f"\n{'=' * 78}\n{label}\n{'=' * 78}", flush=True)
    result = subprocess.run([sys.executable, "-u", script, *args], env={**step_environment(script), "PYTHONUNBUFFERED": "1"})
    if result.returncode:
        raise RuntimeError(f"{script} a échoué avec le code {result.returncode}")


def _non_rectangular_score(values: list[float]) -> float:
    """Return how far a four-point YOLO polygon is from its minimum rectangle."""
    if len(values) != 8:
        return 0.0
    try:
        import cv2
        import numpy as np
        points = np.asarray(values, dtype=np.float32).reshape(4, 2)
        polygon_area = abs(float(cv2.contourArea(points.reshape(-1, 1, 2))))
        rectangle = cv2.minAreaRect(points)
        rw, rh = rectangle[1]
        rectangle_area = float(rw * rh)
        if rectangle_area <= 1e-6:
            return 0.0
        return max(0.0, min(1.0, 1.0 - polygon_area / rectangle_area))
    except Exception:
        return 0.0


def prepare_weighted_training_dataset() -> tuple[Path, dict[str, Any]]:
    """Create a temporary train split with a light oversampling of hard pages.

    Validation is never duplicated. A page gets one or two extra copies only
    when several of its polygons are measurably less rectangular, which gives
    YOLO more gradient updates on trapezoidal/irregular cases without letting
    a handful of examples dominate the run.
    """
    import cv2  # noqa: F401 - validates the dependency before training starts

    output = OUTPUT_DIR / "weighted_dataset"
    if output.exists():
        shutil.rmtree(output)
    train_images = DATASET_DIR / "train" / "images"
    train_labels = DATASET_DIR / "train" / "labels"
    weighted_images = output / "train" / "images"
    weighted_labels = output / "train" / "labels"
    weighted_images.mkdir(parents=True, exist_ok=True)
    weighted_labels.mkdir(parents=True, exist_ok=True)

    min_score = float(os.getenv("POLYGON_HARD_MIN_SCORE", "0.025"))
    min_ratio = float(os.getenv("POLYGON_HARD_MIN_RATIO", "0.25"))
    max_extra = max(0, int(os.getenv("POLYGON_HARD_MAX_EXTRA", "2")))
    stats: dict[str, Any] = {"pages": 0, "hard_pages": 0, "extra_copies": 0, "hard_cases": 0, "threshold": min_score}
    image_extensions = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".avif"}

    for image in sorted(train_images.iterdir()):
        if not image.is_file() or image.suffix.lower() not in image_extensions:
            continue
        label = train_labels / f"{image.stem}.txt"
        lines = label.read_text(encoding="utf-8").splitlines() if label.exists() else []
        scores = []
        for line in lines:
            parts = line.split()
            if len(parts) >= 9:
                try:
                    score = _non_rectangular_score([float(value) for value in parts[1:9]])
                except ValueError:
                    score = 0.0
                scores.append(score)
        hard_cases = sum(score >= min_score for score in scores)
        hard_ratio = hard_cases / len(scores) if scores else 0.0
        extra = 0
        if hard_cases >= 2 and hard_ratio >= min_ratio:
            extra = 1
        if hard_cases >= 4 and hard_ratio >= max(min_ratio, 0.5):
            extra = min(max_extra, 2)
        copies = 1 + extra
        for copy_index in range(copies):
            suffix = "" if copy_index == 0 else f"_hard{copy_index}"
            destination_image = weighted_images / f"{image.stem}{suffix}{image.suffix.lower()}"
            destination_label = weighted_labels / f"{image.stem}{suffix}.txt"
            shutil.copy2(image, destination_image)
            if label.exists():
                shutil.copy2(label, destination_label)
        stats["pages"] += 1
        stats["hard_pages"] += int(extra > 0)
        stats["extra_copies"] += extra
        stats["hard_cases"] += hard_cases

    data_yaml = output / "data.yaml"
    data_yaml.write_text(
        f"path: {output.as_posix()}\ntrain: train/images\nval: {(DATASET_DIR / 'val' / 'images').as_posix()}\ntest: {(DATASET_DIR / 'test' / 'images').as_posix()}\n\nnames:\n  0: case\n",
        encoding="utf-8",
    )
    print(
        f"Sur-échantillonnage formes difficiles : {stats['pages']} pages, "
        f"{stats['hard_pages']} pages renforcées, +{stats['extra_copies']} copies, "
        f"{stats['hard_cases']} cases non rectangulaires détectées.",
        flush=True,
    )
    return data_yaml, stats


def latest_run_dir() -> Path:
    candidates = sorted((OUTPUT_DIR / "runs").glob("**/weights/best.pt"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not candidates:
        raise FileNotFoundError("Aucun best.pt produit par l’entraînement.")
    return candidates[0].parents[1]


def metrics_from_validator(metrics: Any) -> dict[str, Any]:
    box = getattr(metrics, "box", None)
    names = getattr(metrics, "names", {}) or {}
    if isinstance(names, list):
        names = {i: value for i, value in enumerate(names)}
    per_class = []
    maps = getattr(box, "maps", []) if box is not None else []
    precisions = getattr(box, "p", []) if box is not None else []
    recalls = getattr(box, "r", []) if box is not None else []
    f1s = getattr(box, "f1", []) if box is not None else []
    ap50s = getattr(box, "ap50", []) if box is not None else []
    for index in range(len(maps)):
        per_class.append({
            "class_id": index,
            "class_name": names.get(index, str(index)),
            "precision": precisions[index] if index < len(precisions) else None,
            "recall": recalls[index] if index < len(recalls) else None,
            "f1": f1s[index] if index < len(f1s) else None,
            "mAP50": ap50s[index] if index < len(ap50s) else None,
            "mAP50-95": maps[index],
        })
    return {
        "results_dict": getattr(metrics, "results_dict", {}),
        "speed": getattr(metrics, "speed", {}),
        "fitness": getattr(metrics, "fitness", None),
        "names": names,
        "per_class": per_class,
    }


def split_counts() -> dict[str, dict[str, int]]:
    """Pages and panels per split: the training pages never inflate the evaluation size."""
    counts = {}
    for split in ("train", "val", "test"):
        labels = sorted((DATASET_DIR / split / "labels").glob("*.txt"))
        counts[split] = {
            "pages": len(labels),
            "panels": sum(len(path.read_text(encoding="utf-8").split("\n")) - 1 for path in labels),
        }
    return counts


def collect_environment() -> dict[str, Any]:
    info: dict[str, Any] = {"python": platform.python_version(), "platform": platform.platform()}
    try:
        import torch
        info.update({"torch": torch.__version__, "cuda": torch.version.cuda, "cuda_available": torch.cuda.is_available()})
        if torch.cuda.is_available():
            info["gpu"] = torch.cuda.get_device_name(0)
            info["gpu_memory_bytes"] = torch.cuda.get_device_properties(0).total_memory
    except Exception as exc:
        info["torch_error"] = str(exc)
    try:
        import ultralytics
        info["ultralytics"] = ultralytics.__version__
    except Exception:
        pass
    return info


def model_card(report: dict[str, Any]) -> str:
    evaluated = report["evaluation"]["split"]
    dataset = report["dataset"]
    lines = [
        "---", "license: agpl-3.0", "library_name: ultralytics", "tags:", "- manga", "- image-segmentation", "---", "",
        "# Panel detector · Poneglyph", "",
        f"YOLO segmentation of manga panels, fine-tuned from `{report['training']['model']}`.", "",
        f"- Training: {dataset['train']['pages']} pages, {dataset['train']['panels']} panels",
        f"- Checkpoint selection: {dataset['val']['pages']} validation pages, {dataset['val']['panels']} panels",
        f"- Scores below: **{evaluated}** split, {dataset[evaluated]['pages']} pages, {dataset[evaluated]['panels']} panels",
    ]
    if evaluated == "val":
        lines.append("- This split also selected the checkpoint: there is no independent test yet.")
    lines += ["", "| Metric | Value |", "| --- | ---: |"]
    lines += [f"| `{key}` | {value:.4f} |" for key, value in report["evaluation"]["results_dict"].items()]
    lines += ["", "Pages, annotations and predictions are not published.", ""]
    return "\n".join(lines)


def publish(run_dir: Path, data_yaml: Path, args: argparse.Namespace) -> Path:
    from ultralytics import YOLO

    best = run_dir / "weights" / "best.pt"
    model = YOLO(str(best))
    counts = split_counts()
    split = "test" if counts["test"]["pages"] else "val"
    print(f"\nÉvaluation de best.pt sur {split}…", flush=True)
    validation = model.val(
        data=str(data_yaml), imgsz=args.imgsz, split=split, plots=True, save_json=True,
        project=str(OUTPUT_DIR / "runs" / "evaluation"), name=split, exist_ok=True, device=args.device,
    )

    # Plots, predictions and validation images show the pages: they stay in OUTPUT_DIR/runs.
    release = OUTPUT_DIR / "hf_release"
    if release.exists():
        shutil.rmtree(release)
    (release / "weights").mkdir(parents=True)
    shutil.copy2(best, release / "weights" / "best.pt")
    if not args.no_onnx:
        print("Export ONNX…", flush=True)
        shutil.copy2(model.export(format="onnx", imgsz=args.imgsz, simplify=True, opset=12, nms=True), release / "panel_detector.onnx")
    report = json_safe({
        "kind": "yolo_polygon_panel_training_report",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "source_revision": source_revision(),
        "dataset": counts,
        "training": {key: getattr(args, key) for key in ("model", "epochs", "imgsz", "batch", "workers", "patience")},
        "evaluation": {"split": split, **metrics_from_validator(validation)},
        "environment": collect_environment(),
    })
    write_json(release / "metrics_report.json", report)
    (release / "README.md").write_text(model_card(report), encoding="utf-8")

    token = os.getenv("HF_TOKEN")
    if env_bool("POLYGON_SKIP_UPLOAD", True):
        print("Publication désactivée (POLYGON_SKIP_UPLOAD=1).", flush=True)
    elif not token:
        raise RuntimeError("HF_TOKEN est requis pour publier le modèle.")
    else:
        from huggingface_hub import HfApi

        api = HfApi(token=token)
        api.create_repo(repo_id=HF_REPO, repo_type="model", private=env_bool("HF_PRIVATE", True), exist_ok=True)
        publish_folder(
            api, release, HF_REPO, "Train YOLO11 segmentation panel detector",
            extra=("weights/best.pt", "metrics_report.json"),
        )
    return release


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train, evaluate and publish the YOLO polygon panel detector.")
    parser.add_argument("--epochs", type=int, default=int(os.getenv("POLYGON_EPOCHS", "100")))
    parser.add_argument("--imgsz", type=int, default=int(os.getenv("POLYGON_IMGSZ", "1504")))
    parser.add_argument("--batch", type=int, default=int(os.getenv("POLYGON_BATCH", "-1")))
    parser.add_argument("--workers", type=int, default=int(os.getenv("POLYGON_WORKERS", "12")))
    parser.add_argument("--patience", type=int, default=int(os.getenv("POLYGON_PATIENCE", "30")))
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--device", default=os.getenv("POLYGON_DEVICE", "0"))
    parser.add_argument("--name", default=os.getenv("POLYGON_RUN_NAME", "yolo11_seg_panel"))
    parser.add_argument("--no-onnx", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    if not (DATASET_DIR / "train" / "images").exists() or not (DATASET_DIR / "val" / "images").exists():
        raise RuntimeError(f"Dataset absent ou incomplet dans {DATASET_DIR} : montez l’export de l’annotateur")
    data_yaml, hard_shape_stats = prepare_weighted_training_dataset()
    if args.dry_run:
        print(f"Dry run OK: dataset={DATASET_DIR}, weighted_data={data_yaml}, output={OUTPUT_DIR}, repo={HF_REPO}, imgsz={args.imgsz}, device={args.device}")
        return

    hooks = provider_from_env(job_id=training_job_id(), kind="yolo_polygon_panel")
    try:
        hooks.on_start(status="running", hf_repo=HF_REPO, runpod_pod_id=os.getenv("RUNPOD_POD_ID"))
        train_args = ["--data", str(data_yaml), "--runs", str(OUTPUT_DIR / "runs"), "--latest", str(OUTPUT_DIR / "latest_polygon_seg.pt"), "--model", args.model, "--epochs", str(args.epochs), "--imgsz", str(args.imgsz), "--batch", str(args.batch), "--workers", str(args.workers), "--patience", str(args.patience), "--device", str(args.device), "--name", args.name]
        if env_bool("POLYGON_CACHE_RAM", True):
            train_args.append("--cache")
        run_step("Entraînement YOLO segmentation — profil RTX 5090", TRAIN_SCRIPT, *train_args)
        run_dir = latest_run_dir()
        release = publish(run_dir, data_yaml, args)
        summary = {"status": "complete", "training_kind": "yolo_polygon_panel", "provider": training_provider(), "hf_repo": HF_REPO, "run_dir": str(run_dir), "release_dir": str(release), "dataset_dir": str(DATASET_DIR), "weighted_dataset": hard_shape_stats, "output_dir": str(OUTPUT_DIR)}
        write_json(OUTPUT_DIR / "pipeline_summary.json", summary)
        hooks.on_complete(summary)
    except Exception as exc:
        write_json(OUTPUT_DIR / "pipeline_summary.json", {"status": "failed", "error": str(exc), "hf_repo": HF_REPO, "output_dir": str(OUTPUT_DIR)})
        hooks.on_error(str(exc))
        raise


if __name__ == "__main__":
    main()
