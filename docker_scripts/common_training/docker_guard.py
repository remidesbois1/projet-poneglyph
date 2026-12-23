#!/usr/bin/env python3
"""Build, check and push a training image that holds neither pages nor secrets.

    python docker_scripts/common_training/docker_guard.py --dockerfile D --context C --tag NAME [--push]

The build context is resolved with the .dockerignore rules, so a forbidden file stops the
command before `docker build`. The built image is listed too, before any push.
"""

from __future__ import annotations

import argparse
import itertools
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common_training.artifacts import source_revision  # noqa: E402
from common_training.publish_guard import IMAGE_SUFFIXES, contains_secret, secret_name  # noqa: E402

DATA_FOLDER = re.compile(r"^(datasets?|.+_dataset|crops|runs|hf-cache|outputs?(_.+)?|experiments)$", re.IGNORECASE)
DATA_FILE = re.compile(r"\.(jsonl|csv|parquet|cbz|cbr|zip|tar|t?gz|7z|log|pt|pth|onnx|safetensors)$", re.IGNORECASE)
IMAGE_ROOTS = ("/app", "/workspace", "/data", "/root")


def forbidden(name: str) -> str | None:
    """Why a file name must not enter an image, or None."""
    path = PurePosixPath(name)
    if secret_name(path.name):
        return "environment or credential file"
    if path.suffix.lower() in IMAGE_SUFFIXES:
        return "image file"
    if any(DATA_FOLDER.match(part) for part in path.parts[:-1]):
        return "dataset or run folder"
    if DATA_FILE.search(path.name):
        return "data, archive, log or weights"
    return None


def _pattern(rule: str) -> re.Pattern:
    regex, index = "", 0
    rule = rule.strip("/")
    while index < len(rule):
        if rule.startswith("**/", index):
            regex, index = regex + "(?:.*/)?", index + 3
        elif rule.startswith("**", index):
            regex, index = regex + ".*", index + 2
        elif rule[index] == "*":
            regex, index = regex + "[^/]*", index + 1
        elif rule[index] == "?":
            regex, index = regex + "[^/]", index + 1
        else:
            regex, index = regex + re.escape(rule[index]), index + 1
    # A rule also applies to everything below the directory it names.
    return re.compile(f"{regex}(?:/.*)?", re.DOTALL)


class Rule(NamedTuple):
    """`literal` is the leading part of the path without any wildcard."""

    include: bool
    pattern: re.Pattern
    literal: str


def make_rule(text: str) -> Rule:
    include = text.startswith("!")
    path = re.sub(r"^\./|^\.$", "", text.lstrip("!")).strip("/")
    literal = "/".join(itertools.takewhile(lambda part: not re.search(r"[*?]", part), path.split("/"))) if path else ""
    return Rule(include, _pattern(path) if path else re.compile(".*", re.DOTALL), literal)


def ignore_rules(dockerfile: Path, context: Path) -> list[Rule]:
    """BuildKit reads `<Dockerfile>.dockerignore` first, then `.dockerignore` of the context."""
    for path in (dockerfile.with_name(dockerfile.name + ".dockerignore"), context / ".dockerignore"):
        if path.is_file():
            lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines()]
            return [make_rule(line) for line in lines if line and not line.startswith("#")]
    return []


def is_ignored(name: str, rules: list[Rule]) -> bool:
    """The last matching rule wins."""
    ignored = False
    for rule in rules:
        if rule.pattern.fullmatch(name):
            ignored = not rule.include
    return ignored


def is_pruned(name: str, rules: list[Rule]) -> bool:
    """An ignored folder can be skipped unless an exception may bring a child back."""
    reachable = any(
        rule.include and (f"{rule.literal}/".startswith(f"{name}/") or f"{name}/".startswith(f"{rule.literal}/" if rule.literal else ""))
        for rule in rules
    )
    return is_ignored(name, rules) and not reachable


def copied_sources(dockerfile: Path) -> list[Rule]:
    text = re.sub(r"\\\r?\n", " ", dockerfile.read_text(encoding="utf-8"))
    sources = []
    for arguments in re.findall(r"^\s*(?:COPY|ADD)\s+(.+)$", text, re.MULTILINE | re.IGNORECASE):
        tokens = [token for token in arguments.split() if not token.startswith("--")]
        if "--from=" not in arguments:
            sources += [make_rule(source) for source in tokens[:-1]]
    return sources


def check_context(dockerfile: Path, context: Path) -> list[str]:
    """List the files the image would receive; raise when one is private."""
    rules, sources = ignore_rules(dockerfile, context), copied_sources(dockerfile)
    # Only walk towards the literal part of the COPY sources: the repository holds huge datasets.
    roots = [source.literal for source in sources]
    files, problems = [], []
    for folder, directories, names in os.walk(context):
        relative = Path(folder).relative_to(context).as_posix()
        prefix = "" if relative == "." else f"{relative}/"
        directories[:] = [
            name for name in directories
            if name not in {".git", "node_modules", ".venv"} and not is_pruned(prefix + name, rules)
            and any(f"{root}/".startswith(f"{prefix}{name}/") or f"{prefix}{name}/".startswith(f"{root}/" if root else "") for root in roots)
        ]
        for name in names:
            path = prefix + name
            if is_ignored(path, rules) or not any(source.pattern.fullmatch(path) for source in sources):
                continue
            files.append(path)
            reason = forbidden(path) or ("contains a secret" if contains_secret(Path(folder, name)) else None)
            if reason:
                problems.append(f"{path}: {reason}")
    if problems:
        raise SystemExit("Refused, these files would enter the image:\n- " + "\n- ".join(problems[:50]))
    return files


def check_image(tag: str) -> None:
    command = "for d in " + " ".join(IMAGE_ROOTS) + "; do [ -d $d ] && find $d -type f; done; true"
    listing = subprocess.run(
        ["docker", "run", "--rm", "--network", "none", "--entrypoint", "sh", tag, "-c", command],
        check=True, capture_output=True, text=True, encoding="utf-8",
    ).stdout.splitlines()
    problems = [f"{name}: {reason}" for name in listing if (reason := forbidden(name))]
    if problems:
        raise SystemExit(f"Refused, {tag} contains:\n- " + "\n- ".join(problems[:50]))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dockerfile", type=Path, required=True)
    parser.add_argument("--context", type=Path, required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--push", action="store_true")
    args = parser.parse_args()
    dockerfile, context = args.dockerfile.resolve(), args.context.resolve()
    print(f"{len(check_context(dockerfile, context))} files checked in the build context.", flush=True)
    subprocess.run(
        ["docker", "build", "-f", str(dockerfile), "-t", args.tag,
         "--build-arg", f"PONEGLYPH_GIT_SHA={source_revision()}", str(context)],
        check=True,
    )
    check_image(args.tag)
    if args.push:
        subprocess.run(["docker", "push", args.tag], check=True)
        print("Docker Hub repositories are public by default: check the visibility.", flush=True)


if __name__ == "__main__":
    main()
