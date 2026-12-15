"""Source preflight, AppleDouble/sidecar filtering, deduplication, and path disambiguation."""

from __future__ import annotations

import codecs
import csv
from dataclasses import dataclass, field
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import struct
from typing import Callable, Iterable, Sequence


CORE_TRAJECTORY_COLUMNS = (
    "Current Time",
    "CurrentStep",
    "GameObjectPosX",
    "GameObjectPosZ",
)

_DUPLICATE_DIGEST_BYTES = 128 * 1024
_ESTIMATE_SAMPLE_BYTES = 32 * 1024
_CLONE_MARKERS = (
    "(clone)",
    "leaderlocust",
    "leadercylinder",
    "optomotordrum",
    "grating generator",
    "grating_generator",
)
_BACKUP_FOLDER_NAMES = frozenset({"backup", "backups", "archive", "archived", "old"})
_AGENT_NAME = re.compile(
    r"(?:^|[^a-z0-9])(?:(?:loco|locust|swarm|simulated)[ _-]*)?agents?"
    r"(?=$|[^a-z]|data|log|positions?|trajector)", re.I,
)


def has_trajectory_columns(columns: Sequence[str]) -> bool:
    """Some inner-sequence exports have no outer CurrentStep."""
    names = set(columns)
    if "CurrentStep" not in names and names.intersection(("stepIndex", "cumulativeStep")):
        names.add("CurrentStep")
    return set(CORE_TRAJECTORY_COLUMNS).issubset(names)


@dataclass
class SourcePreflight:
    """Classified file manifest from fast header and filename inspection."""

    discovered_files: list[str] = field(default_factory=list)
    compatible_files: list[str] = field(default_factory=list)
    unsupported_files: list[str] = field(default_factory=list)
    sidecar_files: list[str] = field(default_factory=list)
    clone_files: list[str] = field(default_factory=list)
    duplicate_files: list[str] = field(default_factory=list)
    source_keys: dict[str, str] = field(default_factory=dict)
    estimated_rows: dict[str, int] = field(default_factory=dict)


def is_appledouble_name(name_or_path: str | os.PathLike[str]) -> bool:
    """Return True for macOS exFAT AppleDouble ``._*`` or ``.DS_Store`` artifacts."""

    base = os.path.basename(str(name_or_path))
    return base.startswith("._") or base == ".DS_Store"


def read_text_safe(path: str | os.PathLike[str]) -> str | None:
    """Read UTF-8 text from a sidecar file, returning None on AppleDouble or I/O errors."""

    if is_appledouble_name(path):
        return None
    try:
        return Path(path).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None


def is_sidecar_csv_name(name_or_path: str | os.PathLike[str]) -> bool:
    """Identify known MATREX non-trajectory CSV sidecars without opening compressed streams."""

    lname = os.path.basename(str(name_or_path)).lower()
    if "simulateddata" in lname or "banddata" in lname:
        return True
    if lname.startswith("dl220thp_thermo"):
        return True
    if "_thermo" in lname and "vr" not in lname and lname.endswith(".csv"):
        return True
    return False


def is_virtual_clone_name(name_or_path: str | os.PathLike[str]) -> bool:
    """Identify Unity stimulus clone GameObject logs from filename."""

    lname = os.path.basename(str(name_or_path)).lower()
    return bool(_AGENT_NAME.search(lname)) or any(marker in lname for marker in _CLONE_MARKERS)


def is_candidate_csv(path: str) -> bool:
    """Cheap filename gate shared by browsing, drop manifests and direct loads."""
    return (str(path).lower().endswith((".csv", ".csv.gz"))
            and not is_appledouble_name(path)
            and not is_sidecar_csv_name(path)
            and not is_virtual_clone_name(path))


def is_virtual_clone_vr(value: object) -> bool:
    """Identify Unity stimulus clone GameObject logs from the CSV ``VR`` column."""

    if value is None:
        return False
    lval = str(value).strip().lower()
    if not lval:
        return False
    return bool(_AGENT_NAME.search(lval)) or any(marker in lval for marker in _CLONE_MARKERS)


def _gzip_uncompressed_size(path: str, compressed_size: int, sample_raw_len: int) -> int:
    if compressed_size < 18:
        return max(1, sample_raw_len)
    try:
        with open(path, "rb") as handle:
            handle.seek(max(0, compressed_size - 4))
            isize = struct.unpack("<I", handle.read(4))[0]
        if isize >= compressed_size:
            return int(isize)
    except (OSError, struct.error):
        pass
    # Fallback ~6x compression ratio for typical numeric/ISO trajectory CSVs.
    return max(sample_raw_len, compressed_size * 6)


def _inspect_candidate_csv(path: str) -> tuple[str, int]:
    """Classify one CSV candidate as ``('compatible'|'clone'|'unsupported', est_rows)``."""

    is_gz = path.lower().endswith(".gz")
    try:
        file_size = max(1, os.path.getsize(path))
        opener = gzip.open if is_gz else open
        with opener(path, "rb") as raw_handle:
            chunk = raw_handle.read(_ESTIMATE_SAMPLE_BYTES)
        if not chunk:
            return "unsupported", 0
        # Reject binary/AppleDouble content immediately if null bytes appear in header.
        first_nl = chunk.find(b"\n")
        header_bytes = chunk if first_nl < 0 else chunk[:first_nl]
        if b"\x00" in header_bytes:
            return "unsupported", 0
        # A bounded read may stop inside a multibyte label on the last line.
        text = codecs.getincrementaldecoder("utf-8-sig")().decode(chunk, final=False)
        reader = csv.reader(io.StringIO(text))
        columns = [col.strip() for col in next(reader, [])]
        if not has_trajectory_columns(columns):
            return "unsupported", 0
        first_row = next(reader, None)
        if first_row is not None and "VR" in columns:
            vr_idx = columns.index("VR")
            if vr_idx < len(first_row) and is_virtual_clone_vr(first_row[vr_idx]):
                return "clone", 0

        newlines = chunk.count(b"\n")
        data_lines = max(1, newlines - 1) if first_nl >= 0 else 1
        data_bytes = max(1, len(chunk) - (first_nl + 1 if first_nl >= 0 else 0))
        bytes_per_row = max(16.0, data_bytes / data_lines)
        uncompressed_bytes = (
            _gzip_uncompressed_size(path, file_size, len(chunk))
            if is_gz else file_size
        )
        body_bytes = max(0, uncompressed_bytes - (first_nl + 1 if first_nl >= 0 else 0))
        est_rows = max(1, int(round(body_bytes / bytes_per_row)))
        return "compatible", est_rows
    except (OSError, UnicodeError, csv.Error, EOFError):
        return "unsupported", 0


def sample_file_digest(path: str) -> bytes:
    """Hash file byte size plus bounded 128 KB start and 128 KB end slices."""

    size = os.path.getsize(path)
    digest = hashlib.blake2b(digest_size=16)
    digest.update(str(size).encode("ascii"))
    with open(path, "rb") as handle:
        digest.update(handle.read(_DUPLICATE_DIGEST_BYTES))
        if size > _DUPLICATE_DIGEST_BYTES:
            handle.seek(max(0, size - _DUPLICATE_DIGEST_BYTES))
            digest.update(handle.read(_DUPLICATE_DIGEST_BYTES))
    return digest.digest()


def _metadata_score(path: str) -> tuple[int, int, int]:
    folder = os.path.dirname(path)
    try:
        json_count = sum(
            name.lower().endswith(".json") and not is_appledouble_name(name)
            for name in os.listdir(folder)
        )
    except OSError:
        json_count = 0
    parts = [part for part in os.path.normpath(folder).split(os.sep) if part]
    not_backup = int(not any(part.lower() in _BACKUP_FOLDER_NAMES for part in parts))
    return json_count, not_backup, len(parts)


def deduplicate_source_files(files: Sequence[str]) -> tuple[list[str], list[str]]:
    """Drop confirmed duplicate copies while retaining metadata-rich paths.

    Candidates are grouped by ``(basename, st_size)`` and verified with a 256 KB
    start/end BLAKE2b digest. ``st_mtime_ns`` is intentionally excluded from the
    candidate key because exFAT 2-second rounding and ZIP/FAT timezone shifts
    alter modification timestamps on byte-identical copies.
    """

    groups: dict[tuple[str, int], list[str]] = {}
    for path in files:
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        groups.setdefault((os.path.basename(path), size), []).append(path)

    kept: list[str] = []
    skipped: list[str] = []
    for paths in groups.values():
        if len(paths) == 1:
            kept.append(paths[0])
            continue
        by_digest: dict[bytes, list[str]] = {}
        for path in paths:
            try:
                digest = sample_file_digest(path)
            except OSError:
                kept.append(path)
                continue
            by_digest.setdefault(digest, []).append(path)
        for copies in by_digest.values():
            preferred = max(copies, key=_metadata_score)
            kept.append(preferred)
            skipped.extend(path for path in copies if path != preferred)
    return sorted(kept), sorted(skipped)


def disambiguate_source_keys(files: Sequence[str]) -> dict[str, str]:
    """Return relative POSIX ``SourceFile`` labels for non-duplicate basename collisions."""

    if len(files) <= 1:
        return {}
    basename_counts: dict[str, int] = {}
    for path in files:
        base = os.path.basename(path)
        basename_counts[base] = basename_counts.get(base, 0) + 1
    if not any(count > 1 for count in basename_counts.values()):
        return {}
    common_root = os.path.commonpath([
        os.path.dirname(os.path.abspath(path)) for path in files
    ])
    return {
        path: Path(os.path.relpath(os.path.abspath(path), common_root)).as_posix()
        for path in files
        if basename_counts[os.path.basename(path)] > 1
    }


def preflight_csv_files(discovered_files: Sequence[str]) -> SourcePreflight:
    """Filter AppleDouble/sidecar/clone CSVs, deduplicate copies, and disambiguate names."""

    clean_discovered = [
        path for path in discovered_files
        if path.lower().endswith((".csv", ".csv.gz")) and not is_appledouble_name(path)
    ]
    result = SourcePreflight(discovered_files=clean_discovered)
    candidates: list[str] = []

    for path in clean_discovered:
        if is_sidecar_csv_name(path):
            result.sidecar_files.append(path)
            result.unsupported_files.append(path)
            continue
        if is_virtual_clone_name(path):
            result.clone_files.append(path)
            continue
        kind, est_rows = _inspect_candidate_csv(path)
        if kind == "compatible":
            candidates.append(path)
            result.estimated_rows[path] = est_rows
        elif kind == "clone":
            result.clone_files.append(path)
        else:
            result.unsupported_files.append(path)

    if candidates:
        kept, duplicate_files = deduplicate_source_files(candidates)
        result.compatible_files = kept
        result.duplicate_files = duplicate_files
        result.source_keys = disambiguate_source_keys(kept)
    return result


def discover_streaming_assets_configs(
    folders: Iterable[str],
    loads_fn: Callable[[str], object],
) -> dict[str, dict]:
    """Locate fallback scene configs in nearby Unity ``StreamingAssets`` directories."""

    checked_dirs: set[str] = set()
    streaming_dirs: list[Path] = []
    for folder in folders:
        current = Path(os.path.abspath(folder))
        for _ in range(4):
            key = str(current)
            if key not in checked_dirs:
                checked_dirs.add(key)
                direct = current / "StreamingAssets"
                if direct.is_dir():
                    streaming_dirs.append(direct)
                try:
                    for entry in os.scandir(current):
                        if entry.is_dir() and entry.name.endswith("_Data"):
                            nested = Path(entry.path) / "StreamingAssets"
                            if nested.is_dir():
                                streaming_dirs.append(nested)
                except OSError:
                    pass
            if current.parent == current:
                break
            current = current.parent

    configs: dict[str, dict] = {}
    seen_sa: set[str] = set()
    for sa_dir in streaming_dirs:
        sa_key = str(sa_dir.resolve())
        if sa_key in seen_sa:
            continue
        seen_sa.add(sa_key)
        try:
            entries = sorted(os.listdir(sa_dir))
        except OSError:
            continue
        for name in entries:
            if not name.lower().endswith(".json") or is_appledouble_name(name):
                continue
            lname = name.lower()
            if "metadata" in lname or "sequenceconfig" in lname or "system_config" in lname:
                continue
            if name in configs:
                continue
            text = read_text_safe(sa_dir / name)
            if not text:
                continue
            parsed = loads_fn(text)
            if isinstance(parsed, dict) and "objects" in parsed:
                configs[name] = parsed
    return configs
