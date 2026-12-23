"""The scorer shared by OCR benchmarks. documentation/ml_evaluation.md explains when to use it.

`bubble-cer-v1` — one transcription per bubble.
    Both texts get Unicode NFC and collapsed whitespace, nothing else: case, accents,
    punctuation and quotes count. CER and WER are corpus rates (sum of edits / sum of
    reference characters or words). Exact match is the share of equal normalized texts.

`page-ocr-v1` — texts and boxes of a whole page.
    Boxes are [x1, y1, x2, y2]. Texts are compared after a one-to-one assignment at
    IoU >= 0.1; a missed bubble counts as deletions, an extra one as insertions.
    Detection precision and recall use IoU >= 0.5. All rates are summed over pages.

`page-matched-v0` — historical page score of LightOnOCR 2 and Surya 2.
    Mean over pages of the mean CER of bubbles matched at IoU >= 0.5. A missed bubble
    does not raise the CER, so it must never be compared with `page-ocr-v1`.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

BUBBLE_PROTOCOL = "bubble-cer-v1"
PAGE_PROTOCOL = "page-ocr-v1"
LEGACY_PAGE_PROTOCOL = "page-matched-v0"
TEXT_MATCH_IOU = 0.1
DETECTION_IOU = 0.5
LEGACY_IOU_THRESHOLDS = (0.3, 0.5, 0.75, 0.9)

try:
    from rapidfuzz.distance.Levenshtein import distance as edit_distance
except ImportError:
    def edit_distance(a, b) -> int:
        """Levenshtein distance between two strings or two word lists."""
        if len(a) < len(b):
            a, b = b, a
        previous = list(range(len(b) + 1))
        for i, x in enumerate(a, 1):
            current = [i]
            for j, y in enumerate(b, 1):
                current.append(min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (x != y)))
            previous = current
        return previous[-1]


def normalize_text(text) -> str:
    return " ".join(unicodedata.normalize("NFC", str(text or "")).split())


def text_counts(reference, prediction) -> dict[str, int]:
    """Additive counts of one transcription; sum them before computing rates."""
    reference, prediction = normalize_text(reference), normalize_text(prediction)
    words, predicted_words = reference.split(), prediction.split()
    return {
        "samples": 1,
        "char_edits": edit_distance(reference, prediction), "chars": len(reference),
        "word_edits": edit_distance(words, predicted_words), "words": len(words),
        "exact": int(reference == prediction), "blank": int(not prediction),
    }


def _sum(counts: list[dict]) -> dict:
    return {key: sum(row[key] for row in counts) for key in counts[0]}


def bubble_metrics(samples: list[dict], prediction_key: str = "prediction") -> dict:
    """Score [{reference, <prediction_key>}] with `bubble-cer-v1`."""
    if not samples:
        raise ValueError("Cannot score an empty evaluation")
    total = _sum([text_counts(sample["reference"], sample.get(prediction_key)) for sample in samples])
    return {
        "protocol": BUBBLE_PROTOCOL, "sample_count": total["samples"],
        "cer": total["char_edits"] / max(total["chars"], 1),
        "wer": total["word_edits"] / max(total["words"], 1),
        "exact_match": total["exact"] / total["samples"],
        "blank_rate": total["blank"] / total["samples"],
        "char_edits": total["char_edits"], "reference_chars": total["chars"],
    }


def page_bootstrap(samples: list[dict], prediction_key: str = "prediction", iterations: int = 5000, seed: int = 42) -> dict:
    """95 % interval that resamples pages: bubbles of one page are not independent."""
    pages = defaultdict(list)
    for sample in samples:
        pages[str(sample["page_id"])].append(text_counts(sample["reference"], sample.get(prediction_key)))
    totals = [_sum(rows) for _, rows in sorted(pages.items())]
    rng = random.Random(seed)
    cer, exact = [], []
    for _ in range(iterations):
        draw = _sum(rng.choices(totals, k=len(totals)))
        cer.append(draw["char_edits"] / max(draw["chars"], 1))
        exact.append(draw["exact"] / draw["samples"])

    def interval(values):
        values.sort()
        return [values[int(0.025 * iterations)], values[int(0.975 * iterations)]]

    return {"unit": "page", "pages": len(totals), "iterations": iterations, "seed": seed,
            "cer_ci95": interval(cer), "exact_match_ci95": interval(exact)}


def box_iou(a, b) -> float:
    width = min(a[2], b[2]) - max(a[0], b[0])
    height = min(a[3], b[3]) - max(a[1], b[1])
    intersection = max(0, width) * max(0, height)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection
    return intersection / union if union > 0 else 0.0


def box_giou(a, b) -> float:
    iou = box_iou(a, b)
    enclosing = (max(a[2], b[2]) - min(a[0], b[0])) * (max(a[3], b[3]) - min(a[1], b[1]))
    if enclosing <= 0:
        return iou
    areas = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1])
    union = areas / (1 + iou)
    return iou - (enclosing - union) / enclosing


def iou_matrix(references: list[dict], predictions: list[dict]):
    import numpy as np

    values = [[box_iou(r["bbox"], p["bbox"]) for p in predictions] for r in references]
    return np.asarray(values, dtype=float).reshape(len(references), len(predictions))


def assign_boxes(matrix, threshold: float) -> list[tuple[int, int]]:
    """Largest one-to-one assignment above the threshold, then the highest total IoU."""
    from scipy.optimize import linear_sum_assignment

    if not matrix.size:
        return []
    eligible = matrix >= threshold
    score = eligible * (min(matrix.shape) + 1.0) + matrix * eligible
    rows, columns = linear_sum_assignment(-score)
    return [(int(r), int(c)) for r, c in zip(rows, columns) if eligible[r, c]]


def match_greedy(predictions, references, iou_threshold: float = DETECTION_IOU):
    """Best IoU first. Returns (prediction, reference, IoU) and the unmatched indexes."""
    candidates = sorted(
        (
            (-iou, i, j)
            for i, prediction in enumerate(predictions)
            for j, reference in enumerate(references)
            if (iou := box_iou(prediction["bbox"], reference["bbox"])) >= iou_threshold
        ),
    )
    pairs, used_predictions, used_references = [], set(), set()
    for negative_iou, i, j in candidates:
        if i not in used_predictions and j not in used_references:
            pairs.append((i, j, -negative_iou))
            used_predictions.add(i)
            used_references.add(j)
    return (
        pairs,
        [j for j in range(len(references)) if j not in used_references],
        [i for i in range(len(predictions)) if i not in used_predictions],
    )


def page_metrics(results: list[dict]) -> dict:
    """Score [{gt_items, pred_items}] with `page-ocr-v1`; items are {text, bbox}."""
    if not results:
        raise ValueError("Cannot score an empty evaluation")
    counts, matched, references, predictions = [], 0, 0, 0
    empty = {"text": ""}
    for result in results:
        gt, predicted = result["gt_items"], result["pred_items"]
        matrix = iou_matrix(gt, predicted)
        pairs = assign_boxes(matrix, TEXT_MATCH_IOU)
        used_gt, used_predicted = {g for g, _ in pairs}, {p for _, p in pairs}
        texts = [(gt[g], predicted[p]) for g, p in pairs]
        texts += [(item, empty) for i, item in enumerate(gt) if i not in used_gt]
        extra = [(empty, item) for i, item in enumerate(predicted) if i not in used_predicted]
        counts += [text_counts(a["text"], b["text"]) for a, b in texts]
        counts += [{**text_counts(a["text"], b["text"]), "samples": 0, "exact": 0} for a, b in extra]
        matched += len(assign_boxes(matrix, DETECTION_IOU))
        references += len(gt)
        predictions += len(predicted)
    total = _sum(counts) if counts else dict.fromkeys(text_counts("", ""), 0)
    precision, recall = matched / max(predictions, 1), matched / max(references, 1)
    return {
        "protocol": PAGE_PROTOCOL, "page_count": len(results), "bubble_count": references,
        "cer": total["char_edits"] / max(total["chars"], 1),
        "wer": total["word_edits"] / max(total["words"], 1),
        "exact_bubble_rate": total["exact"] / max(references, 1),
        "precision@0_5": precision, "recall@0_5": recall,
        "f1@0_5": 2 * precision * recall / max(precision + recall, 1e-12),
    }


def legacy_page_metrics(results: list[dict]) -> dict:
    """`page-matched-v0`: keeps the published LightOnOCR 2 and Surya 2 numbers reproducible."""
    import numpy as np

    def mean(values, default=0.0):
        return float(np.mean(values)) if values else default

    def percentile(values, q):
        return float(np.percentile(values, q)) if values else 0.0

    def collapse(text):
        return re.sub(r"\s+", " ", str(text or "")).strip()

    def area(box):
        return max(0, (box[2] - box[0]) * (box[3] - box[1]))

    def word_error(reference, prediction):
        if not reference:
            return float(bool(prediction))
        return edit_distance(reference.split(), prediction.split()) / len(reference.split())

    exact = 0
    ious, gious, area_errors, per_sample = [], [], [], []
    detection = {threshold: [] for threshold in LEGACY_IOU_THRESHOLDS}
    for result in results:
        gt, predicted = result["gt_items"], result["pred_items"]
        if not gt and not predicted:
            success = float(not result.get("error"))
            exact += int(success)
            for values in detection.values():
                values.append((success, success, success))
            sample = {"cer": 1.0 - success, "wer": 1.0 - success, "mean_iou": success, "detection_rate": success}
        else:
            exact += len(gt) == len(predicted) and collapse(result["pred_text"]) == collapse(result["gt_text"])
            for threshold, values in detection.items():
                pairs, missed, extra = match_greedy(predicted, gt, threshold)
                precision = len(pairs) / max(len(pairs) + len(extra), 1)
                recall = len(pairs) / max(len(pairs) + len(missed), 1)
                values.append((precision, recall, 2 * precision * recall / max(precision + recall, 1e-12)))
                if threshold == DETECTION_IOU:
                    matched = pairs
            texts = [(collapse(gt[g]["text"]), collapse(predicted[p]["text"])) for p, g, _ in matched]
            sample = {
                "cer": mean([edit_distance(b, a) / max(len(a), 1) for a, b in texts], 1.0),
                "wer": mean([word_error(a, b) for a, b in texts], 1.0),
                "mean_iou": mean([iou for _, _, iou in matched]),
                "detection_rate": detection[DETECTION_IOU][-1][1],
            }
            for p, g, iou in matched:
                ious.append(iou)
                gious.append(box_giou(predicted[p]["bbox"], gt[g]["bbox"]))
                if area(gt[g]["bbox"]) > 0:
                    area_errors.append(abs(area(predicted[p]["bbox"]) - area(gt[g]["bbox"])) / area(gt[g]["bbox"]))
        precision, recall, f1 = detection[DETECTION_IOU][-1]
        per_sample.append({
            "page_id": result.get("page_id"), **sample, "num_gt": len(gt), "num_pred": len(predicted),
            "precision@0_5": precision, "recall@0_5": recall, "f1@0_5": f1,
        })

    cers = [sample["cer"] for sample in per_sample]
    metrics = {
        "protocol": LEGACY_PAGE_PROTOCOL, "num_samples": len(results),
        "total_gt_bubbles": sum(len(result["gt_items"]) for result in results),
        "total_pred_bubbles": sum(len(result["pred_items"]) for result in results),
        "cer": mean(cers, 1.0), "wer": mean([sample["wer"] for sample in per_sample], 1.0),
        "exact_match_rate": exact / max(len(results), 1),
        "mean_iou": mean(ious), "median_iou": percentile(ious, 50), "mean_giou": mean(gious),
        "mean_bbox_area_error": mean(area_errors),
        "avg_detection_rate": mean([sample["detection_rate"] for sample in per_sample]),
        "avg_inference_time": mean([result.get("inference_time", 0.0) for result in results]),
        "generation_errors": sum(bool(result.get("error")) for result in results),
    }
    for threshold, values in detection.items():
        suffix = str(threshold).replace(".", "_")
        for index, name in enumerate(("precision", "recall", "f1")):
            metrics[f"{name}@{suffix}"] = mean([row[index] for row in values])
    metrics.update({
        "iou_distribution": ious, "cer_distribution": cers, "bbox_area_error_distribution": area_errors,
        "per_sample": per_sample,
        "iou_p25": percentile(ious, 25), "iou_p75": percentile(ious, 75),
        "iou_p90": percentile(ious, 90), "iou_p95": percentile(ious, 95),
        "cer_median": percentile(cers, 50) if cers else 1.0,
    })
    metrics["combined_score"] = (
        (1 - min(max(metrics["cer"], 0.0), 1.0)) * 0.4 + metrics["f1@0_5"] * 0.3
        + metrics["mean_iou"] * 0.2 + metrics["avg_detection_rate"] * 0.1
    )
    return metrics


def page_report(results: list[dict]) -> dict:
    """Historical page metrics, plus the comparable `page-ocr-v1` block."""
    return {**legacy_page_metrics(results), PAGE_PROTOCOL: page_metrics(results)}


BBOX_LINE = re.compile(r"(.+?)\s*\[(\d+),(\d+),(\d+),(\d+)\]")


def parse_bbox_lines(text: str, scale: int = 1000) -> list[dict]:
    """Parse `text [x1,y1,x2,y2]` lines; malformed or degenerate boxes are dropped."""
    items = []
    for line in str(text or "").splitlines():
        if match := BBOX_LINE.match(line.strip()):
            box = [int(value) for value in match.groups()[1:]]
            if max(box) <= scale and box[0] < box[2] and box[1] < box[3]:
                items.append({"text": match[1].strip(), "bbox": box})
    return items


def main() -> None:
    parser = argparse.ArgumentParser(description="Rescore private benchmark outputs; prints aggregates only.")
    parser.add_argument("files", nargs="+", type=Path, help='JSON files with "samples" (bubbles) or "results" (pages)')
    parser.add_argument("--prediction-key", default="prediction")
    parser.add_argument("--common-only", action="store_true", help="keep only the bubbles or pages present in every file")
    args = parser.parse_args()
    loaded = []
    for path in args.files:
        payload = json.loads(path.read_text(encoding="utf-8"))
        kind = "samples" if "samples" in payload else "results"
        key = "id" if kind == "samples" else "page_id"
        loaded.append((path, kind, {str(row[key]): row for row in payload[kind]}))
    if args.common_only:
        if len({kind for _, kind, _ in loaded}) != 1:
            parser.error("--common-only needs files of the same kind")
        shared = set.intersection(*(set(rows) for _, _, rows in loaded))
        loaded = [(path, kind, {key: rows[key] for key in sorted(shared)}) for path, kind, rows in loaded]
    for path, kind, rows in loaded:
        rows = list(rows.values())
        if kind == "samples":
            report = {**bubble_metrics(rows, args.prediction_key), **page_bootstrap(rows, args.prediction_key)}
        else:
            report = page_metrics(rows)
        print(json.dumps({"file": path.name, **report}, ensure_ascii=False))


if __name__ == "__main__":
    main()
