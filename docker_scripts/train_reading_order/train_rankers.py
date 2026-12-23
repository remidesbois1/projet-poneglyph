#!/usr/bin/env python3
"""Train, evaluate and export the two ReaderNet reading-order rankers (CPU is enough).

Inputs:
- polygon annotations written by `scripts/polygon_case_annotator` (cases in reading order);
- the matching `dataset.json` of the same tool, for bubble boxes and their order.
"""

from __future__ import annotations

import argparse
import copy
import json
import random
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from features import (
    BUBBLE_FEATURES,
    PANEL_FEATURES,
    assign_bubble,
    box_polygon,
    bubble_pair_features,
    canonical_polygon,
    panel_pair_features,
)

ANNOTATOR = Path(__file__).resolve().parents[2] / "scripts" / "polygon_case_annotator"
SPLITS = ("train", "val", "test")
HEADS = {"panel": PANEL_FEATURES, "bubble": BUBBLE_FEATURES}


@dataclass
class Group:
    """Items to order together, already in reading order, with all directed pairs."""

    page_id: int
    size: int
    pairs: list[tuple[int, int]]
    features: np.ndarray


def make_group(page_id: int, items: list, builder) -> Group:
    pairs = [(i, j) for i in range(len(items)) for j in range(len(items)) if i != j]
    rows = np.asarray([builder(items[i], items[j]) for i, j in pairs], dtype=np.float32)
    return Group(page_id, len(items), pairs, rows)


def page_panels(page: dict, as_boxes: bool = False) -> list[np.ndarray]:
    width, height = page["width"], page["height"]
    cases = sorted(page["cases"], key=lambda case: case["order"])
    if not as_boxes:
        return [canonical_polygon(case["polygon"], width, height) for case in cases]
    panels = []
    for case in cases:
        xs, ys = zip(*case["polygon"])
        panels.append(box_polygon((min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)), width, height))
    return panels


def load_groups(annotations: Path, bubbles: Path, as_boxes: bool = False) -> dict[str, dict[str, list[Group]]]:
    """Return {head: {split: groups}}; single-item panels have nothing to order."""
    sources = {page["page_id"]: page for page in json.loads(bubbles.read_text(encoding="utf-8"))["pages"]}
    groups = {head: {split: [] for split in SPLITS} for head in HEADS}
    for page in json.loads(annotations.read_text(encoding="utf-8"))["pages"]:
        if not page["cases"]:
            continue
        split = page.get("split")
        if split not in SPLITS:
            raise ValueError(f"Page {page['page_id']} has no split: export the YOLO dataset from the annotator first")
        panels = page_panels(page, as_boxes)
        groups["panel"][split].append(make_group(page["page_id"], panels, panel_pair_features))
        width, height = page["width"], page["height"]
        members = defaultdict(list)
        ordered = [
            bubble for bubble in sources.get(page["page_id"], {}).get("bubbles", [])
            if bubble.get("order") is not None and bubble.get("statut", "Validé") == "Validé"
        ]
        for bubble in sorted(ordered, key=lambda item: (item["order"], item["id"])):
            box = tuple(bubble[key] for key in ("x", "y", "w", "h"))
            members[assign_bubble(box, panels, width, height)[0]].append(box)
        for index, items in sorted(members.items()):
            if len(items) > 1:
                groups["bubble"][split].append(make_group(
                    page["page_id"], items,
                    lambda a, b, panel=panels[index]: bubble_pair_features(a, b, panel, width, height),
                ))
    return groups


def decode(group: Group, probabilities: np.ndarray) -> list[int]:
    """Browser decoding: rank by the sum of pairwise probabilities, ties by input order."""
    scores = np.zeros(group.size)
    for (first, _), probability in zip(group.pairs, probabilities):
        scores[first] += probability
    return sorted(range(group.size), key=lambda index: (-scores[index], index))


def evaluate(groups: list[Group], predict) -> dict:
    pairs = correct_pairs = positions = correct_positions = exact = 0
    for group in groups:
        logits = predict(group.features) if group.pairs else np.zeros(0)
        labels = np.asarray([first < second for first, second in group.pairs], dtype=bool)
        order = decode(group, 1 / (1 + np.exp(-logits)))
        pairs += len(labels)
        correct_pairs += int(((logits >= 0) == labels).sum())
        positions += group.size
        correct_positions += sum(index == rank for rank, index in enumerate(order))
        exact += order == sorted(order)
    return {
        "groups": len(groups), "pairs": pairs, "exact": exact,
        "exact_accuracy": exact / len(groups) if groups else None,
        "pair_accuracy": correct_pairs / pairs if pairs else None,
        "position_accuracy": correct_positions / positions if positions else None,
    }


def build_model(mean: np.ndarray, scale: np.ndarray, hidden: int, dropout: float):
    import torch

    class PairRanker(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.register_buffer("feature_mean", torch.as_tensor(mean, dtype=torch.float32))
            self.register_buffer("feature_scale", torch.as_tensor(scale, dtype=torch.float32))
            layers = []
            size = len(mean)
            for _ in range(2):
                layers += [torch.nn.Linear(size, hidden), torch.nn.GELU(), torch.nn.Dropout(dropout)]
                size = hidden
            self.network = torch.nn.Sequential(*layers, torch.nn.Linear(size, 1))

        def forward(self, features):
            return self.network((features - self.feature_mean) / self.feature_scale).squeeze(-1)

    return PairRanker()


def train_head(groups: dict[str, list[Group]], args) -> tuple[object, dict]:
    import torch

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    usable = [group for group in groups["train"] if group.pairs]
    features = np.concatenate([group.features for group in usable])
    labels = np.asarray([i < j for group in usable for i, j in group.pairs], dtype=np.float32)
    scale = features.std(axis=0)
    model = build_model(features.mean(axis=0), np.where(scale < 1e-6, 1.0, scale), args.hidden, args.dropout)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    inputs, targets = torch.from_numpy(features), torch.from_numpy(labels)

    def predict(rows):
        model.eval()
        with torch.inference_mode():
            return model(torch.from_numpy(rows)).numpy()

    best_key, best_state, best_epoch, history = None, None, 0, []
    for epoch in range(1, args.epochs + 1):
        model.train()
        total = 0.0
        for batch in torch.randperm(len(targets)).split(args.batch):
            optimizer.zero_grad()
            loss = torch.nn.functional.binary_cross_entropy_with_logits(model(inputs[batch]), targets[batch])
            loss.backward()
            optimizer.step()
            total += loss.item() * len(batch)
        validation = evaluate(groups["val"], predict)
        history.append({"epoch": epoch, "loss": total / len(targets), **validation})
        key = (validation["exact_accuracy"], validation["pair_accuracy"], validation["position_accuracy"])
        if best_key is None or key > best_key:
            best_key, best_epoch = key, epoch
            best_state = copy.deepcopy(model.state_dict())
        elif epoch - best_epoch >= args.patience:
            break
    model.load_state_dict(best_state)
    report = {
        "best_epoch": best_epoch,
        # Validation picks the checkpoint, so only the test split is an unbiased estimate.
        **{split: evaluate(groups[split], predict) for split in SPLITS if groups[split]},
        "history": history,
    }
    return model, report


def export_onnx(model, size: int, destination: Path) -> float:
    """Export one head as `features[pairs, size] -> logits[pairs]` and check parity."""
    import onnxruntime as ort
    import torch

    destination.parent.mkdir(parents=True, exist_ok=True)
    model.eval()
    sample = torch.from_numpy(np.random.default_rng(42).normal(size=(37, size)).astype(np.float32))
    torch.onnx.export(
        model, (sample,), str(destination), input_names=["features"], output_names=["logits"],
        dynamic_axes={"features": {0: "pairs"}, "logits": {0: "pairs"}}, opset_version=18, dynamo=False,
    )
    session = ort.InferenceSession(str(destination), providers=["CPUExecutionProvider"])
    with torch.inference_mode():
        expected = model(sample).numpy()
    error = float(np.abs(session.run(None, {"features": sample.numpy()})[0] - expected).max())
    if error > 1e-4:
        raise RuntimeError(f"ONNX parity failed: {error}")
    return error


def fused_predictor(path: Path, head: str):
    """Predict with one head of the published `ordering.onnx`."""
    import onnxruntime as ort

    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])

    def predict(rows):
        feed = {f"{name}_features": np.zeros((1, size), np.float32) for name, size in HEADS.items()}
        feed[f"{head}_features"] = rows
        return session.run([f"{head}_logits"], feed)[0]

    return predict


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--annotations", type=Path, default=ANNOTATOR / "polygon_annotations.json")
    parser.add_argument("--bubbles", type=Path, default=ANNOTATOR / "cache" / "dataset.json")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent / "outputs")
    parser.add_argument("--evaluate", type=Path, help="only score an existing fused ordering.onnx")
    parser.add_argument("--boxes", action="store_true", help="replace polygons by their boxes, as the browser does")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--epochs", type=int, default=250)
    parser.add_argument("--patience", type=int, default=40)
    parser.add_argument("--batch", type=int, default=256)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--hidden", type=int, default=128)
    parser.add_argument("--dropout", type=float, default=0.1)
    parser.add_argument("--weight-decay", type=float, default=1e-2)
    args = parser.parse_args()

    groups = load_groups(args.annotations, args.bubbles, args.boxes)
    if args.evaluate:
        report = {
            head: {split: evaluate(values, fused_predictor(args.evaluate, head)) for split, values in splits.items() if values}
            for head, splits in groups.items()
        }
        print(json.dumps(report, indent=2))
        return

    for head, size in HEADS.items():
        model, report = train_head(groups[head], args)
        folder = args.output / f"{head}_order"
        report["onnx_max_abs_error"] = export_onnx(model, size, folder / f"{head}_order.onnx")
        report = {
            "kind": f"{head}_pairwise_reading_order",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "feature_size": size,
            "training": {key: getattr(args, key) for key in (
                "seed", "epochs", "patience", "batch", "lr", "hidden", "dropout", "weight_decay", "boxes")},
            "page_ids": {split: sorted({group.page_id for group in values}) for split, values in groups[head].items()},
            **report,
        }
        (folder / "metrics.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(head, json.dumps({split: report[split] for split in SPLITS if split in report}, indent=2))


if __name__ == "__main__":
    main()
