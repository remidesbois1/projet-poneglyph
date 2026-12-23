import importlib.util
import os
from pathlib import Path

import pytest
from PIL import Image


ROOT = Path(__file__).resolve().parent
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


train = load_module("bbox_train_test_module", "train_lighton_bbox.py")
export = load_module("bbox_export_test_module", "export_dataset.py")


def result(reference, prediction):
    return {
        "page_id": 1,
        "gt_text": reference,
        "pred_text": prediction,
        "gt_items": train.parse_bbox_lines(reference),
        "pred_items": train.parse_bbox_lines(prediction),
        "inference_time": 1.0,
        "error": None,
    }


def test_strict_training_prompt_contract():
    assert "Texte exact [x1,y1,x2,y2]" in train.OUTPUT_CONTRACT
    assert "N'ajoute aucun JSON" in train.OUTPUT_CONTRACT
    messages = train.messages_for_entry(Path("unused.png"), None)
    assert messages == [{"role": "user", "content": [{"type": "image"}]}]


def test_benchmark_metadata_keeps_image_only_conditioning(tmp_path):
    path = tmp_path / "benchmark.json"
    train.save_benchmark(path, "model", {"cer": 0.1}, [])
    payload = __import__("json").loads(path.read_text(encoding="utf-8"))
    assert payload["conditioning"] == "image_only"
    assert payload["prompt"] == ""
    assert payload["output_contract"] == train.OUTPUT_CONTRACT


def test_bbox_parser_rejects_invalid_coordinates_and_lines():
    parsed = train.parse_bbox_lines(
        "Bonjour [10,20,900,200]\ninvalid\nOutside [4,4,1100,8]\nDegenerate [4,4,4,8]"
    )
    assert parsed == [{"text": "Bonjour", "bbox": [10, 20, 900, 200]}]


def test_perfect_page_metrics_are_perfect():
    text = "Salut ! [10,20,100,120]\nCa va ? [500,400,700,600]"
    metrics = train.page_report([result(text, text)])
    assert metrics["cer"] == 0
    assert metrics["f1@0_5"] == 1
    assert metrics["mean_iou"] == 1
    assert metrics["avg_detection_rate"] == 1


def test_published_benchmark_has_no_page_text(tmp_path, monkeypatch):
    output = result("Bonjour [0,0,10,10]", "Bonjour [0,0,10,10]")
    monkeypatch.setattr(train, "OUTPUT_DIR", tmp_path)
    monkeypatch.setattr(train, "FINAL_DIR", tmp_path / "final_merged")
    monkeypatch.setattr(train, "run_generation_benchmark", lambda *_, **__: (train.page_report([output]), [output]))
    train.run_final_lighton_benchmark(None, None, None)
    public = (tmp_path / "final_merged/benchmark_lighton_bbox.json").read_text(encoding="utf-8")
    assert "Bonjour" not in public
    assert '"page-ocr-v1"' in public
    assert "Bonjour" in (tmp_path / "private_benchmarks/benchmark_lighton_bbox.json").read_text(encoding="utf-8")


def test_missing_and_extra_boxes_are_penalized():
    reference = "A [0,0,100,100]\nB [200,200,300,300]"
    prediction = "A [0,0,100,100]\nC [700,700,800,800]"
    metrics = train.page_report([result(reference, prediction)])
    assert metrics["f1@0_5"] == 0.5
    assert metrics["avg_detection_rate"] == 0.5


def test_resize_never_exceeds_1500_and_preserves_small_pages():
    large = Image.new("RGB", (3000, 2000))
    resized, width, height = export.resize_page(large, export.TARGET_LONGEST_SIDE)
    assert resized.size == (1500, 1000)
    assert (width, height) == resized.size
    small = Image.new("RGB", (900, 1200))
    untouched, width, height = export.resize_page(small, export.TARGET_LONGEST_SIDE)
    assert untouched.size == (900, 1200)
    assert (width, height) == (900, 1200)


MANIFEST = {"sha256": "x", "seed": 42, "val_share": 0.15, "test_share": 0.15,
            "tomes": {"m:1": "train", "m:2": "val", "m:3": "test", "m:4": "blind"}}
TOMES = {"1": "m:1", "2": "m:3", "3": "m:1", "4": "m:2", "5": "m:3", "6": "m:3", "7": "m:4"}


@pytest.fixture
def shared_manifest(monkeypatch):
    monkeypatch.setattr(export, "load_manifest", lambda: MANIFEST)
    monkeypatch.delenv("PONEGLYPH_HISTORICAL_SPLIT", raising=False)


def test_pages_follow_their_tome_and_duplicates_stay_together(tmp_path, shared_manifest):
    hashes = {1: "same", 2: "same", 3: "three", 4: "four", 5: "five", 7: "seven"}
    splits, manifest = export.build_frozen_splits(hashes, TOMES, tmp_path / "split_manifest.json")
    # Page 1 leaves training because its copy, page 2, is in the test tome.
    assert splits == {"train": [3], "val": [4], "test": [1, 2, 5]}
    assert manifest["duplicate_groups"] == [[1, 2]]


def test_an_exported_page_never_changes_split(tmp_path, shared_manifest):
    path = tmp_path / "split_manifest.json"
    path.write_text('{"splits":{"train":[5],"val":[3],"test":[4]}}', encoding="utf-8")
    splits, _ = export.build_frozen_splits({3: "c", 4: "d", 5: "e", 6: "f"}, TOMES, path)
    assert splits == {"train": [5], "val": [3], "test": [4, 6]}


def test_manifest_of_a_failed_export_is_not_frozen(tmp_path, shared_manifest):
    path = tmp_path / "split_manifest.json"
    path.write_text('{"splits":{"train":[5,4],"val":[3],"test":[]}}', encoding="utf-8")
    splits, _ = export.build_frozen_splits({3: "c", 4: "d", 5: "e"}, TOMES, path)
    assert splits == {"train": [3], "val": [4], "test": [5]}


def test_historical_split_is_reused_on_request(tmp_path, shared_manifest, monkeypatch):
    monkeypatch.setenv("PONEGLYPH_HISTORICAL_SPLIT", "lighton-bbox")
    monkeypatch.setattr(export, "historical_split", lambda _: {"train": [5], "val": [4], "test": [3]})
    splits, _ = export.build_frozen_splits({1: "a", 3: "c", 4: "d", 5: "e"}, TOMES, tmp_path / "split_manifest.json")
    assert splits == {"train": [1, 5], "val": [4], "test": [3]}


def test_optimizer_step_estimate_respects_physical_batch():
    assert train.estimate_total_update_steps(100, 10, 1, 3) == 30
    assert train.estimate_total_update_steps(100, 5, 2, 3) == 30
    assert train.estimate_total_update_steps(100, 10, 1, 3, smoke_steps=7) == 7


def test_large_default_lora_profile(monkeypatch):
    monkeypatch.delenv("LIGHTON_BBOX_LORA_R", raising=False)
    monkeypatch.delenv("LIGHTON_BBOX_LORA_ALPHA", raising=False)
    monkeypatch.delenv("LIGHTON_BBOX_MODULES_TO_SAVE", raising=False)
    config = train.build_lora_config()
    assert config.r == 128
    assert config.lora_alpha == 256
    assert "vision_projection" in config.modules_to_save


def test_calibration_projection_skips_unsafe_next_batch():
    total = 32 * 2**30
    baseline = 5 * 2**30
    observed_peak = int(25.87 * 2**30)
    projected = train._project_next_calibration_ratio(
        baseline_bytes=baseline,
        observed_peak_bytes=observed_peak,
        observed_batch=1,
        next_batch=2,
        total_vram=total,
    )
    assert projected > 1.0
