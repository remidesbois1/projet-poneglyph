"""Run sequential s/m capacity trials on the existing frozen One Piece snapshot."""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

from experiment import read_history
from experiment_data import atomic_replace, now, prepare_dataset, write_json

HERE = Path(__file__).resolve().parent
MODELS = ("yolo26s", "yolo26m")


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def prepare_frozen_dataset(source, destination):
    source, destination = Path(source).resolve(), Path(destination).resolve()
    origin = source / "dataset"
    dataset = destination / "dataset"
    dataset.mkdir(parents=True, exist_ok=True)
    manifest = read(origin / "manifest.json")
    if manifest["manga_slug"] != "one-piece":
        raise ValueError("Only the One Piece snapshot is authorized")
    for key in ("page_id", "chapter_id", "pixel_sha256"):
        groups = [{p[key] for p in pages} for pages in manifest["splits"].values()]
        if any(groups[i] & groups[j] for i in range(len(groups)) for j in range(i)):
            raise ValueError(f"Overlapping frozen partitions: {key}")
    for name in ("images", "labels"):
        target = dataset / name
        if not target.exists():
            subprocess.run(["cmd", "/c", "mklink", "/J", str(target), str(origin / name)], check=True, capture_output=True)
        if target.resolve() != (origin / name).resolve():
            raise ValueError(f"Unexpected reused dataset location: {target}")
    for name in ("manifest.json", "train.txt", "val.txt", "test.txt"):
        target = dataset / name
        if target.exists() and target.read_bytes() != (origin / name).read_bytes():
            raise ValueError(f"Frozen dataset differs: {target}")
        if not target.exists():
            shutil.copy2(origin / name, target)
    prepare_dataset(destination)
    write_json(destination / "dataset_provenance.json", {
        "source_run": str(source), "copied_at": now(),
        "manifest_sha256": hashlib.sha256((origin / "manifest.json").read_bytes()).hexdigest(),
        "policy": "Identical frozen human labels and whole-chapter splits; no mining, pseudo-labels or distillation in this capacity trial",
    })
    return manifest


def progress(root, state, stage):
    state.update({"updated_at": now(), "stage": stage})
    write_json(root / "scale_study.json", state)
    cards, charts = [], []
    for name in MODELS:
        directory = root / name
        history = read_history(directory)
        epoch = int(history[-1]["epoch"]) if history else 0
        complete = (directory / "training_complete.json").exists()
        active = state.get("current_model") == name
        label = "Terminé" if complete else "En cours" if active else "En attente"
        metric = f"{100*history[-1]['metrics/mAP50-95(B)']:.2f} %" if history else "—"
        best = f"{100*max(r['metrics/mAP50-95(B)'] for r in history):.2f} %" if history else "—"
        last_time = history[-1].get("time", 0) if history else 0
        cards.append(f'<article><small>{label}</small><h2>YOLO{name[4:]}</h2><div class="big">{epoch}<span> / {state["epochs"]} époques max.</span></div><p>mAP50-95 native : {metric}<br>Meilleure validation : {best}<br>Temps d’entraînement : {last_time/60:.1f} min</p></article>')
        if history:
            points = " ".join(f"{35+825*(r['epoch']-1)/max(state['epochs']-1,1):.1f},{215-170*r['metrics/mAP50-95(B)']:.1f}" for r in history)
            color = "#38bdf8" if name == "yolo26s" else "#34d399"
            charts.append(f'<article><h2>YOLO{name[4:]} · validation native</h2><svg viewBox="0 0 900 250" role="img" aria-label="mAP50-95 par époque"><path d="M35 25 V215 H875" fill="none" stroke="#475569"/><text x="0" y="45">100</text><text x="15" y="215">0</text><polyline points="{points}" stroke="{color}" stroke-width="3" fill="none"/></svg></article>')
    content = f'''<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>One Piece · YOLO26s et m · suivi</title><style>
body{{background:#0b1220;color:#e2e8f0;font:16px 'Segoe UI',sans-serif;max-width:1160px;margin:50px auto;padding:0 24px}}h1{{font-size:clamp(32px,5vw,54px);line-height:1.1;letter-spacing:-1px}}h2{{font-size:22px}}p{{line-height:1.7;color:#b8c5d9}}small,span{{color:#94a3b8}}.grid{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}}article{{background:#131f32;border:1px solid #29384f;border-radius:20px;padding:28px;margin:20px 0}}.big{{font-size:40px;font-weight:700}}.big span{{font-size:15px;font-weight:400}}.badge{{color:#34d399}}svg{{width:100%;fill:#94a3b8;font-size:12px}}a{{color:#7dd3fc}}@media(max-width:680px){{.grid{{grid-template-columns:1fr}}}}
</style><small>PONEGLYPH / ONE PIECE / RTX 5090</small><h1>Davantage de capacité.<br>YOLO26s face à YOLO26m.</h1><p class="badge">{html.escape(stage)}</p><p>800 × 800 px · batch physique 16 · batch nominal 64 · graine 42<br>935 pages d’apprentissage · 202 de validation · 213 de test</p><div class="grid">{''.join(cards)}</div>{''.join(charts)}<article><h2>Un protocole commun</h2><p>Deux départs officiels préentraînés sur COCO, mêmes pages et annotations humaines, mêmes augmentations, 100 époques au maximum et patience 20. Les entraînements se succèdent ; l’allocateur CUDA de chacun est plafonné à 75 % de la VRAM.</p><p>Le checkpoint est choisi sur la validation native, avec la tête sans NMS. L’export ONNX est ensuite mesuré avec le prétraitement carré commun au modèle actuel et au précédent candidat nano. Les scores natifs ci-dessus ne sont pas directement comparables aux scores ONNX du rapport précédent.</p><p>Le test déjà observé reste un suivi exploratoire. Aucun entraînement, minage ou choix de seuil sur le test. Cette étape n’utilise pas encore de teacher.</p></article><p>Actualisation toutes les 15 secondes · <a href="http://127.0.0.1:8773/report.html">Bilan précédent</a> · mise à jour {html.escape(state['updated_at'])}</p></html>'''
    temporary = root / "dashboard.html.tmp"
    temporary.write_text(content, encoding="utf-8")
    atomic_replace(temporary, root / "dashboard.html", required=False)


def train_one(root, name, state):
    import psutil
    directory = root / name
    state["current_model"] = name
    progress(root, state, f"Entraînement de YOLO{name[4:]}")
    if (directory / "training_complete.json").exists():
        return
    # Reattach after a controller interruption instead of starting a second GPU job.
    existing = []
    for process in psutil.process_iter(["cmdline"]):
        argv = process.info["cmdline"] or []
        if "--run-dir" in argv and any(Path(a).name == "experiment.py" for a in argv):
            index = argv.index("--run-dir") + 1
            if index < len(argv) and Path(argv[index]).resolve() == directory:
                existing.append(process)
    while any(p.is_running() for p in existing):
        progress(root, state, f"Suivi de YOLO{name[4:]} déjà en cours")
        time.sleep(5)
    if (directory / "training_complete.json").exists():
        return
    command = [sys.executable, "-u", str(HERE / "experiment.py"), "--run-dir", str(directory), "--model", name, "--imgsz", "800", "--batch", "16", "--epochs", str(state["epochs"]), "--patience", "20", "--workers", "4"]
    if (directory / "train/weights/last.pt").exists():
        command.append("--resume")
    with (directory / "train.stdout.log").open("a", encoding="utf-8") as stdout, (directory / "train.stderr.log").open("a", encoding="utf-8") as stderr:
        process = subprocess.Popen(command, cwd=HERE, stdout=stdout, stderr=stderr)
        state["trainer_pid"] = process.pid
        while process.poll() is None:
            progress(root, state, f"Entraînement de YOLO{name[4:]}")
            time.sleep(5)
        if process.returncode:
            raise RuntimeError(f"YOLO{name[4:]} training failed (exit {process.returncode}); see {directory}")
    state.pop("trainer_pid", None)


def evaluate_all(root, source, previous, state):
    import onnx
    import torch
    from ultralytics import YOLO
    from check_export_parity import check as check_export_parity
    from experiment_eval import evaluate, score
    from finalize_experiment import bootstrap_delta, latency_comparison
    torch.set_num_threads(6)
    models = {
        "production": source / "baseline/bubble_detector.onnx",
        "yolo26n": source / "artifacts/onepiece_bubble_yolo26n.onnx",
    }
    for name in MODELS:
        progress(root, state, f"Export ONNX de YOLO{name[4:]}")
        directory = root / name
        checkpoint = directory / "train/weights/best.pt"
        target = directory / f"artifacts/onepiece_bubble_{name}.onnx"
        target.parent.mkdir(exist_ok=True)
        checkpoint_sha = hashlib.sha256(checkpoint.read_bytes()).hexdigest()
        provenance = target.parent / "export_provenance.json"
        if target.exists() and (not provenance.exists() or read(provenance)["checkpoint_sha256"] != checkpoint_sha):
            raise RuntimeError(f"Stale export: {target}")
        if not target.exists():
            exported = YOLO(checkpoint).export(format="onnx", imgsz=800, batch=1, dynamic=False, simplify=True, opset=12, nms=False, device="cpu", quantize=32)
            shutil.copy2(exported, target)
            write_json(provenance, {"checkpoint": str(checkpoint), "checkpoint_sha256": checkpoint_sha, "exported_at": now()})
        onnx.checker.check_model(str(target))
        shutil.copy2(checkpoint, target.with_suffix(".pt"))
        check_export_parity(directory, name)
        models[name] = target
    measurements = {}
    for name, path in models.items():
        progress(root, state, f"Mesure ONNX sur la validation : {name}")
        metrics, pages = evaluate(root, path, name, "val")
        measurements[name] = {"validation": metrics, "artifact": str(path)}
    # Both new checkpoints and their confidence thresholds are fixed before test measurement.
    test_pages, calibrated_pages = {}, {}
    for name, path in models.items():
        progress(root, state, f"Mesure exploratoire sur le test figé : {name}")
        metrics, pages = evaluate(root, path, name, "test")
        measurements[name]["test"] = metrics
        test_pages[name] = pages
        records = read(root / f"evaluation/{name}_test_predictions.json")["records"]
        confidence = measurements[name]["validation"]["selected_confidence"]
        calibrated, calibrated_pages[name] = score(records, confidence, include_ap=False)
        measurements[name]["calibrated_test"] = calibrated
        write_json(root / f"evaluation/{name}_calibrated_test_pages.json", calibrated_pages[name])
        if name != "production":
            measurements[name]["uncertainty_fixed_vs_production"] = bootstrap_delta(test_pages["production"], pages)
            measurements[name]["uncertainty_calibrated_vs_production"] = bootstrap_delta(calibrated_pages["production"], calibrated_pages[name])
    progress(root, state, "Benchmark CPU ONNX alterné des quatre modèles")
    latency = latency_comparison(models["production"], models["yolo26n"], extras={name: models[name] for name in MODELS})
    summary = {
        "completed_at": now(), "models": measurements, "latency": latency,
        "protocol": {"imgsz": 800, "new_models_batch": 16, "nano_previous_batch": 32, "nominal_batch": 64, "max_epochs": state["epochs"], "patience": 20, "seed": 42, "checkpoint_selection": "native validation best, nms=False", "confidence_selection": "validation maximum F1 only", "test_previously_observed": True, "baseline_historical_training_split": "unknown; production may have seen some evaluation pages", "browser_caveat": "OpenCV/CPU ONNX proxy, not Chromium/WASM end-to-end latency", "distillation": False},
        "previous_report": str(previous / "report.html"),
        "training": {name: read(root / name / "training_complete.json") for name in MODELS},
        "artifacts": {name: {"path": str(path), "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()} for name, path in models.items()},
    }
    write_json(root / "comparison.json", summary)
    return summary


def run(args):
    root, source = args.run_dir.resolve(), args.source_run.resolve()
    root.mkdir(parents=True, exist_ok=True)
    state = {"created_at": now(), "epochs": args.epochs, "models": list(MODELS), "source_run": str(source), "run_dir": str(root)}
    progress(root, state, "Vérification du snapshot figé One Piece")
    prepare_frozen_dataset(source, root)
    for name in MODELS:
        prepare_frozen_dataset(source, root / name)
    (root / "failure.json").unlink(missing_ok=True)
    for name in MODELS:
        train_one(root, name, state)
    state.pop("current_model", None)
    summary = evaluate_all(root, source, args.previous_run.resolve(), state)
    progress(root, state, "Entraînements et mesures terminés · rapport en préparation")
    print(json.dumps({"completed_at": summary["completed_at"], "comparison": str(root / "comparison.json")}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, default=HERE / "experiments/onepiece-scales-20261020")
    parser.add_argument("--source-run", type=Path, default=HERE / "experiments/onepiece-20261020")
    parser.add_argument("--previous-run", type=Path, default=HERE / "experiments/onepiece-improve-20261020")
    parser.add_argument("--epochs", type=int, default=100)
    args = parser.parse_args()
    try:
        run(args)
    except Exception as error:
        write_json(args.run_dir / "failure.json", {"at": now(), "error": str(error), "traceback": traceback.format_exc()})
        raise
