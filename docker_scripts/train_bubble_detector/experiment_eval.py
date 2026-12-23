"""Identical CPU ONNX inference and detection scoring for both artifacts."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from experiment_data import now, write_json

IOU_THRESHOLDS = np.linspace(.5, .95, 10)


def iou_matrix(truth, predicted):
    truth = np.asarray(truth, dtype=np.float64).reshape(-1, 4)
    predicted = np.asarray(predicted, dtype=np.float64).reshape(-1, 4)
    inter = np.maximum(0, np.minimum(truth[:, None, 2:], predicted[None, :, 2:]) - np.maximum(truth[:, None, :2], predicted[None, :, :2])).prod(2)
    a = np.maximum(0, truth[:, 2:] - truth[:, :2]).prod(1)
    b = np.maximum(0, predicted[:, 2:] - predicted[:, :2]).prod(1)
    return inter / np.maximum(a[:, None] + b[None, :] - inter, 1e-9)


def match(truth, predictions, thresholds=IOU_THRESHOLDS):
    """Confidence-priority one-to-one assignment, like current Ultralytics."""
    overlaps = iou_matrix(truth, predictions[:, :4])
    correct = np.zeros((len(predictions), len(thresholds)), dtype=bool)
    matches = np.full((len(predictions), len(thresholds)), -1, dtype=int)
    if not len(truth) or not len(predictions):
        return correct, matches
    used = np.zeros((len(truth), len(thresholds)), dtype=bool)
    for j in range(len(predictions)):
        available = np.where(used, 0, overlaps[:, j, None])
        k = available.argmax(0)
        ok = available[k, np.arange(len(thresholds))] >= thresholds
        correct[j] = ok
        used[k, np.arange(len(thresholds))] |= ok
        matches[j, ok] = k[ok]
    return correct, matches


def suppress_duplicates(predictions, threshold=.9):
    ordered = predictions[np.argsort(-predictions[:, 4], kind="stable")]
    kept = []
    for row in ordered:
        if kept and np.any(iou_matrix(np.asarray(kept)[:, :4], row[None, :4]) >= threshold):
            continue
        kept.append(row)
    return np.asarray(kept, dtype=np.float64).reshape(-1, 6)


def prepare_input(image, size):
    height, width = image.shape[:2]
    scale = min(size / width, size / height)
    new_w, new_h = math.floor(width * scale + .5), math.floor(height * scale + .5)
    pad_x, pad_y = (size - new_w) / 2, (size - new_h) / 2
    resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    affine = np.asarray([[1, 0, pad_x], [0, 1, pad_y]], dtype=np.float32)
    canvas = cv2.warpAffine(resized, affine, (size, size), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(128, 128, 128))
    tensor = np.ascontiguousarray(canvas[:, :, ::-1].transpose(2, 0, 1)[None], dtype=np.float32) / 255
    return tensor, (scale, pad_x, pad_y)


def decode_output(output, geometry):
    output = output.astype(np.float64)
    scale, pad_x, pad_y = geometry
    if not np.isfinite(output).all():
        raise RuntimeError("Non-finite model predictions")
    output = output[(output[:, 4] >= .001) & (output[:, 5] == 0)]
    output[:, [0, 2]] = (output[:, [0, 2]] - pad_x) / scale
    output[:, [1, 3]] = (output[:, [1, 3]] - pad_y) / scale
    w = np.floor(output[:, 2] - output[:, 0] + .5)
    h = np.floor(output[:, 3] - output[:, 1] + .5)
    output[:, :2] = np.floor(output[:, :2] + .5)
    output[:, 2] = output[:, 0] + w
    output[:, 3] = output[:, 1] + h
    output = output[(w > 0) & (h > 0)]
    return suppress_duplicates(output)


class Detector:
    def __init__(self, path, threads=4):
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
        self.name = self.session.get_inputs()[0].name
        shape = self.session.get_inputs()[0].shape
        if len(shape) != 4 or shape[:2] != [1, 3] or not isinstance(shape[2], int) or shape[2] != shape[3] or shape[2] % 32 or self.session.get_outputs()[0].shape != [1, 300, 6]:
            raise ValueError(f"Incompatible browser model contract: {shape}, {self.session.get_outputs()[0].shape}")
        self.size = shape[2]
        for _ in range(5):
            self.session.run(None, {self.name: np.zeros((1, 3, self.size, self.size), dtype=np.float32)})

    def predict(self, image):
        # Subpixel padding follows the canvas layout; resize interpolation can
        # differ slightly from Chromium, so this is a shared offline proxy.
        tensor, geometry = prepare_input(image, self.size)
        t0 = time.perf_counter()
        output = self.session.run(None, {self.name: tensor})[0][0]
        infer_ms = (time.perf_counter() - t0) * 1000
        # The worker rounds x,y,w,h separately, without clipping to the page.
        return decode_output(output, geometry), infer_ms


def score(records, threshold=.45, include_ap=True):
    all_correct, all_conf = [], []
    count = 0
    totals = {"tp50": 0, "fp50": 0, "fn50": 0, "tp75": 0, "fp75": 0, "fn75": 0}
    per_page = []
    for record in records:
        truth = np.asarray(record["truth"], dtype=float).reshape(-1, 4)
        predictions = np.asarray(record["predictions"], dtype=float).reshape(-1, 6)
        correct, matches = match(truth, predictions)
        count += len(truth)
        all_correct.append(correct)
        all_conf.append(predictions[:, 4])
        kept = predictions[:, 4] >= threshold
        details = {"page_id": record["page_id"], "chapter_number": record["chapter_number"], "ground_truth": len(truth), "predicted": int(kept.sum()), "inference_ms": record["inference_ms"]}
        for column, label in ((0, "50"), (5, "75")):
            tp = int(correct[kept, column].sum())
            fp, fn = int(kept.sum()) - tp, len(truth) - tp
            for key, value in (("tp" + label, tp), ("fp" + label, fp), ("fn" + label, fn)):
                totals[key] += value
                details[key] = value
        ids = matches[kept, 0]
        details["missed_truth_indices"] = sorted(set(range(len(truth))) - set(ids[ids >= 0].tolist()))
        details["false_positive_indices"] = np.flatnonzero(kept & ~correct[:, 0]).tolist()
        per_page.append(details)
    metrics = {"pages": len(records), "bubbles": count, "confidence": threshold, **totals}
    for label in ("50", "75"):
        tp, fp, fn = (totals[k + label] for k in ("tp", "fp", "fn"))
        metrics["precision" + label] = tp / max(tp + fp, 1)
        metrics["recall" + label] = tp / max(tp + fn, 1)
        metrics["f1_" + label] = 2 * tp / max(2 * tp + fp + fn, 1)
    times = [r["inference_ms"] for r in records]
    metrics["cpu_latency_ms"] = {"median": float(np.median(times)), "mean": float(np.mean(times)), "p95": float(np.percentile(times, 95))}
    metrics["perfect_pages50"] = sum(p["fp50"] == p["fn50"] == 0 for p in per_page)
    if include_ap:
        # Established 101-point AP integration; all detections above 0.001,
        # entirely independent of the operating confidence threshold.
        from ultralytics.utils.metrics import ap_per_class
        correct = np.concatenate(all_correct)
        conf = np.concatenate(all_conf)
        ap = ap_per_class(correct, conf, np.zeros(len(conf)), np.zeros(count), names={0: "bubble"})[5]
        metrics.update({"mAP50": float(ap[:, 0].mean()), "mAP75": float(ap[:, 5].mean()), "mAP50_95": float(ap.mean())})
    return metrics, per_page


def threshold_sweep(records):
    """Matching is confidence-ordered, so lower thresholds only add a suffix."""
    confidences, correct, ground_truth = [], [], 0
    for record in records:
        predictions = np.asarray(record["predictions"], dtype=float).reshape(-1, 6)
        truth = record["truth"]
        flags, _ = match(truth, predictions, np.asarray([.5]))
        confidences.extend(predictions[:, 4].tolist())
        correct.extend(flags[:, 0].tolist())
        ground_truth += len(truth)
    confidences, correct = np.asarray(confidences), np.asarray(correct, dtype=bool)
    output = []
    for value in np.arange(.10, .851, .025):
        threshold = float(round(value, 3))
        kept = confidences >= threshold
        tp = int(correct[kept].sum())
        fp, fn = int(kept.sum()) - tp, ground_truth - tp
        output.append({"confidence": threshold, "precision50": tp / max(tp + fp, 1), "recall50": tp / max(tp + fn, 1), "f1_50": 2 * tp / max(2 * tp + fp + fn, 1), "tp50": tp, "fp50": fp, "fn50": fn})
    return output


def evaluate(run_dir, model_path, model_name, split):
    run_dir, model_path = Path(run_dir), Path(model_path)
    manifest = json.loads((run_dir / "dataset/manifest.json").read_text(encoding="utf-8"))
    path = run_dir / f"evaluation/{model_name}_{split}_predictions.json"
    model_sha = hashlib.sha256(model_path.read_bytes()).hexdigest()
    if path.exists():
        cached = json.loads(path.read_text(encoding="utf-8"))
        if cached["model_sha256"] != model_sha:
            raise RuntimeError("Cached predictions belong to different model bytes")
        records = cached["records"]
    else:
        detector = Detector(model_path)
        records = []
        for i, page in enumerate(manifest["splits"][split], 1):
            image = cv2.imread(str(run_dir / "dataset" / page["image"]))
            if image is None:
                raise RuntimeError(f"Unreadable image {page['page_id']}")
            predictions, latency = detector.predict(image)
            records.append({"page_id": page["page_id"], "chapter_number": page["chapter_number"], "truth": [b["xyxy"] for b in page["boxes"]], "predictions": predictions.tolist(), "inference_ms": latency})
            if i % 50 == 0:
                print(f"{model_name}/{split}: {i}/{len(manifest['splits'][split])}", flush=True)
        write_json(path, {"created_at": now(), "model_sha256": model_sha, "records": records})
    metrics, pages = score(records)
    import onnx
    graph = onnx.load(str(model_path), load_external_data=False)
    input_shape = [d.dim_value for d in graph.graph.input[0].type.tensor_type.shape.dim]
    metrics.update({"model": model_name, "model_sha256": model_sha, "model_bytes": model_path.stat().st_size, "input_size": input_shape[-1], "split": split, "protocol": f"CPU ONNX FP32; {input_shape[-1]} square; OpenCV canvas proxy pad128; rounded boxes; duplicate IoU .9; score .45; greedy confidence matching; AP score>=.001"})
    if split == "val":
        sweep = threshold_sweep(records)
        metrics["validation_threshold_sweep"] = sweep
        metrics["selected_confidence"] = max(sweep, key=lambda r: r["f1_50"])["confidence"]
    else:
        val = json.loads((run_dir / f"evaluation/{model_name}_val_metrics.json").read_text(encoding="utf-8"))
        metrics["validation_selected_threshold_metrics"] = score(records, val["selected_confidence"], include_ap=False)[0]
    write_json(run_dir / f"evaluation/{model_name}_{split}_metrics.json", metrics)
    write_json(run_dir / f"evaluation/{model_name}_{split}_pages.json", pages)
    print(json.dumps({k: v for k, v in metrics.items() if k not in ("validation_threshold_sweep", "validation_selected_threshold_metrics")}, indent=2), flush=True)
    return metrics, pages


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--split", choices=["val", "test"], default="val")
    args = parser.parse_args()
    evaluate(args.run_dir, args.model, args.name, args.split)
