"""Local YOLO26 experiments with durable progress and no publication."""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import importlib.metadata
import json
import os
import platform
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ.setdefault("YOLO_CONFIG_DIR", str(HERE / "Ultralytics"))
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
os.environ.setdefault("YOLO_AUTOINSTALL", "false")

from experiment_data import atomic_replace, now, prepare_dataset, write_json


def read_history(run_dir):
    path = Path(run_dir) / "train/results.csv"
    if not path.exists():
        return []
    with path.open(encoding="utf-8") as handle:
        content = handle.read()
    # A dashboard can observe the CSV between an append and its newline.
    lines = content.splitlines()
    if content and not content.endswith("\n"):
        lines = lines[:-1]
    return [{k.strip(): float(v) for k, v in row.items()} for row in csv.DictReader(lines)]


def dashboard(run_dir, stage, extra=None):
    run_dir = Path(run_dir)
    history = read_history(run_dir)
    payload = {"stage": stage, "updated_at": now(), "history": history, **(extra or {})}
    write_json(run_dir / "status.json", payload)
    charts = []
    for key, title, color in (("metrics/mAP50(B)", "mAP50", "#38bdf8"), ("metrics/mAP50-95(B)", "mAP50-95", "#34d399")):
        points = " ".join(f"{40 + 820 * i / max(len(history)-1,1):.1f},{220 - 180 * r.get(key,0):.1f}" for i, r in enumerate(history))
        last = history[-1].get(key, 0) * 100 if history else 0
        charts.append(f'<div class="card"><h2>{title} <span>{last:.2f} %</span></h2><svg viewBox="0 0 900 250"><path d="M40 30 V220 H870" stroke="#334155" fill="none"/><text x="0" y="40">100</text><text x="10" y="220">0</text><polyline points="{points}" fill="none" stroke="{color}" stroke-width="3"/></svg></div>')
    epoch = int(history[-1]["epoch"]) if history else 0
    stats_path = run_dir / "dataset/manifest.json"
    stats = json.loads(stats_path.read_text(encoding="utf-8"))["split_stats"] if stats_path.exists() else {}
    experiment_path = run_dir / "experiment.json"
    experiment = json.loads(experiment_path.read_text(encoding="utf-8")) if experiment_path.exists() else {}
    resolution = experiment.get("config", {}).get("imgsz", 800)
    model_name = html.escape("YOLO" + experiment.get("model", "yolo26n")[4:])
    cards = ''.join(f'<div class="card"><small>{name.upper()}</small><strong>{s["pages"]} pages</strong><p>{s["bubbles"]} bulles · {len(s["chapters"])} chapitres</p></div>' for name, s in stats.items())
    latest = history[-1] if history else {}
    detail = html.escape(json.dumps({**(extra or {}), "derniere_epoque": latest}, ensure_ascii=False, indent=2))
    content = f'''<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="20"><title>One Piece · {model_name} · suivi</title>
<style>body{{background:#0b1220;color:#e2e8f0;font:16px 'Segoe UI',sans-serif;max-width:1200px;margin:50px auto;padding:0 24px}}small,.muted{{color:#94a3b8}}h1{{font-size:44px;letter-spacing:-1px}}h2{{font-size:18px}}span{{float:right;color:#38bdf8}}.grid{{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}}.card{{background:#131f32;border:1px solid #27354a;border-radius:16px;padding:24px;margin:18px 0}}strong{{display:block;font-size:28px;margin-top:10px}}svg{{width:100%;fill:#94a3b8;font-size:12px}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}}.badge{{display:inline-block;border:1px solid #34d399;color:#34d399;padding:8px 16px;border-radius:24px}}</style>
<small>PONEGLYPH / EXPÉRIENCE ONE PIECE</small><h1>Les bulles de One Piece.<br>Un {model_name} à {resolution} px à mesurer.</h1><p class="badge">{html.escape(stage)} · époque {epoch}</p><p class="muted">RTX 5090 · {resolution} × {resolution} · chapitres séparés · actualisation automatique toutes les 20 s</p><div class="grid">{cards}</div>{''.join(charts)}<div class="card"><h2>Journal de la mesure</h2><pre>{detail}</pre></div><p class="muted">Les chapitres de test restent exclus de l'apprentissage. Le modèle en service reste en place jusqu'à notre revue.</p></html>'''
    tmp = run_dir / "dashboard.html.tmp"
    tmp.write_text(content, encoding="utf-8")
    atomic_replace(tmp, run_dir / "dashboard.html", required=False)


def run(args):
    import torch
    import ultralytics
    from ultralytics import YOLO
    from ultralytics.utils import SETTINGS

    SETTINGS.update({k: False for k in ("sync", "wandb", "clearml", "comet", "mlflow", "neptune", "tensorboard") if k in SETTINGS})
    torch.set_num_threads(6)
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA required; refusing an accidental CPU training")
    torch.cuda.set_per_process_memory_fraction(.75, device=0)
    run_dir = args.run_dir.resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    manifest = prepare_dataset(run_dir, seed=args.seed)
    data_yaml = run_dir / "dataset/data.yaml"
    config = {"data": str(data_yaml), "epochs": args.epochs, "imgsz": args.imgsz, "batch": args.batch, "workers": args.workers, "patience": args.patience, "device": 0, "project": str(run_dir), "name": "train", "exist_ok": False, "seed": args.seed, "deterministic": True, "save": True, "save_period": 10, "plots": True, "cache": False, "amp": True, "nms": False, "optimizer": "auto", "fliplr": 0.0, "flipud": 0.0, "hsv_h": 0.0, "hsv_s": 0.0, "hsv_v": 0.10, "degrees": 0.0, "translate": 0.10, "scale": 0.25, "mosaic": 0.5, "close_mosaic": 10, "mixup": 0.0, "copy_paste": 0.0}
    if args.refine:
        config.update({"optimizer": "AdamW", "lr0": args.lr, "lrf": .1, "cos_lr": True, "warmup_epochs": 1.0, "mosaic": 0.0, "close_mosaic": 0, "scale": .10, "translate": .025, "hsv_v": .05, "box": 10.0})
    environment = {"created_at": now(), "python": sys.version, "platform": platform.platform(), "torch": torch.__version__, "cuda": torch.version.cuda, "ultralytics": ultralytics.__version__, "gpu": torch.cuda.get_device_name(0), "model": args.model, "config": config, "initial_weights": str(args.initial_weights or f"official COCO-pretrained {args.model}.pt"), "publication": "local experiment only"}
    write_json(run_dir / "experiment.json", environment)
    packages = sorted(f"{dist.metadata['Name']}=={dist.version}" for dist in importlib.metadata.distributions() if dist.metadata.get('Name'))
    (run_dir / "environment.txt").write_text("\n".join(packages) + "\n", encoding="utf-8")
    dashboard(run_dir, "Initialisation")
    (run_dir / "failure.json").unlink(missing_ok=True)
    if args.resume:
        checkpoint = run_dir / "train/weights/last.pt"
        if not checkpoint.exists():
            raise RuntimeError("No last.pt checkpoint to resume")
        model = YOLO(checkpoint)
    else:
        if (run_dir / "train/weights/last.pt").exists():
            raise RuntimeError("Existing training: use --resume or another run directory")
        model = YOLO(args.initial_weights or f"{args.model}.pt")
    started = time.monotonic()

    def progress(trainer):
        history = read_history(run_dir)
        elapsed = time.monotonic() - started
        dashboard(run_dir, "Entraînement", {"elapsed_seconds": elapsed, "epoch": trainer.epoch + 1, "planned_epochs": args.epochs, "best_fitness": float(trainer.best_fitness or 0), "gpu_peak_allocated_mib": torch.cuda.max_memory_allocated() / 2**20, "gpu_peak_reserved_mib": torch.cuda.max_memory_reserved() / 2**20, "metrics": {k: float(v) for k, v in trainer.metrics.items()}})
        print(f"EXPERIMENT epoch={trainer.epoch + 1} elapsed={elapsed:.1f}s metrics={trainer.metrics}", flush=True)

    model.add_callback("on_fit_epoch_end", progress)
    if args.resume:
        model.train(resume=True)
    else:
        model.train(**config)
    elapsed = time.monotonic() - started
    best = run_dir / "train/weights/best.pt"
    write_json(run_dir / "training_complete.json", {"completed_at": now(), "elapsed_seconds": elapsed, "epochs_completed": len(read_history(run_dir)), "best_weights": str(best), "sha256": hashlib.sha256(best.read_bytes()).hexdigest(), "gpu_peak_allocated_mib": torch.cuda.max_memory_allocated() / 2**20, "gpu_peak_reserved_mib": torch.cuda.max_memory_reserved() / 2**20})
    dashboard(run_dir, "Entraînement terminé - évaluation à suivre", {"elapsed_seconds": elapsed})
    print(f"TRAINING COMPLETE: {best}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, default=HERE / "experiments/onepiece-20261020")
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--imgsz", type=int, default=800)
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--patience", type=int, default=20)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--initial-weights", type=Path)
    parser.add_argument("--model", choices=["yolo26n", "yolo26s", "yolo26m", "yolo26l", "yolo26x"], default="yolo26n")
    parser.add_argument("--refine", action="store_true")
    parser.add_argument("--lr", type=float, default=.0001)
    parser.add_argument("--resume", action="store_true")
    arguments = parser.parse_args()
    try:
        run(arguments)
    except Exception as error:
        arguments.run_dir.mkdir(parents=True, exist_ok=True)
        write_json(arguments.run_dir / "failure.json", {"time": now(), "type": type(error).__name__, "message": str(error), "traceback": traceback.format_exc()})
        dashboard(arguments.run_dir, "Erreur - diagnostic requis", {"error_type": type(error).__name__, "error": str(error)})
        raise
