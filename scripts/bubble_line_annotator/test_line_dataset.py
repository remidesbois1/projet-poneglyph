"""Held-out bubbles stay held out from the source dataset to the YOLO export."""

import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_yolo
import sync_bubbles


def test_export_preserves_every_split_and_never_mixes_a_page(tmp_path):
    annotations = {}
    for name, split, page in (("a", "train", "1"), ("b", "val", "2"), ("c", "test", "3"), ("d", None, "9"), ("e", None, "9")):
        Image.new("RGB", (100, 50)).save(tmp_path / f"{name}.png")
        annotations[name] = {"image_file": f"{name}.png", "width": 100, "height": 50, "split": split, "page_id": page,
                             "status": "validated", "lines": [{"x1": 10, "y1": 10, "x2": 60, "y2": 20}]}
    source = tmp_path / "annotations.json"
    source.write_text(json.dumps({"annotations": annotations}), encoding="utf-8")
    exported = []
    for attempt in ("one", "two"):
        summary = export_yolo.export_dataset(source, tmp_path / attempt, tmp_path)
        assert summary["total_samples"] == 5
        exported.append({path.stem[7]: path.parent.name for path in (tmp_path / attempt / "labels").rglob("*.txt")})
    assert exported[0] == exported[1]
    assert (exported[0]["a"], exported[0]["b"], exported[0]["c"]) == ("train", "val", "test")
    assert exported[0]["d"] == exported[0]["e"]
    label = next((tmp_path / "one/labels/test").iterdir()).read_text()
    assert label == "0 0.350000 0.300000 0.500000 0.200000\n"


def test_sync_records_the_split_and_skips_blind_pages(tmp_path, monkeypatch):
    def bubble(name, page):
        return {"id": name, "id_page": page, "x": 10, "y": 10, "w": 20, "h": 20, "texte_propose": "Texte",
                "pages": {"url_image": f"https://example.test/{page}"}}

    monkeypatch.setattr(sync_bubbles, "page_tomes", lambda rows: {})
    monkeypatch.setattr(sync_bubbles, "split_pages", lambda _: {"train": ["1"], "val": [], "test": ["2"]})
    monkeypatch.setattr(sync_bubbles, "iter_pages", lambda pages: ((page, Image.new("RGB", (32, 100))) for page in pages))
    records = sync_bubbles.sync([bubble(1, 1), bubble(2, 2), bubble(3, 3)], tmp_path)
    assert [(row["id"], row["split"], row["width"], row["height"]) for row in records] == [("1", "train", 26, 28), ("2", "test", 26, 28)]
    assert json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8")) == records
