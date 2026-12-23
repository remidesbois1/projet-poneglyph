from __future__ import annotations

import os
from typing import Any

from .artifacts import utc_now_iso


def _supabase_client():
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        return None
    try:
        from supabase import create_client
    except ImportError:
        return None
    return create_client(url, key)


def update_training_job(job_id: str | None, **fields: Any) -> bool:
    if not job_id:
        return False
    payload = {key: value for key, value in fields.items() if value is not None}
    if not payload:
        return False
    payload["updated_at"] = utc_now_iso()
    client = _supabase_client()
    if client is None:
        return False
    try:
        client.table("training_jobs").update(payload).eq("id", job_id).execute()
        return True
    except Exception as exc:
        print(f"Training job status update skipped: {exc}", flush=True)
        return False
