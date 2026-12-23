"""Bubbles reach the line dataset with the split of their tome, from complete pages only."""

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare_line_rec_dataset as prepare

ARGS = SimpleNamespace(limit=0, status_value="Validé", supabase_page_size=10, min_text_len=1,
                       download_workers=1, request_timeout=1, bubble_crop_pad=0)


@pytest.fixture
def source(monkeypatch):
    rows = [
        {"id": name, "id_page": page, "x": x, "y": 0, "w": 10, "h": 10, "texte_propose": "Texte", "transcription_provenance": "human_confirmed",
         "pages": {"url_image": f"https://example.test/{page}"}}
        for name, page, x in (("a", 1, 0), ("b", 2, 0), ("c", 3, 0), ("outside", 1, 500))
    ]
    monkeypatch.setattr(prepare, "require_supabase_env", lambda: ("url", "key"))
    monkeypatch.setattr(prepare, "create_client", lambda *_: None)
    monkeypatch.setattr(prepare, "fetch_validated_bubbles", lambda *_: rows)
    monkeypatch.setattr(prepare, "page_tomes", lambda _: {"1": "m:1", "2": "m:2", "3": "m:3"})
    monkeypatch.setattr(prepare, "split_pages", lambda _: {"train": ["1"], "val": [], "test": ["2"]})


def test_bubbles_follow_the_split_of_their_page(source, monkeypatch):
    monkeypatch.setattr(prepare, "iter_pages", lambda pages, *_: ((page, Image.new("RGB", (50, 50))) for page in pages))
    result = [(name, entry and entry["split"], reason) for name, entry, _, reason in prepare.iter_supabase_bubbles(ARGS)]
    # Page 3 is in no split: its tome is blind.
    assert result == [("a", "train", None), ("outside", None, "invalid_bubble_crop"), ("b", "test", None)]


def test_a_missing_page_stops_the_export(source, monkeypatch):
    def fail(*_):
        raise RuntimeError("partial dataset")
        yield

    monkeypatch.setattr(prepare, "iter_pages", fail)
    with pytest.raises(RuntimeError, match="partial dataset"):
        list(prepare.iter_supabase_bubbles(ARGS))
