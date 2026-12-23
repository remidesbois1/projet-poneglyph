"""Decide what may leave the machine: model files and aggregates, never pages, crops or texts.

Manga pages, bubble crops and transcriptions belong to their rights holders, and the site
protects them. Publishing scripts upload an explicit list of files through `publish_folder`,
which refuses images, per-sample reports and anything that looks like a secret.
"""

from __future__ import annotations

import csv
import json
import re
from fnmatch import fnmatch
from pathlib import Path

# Everything a Transformers or ONNX model folder needs, plus its documentation.
MODEL_FILES = (
    "README.md", "LICENSE*", "NOTICE*", "THIRD_PARTY_NOTICES.md", ".gitattributes",
    "*.safetensors", "*.safetensors.index.json", "*.onnx", "*.onnx.data",
    "config.json", "generation_config.json", "processor_config.json", "preprocessor_config.json",
    "video_preprocessor_config.json", "tokenizer.json", "tokenizer_config.json", "tokenizer.model",
    "special_tokens_map.json", "added_tokens.json", "vocab.json", "merges.txt", "chat_template.jinja",
)
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".bmp", ".tif", ".tiff"}
# Per-sample fields that carry corpus content or point to it.
PRIVATE_KEYS = {
    "samples", "results", "top_20_worst_errors", "examples", "rows", "gt_items", "pred_items", "gt_text", "pred_text",
    "reference", "prediction", "raw_prediction", "strict_prediction", "transcription", "texte_propose",
    "assistant_text", "source_page_url", "url_image", "image_file", "per_sample",
}
SECRET = re.compile(
    rb"hf_[A-Za-z0-9]{30,}|rpa_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|\bsk-[A-Za-z0-9_-]{20,}"
    rb"|\bsb_secret_[A-Za-z0-9_-]{16,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY"
    rb"|eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}"
)
SECRET_NAMES = (".env", ".env.*", "*.pem", "*.key", "*credentials*", "id_rsa*", ".netrc", "kaggle.json")
SAFE_ENV_NAMES = (".env.example", ".env.template")
_BINARY_SUFFIXES = {".safetensors", ".onnx", ".data", ".pt", ".pth", ".bin", ".model"}


class PublicationRefused(RuntimeError):
    """The content must be fixed before publishing; there is no override flag."""


def secret_name(name: str) -> bool:
    name = name.lower()
    return any(fnmatch(name, pattern) for pattern in SECRET_NAMES) and name not in SAFE_ENV_NAMES


def contains_secret(path: Path) -> bool:
    if path.suffix.lower() in _BINARY_SUFFIXES | IMAGE_SUFFIXES:
        return False
    with path.open("rb") as stream:
        tail = b""
        while block := stream.read(1 << 20):
            if SECRET.search(tail + block):
                return True
            tail = block[-4096:]
    return False


def public_report(value):
    """Copy a benchmark report without its per-sample content; aggregates stay."""
    if isinstance(value, dict):
        return {key: public_report(item) for key, item in value.items() if key not in PRIVATE_KEYS}
    if isinstance(value, list):
        return [public_report(item) for item in value]
    return value


def write_public_report(source: Path, destination: Path) -> Path:
    report = public_report(json.loads(Path(source).read_text(encoding="utf-8")))
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return destination


def _private_key(value) -> str | None:
    if isinstance(value, dict):
        for key, item in value.items():
            if key in PRIVATE_KEYS:
                return key
            if found := _private_key(item):
                return found
    elif isinstance(value, list):
        for item in value:
            if found := _private_key(item):
                return found
    return None


def refusal(path: Path, name: str, plots: tuple[str, ...] = ()) -> str | None:
    """Why this file cannot be published, or None."""
    suffix = path.suffix.lower()
    if secret_name(path.name):
        return "environment or credential file"
    if suffix in IMAGE_SUFFIXES and name not in plots:
        return "image (pages and crops are private; list aggregate charts in `plots`)"
    if contains_secret(path):
        return "contains a secret"
    if suffix == ".json" and not fnmatch(path.name, "tokenizer*.json") and path.name != "vocab.json":
        if key := _private_key(json.loads(path.read_text(encoding="utf-8"))):
            return f"per-sample content in `{key}` (use write_public_report)"
    if suffix == ".jsonl":
        return "per-sample records"
    if suffix == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            columns = {column.strip().lower() for column in next(csv.reader(stream), [])}
        if columns & PRIVATE_KEYS:
            return "per-sample content"
    return None


def select_files(folder: Path, extra: tuple[str, ...] = (), plots: tuple[str, ...] = ()) -> list[str]:
    """Relative names to upload. Unlisted files are skipped, listed but private ones refused."""
    folder = Path(folder)
    names = sorted(path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file())
    # A bare pattern only covers the root: subfolders must be named explicitly.
    allowed = [
        name for name in names
        if ("/" not in name and any(fnmatch(name, pattern) for pattern in MODEL_FILES))
        or name in plots
        or any(name.count("/") == pattern.count("/") and fnmatch(name, pattern) for pattern in extra)
    ]
    problems = [f"{name}: {reason}" for name in allowed if (reason := refusal(folder / name, name, plots))]
    if problems:
        raise PublicationRefused("Publication refused:\n- " + "\n- ".join(problems))
    skipped = sorted(set(names) - set(allowed))
    if skipped:
        print(f"Kept local, not published ({len(skipped)}): {', '.join(skipped[:20])}", flush=True)
    if not allowed:
        raise PublicationRefused(f"Nothing publishable in {folder}")
    return allowed


def publish_folder(api, folder, repo_id: str, commit_message: str, extra=(), plots=(), **kwargs):
    """Upload the allowed files of a model folder in one commit."""
    names = select_files(Path(folder), tuple(extra), tuple(plots))
    print(f"Publishing {len(names)} files to {repo_id}: {', '.join(names)}", flush=True)
    return api.upload_folder(
        repo_id=repo_id, folder_path=str(folder), commit_message=commit_message, allow_patterns=names, **kwargs,
    )
