"""Auditable One Piece detection export. All remote operations are reads."""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import random
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import requests
import yaml
from dotenv import load_dotenv
from PIL import Image, ImageOps
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

try:
    import pillow_avif  # noqa: F401
except ImportError:
    pass

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE.parent))
from common_training.page_images import create_r2_client, parse_r2_reference


def atomic_replace(tmp, path, required=True):
    for attempt in range(8):
        try:
            tmp.replace(path)
            break
        except PermissionError:
            # Short-lived Windows reader/antivirus handles can deny ReplaceFile.
            if attempt == 7:
                if required:
                    raise
                print(f"Progress HTML temporarily locked; keeping previous version: {path}", flush=True)
                return False
            time.sleep(.05 * (attempt + 1))
    return True


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    atomic_replace(tmp, path)


def now():
    return datetime.now(timezone.utc).isoformat()


def load_settings():
    for path in (HERE / ".env", HERE.parent / ".env", ROOT / ".env", ROOT / "backend/.env"):
        load_dotenv(path)
    if not all(os.getenv(k) for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")):
        raise RuntimeError("Missing Supabase export credentials")


def session():
    client = requests.Session()
    client.mount("https://", HTTPAdapter(max_retries=Retry(total=4, backoff_factor=1, status_forcelist=[429, 500, 502, 503, 504])))
    return client


def snapshot(run_dir):
    target = Path(run_dir) / "source_snapshot.json"
    if target.exists():
        return json.loads(target.read_text(encoding="utf-8"))
    load_settings()
    client = session()
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    client.headers.update({"apikey": key, "Authorization": "Bearer " + key})
    base = os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1/"

    def fetch(table, params):
        result = []
        last = -1
        while True:
            response = client.get(base + table, params={**params, "id": f"gt.{last}", "order": "id", "limit": 500}, timeout=60)
            if not response.ok:
                raise RuntimeError(f"Supabase read {table}: HTTP {response.status_code}")
            batch = response.json()
            if not batch:
                break
            result.extend(batch)
            last = batch[-1]["id"]
            if len(batch) < 500:
                break
        return result

    pages = fetch("pages", {
        "select": "id,numero_page,id_chapitre,url_image,statut,chapitres!inner(id,numero,tomes!inner(id,numero,mangas!inner(id,slug)))",
        "chapitres.tomes.mangas.slug": "eq.one-piece",
    })
    for page in pages:
        if page["chapitres"]["tomes"]["mangas"]["slug"] != "one-piece":
            raise RuntimeError("Manga filter integrity failure")
    bubbles = []
    ids = [p["id"] for p in pages]
    for start in range(0, len(ids), 100):
        subset = ids[start:start + 100]
        bubbles.extend(fetch("bulles", {"select": "id,id_page,x,y,w,h,statut,transcription_provenance", "id_page": "in.(" + ",".join(map(str, subset)) + ")"}))
    data = {"created_at": now(), "manga_slug": "one-piece", "pages": pages, "bubbles": bubbles}
    write_json(target, data)
    print(f"Snapshot: {len(pages)} One Piece pages, {len(bubbles)} bubbles", flush=True)
    return data


def yolo_box(box, width, height):
    try:
        values = [float(box[k]) for k in ("x", "y", "w", "h")]
    except (TypeError, KeyError, ValueError) as error:
        raise ValueError("missing or non-numeric coordinates") from error
    if not all(math.isfinite(v) for v in values) or values[2] <= 0 or values[3] <= 0:
        raise ValueError("invalid coordinates")
    x, y, w, h = values
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(width, x + w), min(height, y + h)
    if x2 <= x1 or y2 <= y1:
        raise ValueError("box outside image")
    return [(x1 + x2) / (2 * width), (y1 + y2) / (2 * height), (x2 - x1) / width, (y2 - y1) / height], [x1, y1, x2, y2], values != [x1, y1, x2 - x1, y2 - y1]


def choose_splits(pages, seed=42):
    """Whole chapters are held out; duplicates across chapters share a group."""
    parent = {p["chapter_id"]: p["chapter_id"] for p in pages}

    def root(value):
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value

    by_hash = defaultdict(list)
    for p in pages:
        by_hash[p["pixel_sha256"]].append(p)
    for group in by_hash.values():
        for p in group[1:]:
            parent[root(p["chapter_id"])] = root(group[0]["chapter_id"])
    groups = defaultdict(list)
    for p in pages:
        groups[root(p["chapter_id"])].append(p)
    if len(groups) < 7:
        raise ValueError("Need at least seven independent chapter groups")
    # Randomize ties, then balance the page counts with whole groups.
    units = list(groups.values())
    random.Random(seed).shuffle(units)
    units.sort(key=len, reverse=True)
    result = {"train": [], "val": [], "test": []}
    targets = {k: len(pages) * v for k, v in {"train": .70, "val": .15, "test": .15}.items()}
    for group in units:
        name = max(targets, key=lambda k: (targets[k] - len(result[k])) / targets[k])
        result[name].extend(group)
    for a, b in (("train", "val"), ("train", "test"), ("val", "test")):
        for key in ("page_id", "chapter_id", "pixel_sha256"):
            assert not ({p[key] for p in result[a]} & {p[key] for p in result[b]}), (a, b, key)
    return result


def eligible_pages(source):
    """Pages whose boxes were all reviewed, with the reason of every rejection.

    The training views hide unreviewed bubbles one by one: on a kept page, a hidden bubble
    would become a false negative. Such a page is dropped as a whole here.
    """
    by_page = defaultdict(list)
    for bubble in source["bubbles"]:
        by_page[bubble["id_page"]].append(bubble)
    skipped, candidates = Counter(), []
    for page in source["pages"]:
        active = [b for b in by_page[page["id"]] if b["statut"] != "Rejeté"]
        if page["statut"] != "completed":
            skipped["page_not_completed"] += 1
        elif any(b["statut"] != "Validé" for b in active):
            skipped["page_has_unvalidated_bubbles"] += 1
        elif any(b.get("transcription_provenance") == "consensus_only" for b in active):
            skipped["page_has_machine_consensus_bubbles"] += 1
        else:
            candidates.append((page, active))
    return candidates, skipped


def prepare_dataset(run_dir, workers=12, seed=42):
    run_dir = Path(run_dir).resolve()
    manifest_path = run_dir / "dataset/manifest.json"
    if manifest_path.exists():
        result = json.loads(manifest_path.read_text(encoding="utf-8"))
        # Resolve on this host again, allowing a dataset to move between machines.
        config = {"path": (run_dir / "dataset").as_posix(), "train": "train.txt", "val": "val.txt", "test": "test.txt", "names": {0: "bubble"}}
        (run_dir / "dataset/data.yaml").write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")
        return result
    source = snapshot(run_dir)
    load_settings()
    candidates, skipped = eligible_pages(source)
    image_dir = run_dir / "dataset/images"
    label_dir = run_dir / "dataset/labels"
    image_dir.mkdir(parents=True, exist_ok=True)
    label_dir.mkdir(parents=True, exist_ok=True)
    r2 = create_r2_client(workers, 60) if any(p["url_image"].startswith("r2://") for p, _ in candidates) else None

    def download(item):
        page, bubbles = item
        stem = f"page_{page['id']}"
        path = image_dir / (stem + ".png")
        if not path.exists():
            reference = page["url_image"]
            if reference.startswith("r2://"):
                bucket, key = parse_r2_reference(reference, os.environ["R2_PAGES_BUCKET_NAME"])
                response = r2.get_object(Bucket=bucket, Key=key)
                with response["Body"] as stream:
                    content = stream.read()
            else:
                response = session().get(reference, timeout=60)
                response.raise_for_status()
                content = response.content
            with Image.open(io.BytesIO(content)) as raw:
                image = ImageOps.exif_transpose(raw).convert("RGB")
                image.save(path, compress_level=2)
        with Image.open(path) as raw:
            image = raw.convert("RGB")
            width, height = image.size
            pixel_hash = hashlib.sha256(f"{width}x{height}:".encode() + image.tobytes()).hexdigest()
            labels, boxes, clipped, duplicate_labels = [], [], 0, 0
            seen = set()
            for bubble in bubbles:
                yolo, xyxy, changed = yolo_box(bubble, width, height)
                label = "0 " + " ".join(f"{v:.8f}" for v in yolo)
                if label in seen:
                    duplicate_labels += 1
                    continue
                seen.add(label)
                labels.append(label)
                boxes.append({"id": bubble["id"], "xyxy": xyxy})
                clipped += int(changed)
            (label_dir / (stem + ".txt")).write_text("\n".join(labels) + ("\n" if labels else ""), encoding="utf-8")
            chapter = page["chapitres"]
            return {"page_id": page["id"], "chapter_id": page["id_chapitre"], "chapter_number": chapter["numero"], "volume_number": chapter["tomes"]["numero"], "page_number": page["numero_page"], "width": width, "height": height, "image": "images/" + path.name, "label": "labels/" + stem + ".txt", "pixel_sha256": pixel_hash, "boxes": boxes, "clipped_boxes": clipped, "duplicate_labels": duplicate_labels}

    pages, failures = [], []
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = {executor.submit(download, item): item[0]["id"] for item in candidates}
        for i, future in enumerate(as_completed(futures), 1):
            try:
                pages.append(future.result())
            except ValueError as error:
                failures.append({"page_id": futures[future], "kind": "invalid_annotation", "error": str(error)})
            except Exception as error:
                failures.append({"page_id": futures[future], "kind": "download", "error_type": type(error).__name__})
            if i % 50 == 0 or i == len(futures):
                print(f"Download {i}/{len(candidates)}, failures {len(failures)}, {time.monotonic() - started:.0f}s", flush=True)
                write_json(run_dir / "status.json", {"stage": "download", "done": i, "total": len(candidates), "updated_at": now()})
    write_json(run_dir / "data_failures.json", failures)
    if any(f["kind"] == "download" for f in failures):
        raise RuntimeError("Download failed; rerun to retry cached export, no partial dataset accepted")
    skipped["invalid_annotation_pages"] += len(failures)
    # One copy of identical pixels; differing annotations are quarantined entirely.
    hashes = defaultdict(list)
    for page in sorted(pages, key=lambda p: p["page_id"]):
        hashes[page["pixel_sha256"]].append(page)
    unique, duplicate_audit = [], []
    for group in hashes.values():
        if len(group) > 1:
            label_sets = {tuple(sorted(tuple(b["xyxy"]) for b in p["boxes"])) for p in group}
            conflict = len(label_sets) > 1
            duplicate_audit.append({"page_ids": [p["page_id"] for p in group], "annotation_conflict": conflict})
            skipped["duplicate_conflict_pages" if conflict else "exact_duplicate_pages"] += len(group) if conflict else len(group) - 1
            if conflict:
                continue
        unique.append(group[0])
    splits = choose_splits(sorted(unique, key=lambda p: p["page_id"]), seed)
    stats = {}
    for name, records in splits.items():
        records.sort(key=lambda p: p["page_id"])
        (run_dir / f"dataset/{name}.txt").write_text("\n".join("./" + p["image"] for p in records) + "\n", encoding="utf-8")
        stats[name] = {"pages": len(records), "bubbles": sum(len(p["boxes"]) for p in records), "negative_pages": sum(not p["boxes"] for p in records), "chapters": sorted({p["chapter_number"] for p in records})}
    config = {"path": (run_dir / "dataset").as_posix(), "train": "train.txt", "val": "val.txt", "test": "test.txt", "names": {0: "bubble"}}
    (run_dir / "dataset/data.yaml").write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")
    manifest = {"created_at": now(), "source_created_at": source["created_at"], "manga_slug": "one-piece", "seed": seed, "source_page_count": len(source["pages"]), "source_statuses": dict(Counter(p["statut"] for p in source["pages"])), "source_bubble_statuses": dict(Counter(b["statut"] for b in source["bubbles"])), "policy": "completed pages; all non-rejected bubbles validated, none from a machine consensus; no text filter; chapter-disjoint 70/15/15; exact pixel deduplication", "skipped": dict(skipped), "duplicate_audit": duplicate_audit, "clipped_boxes": sum(p["clipped_boxes"] for p in unique), "duplicate_labels": sum(p["duplicate_labels"] for p in unique), "split_stats": stats, "splits": splits}
    write_json(manifest_path, manifest)
    print(json.dumps(stats, ensure_ascii=True), flush=True)
    return manifest


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=12)
    args = parser.parse_args()
    prepare_dataset(args.run_dir, args.workers)
