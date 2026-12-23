"""Export, compare on frozen splits, and calculate paired uncertainty."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import time
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ.setdefault("YOLO_CONFIG_DIR", str(HERE / "Ultralytics"))
os.environ.setdefault("YOLO_AUTOINSTALL", "false")

import numpy as np

from experiment import dashboard, read_history
from experiment_data import now, write_json
from experiment_eval import Detector, evaluate, score


def bootstrap_delta(old_pages, new_pages, repetitions=5000, seed=42):
    old = {p["page_id"]: p for p in old_pages}
    groups = defaultdict(lambda: np.zeros((2, 2, 3), dtype=float))
    for page in new_pages:
        previous = old[page["page_id"]]
        for m, record in enumerate((previous, page)):
            for i, label in enumerate(("50", "75")):
                groups[page["chapter_number"]][m, i] += [record["tp" + label], record["fp" + label], record["fn" + label]]
    values = np.stack(list(groups.values()))
    rng = np.random.default_rng(seed)
    samples = values[rng.integers(0, len(values), (repetitions, len(values)))].sum(1)
    f1 = 2 * samples[:, :, :, 0] / np.maximum(2 * samples[:, :, :, 0] + samples[:, :, :, 1] + samples[:, :, :, 2], 1)
    delta = f1[:, 1] - f1[:, 0]
    return {"method": "paired chapter-cluster bootstrap", "repetitions": repetitions, "seed": seed, "independent_test_chapters": len(values), "delta_f1_50_95ci": np.quantile(delta[:, 0], [.025, .975]).tolist(), "delta_f1_75_95ci": np.quantile(delta[:, 1], [.025, .975]).tolist()}


def latency_comparison(old_path, new_path, repeats=100, extras=None):
    models = {"production": old_path, "candidate": new_path, **(extras or {})}
    detectors = [Detector(path) for path in models.values()]
    tensors = [np.random.default_rng(42).random((1, 3, d.size, d.size), dtype=np.float32) for d in detectors]
    results = [[] for _ in detectors]
    for repeat in range(repeats + 10):
        order = list(range(len(detectors)))
        for i in (order if repeat % 2 == 0 else reversed(order)):
            detector = detectors[i]
            start = time.perf_counter()
            detector.session.run(None, {detector.name: tensors[i]})
            if repeat >= 10:
                results[i].append((time.perf_counter() - start) * 1000)
    return {"protocol": "CPU ONNX FP32, 4 intra-op threads, alternating order, 10 extra warmups, 100 timed runs/model, tensor inference only; excludes decode/pre/postprocess", "cpu": platform.processor(), **{name: {"median_ms": float(np.median(values)), "p95_ms": float(np.percentile(values, 95)), "mean_ms": float(np.mean(values)), "input_size": detector.size} for name, values, detector in zip(models, results, detectors)}}


def prepare_selected_delivery(run_dir):
    """Expose selected-run evidence in one delivery folder, preserving lineage."""
    state = json.loads((run_dir / "selection_complete.json").read_text(encoding="utf-8"))
    selected = Path(state["selected_candidate"]["run_dir"])
    source = Path(state["source_run"])
    dataset = run_dir / "dataset"
    dataset.mkdir(exist_ok=True)
    for name in ("images", "labels"):
        if not (dataset / name).exists():
            subprocess.run(["cmd", "/c", "mklink", "/J", str(dataset / name), str(source / "dataset" / name)], check=True, capture_output=True)
    for file in ("manifest.json", "train.txt", "val.txt", "test.txt"):
        shutil.copy2(selected / "dataset" / file, dataset / file)
    shutil.copytree(source / "baseline", run_dir / "baseline", dirs_exist_ok=True)
    for file in ("experiment.json", "training_complete.json", "environment.txt"):
        shutil.copy2(selected / file, run_dir / file)
    for relative in ("train/results.csv", "train/args.yaml"):
        target = run_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(selected / relative, target)
    best = run_dir / "train/weights/best.pt"
    best.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(state["selected_candidate"]["weights"], best)
    completion = json.loads((run_dir / "training_complete.json").read_text(encoding="utf-8"))
    completion.update({"native_training_best_weights": completion["best_weights"], "best_weights": str(best), "sha256": hashlib.sha256(best.read_bytes()).hexdigest(), "selected_source_weights": state["selected_candidate"]["weights"]})
    write_json(run_dir / "training_complete.json", completion)
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(exist_ok=True)
    shutil.copy2(state["selected_candidate"]["onnx"], artifacts / "onepiece_bubble_yolo26n.onnx")
    shutil.copy2(source / "artifacts/ablation_800train_1280infer.onnx", artifacts / "ablation_800train_1280infer.onnx")
    shutil.copy2(source / "reused_data.json", run_dir / "reused_data.json")
    write_json(run_dir / "delivery_provenance.json", {"selected_run": str(selected), "selection": state["selected"], "selected_source_weights": state["selected_candidate"]["weights"], "note": "train/ history and configuration are copies of selected-run evidence; best.pt is the explicitly selected checkpoint; no separate training occurred in delivery root", "source_runs": sorted({c["run_dir"] for c in state["candidates"]})})
    return state


def finalize(run_dir):
    import onnx
    import torch
    from ultralytics import YOLO
    run_dir = Path(run_dir).resolve()
    refinement = prepare_selected_delivery(run_dir) if (run_dir / "selection_complete.json").exists() else None
    if not (run_dir / "training_complete.json").exists():
        raise RuntimeError("Training completion marker required before evaluating the reserved test")
    dashboard(run_dir, "Export ONNX")
    torch.set_num_threads(6)
    config = json.loads((run_dir / "experiment.json").read_text(encoding="utf-8"))["config"]
    resolution = config["imgsz"]
    best = run_dir / "train/weights/best.pt"
    target = run_dir / "artifacts/onepiece_bubble_yolo26n.onnx"
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        model = YOLO(best)
        exported = model.export(format="onnx", imgsz=resolution, batch=1, dynamic=False, simplify=True, opset=12, nms=False, device="cpu", half=False)
        shutil.copy2(exported, target)
    onnx.checker.check_model(str(target))
    shutil.copy2(best, target.parent / "onepiece_bubble_yolo26n.pt")
    baseline = run_dir / "baseline/bubble_detector.onnx"
    for name, path in (("production", baseline), ("candidate", target)):
        dashboard(run_dir, "Validation comparée", {"model": name})
        evaluate(run_dir, path, name, "val")
    reused = json.loads((run_dir / "reused_data.json").read_text(encoding="utf-8")) if (run_dir / "reused_data.json").exists() else None
    extra_models = {}
    if reused:
        original = Path(reused["source_run"])
        ablation = run_dir / "artifacts/ablation_800train_1280infer.onnx"
        evaluate(run_dir, ablation, "ablation", "val")
        extra_models = {"train800_infer800": original / "artifacts/onepiece_bubble_yolo26n.onnx", "train800_infer1280": ablation}
        if refinement:
            initial1280 = next(c for c in refinement["candidates"] if c["name"] == "Initial 1280")
            extra_models["initial1280"] = Path(initial1280["onnx"])
            evaluate(run_dir, initial1280["onnx"], "initial1280", "val")
    # Validation has now selected any optional confidence threshold. The test
    # is evaluated once on frozen predictions, without retraining or tuning.
    test_results, test_pages = {}, {}
    for name, path in (("production", baseline), ("candidate", target)):
        dashboard(run_dir, "Test final", {"model": name})
        test_results[name], test_pages[name] = evaluate(run_dir, path, name, "test")
    intervals = bootstrap_delta(test_pages["production"], test_pages["candidate"])
    production_records = json.loads((run_dir / "evaluation/production_test_predictions.json").read_text(encoding="utf-8"))["records"]
    selected_confidence = test_results["production"]["validation_selected_threshold_metrics"]["confidence"]
    calibrated, calibrated_pages = score(production_records, selected_confidence, include_ap=False)
    calibration = {"model": "production", "threshold_selected_on": "validation", "confidence": selected_confidence, "fixed_threshold_test": test_results["production"], "calibrated_test": calibrated, "uncertainty": bootstrap_delta(test_pages["production"], calibrated_pages), "deployed": False}
    write_json(run_dir / "evaluation/production_calibrated_test_pages.json", calibrated_pages)
    write_json(run_dir / "proposed_operating_point.json", {"model_sha256": test_results["production"]["model_sha256"], "confidence": selected_confidence, "selection": "maximum F1 on validation only; proposal for review", "deployed": False})
    latency = latency_comparison(baseline, target, extras=extra_models)
    history = read_history(run_dir)
    best_row = max(history, key=lambda r: r["metrics/mAP50-95(B)"])
    if refinement and "checkpoint_epoch" in refinement["selected_candidate"]:
        epoch = refinement["selected_candidate"]["checkpoint_epoch"]
        best_row = next(r for r in history if int(r["epoch"]) == epoch)
    summary = {"completed_at": now(), "production": test_results["production"], "candidate": test_results["candidate"], "uncertainty": intervals, "latency": latency, "best_epoch": int(best_row["epoch"]), "best_validation_mAP50_95": best_row["metrics/mAP50-95(B)"], "test_tuning": False, "historical_baseline_training_split": "unknown; baseline may have seen some current evaluation pages", "browser_caveat": "Shared OpenCV offline proxy, not an end-to-end Chromium/WASM benchmark", "artifacts": {p.name: {"bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()} for p in target.parent.iterdir() if p.is_file()}}
    summary["calibration_study"] = calibration
    if reused:
        ablation_metrics, _ = evaluate(run_dir, ablation, "ablation", "test")
        original_metrics = json.loads((original / "evaluation/candidate_test_metrics.json").read_text(encoding="utf-8"))
        original_pages = json.loads((original / "evaluation/candidate_test_pages.json").read_text(encoding="utf-8"))
        summary["resolution_study"] = {"test_previously_observed": True, "purpose": "follow-up requested by user after inspection of 800px run; same frozen chapter split, no test-gradient updates", "changed_training_parameters": reused["changed_training_parameters"], "train800_infer800": original_metrics, "train800_infer1280": ablation_metrics, "train1280_infer1280": test_results["candidate"], "candidate1280_vs_candidate800_uncertainty": bootstrap_delta(original_pages, test_pages["candidate"])}
    if refinement:
        initial1280_metrics, _ = evaluate(run_dir, initial1280["onnx"], "initial1280", "test")
        summary["resolution_study"]["train1280_infer1280"] = initial1280_metrics
        summary["resolution_study"]["selected_vs_initial800_uncertainty"] = summary["resolution_study"].pop("candidate1280_vs_candidate800_uncertainty")
        summary["refinement_study"] = refinement
        directories = {Path(c["run_dir"]) for c in refinement["candidates"]}
        summary["refinement_study"]["total_training_seconds"] = sum(json.loads((d / "training_complete.json").read_text(encoding="utf-8"))["elapsed_seconds"] for d in directories)
        summary["refinement_study"]["total_epochs"] = sum(len(read_history(d)) for d in directories)
    write_json(run_dir / "comparison.json", summary)
    dashboard(run_dir, "Comparaison terminée", {"best_epoch": summary["best_epoch"], "production_f1": test_results["production"]["f1_50"], "candidate_f1": test_results["candidate"]["f1_50"]})
    print(json.dumps({"completed_at": summary["completed_at"], "selected": refinement["selected"] if refinement else "candidate", "comparison_file": str(run_dir / "comparison.json"), "production_f1": summary["production"]["f1_50"], "candidate_f1": summary["candidate"]["f1_50"], "production_calibrated_f1": calibrated["f1_50"], "production_proposed_confidence": selected_confidence}, ensure_ascii=True, indent=2), flush=True)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    finalize(args.run_dir)
