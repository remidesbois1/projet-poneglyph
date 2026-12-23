"""Bounded hard-page curriculum. Validation selects; test never drives the loop."""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import math
import os
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ.setdefault("YOLO_CONFIG_DIR", str(HERE / "Ultralytics"))
os.environ.setdefault("YOLO_AUTOINSTALL", "false")

import numpy as np
from experiment_data import atomic_replace, now, write_json
from experiment_eval import evaluate, match, suppress_duplicates


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def difficulty(page, predicted):
    """Misses and poorly localized boxes matter more than page density."""
    predicted = np.asarray(predicted, dtype=float).reshape(-1, 6)
    predicted = predicted[predicted[:, 4] >= .45]
    predicted = suppress_duplicates(predicted)
    truth = [b["xyxy"] for b in page["boxes"]]
    correct, _ = match(truth, predicted, np.asarray([.5, .75, .9]))
    tp = correct.sum(0)
    fn50, fn75, fn90 = (len(truth) - int(v) for v in tp)
    fp50 = len(predicted) - int(tp[0])
    value = (4 * fn50 + 2 * fp50 + 2 * fn75 + fn90) / math.sqrt(len(truth) + 3)
    return {"page_id": page["page_id"], "chapter_number": page["chapter_number"], "score": value, "fn50": fn50, "fp50": fp50, "fn75": fn75, "fn90": fn90, "boxes": len(truth)}


def assign_weights(manifest, errors):
    train_ids = {p["page_id"] for p in manifest["splits"]["train"]}
    if len(errors) != len(train_ids) or {e["page_id"] for e in errors} != train_ids:
        raise ValueError("Mining must contain every unique training page exactly once")
    held_out = {p["page_id"] for split in ("val", "test") for p in manifest["splits"][split]}
    if train_ids & held_out:
        raise ValueError("Held-out page found in training mining")
    ordered = sorted(errors, key=lambda e: (-e["score"], e["page_id"]))
    fifth = math.ceil(len(ordered) * .2)
    return [{**record, "multiplicity": (3 if rank < fifth else 2 if rank < 2 * fifth else 1) if record["score"] > 0 else 1} for rank, record in enumerate(ordered)]


def promote(candidate, incumbent):
    """Fixed before the loop: improve localization, guard operational recall/F1."""
    return (candidate["mAP50_95"] > incumbent["mAP50_95"] + .0002
            and candidate["f1_50"] >= incumbent["f1_50"] - .001
            and candidate["recall50"] >= incumbent["recall50"] - .002)


def progress(root, state, stage):
    state.update({"stage": stage, "updated_at": now()})
    write_json(root / "improvement.json", state)
    rows = []
    for c in state["candidates"]:
        m = c["validation"]
        rows.append(f'<tr><td>{html.escape(c["name"])}</td><td>{c["imgsz"]}</td><td>{100*m["mAP50_95"]:.2f} %</td><td>{100*m["f1_50"]:.2f} %</td><td>{m["fn50"]} / {m["fp50"]}</td><td>{"Retenu" if c["name"] == state.get("selected") else "Conservé pour comparaison"}</td></tr>')
    detail = ""
    current = state.get("current_run")
    if current and (Path(current) / "train/results.csv").exists():
        from experiment import read_history
        h = read_history(Path(current))
        if h:
            detail = f'<p>Passe en cours : époque {int(h[-1]["epoch"])} / {state["epochs_per_round"]} · mAP50-95 validation : {100*h[-1]["metrics/mAP50-95(B)"]:.2f} %</p>'
    content = f'''<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>One Piece · amélioration automatique</title><style>body{{background:#0b1220;color:#e2e8f0;font:16px 'Segoe UI',sans-serif;max-width:1120px;margin:50px auto;padding:0 24px}}small,p{{color:#a9b8cc;line-height:1.6}}h1{{font-size:44px;letter-spacing:-1px}}.card{{background:#131f32;border:1px solid #27354a;border-radius:16px;padding:26px;margin:24px 0}}.badge{{color:#34d399}}table{{width:100%;border-collapse:collapse;font-size:14px}}td,th{{text-align:left;padding:14px 8px;border-bottom:1px solid #27354a}}strong{{color:#34d399}}a{{color:#38bdf8}}</style><small>PONEGLYPH / ONE PIECE / RTX 5090</small><h1>Apprendre davantage<br>des pages difficiles.</h1><div class="card"><h2 class="badge">{html.escape(stage)}</h2>{detail}<p>935 pages uniques d'apprentissage · mêmes chapitres de validation et de test · maximum {state['max_rounds']} passes de {state['epochs_per_round']} époques.</p></div><div class="card"><h2>Versions mesurées sur la validation</h2><table><tr><th>Version</th><th>Entrée</th><th>mAP50-95</th><th>F1 à 0,45</th><th>Manquées / fausses</th><th>Décision</th></tr>{''.join(rows)}</table></div><div class="card"><h2>Une boucle vérifiable</h2><p>1. Détecter les erreurs uniquement sur les pages d'apprentissage.<br>2. Présenter les plus difficiles jusqu'à <strong>3 fois plus souvent</strong>, sans modifier leurs annotations.<br>3. Affiner à faible taux d'apprentissage, sans mosaïque.<br>4. Garder une version seulement si la validation progresse avec des garde-fous sur le rappel et le F1.</p><p>Le test ne participe ni au choix des pages, ni au choix des poids. Le modèle en service reste disponible pour la comparaison finale.</p></div><p>Actualisation toutes les 15 secondes · <a href="/report.html">Rapport final, lorsqu'il sera prêt</a></p></html>'''
    tmp = root / "dashboard.html.tmp"
    tmp.write_text(content, encoding="utf-8")
    atomic_replace(tmp, root / "dashboard.html", required=False)


def export_validate(run_dir, name):
    import onnx
    import torch
    from ultralytics import YOLO
    torch.set_num_threads(6)
    run_dir = Path(run_dir)
    config = read(run_dir / "experiment.json")["config"]
    best = run_dir / "train/weights/best.pt"
    target = run_dir / "artifacts/onepiece_bubble_yolo26n.onnx"
    target.parent.mkdir(exist_ok=True)
    if not target.exists():
        exported = YOLO(best).export(format="onnx", imgsz=config["imgsz"], batch=1, dynamic=False, simplify=True, opset=12, nms=False, device="cpu", half=False)
        shutil.copy2(exported, target)
    onnx.checker.check_model(str(target))
    shutil.copy2(best, target.with_suffix(".pt"))
    metrics, _ = evaluate(run_dir, target, "candidate", "val")
    return {"name": name, "run_dir": str(run_dir.resolve()), "imgsz": config["imgsz"], "weights": str(best.resolve()), "onnx": str(target.resolve()), "validation": metrics}


def mine(source, selected, destination):
    import torch
    from ultralytics import YOLO
    torch.set_num_threads(6)
    # Refuse to exhaust VRAM while mining; the trainer runs in a separate process.
    torch.cuda.set_per_process_memory_fraction(.60, device=0)
    manifest = read(source / "dataset/manifest.json")
    pages = manifest["splits"]["train"]
    by_path = {str((source / "dataset" / p["image"]).resolve()).casefold(): p for p in pages}
    output = destination / "hard_mining.json"
    if output.exists():
        cached = read(output)
        if cached["source_sha256"] != hashlib.sha256(Path(selected["weights"]).read_bytes()).hexdigest():
            raise ValueError("Stale hard-mining cache")
        return cached
    source_sha = hashlib.sha256(Path(selected["weights"]).read_bytes()).hexdigest()
    partial_path = destination / "hard_mining_partial.json"
    partial = read(partial_path) if partial_path.exists() else {"source_sha256": source_sha, "errors": []}
    if partial["source_sha256"] != source_sha:
        raise ValueError("Partial mining belongs to a different checkpoint")
    errors = partial["errors"]
    completed = {p["page_id"] for p in errors}
    pending = [path for path, page in by_path.items() if page["page_id"] not in completed]
    model = YOLO(selected["weights"])
    # Ultralytics treats an in-memory list as ONE batch regardless of `batch`.
    # Explicit chunks bound both decoded images and tensors after a PC restart.
    for start in range(0, len(pending), 8):
        paths = pending[start:start + 8]
        results = model.predict(source=paths, imgsz=selected["imgsz"], batch=8, device=0, quantize=16, conf=.001, iou=.9, nms=False, max_det=300, rect=False, stream=False, verbose=False, save=False)
        if len(results) != len(paths):
            raise RuntimeError("Mining batch returned incomplete results")
        for result in results:
            page = by_path[str(Path(result.path).resolve()).casefold()]
            predicted = result.boxes.data.cpu().numpy().astype(float)
            errors.append(difficulty(page, predicted))
        write_json(partial_path, {"source_sha256": source_sha, "errors": errors})
        if start % 80 == 0:
            print(f"MINING train-only {len(errors)}/{len(pages)}", flush=True)
    weights = assign_weights(manifest, errors)
    payload = {"created_at": now(), "source_weights": selected["weights"], "source_sha256": source_sha, "split": "train", "confidence": .45, "mining_runtime": "GPU FP16, explicit chunks of 8 images, per-process CUDA allocator capped at 60% VRAM", "policy": "top 20% at 3x, next 20% at 2x, remaining 1x; only pages with positive error score; cap 3; original human-validated labels", "score_formula": "(4*FN50 + 2*FP50 + 2*FN75 + FN90) / sqrt(ground_truth+3)", "unique_pages": len(pages), "effective_pages": sum(p["multiplicity"] for p in weights), "upweighted_pages": sum(p["multiplicity"] > 1 for p in weights), "pages": weights}
    write_json(output, payload)
    del model
    import gc
    gc.collect()
    torch.cuda.empty_cache()
    return payload


def weighted_dataset(source, destination, mining):
    dataset = destination / "dataset"
    dataset.mkdir(exist_ok=True)
    if not (dataset / "images").exists():
        # Junction creation only; no recursive deletion or moving is involved.
        subprocess.run(["cmd", "/c", "mklink", "/J", str(dataset / "images"), str(source / "dataset/images")], check=True, capture_output=True)
    if not (dataset / "labels").exists():
        shutil.copytree(source / "dataset/labels", dataset / "labels", ignore=shutil.ignore_patterns("*.cache"))
    manifest = read(source / "dataset/manifest.json")
    weight = {p["page_id"]: p["multiplicity"] for p in mining["pages"]}
    for split, pages in manifest["splits"].items():
        lines = ["./" + p["image"] for p in pages for _ in range(weight[p["page_id"]] if split == "train" else 1)]
        (dataset / f"{split}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    manifest["hard_mining"] = {k: v for k, v in mining.items() if k != "pages"}
    write_json(dataset / "manifest.json", manifest)
    import yaml
    (dataset / "data.yaml").write_text(yaml.safe_dump({"path": dataset.as_posix(), "train": "train.txt", "val": "val.txt", "test": "test.txt", "names": {0: "bubble"}}, sort_keys=False), encoding="utf-8")


def run(args):
    root, source = args.run_dir.resolve(), args.source_run.resolve()
    root.mkdir(parents=True, exist_ok=True)
    (root / "failure.json").unlink(missing_ok=True)
    state = {"created_at": now(), "source_run": str(source), "max_rounds": args.rounds, "epochs_per_round": args.epochs, "test_used_for_selection": False, "promotion_policy": "validation mAP50-95 gain >0.0002; F1 loss <=0.001; recall loss <=0.002, all at fixed confidence .45", "candidates": []}
    progress(root, state, "Attente de la fin de l'entraînement à 1 280 px")
    while not (source / "training_complete.json").exists():
        if (source / "failure.json").exists():
            raise RuntimeError(f"Initial training failed: {source}")
        time.sleep(5)
    for name, directory in (("Initial 800", args.reference_run.resolve()), ("Initial 1280", source)):
        state["candidates"].append(export_validate(directory, name))
        progress(root, state, "Comparaison initiale sur la validation")
    selected = max(state["candidates"], key=lambda c: c["validation"]["mAP50_95"])
    state["selected"] = selected["name"]
    no_gain = 0
    for round_number in range(1, args.rounds + 1):
        destination = root / f"round-{round_number}"
        destination.mkdir(exist_ok=True)
        state["current_run"] = str(destination)
        progress(root, state, f"Passe {round_number} / {args.rounds} : recherche des pages difficiles")
        mining = mine(source, selected, destination)
        weighted_dataset(source, destination, mining)
        lr = .0001 / (2 ** (round_number - 1))
        command = [sys.executable, "-u", str(HERE / "experiment.py"), "--run-dir", str(destination), "--initial-weights", selected["weights"], "--refine", "--lr", str(lr), "--imgsz", str(selected["imgsz"]), "--batch", "32", "--epochs", str(args.epochs), "--patience", "10"]
        if not (destination / "training_complete.json").exists():
            if (destination / "train/weights/last.pt").exists():
                command.append("--resume")
            with (destination / "train.stdout.log").open("w", encoding="utf-8") as stdout, (destination / "train.stderr.log").open("w", encoding="utf-8") as stderr:
                process = subprocess.Popen(command, cwd=HERE, stdout=stdout, stderr=stderr)
                while process.poll() is None:
                    progress(root, state, f"Passe {round_number} : {mining['upweighted_pages']} pages renforcées, jusqu'à 3 fois")
                    time.sleep(5)
                if process.returncode:
                    raise RuntimeError(f"Refinement training failed; inspect {destination}")
        progress(root, state, f"Passe {round_number} : validation de la nouvelle version")
        candidate = export_validate(destination, f"Raffinement {round_number}")
        candidate.update({"parent": selected["name"], "mining": {k: v for k, v in mining.items() if k != "pages"}, "lr": lr})
        accepted = promote(candidate["validation"], selected["validation"])
        candidate["promoted"] = accepted
        state["candidates"].append(candidate)
        if accepted:
            selected, no_gain = candidate, 0
        else:
            no_gain += 1
        state["selected"] = selected["name"]
        progress(root, state, f"Passe {round_number} terminée : {'progression retenue' if accepted else 'version précédente conservée'}")
        if no_gain >= 2:
            break
    state["selected_candidate"] = selected
    state["completed_at"] = now()
    state.pop("current_run", None)
    write_json(root / "selection_complete.json", state)
    progress(root, state, "Raffinement terminé : version choisie sur la validation, bilan final à suivre")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--source-run", type=Path, required=True)
    parser.add_argument("--reference-run", type=Path, required=True)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--epochs", type=int, default=24)
    args = parser.parse_args()
    try:
        run(args)
    except Exception as error:
        write_json(args.run_dir / "failure.json", {"at": now(), "error": str(error), "traceback": traceback.format_exc()})
        raise
