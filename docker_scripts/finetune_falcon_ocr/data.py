"""Validated Poneglyph bubbles, exhaustive export and immutable tome splits."""

import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from common_training.bubbles import fetch_validated_bubbles, page_tomes, provenance_counts, source_view  # noqa: E402
from common_training.page_images import iter_pages  # noqa: E402
from common_training.splits import load_manifest, split_pages  # noqa: E402


def normalize(text):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", str(text or ""))).strip()


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8",
    )
    temporary.replace(path)


def image_hash(image):
    rgb = image.convert("RGB")
    return hashlib.sha256(str(rgb.size).encode() + rgb.tobytes()).hexdigest()


def assign_splits(rows, page_split):
    """Return the split of each page and the training crops that a held-out page also holds.

    Identical pages share the most protected split. An identical crop does not drag its
    whole page along: only that crop leaves the less protected split.
    """
    order = ("train", "val", "test", "blind")
    assignments = {row["page_id"]: page_split.get(row["page_id"], "blind") for row in rows}
    for key in ("page_sha256", "image_sha256"):
        strongest = {}
        for row in rows:
            split = assignments[row["page_id"]]
            strongest[row[key]] = max(strongest.get(row[key], split), split, key=order.index)
        if key == "page_sha256":
            for row in rows:
                assignments[row["page_id"]] = strongest[row[key]]
    duplicates = {row["id"] for row in rows if strongest[row["image_sha256"]] != assignments[row["page_id"]]}
    return assignments, duplicates


def export_dataset(config):
    import pillow_avif  # noqa: F401 -- source pages may use AVIF
    from supabase import create_client

    target = Path(config.dataset_dir)
    if (target / "manifest.json").exists():
        return load_dataset(target)
    if target.exists() and any(target.glob("*/metadata.jsonl")):
        raise RuntimeError(
            "Incomplete export: use a new FALCON_DATASET_DIR; existing data are preserved"
        )
    client = create_client(
        os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    )
    bubbles = fetch_validated_bubbles(client)
    groups = defaultdict(list)
    excluded = []
    for b in bubbles:
        reason = None
        try:
            box = [float(b[k]) for k in ("x", "y", "w", "h")]
            valid_box = all(math.isfinite(v) for v in box) and min(box[2:]) > 0
        except (TypeError, ValueError):
            valid_box = False
        if not normalize(b.get("texte_propose")):
            reason = "empty_reference"
        elif not valid_box:
            reason = "invalid_bbox"
        elif b.get("id_page") is None or not (b.get("pages") or {}).get("url_image"):
            reason = "missing_page"
        if reason:
            excluded.append({"id": str(b["id"]), "reason": reason})
        else:
            groups[str(b["id_page"])].append(b)
    image_dir = target / "images"
    image_dir.mkdir(parents=True, exist_ok=True)

    def crop_page(page_id, records, page):
        page_digest = image_hash(page)
        result, rejected = [], []
        for b in records:
            x, y, w, h = (float(b[k]) for k in ("x", "y", "w", "h"))
            box = (
                max(0, round(x)),
                max(0, round(y)),
                min(page.width, round(x + w)),
                min(page.height, round(y + h)),
            )
            if box[2] <= box[0] or box[3] <= box[1]:
                rejected.append({"id": str(b["id"]), "reason": "crop_outside_page"})
                continue
            crop = page.crop(box)
            # Do not use database IDs as filesystem paths.
            name = hashlib.sha256(str(b["id"]).encode()).hexdigest() + ".png"
            crop.save(image_dir / name)
            result.append(
                {
                    "id": str(b["id"]),
                    "page_id": page_id,
                    "image_file": "images/" + name,
                    "text": normalize(b["texte_propose"]),
                    "width": crop.width,
                    "height": crop.height,
                    "image_sha256": image_hash(crop),
                    "page_sha256": page_digest,
                }
            )
        return result, rejected

    rows = []
    sources = {page_id: records[0]["pages"] for page_id, records in sorted(groups.items())}
    for page_id, page in iter_pages(sources):
        result, rejected = crop_page(page_id, groups[page_id], page)
        rows.extend(result)
        excluded.extend(rejected)
    tomes = page_tomes(bubbles)
    page_split = {
        page_id: split
        for split, ids in split_pages({page_id: tomes[page_id] for page_id in groups}).items()
        for page_id in ids
    }
    assignments, duplicates = assign_splits(rows, page_split)
    kept = []
    for row in rows:
        if assignments[row["page_id"]] == "blind":
            excluded.append({"id": row["id"], "reason": "blind_tome"})
        elif row["id"] in duplicates:
            excluded.append({"id": row["id"], "reason": "crop_also_held_out"})
        else:
            kept.append(row)
    rows = kept
    for split in ("train", "val", "test"):
        directory = target / split
        directory.mkdir(exist_ok=True)
        selected = [
            dict(r, split=split)
            for r in sorted(rows, key=lambda r: r["id"])
            if assignments[r["page_id"]] == split
        ]
        (directory / "metadata.jsonl").write_text(
            "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in selected),
            encoding="utf-8",
        )
    write_json(
        target / "manifest.json",
        {
            "schema": 1,
            "source_table": source_view(),
            "transcription_provenance": provenance_counts(bubbles),
            "shared_split_sha256": load_manifest()["sha256"],
            "historical_split": os.getenv("PONEGLYPH_HISTORICAL_SPLIT"),
            "source_status": "Validé",
            "fetched": len(bubbles),
            "exported": len(rows),
            "excluded": excluded,
            "exclusion_counts": dict(Counter(r["reason"] for r in excluded)),
            "pages": assignments,
            "split_policy": "whole tomes; identical pages share a split; crops also held out are dropped",
        },
    )
    return load_dataset(target)


def load_dataset(directory):
    directory = Path(directory).resolve()
    splits, pages, hashes, seen_ids = {}, {}, {}, set()
    fingerprint = hashlib.sha256()
    for split in ("train", "val", "test"):
        content = (directory / split / "metadata.jsonl").read_bytes()
        fingerprint.update(split.encode() + content)
        splits[split] = []
        for line in content.decode("utf-8").splitlines():
            row = json.loads(line)
            if row["id"] in seen_ids or not normalize(row["text"]):
                raise ValueError("Duplicate ID or empty target")
            seen_ids.add(row["id"])
            for mapping, key in (
                (pages, row["page_id"]),
                (hashes, row["image_sha256"]),
                (hashes, row["page_sha256"]),
            ):
                if mapping.setdefault(key, split) != split:
                    raise ValueError("Page/image leakage across splits")
            image_path = (directory / row["image_file"]).resolve()
            if not image_path.is_relative_to(directory):
                raise ValueError("Image path escapes dataset")
            with Image.open(image_path) as image:
                if image_hash(image) != row["image_sha256"]:
                    raise ValueError(f"Image changed: {row['id']}")
            row["image_path"] = str(image_path)
            splits[split].append(row)
        if not splits[split]:
            raise ValueError(f"Empty split: {split}")
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest["exported"] != len(seen_ids) or manifest["fetched"] != len(
        seen_ids
    ) + len(manifest["excluded"]):
        raise ValueError("Export accounting mismatch")
    return splits, fingerprint.hexdigest(), manifest
