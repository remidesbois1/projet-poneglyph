#!/usr/bin/env python3
"""Fuse the trained rankers, add the published detectors, validate and publish ReaderNet."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort


DOCKER_SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DOCKER_SCRIPTS))
from common_training.artifacts import source_revision  # noqa: E402
from common_training.publish_guard import publish_folder, select_files  # noqa: E402

OUTPUT = Path(__file__).resolve().parent / "hf_package"
RANKERS = DOCKER_SCRIPTS / "train_reading_order" / "outputs"
REPOSITORY = "Remidesbois/poneglyph-readernet"
# The detectors are trained elsewhere: they are taken from the published package.
DETECTOR_REVISION = "0f3cc90737d90d8c3810b7397c923a2fc7be24e9"
DETECTORS = {
    "bubble_detector.onnx": "fa28ece56ba9e5ccf4361fbb4d2533e088906b0a0d1cd187c02422ba7d6f5688",
    "panel_detector.onnx": "67a9b0128a49cf8c1c0a7e1907e0e943fdedcaedf0877894b0fb87d9283c597f",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def tensor_shape(value_info: onnx.ValueInfoProto) -> list[int | str | None]:
    dims: list[int | str | None] = []
    for dim in value_info.type.tensor_type.shape.dim:
        dims.append(dim.dim_value or dim.dim_param or None)
    return dims


def model_info(path: Path) -> dict:
    model = onnx.load(path, load_external_data=False)
    return {
        "bytes": path.stat().st_size,
        "sha256": sha256(path),
        "ir_version": model.ir_version,
        "opsets": {item.domain or "ai.onnx": item.version for item in model.opset_import},
        "inputs": {item.name: tensor_shape(item) for item in model.graph.input},
        "outputs": {item.name: tensor_shape(item) for item in model.graph.output},
    }


def build_ordering_model(panel_ranker: Path, bubble_ranker: Path, destination: Path) -> None:
    panel = onnx.compose.add_prefix(onnx.load(panel_ranker), "panel_")
    bubble = onnx.compose.add_prefix(onnx.load(bubble_ranker), "bubble_")
    merged = onnx.compose.merge_models(panel, bubble, io_map=[])
    # The source exports both call their dynamic batch dimension "pairs". Once
    # merged, ONNX interprets equal symbolic names as equal dimensions even
    # though each independent head may receive a different number of rows.
    for value_info in [*merged.graph.input, *merged.graph.output, *merged.graph.value_info]:
        prefix = "panel" if value_info.name.startswith("panel_") else "bubble"
        for dim in value_info.type.tensor_type.shape.dim:
            if dim.dim_param == "pairs":
                dim.dim_param = f"{prefix}_pairs"
    merged.doc_string = (
        "Poneglyph ReaderNet pairwise reading-order rankers. The two independent heads "
        "share one ONNX file and one runtime session. Apply sigmoid to logits, sum each "
        "item's pairwise probabilities, then sort descending. Bubble ordering is local "
        "to its assigned panel; no global bubble reranker is included."
    )
    metadata = {
        "model_name": "Poneglyph ReaderNet Ordering",
        "panel_feature_size": "96",
        "bubble_feature_size": "102",
        "panel_decoding": "pairwise sigmoid Borda score descending",
        "bubble_decoding": "pairwise sigmoid Borda score descending within assigned panel",
        "source_panel_sha256": sha256(panel_ranker),
        "source_bubble_sha256": sha256(bubble_ranker),
    }
    del merged.metadata_props[:]
    for key, value in metadata.items():
        prop = merged.metadata_props.add()
        prop.key, prop.value = key, value
    onnx.checker.check_model(merged)
    onnx.save(merged, destination)


def validate_parity(panel_ranker: Path, bubble_ranker: Path, ordering_path: Path) -> dict:
    """The fused graph must give the logits of the two source graphs."""
    rng = np.random.default_rng(42)
    features = {
        "panel": rng.normal(size=(37, 96)).astype(np.float32),
        "bubble": rng.normal(size=(53, 102)).astype(np.float32),
    }
    merged = ort.InferenceSession(str(ordering_path), providers=["CPUExecutionProvider"])
    actual = merged.run(["panel_logits", "bubble_logits"], {f"{head}_features": rows for head, rows in features.items()})
    report = {"status": "passed", "seed": 42}
    for (head, rows), source, logits in zip(features.items(), (panel_ranker, bubble_ranker), actual):
        session = ort.InferenceSession(str(source), providers=["CPUExecutionProvider"])
        error = float(np.max(np.abs(session.run(None, {"features": rows})[0] - logits)))
        if error > 1e-6:
            raise RuntimeError(f"ONNX parity failed for {head}: {error}")
        report |= {f"{head}_rows": len(rows), f"{head}_max_abs_error": error}
    return report


def split_line(name: str, report: dict) -> str:
    cells = [f"{report[split]['exact']}/{report[split]['groups']}" if split in report else "–" for split in ("val", "test")]
    return f"| {name} | {cells[0]} | {cells[1]} |"


def model_card(metrics: dict[str, dict]) -> str:
    return f"""---
license: agpl-3.0
library_name: onnxruntime
tags:
- onnx
- comic
- manga
- object-detection
- image-segmentation
- reading-order
---

# Poneglyph ReaderNet

ReaderNet is the browser inference bundle used by Poneglyph to detect speech bubbles and manga panels, assign every bubble to one panel, order panels, then order bubbles **inside each panel only**.

## Files

- `bubble_detector.onnx`: YOLO26n end-to-end speech-bubble detector, input `1×3×800×800`, output `1×300×6`.
- `panel_detector.onnx`: YOLO11n-seg panel detector, input `1×3×1504×1504`; the web application uses its NMS boxes and represents them as four-point rectangular polygons for the ordering features.
- `ordering.onnx`: one ONNX graph containing two independent MLP heads: `panel_features[*,96] → panel_logits[*]` and `bubble_features[*,102] → bubble_logits[*]`.
- `model_manifest.json`: hashes, tensor contracts and provenance.
- `parity_report.json`: source-versus-fused ONNX numerical parity.
- `metrics/`: ordering metrics of both heads.

## Runtime algorithm

1. Detect panels and bubbles.
2. Rank panels from all directed panel pairs by summed sigmoid probabilities.
3. Assign each bubble by center containment; use the smallest containing panel when overlaps exist, otherwise the nearest panel boundary.
4. Batch all directed bubble pairs across panels into the bubble head.
5. Rank bubbles independently inside each panel. There is no global bubble sorter.

## Ordering with annotated geometry

Groups in the exact reading order. Validation also selected the checkpoints: only the test column is an independent estimate.

| Head | Validation | Test |
| --- | ---: | ---: |
{split_line("Pages, panel order", metrics["panel"])}
{split_line("Panels with several bubbles, bubble order", metrics["bubble"])}

Training pages and annotations are not published. Detector artifacts exported by Ultralytics are distributed under AGPL-3.0; see Ultralytics licensing terms for deployment obligations.
"""


def fetch_detectors(destination: Path) -> None:
    from huggingface_hub import hf_hub_download

    # An expired cached login must not break a public download.
    token = os.getenv("HF_TOKEN") or False
    for name, expected in DETECTORS.items():
        source = Path(hf_hub_download(REPOSITORY, name, revision=DETECTOR_REVISION, token=token))
        if sha256(source) != expected:
            raise RuntimeError(f"Unexpected SHA-256 for {name}")
        shutil.copy2(source, destination / name)


def build(rankers: Path, output: Path) -> dict:
    sources = {head: rankers / f"{head}_order" / f"{head}_order.onnx" for head in ("panel", "bubble")}
    reports = {head: path.with_name("metrics.json") for head, path in sources.items()}
    if missing := [str(path) for path in (*sources.values(), *reports.values()) if not path.is_file()]:
        raise FileNotFoundError("Run train_reading_order/train_rankers.py first, missing:\n" + "\n".join(missing))
    if output.exists():
        shutil.rmtree(output)
    (output / "metrics").mkdir(parents=True)
    fetch_detectors(output)
    build_ordering_model(sources["panel"], sources["bubble"], output / "ordering.onnx")
    parity = validate_parity(sources["panel"], sources["bubble"], output / "ordering.onnx")
    (output / "parity_report.json").write_text(json.dumps(parity, indent=2) + "\n", encoding="utf-8")
    metrics = {head: json.loads(path.read_text(encoding="utf-8")) for head, path in reports.items()}
    for head, path in reports.items():
        shutil.copy2(path, output / "metrics" / f"{head}_order_metrics.json")
    (output / "README.md").write_text(model_card(metrics), encoding="utf-8")
    artifacts = {
        path.relative_to(output).as_posix(): model_info(path) if path.suffix == ".onnx" else {
            "bytes": path.stat().st_size, "sha256": sha256(path),
        }
        for path in sorted(output.rglob("*")) if path.is_file()
    }
    manifest = {
        "schema_version": 1,
        "repository": REPOSITORY,
        "source_revision": source_revision(),
        "detector_revision": DETECTOR_REVISION,
        "runtime": {
            "ordering": "panel-constrained; no global bubble ordering",
            "panel_polygon_representation": "detector bounding box as a four-point polygon",
        },
        "artifacts": artifacts,
    }
    (output / "model_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return parity


PUBLISHED = ("model_manifest.json", "parity_report.json", "metrics/*.json")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rankers", type=Path, default=RANKERS)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--publish", action="store_true", help=f"upload the package to {REPOSITORY} (HF_TOKEN)")
    args = parser.parse_args()
    parity = build(args.rankers, args.output)
    print(json.dumps({"output": str(args.output), "parity": parity, "files": select_files(args.output, PUBLISHED)}, indent=2))
    if args.publish:
        from huggingface_hub import HfApi

        commit = publish_folder(HfApi(), args.output, REPOSITORY, "Update the ReaderNet package", extra=PUBLISHED)
        print(f"Published {commit.oid}: pin this revision in packages/shared/src/model-registry.json")


if __name__ == "__main__":
    main()
