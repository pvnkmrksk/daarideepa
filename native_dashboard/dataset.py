"""Framework-neutral binary bridge (`DDPK v2.1`) for the browser-native dashboard."""

from __future__ import annotations

from collections import OrderedDict
import concurrent.futures
from dataclasses import dataclass, field
import hashlib
import math
import os
from pathlib import Path
import threading
from typing import Any

import numpy as np
import pandas as pd

from trajectory_dashboard import io as td_io
from trajectory_dashboard.filters import (
    _rolling_time_variance_rad2,
    compute_pre_retention_kinematics,
    compute_segment_stats,
    compute_tortuosity,
    is_differential_steering_rad,
    is_rekkefly_flight_rig,
    smoothed_velocity,
    velocity_all,
)
from trajectory_dashboard.ingest import (
    deduplicate_source_files as _deduplicate_source_files,
    discover_streaming_assets_configs,
    is_appledouble_name,
    is_candidate_csv,
    preflight_csv_files,
    sample_file_digest as _sample_file_digest,
)
from trajectory_dashboard.retention import (
    allocate_file_quotas,
    compute_retained_row_dt,
    segment_boundaries_from_labels as _segment_boundaries,
    segment_endpoint_keep as _segment_endpoint_keep,
)
from trajectory_dashboard.roi import resolve_rois_with_conflicts

from .binary_format import (
    FORMAT_NAME,
    FORMAT_VERSION,
    _encode_labels,
    _finite_float,
    _histogram_payload,
    _json_safe,
    _pack_arrays,
    _range,
    compress_payload,
)
from .config_labels import (
    _config_presentation,
    _display_config,
    build_mirror_pool_mapping,
)


DEMO_SOURCE = "daarideepa:demo"
DEMO_DIR = Path(__file__).resolve().parents[1] / "examples" / "demo"
_CACHE_MAX = 2
_CACHE: "OrderedDict[str, NativeDataset]" = OrderedDict()
_CACHE_LOOKUP: dict[tuple, str] = {}
_CACHE_LOCK = threading.RLock()
LOAD_ROW_BUDGET = max(0, int(os.environ.get("TRAJ_LOAD_ROW_BUDGET", "2000000")))
LOAD_WORKERS = min(8, max(1, int(os.environ.get("TRAJ_LOAD_WORKERS", "2"))))


@dataclass
class NativeDataset:
    """Loaded native payload with lazy gzip caching and on-demand DataFrame access."""

    dataset_id: str
    pattern: str
    metadata: list[dict]
    header: dict[str, Any]
    binary: bytes
    _frame: pd.DataFrame | None = field(default=None, repr=False)
    _stats: pd.DataFrame | None = field(default=None, repr=False)
    _binary_gzip: bytes | None = field(default=None, repr=False)
    _gzip_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def frame(self) -> pd.DataFrame:
        if self._frame is None:
            frame, stats, _ = _load_reference_dataset(self.pattern)
            self._frame = frame
            if self._stats is None:
                self._stats = stats
        return self._frame

    @property
    def stats(self) -> pd.DataFrame:
        if self._stats is None:
            frame, stats, _ = _load_reference_dataset(self.pattern)
            if self._frame is None:
                self._frame = frame
            self._stats = stats
        return self._stats

    @property
    def binary_gzip(self) -> bytes:
        cached = self._binary_gzip
        if cached is not None:
            return cached
        with self._gzip_lock:
            if self._binary_gzip is None:
                self._binary_gzip = compress_payload(self.binary)
            return self._binary_gzip


class NativeDatasetError(RuntimeError):
    """Raised when a requested source cannot form a trajectory dataset."""


def _local_time_seconds(
    frame: pd.DataFrame,
    starts: np.ndarray,
    ends: np.ndarray,
) -> np.ndarray:
    time_ns = frame["Current Time"].astype("int64", copy=False).to_numpy(dtype=np.int64)
    base = np.repeat(time_ns[starts], ends - starts)
    return ((time_ns - base) / 1e9).astype(np.float32)


def _movement_heading(
    x: np.ndarray,
    z: np.ndarray,
    starts: np.ndarray,
) -> np.ndarray:
    dx = np.empty(len(x), dtype=np.float32)
    dz = np.empty(len(z), dtype=np.float32)
    dx[0] = np.nan
    dz[0] = np.nan
    if len(x) > 1:
        dx[1:] = np.diff(x)
        dz[1:] = np.diff(z)
    moving = (np.abs(dx) > 1e-12) | (np.abs(dz) > 1e-12)
    out = np.full(len(x), np.nan, dtype=np.float32)
    out[moving] = np.degrees(np.arctan2(dx[moving], dz[moving])).astype(np.float32)
    out[starts] = np.nan
    return out


def _stats_by_segment(
    stats: pd.DataFrame,
    segment_ids: list[str],
    column: str,
    default: float,
) -> np.ndarray:
    if stats is None or len(stats) == 0 or column not in stats:
        return np.full(len(segment_ids), default, dtype=np.float32)
    lookup = (
        stats.assign(seg_id=stats["seg_id"].astype(str))
        .drop_duplicates("seg_id", keep="last")
        .set_index("seg_id")[column]
    )
    values = pd.to_numeric(lookup.reindex(segment_ids), errors="coerce").to_numpy(
        dtype=np.float32
    )
    if not math.isnan(default):
        values[~np.isfinite(values)] = np.float32(default)
    return values


def _prepare_flight(
    frame: pd.DataFrame,
    stats: pd.DataFrame,
    keep: np.ndarray | None,
    metadata: dict | list[dict] | None = None,
) -> None:
    """Pack explicit MATREX flight telemetry or auto-derived Rekkefly ``SensRotYRad`` variance."""

    has_explicit = any(column in frame for column in td_io.FLIGHT_COLUMNS[:2])
    srad = None
    has_rekkefly_rad = False
    if not has_explicit and "SensRotYRad" in frame:
        srad = pd.to_numeric(frame["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
        if is_rekkefly_flight_rig(frame, srad, metadata=metadata):
            has_rekkefly_rad = True

    if not has_explicit and not has_rekkefly_rad:
        return

    seg_col = frame["_seg_id"]
    raw_seg = seg_col.cat.codes.to_numpy() if isinstance(seg_col.dtype, pd.CategoricalDtype) else seg_col.to_numpy()
    starts, ends = _segment_boundaries(raw_seg)
    seg_head_labels = seg_col.iloc[starts].astype(str).to_numpy()
    times = frame["Current Time"].to_numpy(dtype="datetime64[ns]").view("int64")
    duration = (times[ends - 1] - times[starts]) / 1e9
    span = np.zeros(len(frame), dtype=np.float64)
    if len(frame) > 1:
        span[:-1] = np.diff(times) / 1e9
    span[ends - 1] = 0.0
    # MATREX clears detector evidence after a one-second input gap.
    span[(span <= 0) | (span > 1)] = 0.0

    variance = None
    if has_explicit:
        if "flightVarianceRadiansSquared" in frame:
            variance = _finite_float(frame["flightVarianceRadiansSquared"]).copy()
            variance[(variance < 0) | ~np.isfinite(variance)] = np.nan
        if "flightDetected" in frame:
            values = frame["flightDetected"]
            if pd.api.types.is_bool_dtype(values.dtype):
                status = 1 + values.to_numpy(dtype=np.uint8)
            else:
                names = values.astype("string").str.strip().str.lower()
                status = (
                    names.map({
                        "true": 2, "false": 1, "1": 2, "0": 1, "1.0": 2, "0.0": 1,
                    })
                    .fillna(0)
                    .to_numpy(dtype=np.uint8)
                )
        else:
            threshold: float | np.ndarray = 0.01
            if "flightThresholdRadiansSquared" in frame:
                thresholds = _finite_float(frame["flightThresholdRadiansSquared"])
                threshold = np.where(np.isfinite(thresholds) & (thresholds >= 0), thresholds, 0.01)
            status = np.where(np.isfinite(variance), 1 + (variance > threshold), 0).astype(np.uint8)
    else:
        assert srad is not None
        variance = _rolling_time_variance_rad2(srad, times, starts, ends, window_sec=1.0)
        status = np.where(np.isfinite(variance), 1 + (variance > 0.01), 0).astype(np.uint8)

    observed = np.add.reduceat(span * (status != 0), starts)
    flying = np.add.reduceat(span * (status == 2), starts)
    fractions = np.divide(
        flying,
        duration,
        out=np.full(len(starts), np.nan, dtype=np.float64),
        where=(observed > 0) & (duration > 0),
    )
    stats["_flight_fraction"] = stats["seg_id"].astype(str).map(
        pd.Series(fractions, index=seg_head_labels)
    )
    frame["_flight_status"] = status
    if variance is not None:
        frame["_flight_variance"] = variance
        weights = span * np.isfinite(variance)
        if keep is not None:
            kept = np.flatnonzero(keep)
            if len(kept):
                weights[kept] = np.add.reduceat(weights, kept)
        frame["_flight_variance_seconds"] = weights.astype(np.float32)
    frame.drop(columns=list(td_io.FLIGHT_COLUMNS), errors="ignore", inplace=True)


def _suggest_spatial_units(
    x: np.ndarray,
    z: np.ndarray,
    metadata: list[dict],
    rois: dict[str, list[dict]] | None = None,
    rois_by_folder_config: dict[str, list[dict]] | None = None,
) -> dict[str, Any]:
    """Infer sensible default world-unit labels (`m` vs `cm`) per `#10`."""

    for folder in metadata or []:
        for cfg in (folder.get("configs") or {}).values():
            if not isinstance(cfg, dict):
                continue
            wupm = cfg.get("worldUnitsPerMetre")
            if wupm is not None:
                try:
                    val = float(wupm)
                    if abs(val - 1.0) < 1e-3:
                        return {"scale": 1.0, "label": "m", "auto": True}
                    if abs(val - 100.0) < 1e-2:
                        return {"scale": 1.0, "label": "cm", "auto": True}
                    if val > 0 and math.isfinite(val):
                        return {"scale": 1.0 / val, "label": "m", "auto": True}
                except (TypeError, ValueError):
                    pass
            if cfg.get("aglHeight") is not None or cfg.get("windSpeed") is not None:
                return {"scale": 1.0, "label": "m", "auto": True}

    fin_x = x[np.isfinite(x)]
    fin_z = z[np.isfinite(z)]
    roi_extent = 0.0
    for mapping in (rois or {}, rois_by_folder_config or {}):
        for target_list in mapping.values():
            for t in target_list or []:
                for coord_key in ("r", "x", "z"):
                    try:
                        v = abs(float(t.get(coord_key, 0.0)))
                        if math.isfinite(v) and v > roi_extent:
                            roi_extent = v
                    except (TypeError, ValueError):
                        pass

    max_extent = max(
        float(np.max(np.abs(fin_x))) if fin_x.size else 0.0,
        float(np.max(np.abs(fin_z))) if fin_z.size else 0.0,
        roi_extent,
    )
    if max_extent > 250.0:
        return {"scale": 1.0, "label": "m", "auto": True}
    return {"scale": 1.0, "label": "cm", "auto": True}


def _load_reference_dataset(pattern: str, *, discovered_files=None, progress=None):
    """Bounded parallel load using shared preflight, deduplication, and row quotas."""

    resolved_pattern = str(DEMO_DIR) if pattern == DEMO_SOURCE else pattern
    if discovered_files is None:
        discovered_files = td_io.find_csv_files(resolved_pattern)
    if not discovered_files:
        raise NativeDatasetError("No trajectory CSV files matched this source.")

    preflight = preflight_csv_files(discovered_files)
    files = preflight.compatible_files
    if not files:
        skipped_total = len(preflight.unsupported_files) + len(preflight.clone_files)
        raise NativeDatasetError(
            "No trajectory CSV files contain the required columns "
            f"({', '.join(td_io.REQUIRED_COLUMNS)}). "
            f"Skipped {skipped_total} unsupported CSV files."
        )

    sizes = {path: os.path.getsize(path) for path in files}
    total_bytes = sum(sizes.values())
    if progress:
        progress(0, len(files), 0, total_bytes)
    quotas = allocate_file_quotas(
        files,
        LOAD_ROW_BUDGET if LOAD_ROW_BUDGET > 0 else None,
        preflight.estimated_rows,
    )
    source_keys = preflight.source_keys

    metadata = []
    meta_by_folder: dict[str, dict] = {}
    seen = set()
    for path in files:
        folder = os.path.dirname(path)
        if folder not in seen:
            seen.add(folder)
            folder_meta = td_io.load_folder_metadata(folder)
            metadata.append(folder_meta)
            meta_by_folder[folder] = folder_meta
    if seen:
        streaming_configs = discover_streaming_assets_configs(seen, td_io.loads_tolerant)
        if streaming_configs:
            for m in metadata:
                m["streaming_configs"] = streaming_configs

    def load_one(item):
        index, path = item
        frame = td_io.load_csv_fast(path, include_numeric=False, source_key=source_keys.get(path))
        if frame is None:
            return index, path, None, None, 0

        raw_rows = len(frame)
        raw_speed = velocity_all(frame)
        speed = smoothed_velocity(frame, window=10, raw_speed=raw_speed)
        tortuosity = compute_tortuosity(frame)
        stats = compute_segment_stats(
            frame, speed=speed, tortuosity=tortuosity,
        )

        # Finalize exact circular resultants, steering variance, and empty-rig flags BEFORE retention!
        seg_col = frame["_seg_id"]
        raw_seg = (
            seg_col.cat.codes.to_numpy()
            if isinstance(seg_col.dtype, pd.CategoricalDtype)
            else seg_col.to_numpy()
        )
        starts, ends = _segment_boundaries(raw_seg)
        kin = compute_pre_retention_kinematics(frame, starts, ends)
        stats["_orientation_r"] = kin["orientation_r"]
        stats["_movement_r"] = kin["movement_r"]
        stats["_steering_var"] = kin["steering_var"]

        first_rows = frame.iloc[starts]
        unconf = (
            first_rows["_vr_unconfigured"].to_numpy(dtype=bool)
            if "_vr_unconfigured" in first_rows
            else np.zeros(len(starts), dtype=bool)
        )
        has_meta = (
            first_rows["_has_fly_metadata"].to_numpy(dtype=bool)
            if "_has_fly_metadata" in first_rows
            else np.zeros(len(starts), dtype=bool)
        )
        is_ph = (
            first_rows["_placeholder_id"].to_numpy(dtype=bool)
            if "_placeholder_id" in first_rows
            else np.zeros(len(starts), dtype=bool)
        )
        dist_vals = stats["distance_walked"].to_numpy(dtype=np.float64)
        still = (
            (dist_vals <= 1e-5)
            & (kin["sensor_span"] <= 1e-5)
            & (np.nan_to_num(kin["steering_var"], nan=0.0) <= 1e-6)
        )
        stats["_empty_rig"] = (unconf | (has_meta & is_ph & still)).astype(np.uint8)

        quota = quotas.get(path)
        frame["_smoothed_velocity"] = np.asarray(speed, dtype=np.float32)
        frame["_raw_velocity"] = np.asarray(raw_speed, dtype=np.float32)
        frame["_local_tortuosity"] = np.asarray(tortuosity, dtype=np.float32)

        keep = None
        if quota and len(frame) > quota:
            keep = _segment_endpoint_keep(raw_seg, quota)
        _prepare_flight(
            frame, stats, keep, metadata=meta_by_folder.get(os.path.dirname(path))
        )
        # Drop sensor-angle helper columns once flight & steering stats are finalized
        frame.drop(
            columns=[
                "SensPosZ", "SensRotY", "SensRotXRad", "SensRotYRad", "SensRotZRad",
                "_has_fly_metadata", "_vr_unconfigured",
            ],
            errors="ignore",
            inplace=True,
        )
        if keep is not None:
            frame = frame.loc[keep].copy()
        else:
            frame = frame.copy()
        for column in frame.select_dtypes(include=["float64"]).columns:
            frame[column] = pd.to_numeric(frame[column], downcast="float")
        return index, path, frame, stats, raw_rows

    with concurrent.futures.ThreadPoolExecutor(
        max_workers=min(LOAD_WORKERS, len(files)),
        thread_name_prefix="native-load",
    ) as pool:
        futures = [pool.submit(load_one, item) for item in enumerate(files)]
        results = []
        done_bytes = 0
        for future in concurrent.futures.as_completed(futures):
            result = future.result()
            results.append(result)
            done_bytes += sizes[result[1]]
            if progress:
                progress(len(results), len(files), done_bytes, total_bytes)
    results.sort(key=lambda item: item[0])
    frames = [item[2] for item in results if item[2] is not None]
    stat_parts = [item[3] for item in results if item[3] is not None]
    if not frames:
        raise NativeDatasetError("The matched files contained no valid trajectory rows.")

    frame = pd.concat(frames, ignore_index=True)
    seg_col_pre = frame["_seg_id"]
    raw_pre = (
        seg_col_pre.cat.codes.to_numpy()
        if isinstance(seg_col_pre.dtype, pd.CategoricalDtype)
        else seg_col_pre.to_numpy()
    )
    head_idx, _ = _segment_boundaries(raw_pre)
    old_ids = frame["_seg_id"].iloc[head_idx].astype(str).tolist()
    td_io.concatenate_restarted_trials(frame)
    new_ids = frame["_seg_id"].iloc[head_idx].astype(str).tolist()
    segment_id_map = (
        dict(zip(old_ids, new_ids)) if old_ids != new_ids else {}
    )
    frame.drop(columns=["_placeholder_id"], errors="ignore", inplace=True)
    frame = td_io.sort_frame_for_segments(frame)

    stats = pd.concat(stat_parts, ignore_index=True)
    if len(stats) and segment_id_map:
        current = stats["seg_id"].astype(str)
        stats["seg_id"] = current.map(segment_id_map).fillna(current)

    for column in (
        "ConfigFile", "SceneName", "VR", "FlyID", "Sex",
        "SessionComment", "ExperimenterName", "StepName", "LoopIndex",
        "SwapSide", "SourceFolder", "SourceFile", "_seg_id",
    ):
        if column in frame:
            frame[column] = frame[column].astype("category")

    frame.attrs["_raw_rows"] = int(sum(item[4] for item in results))
    frame.attrs["_source_bytes"] = sum(sizes[item[1]] for item in results if item[2] is not None)
    frame.attrs["_async_files"] = sum("_inner_run" in part for part in frames)
    frame.attrs["_discovered_files"] = len(preflight.discovered_files)
    frame.attrs["_duplicate_files_skipped"] = len(preflight.duplicate_files)
    frame.attrs["_unsupported_files_skipped"] = len(preflight.unsupported_files)
    frame.attrs["_sidecar_files_skipped"] = len(preflight.sidecar_files)
    frame.attrs["_clone_files_skipped"] = len(preflight.clone_files)
    frame.attrs["_frame_token"] = (
        pattern,
        tuple(
            (os.path.abspath(path), os.path.getmtime(path), os.path.getsize(path))
            for path in files
        ),
        LOAD_ROW_BUDGET,
    )
    return frame, stats, metadata


def _is_nontrivial_extra_category(key: str, labels: list[str]) -> bool:
    meaningful = [v for v in labels if v and v != "unknown"]
    if not meaningful:
        return False
    if key == "loopIndex":
        return len(meaningful) > 1 or any(v != "0" for v in meaningful)
    return True


def _build_native_dataset(
    pattern: str,
    source_signature=None,
    *,
    keep_frame: bool = True,
    discovered_files=None,
    progress=None,
) -> NativeDataset:
    frame, stats, metadata = _load_reference_dataset(
        pattern, discovered_files=discovered_files, progress=progress,
    )
    if frame is None or len(frame) == 0:
        raise NativeDatasetError("No valid trajectory rows matched this source.")
    stats = stats if stats is not None else pd.DataFrame()

    seg_text = frame["_seg_id"].astype("string")
    segment, segment_labels = pd.factorize(seg_text, sort=False)
    segment = segment.astype(np.uint32, copy=False)
    starts, ends = _segment_boundaries(segment)
    if len(starts) != len(segment_labels):
        raise NativeDatasetError(
            "Loaded segment rows are not contiguous; refusing an unsafe browser payload."
        )

    x = _finite_float(frame["GameObjectPosX"])
    z = _finite_float(frame["GameObjectPosZ"])
    local_time = _local_time_seconds(frame, starts, ends)
    wall_ns = frame["Current Time"].astype("int64", copy=False).to_numpy(dtype=np.int64)
    wall_origin = int(wall_ns.min())
    # Float64 preserves sub-millisecond precision across multi-day folder spans (>86,400s).
    replay_time = ((wall_ns - wall_origin) / 1e9).astype(np.float64)
    row_dt = compute_retained_row_dt(wall_ns, starts, ends)

    smooth_speed = _finite_float(frame["_smoothed_velocity"])
    raw_speed = _finite_float(frame["_raw_velocity"])
    movement = _movement_heading(x, z, starts)
    if "GameObjectRotY" in frame:
        orientation = _finite_float(frame["GameObjectRotY"])
        orientation = ((orientation + 180.0) % 360.0 - 180.0).astype(np.float32)
    else:
        orientation = movement.copy()
    local_tortuosity = _finite_float(frame["_local_tortuosity"])

    # Optional 3D flight altitude (GameObjectPosY) & unwrapped sensor/treadmill coordinates.
    # Require finite Y span (ymax - ymin > 1e-4) so flat eye-height walking runs do not
    # advertise 3D Altitude Z/Y coordinate space (#24 §3).
    altitude_y: np.ndarray | None = None
    if "GameObjectPosY" in frame:
        cand_y = _finite_float(frame["GameObjectPosY"])
        fin_y = cand_y[np.isfinite(cand_y)]
        if fin_y.size and float(np.max(fin_y) - np.min(fin_y)) > 1e-4:
            altitude_y = cand_y

    sens_x: np.ndarray | None = None
    sens_y: np.ndarray | None = None
    if "SensPosX" in frame and "SensPosY" in frame:
        cand_sx = _finite_float(frame["SensPosX"])
        cand_sy = _finite_float(frame["SensPosY"])
        fin_s = np.isfinite(cand_sx) & np.isfinite(cand_sy)
        if fin_s.any() and (
            float(np.max(np.abs(cand_sx[fin_s]))) > 1e-6
            or float(np.max(np.abs(cand_sy[fin_s]))) > 1e-6
        ):
            sens_x = cand_sx
            sens_y = cand_sy

    first = frame.iloc[starts]
    core_category_columns = {
        "config": "ConfigFile",
        "scene": "SceneName",
        "vr": "VR",
        "fly": "FlyID",
        "folder": "SourceFolder",
        "file": "SourceFile",
    }
    extra_category_columns = {
        "sex": "Sex",
        "comment": "SessionComment",
        "experimenter": "ExperimenterName",
        "stepName": "StepName",
        "loopIndex": "LoopIndex",
        "swapSide": "SwapSide",
    }
    category_labels: dict[str, list[str]] = {}
    category_codes: dict[str, np.ndarray] = {}
    for key, column in core_category_columns.items():
        values = (
            first[column]
            if column in first
            else pd.Series(["unknown"] * len(starts))
        )
        codes, labels = _encode_labels(values)
        category_codes[key] = codes
        category_labels[key] = labels

    for key, column in extra_category_columns.items():
        if column not in first:
            continue
        codes, labels = _encode_labels(first[column])
        if _is_nontrivial_extra_category(key, labels):
            category_codes[key] = codes
            category_labels[key] = labels

    try:
        rois, rois_by_folder_config, roi_conflicts = resolve_rois_with_conflicts(
            metadata, extra_config_names=category_labels.get("config", [])
        )
    except ValueError as exc:
        raise NativeDatasetError(str(exc)) from exc

    (
        config_presentations,
        mirror_labels,
        raw_to_mirror,
        raw_mirror_sign,
    ) = build_mirror_pool_mapping(category_labels.get("config", []), rois)

    config_codes = category_codes.get(
        "config", np.zeros(len(starts), dtype=np.uint16)
    ).astype(np.int64, copy=False)
    category_codes["mirrorConfig"] = (
        np.asarray(raw_to_mirror, dtype=np.uint16)[config_codes]
        if raw_to_mirror
        else np.zeros(len(starts), dtype=np.uint16)
    )
    category_labels["mirrorConfig"] = mirror_labels or ["All data"]
    segment_mirror_sign = (
        np.asarray(raw_mirror_sign, dtype=np.int8)[config_codes]
        if raw_mirror_sign
        else np.ones(len(starts), dtype=np.int8)
    )

    animal_values = (
        first.get("FlyID", pd.Series(["unknown"] * len(starts))).astype("string")
        + "@"
        + first.get("VR", pd.Series(["unknown"] * len(starts))).astype("string")
    )
    animal_codes, animal_labels = _encode_labels(animal_values)
    category_codes["animal"] = animal_codes
    category_labels["animal"] = animal_labels

    segment_ids = [str(value) for value in segment_labels.tolist()]
    segment_trial = _finite_float(first["CurrentTrial"], fill=0.0)
    segment_step = _finite_float(first["CurrentStep"], fill=0.0)
    segment_replicate = _finite_float(
        first.get("TrialIndex", pd.Series(np.arange(1, len(starts) + 1))),
        fill=1.0,
    )

    # Pre-retention circular resultants, steering variance, points, tortuosity, and empty-rig flag
    segment_orientation_r = _stats_by_segment(stats, segment_ids, "_orientation_r", np.nan)
    segment_movement_r = _stats_by_segment(stats, segment_ids, "_movement_r", np.nan)
    segment_steering_var = _stats_by_segment(stats, segment_ids, "_steering_var", np.nan)
    segment_empty_rig = _stats_by_segment(stats, segment_ids, "_empty_rig", 0.0).astype(np.uint8)
    segment_points = _stats_by_segment(stats, segment_ids, "n_points", 1.0).astype(np.uint32)
    # Guard any fallback case so 1-row segments never report 0 points
    retained_lens = (ends - starts).astype(np.uint32)
    segment_points = np.maximum(segment_points, retained_lens)

    arrays: dict[str, np.ndarray] = {
        "x": x,
        "z": z,
        "time": local_time,
        "rowDt": row_dt,
        "replayTime": replay_time,
        "speed": smooth_speed,
        "rawSpeed": raw_speed,
        "orientation": orientation,
        "movement": movement,
        "tortuosity": local_tortuosity,
        "segment": segment,
        "segmentTrial": segment_trial,
        "segmentStep": segment_step,
        "segmentReplicate": segment_replicate,
        "segmentOrientationR": segment_orientation_r,
        "segmentMovementR": segment_movement_r,
        "segmentSteeringVar": segment_steering_var,
        "segmentEmptyRig": segment_empty_rig,
        "segmentPoints": segment_points,
        "segmentDistance": _stats_by_segment(stats, segment_ids, "distance_walked", 0.0),
        "segmentDisplacement": _stats_by_segment(stats, segment_ids, "displacement", 0.0),
        "segmentPeakSpeed": _stats_by_segment(stats, segment_ids, "peak_velocity", 0.0),
        "segmentMedianSpeed": _stats_by_segment(stats, segment_ids, "median_velocity", 0.0),
        "segmentTortuosity": _stats_by_segment(
            stats, segment_ids, "median_local_tortuosity", np.nan
        ),
        "segmentDuration": np.maximum(0.0, local_time[ends - 1]).astype(
            np.float32, copy=False
        ),
    }
    if altitude_y is not None:
        arrays["y"] = altitude_y
    if sens_x is not None and sens_y is not None:
        arrays["sensPosX"] = sens_x
        arrays["sensPosY"] = sens_y

    for key, codes in category_codes.items():
        arrays[f"segment{key[:1].upper()}{key[1:]}"] = codes
    arrays["segmentMirrorSign"] = segment_mirror_sign

    flight: dict[str, Any] = {}
    flight_stats: dict[str, Any] = {}
    if "_flight_status" in frame:
        status = frame["_flight_status"].fillna(0).to_numpy(dtype=np.uint8)
        variance = (
            _finite_float(frame["_flight_variance"])
            if "_flight_variance" in frame
            else None
        )
        has_variance = variance is not None and bool(np.isfinite(variance).any())
        fractions = _stats_by_segment(stats, segment_ids, "_flight_fraction", np.nan)
        if status.any() or has_variance or np.isfinite(fractions).any():
            arrays.update(flightStatus=status, segmentFlightFraction=fractions)
            if has_variance and variance is not None:
                arrays.update(
                    flightVariance=variance,
                    flightVarianceSeconds=(
                        frame["_flight_variance_seconds"].fillna(0).to_numpy(dtype=np.float32)
                    ),
                )
                fin_var = variance[np.isfinite(variance)]
                flight_stats = {
                    "varianceMedian": float(np.percentile(fin_var, 50)) if fin_var.size else 0.0,
                    "varianceP90": float(np.percentile(fin_var, 90)) if fin_var.size else 0.0,
                    "defaultThreshold": 0.01,
                }
            flight = {
                "recorded": bool(status.any() or np.isfinite(fractions).any()),
                "variance": bool(has_variance),
            }

    token = repr(frame.attrs.get("_frame_token", (pattern, len(frame))))
    dataset_id = hashlib.sha1(
        f"{pattern}|{token}|{len(frame)}|{len(starts)}|{source_signature!r}".encode("utf-8")
    ).hexdigest()[:16]
    segment_durations = arrays["segmentDuration"]
    finite_durations = segment_durations[np.isfinite(segment_durations)]
    duration_quantiles = {
        "median": float(np.percentile(finite_durations, 50)) if finite_durations.size else 0.0,
        "p95": float(np.percentile(finite_durations, 95)) if finite_durations.size else 0.0,
        "p99": float(np.percentile(finite_durations, 99)) if finite_durations.size else 0.0,
        "max": float(np.max(finite_durations)) if finite_durations.size else 0.0,
    }
    playback_max = duration_quantiles["p95"]
    finite_tortuosity = local_tortuosity[np.isfinite(local_tortuosity)]
    tortuosity_max = (
        max(1.05, float(np.percentile(finite_tortuosity, 99)))
        if finite_tortuosity.size
        else 2
    )
    display_categories = {
        key: (
            [_display_config(value, rois.get(value, [])) for value in labels]
            if key == "config"
            else list(labels)
        )
        for key, labels in category_labels.items()
    }

    has_steering_var = bool(np.isfinite(segment_steering_var).any())
    empty_rig_count = int(np.count_nonzero(segment_empty_rig))
    telemetry_info = {
        "hasAltitudeY": altitude_y is not None,
        "hasSensorPos": sens_x is not None and sens_y is not None,
        "hasSteeringVar": has_steering_var,
        "hasEmptyRigs": empty_rig_count > 0,
    }
    ranges_dict: dict[str, list[float]] = {
        "x": _range(x),
        "z": _range(z),
        "time": _range(local_time),
        "speed": _range(smooth_speed, (0.0, 1.0)),
        "rawSpeed": _range(raw_speed, (0.0, 1.0)),
        "trial": _range(segment_trial),
        "step": _range(segment_step),
        "replicate": _range(segment_replicate, (1.0, 1.0)),
        "resultant": [0.0, 1.0],
        "peakSpeed": _range(arrays["segmentPeakSpeed"], (0.0, 1.0)),
        "displacement": _range(arrays["segmentDisplacement"], (0.0, 1.0)),
        "distance": _range(arrays["segmentDistance"], (0.0, 1.0)),
        "tortuosity": [1.0, tortuosity_max],
        "steeringVar": _range(segment_steering_var, (0.0, 1.0)),
    }
    if altitude_y is not None:
        ranges_dict["altitude"] = _range(altitude_y)
    if sens_x is not None and sens_y is not None:
        ranges_dict["sensPosX"] = _range(sens_x)
        ranges_dict["sensPosY"] = _range(sens_y)

    meta = {
        "datasetId": dataset_id,
        "replayTimeline": {
            "clock": "recorded-wallclock-ticks",
            "originTicks": str(wall_origin // 100 + 621355968000000000),
        },
        "pattern": pattern,
        "flight": flight,
        "flightStats": flight_stats,
        "telemetry": telemetry_info,
        "suggestedUnits": _suggest_spatial_units(
            x, z, metadata, rois=rois, rois_by_folder_config=rois_by_folder_config
        ),
        "counts": {
            "files": int(frame["SourceFile"].nunique()),
            "sourceBytes": frame.attrs["_source_bytes"],
            "asyncFiles": frame.attrs["_async_files"],
            "discoveredFiles": int(frame.attrs.get("_discovered_files", frame["SourceFile"].nunique())),
            "duplicateFilesSkipped": int(frame.attrs.get("_duplicate_files_skipped", 0)),
            "unsupportedFilesSkipped": int(frame.attrs.get("_unsupported_files_skipped", 0)),
            "sidecarFilesSkipped": int(frame.attrs.get("_sidecar_files_skipped", 0)),
            "cloneFilesSkipped": int(frame.attrs.get("_clone_files_skipped", 0)),
            "emptyRigSegments": empty_rig_count,
            "sourceRows": int(frame.attrs.get("_raw_rows", len(frame))),
            "retainedRows": int(len(frame)),
            "segments": int(len(starts)),
            "animals": int(len(animal_labels)),
        },
        "ranges": ranges_dict,
        "playbackMax": playback_max,
        "playbackQuantiles": duration_quantiles,
        "categories": category_labels,
        "displayCategories": display_categories,
        "configPresentation": _json_safe(config_presentations),
        "segmentIds": segment_ids,
        "filterHistograms": {
            "trial": _histogram_payload(segment_trial),
            "step": _histogram_payload(segment_step),
            "replicate": _histogram_payload(segment_replicate),
            "time": _histogram_payload(
                local_time, display_hi=duration_quantiles["p99"]
            ),
            "resultant": _histogram_payload(
                segment_orientation_r,
                display_hi=1.0,
                exact_range=(0.0, 1.0),
            ),
            "peak": _histogram_payload(arrays["segmentPeakSpeed"]),
            "displacement": _histogram_payload(arrays["segmentDisplacement"]),
            "distance": _histogram_payload(arrays["segmentDistance"]),
        },
        "rois": _json_safe(rois),
        "roisByFolderConfig": _json_safe(rois_by_folder_config),
        "roiConflicts": list(roi_conflicts),
    }
    binary = _pack_arrays(meta, arrays)
    return NativeDataset(
        dataset_id=dataset_id,
        pattern=pattern,
        metadata=metadata,
        header=meta,
        binary=binary,
        _frame=frame if keep_frame else None,
        _stats=stats if keep_frame else None,
    )


def _source_cache_signature(pattern: str, discovered_files=None) -> tuple:
    """Build a fast cache signature ignoring AppleDouble and non-trajectory sidecars."""

    target = str(DEMO_DIR) if pattern == DEMO_SOURCE else pattern
    if discovered_files is None:
        discovered_files = td_io.find_csv_files(target)
    files = [path for path in discovered_files if is_candidate_csv(path)]
    folders = sorted({os.path.dirname(os.path.abspath(path)) for path in files})
    metadata_files: list[str] = []
    for folder in folders:
        try:
            for name in sorted(os.listdir(folder)):
                if name.lower().endswith(".json") and not is_appledouble_name(name):
                    jpath = os.path.join(folder, name)
                    if os.path.isfile(jpath):
                        metadata_files.append(jpath)
        except OSError:
            continue
    stat_entries = []
    for path in (*files, *metadata_files):
        try:
            st = os.stat(path)
            stat_entries.append((os.path.abspath(path), st.st_mtime_ns, st.st_size))
        except OSError:
            continue
    return (pattern, tuple(stat_entries), LOAD_ROW_BUDGET)


def load_native_dataset(pattern: str, *, keep_frame: bool = False, progress=None) -> NativeDataset:
    pattern = str(pattern or "").strip()
    if not pattern:
        raise NativeDatasetError("Enter a CSV file, folder, or recursive glob.")
    discovered_files = td_io.find_csv_files(pattern)
    cache_key = _source_cache_signature(pattern, discovered_files)
    with _CACHE_LOCK:
        cached_id = _CACHE_LOOKUP.get(cache_key)
        cached = _CACHE.get(cached_id) if cached_id else None
        if cached is not None:
            _CACHE.move_to_end(cached.dataset_id)
            return cached
    dataset = _build_native_dataset(
        pattern, source_signature=cache_key, keep_frame=keep_frame,
        discovered_files=discovered_files, progress=progress,
    )
    with _CACHE_LOCK:
        _CACHE.pop(dataset.dataset_id, None)
        _CACHE[dataset.dataset_id] = dataset
        _CACHE_LOOKUP[cache_key] = dataset.dataset_id
        while len(_CACHE) > _CACHE_MAX:
            evicted_id, _ = _CACHE.popitem(last=False)
            for key, value in list(_CACHE_LOOKUP.items()):
                if value == evicted_id:
                    _CACHE_LOOKUP.pop(key, None)
    return dataset


def get_native_dataset(dataset_id: str) -> NativeDataset | None:
    with _CACHE_LOCK:
        dataset = _CACHE.get(str(dataset_id))
        if dataset is not None:
            _CACHE.move_to_end(str(dataset_id))
        return dataset
