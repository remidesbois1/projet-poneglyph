import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import export_dataset as export


class ReferenceSplitTests(unittest.TestCase):
    def write_reference(self, root, splits):
        for name, page_ids in splits.items():
            path = Path(root) / name / "metadata.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                "".join(json.dumps({"page_id": page_id}) + "\n" for page_id in page_ids),
                encoding="utf-8",
            )

    TOMES = {str(page): "m:1" for page in range(1, 6)} | {"6": "m:3", "7": "m:4"}
    MANIFEST = {"sha256": "x", "seed": 42, "val_share": 0.15, "test_share": 0.15,
                "tomes": {"m:1": "train", "m:3": "test", "m:4": "blind"}}

    def test_preserves_old_assignments_and_splits_new_pages_by_tome(self):
        with tempfile.TemporaryDirectory() as root, patch.object(export, "load_manifest", lambda: self.MANIFEST):
            self.write_reference(root, {"train": ["1", "2"], "val": ["3"], "test": ["4"]})
            splits = export.split_pages(self.TOMES, root)
        # Page 7 belongs to a blind tome: it is in no split.
        self.assertEqual(splits, {"train": ["1", "2", "5"], "val": ["3"], "test": ["4", "6"]})

    def test_rejects_leaking_and_incomplete_reference(self):
        with tempfile.TemporaryDirectory() as root:
            self.write_reference(root, {"train": ["1"], "val": ["1"], "test": ["3"]})
            with self.assertRaisesRegex(ValueError, "appears in"):
                export.split_pages({"1": "m:1", "2": "m:1", "3": "m:1"}, root)
        with tempfile.TemporaryDirectory() as root:
            self.write_reference(root, {"train": ["1"], "val": ["2"]})
            with self.assertRaises(FileNotFoundError):
                export.split_pages({"1": "m:1", "2": "m:1", "3": "m:1"}, root)


if __name__ == "__main__":
    unittest.main(verbosity=2)
