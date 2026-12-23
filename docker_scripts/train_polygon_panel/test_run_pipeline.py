"""The release holds weights and aggregates only, and says which split was scored."""

import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_pipeline


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    dataset, output = tmp_path / "dataset", tmp_path / "output"
    for split, pages in (("train", 3), ("val", 2), ("test", 1)):
        (dataset / split / "labels").mkdir(parents=True)
        for page in range(pages):
            (dataset / split / "labels" / f"page_{page}.txt").write_text("0 0 0 1 0 1 1 0 1\n" * 2)
    run = output / "runs/panel"
    (run / "weights").mkdir(parents=True)
    (run / "weights/best.pt").write_bytes(b"weights")
    (run / "val_batch0_pred.jpg").write_bytes(b"page pixels")
    monkeypatch.setattr(run_pipeline, "DATASET_DIR", dataset)
    monkeypatch.setattr(run_pipeline, "OUTPUT_DIR", output)
    evaluated = []

    class YOLO:
        def __init__(self, path):
            self.path = path

        def val(self, **options):
            evaluated.append(options["split"])
            return SimpleNamespace(box=None, names={0: "case"}, results_dict={"metrics/mAP50(M)": 0.9})

    monkeypatch.setitem(sys.modules, "ultralytics", types.SimpleNamespace(YOLO=YOLO, __version__="test"))
    return SimpleNamespace(dataset=dataset, run=run, evaluated=evaluated)


ARGS = SimpleNamespace(model="yolo11n-seg.pt", epochs=1, imgsz=64, batch=1, workers=0, patience=1, device="cpu", no_onnx=True)


def test_release_keeps_pages_local_and_scores_the_test_split(workspace, monkeypatch):
    uploads = []

    class HfApi:
        def __init__(self, token):
            pass

        def create_repo(self, **options):
            assert options["private"] is True

        def upload_folder(self, **options):
            uploads.append(options["allow_patterns"])

    monkeypatch.setitem(sys.modules, "huggingface_hub", types.SimpleNamespace(HfApi=HfApi))
    monkeypatch.setenv("POLYGON_SKIP_UPLOAD", "0")
    monkeypatch.setenv("HF_TOKEN", "test")
    release = run_pipeline.publish(workspace.run, Path("data.yaml"), ARGS)
    assert workspace.evaluated == ["test"]
    assert uploads == [["README.md", "metrics_report.json", "weights/best.pt"]]
    assert not list(release.rglob("*.jpg"))
    report = json.loads((release / "metrics_report.json").read_text(encoding="utf-8"))
    assert report["dataset"]["train"] == {"pages": 3, "panels": 6}
    assert report["dataset"]["test"] == {"pages": 1, "panels": 2}
    assert "**test** split, 1 pages, 2 panels" in (release / "README.md").read_text(encoding="utf-8")


def test_without_test_pages_the_card_warns_that_validation_selected_the_model(workspace):
    (workspace.dataset / "test/labels/page_0.txt").unlink()
    release = run_pipeline.publish(workspace.run, Path("data.yaml"), ARGS)
    assert workspace.evaluated == ["val"]
    assert "no independent test yet" in (release / "README.md").read_text(encoding="utf-8")
