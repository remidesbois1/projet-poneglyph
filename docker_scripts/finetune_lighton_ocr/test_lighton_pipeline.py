import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import torch
from PIL import Image

import export_dataset
import train_lighton_ocr


class FakeTokenizer:
    pad_token_id = 0

    def batch_decode(self, rows, skip_special_tokens=True):
        return ["decoded" for _ in rows]


class FakeProcessor:
    tokenizer = FakeTokenizer()

    def apply_chat_template(self, messages, add_generation_prompt, tokenize=False):
        return "prompt"

    def __call__(self, text, images, **kwargs):
        batch = len(text)
        return {
            "input_ids": torch.tensor([[1, 2]] * batch),
            "attention_mask": torch.ones((batch, 2), dtype=torch.long),
            "pixel_values": torch.ones((batch, 3, 4, 4)),
        }


class FakeModel(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.weight = torch.nn.Parameter(torch.ones(1))

    def generate(self, input_ids, **kwargs):
        suffix = torch.tensor([[10, 11]] * input_ids.shape[0], device=input_ids.device)
        return torch.cat([input_ids, suffix], dim=1)


class LightOnPipelineTests(unittest.TestCase):
    def test_assistant_mask_only_keeps_answer(self):
        input_ids = torch.tensor([[0, 5, 6, 7, 8, 0]])
        attention = torch.tensor([[0, 1, 1, 1, 1, 0]])
        labels = train_lighton_ocr.mask_assistant_labels(
            input_ids, attention, marker=[5, 6], pad_token_id=0
        )
        self.assertEqual(labels.tolist(), [[-100, -100, -100, 7, 8, -100]])

    def test_batch_generation_decodes_each_crop(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            image_dir = root / "test" / "images"
            image_dir.mkdir(parents=True)
            for name in ("a.png", "b.png"):
                Image.new("RGB", (20, 10), "white").save(image_dir / name)
            entries = [
                {
                    "id": name,
                    "split": "test",
                    "messages": [
                        {"role": "user", "content": [{"type": "image", "image": f"images/{name}.png"}]}
                    ],
                }
                for name in ("a", "b")
            ]
            with patch.object(train_lighton_ocr, "BASE_PATH", root):
                predictions, meta, _ = train_lighton_ocr.generate_predictions(
                    FakeModel(), FakeProcessor(), entries
                )
            self.assertEqual(predictions, ["decoded", "decoded"])
            self.assertEqual(meta[0]["image_width"], 20)

    def test_duplicate_index_detects_exact_and_near(self):
        image = Image.new("RGB", (32, 16), "white")
        exact, perceptual = export_dataset.image_hashes(image)
        index = export_dataset.DuplicateIndex(max_distance=4)
        payload = {"split": "test", "text": "A"}
        index.add(exact, perceptual, payload)
        found, kind = index.find(exact, perceptual)
        self.assertEqual(found, payload)
        self.assertEqual(kind, "exact")
        found, kind = index.find("different", perceptual ^ 1)
        self.assertEqual(found, payload)
        self.assertEqual(kind, "near")

    def split(self, tomes, frozen=None):
        shared = {"sha256": "x", "seed": 42, "val_share": 0.15, "test_share": 0.15,
                  "tomes": {"m:1": "train", "m:2": "val", "m:3": "test", "m:4": "blind"}}
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "split_manifest.json"
            if frozen:
                manifest.write_text(json.dumps(frozen), encoding="utf-8")
            published = {"test": [7], "test_sample_ids": [70]}
            with patch.multiple(export_dataset, OUTPUT_DIR=Path(tmp), SPLIT_MANIFEST=manifest,
                                historical_split=lambda _: published, load_manifest=lambda: shared):
                splits = export_dataset.split_pages(tomes)
                return splits, json.loads(manifest.read_text(encoding="utf-8")), export_dataset.split_pages(tomes)

    def test_published_test_is_kept_and_other_held_out_pages_are_dropped(self):
        splits, manifest, again = self.split({7: "m:1", 1: "m:1", 2: "m:2", 3: "m:3", 4: "m:4"})
        self.assertEqual(splits, {"train": [1], "val": [2], "test": [7]})
        self.assertEqual(manifest["held_out_page_ids"], ["3", "4"])
        self.assertEqual(manifest["test_sample_ids"], ["70"])
        self.assertEqual(again, splits)

    def test_frozen_manifest_wins_over_the_shared_split(self):
        frozen = {"test_sample_ids": ["9"], "splits": {"train": ["3"], "val": ["1"], "test": ["2"]}}
        splits, manifest, _ = self.split({1: "m:1", 2: "m:1", 3: "m:3", 5: "m:1"}, frozen)
        self.assertEqual(splits, {"train": [3, 5], "val": [1], "test": [2]})
        self.assertEqual(manifest["test_sample_ids"], ["9"])

    def test_export_stops_without_the_published_test_pages(self):
        with self.assertRaisesRegex(RuntimeError, "refusing to invent"):
            self.split({1: "m:1", 2: "m:2"})

    def test_page_bootstrap_recognizes_clear_improvement(self):
        current = []
        baseline = []
        for index in range(20):
            current.append(
                {
                    "id": str(index),
                    "page_id": str(index // 2),
                    "reference": "BONJOUR",
                    "strict_prediction": "BONJOUR",
                }
            )
            baseline.append(
                {
                    "id": str(index),
                    "page_id": str(index // 2),
                    "reference": "BONJOUR",
                    "prediction": "BONJXUR",
                }
            )
        result = train_lighton_ocr.paired_page_bootstrap(
            current, baseline, iterations=200
        )
        self.assertTrue(result["statistically_better"])
        self.assertLess(result["cer_delta_current_minus_baseline_ci95"][1], 0)

    def test_candidate_promotion_preserves_previous_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            final = root / "final"
            candidate = root / "candidate"
            previous = root / "previous"
            final.mkdir()
            candidate.mkdir()
            (final / "version.txt").write_text("old", encoding="utf-8")
            (candidate / "version.txt").write_text("new", encoding="utf-8")
            with patch.object(train_lighton_ocr, "FINAL_DIR", final), patch.object(
                train_lighton_ocr, "CANDIDATE_DIR", candidate
            ), patch.object(train_lighton_ocr, "PREVIOUS_DIR", previous):
                train_lighton_ocr.promote_candidate()
            self.assertEqual((final / "version.txt").read_text(encoding="utf-8"), "new")
            self.assertEqual(
                (previous / "version.txt").read_text(encoding="utf-8"), "old"
            )

    def gate(self, candidate, baseline, shared=10, better=True, seconds="200"):
        metrics = {"sample_count": 10, "strict": {"cer": candidate, "exact_match": 0.95}}
        comparison = {
            "baseline_model": "release",
            "aligned_metrics": {"cer": baseline, "exact_match": 0.90},
            "bootstrap": {"shared_sample_count": shared, "statistically_better": better},
        }
        environment = {"LIGHTON_BASELINE_TRAIN_SECONDS": seconds, "LIGHTON_ALLOW_MISSING_SPEED_BASELINE": "0"}
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", environment), \
                patch.object(train_lighton_ocr, "OUTPUT_DIR", Path(tmp)):
            return train_lighton_ocr.quality_gate(metrics, comparison, training_seconds=100)

    def test_quality_gate_beats_the_release_on_validation(self):
        gate = self.gate(0.003, 0.004)
        self.assertTrue(gate["release_ready"])
        self.assertEqual(gate["split"], "val")
        self.assertFalse(self.gate(0.005, 0.004)["quality_pass"])
        self.assertFalse(self.gate(0.003, 0.004, better=False)["quality_pass"])
        self.assertFalse(self.gate(0.003, 0.004, shared=9)["quality_pass"])

    def test_quality_gate_requires_speed_evidence(self):
        gate = self.gate(0.001, 0.004, seconds="0")
        self.assertTrue(gate["quality_pass"])
        self.assertFalse(gate["release_ready"])

    def test_model_folder_receives_aggregates_only(self):
        samples = [{"id": 1, "page_id": 1, "reference": "Bonjour", "prediction": "Bonjour", "strict_prediction": "Bonjour",
                    "raw_prediction": "Bonjour", "image_width": 10, "image_height": 10, "aspect_ratio": 1.0}]
        with tempfile.TemporaryDirectory() as tmp, patch.object(train_lighton_ocr, "OUTPUT_DIR", Path(tmp)):
            train_lighton_ocr.save_benchmark(Path(tmp, "model"), "test", {"cer": 0.0}, samples)
            public = Path(tmp, "model", "benchmark_test.json").read_text(encoding="utf-8")
            private = Path(tmp, "private_benchmarks", "test.json").read_text(encoding="utf-8")
        self.assertNotIn("Bonjour", public)
        self.assertIn("Bonjour", private)
        self.assertEqual(json.loads(public)["metrics"], {"cer": 0.0})


if __name__ == "__main__":
    unittest.main()
