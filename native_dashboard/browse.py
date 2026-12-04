"""Read-only fast directory browser and drop-root discovery for MATREX sources."""

from __future__ import annotations

from collections import OrderedDict
import os
from pathlib import Path
import threading
import time
from typing import Any

from trajectory_dashboard.ingest import (
    is_appledouble_name,
    is_sidecar_csv_name,
    is_virtual_clone_name,
)
from trajectory_dashboard.io import _normalize_source_pattern


DEFAULT_EXPERIMENT_VOLUME = "/Volumes/PavanKumar/Experiment Data"
_SYSTEM_VOLUMES = frozenset({
    "macintosh hd",
    "macintosh hd - data",
    "recovery",
    "preboot",
    "vm",
    "update",
    "home",
    "timemachine",
})
_BROWSE_PRUNE = frozenset({
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    "dist",
    "build",
    ".cache",
    ".Trash",
    ".Spotlight-V100",
    ".fseventsd",
})
_SUMMARY_CACHE_MAX = 512
_SUMMARY_TTL_SEC = 12.0
_SUMMARY_CACHE: "OrderedDict[str, tuple[float, int, dict[str, Any]]]" = OrderedDict()
_SUMMARY_LOCK = threading.RLock()


def discover_search_roots(*, include_volumes: bool = True) -> list[dict[str, str]]:
    """Return ordered, deduplicated browse/drop roots on this machine."""

    candidates: list[tuple[str, str]] = []
    configured = os.environ.get("TRAJ_DATA_ROOT", "").strip()
    if configured:
        exp = os.path.abspath(os.path.expanduser(configured))
        candidates.append((Path(exp).name or exp, exp))

    if os.path.isdir(DEFAULT_EXPERIMENT_VOLUME):
        candidates.append(("Experiment Data", DEFAULT_EXPERIMENT_VOLUME))

    if include_volumes and os.path.isdir("/Volumes"):
        try:
            for entry in sorted(os.scandir("/Volumes"), key=lambda e: e.name.lower()):
                if entry.name.startswith(".") or entry.name.lower() in _SYSTEM_VOLUMES:
                    continue
                if entry.is_dir():
                    exp_sub = os.path.join(entry.path, "Experiment Data")
                    if os.path.isdir(exp_sub):
                        candidates.append((f"{entry.name} / Experiment Data", exp_sub))
                    candidates.append((entry.name, entry.path))
        except OSError:
            pass

    cwd = os.path.abspath(os.getcwd())
    candidates.append(("Workspace", cwd))
    parent = os.path.dirname(cwd)
    if parent and parent != cwd:
        candidates.append((Path(parent).name or parent, parent))
    home = str(Path.home())
    if os.path.isdir(home):
        candidates.append(("Home", home))

    seen_real: set[str] = set()
    roots: list[dict[str, str]] = []
    for label, raw_path in candidates:
        if not os.path.isdir(raw_path):
            continue
        try:
            real = os.path.realpath(raw_path)
        except OSError:
            continue
        if real in seen_real:
            continue
        seen_real.add(real)
        roots.append({"label": label, "path": raw_path})
    return roots


def drop_search_roots() -> list[str]:
    """Return directory paths searched by `/api/resolve-drop`."""

    cwd = os.path.abspath(os.getcwd())
    ordered: list[str] = []
    configured = os.environ.get("TRAJ_DATA_ROOT", "").strip()
    if configured:
        ordered.append(os.path.abspath(os.path.expanduser(configured)))
    ordered.extend([cwd, os.path.dirname(cwd), os.path.dirname(os.path.dirname(cwd))])
    if os.path.isdir(DEFAULT_EXPERIMENT_VOLUME):
        ordered.append(DEFAULT_EXPERIMENT_VOLUME)
    if os.path.isdir("/Volumes"):
        try:
            for entry in sorted(os.scandir("/Volumes"), key=lambda e: e.name.lower()):
                if entry.name.startswith(".") or entry.name.lower() in _SYSTEM_VOLUMES:
                    continue
                if entry.is_dir():
                    ordered.append(entry.path)
        except OSError:
            pass
    deduped: list[str] = []
    seen: set[str] = set()
    for root in ordered:
        if not root or not os.path.isdir(root):
            continue
        real = os.path.realpath(root)
        if real not in seen:
            seen.add(real)
            deduped.append(root)
    return deduped


def _infer_rig_hint(path_text: str, sample_names: list[str]) -> str:
    joined = (path_text + " " + " ".join(sample_names[:16])).lower()
    if any(tok in joined for tok in ("migration", "milkyway", "dhhm", "agl", "flight", "rekkefly")):
        return "Flight"
    if any(tok in joined for tok in ("navrug", "homing", "tvm")):
        return "Homing"
    if "optomotor" in joined:
        return "Optomotor"
    if any(tok in joined for tok in ("choice", "bifurcation", "bilateral", "landscape")):
        return "Choice"
    if any(tok in joined for tok in ("rundata", "flies", "mormon", "hejjetrac", "walking")):
        return "Walking"
    return ""


def _is_trajectory_csv_filename(name: str) -> bool:
    lname = name.lower()
    if not lname.endswith((".csv", ".csv.gz")):
        return False
    if is_appledouble_name(name) or is_sidecar_csv_name(name) or is_virtual_clone_name(name):
        return False
    return True


def _quick_dir_summary(dirpath: str, *, deadline: float | None = None, max_subdirs: int = 48) -> dict[str, Any]:
    """Bounded shallow scan (<15 ms) returning CSV/JSON counts, byte size, and rigHint."""

    now = time.monotonic()
    try:
        mtime_ns = os.stat(dirpath).st_mtime_ns
    except OSError:
        return {"csvCount": 0, "jsonCount": 0, "sizeBytes": 0, "rigHint": ""}

    with _SUMMARY_LOCK:
        cached = _SUMMARY_CACHE.get(dirpath)
        if cached and cached[1] == mtime_ns and (now - cached[0]) < _SUMMARY_TTL_SEC:
            _SUMMARY_CACHE.move_to_end(dirpath)
            return dict(cached[2])

    csv_count = 0
    json_count = 0
    size_bytes = 0
    sample_names: list[str] = []
    child_dirs: list[str] = []

    try:
        with os.scandir(dirpath) as it:
            for idx, entry in enumerate(it):
                if idx > 600 or (deadline is not None and time.perf_counter() > deadline):
                    break
                name = entry.name
                if name.startswith(".") or is_appledouble_name(name) or name in _BROWSE_PRUNE:
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if len(child_dirs) < max_subdirs:
                            child_dirs.append(entry.path)
                        if len(sample_names) < 16:
                            sample_names.append(name)
                    elif entry.is_file(follow_symlinks=False):
                        if _is_trajectory_csv_filename(name):
                            csv_count += 1
                            try:
                                size_bytes += entry.stat(follow_symlinks=False).st_size
                            except OSError:
                                pass
                            if len(sample_names) < 16:
                                sample_names.append(name)
                        elif name.lower().endswith(".json"):
                            json_count += 1
                except OSError:
                    continue
    except OSError:
        pass

    # If no direct CSVs sit in dirpath, inspect one level of session subdirectories
    # (plus RunData/0120 style 2-level nesting if fast) within deadline.
    if csv_count == 0 and child_dirs:
        grandchild_dirs: list[str] = []
        for sub in child_dirs:
            if deadline is not None and time.perf_counter() > deadline:
                break
            try:
                with os.scandir(sub) as sub_it:
                    for s_idx, s_entry in enumerate(sub_it):
                        if s_idx > 160 or (deadline is not None and (s_idx & 15) == 0 and time.perf_counter() > deadline):
                            break
                        sname = s_entry.name
                        if sname.startswith(".") or is_appledouble_name(sname) or sname in _BROWSE_PRUNE:
                            continue
                        if s_entry.is_file(follow_symlinks=False):
                            if _is_trajectory_csv_filename(sname):
                                csv_count += 1
                                try:
                                    size_bytes += s_entry.stat(follow_symlinks=False).st_size
                                except OSError:
                                    pass
                                if len(sample_names) < 16:
                                    sample_names.append(sname)
                            elif sname.lower().endswith(".json"):
                                json_count += 1
                        elif s_entry.is_dir(follow_symlinks=False) and len(grandchild_dirs) < 32:
                            grandchild_dirs.append(s_entry.path)
            except OSError:
                continue

        if csv_count == 0 and grandchild_dirs:
            for gsub in grandchild_dirs:
                if deadline is not None and time.perf_counter() > deadline:
                    break
                try:
                    with os.scandir(gsub) as g_it:
                        for g_idx, g_entry in enumerate(g_it):
                            if g_idx > 120 or (deadline is not None and (g_idx & 15) == 0 and time.perf_counter() > deadline):
                                break
                            gname = g_entry.name
                            if gname.startswith(".") or is_appledouble_name(gname):
                                continue
                            if g_entry.is_file(follow_symlinks=False) and _is_trajectory_csv_filename(gname):
                                csv_count += 1
                                try:
                                    size_bytes += g_entry.stat(follow_symlinks=False).st_size
                                except OSError:
                                    pass
                                if len(sample_names) < 16:
                                    sample_names.append(gname)
                except OSError:
                    continue

    summary = {
        "csvCount": csv_count,
        "jsonCount": json_count,
        "sizeBytes": size_bytes,
        "rigHint": _infer_rig_hint(dirpath, sample_names),
    }
    with _SUMMARY_LOCK:
        _SUMMARY_CACHE[dirpath] = (now, mtime_ns, summary)
        _SUMMARY_CACHE.move_to_end(dirpath)
        while len(_SUMMARY_CACHE) > _SUMMARY_CACHE_MAX:
            _SUMMARY_CACHE.popitem(last=False)
    return dict(summary)


def browse_directory(raw_path: str | None = None, *, demo_dir: Path | None = None) -> tuple[dict[str, Any], int]:
    """Build the `/api/browse` JSON payload in <80ms (strictly read-only)."""

    t_start = time.perf_counter()
    roots = discover_search_roots(include_volumes=True)
    requested = str(raw_path or "").strip()

    if requested == "daarideepa:demo" and demo_dir is not None and demo_dir.is_dir():
        target_path = str(demo_dir)
    elif requested:
        normalized = _normalize_source_pattern(requested)
        # If the current source is a file or glob, open its parent directory in the browser.
        if normalized and os.path.isfile(normalized):
            target_path = os.path.dirname(os.path.abspath(normalized))
        elif normalized and ("*" in normalized or "?" in normalized):
            prefix = normalized.split("*", 1)[0].split("?", 1)[0]
            cand = prefix if os.path.isdir(prefix) else os.path.dirname(prefix)
            target_path = os.path.abspath(cand) if cand and os.path.isdir(cand) else ""
        else:
            target_path = os.path.abspath(normalized) if normalized else ""
    else:
        target_path = roots[0]["path"] if roots else os.path.abspath(os.getcwd())

    if not target_path or not os.path.exists(target_path):
        return {"ok": False, "error": f"Directory does not exist: {requested or target_path}", "roots": roots}, 404
    if not os.path.isdir(target_path):
        return {"ok": False, "error": f"Path is not a directory: {target_path}", "roots": roots}, 400

    parent_raw = os.path.dirname(target_path.rstrip(os.sep))
    parent = parent_raw if parent_raw and parent_raw != target_path and os.path.isdir(parent_raw) else None

    entries_deadline = t_start + 0.055
    dir_entries: list[os.DirEntry[str]] = []
    file_entries: list[os.DirEntry[str]] = []
    try:
        with os.scandir(target_path) as it:
            for entry in it:
                name = entry.name
                if name.startswith(".") or is_appledouble_name(name) or name in _BROWSE_PRUNE:
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        dir_entries.append(entry)
                    elif entry.is_file(follow_symlinks=False) and _is_trajectory_csv_filename(name):
                        file_entries.append(entry)
                except OSError:
                    continue
    except PermissionError:
        return {"ok": False, "error": f"Permission denied: {target_path}", "roots": roots}, 403
    except OSError as exc:
        return {"ok": False, "error": f"Cannot read directory: {exc}", "roots": roots}, 400

    dir_entries.sort(key=lambda e: e.name.lower())
    file_entries.sort(key=lambda e: e.name.lower())

    entries: list[dict[str, Any]] = []
    for d_entry in dir_entries[:200]:
        if time.perf_counter() < entries_deadline:
            info = _quick_dir_summary(d_entry.path, deadline=entries_deadline, max_subdirs=24)
        else:
            info = {"csvCount": 0, "jsonCount": 0, "sizeBytes": 0, "rigHint": _infer_rig_hint(d_entry.path, [])}
        entries.append({
            "name": d_entry.name,
            "path": d_entry.path,
            "isDir": True,
            "csvCount": info["csvCount"],
            "jsonCount": info["jsonCount"],
            "sizeBytes": info["sizeBytes"],
            "rigHint": info["rigHint"],
        })

    for f_entry in file_entries[:200]:
        try:
            fsize = f_entry.stat(follow_symlinks=False).st_size
        except OSError:
            fsize = 0
        entries.append({
            "name": f_entry.name,
            "path": f_entry.path,
            "isDir": False,
            "csvCount": 1,
            "jsonCount": 0,
            "sizeBytes": fsize,
            "rigHint": _infer_rig_hint(target_path, [f_entry.name]),
        })

    siblings: list[dict[str, Any]] = []
    sib_deadline = t_start + 0.075
    if parent:
        try:
            sib_dirs = []
            with os.scandir(parent) as p_it:
                for p_entry in p_it:
                    pname = p_entry.name
                    if pname.startswith(".") or is_appledouble_name(pname) or pname in _BROWSE_PRUNE:
                        continue
                    try:
                        if p_entry.is_dir(follow_symlinks=False):
                            sib_dirs.append(p_entry)
                    except OSError:
                        continue
            sib_dirs.sort(key=lambda e: e.name.lower())
            # Only compute sibling CSV counts when there are >1 siblings (session/day stepper).
            compute_sib_counts = len(sib_dirs) > 1
            for s_entry in sib_dirs[:150]:
                if compute_sib_counts and time.perf_counter() < sib_deadline:
                    s_info = _quick_dir_summary(s_entry.path, deadline=sib_deadline, max_subdirs=6)
                    s_csv = s_info["csvCount"]
                else:
                    s_csv = 0
                siblings.append({
                    "name": s_entry.name,
                    "path": s_entry.path,
                    "csvCount": s_csv,
                })
        except OSError:
            siblings = []

    return {
        "ok": True,
        "path": target_path,
        "parent": parent,
        "roots": roots,
        "siblings": siblings,
        "entries": entries,
    }, 200
