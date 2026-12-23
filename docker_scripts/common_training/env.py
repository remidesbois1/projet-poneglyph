from __future__ import annotations

import os
from contextlib import contextmanager
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - local dry installs may omit python-dotenv.
    load_dotenv = None


VALID_TRAINING_PROVIDERS = {"local", "runpod"}


def load_training_dotenv(script_dir: Path) -> None:
    """Load package, docker_scripts, and project .env files when available."""
    if load_dotenv is None:
        return
    script_dir = Path(script_dir)
    docker_scripts_dir = script_dir.parent
    project_root = docker_scripts_dir.parent
    load_dotenv(script_dir / ".env")
    load_dotenv(docker_scripts_dir / ".env")
    load_dotenv(project_root / ".env")


def env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() not in {"0", "false", "no", "off", ""}


def env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return int(raw)


def training_provider() -> str:
    provider = os.getenv("TRAINING_PROVIDER", "local").strip().lower()
    if provider not in VALID_TRAINING_PROVIDERS:
        allowed = ", ".join(sorted(VALID_TRAINING_PROVIDERS))
        raise ValueError(f"TRAINING_PROVIDER must be one of: {allowed}")
    return provider


def training_job_id() -> str | None:
    value = os.getenv("TRAINING_JOB_ID") or os.getenv("PONEGLYPH_TRAINING_JOB_ID")
    value = (value or "").strip()
    return value or None



SECRETS_UNUSED_IN_TRAINING = ("SUPABASE_", "R2_", "RUNPOD_API_KEY", "GEMINI_", "GOOGLE_API_KEY", "OPENAI_", "OPENROUTER_")


@contextmanager
def without_provider_keys():
    """Same isolation for a training that runs inside the pipeline process."""
    before, allowed = dict(os.environ), training_environment()
    changed = {name for name in before.keys() | allowed.keys() if before.get(name) != allowed.get(name)}

    def apply(values):
        for name in changed:
            os.environ.pop(name, None)
            if name in values:
                os.environ[name] = values[name]

    apply(allowed)
    try:
        yield
    finally:
        apply(before)


def training_environment() -> dict[str, str]:
    """Environment of a training step: database, storage, provider and Hub write keys stay in the parent.

    Only exports read the database and only the pipeline publishes, so third-party model
    code never sees these keys. HF_READ_TOKEN gives the step access to private models.
    """
    kept = {
        name: value for name, value in os.environ.items()
        if not name.startswith(SECRETS_UNUSED_IN_TRAINING) and name not in {"HF_TOKEN", "HF_READ_TOKEN"}
    }
    if read_token := os.getenv("HF_READ_TOKEN"):
        kept["HF_TOKEN"] = read_token
    return kept


def step_environment(script: str) -> dict[str, str]:
    return dict(os.environ) if script.startswith("export_") else training_environment()
