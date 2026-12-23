"""Checks that protect dataset isolation and the scientific comparison."""
import copy
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from experiment_data import choose_splits, eligible_pages, write_json, yolo_box
from experiment_eval import iou_matrix, match, score, suppress_duplicates, threshold_sweep
from improve_experiment import assign_weights, difficulty, promote
from experiment import read_history


class HardMiningTests(unittest.TestCase):
    def test_mining_rejects_held_out_or_duplicate_pages(self):
        manifest = {"splits": {"train": [{"page_id": i} for i in range(10)], "val": [{"page_id": 10}], "test": [{"page_id": 11}]}}
        errors = [{"page_id": i, "score": float(i)} for i in range(10)]
        weights = assign_weights(manifest, errors)
        self.assertEqual({p["page_id"] for p in weights}, set(range(10)))
        self.assertEqual([p["multiplicity"] for p in weights], [3, 3, 2, 2, 1, 1, 1, 1, 1, 1])
        with self.assertRaises(ValueError):
            assign_weights(manifest, errors[:-1] + [{"page_id": 10, "score": 100.}])
        with self.assertRaises(ValueError):
            assign_weights(manifest, errors[:-1] + [errors[0]])

    def test_false_positives_on_negative_pages_are_hard(self):
        page = {"page_id": 1, "chapter_number": 1, "boxes": []}
        self.assertGreater(difficulty(page, [[0, 0, 10, 10, .9, 0]])["score"], 0)
        self.assertEqual(difficulty(page, [])["score"], 0)

    def test_promotion_requires_gain_and_guards_recall(self):
        previous = {"mAP50_95": .93, "f1_50": .99, "recall50": .99}
        self.assertTrue(promote({**previous, "mAP50_95": .94}, previous))
        self.assertFalse(promote({**previous, "mAP50_95": .9301}, previous))
        self.assertFalse(promote({**previous, "mAP50_95": .94, "recall50": .98}, previous))


class DatasetTests(unittest.TestCase):
    def test_progress_ignores_an_incomplete_csv_append(self):
        with tempfile.TemporaryDirectory() as directory:
            csv_path = Path(directory) / "train/results.csv"
            csv_path.parent.mkdir()
            csv_path.write_text("epoch,metric\n1,0.9\n2,", encoding="utf-8")
            self.assertEqual(read_history(directory), [{"epoch": 1., "metric": .9}])
            csv_path.write_text("epoch,metric\n1,0.9\n2,0.95\n", encoding="utf-8")
            self.assertEqual(len(read_history(directory)), 2)

    def test_json_survives_transient_windows_read_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "progress.json"
            write_json(target, {"epoch": 1})
            replace = Path.replace
            attempts = []
            def locked_once(source, destination):
                attempts.append(1)
                if len(attempts) == 1:
                    self.assertEqual(json.loads(target.read_text())["epoch"], 1)
                    raise PermissionError("transient Windows sharing violation")
                return replace(source, destination)
            with patch.object(Path, "replace", locked_once):
                write_json(target, {"epoch": 2})
            self.assertEqual(json.loads(target.read_text())["epoch"], 2)
            self.assertEqual(len(attempts), 2)

    def test_clip_and_normalize(self):
        normalized, xyxy, clipped = yolo_box({"x": -10, "y": 20, "w": 50, "h": 60}, 100, 200)
        self.assertEqual(xyxy, [0, 20, 40, 80])
        self.assertEqual(normalized, [.2, .25, .4, .3])
        self.assertTrue(clipped)
        for value in (float("nan"), float("inf"), -2, 0):
            with self.assertRaises(ValueError):
                yolo_box({"x": 0, "y": 0, "w": value, "h": 10}, 100, 100)

    def test_page_with_a_machine_consensus_bubble_is_dropped_whole(self):
        def bubble(page, status="Validé", provenance="human_confirmed"):
            return {"id_page": page, "statut": status, "transcription_provenance": provenance}

        source = {
            "pages": [{"id": i, "statut": "completed"} for i in range(1, 6)] + [{"id": 6, "statut": "in_progress"}],
            "bubbles": [bubble(1), bubble(1, "Rejeté", "consensus_only"), bubble(2), bubble(2, provenance="consensus_only"),
                        bubble(3, "Proposé"), bubble(4, provenance="legacy_unknown"), bubble(6)],
        }
        pages, skipped = eligible_pages(source)
        self.assertEqual([(page["id"], len(bubbles)) for page, bubbles in pages], [(1, 1), (4, 1), (5, 0)])
        self.assertEqual(skipped, {"page_has_machine_consensus_bubbles": 1, "page_has_unvalidated_bubbles": 1, "page_not_completed": 1})

    def test_chapter_and_duplicate_isolation(self):
        pages = [{"page_id": i, "chapter_id": i // 3, "pixel_sha256": str(i)} for i in range(36)]
        pages[12]["pixel_sha256"] = pages[1]["pixel_sha256"]
        splits = choose_splits(pages)
        self.assertEqual(splits, choose_splits(copy.deepcopy(pages)))
        for key in ("chapter_id", "page_id", "pixel_sha256"):
            sets = [{p[key] for p in values} for values in splits.values()]
            self.assertFalse(sets[0] & sets[1] or sets[0] & sets[2] or sets[1] & sets[2])
        self.assertEqual(sum(map(len, splits.values())), len(pages))


class MetricsTests(unittest.TestCase):
    def test_sweep_matches_full_scoring_with_competing_boxes(self):
        records = [{"page_id":1,"chapter_number":1,"truth":[[0,0,10,10],[4,0,14,10]],"predictions":[[0,0,10,10,.9,0],[1,0,11,10,.6,0],[4,0,14,10,.2,0]],"inference_ms":1.}, {"page_id":2,"chapter_number":1,"truth":[],"predictions":[[0,0,10,10,.4,0]],"inference_ms":1.}]
        for value in threshold_sweep(records):
            expected, _ = score(records, value["confidence"], include_ap=False)
            for key in value:
                self.assertEqual(value[key], expected[key])

    def test_one_truth_cannot_match_twice(self):
        predicted = np.array([[0, 0, 10, 10, .9, 0], [0, 0, 10, 10, .8, 0]])
        correct, _ = match([[0, 0, 10, 10]], predicted)
        self.assertTrue(correct[0].all())
        self.assertFalse(correct[1].any())
        self.assertEqual(len(suppress_duplicates(predicted)), 1)

    def test_best_available_truth_can_match(self):
        truth = [[0, 0, 10, 10], [2, 0, 12, 10]]
        predicted = np.array([[0, 0, 10, 10, .9, 0], [1, 0, 11, 10, .8, 0]])
        correct, _ = match(truth, predicted)
        self.assertEqual(int(correct[:, 0].sum()), 2)
        self.assertEqual(iou_matrix(truth, truth)[0, 0], 1.)

    def test_negative_page_counts_false_positives(self):
        records = [{"page_id": 1, "chapter_number": 1, "truth": [], "predictions": [[0, 0, 10, 10, .9, 0]], "inference_ms": 1.}]
        metrics, _ = score(records, include_ap=False)
        self.assertEqual((metrics["tp50"], metrics["fp50"], metrics["fn50"]), (0, 1, 0))
        self.assertEqual(metrics["perfect_pages50"], 0)

    @unittest.skipUnless(importlib.util.find_spec("ultralytics"), "needs ultralytics")
    def test_confidence_threshold_does_not_change_ap(self):
        records = [{"page_id": 1, "chapter_number": 1, "truth": [[0, 0, 10, 10]], "predictions": [[0, 0, 10, 10, .4, 0]], "inference_ms": 1.}]
        low, _ = score(records, threshold=.3)
        high, _ = score(records, threshold=.5)
        self.assertEqual(low["mAP50"], high["mAP50"])
        self.assertEqual(low["tp50"], 1)
        self.assertEqual(high["tp50"], 0)


if __name__ == "__main__":
    unittest.main()
