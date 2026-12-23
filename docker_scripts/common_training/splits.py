"""One train/val/test assignment shared by every export.

A split is decided per tome: neighbouring pages share lettering, names and recurring
lines, so a page-level split overestimates the score on a new tome. The versioned
manifest (`split_manifest.json`) fixes known tomes; an unknown tome gets a split from
its own name only, so two exports always agree without talking to each other.

Blind tomes never enter train, val or test: they are kept for one final evaluation.

Models published before this manifest keep their historical page splits, listed by
registry id in `historical_splits.json` (page ids only). Fine-tuning one of those
checkpoints must reuse its split, and two of them can only be compared on pages that
neither has seen: see `comparable_pages`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from collections import Counter
from pathlib import Path

SPLITS = ("train", "val", "test")
BLIND = "blind"
MANIFEST_PATH = Path(__file__).with_name("split_manifest.json")
HISTORICAL_PATH = Path(__file__).with_name("historical_splits.json")


def stable_draw(seed: int, key: str) -> float:
    digest = hashlib.sha256(f"{seed}:{key}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


def manifest_digest(manifest: dict) -> str:
    content = {key: value for key, value in manifest.items() if key != "sha256"}
    return hashlib.sha256(json.dumps(content, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def build_manifest(
    tome_pages: dict[str, int],
    *,
    blind: list[str] = (),
    seed: int = 42,
    val_share: float = 0.15,
    test_share: float = 0.15,
    previous: dict | None = None,
) -> dict:
    """Assign whole tomes; assignments of `previous` never change."""
    if not (0 < val_share and 0 < test_share and val_share + test_share < 1):
        raise ValueError("val_share and test_share must be positive and sum to less than 1")
    tomes = dict(previous["tomes"]) if previous else {}
    if previous:
        seed, val_share, test_share = previous["seed"], previous["val_share"], previous["test_share"]
    for tome in blind:
        if tomes.get(tome, BLIND) != BLIND:
            raise ValueError(f"{tome} is already in {tomes[tome]}: it can no longer be a blind tome")
        tomes[tome] = BLIND
    total = sum(count for tome, count in tome_pages.items() if tomes.get(tome) != BLIND)
    counts = Counter({name: sum(tome_pages.get(t, 0) for t, s in tomes.items() if s == name) for name in SPLITS})
    for tome in sorted(set(tome_pages) - set(tomes), key=lambda name: (stable_draw(seed, name), name)):
        if counts["test"] < total * test_share:
            split = "test"
        elif counts["val"] < total * val_share:
            split = "val"
        else:
            split = "train"
        tomes[tome] = split
        counts[split] += tome_pages[tome]
    manifest = {
        "version": 1, "seed": seed, "val_share": val_share, "test_share": test_share,
        "tomes": dict(sorted(tomes.items())),
    }
    manifest["sha256"] = manifest_digest(manifest)
    return manifest


def load_manifest(path: str | Path | None = None) -> dict:
    path = Path(path or os.getenv("PONEGLYPH_SPLIT_MANIFEST") or MANIFEST_PATH)
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("sha256") != manifest_digest(manifest):
        raise ValueError(f"{path} was edited by hand: rebuild it with `python -m common_training.splits`")
    return manifest


def tome_split(tome: str, manifest: dict) -> str:
    known = manifest["tomes"].get(tome)
    if known:
        return known
    draw = stable_draw(manifest["seed"], tome)
    if draw < manifest["test_share"]:
        return "test"
    return "val" if draw < manifest["test_share"] + manifest["val_share"] else "train"


def split_pages(
    page_tomes: dict[str, str], manifest: dict | None = None, historical: str | None = None,
) -> dict[str, list[str]]:
    """Return sorted page ids per split. Blind pages are reported, never exported.

    `historical` (or PONEGLYPH_HISTORICAL_SPLIT) names the published model being fine-tuned
    again: its pages keep their split, only pages it never saw follow the shared manifest.
    """
    manifest = manifest or load_manifest()
    historical = historical or os.getenv("PONEGLYPH_HISTORICAL_SPLIT")
    frozen = {}
    if historical:
        known = historical_split(historical)
        if "train" not in known:
            raise ValueError(f"The training pages of {historical} are unknown: its split cannot be reused")
        frozen = {str(page_id): name for name in SPLITS for page_id in known[name]}
    splits: dict[str, list[str]] = {name: [] for name in SPLITS}
    held_back = 0
    for page_id in sorted(map(str, page_tomes), key=lambda value: (len(value), value)):
        split = frozen.get(page_id) or tome_split(page_tomes[page_id], manifest)
        if split == BLIND:
            held_back += 1
        else:
            splits[split].append(page_id)
    empty = [name for name, ids in splits.items() if not ids]
    if empty:
        raise ValueError(f"Empty split: {', '.join(empty)}. Annotate the matching tomes or rebuild the manifest.")
    print(
        (f"{historical} split, then shared split " if historical else "Shared split ") + manifest["sha256"][:12] + ": "
        + ", ".join(f"{name} {len(ids)}" for name, ids in splits.items())
        + f" pages ({held_back} blind pages held back)",
        flush=True,
    )
    return splits


def historical_split(model: str) -> dict[str, list]:
    """Page ids of a published model, keyed by split; some models only have `test`."""
    return json.loads(HISTORICAL_PATH.read_text(encoding="utf-8"))[model]


def comparable_pages(page_ids, *models: str) -> set[str]:
    """Pages that none of the published models saw during training or checkpoint selection."""
    pages = {str(page_id) for page_id in page_ids}
    for model in models:
        known = {name: set(map(str, ids)) for name, ids in historical_split(model).items() if name in SPLITS}
        if "train" in known:
            pages -= known["train"] | known["val"]
        else:
            pages &= known["test"]
    return pages


def verify_split_integrity(splits: dict[str, list]) -> None:
    seen: dict = {}
    for name, page_ids in splits.items():
        for page_id in page_ids:
            if seen.setdefault(page_id, name) != name:
                raise RuntimeError(f"Page {page_id} is in both {seen[page_id]} and {name}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Add new tomes to the shared split manifest.")
    parser.add_argument("pages", type=Path, help='JSON object {"manga-slug:tome": annotated page count}')
    parser.add_argument("--blind", nargs="*", default=[], help="tomes reserved for the final evaluation")
    parser.add_argument("--output", type=Path, default=MANIFEST_PATH)
    args = parser.parse_args()
    previous = load_manifest(args.output) if args.output.is_file() else None
    manifest = build_manifest(json.loads(args.pages.read_text(encoding="utf-8")), blind=args.blind, previous=previous)
    args.output.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
