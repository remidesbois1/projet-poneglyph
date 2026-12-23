import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import features  # noqa: E402
import train_rankers  # noqa: E402


class WorkerParity(unittest.TestCase):
    """The fixture is produced by the browser worker itself (feature_parity.mjs)."""

    @classmethod
    def setUpClass(cls):
        cls.data = json.loads((HERE / "fixtures/feature_parity.json").read_text(encoding="utf-8"))
        cls.size = (cls.data["page"]["width"], cls.data["page"]["height"])
        cls.panels = [
            features.canonical_polygon(panel["polygon"], *cls.size) if "polygon" in panel
            else features.box_polygon([panel[k] for k in "xywh"], *cls.size)
            for panel in cls.data["panels"]
        ]
        cls.bubbles = [[bubble[k] for k in "xywh"] for bubble in cls.data["bubbles"]]

    def test_panel_pairs(self):
        for pair in self.data["panel_pairs"]:
            actual = features.panel_pair_features(self.panels[pair["a"]], self.panels[pair["b"]])
            self.assertEqual(len(actual), features.PANEL_FEATURES)
            np.testing.assert_allclose(actual, pair["features"], atol=1e-9)

    def test_bubble_pairs(self):
        for pair in self.data["bubble_pairs"]:
            actual = features.bubble_pair_features(
                self.bubbles[pair["a"]], self.bubbles[pair["b"]], self.panels[pair["panel"]], *self.size)
            self.assertEqual(len(actual), features.BUBBLE_FEATURES)
            np.testing.assert_allclose(actual, pair["features"], atol=1e-9)

    def test_assignment(self):
        actual = [features.assign_bubble(bubble, self.panels, *self.size) for bubble in self.bubbles]
        self.assertEqual(actual, [(item["panel"], item["reason"]) for item in self.data["assignments"]])
        self.assertEqual({reason for _, reason in actual}, {"center_inside", "smallest_containing", "nearest_boundary"})


def page(page_id, split, rng):
    """A 2x2 page read right to left, then top to bottom, two bubbles per panel."""
    cases, bubbles = [], []
    for order, (column, row) in enumerate([(1, 0), (0, 0), (1, 1), (0, 1)], 1):
        x, y = column * 500 + int(rng.integers(5, 30)), row * 700 + int(rng.integers(5, 30))
        w, h = 450, 640
        cases.append({"order": order, "polygon": [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]})
        for local, dx in enumerate((300, 40), 1):
            bubbles.append({
                "id": len(bubbles), "order": len(bubbles) + 1, "statut": "Validé",
                "x": x + dx, "y": y + 60 * local, "w": 80, "h": 120,
            })
    rng.shuffle(cases)
    return (
        {"page_id": page_id, "width": 1000, "height": 1400, "split": split, "cases": cases},
        {"page_id": page_id, "bubbles": bubbles},
    )


class Pipeline(unittest.TestCase):
    def groups(self, split_of=lambda i: ("train", "train", "val", "test")[i % 4], count=16):
        rng = np.random.default_rng(0)
        pages = [page(index, split_of(index), rng) for index in range(count)]
        with tempfile.TemporaryDirectory() as folder:
            annotations, bubbles = Path(folder, "a.json"), Path(folder, "b.json")
            annotations.write_text(json.dumps({"pages": [item[0] for item in pages]}), encoding="utf-8")
            bubbles.write_text(json.dumps({"pages": [item[1] for item in pages]}), encoding="utf-8")
            return train_rankers.load_groups(annotations, bubbles)

    def test_groups_follow_annotated_order_and_split(self):
        groups = self.groups()
        self.assertEqual({k: len(v) for k, v in groups["panel"].items()}, {"train": 8, "val": 4, "test": 4})
        self.assertEqual(len(groups["bubble"]["train"]), 32)
        first = groups["panel"]["train"][0]
        # Panel 1 is right of panel 2 whatever the storage order of the cases.
        self.assertGreater(first.features[first.pairs.index((0, 1))][8], first.features[first.pairs.index((1, 0))][8])

    def test_page_without_split_is_refused(self):
        with self.assertRaisesRegex(ValueError, "no split"):
            self.groups(lambda _: None, 1)

    def test_decode_sums_directed_probabilities(self):
        group = train_rankers.Group(1, 3, [(0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1)], np.zeros((6, 1)))
        self.assertEqual(train_rankers.decode(group, np.asarray([.1, .2, .9, .9, .8, .1])), [1, 2, 0])
        self.assertEqual(train_rankers.decode(group, np.full(6, .5)), [0, 1, 2])

    @unittest.skipUnless(
        all(importlib.util.find_spec(name) for name in ("torch", "onnx", "onnxruntime")), "needs torch and onnxruntime")
    def test_training_learns_and_exports(self):
        args = type("Args", (), dict(seed=42, epochs=15, patience=15, batch=64, lr=1e-3, hidden=32, dropout=0.1, weight_decay=0.01))
        for head, size in train_rankers.HEADS.items():
            model, report = train_rankers.train_head(self.groups()[head], args)
            self.assertEqual(report["test"]["exact_accuracy"], 1.0)
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
                self.assertLess(train_rankers.export_onnx(model, size, Path(folder, "head.onnx")), 1e-4)


if __name__ == "__main__":
    unittest.main()
