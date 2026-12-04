"""Local Flask server for the browser-native dashboard."""

from __future__ import annotations

import atexit
from collections import OrderedDict
import gzip
import logging
import os
from pathlib import Path
import re
import shutil
import tempfile
import threading
import time
from typing import Any
import uuid

from flask import Flask, Response, jsonify, redirect, request, send_from_directory

from trajectory_dashboard.ingest import is_appledouble_name

from .browse import browse_directory, drop_search_roots
from .dataset import DEMO_DIR, NativeDataset, NativeDatasetError, load_native_dataset
from .live import install_live_routes
from .replay import install_replay_routes


LOGGER = logging.getLogger("trajectory.native")
STATIC_DIR = Path(__file__).with_name("static")
_DROP_PRUNE = {
    ".git", "node_modules", ".venv", "venv", "__pycache__", ".next",
    "dist", "build", ".cache", "Library", ".Trash", ".Spotlight-V100", ".fseventsd",
}
_DROP_ALLOWED_SUFFIXES = (".csv", ".csv.gz", ".json")
_STAGED_DROPS_MAX = 3
_STAGED_DROPS: "OrderedDict[str, tuple[str, str]]" = OrderedDict()
_STAGED_DROPS_LOCK = threading.RLock()


def _cleanup_all_staged_drops() -> None:
    with _STAGED_DROPS_LOCK:
        for _, (stage_root, _) in list(_STAGED_DROPS.items()):
            shutil.rmtree(stage_root, ignore_errors=True)
        _STAGED_DROPS.clear()


atexit.register(_cleanup_all_staged_drops)


def _safe_drop_label(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "_", str(value or "").strip()).strip(" ._")
    return (cleaned or "dropped-data")[:80]


def _safe_relative_drop_path(raw_path: str, fallback_folder: str) -> list[str] | None:
    text = str(raw_path or "").replace("\\", "/").strip()
    if not text or not text.lower().endswith(_DROP_ALLOWED_SUFFIXES):
        return None
    parts = [part for part in text.split("/") if part not in ("", ".")]
    if not parts:
        return None
    if is_appledouble_name(parts[-1]):
        return None
    if any(part == ".." or ":" in part or "\x00" in part for part in parts):
        return None
    if len(parts) == 1:
        parts = [fallback_folder, parts[0]]
    return parts


def _resolve_drop_handle(pattern: str) -> str:
    text = str(pattern or "").strip()
    if not text.startswith("drop://"):
        return text
    token = text[len("drop://"):].split("/", 1)[0]
    with _STAGED_DROPS_LOCK:
        entry = _STAGED_DROPS.get(token)
        if not entry:
            raise NativeDatasetError(
                "That dropped session expired when the server restarted. Drop the folder or files again."
            )
        _STAGED_DROPS.move_to_end(token)
        return entry[1]


def _stage_uploaded_drop(folder_hint: str, uploads: list[Any], rel_paths: list[str]) -> tuple[str, str, int, int]:
    """Stage dropped/picked CSV + JSON files into an isolated temp directory."""

    safe_label = _safe_drop_label(folder_hint)
    stage_root = tempfile.mkdtemp(prefix="daarideepa-drop-")
    resolved_root = Path(stage_root).resolve()
    csv_count = 0
    json_count = 0
    top_folders: set[str] = set()
    try:
        for index, storage in enumerate(uploads):
            raw_path = rel_paths[index] if index < len(rel_paths) and rel_paths[index] else (storage.filename or "")
            parts = _safe_relative_drop_path(raw_path, safe_label)
            if not parts:
                continue
            target = (resolved_root.joinpath(*parts)).resolve()
            if os.path.commonpath((str(resolved_root), str(target))) != str(resolved_root):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            storage.save(str(target))
            top_folders.add(parts[0])
            lower = parts[-1].lower()
            if lower.endswith((".csv", ".csv.gz")):
                csv_count += 1
            elif lower.endswith(".json"):
                json_count += 1
        if csv_count == 0:
            raise NativeDatasetError("No .csv or .csv.gz files were found in the dropped items.")
        load_dir = str(resolved_root / next(iter(top_folders))) if len(top_folders) == 1 else str(resolved_root)
        label = next(iter(top_folders)) if len(top_folders) == 1 else safe_label
        token = uuid.uuid4().hex[:10]
        handle = f"drop://{token}/{label}"
        with _STAGED_DROPS_LOCK:
            _STAGED_DROPS[token] = (stage_root, load_dir)
            while len(_STAGED_DROPS) > _STAGED_DROPS_MAX:
                _, (old_root, _) = _STAGED_DROPS.popitem(last=False)
                shutil.rmtree(old_root, ignore_errors=True)
        return handle, load_dir, csv_count, json_count
    except Exception:
        shutil.rmtree(stage_root, ignore_errors=True)
        raise


def _drop_search_roots() -> list[str]:
    return drop_search_roots()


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
        if is_appledouble_name(parts[-1]):
            continue
        manifest["/".join(parts)] = int(raw_size) if raw_size is not None else None
    return manifest


def _candidate_manifest(folder: str) -> dict[str, int]:
    root = Path(folder)
    paths = [*root.rglob("*.csv"), *root.rglob("*.csv.gz")]
    return {
        path.relative_to(root).as_posix(): path.stat().st_size
        for path in sorted(set(paths))
        if not is_appledouble_name(path.name) and path.is_file()
    }


def _resolve_dropped_folder(folder: str, files: list[Any]) -> str | None:
    """Resolve a dropped folder by its complete relative CSV manifest (ignoring ``._*``)."""

    folder = os.path.basename(str(folder or "").strip())
    expected = _normalise_drop_manifest(folder, files)
    if not folder or not expected:
        return None
    visited = 0
    matches: list[str] = []
    for root in _drop_search_roots():
        root_depth = root.rstrip(os.sep).count(os.sep)
        for dirpath, dirnames, _ in os.walk(root):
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
            if os.path.basename(dirpath) != folder:
                continue
            actual = _candidate_manifest(dirpath)
            if set(actual) != set(expected):
                continue
            if any(size is not None and actual[path] != size
                   for path, size in expected.items()):
                continue
            resolved = os.path.realpath(dirpath)
            if resolved not in matches:
                matches.append(resolved)
    if len(matches) != 1:
        return None
    resolved = matches[0]
    return (
        os.path.relpath(resolved, os.getcwd())
        if resolved.startswith(os.path.realpath(os.getcwd()) + os.sep)
        else resolved
    )


def _is_loopback_request() -> bool:
    addr = request.remote_addr or ""
    return addr in {"127.0.0.1", "::1", ""}


def _binary_response(dataset_or_payload: NativeDataset | bytes) -> Response:
    """Serve raw uncompressed bytes on loopback/`?raw=1`, or cached gzip on remote links."""

    raw_only = _is_loopback_request() or request.args.get("raw") == "1"
    accepts_gzip = (not raw_only) and (
        "gzip" in request.headers.get("Accept-Encoding", "")
    )
    if isinstance(dataset_or_payload, NativeDataset):
        body = dataset_or_payload.binary_gzip if accepts_gzip else dataset_or_payload.binary
    else:
        body = gzip.compress(dataset_or_payload, compresslevel=3) if accepts_gzip else dataset_or_payload

    response = Response(body, mimetype="application/vnd.trajectory-dashboard")
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    if accepts_gzip:
        response.headers["Content-Encoding"] = "gzip"
        response.headers["Vary"] = "Accept-Encoding"
    return response


def create_native_app(
    default_source: str = "",
    *,
    telemetry: str = "",
    telemetry_topic: str = "matrex.telemetry.v2",
    live_only: bool = False,
    replay_token: str = "",
) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config["NATIVE_DEFAULT_SOURCE"] = str(default_source or "")

    @app.after_request
    def browser_headers(response):
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("Cross-Origin-Embedder-Policy", "require-corp")
        return response

    @app.get("/")
    def index():
        if app.config.get("LIVE_ONLY"):
            return redirect("/live/")
        return send_from_directory(STATIC_DIR, "index.html")

    @app.get("/native-config.json")
    def config():
        return jsonify({"defaultSource": app.config["NATIVE_DEFAULT_SOURCE"]})

    @app.get("/static/<path:filename>")
    def static_file(filename: str):
        return send_from_directory(STATIC_DIR, filename)

    @app.get("/api/browse")
    def api_browse():
        payload, status = browse_directory(
            request.args.get("path"), demo_dir=DEMO_DIR
        )
        response = jsonify(payload)
        response.headers["Cache-Control"] = "no-store"
        return response, status

    @app.post("/api/load")
    def api_load():
        payload = request.get_json(silent=True) or {}
        raw_pattern = str(payload.get("source") or "").strip()
        started = time.perf_counter()
        try:
            pattern = _resolve_drop_handle(raw_pattern)
            dataset = load_native_dataset(pattern)
        except NativeDatasetError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            LOGGER.exception("native.load_failed source=%r", raw_pattern)
            return jsonify({"error": f"Loading failed: {exc}"}), 500
        LOGGER.info(
            "native.load_ready source=%r rows=%d bytes=%d seconds=%.3f",
            raw_pattern,
            dataset.header["counts"]["retainedRows"],
            len(dataset.binary),
            time.perf_counter() - started,
        )
        response = _binary_response(dataset)
        response.headers["X-Dataset-Id"] = dataset.dataset_id
        return response

    @app.post("/api/load-files")
    def api_load_files():
        uploads = request.files.getlist("files")
        rel_paths = request.form.getlist("paths")
        folder_hint = str(request.form.get("folder") or "").strip()
        started = time.perf_counter()
        if not uploads:
            return jsonify({"error": "No files were received from that drop."}), 400
        try:
            handle, load_dir, csv_count, json_count = _stage_uploaded_drop(
                folder_hint, uploads, rel_paths
            )
            dataset = load_native_dataset(load_dir)
        except NativeDatasetError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            LOGGER.exception("native.load_files_failed folder=%r", folder_hint)
            return jsonify({"error": f"Loading dropped files failed: {exc}"}), 500
        LOGGER.info(
            "native.load_files_ready handle=%r csvs=%d jsons=%d rows=%d bytes=%d seconds=%.3f",
            handle,
            csv_count,
            json_count,
            dataset.header["counts"]["retainedRows"],
            len(dataset.binary),
            time.perf_counter() - started,
        )
        response = _binary_response(dataset)
        response.headers["X-Dataset-Id"] = dataset.dataset_id
        response.headers["X-Resolved-Source"] = handle
        response.headers["X-Source-Label"] = folder_hint or Path(load_dir).name
        return response

    @app.post("/api/resolve-drop")
    def api_resolve_drop():
        payload = request.get_json(silent=True) or {}
        pattern = _resolve_dropped_folder(
            str(payload.get("folder") or ""),
            list(payload.get("files") or []),
        )
        if not pattern:
            return jsonify({
                "error": "The dropped folder could not be located on this computer. "
                         "Set TRAJ_DATA_ROOT when the data lives outside the project tree."
            }), 404
        return jsonify({"source": pattern})

    @app.get("/api/health")
    def health():
        return jsonify({"ok": True, "renderer": "browser-native", "plotly": False})

    install_live_routes(app, STATIC_DIR, telemetry, telemetry_topic, live_only)
    install_replay_routes(app, STATIC_DIR, replay_token, _binary_response, load_native_dataset)
    return app
