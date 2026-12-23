#!/usr/bin/env python3
"""Run the CPU tests of the ML pipelines, one process per folder.

Pipelines reuse the same module names (`export_dataset`, `train`...), so a single pytest
session would mix them up. `light` needs `requirements-test.txt` only; `full` also needs
the PyTorch and Transformers versions pinned by each pipeline.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIGHT = (
    "common_training/tests",
    "train_reading_order",
    "train_polygon_panel",
    "finetune_paddleocr_line_rec",
    "finetune_surya_bubble_ocr/test_export_dataset.py",
    "export_falcon_ocr_onnx",
    "../scripts/bubble_line_annotator",
    "../scripts/polygon_case_annotator",
)
FULL = (
    "finetune_falcon_ocr",
    "finetune_lighton_ocr",
    "finetune_lighton_ocr_bbox",
    "finetune_surya_bubble_ocr",
    "finetune_surya_ocr_bbox",
    "finetune_lighton3_ocr_bbox",
    "finetune_lighton3_bubble_ocr",
    "retrain_ppocr_pipeline",
    "train_bubble_detector",
)


def test_files(target: str) -> list[str]:
    path = (ROOT / target).resolve()
    files = [path] if path.is_file() else sorted(path.glob("test_*.py"))
    if not files:
        raise SystemExit(f"No test in {target}: update {Path(__file__).name}")
    return [str(file) for file in files]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("group", nargs="?", choices=("light", "full"), default="light")
    group = parser.parse_args().group
    failed = []
    for target in LIGHT if group == "light" else LIGHT + FULL:
        files = test_files(target)
        print(f"== {target}", flush=True)
        command = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", str(Path(files[0]).parent), *files]
        if subprocess.run(command, cwd=Path(files[0]).parent, env={**os.environ, "PYTHONUTF8": "1"}).returncode:
            failed.append(target)
    if failed:
        print("Failed: " + ", ".join(failed))
    return bool(failed)


if __name__ == "__main__":
    raise SystemExit(main())
