"""Select saved checkpoints with the actual square, pad128 application proxy."""
from __future__ import annotations

import argparse
import gc
import hashlib
import shutil
from pathlib import Path

import cv2
import numpy as np

from experiment import read_history
from experiment_data import now, write_json
from experiment_eval import decode_output, evaluate, prepare_input, score
from improve_experiment import progress, promote, read


def run(root):
    import torch
    from ultralytics import YOLO
    root = root.resolve()
    state = read(root / ("selection_complete.json" if (root / "selection_complete.json").exists() else "selection_before_checkpoint_scan.json"))
    original_selection = state["selected_candidate"]
    selected = original_selection
    write_json(root / "selection_before_checkpoint_scan.json", state)
    (root / "selection_complete.json").unlink(missing_ok=True)
    state.pop("current_run", None)
    progress(root, state, "Choix des checkpoints au prétraitement carré de l'application")
    torch.set_num_threads(6)
    torch.cuda.set_per_process_memory_fraction(.45, 0)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    runs = {c["run_dir"]: c for c in state["candidates"]}
    source = Path(state["source_run"])
    pages = read(source / "dataset/manifest.json")["splits"]["val"]
    scan = []
    for size in sorted({c["imgsz"] for c in runs.values()}):
        inputs = [prepare_input(cv2.imread(str(source / "dataset" / p["image"])), size) for p in pages]
        for directory, parent in runs.items():
            if parent["imgsz"] != size:
                continue
            directory = Path(directory)
            history = read_history(directory)
            for path in sorted((directory / "train/weights").glob("*.pt")):
                native = YOLO(path)
                epoch = int(native.ckpt.get("epoch", -1)) + 1
                if epoch <= 0:
                    epoch = int((max(history, key=lambda r: r["metrics/mAP50-95(B)"]) if path.stem == "best" else history[-1])["epoch"])
                model = native.model.to("cuda").float().eval()
                model.end2end = True
                model.fuse(verbose=False)
                model.model[-1].export = True
                model.model[-1].format = "onnx"
                records = []
                with torch.inference_mode():
                    for start in range(0, len(pages), 8):
                        batch = torch.from_numpy(np.concatenate([item[0] for item in inputs[start:start+8]])).to("cuda")
                        output = model(batch)
                        if isinstance(output, (list, tuple)):
                            output = output[0]
                        output = output.cpu().numpy()
                        for offset, raw in enumerate(output):
                            index = start + offset
                            page = pages[index]
                            predictions = decode_output(raw, inputs[index][1])
                            records.append({"page_id": page["page_id"], "chapter_number": page["chapter_number"], "truth": [b["xyxy"] for b in page["boxes"]], "predictions": predictions.tolist(), "inference_ms": 0.})
                metrics, _ = score(records)
                entry = {"parent": parent["name"], "run_dir": str(directory), "weights": str(path), "epoch": epoch, "imgsz": size, "validation_gpu_fp32": {k: metrics[k] for k in ("mAP50_95", "mAP50", "f1_50", "recall50", "fn50", "fp50")}}
                scan.append(entry)
                write_json(root / "checkpoint_scan.json", {"stage": "scanning validation only", "checks": scan})
                print(f"CHECKPOINT {parent['name']} {path.name} epoch={epoch} val_map95={metrics['mAP50_95']:.6f} val_f1={metrics['f1_50']:.6f}", flush=True)
                del model, native, output, batch, records
                gc.collect()
                torch.cuda.empty_cache()
        del inputs
        gc.collect()
    candidates = sorted((c for c in scan if promote(c["validation_gpu_fp32"], original_selection["validation"])), key=lambda c: -c["validation_gpu_fp32"]["mAP50_95"])[:3]
    confirmed = []
    artifacts = root / "checkpoint_candidates"
    artifacts.mkdir(exist_ok=True)
    for index, candidate in enumerate(candidates, 1):
        progress(root, state, f"Confirmation ONNX CPU du checkpoint {index} / {len(candidates)}")
        target = artifacts / f"checkpoint_{index}.onnx"
        export = YOLO(candidate["weights"]).export(format="onnx", imgsz=candidate["imgsz"], batch=1, dynamic=False, simplify=True, opset=12, nms=False, device="cpu", quantize=32)
        shutil.copy2(export, target)
        name = "checkpoint_" + hashlib.sha256(target.read_bytes()).hexdigest()[:12]
        metrics, _ = evaluate(source, target, name, "val")
        promoted = promote(metrics, selected["validation"])
        record = {"name": f"Checkpoint {candidate['parent']} E{candidate['epoch']}", "run_dir": candidate["run_dir"], "imgsz": candidate["imgsz"], "weights": candidate["weights"], "onnx": str(target), "validation": metrics, "parent": candidate["parent"], "checkpoint_epoch": candidate["epoch"], "promoted": promoted}
        confirmed.append(record)
        if promoted:
            selected = record
    state["candidates"].extend(confirmed)
    state["checkpoint_scan"] = {"completed_at": now(), "checked": len(scan), "cpu_confirmed": len(confirmed), "protocol": "validation only; square OpenCV pad128 and application rounding/duplicate suppression; GPU FP32 shortlist then full CPU ONNX confirmation; same promotion guards; no test use", "reason": "Native training validation uses rectangular batches, so saved checkpoints are checked against the square exported-model protocol"}
    write_json(root / "checkpoint_scan.json", {**state["checkpoint_scan"], "checks": scan, "confirmed": confirmed})
    state.update({"selected": selected["name"], "selected_candidate": selected, "completed_at": now()})
    write_json(root / "selection_complete.json", state)
    progress(root, state, f"Checkpoint final retenu : {selected['name']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    run(parser.parse_args().run_dir)
