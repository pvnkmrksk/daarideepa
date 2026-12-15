"""Resolve browser-relative manifests only when they identify a unique source."""

import os
from pathlib import Path
from typing import Any

from .ingest import is_candidate_csv
from .io import find_csv_files


_DROP_PRUNE = {
    ".git", "node_modules", ".venv", "venv", "__pycache__", ".next",
    "dist", "build", ".cache", "Library", ".Trash", ".Spotlight-V100", ".fseventsd",
}


def _normalise_drop_manifest(folder: str, files: list[Any]) -> dict[str, int | None]:
    manifest: dict[str, int | None] = {}
    for item in files:
        raw_path = item.get("path") if isinstance(item, dict) else item
        raw_size = item.get("size") if isinstance(item, dict) else None
        path = str(raw_path or "").replace("\\", "/").lstrip("/")
        if not path.lower().endswith((".csv", ".csv.gz")):
            continue
        parts = [part for part in path.split("/") if part not in ("", ".")]
        if parts and parts[0] == folder:
            parts = parts[1:]
        if not parts or any(part == ".." for part in parts):
            continue
        if not is_candidate_csv(parts[-1]):
            continue
        manifest["/".join(parts)] = int(raw_size) if raw_size is not None else None
    return manifest


def _candidate_manifest(folder: str) -> dict[str, int]:
    root = Path(folder)
    return {
        Path(path).relative_to(root).as_posix(): os.path.getsize(path)
        for path in find_csv_files(folder) if is_candidate_csv(path)
    }


def resolve_drop(folder: str, files: list[Any], roots: list[str]) -> str | None:
    """Resolve a dropped folder by its complete relative CSV manifest (ignoring ``._*``)."""

    folder = os.path.basename(str(folder or "").strip())
    expected = _normalise_drop_manifest(folder, files)
    single_file = not folder and len(expected) == 1
    if not expected or (not folder and not single_file):
        return None
    filename = next(iter(expected))
    if single_file and ("/" in filename or expected[filename] is None):
        return None
    visited = 0
    matches: list[str] = []
    for root in roots:
        root_depth = root.rstrip(os.sep).count(os.sep)
        for dirpath, dirnames, names in os.walk(root):
            visited += 1
            if visited > 160_000:
                return None
            if dirpath.count(os.sep) - root_depth >= 8:
                dirnames[:] = []
                continue
            dirnames[:] = [
                name for name in dirnames
                if not name.startswith(".") and name not in _DROP_PRUNE
            ]
            if single_file:
                if filename in names:
                    candidate = os.path.join(dirpath, filename)
                    try:
                        if os.path.getsize(candidate) == expected[filename]:
                            resolved = os.path.realpath(candidate)
                            if resolved not in matches:
                                matches.append(resolved)
                    except OSError:
                        pass
                continue
            if os.path.basename(dirpath) != folder:
                continue
            try:
                actual = _candidate_manifest(dirpath)
            except OSError:
                continue
            if set(actual) != set(expected):
                continue
            if any(size is not None and actual[path] != size
                   for path, size in expected.items()):
                continue
            resolved = os.path.realpath(dirpath)
            if resolved not in matches:
                matches.append(resolved)
        # A configured experiment root is the preferred search scope.
        configured = os.getenv("TRAJ_DATA_ROOT")
        if matches and configured and os.path.abspath(root) == os.path.abspath(os.path.expanduser(configured)):
            break
    if len(matches) != 1:
        return None
    return matches[0]
