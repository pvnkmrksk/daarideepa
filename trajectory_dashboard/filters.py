"""Vectorized trajectory filtering and per-segment statistics.

The atomic unit is `_seg_id = SourceFile + CurrentTrial + CurrentStep`, built
after numeric trial/step coercion by `trajectory_dashboard.io`. All functions
assume rows are already sorted by source file, chronological segment start, and
time so segment rows are contiguous. Do not regroup by `(CurrentTrial, CurrentStep)`
alone.
"""

from __future__ import annotations

import numpy as np
import pandas as pd


def _time_seconds(df: pd.DataFrame) -> np.ndarray:
    """Return timestamps as UTC epoch seconds without timezone warnings."""

    values = df["Current Time"]
    if not (
        pd.api.types.is_datetime64_any_dtype(values.dtype)
        or isinstance(values.dtype, pd.DatetimeTZDtype)
    ):
        try:
            values = pd.to_datetime(values, errors="coerce", utc=True, format="ISO8601")
        except (TypeError, ValueError):
            values = pd.to_datetime(values, errors="coerce", utc=True, format="mixed")
    return values.astype("int64", copy=False).to_numpy(dtype=np.int64) / 1e9


def _segment_codes_and_bounds(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return contiguous ``(seg_codes_per_row, starts, ends)`` without string hashing."""

    n = len(df)
    if n == 0:
        empty = np.zeros(0, dtype=np.int64)
        return empty, empty, empty
    seg_col = df["_seg_id"]
    if isinstance(seg_col.dtype, pd.CategoricalDtype):
        raw = seg_col.cat.codes.to_numpy()
    else:
        raw = seg_col.to_numpy()
    breaks = np.flatnonzero(raw[1:] != raw[:-1]).astype(np.int64) + 1
    starts = np.concatenate((np.array([0], dtype=np.int64), breaks))
    ends = np.concatenate((starts[1:], np.array([n], dtype=np.int64)))
    codes = np.repeat(np.arange(len(starts), dtype=np.int64), ends - starts)
    return codes, starts, ends


def jump_buffer_seconds(value) -> float:
    """Normalize jump-buffer UI/URL values to seconds.

    Current controls use milliseconds, while old URLs may contain seconds
    (`0.1` for 100 ms). Values above 10 are treated as milliseconds.
    """

    if value is None or value == "":
        return 0.1
    try:
        f = float(value)
    except Exception:
        return 0.1
    return f / 1000.0 if f > 10 else f


def velocity_all(df: pd.DataFrame) -> np.ndarray:
    """Return per-row speed in raw position units per second.

    The first row of each segment is `NaN`, and velocity is never computed across
    segment boundaries.
    """

    if df is None or len(df) == 0:
        return np.array([], dtype=float)
    x = pd.to_numeric(df["GameObjectPosX"], errors="coerce").to_numpy(dtype=np.float64)
    z = pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64)
    t = _time_seconds(df)
    dx = np.empty(len(df), dtype=np.float64); dx[0] = np.nan; dx[1:] = np.diff(x)
    dz = np.empty(len(df), dtype=np.float64); dz[0] = np.nan; dz[1:] = np.diff(z)
    dt = np.empty(len(df), dtype=np.float64); dt[0] = np.nan; dt[1:] = np.diff(t)
    with np.errstate(invalid="ignore", divide="ignore"):
        speed = np.where(dt > 0, np.hypot(dx, dz) / dt, np.nan)
    _, starts, _ = _segment_codes_and_bounds(df)
    speed[starts] = np.nan
    speed[~np.isfinite(speed)] = np.nan
    return speed


def smoothed_velocity(
    df: pd.DataFrame,
    window: int = 10,
    spike_pct: float = 99.5,
    *,
    raw_speed: np.ndarray | None = None,
) -> np.ndarray:
    """Speed smoothed within each segment after dropping tracking-reset spikes.

    Spike rejection combines ``spike_pct`` with a robust MAD outlier floor so
    clean recordings without tracking teleports keep their true sprint peaks.
    Rolling means are computed via O(N) prefix sums bounded per segment.
    """

    if df is None or len(df) == 0:
        return np.array([], dtype=float)
    if "_smoothed_velocity" in df.columns:
        return pd.to_numeric(
            df["_smoothed_velocity"], errors="coerce"
        ).to_numpy(dtype=float)

    speed = (
        velocity_all(df)
        if raw_speed is None
        else np.asarray(raw_speed, dtype=np.float64).copy()
    )
    finite = speed[np.isfinite(speed)]
    if finite.size and spike_pct is not None and float(spike_pct) < 100.0:
        p_hi = float(np.percentile(finite, float(spike_pct)))
        moving = finite[finite > 1e-6]
        if moving.size >= 10:
            med = float(np.median(moving))
            mad = float(np.median(np.abs(moving - med)))
            robust_floor = med + 12.0 * max(mad, 1e-6 * max(1.0, abs(med)))
            threshold = max(p_hi, robust_floor)
        else:
            threshold = p_hi
        speed = np.where(speed > threshold, np.nan, speed)

    n = len(speed)
    win = max(1, int(window))
    _, starts, ends = _segment_codes_and_bounds(df)
    seg_start_per_row = np.repeat(starts, ends - starts)

    valid = np.isfinite(speed)
    vals = np.where(valid, speed, 0.0)
    csum = np.concatenate(([0.0], np.cumsum(vals, dtype=np.float64)))
    ccnt = np.concatenate(([0], np.cumsum(valid, dtype=np.int64)))

    idx = np.arange(n, dtype=np.int64)
    lo = np.maximum(seg_start_per_row, idx - win + 1)
    hi = idx + 1
    w_sum = csum[hi] - csum[lo]
    w_cnt = ccnt[hi] - ccnt[lo]
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(w_cnt > 0, w_sum / np.maximum(w_cnt, 1), np.nan)
    return out


def compute_tortuosity(
    df: pd.DataFrame,
    window: int | None = None,
    *,
    window_seconds: float = 2.0,
) -> np.ndarray:
    """Return local path tortuosity within each segment.

    A value of 1 is straight; larger values are more winding. Stationary steps
    and segments shorter than the evaluation window remain ``NaN`` (never ``1.0``).
    When ``window`` is ``None`` (the default), a frame-rate-independent time
    span of ``window_seconds`` (default ``2.0s``) is used via ``Current Time``.
    """

    if df is None or len(df) == 0:
        return np.array([], dtype=float)
    n = len(df)
    x = pd.to_numeric(df["GameObjectPosX"], errors="coerce").to_numpy(dtype=np.float64)
    z = pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64)
    codes, starts, ends = _segment_codes_and_bounds(df)
    seg_start_per_row = np.repeat(starts, ends - starts)

    dx = np.empty(n, dtype=np.float64); dx[0] = 0.0; dx[1:] = np.diff(x)
    dz = np.empty(n, dtype=np.float64); dz[0] = 0.0; dz[1:] = np.diff(z)
    step = np.hypot(dx, dz)
    step[starts] = 0.0
    step_clean = np.where(np.isfinite(step), step, 0.0)
    cpath = np.concatenate(([0.0], np.cumsum(step_clean, dtype=np.float64)))
    idx = np.arange(n, dtype=np.int64)

    use_time = window is None and "Current Time" in df.columns and float(window_seconds) > 0
    if use_time:
        t = _time_seconds(df)
        finite_t = np.isfinite(t)
        if finite_t.all():
            span = float(window_seconds)
            # Monotonic composite key keeps searchsorted strictly within each segment.
            t_rel = t - t[seg_start_per_row]
            max_span = max(1000.0, float(np.nanmax(t_rel)) * 4.0 + span * 4.0)
            composite = codes.astype(np.float64) * max_span + t_rel
            anchor = np.searchsorted(composite, composite - span, side="right") - 1
            valid_win = (anchor >= seg_start_per_row) & (anchor < idx)
            safe_anchor = np.where(valid_win, anchor, 0)
            # Path from safe_anchor to idx sums step[safe_anchor + 1 .. idx] == cpath[idx + 1] - cpath[safe_anchor + 1]
            path = np.where(valid_win, cpath[idx + 1] - cpath[safe_anchor + 1], np.nan)
            chord = np.where(
                valid_win,
                np.hypot(x - x[safe_anchor], z - z[safe_anchor]),
                np.nan,
            )
            with np.errstate(invalid="ignore", divide="ignore"):
                out = np.where((chord > 1e-9) & (path > 1e-9), path / chord, np.nan)
            out[~np.isfinite(out)] = np.nan
            return np.where(np.isfinite(out), np.maximum(1.0, out), np.nan)

    win = 15 if window is None else max(2, int(window))
    step_window = max(1, win - 1)
    anchor = idx - step_window
    valid_win = anchor >= seg_start_per_row
    safe_anchor = np.where(valid_win, anchor, 0)
    path = np.where(valid_win, cpath[idx + 1] - cpath[safe_anchor + 1], np.nan)
    chord = np.where(
        valid_win,
        np.hypot(x - x[safe_anchor], z - z[safe_anchor]),
        np.nan,
    )
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where((chord > 1e-9) & (path > 1e-9), path / chord, np.nan)
    out[~np.isfinite(out)] = np.nan
    return np.where(np.isfinite(out), np.maximum(1.0, out), np.nan)


_FLIGHT_HINT_TOKENS = ("migration", "milkyway", "flight", "rekkefly", "dhhm", "agl")
_WALKING_HINT_TOKENS = ("navrug", "hejjetrac", "treadmill", "walking")


def is_differential_steering_rad(
    df: pd.DataFrame,
    srad: np.ndarray | None = None,
) -> bool:
    """Return True when ``SensRotYRad`` is linear WBA differential (Rekkefly flight).

    In Rekkefly tethered-flight rigs, ``SensPosX = WBA_L``, ``SensPosY = WBA_R``,
    and ``SensRotYRad = WBA_L - WBA_R`` (signed differential around 0 rad).
    In 2026+ HejjéTrac walking rigs (e.g. ``Julius/Navrug``), ``SensRotYRad`` is
    integrated ball yaw in ``[0, 2π)`` while ``SensPosX``/``SensPosY`` are
    accumulated walking coordinates, which must NOT be treated as tethered flight.
    """

    if srad is None:
        if "SensRotYRad" not in df.columns:
            return False
        srad = pd.to_numeric(df["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
    active = np.isfinite(srad) & (np.abs(srad) > 1e-6)
    if int(active.sum()) < 2 or float(np.nanstd(srad)) <= 1e-5:
        return False
    if "SensPosX" in df.columns and "SensPosY" in df.columns:
        sx = pd.to_numeric(df["SensPosX"], errors="coerce").to_numpy(dtype=np.float64)
        sy = pd.to_numeric(df["SensPosY"], errors="coerce").to_numpy(dtype=np.float64)
        both = active & np.isfinite(sx) & np.isfinite(sy)
        if int(both.sum()) >= 2:
            idx = np.flatnonzero(both)
            if len(idx) > 4096:
                idx = idx[:: max(1, len(idx) // 4096)]
            if float(np.median(np.abs((sx[idx] - sy[idx]) - srad[idx]))) <= 1e-3:
                return True
    return bool(float(np.nanmin(srad[active])) < -1e-2)


def _extract_label_hints(df: pd.DataFrame, metadata: list[dict] | dict | None = None) -> list[str]:
    hints: list[str] = []
    for col in ("SceneName", "Scene", "CurrentSequenceScene", "ConfigFile", "SourceFolder", "SourceFile"):
        if col not in df.columns:
            continue
        series = df[col]
        if isinstance(series.dtype, pd.CategoricalDtype):
            vals = [str(v) for v in series.cat.categories[:32]]
        else:
            vals = [str(v) for v in series.dropna().unique()[:32]]
        for v in vals:
            low = v.strip().lower()
            if low and low != "unknown":
                hints.append(low)
    meta_items = (
        [metadata]
        if isinstance(metadata, dict)
        else (list(metadata) if isinstance(metadata, (list, tuple)) else [])
    )
    for item in meta_items:
        if not isinstance(item, dict):
            continue
        for k in ("folder", "folder_label"):
            val = item.get(k)
            if val:
                hints.append(str(val).lower())
        for cfg_name in (item.get("configs") or {}):
            hints.append(str(cfg_name).lower())
        for seq_cfg in item.get("sequence_order") or []:
            hints.append(str(seq_cfg).lower())
    return hints


def is_rekkefly_flight_rig(
    df: pd.DataFrame,
    srad: np.ndarray | None = None,
    *,
    metadata: list[dict] | dict | None = None,
) -> bool:
    """Return True when ``df`` comes from a Rekkefly tethered-flight rig (including 0%-flying runs).

    Recognizes active WBA steering via :func:`is_differential_steering_rad` AND
    unmotivated 0%-flying Rekkefly sessions (such as ``Nick/Migration/20250926_221615``,
    where ``SensRotYRad == 0`` everywhere) while keeping HejjéTrac walking runs
    (e.g. ``Julius/Navrug`` or ``[0, 2π)`` ball yaw / ``|SensPos| > 5``) classified
    as walking.
    """

    if df is None or len(df) == 0:
        return False
    if srad is None:
        if "SensRotYRad" not in df.columns:
            return False
        srad = pd.to_numeric(df["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
    srad_fin = np.isfinite(srad)
    if not srad_fin.any():
        return False
    if is_differential_steering_rad(df, srad):
        return True

    # If SensRotYRad has active variance yet failed is_differential_steering_rad,
    # it is integrated [0, 2π) ball yaw from a walking rig, never a flight rig.
    active = srad_fin & (np.abs(srad) > 1e-6)
    if int(active.sum()) >= 2 and float(np.nanstd(srad)) > 1e-5:
        return False

    if "SensPosZ" in df.columns:
        spz = pd.to_numeric(df["SensPosZ"], errors="coerce").to_numpy(dtype=np.float64)
        fin_spz = spz[np.isfinite(spz)]
        if fin_spz.size and float(np.max(np.abs(fin_spz))) > 1e-6:
            return False

    for scol in ("SensPosX", "SensPosY"):
        if scol in df.columns:
            sv = pd.to_numeric(df[scol], errors="coerce").to_numpy(dtype=np.float64)
            fin_sv = sv[np.isfinite(sv)]
            if fin_sv.size and float(np.max(np.abs(fin_sv))) > 5.0:
                return False

    for rcol in ("SensRotXRad", "SensRotZRad"):
        if rcol in df.columns:
            rv = pd.to_numeric(df[rcol], errors="coerce").to_numpy(dtype=np.float64)
            fin_rv = rv[np.isfinite(rv)]
            if fin_rv.size and float(np.max(np.abs(fin_rv))) > 1e-4:
                return False

    hints = _extract_label_hints(df, metadata)
    if any(any(wtok in h for wtok in _WALKING_HINT_TOKENS) for h in hints):
        return False

    meta_items = (
        [metadata]
        if isinstance(metadata, dict)
        else (list(metadata) if isinstance(metadata, (list, tuple)) else [])
    )
    has_flight_cfg = False
    has_walking_init_y = False
    for item in meta_items:
        if not isinstance(item, dict):
            continue
        for cfg_dict in (item.get("configs") or {}, item.get("streaming_configs") or {}):
            if not isinstance(cfg_dict, dict):
                continue
            for cfg in cfg_dict.values():
                if not isinstance(cfg, dict):
                    continue
                if cfg.get("aglHeight") is not None or cfg.get("windSpeed") is not None:
                    has_flight_cfg = True
                init_pos = cfg.get("initialPosition")
                if isinstance(init_pos, dict) and init_pos.get("y") is not None:
                    try:
                        iy = float(init_pos["y"])
                        if abs(iy) > 2.0:
                            has_flight_cfg = True
                        elif abs(iy) <= 1.5:
                            has_walking_init_y = True
                    except (TypeError, ValueError):
                        pass
    if has_flight_cfg:
        return True

    if any(any(ftok in h for ftok in _FLIGHT_HINT_TOKENS) for h in hints):
        return True

    if not has_walking_init_y and "GameObjectPosY" in df.columns:
        y = pd.to_numeric(df["GameObjectPosY"], errors="coerce").to_numpy(dtype=np.float64)
        fin_y = y[np.isfinite(y)]
        if fin_y.size and float(np.max(np.abs(fin_y))) > 2.0:
            return True

    return False


def compute_pre_retention_kinematics(
    df: pd.DataFrame,
    starts: np.ndarray | None = None,
    ends: np.ndarray | None = None,
) -> dict[str, np.ndarray]:
    """Compute exact circular resultants and steering variance on full source segments.

    1-row segments receive ``NaN`` resultants (never artificial ``1.0``).
    Steering variance is reported in ``rad²`` from linear ``SensRotYRad`` when
    it carries Rekkefly differential WBA, falling back to wraparound-safe circular
    variance ``2 * (1 - R)`` of ``SensRotY`` or ``GameObjectRotY``.
    """

    n = len(df) if df is not None else 0
    if n == 0:
        empty = np.zeros(0, dtype=np.float32)
        return {
            "orientation_r": empty,
            "movement_r": empty,
            "steering_var": empty,
            "sensor_span": empty,
        }
    if starts is None or ends is None:
        _, starts, ends = _segment_codes_and_bounds(df)
    lens = ends - starts
    n_segs = len(starts)

    x = pd.to_numeric(df["GameObjectPosX"], errors="coerce").to_numpy(dtype=np.float64)
    z = pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64)
    dx = np.empty(n, dtype=np.float64); dx[0] = np.nan; dx[1:] = np.diff(x)
    dz = np.empty(n, dtype=np.float64); dz[0] = np.nan; dz[1:] = np.diff(z)
    dx[starts] = np.nan
    dz[starts] = np.nan
    step_len = np.hypot(dx, dz)
    moving_step = np.isfinite(step_len) & (step_len > 1e-9)
    move_rad = np.where(moving_step, np.arctan2(dx, dz), np.nan)

    m_cnt = np.add.reduceat(moving_step.astype(np.int64), starts)
    m_sin = np.add.reduceat(np.where(moving_step, np.sin(move_rad), 0.0), starts)
    m_cos = np.add.reduceat(np.where(moving_step, np.cos(move_rad), 0.0), starts)
    movement_r = np.full(n_segs, np.nan, dtype=np.float32)
    m_ok = (lens >= 2) & (m_cnt >= 1)
    movement_r[m_ok] = np.minimum(
        1.0, np.hypot(m_sin[m_ok], m_cos[m_ok]) / m_cnt[m_ok]
    ).astype(np.float32)

    if "GameObjectRotY" in df.columns:
        rot_deg = pd.to_numeric(df["GameObjectRotY"], errors="coerce").to_numpy(dtype=np.float64)
        rot_valid = np.isfinite(rot_deg)
        rot_rad = np.deg2rad(rot_deg)
        o_cnt = np.add.reduceat(rot_valid.astype(np.int64), starts)
        o_sin = np.add.reduceat(np.where(rot_valid, np.sin(rot_rad), 0.0), starts)
        o_cos = np.add.reduceat(np.where(rot_valid, np.cos(rot_rad), 0.0), starts)
        orientation_r = np.full(n_segs, np.nan, dtype=np.float64)
        o_ok = (lens >= 2) & (o_cnt >= 2)
        orientation_r[o_ok] = np.minimum(
            1.0, np.hypot(o_sin[o_ok], o_cos[o_ok]) / o_cnt[o_ok]
        )
        orientation_r = orientation_r.astype(np.float32)
    else:
        orientation_r = movement_r.copy()

    # Steering variance in rad²: prefer Rekkefly differential SensRotYRad variance,
    # else wraparound-safe circular variance 2*(1-R).
    steering_var = np.full(n_segs, np.nan, dtype=np.float32)
    used_rad_sensor = False
    if "SensRotYRad" in df.columns:
        srad = pd.to_numeric(df["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
        srad_fin = np.isfinite(srad)
        if is_rekkefly_flight_rig(df, srad):
            used_rad_sensor = True
            c_n = np.add.reduceat(srad_fin.astype(np.int64), starts)
            c_s1 = np.add.reduceat(np.where(srad_fin, srad, 0.0), starts)
            c_s2 = np.add.reduceat(np.where(srad_fin, srad * srad, 0.0), starts)
            ok = (lens >= 2) & (c_n >= 2)
            mean = np.zeros(n_segs, dtype=np.float64)
            mean[ok] = c_s1[ok] / c_n[ok]
            var = np.zeros(n_segs, dtype=np.float64)
            var[ok] = np.maximum(0.0, c_s2[ok] / c_n[ok] - mean[ok] * mean[ok])
            steering_var[ok] = var[ok].astype(np.float32)
            steering_var[(lens < 2) | (c_n < 2)] = 0.0

    if not used_rad_sensor:
        angle_col = "SensRotY" if "SensRotY" in df.columns else (
            "GameObjectRotY" if "GameObjectRotY" in df.columns else None
        )
        if angle_col is not None:
            ang_deg = pd.to_numeric(df[angle_col], errors="coerce").to_numpy(dtype=np.float64)
            # If SensRotY is all zero while GameObjectRotY moves, fall back to GameObjectRotY.
            if angle_col == "SensRotY" and "GameObjectRotY" in df.columns:
                if not np.isfinite(ang_deg).any() or float(np.nanstd(ang_deg)) <= 1e-6:
                    ang_deg = pd.to_numeric(
                        df["GameObjectRotY"], errors="coerce"
                    ).to_numpy(dtype=np.float64)
            ang_fin = np.isfinite(ang_deg)
            ang_rad = np.deg2rad(ang_deg)
            a_cnt = np.add.reduceat(ang_fin.astype(np.int64), starts)
            a_sin = np.add.reduceat(np.where(ang_fin, np.sin(ang_rad), 0.0), starts)
            a_cos = np.add.reduceat(np.where(ang_fin, np.cos(ang_rad), 0.0), starts)
            ok = (lens >= 2) & (a_cnt >= 2)
            r_val = np.ones(n_segs, dtype=np.float64)
            r_val[ok] = np.minimum(1.0, np.hypot(a_sin[ok], a_cos[ok]) / a_cnt[ok])
            steering_var[ok] = np.maximum(0.0, 2.0 * (1.0 - r_val[ok])).astype(np.float32)
            steering_var[~ok] = 0.0

    sensor_span = np.zeros(n_segs, dtype=np.float32)
    if "SensPosX" in df.columns and "SensPosY" in df.columns:
        sx = pd.to_numeric(df["SensPosX"], errors="coerce").to_numpy(dtype=np.float64)
        sy = pd.to_numeric(df["SensPosY"], errors="coerce").to_numpy(dtype=np.float64)
        dsx = np.empty(n, dtype=np.float64); dsx[0] = 0.0; dsx[1:] = np.diff(sx)
        dsy = np.empty(n, dtype=np.float64); dsy[0] = 0.0; dsy[1:] = np.diff(sy)
        dsx[starts] = 0.0
        dsy[starts] = 0.0
        s_step = np.hypot(dsx, dsy)
        s_step[~np.isfinite(s_step)] = 0.0
        sensor_span = np.add.reduceat(s_step, starts).astype(np.float32)

    return {
        "orientation_r": orientation_r,
        "movement_r": movement_r,
        "steering_var": steering_var,
        "sensor_span": sensor_span,
    }


def _per_segment_nanmedian(values: np.ndarray, codes: np.ndarray, n_segs: int, fill_empty: float) -> np.ndarray:
    """Compute exact per-segment median using integer segment codes."""

    if n_segs == 0:
        return np.zeros(0, dtype=np.float64)
    finite = np.isfinite(values)
    if not finite.any():
        return np.full(n_segs, fill_empty, dtype=np.float64)
    med = (
        pd.Series(values[finite])
        .groupby(codes[finite], sort=False)
        .median()
    )
    out = np.full(n_segs, fill_empty, dtype=np.float64)
    out[med.index.to_numpy(dtype=np.int64)] = med.to_numpy(dtype=np.float64)
    return out


def compute_segment_stats(
    df: pd.DataFrame,
    speed: np.ndarray | None = None,
    tortuosity: np.ndarray | None = None,
) -> pd.DataFrame:
    """Compute per-segment summary statistics from contiguous `_seg_id` blocks.

    Includes 1-row segments (``n_points = 1``, undefined tortuosity = ``NaN``)
    so ``stats`` and ``frame`` stay 1-to-1 and stationary/short segments never
    receive artificial ``tortuosity = 1.0``.
    """

    cols = [
        "seg_id", "n_points", "distance_walked", "displacement",
        "peak_velocity", "median_velocity", "median_local_tortuosity",
        "config", "vr", "fly_id", "scene", "source_folder",
    ]
    if df is None or len(df) == 0:
        return pd.DataFrame(columns=cols)
    speed_arr = (
        smoothed_velocity(df)
        if speed is None
        else np.asarray(speed, dtype=np.float64)
    )
    tort_arr = (
        compute_tortuosity(df)
        if tortuosity is None
        else np.asarray(tortuosity, dtype=np.float64)
    )

    codes, starts, ends = _segment_codes_and_bounds(df)
    lens = ends - starts
    n_segs = len(starts)

    x = pd.to_numeric(df["GameObjectPosX"], errors="coerce").to_numpy(dtype=np.float64)
    z = pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64)
    dx = np.empty(len(df), dtype=np.float64); dx[0] = 0.0; dx[1:] = np.diff(x)
    dz = np.empty(len(df), dtype=np.float64); dz[0] = 0.0; dz[1:] = np.diff(z)
    path_step = np.hypot(dx, dz)
    path_step[starts] = 0.0
    path_step[~np.isfinite(path_step)] = 0.0
    distance_walked = np.add.reduceat(path_step, starts)

    peak_in = np.where(np.isfinite(speed_arr), speed_arr, -np.inf)
    peak = np.maximum.reduceat(peak_in, starts)
    peak[~np.isfinite(peak)] = 0.0

    median_vel = _per_segment_nanmedian(speed_arr, codes, n_segs, fill_empty=0.0)
    # Keep NaN when local tortuosity is undefined (1-row, short, or stationary segments).
    median_tort = _per_segment_nanmedian(tort_arr, codes, n_segs, fill_empty=np.nan)

    disp = np.hypot(x[ends - 1] - x[starts], z[ends - 1] - z[starts])
    disp[~np.isfinite(disp)] = 0.0

    seg_col = df["_seg_id"]
    if isinstance(seg_col.dtype, pd.CategoricalDtype):
        seg_labels = seg_col.iloc[starts].astype(str).to_numpy()
    else:
        seg_labels = seg_col.to_numpy()[starts]

    out = pd.DataFrame({
        "seg_id": seg_labels,
        "n_points": lens,
        "distance_walked": distance_walked,
        "displacement": disp,
        "peak_velocity": peak,
        "median_velocity": median_vel,
        "median_local_tortuosity": median_tort,
    })
    meta_cols = {
        "config": "ConfigFile",
        "vr": "VR",
        "fly_id": "FlyID",
        "scene": "SceneName",
        "source_folder": "SourceFolder",
    }
    for out_col, src_col in meta_cols.items():
        if src_col in df.columns:
            col_s = df[src_col]
            if isinstance(col_s.dtype, pd.CategoricalDtype):
                out[out_col] = col_s.iloc[starts].astype(str).to_numpy()
            else:
                out[out_col] = col_s.to_numpy()[starts]
        else:
            out[out_col] = ""
    return out.loc[lens >= 1].reset_index(drop=True)


def _rolling_time_variance_rad2(
    values: np.ndarray,
    times_ns: np.ndarray,
    starts: np.ndarray,
    ends: np.ndarray,
    window_sec: float = 1.0,
) -> np.ndarray:
    """Segment-bounded rolling variance in ``rad²`` over ``window_sec``."""

    n = len(values)
    if n == 0:
        return np.zeros(0, dtype=np.float32)
    t_sec = times_ns.astype(np.float64) / 1e9
    lens = ends - starts
    seg_codes = np.repeat(np.arange(len(starts), dtype=np.int64), lens)
    seg_start_row = np.repeat(starts, lens)
    seg_end_row = np.repeat(ends, lens)
    seg_len_row = np.repeat(lens, lens)
    t_rel = t_sec - t_sec[seg_start_row]
    max_span = max(1000.0, float(np.nanmax(t_rel)) * 4.0 + window_sec * 4.0)
    composite = seg_codes.astype(np.float64) * max_span + t_rel
    anchor = np.maximum(
        seg_start_row,
        np.searchsorted(composite, composite - window_sec, side="left"),
    )
    idx = np.arange(n, dtype=np.int64)
    hi = idx + 1

    valid = np.isfinite(values)
    v = np.where(valid, values.astype(np.float64), 0.0)
    cs1 = np.concatenate(([0.0], np.cumsum(v)))
    cs2 = np.concatenate(([0.0], np.cumsum(v * v)))
    ccnt = np.concatenate(([0], np.cumsum(valid.astype(np.int64))))

    cnt = ccnt[hi] - ccnt[anchor]
    warmup = (cnt < 3) & (seg_len_row >= 2)
    if warmup.any():
        hi = np.where(warmup, np.minimum(seg_end_row, anchor + 3), hi)
        cnt = ccnt[hi] - ccnt[anchor]
    s1 = cs1[hi] - cs1[anchor]
    s2 = cs2[hi] - cs2[anchor]
    out = np.full(n, np.nan, dtype=np.float32)
    min_req = np.where(seg_len_row == 2, 2, 3)
    ok = cnt >= min_req
    if ok.any():
        mean = s1[ok] / cnt[ok]
        var = np.maximum(0.0, s2[ok] / cnt[ok] - mean * mean)
        out[ok] = var.astype(np.float32)
    return out


def _midpoint_row_dt_seconds(
    times_s: np.ndarray,
    starts: np.ndarray,
    ends: np.ndarray,
) -> np.ndarray:
    """Compute per-row midpoint durations in seconds summing exactly to segment durations."""

    n = len(times_s)
    if n == 0:
        return np.zeros(0, dtype=np.float64)
    out = np.zeros(n, dtype=np.float64)
    if n >= 2:
        if n >= 3:
            out[1:-1] = 0.5 * (times_s[2:] - times_s[:-2])
        lens = ends - starts
        multi = lens >= 2
        if multi.any():
            m_starts = starts[multi]
            m_ends = ends[multi]
            out[m_starts] = 0.5 * (times_s[m_starts + 1] - times_s[m_starts])
            out[m_ends - 1] = 0.5 * (times_s[m_ends - 1] - times_s[m_ends - 2])
        single = lens < 2
        if single.any():
            out[starts[single]] = 0.0
    out = np.where(np.isfinite(out) & (out > 0.0), out, 0.0)
    return out


def _rle_segments(
    status: np.ndarray,
    is_seg_start: np.ndarray,
    seg_codes: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized run-length encoding of ``status`` bounded within segments."""

    n = len(status)
    if n == 0:
        empty_i = np.zeros(0, dtype=np.int64)
        return empty_i, empty_i, np.zeros(0, dtype=np.uint8), empty_i
    run_break = np.empty(n, dtype=bool)
    run_break[0] = True
    if n > 1:
        run_break[1:] = is_seg_start[1:] | (status[1:] != status[:-1])
    r_starts = np.flatnonzero(run_break)
    r_ends = np.concatenate((r_starts[1:], np.array([n], dtype=np.int64)))
    return r_starts, r_ends, status[r_starts], seg_codes[r_starts]


def clean_flight_status_morphology(
    status: np.ndarray,
    times_s: np.ndarray,
    starts: np.ndarray,
    ends: np.ndarray,
    gap_fill_ms: float = 250.0,
    min_bout_ms: float = 300.0,
    *,
    row_dt: np.ndarray | None = None,
) -> np.ndarray:
    """Apply 1-D continuous-time binary Closing (dilate->erode) then Opening (erode->dilate).

    Only measured intervals (``status == 1`` not-flying, ``status == 2`` flying)
    participate; unmeasured ``status == 0`` samples remain ``0``.
    - **Closing (``gap_fill_ms > 0``):** Any internal contiguous ``status == 1`` run
      strictly flanked on both sides within ``[start, end)`` by ``status == 2`` whose
      duration ``< gap_fill_ms / 1000.0`` is bridged to ``status == 2``.
    - **Opening (``min_bout_ms > 0``):** Any contiguous ``status == 2`` bout whose
      duration ``< min_bout_ms / 1000.0`` (when segment duration ``>= min_bout_ms / 1000.0``)
      is eroded to ``status == 1`` while preserving 100%-flying segments intact.
    """

    out = np.asarray(status, dtype=np.uint8).copy()
    n = len(out)
    gap_fill_s = max(0.0, float(gap_fill_ms or 0.0)) / 1000.0
    min_bout_s = max(0.0, float(min_bout_ms or 0.0)) / 1000.0
    if n == 0 or len(starts) == 0 or (gap_fill_s <= 0.0 and min_bout_s <= 0.0):
        return out

    t_arr = np.asarray(times_s, dtype=np.float64)
    starts_arr = np.asarray(starts, dtype=np.int64)
    ends_arr = np.asarray(ends, dtype=np.int64)
    lens = ends_arr - starts_arr
    n_segs = len(starts_arr)
    seg_codes = np.repeat(np.arange(n_segs, dtype=np.int64), lens)
    is_seg_start = np.zeros(n, dtype=bool)
    non_empty = lens > 0
    if non_empty.any():
        is_seg_start[starts_arr[non_empty]] = True

    dt = (
        _midpoint_row_dt_seconds(t_arr, starts_arr, ends_arr)
        if row_dt is None
        else np.maximum(0.0, np.asarray(row_dt, dtype=np.float64))
    )
    csum_dt = np.concatenate(([0.0], np.cumsum(dt, dtype=np.float64)))
    seg_durs = np.zeros(n_segs, dtype=np.float64)
    multi = lens >= 2
    if multi.any():
        seg_durs[multi] = np.maximum(
            0.0, t_arr[ends_arr[multi] - 1] - t_arr[starts_arr[multi]]
        )

    if gap_fill_s > 0.0:
        r_starts, r_ends, r_vals, r_segs = _rle_segments(out, is_seg_start, seg_codes)
        if len(r_starts) >= 3:
            r_durs = csum_dt[r_ends] - csum_dt[r_starts]
            fill_runs = np.zeros(len(r_starts), dtype=bool)
            fill_runs[1:-1] = (
                (r_vals[1:-1] == 1)
                & (r_vals[:-2] == 2)
                & (r_vals[2:] == 2)
                & (r_segs[:-2] == r_segs[1:-1])
                & (r_segs[2:] == r_segs[1:-1])
                & (r_durs[1:-1] < gap_fill_s - 1e-7)
            )
            if fill_runs.any():
                out = np.repeat(
                    np.where(fill_runs, np.uint8(2), r_vals), r_ends - r_starts
                )

    if min_bout_s > 0.0:
        r_starts, r_ends, r_vals, r_segs = _rle_segments(out, is_seg_start, seg_codes)
        if len(r_starts) >= 1:
            r_durs = csum_dt[r_ends] - csum_dt[r_starts]
            r_seg_durs = seg_durs[r_segs]
            is_full_seg = (r_starts == starts_arr[r_segs]) & (r_ends == ends_arr[r_segs])
            erode_runs = (
                (r_vals == 2)
                & ~is_full_seg
                & (r_seg_durs >= min_bout_s - 1e-7)
                & (r_durs < min_bout_s - 1e-7)
            )
            if erode_runs.any():
                out = np.repeat(
                    np.where(erode_runs, np.uint8(1), r_vals), r_ends - r_starts
                )

    return out


def _extract_raw_flight_arrays(
    df: pd.DataFrame,
    starts: np.ndarray,
    ends: np.ndarray,
    times_ns: np.ndarray,
    *,
    variance_threshold: float | None = None,
    metadata: list[dict] | dict | None = None,
) -> tuple[np.ndarray, np.ndarray | None, np.ndarray] | None:
    """Resolve raw ``(status, variance, span_weights)`` from precomputed, MATREX, or Rekkefly columns."""

    n = len(df)
    span = np.zeros(n, dtype=np.float64)
    if n > 1:
        span[:-1] = np.diff(times_ns) / 1e9
    if len(ends):
        span[ends - 1] = 0.0
    span[(span <= 0) | (span > 1)] = 0.0

    # 1. Pre-materialized flight columns on TrajectoryDataset / NativeDataset frames
    if "_flight_status" in df.columns or "_flight_variance" in df.columns:
        variance = None
        if "_flight_variance" in df.columns:
            variance = pd.to_numeric(df["_flight_variance"], errors="coerce").to_numpy(dtype=np.float64)
            variance[(variance < 0) | ~np.isfinite(variance)] = np.nan
        weights = (
            pd.to_numeric(df["_flight_variance_seconds"], errors="coerce").fillna(0.0).to_numpy(dtype=np.float64)
            if "_flight_variance_seconds" in df.columns
            else span
        )
        if variance_threshold is not None and variance is not None and np.isfinite(variance).any():
            thr32 = np.float32(variance_threshold)
            var32 = variance.astype(np.float32)
            status = np.where(np.isfinite(var32), 1 + (var32 > thr32), 0).astype(np.uint8)
            return status, variance, weights
        if "_flight_status" in df.columns:
            status = pd.to_numeric(df["_flight_status"], errors="coerce").fillna(0).to_numpy(dtype=np.uint8)
            if status.any() or (variance is not None and np.isfinite(variance).any()):
                return status, variance, weights

    # 2. Explicit MATREX CSV flight columns
    has_explicit = (
        "flightDetected" in df.columns or "flightVarianceRadiansSquared" in df.columns
    )
    if has_explicit:
        variance = None
        if "flightVarianceRadiansSquared" in df.columns:
            variance = pd.to_numeric(
                df["flightVarianceRadiansSquared"], errors="coerce"
            ).to_numpy(dtype=np.float64)
            variance[(variance < 0) | ~np.isfinite(variance)] = np.nan
        if variance_threshold is not None and variance is not None:
            thr32 = np.float32(variance_threshold)
            var32 = variance.astype(np.float32)
            status = np.where(np.isfinite(var32), 1 + (var32 > thr32), 0).astype(np.uint8)
        elif "flightDetected" in df.columns:
            values = df["flightDetected"]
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
            if "flightThresholdRadiansSquared" in df.columns:
                thresholds = pd.to_numeric(
                    df["flightThresholdRadiansSquared"], errors="coerce"
                ).to_numpy(dtype=np.float64)
                threshold = np.where(np.isfinite(thresholds) & (thresholds >= 0), thresholds, 0.01)
            status = np.where(np.isfinite(variance), 1 + (variance > threshold), 0).astype(np.uint8)
        return status, variance, span

    # 3. Rekkefly WBA SensRotYRad telemetry (including 0%-flying unmotivated sessions)
    if "SensRotYRad" in df.columns:
        srad = pd.to_numeric(df["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
        if is_rekkefly_flight_rig(df, srad, metadata=metadata):
            var32 = _rolling_time_variance_rad2(srad, times_ns, starts, ends, window_sec=1.0)
            thr32 = np.float32(variance_threshold) if variance_threshold is not None else np.float32(0.01)
            status = np.where(np.isfinite(var32), 1 + (var32 > thr32), 0).astype(np.uint8)
            return status, var32.astype(np.float64), span

    return None


def compute_flight_motivation_metrics(
    df: pd.DataFrame,
    starts: np.ndarray | None = None,
    ends: np.ndarray | None = None,
    *,
    variance_threshold: float | None = None,
    gap_fill_ms: float = 0.0,
    min_bout_ms: float = 0.0,
    metadata: list[dict] | dict | None = None,
) -> dict[str, np.ndarray] | None:
    """Compute morphologically cleaned flight status, trial bout/stop counts, and run totals.

    Returns ``None`` when ``df`` has no flight telemetry (e.g. walking rigs).
    """

    if df is None or len(df) == 0:
        return None
    if starts is None or ends is None:
        _, starts, ends = _segment_codes_and_bounds(df)
    n_segs = len(starts)
    if n_segs == 0:
        return None

    t_sec = _time_seconds(df)
    times_ns = np.round(t_sec * 1e9).astype(np.int64)
    extracted = _extract_raw_flight_arrays(
        df, starts, ends, times_ns,
        variance_threshold=variance_threshold,
        metadata=metadata,
    )
    if extracted is None:
        return None
    raw_status, variance, span_weights = extracted

    row_dt = _midpoint_row_dt_seconds(t_sec, starts, ends)
    use_morph = float(gap_fill_ms or 0.0) > 0.0 or float(min_bout_ms or 0.0) > 0.0
    if use_morph:
        status = clean_flight_status_morphology(
            raw_status, t_sec, starts, ends,
            gap_fill_ms=gap_fill_ms,
            min_bout_ms=min_bout_ms,
            row_dt=row_dt,
        )
    else:
        status = raw_status.copy()

    lens = ends - starts
    duration = np.where(lens >= 2, np.maximum(0.0, t_sec[ends - 1] - t_sec[starts]), 0.0)
    if not use_morph and variance_threshold is None and "_flight_fraction" in df.columns:
        fractions = pd.to_numeric(
            df["_flight_fraction"].iloc[starts], errors="coerce"
        ).to_numpy(dtype=np.float64)
    else:
        sample_sec = row_dt if use_morph else span_weights
        observed = np.add.reduceat(sample_sec * (status != 0), starts)
        flying = np.add.reduceat(sample_sec * (status == 2), starts)
        fractions = np.divide(
            flying,
            np.maximum(1e-9, duration),
            out=np.full(n_segs, np.nan, dtype=np.float64),
            where=(observed > 0) & (duration > 0),
        )
        fin_f = np.isfinite(fractions)
        if fin_f.any():
            fractions[fin_f] = np.clip(fractions[fin_f], 0.0, 1.0)

    seg_codes = np.repeat(np.arange(n_segs, dtype=np.int64), lens)
    is_seg_start = np.zeros(len(df), dtype=bool)
    non_empty = lens > 0
    if non_empty.any():
        is_seg_start[starts[non_empty]] = True

    _, _, r_vals, r_segs = _rle_segments(status, is_seg_start, seg_codes)
    trial_bouts = np.bincount(r_segs[r_vals == 2], minlength=n_segs).astype(np.int32)
    trial_non_flying_bouts = np.bincount(r_segs[r_vals == 1], minlength=n_segs).astype(np.int32)

    if len(r_vals) >= 2:
        stop_trans = (r_segs[1:] == r_segs[:-1]) & (r_vals[:-1] == 2) & (r_vals[1:] == 1)
        trial_stops = np.bincount(r_segs[:-1][stop_trans], minlength=n_segs).astype(np.int32)
    else:
        trial_stops = np.zeros(n_segs, dtype=np.int32)

    fly_s = (
        df["FlyID"].iloc[starts].astype("string").fillna("unknown")
        if "FlyID" in df.columns
        else pd.Series(["unknown"] * n_segs, dtype="string")
    )
    vr_s = (
        df["VR"].iloc[starts].astype("string").fillna("unknown")
        if "VR" in df.columns
        else pd.Series(["unknown"] * n_segs, dtype="string")
    )
    animal_keys = (fly_s + "@" + vr_s).to_numpy()
    animal_codes, animal_uniques = pd.factorize(animal_keys, sort=False)
    n_animals = len(animal_uniques)

    stopped_trial_flag = ((trial_stops > 0) | (trial_bouts == 0)).astype(np.int64)
    per_animal_stops = np.bincount(animal_codes, weights=trial_stops, minlength=n_animals).astype(np.int32)
    per_animal_bouts = np.bincount(animal_codes, weights=trial_bouts, minlength=n_animals).astype(np.int32)
    per_animal_stopped = np.bincount(animal_codes, weights=stopped_trial_flag, minlength=n_animals).astype(np.int32)

    return {
        "status": status,
        "raw_status": raw_status,
        "variance": variance if variance is not None else np.full(len(df), np.nan, dtype=np.float64),
        "flight_fraction": fractions,
        "trial_bouts": trial_bouts,
        "trial_stops": trial_stops,
        "trial_non_flying_bouts": trial_non_flying_bouts,
        "run_stops": per_animal_stops[animal_codes],
        "run_total_bouts": per_animal_bouts[animal_codes],
        "run_stopped_trials": per_animal_stopped[animal_codes],
    }


def compute_segment_flight_fraction(
    df: pd.DataFrame,
    starts: np.ndarray | None = None,
    ends: np.ndarray | None = None,
    *,
    variance_threshold: float | None = None,
    gap_fill_ms: float = 0.0,
    min_bout_ms: float = 0.0,
    metadata: list[dict] | dict | None = None,
) -> np.ndarray | None:
    """Compute per-segment flying fraction (0..1) from explicit or Rekkefly WBA telemetry.

    Returns ``None`` when neither explicit MATREX flight columns nor Rekkefly
    ``SensRotYRad`` flight telemetry exist on ``df``.
    """

    metrics = compute_flight_motivation_metrics(
        df,
        starts,
        ends,
        variance_threshold=variance_threshold,
        gap_fill_ms=gap_fill_ms,
        min_bout_ms=min_bout_ms,
        metadata=metadata,
    )
    return None if metrics is None else metrics["flight_fraction"]


def _dilate_keep(seg_codes: np.ndarray, starts: np.ndarray, ends: np.ndarray,
                 time_s: np.ndarray, is_jump: np.ndarray, buf: float) -> np.ndarray:
    keep = np.ones(len(seg_codes), bool)
    if not is_jump.any():
        return keep
    for start, end in zip(starts, ends):
        jumps = is_jump[start:end]
        if not jumps.any():
            continue
        tt = time_s[start:end]
        jt = tt[jumps]
        idx = np.searchsorted(jt, tt)
        left_idx = np.clip(idx - 1, 0, len(jt) - 1)
        right_idx = np.clip(idx, 0, len(jt) - 1)
        left = np.where(idx > 0, tt - jt[left_idx], np.inf)
        right = np.where(idx < len(jt), jt[right_idx] - tt, np.inf)
        keep[start:end] = np.minimum(left, right) > buf
    return keep


def _active_space_xy(df: pd.DataFrame, coordinate_space: str = "arena") -> tuple[np.ndarray, np.ndarray]:
    """Return active 2D coordinate vectors for ``arena``, ``sensor``, or ``altitude`` space."""

    space = str(coordinate_space or "arena").strip().lower()
    if space == "sensor" and "SensPosX" in df.columns and "SensPosY" in df.columns:
        return (
            pd.to_numeric(df["SensPosX"], errors="coerce").to_numpy(dtype=np.float64),
            pd.to_numeric(df["SensPosY"], errors="coerce").to_numpy(dtype=np.float64),
        )
    if space == "altitude" and "GameObjectPosY" in df.columns:
        return (
            pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64),
            pd.to_numeric(df["GameObjectPosY"], errors="coerce").to_numpy(dtype=np.float64),
        )
    return (
        pd.to_numeric(df["GameObjectPosX"], errors="coerce").to_numpy(dtype=np.float64),
        pd.to_numeric(df["GameObjectPosZ"], errors="coerce").to_numpy(dtype=np.float64),
    )


def apply_filters(
    df: pd.DataFrame,
    vel_threshold,
    min_disp,
    trim_samples,
    jump_buffer=0.1,
    *,
    coordinate_space: str = "arena",
) -> pd.DataFrame:
    """Apply the standard vectorized data-quality filters."""

    if df is None or len(df) == 0:
        return df

    changed = False
    if vel_threshold is not None and vel_threshold > 0:
        speed = velocity_all(df)
        jumps = np.nan_to_num(speed, nan=0.0) > float(vel_threshold)
        if jumps.any():
            codes, starts, ends = _segment_codes_and_bounds(df)
            time_s = _time_seconds(df)
            df = df[_dilate_keep(codes, starts, ends, time_s, jumps, float(jump_buffer))]
            changed = True

    if min_disp is not None and min_disp > 0 and len(df):
        _, starts, ends = _segment_codes_and_bounds(df)
        x, z = _active_space_xy(df, coordinate_space)
        seg_disp = np.hypot(x[ends - 1] - x[starts], z[ends - 1] - z[starts])
        row_keep = np.repeat(np.nan_to_num(seg_disp, nan=0.0) >= float(min_disp), ends - starts)
        df = df[row_keep]
        changed = True

    if trim_samples is not None and trim_samples > 0 and len(df):
        _, starts, ends = _segment_codes_and_bounds(df)
        lens = ends - starts
        pos = np.arange(len(df), dtype=np.int64) - np.repeat(starts, lens)
        size = np.repeat(lens, lens)
        trim = int(trim_samples)
        df = df[(pos >= trim) & (pos < size - trim)]
        changed = True

    return df.reset_index(drop=True) if changed else df


def filter_by_stat_range(df: pd.DataFrame, stats: pd.DataFrame, stat_col: str, lo, hi) -> pd.DataFrame:
    """Keep rows whose segment-level `stat_col` falls in `[lo, hi]`."""

    if stats is None or len(stats) == 0:
        return df
    keep = stats[(stats[stat_col] >= lo) & (stats[stat_col] <= hi)]["seg_id"]
    return df[df["_seg_id"].isin(keep)]
