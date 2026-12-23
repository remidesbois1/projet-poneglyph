"""Splits survive a save and an export, and blind tomes never leave the annotator."""

import sys
from pathlib import Path

import pytest
from PIL import Image

pytest.importorskip("tkinter")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import annotator

MANIFEST = {"sha256": "x", "seed": 42, "val_share": 0.15, "test_share": 0.15,
            "tomes": {"one-piece:1": "train", "one-piece:6": "test", "one-piece:12": "blind"}}


def page(identifier, tome, **extra):
    square = [[0, 0], [50, 0], [50, 40], [0, 40]]
    return {"page_id": identifier, "image_file": f"{identifier}.png", "manga": {"slug": "one-piece"},
            "tome": {"numero": tome}, "cases": [{"polygon": square}], **extra}


def test_annotated_page_keeps_its_split_and_new_page_follows_its_tome():
    assert annotator.page_split(page(1, 6), {"split": "train"}, MANIFEST) == "train"
    assert annotator.page_split(page(1, 6), {}, MANIFEST) == "test"
    unknown = {"page_id": 7}
    assert annotator.page_split(unknown, {}, MANIFEST) == annotator.page_split(unknown, {}, MANIFEST) in annotator.SPLITS


def test_export_writes_each_split_and_drops_blind_and_stale_pages(tmp_path):
    for identifier in (1, 2, 3, 4):
        Image.new("RGB", (100, 80)).save(tmp_path / f"{identifier}.png")
    out = tmp_path / "out"
    pages = [page(1, 1, split="train"), page(2, 6, split="train"), page(3, 12, split="blind"), page(4, 1, split="val", cases=[])]
    annotator.export_dataset(pages, tmp_path, out)
    pages[1]["split"] = "test"
    assert annotator.export_dataset(pages, tmp_path, out) == {"train": 1, "val": 0, "test": 1}
    images = sorted(path.relative_to(out).as_posix() for path in out.rglob("*.png"))
    assert images == ["test/images/page_2.png", "train/images/page_1.png"]
    label = (out / "test/labels/page_2.txt").read_text()
    assert label == "0 0.000000 0.000000 0.500000 0.000000 0.500000 0.500000 0.000000 0.500000\n"
    assert "test: test/images" in (out / "data.yaml").read_text()
