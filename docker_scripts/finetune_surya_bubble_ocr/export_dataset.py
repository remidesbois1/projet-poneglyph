import json
import os
import re
import shutil
import sys
from collections import defaultdict
from pathlib import Path

from dotenv import load_dotenv
from PIL import Image
from supabase import Client, create_client
from tqdm import tqdm

try:
    import pillow_avif  # noqa: F401

    print("AVIF support enabled via pillow-avif-plugin", flush=True)
except ImportError:
    print("AVIF support not found. AVIF images will fail to open.", flush=True)


SCRIPT_DIR = Path(__file__).resolve().parent
DOCKER_SCRIPTS_DIR = SCRIPT_DIR.parent
PROJECT_ROOT = DOCKER_SCRIPTS_DIR.parent
sys.path.insert(0, str(DOCKER_SCRIPTS_DIR))
from common_training.bubbles import fetch_validated_bubbles, page_tomes, provenance_counts, source_view  # noqa: E402
from common_training.page_images import download_pages  # noqa: E402
from common_training.prompts import get_prompt  # noqa: E402
from common_training.splits import load_manifest, tome_split, verify_split_integrity  # noqa: E402
from common_training.splits import split_pages as shared_split_pages  # noqa: E402

load_dotenv(SCRIPT_DIR / ".env")
load_dotenv(DOCKER_SCRIPTS_DIR / ".env")
load_dotenv(PROJECT_ROOT / ".env")
load_dotenv(PROJECT_ROOT / "backend" / ".env")

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")

OUTPUT_DIR = Path(os.getenv("SURYA_DATASET_DIR", str(SCRIPT_DIR / "surya_bubble_dataset")))
SPLIT_REFERENCE_DIR = os.getenv("SURYA_SPLIT_REFERENCE_DIR", "").strip()
MIN_TEXT_LENGTH = int(os.getenv("SURYA_MIN_TEXT_LENGTH", "1"))
ALLOW_EMPTY_TEXT = os.getenv("SURYA_ALLOW_EMPTY_TEXT", "0").lower() not in {
    "0",
    "false",
    "no",
    "off",
    "",
}
DOWNLOAD_WORKERS = int(os.getenv("SURYA_DOWNLOAD_WORKERS", "16"))
SUPABASE_PAGE_SIZE = int(os.getenv("SURYA_SUPABASE_PAGE_SIZE", "1000"))
REQUEST_TIMEOUT_SECONDS = int(os.getenv("SURYA_REQUEST_TIMEOUT_SECONDS", "45"))
CROP_PAD_PX = int(os.getenv("SURYA_CROP_PAD_PX", "0"))
USER_PROMPT = get_prompt("ocr_surya_bubble", "SURYA_USER_PROMPT")
CLEAN_DATASET = os.getenv("SURYA_CLEAN_DATASET", "0").lower() not in {
    "0",
    "false",
    "no",
    "off",
    "",
}


def require_env() -> None:
    missing = [
        name
        for name, value in {
            "SUPABASE_URL": SUPABASE_URL,
            "SUPABASE_SERVICE_ROLE_KEY": SUPABASE_KEY,
        }.items()
        if not value
    ]
    if missing:
        print(f"Missing environment variables: {', '.join(missing)}", flush=True)
        sys.exit(1)


def normalize_text(text) -> str:
    if text is None:
        return ""
    return re.sub(r"\s+", " ", str(text)).strip()


def as_number(value):
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def valid_bbox_values(x, y, w, h) -> bool:
    values = [as_number(v) for v in (x, y, w, h)]
    return all(v is not None for v in values) and values[2] > 0 and values[3] > 0


def crop_bubble_image(page_image: Image.Image, x, y, w, h):
    if not valid_bbox_values(x, y, w, h):
        return None

    img_w, img_h = page_image.size
    x = float(x)
    y = float(y)
    w = float(w)
    h = float(h)

    x1 = max(0, min(img_w, int(round(x - CROP_PAD_PX))))
    y1 = max(0, min(img_h, int(round(y - CROP_PAD_PX))))
    x2 = max(0, min(img_w, int(round(x + w + CROP_PAD_PX))))
    y2 = max(0, min(img_h, int(round(y + h + CROP_PAD_PX))))

    if x2 <= x1 or y2 <= y1:
        return None

    return page_image.crop((x1, y1, x2, y2)).convert("RGB")


def build_page_groups(bubbles):
    pages = defaultdict(lambda: {"url_image": None, "bubbles": []})
    skipped = defaultdict(int)

    for bubble in bubbles:
        text = normalize_text(bubble.get("texte_propose"))
        if not text and not ALLOW_EMPTY_TEXT:
            skipped["empty_text"] += 1
            continue
        if text and len(text) < MIN_TEXT_LENGTH:
            skipped["short_text"] += 1
            continue

        page = bubble.get("pages") or {}
        url_image = page.get("url_image")
        if not url_image:
            skipped["missing_page_url"] += 1
            continue

        if not valid_bbox_values(bubble.get("x"), bubble.get("y"), bubble.get("w"), bubble.get("h")):
            skipped["invalid_bbox"] += 1
            continue

        page_id = str(bubble["id_page"])
        pages[page_id]["url_image"] = url_image
        pages[page_id]["bubbles"].append(
            {
                "id": str(bubble["id"]),
                "page_id": page_id,
                "x": float(bubble["x"]),
                "y": float(bubble["y"]),
                "w": float(bubble["w"]),
                "h": float(bubble["h"]),
                "text": text,
                "source_page_url": url_image,
            }
        )

    pages = {page_id: data for page_id, data in pages.items() if data["bubbles"]}
    total_bubbles = sum(len(data["bubbles"]) for data in pages.values())
    print(
        f"After filtering: {len(pages)} pages, {total_bubbles} bubbles "
        f"(allow_empty={ALLOW_EMPTY_TEXT}, min_text_length={MIN_TEXT_LENGTH})",
        flush=True,
    )
    if skipped:
        print(f"Skipped during grouping: {dict(skipped)}", flush=True)
    return pages, dict(skipped)


def load_reference_page_splits(reference_dir):
    """Recover all existing page assignments, rejecting incomplete or leaky references."""
    assignments = {}
    for split_name in ("train", "val", "test"):
        metadata_path = Path(reference_dir) / split_name / "metadata.jsonl"
        if not metadata_path.is_file():
            raise FileNotFoundError(f"Missing reference split: {metadata_path}")
        count = 0
        with metadata_path.open(encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                entry = json.loads(line)
                page_id = entry.get("page_id")
                if page_id is None or not str(page_id).strip():
                    raise ValueError(f"Missing page_id in {metadata_path}")
                page_id = str(page_id)
                previous = assignments.setdefault(page_id, split_name)
                if previous != split_name:
                    raise ValueError(f"Reference page {page_id} appears in {previous} and {split_name}")
                count += 1
        if not count:
            raise ValueError(f"Empty reference split: {metadata_path}")
    return assignments


def split_pages(tomes, reference_dir=None):
    """Shared per-tome split, or the page split of an earlier local dataset."""
    if not reference_dir:
        return shared_split_pages(tomes)
    reference = load_reference_page_splits(reference_dir)
    manifest = load_manifest()
    splits = {name: [] for name in ("train", "val", "test")}
    new_count = 0
    for page_id in sorted(tomes):
        split_name = reference.get(page_id)
        if split_name is None:
            split_name = tome_split(tomes[page_id], manifest)
            new_count += 1
        if split_name in splits:
            splits[split_name].append(page_id)
    verify_split_integrity(splits)
    if any(not ids for ids in splits.values()):
        raise ValueError("A preserved page split is empty for the current dataset.")
    print(f"Preserved page splits from {reference_dir}; assigned {new_count} new pages.", flush=True)
    return splits


def entry_messages(image_file: str, text: str):
    return [
        {
            "role": "user",
            "content": [
                {"type": "image", "image": image_file},
                {"type": "text", "text": USER_PROMPT},
            ],
        },
        {
            "role": "assistant",
            "content": [{"type": "text", "text": text}],
        },
    ]


def write_split(split_name, page_ids, pages, page_cache):
    split_dir = OUTPUT_DIR / split_name
    image_dir = split_dir / "images"
    image_dir.mkdir(parents=True, exist_ok=True)

    entries = []
    skipped = defaultdict(int)
    split_bubbles = []
    for page_id in page_ids:
        split_bubbles.extend(pages[page_id]["bubbles"])

    print(
        f"Processing {split_name}: {len(page_ids)} pages, {len(split_bubbles)} bubbles",
        flush=True,
    )

    for bubble in tqdm(split_bubbles, desc=split_name):
        page_img = page_cache[bubble["page_id"]]
        crop = crop_bubble_image(page_img, bubble["x"], bubble["y"], bubble["w"], bubble["h"])
        if crop is None:
            skipped["invalid_or_empty_crop"] += 1
            continue

        file_name = f"{bubble['id']}.png"
        image_path = image_dir / file_name
        crop.save(image_path, "PNG")
        rel_image_path = f"images/{file_name}"
        bbox = [
            int(round(bubble["x"])),
            int(round(bubble["y"])),
            int(round(bubble["w"])),
            int(round(bubble["h"])),
        ]
        entries.append(
            {
                "id": bubble["id"],
                "page_id": bubble["page_id"],
                "split": split_name,
                "bbox": bbox,
                "image_file": rel_image_path,
                "text": bubble["text"],
                "source_page_url": bubble["source_page_url"],
                "prompt": USER_PROMPT,
                "messages": entry_messages(rel_image_path, bubble["text"]),
            }
        )

    jsonl_path = split_dir / "metadata.jsonl"
    with open(jsonl_path, "w", encoding="utf-8") as f:
        for entry in entries:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    print(
        f"Saved {len(entries)} entries to {jsonl_path} "
        f"({sum(skipped.values())} skipped)",
        flush=True,
    )
    return entries, dict(skipped)


def verify_dataset(splits):
    print("Verifying exported dataset...", flush=True)
    errors = []
    page_to_split = {}
    split_counts = {}

    for split_name in ("train", "val", "test"):
        jsonl_path = OUTPUT_DIR / split_name / "metadata.jsonl"
        if not jsonl_path.exists():
            errors.append(f"Missing {jsonl_path}")
            continue

        with open(jsonl_path, "r", encoding="utf-8") as f:
            entries = [json.loads(line) for line in f if line.strip()]

        split_counts[split_name] = len(entries)
        if not entries:
            errors.append(f"Empty split: {split_name}")
        for entry in entries:
            page_id = str(entry.get("page_id"))
            previous = page_to_split.get(page_id)
            if previous and previous != split_name:
                errors.append(f"Page leak: page {page_id} appears in {previous} and {split_name}")
            page_to_split[page_id] = split_name

            bbox = entry.get("bbox")
            if not isinstance(bbox, list) or len(bbox) != 4 or bbox[2] <= 0 or bbox[3] <= 0:
                errors.append(f"Invalid bbox for bubble {entry.get('id')}: {bbox}")

            text = entry.get("text", "")
            if not text and not ALLOW_EMPTY_TEXT:
                errors.append(f"Empty text for bubble {entry.get('id')} in {split_name}")

            image_file = entry.get("image_file")
            image_path = OUTPUT_DIR / split_name / image_file
            if not image_path.exists():
                errors.append(f"Missing image for bubble {entry.get('id')}: {image_path}")
            else:
                try:
                    with Image.open(image_path) as img:
                        if img.mode != "RGB":
                            errors.append(f"Image is not RGB: {image_path}")
                        if img.width <= 0 or img.height <= 0:
                            errors.append(f"Invalid image size: {image_path}")
                except Exception as exc:
                    errors.append(f"Unreadable image {image_path}: {exc}")

        print(f"  {split_name}: {len(entries)} entries checked", flush=True)

    if errors:
        for error in errors[:50]:
            print(f"  ERROR: {error}", flush=True)
        raise RuntimeError(f"Dataset verification failed with {len(errors)} errors.")

    verify_split_integrity(splits)
    print("Dataset verification passed.", flush=True)
    return split_counts


def write_report(splits, split_entries, grouping_skips, split_skips, provenance):
    report = {
        "dataset_dir": str(OUTPUT_DIR),
        "source_table": source_view(),
        "transcription_provenance": provenance,
        "shared_split_sha256": load_manifest()["sha256"],
        "historical_split": os.getenv("PONEGLYPH_HISTORICAL_SPLIT"),
        "allow_empty_text": ALLOW_EMPTY_TEXT,
        "min_text_length": MIN_TEXT_LENGTH,
        "crop_pad_px": CROP_PAD_PX,
        "split_reference_dir": SPLIT_REFERENCE_DIR or None,
        "prompt": USER_PROMPT,
        "splits": {},
        "skipped": {
            "grouping": grouping_skips,
            "split_processing": split_skips,
        },
    }
    for split_name, page_ids in splits.items():
        entries = split_entries.get(split_name, [])
        report["splits"][split_name] = {
            "pages": len(page_ids),
            "bubbles": len(entries),
            "metadata": str(OUTPUT_DIR / split_name / "metadata.jsonl"),
        }

    report_path = OUTPUT_DIR / "dataset_report.json"
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(f"Dataset report saved to {report_path}", flush=True)


def main():
    require_env()

    if CLEAN_DATASET and OUTPUT_DIR.exists():
        if SPLIT_REFERENCE_DIR:
            reference_path = Path(SPLIT_REFERENCE_DIR).resolve()
            output_path = OUTPUT_DIR.resolve()
            if reference_path == output_path or output_path in reference_path.parents:
                raise ValueError("Cannot clean a dataset containing the reference splits.")
        print(f"Cleaning existing dataset directory: {OUTPUT_DIR}", flush=True)
        shutil.rmtree(OUTPUT_DIR)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)
    bubbles = fetch_validated_bubbles(supabase, page_size=SUPABASE_PAGE_SIZE)
    pages, grouping_skips = build_page_groups(bubbles)
    if not pages:
        raise RuntimeError("No valid bubbles were exported from Supabase.")

    tomes = page_tomes(bubbles)
    splits = split_pages({page_id: tomes[page_id] for page_id in pages}, SPLIT_REFERENCE_DIR or None)
    print("Page-level split:", flush=True)
    for split_name, page_ids in splits.items():
        n_bubbles = sum(len(pages[page_id]["bubbles"]) for page_id in page_ids)
        print(f"  {split_name}: {len(page_ids)} pages, {n_bubbles} bubbles", flush=True)

    page_cache = download_pages(
        {page_id: pages[page_id] for ids in splits.values() for page_id in ids}, DOWNLOAD_WORKERS, REQUEST_TIMEOUT_SECONDS,
    )
    split_entries = {}
    split_skips = {}
    for split_name, page_ids in splits.items():
        entries, skipped = write_split(split_name, page_ids, pages, page_cache)
        split_entries[split_name] = entries
        split_skips[split_name] = skipped

    verify_dataset(splits)
    write_report(splits, split_entries, grouping_skips, split_skips, provenance_counts(bubbles))
    print("Dataset export complete.", flush=True)


if __name__ == "__main__":
    main()
