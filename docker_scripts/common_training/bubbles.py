"""Validated transcriptions shared by every OCR export."""

from __future__ import annotations

import os
from collections import Counter

# Views created by backend/sql/2026-10-24_add_ocr_batches.sql. The first one drops every
# page holding a machine-consensus transcription; the second keeps only texts a person
# confirmed or corrected.
TRAINING_VIEW = "ocr_training_bubbles"
HUMAN_VIEW = "ocr_human_ground_truth"
PAGE_COLUMNS = "pages(url_image,chapitres(tomes(numero,mangas(slug))))"


def source_view() -> str:
    human_only = os.getenv("PONEGLYPH_HUMAN_ONLY", "0").strip().lower() not in {"", "0", "false", "no", "off"}
    return HUMAN_VIEW if human_only else TRAINING_VIEW


def fetch_validated_bubbles(client, status: str = "Validé", page_size: int = 1000) -> list[dict]:
    """Read all validated bubbles, ordered by id so pagination cannot skip or repeat rows."""
    view = source_view()
    rows: list[dict] = []
    while True:
        batch = (
            client.table(view)
            .select(f'id,id_page,x,y,w,h,texte_propose,order,transcription_provenance,{PAGE_COLUMNS}')
            .eq("statut", status)
            .order("id")
            .range(len(rows), len(rows) + page_size - 1)
            .execute()
            .data
            or []
        )
        rows.extend(batch)
        if len(batch) < page_size:
            break
    if len({row["id"] for row in rows}) != len(rows):
        raise RuntimeError("The source changed during pagination; run the export again")
    machine = sum(row["transcription_provenance"] == "consensus_only" for row in rows)
    if machine:
        raise RuntimeError(f"{view} returned {machine} machine-consensus transcriptions")
    print(f"{len(rows)} validated bubbles from {view}: {provenance_counts(rows)}", flush=True)
    return rows


def provenance_counts(rows: list[dict]) -> dict[str, int]:
    """`legacy_unknown` texts predate provenance tracking: they are not proven human."""
    return dict(sorted(Counter(row["transcription_provenance"] for row in rows).items()))


def page_tomes(rows: list[dict]) -> dict[str, str]:
    """Map page id to its `manga-slug:tome-number` key."""
    tomes = {}
    for row in rows:
        tome = ((row.get("pages") or {}).get("chapitres") or {}).get("tomes") or {}
        slug = (tome.get("mangas") or {}).get("slug")
        if slug is None or tome.get("numero") is None:
            raise ValueError(f"Page {row['id_page']} has no manga or tome: it cannot be split safely")
        tomes[str(row["id_page"])] = f"{slug}:{tome['numero']}"
    return tomes
