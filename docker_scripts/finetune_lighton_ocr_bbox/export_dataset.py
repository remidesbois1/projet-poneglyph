import hashlib
import json
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

from dotenv import load_dotenv
from PIL import Image
from supabase import Client, create_client
from tqdm import tqdm

try:
    import pillow_avif as _pillow_avif  # noqa: F401 - registers the Pillow codec

    print("✅ AVIF support enabled via pillow-avif-plugin")
except ImportError:
    print("⚠️ AVIF support NOT found. AVIF images will fail to open.")
    pass

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent.parent
sys.path.insert(0, str(SCRIPT_DIR.parent))
from common_training.bubbles import fetch_validated_bubbles, page_tomes  # noqa: E402
from common_training.page_images import download_pages  # noqa: E402
from common_training.splits import BLIND, SPLITS, historical_split, load_manifest, tome_split  # noqa: E402

load_dotenv(SCRIPT_DIR / ".env")
load_dotenv(PROJECT_ROOT / ".env")

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")

OUTPUT_DIR = Path(
    os.getenv("LIGHTON_BBOX_DATASET_DIR", SCRIPT_DIR / "lighton_bbox_dataset")
)
TARGET_LONGEST_SIDE = 1500
BBOX_NORM_SCALE = 1000
JPEG_QUALITY = 95
MIN_BUBBLES_PER_PAGE = 1
MIN_TEXT_LENGTH = 1
DOWNLOAD_WORKERS = int(os.getenv("LIGHTON_BBOX_DOWNLOAD_WORKERS", "16"))
REQUEST_TIMEOUT_SECONDS = int(
    os.getenv("LIGHTON_BBOX_REQUEST_TIMEOUT_SECONDS", "45")
)
USER_PROMPT = ""


def normalize_text(text):
    if not text:
        return ""
    text = re.sub(r"\s+", " ", text).strip()
    return text


def resize_page(image, target_longest_side):
    w, h = image.size
    if max(w, h) <= target_longest_side:
        return image, w, h

    if w >= h:
        new_w = target_longest_side
        new_h = int(h * (target_longest_side / w))
    else:
        new_h = target_longest_side
        new_w = int(w * (target_longest_side / h))

    resized = image.resize((new_w, new_h), Image.LANCZOS)
    return resized, new_w, new_h


def convert_bbox_to_normalized(x, y, w, h, orig_w, orig_h, new_w, new_h):
    scale_x = new_w / orig_w
    scale_y = new_h / orig_h

    x1_px = x * scale_x
    y1_px = y * scale_y
    x2_px = (x + w) * scale_x
    y2_px = (y + h) * scale_y

    x1_norm = int(round(x1_px / new_w * BBOX_NORM_SCALE))
    y1_norm = int(round(y1_px / new_h * BBOX_NORM_SCALE))
    x2_norm = int(round(x2_px / new_w * BBOX_NORM_SCALE))
    y2_norm = int(round(y2_px / new_h * BBOX_NORM_SCALE))

    x1_norm = max(0, min(BBOX_NORM_SCALE, x1_norm))
    y1_norm = max(0, min(BBOX_NORM_SCALE, y1_norm))
    x2_norm = max(0, min(BBOX_NORM_SCALE, x2_norm))
    y2_norm = max(0, min(BBOX_NORM_SCALE, y2_norm))

    return x1_norm, y1_norm, x2_norm, y2_norm


def sort_bubbles_manga_order(bubbles):
    return sorted(
        bubbles,
        key=lambda b: (
            b.get("order") is None,
            b.get("order") if b.get("order") is not None else 10**9,
            b.get("y", 0),
            -b.get("x", 0),
            b.get("id", 0),
        ),
    )


def image_sha256(image):
    digest = hashlib.sha256()
    digest.update(f"{image.mode}:{image.size[0]}x{image.size[1]}".encode("ascii"))
    digest.update(image.tobytes())
    return digest.hexdigest()


def build_frozen_splits(page_hashes, tomes, manifest_path, force_new=False):
    """Keep earlier assignments, split new pages by tome, keep identical images together."""
    assignments = {}
    if manifest_path.exists() and not force_new:
        previous = json.loads(manifest_path.read_text(encoding="utf-8")).get("splits", {})
        # A failed export could leave an empty split: such a manifest is not frozen.
        if all(previous.get(name) for name in SPLITS):
            assignments = {int(page_id): name for name in SPLITS for page_id in previous[name] if int(page_id) in page_hashes}
    historical = os.getenv("PONEGLYPH_HISTORICAL_SPLIT")
    if historical and not assignments:
        known = historical_split(historical)
        assignments = {page_id: name for name in SPLITS for page_id in known[name] if page_id in page_hashes}

    manifest = load_manifest()
    for page_id in page_hashes:
        assignments.setdefault(page_id, tome_split(tomes[str(page_id)], manifest))
    groups = defaultdict(list)
    for page_id, digest in page_hashes.items():
        groups[digest].append(page_id)
    for page_ids in groups.values():
        # The most protected split wins: a held-out image never stays in training.
        chosen = max((assignments[page_id] for page_id in page_ids), key=(*SPLITS, BLIND).index)
        assignments.update(dict.fromkeys(page_ids, chosen))

    splits = {name: sorted(page_id for page_id, value in assignments.items() if value == name) for name in SPLITS}
    if any(not ids for ids in splits.values()):
        raise ValueError("Empty split: annotate more tomes or rebuild the shared manifest.")
    manifest = {
        "version": 3,
        "shared_split_sha256": manifest["sha256"],
        "historical_split": historical,
        "image_longest_edge": TARGET_LONGEST_SIDE,
        "bbox_normalization_scale": BBOX_NORM_SCALE,
        "splits": splits,
        "page_hashes": {str(page_id): digest for page_id, digest in page_hashes.items()},
        "duplicate_groups": [sorted(page_ids) for page_ids in groups.values() if len(page_ids) > 1],
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return splits, manifest


def format_assistant_response(bubbles_with_bbox):
    lines = []
    for text, (x1, y1, x2, y2) in bubbles_with_bbox:
        lines.append(f"{text} [{x1},{y1},{x2},{y2}]")
    return "\n".join(lines)


def main():
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY")
    supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)
    bubbles = fetch_validated_bubbles(supabase, os.getenv("LIGHTON_STATUS_VALUE", "Validé"))

    pages_dict = defaultdict(lambda: {"bubbles": [], "url_image": None})

    for b in bubbles:
        text = normalize_text(b.get("texte_propose", ""))
        if len(text) < MIN_TEXT_LENGTH:
            continue

        page_id = b["id_page"]
        pages_dict[page_id]["url_image"] = b["pages"]["url_image"]
        pages_dict[page_id]["bubbles"].append(
            {
                "id": b["id"],
                "x": int(b["x"]),
                "y": int(b["y"]),
                "w": int(b["w"]),
                "h": int(b["h"]),
                "order": b.get("order", 9999),
                "text": text,
            }
        )

    pages_dict = {
        pid: pdata
        for pid, pdata in pages_dict.items()
        if len(pdata["bubbles"]) >= MIN_BUBBLES_PER_PAGE
    }

    print(
        f"Pages with >= {MIN_BUBBLES_PER_PAGE} bubbles: {len(pages_dict)}", flush=True
    )
    total_bubbles = sum(len(p["bubbles"]) for p in pages_dict.values())
    print(f"Total bubbles in dataset: {total_bubbles}", flush=True)

    if not pages_dict:
        raise RuntimeError("No valid page bbox samples were exported from Supabase.")

    print("", flush=True)
    page_images = download_pages(pages_dict, DOWNLOAD_WORKERS, REQUEST_TIMEOUT_SECONDS)

    page_hashes = {
        page_id: image_sha256(image) for page_id, image in page_images.items()
    }
    splits, manifest = build_frozen_splits(
        page_hashes,
        page_tomes(bubbles),
        OUTPUT_DIR / "split_manifest.json",
        force_new=os.getenv("LIGHTON_RESET_SPLIT", "0").lower()
        in {"1", "true", "yes"},
    )
    print(
        f"Frozen split: {len(splits['train'])} train, {len(splits['val'])} val, "
        f"{len(splits['test'])} test pages; "
        f"{len(manifest['duplicate_groups'])} duplicate groups.",
        flush=True,
    )

    stats = {
        split: {"pages": 0, "bubbles": 0}
        for split in ("train", "val", "test")
    }

    for split_name in ("train", "val", "test"):
        split_ids = splits[split_name]
        split_dir = OUTPUT_DIR / split_name
        img_dir = split_dir / "images"
        img_dir.mkdir(parents=True, exist_ok=True)

        jsonl_entries = []

        print(f"\nProcessing '{split_name}' ({len(split_ids)} pages)...", flush=True)
        for page_id in tqdm(split_ids, desc=split_name):
            page_data = pages_dict[page_id]
            page_img = page_images[page_id]
            orig_w, orig_h = page_img.size

            resized_img, new_w, new_h = resize_page(page_img, TARGET_LONGEST_SIDE)

            file_name = f"page_{page_id}.jpg"
            img_path = img_dir / file_name
            if not img_path.exists():
                resized_img.save(img_path, "JPEG", quality=JPEG_QUALITY)

            sorted_bubbles = sort_bubbles_manga_order(page_data["bubbles"])
            bubbles_with_bbox = []
            for bubble in sorted_bubbles:
                x1, y1, x2, y2 = convert_bbox_to_normalized(
                    bubble["x"],
                    bubble["y"],
                    bubble["w"],
                    bubble["h"],
                    orig_w,
                    orig_h,
                    new_w,
                    new_h,
                )
                bubbles_with_bbox.append((bubble["text"], (x1, y1, x2, y2)))

            assistant_text = format_assistant_response(bubbles_with_bbox)

            entry = {
                "id": page_id,
                "page_id": page_id,
                "split": split_name,
                "image_file": f"images/{file_name}",
                "original_size": [orig_w, orig_h],
                "resized_size": [new_w, new_h],
                "num_bubbles": len(bubbles_with_bbox),
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "image", "image": f"images/{file_name}"},
                        ],
                    },
                    {
                        "role": "assistant",
                        "content": [{"type": "text", "text": assistant_text}],
                    },
                ],
            }
            jsonl_entries.append(entry)
            stats[split_name]["pages"] += 1
            stats[split_name]["bubbles"] += len(bubbles_with_bbox)

        jsonl_path = split_dir / "metadata.jsonl"
        with open(jsonl_path, "w", encoding="utf-8") as f:
            for entry in jsonl_entries:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")

        print(f"  -> Saved {len(jsonl_entries)} entries to {jsonl_path}", flush=True)

    print("\n" + "=" * 60, flush=True)
    print(" DATASET EXPORT SUMMARY", flush=True)
    print("-" * 60, flush=True)
    for split_name in ["train", "val", "test"]:
        s = stats[split_name]
        print(f"  {split_name}: {s['pages']} pages, {s['bubbles']} bubbles", flush=True)
    print(f"  Image target: {TARGET_LONGEST_SIDE}px longest side", flush=True)
    print(f"  BBox normalization: [0, {BBOX_NORM_SCALE}]", flush=True)
    print("=" * 60, flush=True)

    print(f"\nDone! Dataset in: {OUTPUT_DIR}", flush=True)

    verify_dataset(OUTPUT_DIR)


def verify_dataset(output_dir):
    print("\n🔍 Running dataset verification...", flush=True)
    errors = 0

    for split in ["train", "val", "test"]:
        jsonl_path = output_dir / split / "metadata.jsonl"
        if not jsonl_path.exists():
            print(f"  ❌ Missing {jsonl_path}")
            errors += 1
            continue

        with open(jsonl_path, "r", encoding="utf-8") as f:
            lines = f.readlines()

        if not lines:
            print(f"  ❌ Empty split: {split}", flush=True)
            errors += 1

        for i, line in enumerate(lines):
            entry = json.loads(line)
            img_rel = entry["messages"][0]["content"][0]["image"]
            img_path = output_dir / split / img_rel

            if not img_path.exists():
                print(f"  ❌ Missing image: {img_path}")
                errors += 1
                continue

            with Image.open(img_path) as img:
                w, h = img.size
                longest = max(w, h)
                if longest > TARGET_LONGEST_SIDE + 1:
                    print(f"  ❌ Image too large: {img_path} ({w}x{h})")
                    errors += 1

            assistant_text = entry["messages"][1]["content"][0]["text"]
            bbox_pattern = re.compile(r".+?\s*\[(\d+),(\d+),(\d+),(\d+)\]")
            for bbox_line in assistant_text.split("\n"):
                match = bbox_pattern.match(bbox_line)
                if match:
                    coords = [int(g) for g in match.groups()]
                    for c in coords:
                        if c < 0 or c > BBOX_NORM_SCALE:
                            print(
                                f"  ❌ BBox out of range: {coords} in {split} entry {i}"
                            )
                            errors += 1

        print(f"  ✅ {split}: {len(lines)} entries checked", flush=True)

    if errors == 0:
        print("  ✅ All checks passed!", flush=True)
    else:
        raise RuntimeError(f"Dataset verification failed with {errors} errors.")


if __name__ == "__main__":
    main()
