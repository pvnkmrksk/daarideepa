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
        if is_differential_steering_rad(df, srad):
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
    s1 = cs1[hi] - cs1[anchor]
    s2 = cs2[hi] - cs2[anchor]
    out = np.full(n, np.nan, dtype=np.float32)
    ok = cnt >= 3
    if ok.any():
        mean = s1[ok] / cnt[ok]
        var = np.maximum(0.0, s2[ok] / cnt[ok] - mean * mean)
        out[ok] = var.astype(np.float32)
    return out


def compute_segment_flight_fraction(
    df: pd.DataFrame,
    starts: np.ndarray | None = None,
    ends: np.ndarray | None = None,
    *,
    variance_threshold: float | None = None,
) -> np.ndarray | None:
    """Compute per-segment flying fraction (0..1) from explicit or Rekkefly WBA telemetry.

    Returns ``None`` when neither explicit MATREX flight columns nor Rekkefly
    differential ``SensRotYRad`` telemetry exist on ``df``.
    """

    if df is None or len(df) == 0:
        return None
    has_explicit = (
        "flightDetected" in df.columns or "flightVarianceRadiansSquared" in df.columns
    )
    srad = None
    has_rekkefly_rad = False
    if not has_explicit and "SensRotYRad" in df.columns:
        srad = pd.to_numeric(df["SensRotYRad"], errors="coerce").to_numpy(dtype=np.float64)
        if is_differential_steering_rad(df, srad):
            has_rekkefly_rad = True
    if not has_explicit and not has_rekkefly_rad:
        return None

    if starts is None or ends is None:
        _, starts, ends = _segment_codes_and_bounds(df)
    times = df["Current Time"].to_numpy(dtype="datetime64[ns]").view("int64")
    duration = (times[ends - 1] - times[starts]) / 1e9
    span = np.zeros(len(df), dtype=np.float64)
    if len(df) > 1:
        span[:-1] = np.diff(times) / 1e9
    span[ends - 1] = 0.0
    span[(span <= 0) | (span > 1)] = 0.0

    variance = None
    if has_explicit:
        if "flightVarianceRadiansSquared" in df.columns:
            variance = pd.to_numeric(
                df["flightVarianceRadiansSquared"], errors="coerce"
            ).to_numpy(dtype=np.float64)
            variance[(variance < 0) | ~np.isfinite(variance)] = np.nan
        if variance_threshold is not None and variance is not None:
            thr = float(variance_threshold)
            status = np.where(np.isfinite(variance), 1 + (variance > thr), 0).astype(np.uint8)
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
            if variance_threshold is not None:
                threshold = float(variance_threshold)
            elif "flightThresholdRadiansSquared" in df.columns:
                thresholds = pd.to_numeric(
                    df["flightThresholdRadiansSquared"], errors="coerce"
                ).to_numpy(dtype=np.float64)
                threshold = np.where(np.isfinite(thresholds) & (thresholds >= 0), thresholds, 0.01)
            status = np.where(np.isfinite(variance), 1 + (variance > threshold), 0).astype(np.uint8)
    else:
        assert srad is not None
        variance = _rolling_time_variance_rad2(srad, times, starts, ends, window_sec=1.0)
        thr = float(variance_threshold) if variance_threshold is not None else 0.01
        status = np.where(np.isfinite(variance), 1 + (variance > thr), 0).astype(np.uint8)

    observed = np.add.reduceat(span * (status != 0), starts)
    flying = np.add.reduceat(span * (status == 2), starts)
    return np.divide(
        flying,
        duration,
        out=np.full(len(starts), np.nan, dtype=np.float64),
        where=(observed > 0) & (duration > 0),
    )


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
