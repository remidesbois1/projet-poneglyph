"""Download the annotation pages and their R2 images into a local cache."""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from PIL import Image
from supabase import Client, create_client

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "docker_scripts"))
from common_training.page_images import iter_pages  # noqa: E402


def _settings(project_root: Path) -> tuple[str, str]:
    for path in (project_root / ".env", project_root / "backend" / ".env", Path.cwd() / ".env"):
        if path.exists():
            load_dotenv(path)
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
    if not url or not key:
        raise RuntimeError("SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY/SUPABASE_KEY sont requis.")
    return url, key


def _obj(value: Any) -> dict[str, Any]:
    if isinstance(value, list):
        return value[0] if value else {}
    return value if isinstance(value, dict) else {}


def _bubbles(values: list[dict[str, Any]], status: str | None) -> list[dict[str, Any]]:
    result = []
    for raw in values or []:
        if status is not None and raw.get("statut") != status:
            continue
        try:
            x, y, w, h, bid = (int(raw[k]) for k in ("x", "y", "w", "h", "id"))
        except (KeyError, TypeError, ValueError):
            continue
        if w <= 0 or h <= 0:
            continue
        result.append({"id": bid, "x": x, "y": y, "w": w, "h": h, "bbox": {"x": x, "y": y, "w": w, "h": h}, "order": raw.get("order"), "text": raw.get("texte_propose") or raw.get("texte_ocr_brut") or "", "statut": raw.get("statut")})
    return sorted(result, key=lambda item: (item["order"] is None, item["order"] or 10**9, item["id"]))


def _fetch_pages(client: Client, status: str | None, page_size: int, limit: int | None) -> list[dict[str, Any]]:
    columns = "id, numero_page, url_image, id_chapitre, chapitres(id, numero, titre, tomes(id, numero, titre, mangas(id, slug, titre))), bulles(id, x, y, w, h, texte_ocr_brut, texte_propose, order, statut)"
    pages: list[dict[str, Any]] = []
    offset = 0
    while True:
        batch = client.table("pages").select(columns).order("id").range(offset, offset + page_size - 1).execute().data or []
        if not batch:
            break
        for page in batch:
            bubbles = _bubbles(page.get("bulles") or [], status)
            if bubbles:
                page["bulles"] = bubbles
                pages.append(page)
                if limit and len(pages) >= limit:
                    return pages[:limit]
        if len(batch) < page_size:
            break
        offset += page_size
    return pages


def sync_dataset(output_dir: Path, status: str | None = None, limit: int | None = None, workers: int = 12, force: bool = False) -> Path:
    image_dir = output_dir / "images"
    image_dir.mkdir(parents=True, exist_ok=True)
    client = create_client(*_settings(Path(__file__).resolve().parents[2]))
    pages = {int(page["id"]): page for page in _fetch_pages(client, status, 500, limit)}
    if not pages:
        raise RuntimeError("Aucune page avec des bulles dans la base.")
    missing = {pid: page for pid, page in pages.items() if force or not (image_dir / f"page_{pid}.jpg").exists()}
    # A failed page stops the sync; the pages already saved are reused by the next run.
    for pid, image in iter_pages(missing, 64, workers):
        image.save(image_dir / f"page_{pid}.jpg", "JPEG", quality=95)
    records = []
    for pid, page in sorted(pages.items()):
        with Image.open(image_dir / f"page_{pid}.jpg") as image:
            width, height = image.size
        chapter = _obj(page.get("chapitres")); tome = _obj(chapter.get("tomes")); manga = _obj(tome.get("mangas"))
        records.append({"page_id": pid, "image_file": f"images/page_{pid}.jpg", "url_image": page["url_image"], "width": width, "height": height, "numero_page": page.get("numero_page"), "chapitre": chapter, "tome": tome, "manga": manga, "bubbles": page["bulles"]})
    manifest = {"version": 1, "kind": "panel_annotation_dataset", "created_at": datetime.now(timezone.utc).isoformat(), "source": "supabase_r2", "status_filter": status, "page_count": len(records), "bubble_count": sum(len(p["bubbles"]) for p in records), "pages": records}
    path = output_dir / "dataset.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description="Synchronise les pages Supabase et leurs images Cloudflare R2.")
    parser.add_argument("--output-dir", type=Path, default=Path(__file__).resolve().parent / "cache")
    parser.add_argument("--status"); parser.add_argument("--limit", type=int); parser.add_argument("--workers", type=int, default=12); parser.add_argument("--force", action="store_true")
    args = parser.parse_args(); print(sync_dataset(args.output_dir.resolve(), args.status, args.limit, args.workers, args.force))


if __name__ == "__main__": main()
