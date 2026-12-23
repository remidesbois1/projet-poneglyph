"""One final high-resolution warm start after the bounded hard-page loop."""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
import traceback
from pathlib import Path

from experiment_data import now, write_json
from improve_experiment import HERE, export_validate, mine, progress, promote, read, weighted_dataset


def run(root, resolution, epochs):
    root = root.resolve()
    while not (root / "selection_complete.json").exists() and not (root / "selection_before_resolution.json").exists():
        if (root / "failure.json").exists():
            raise RuntimeError("Initial refinement failed; resolve it before resolution adaptation")
        time.sleep(5)
    state = read(root / ("selection_complete.json" if (root / "selection_complete.json").exists() else "selection_before_resolution.json"))
    selected = state["selected_candidate"]
    if selected["imgsz"] >= resolution or any(c["name"] == f"Adaptation {resolution}" for c in state["candidates"]):
        return
    write_json(root / "selection_before_resolution.json", state)
    (root / "selection_complete.json").unlink(missing_ok=True)
    state["max_rounds"] = len(state["candidates"]) - 2 + 1
    state["native_epochs_per_round"] = state["epochs_per_round"]
    state["epochs_per_round"] = epochs
    state["resolution_adaptation"] = {"planned_at": now(), "purpose": "test higher resolution as a warm start after native-resolution refinements; validation-only selection", "parent": selected["name"], "target_imgsz": resolution, "epochs": epochs, "batch": 16, "lr": .0001}
    destination = root / f"adapt-{resolution}"
    destination.mkdir(exist_ok=True)
    state["current_run"] = str(destination)
    (root / "adaptation_failure.json").unlink(missing_ok=True)
    progress(root, state, f"Adaptation progressive à {resolution} px : analyse des pages d'apprentissage")
    mining = mine(Path(state["source_run"]), {**selected, "imgsz": resolution}, destination)
    weighted_dataset(Path(state["source_run"]), destination, mining)
    command = [sys.executable, "-u", str(HERE / "experiment.py"), "--run-dir", str(destination), "--initial-weights", selected["weights"], "--refine", "--lr", ".0001", "--imgsz", str(resolution), "--batch", "16", "--epochs", str(epochs), "--patience", "12"]
    # A progress-view failure must never launch a duplicate GPU training.
    import psutil
    existing = []
    for process in psutil.process_iter(["cmdline"]):
        argv = process.info["cmdline"] or []
        if "--run-dir" in argv:
            index = argv.index("--run-dir")
            if index + 1 < len(argv) and Path(argv[index + 1]).resolve() == destination:
                if any(Path(a).name == "experiment.py" for a in argv):
                    existing.append(process)
    if existing:
        print(f"Watching existing training processes: {[p.pid for p in existing]}", flush=True)
        while not (destination / "training_complete.json").exists() and any(p.is_running() for p in existing):
            progress(root, state, f"Adaptation {resolution} px : entraînement repris en suivi")
            time.sleep(5)
    if not (destination / "training_complete.json").exists():
        if (destination / "train/weights/last.pt").exists():
            command.append("--resume")
        with (destination / "train.stdout.log").open("w", encoding="utf-8") as stdout, (destination / "train.stderr.log").open("w", encoding="utf-8") as stderr:
            process = subprocess.Popen(command, cwd=HERE, stdout=stdout, stderr=stderr)
            while process.poll() is None:
                progress(root, state, f"Adaptation {resolution} px : {mining['upweighted_pages']} pages renforcées")
                time.sleep(5)
            if process.returncode:
                raise RuntimeError(f"Resolution adaptation failed: {destination}")
    progress(root, state, f"Adaptation {resolution} px : mesure sur la validation")
    candidate = export_validate(destination, f"Adaptation {resolution}")
    candidate.update({"parent": selected["name"], "mining": {k: v for k, v in mining.items() if k != "pages"}, "lr": .0001, "epochs_planned": epochs, "promotion_policy": state["promotion_policy"]})
    accepted = promote(candidate["validation"], selected["validation"])
    candidate["promoted"] = accepted
    state["candidates"].append(candidate)
    if accepted:
        selected = candidate
    state.update({"selected": selected["name"], "selected_candidate": selected, "completed_at": now()})
    state.pop("current_run", None)
    write_json(root / "selection_complete.json", state)
    progress(root, state, f"Sélection finale terminée : {selected['name']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--imgsz", type=int, default=1280)
    parser.add_argument("--epochs", type=int, default=30)
    args = parser.parse_args()
    try:
        run(args.run_dir, args.imgsz, args.epochs)
    except Exception as error:
        write_json(args.run_dir / "adaptation_failure.json", {"at": now(), "error": str(error), "traceback": traceback.format_exc()})
        raise
