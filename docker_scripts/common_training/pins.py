"""Exact Hub commits of the upstream models: a base never changes between two runs.

None of these repositories ships Python code, so every loader keeps `trust_remote_code`
off. Falcon is the exception: its code is pinned in `finetune_falcon_ocr/config.py`.
"""

from __future__ import annotations

from pathlib import Path

BASE_REVISIONS = {
    "datalab-to/surya-ocr-2": "a4f629809eec889a2c4fa23e197e85b6027e4d96",
    "lightonai/LightOnOCR-2-1B-base": "c1bc8eb6625be7b34178ff53481b242f7b8ffcb8",
    "lightonai/LightOnOCR-2-1B-bbox-base": "82d708ea57f6867dbc5c183b7146287235b92fcf",
    "lightonai/LightOnOCR-3-0.8B": "36d8636925327c671bd8e479c517a004f7566bd9",
    "PaddlePaddle/PP-OCRv6_small_rec_safetensors": "fe049fb103f57443fe8840c54ed06b702f3c1de5",
    "PaddlePaddle/PP-OCRv6_medium_rec_safetensors": "024cad6a831de75c2c3c26e711ba8c4a82ccd24b",
    "Remidesbois/poneglyph-lightonocr2-1b-page-fr": "fb35b7f4f99b282d5c2867d5cf23e66df0d03925",
    "Remidesbois/poneglyph-surya-ocr2-page-fr": "671cfe63672286ccfe629079a8d57f7ed967f3d5",
}


def pinned_revision(model: str | Path, override: str | None = None) -> str | None:
    """Commit to load; None for a local folder, an error for an unknown Hub model."""
    if Path(model).exists():
        return None
    if override:
        return override
    try:
        return BASE_REVISIONS[str(model)]
    except KeyError:
        raise ValueError(f"{model} has no pinned revision: add its commit to common_training/pins.py") from None
