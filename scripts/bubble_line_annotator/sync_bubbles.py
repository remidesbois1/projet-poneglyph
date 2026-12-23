"""Synchronise les bulles validées depuis Supabase vers le cache local."""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT / "docker_scripts"))
from common_training.bubbles import fetch_validated_bubbles, page_tomes  # noqa: E402
from common_training.page_images import iter_pages  # noqa: E402
from common_training.splits import split_pages  # noqa: E402


def crop_box(bubble: dict, width: int, height: int, pad: int = 4) -> tuple[int, int, int, int] | None:
    x, y, w, h = (float(bubble[key]) for key in ("x", "y", "w", "h"))
    left, top = max(0, round(x - pad)), max(0, round(y - pad))
    right, bottom = min(width, round(x + w + pad)), min(height, round(y + h + pad))
    return (left, top, right, bottom) if left < right and top < bottom else None


def sync(bubbles: list[dict], output: Path, limit: int | None = None) -> list[dict]:
    """Crop the bubbles of the train, val and test tomes; blind tomes are never exported."""
    splits = split_pages(page_tomes(bubbles))
    page_split = {page_id: split for split, ids in splits.items() for page_id in ids}
    pages: dict[str, dict] = {}
    kept = [bubble for bubble in bubbles if str(bubble["id_page"]) in page_split and (bubble.get("pages") or {}).get("url_image")]
    for bubble in kept[:limit]:
        page = pages.setdefault(str(bubble["id_page"]), {**bubble["pages"], "bubbles": []})
        page["bubbles"].append(bubble)

    (output / "images").mkdir(parents=True, exist_ok=True)
    records = []
    for page_id, image in iter_pages(pages):
        for bubble in pages[page_id]["bubbles"]:
            box = crop_box(bubble, *image.size)
            if box is None:
                continue
            crop = image.crop(box)
            name = f"images/bubble_{bubble['id']}.png"
            crop.save(output / name)
            records.append({
                "id": str(bubble["id"]), "page_id": page_id, "image_file": name, "text": bubble.get("texte_propose") or "",
                "width": crop.width, "height": crop.height, "split": page_split[page_id],
            })
    (output / "manifest.json").write_text(json.dumps(records, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return records


def main() -> None:
    parser = argparse.ArgumentParser(description="Synchronise les bulles validées depuis Supabase.")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent / "dataset")
    parser.add_argument("--limit", type=int, default=None, help="nombre maximal de bulles")
    args = parser.parse_args()
    for path in (PROJECT_ROOT / ".env", PROJECT_ROOT / "backend" / ".env"):
        load_dotenv(path)
    from supabase import create_client

    client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    records = sync(fetch_validated_bubbles(client), args.output, args.limit)
    print(f"Terminé : {len(records)} bulles prêtes dans {args.output}")


if __name__ == "__main__":
    main()
