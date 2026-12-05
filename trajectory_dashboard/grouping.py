"""Subset and grouping helpers for trajectory frames."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .filters import (
    _active_space_xy,
    _segment_codes_and_bounds,
    apply_filters,
    compute_flight_motivation_metrics,
    compute_pre_retention_kinematics,
    compute_segment_flight_fraction,
    compute_segment_stats,
    filter_by_stat_range,
    jump_buffer_seconds,
)


GROUP_BY_COLUMNS = {
    "config": "ConfigFile",
    "scene": "SceneName",
    "vr": "VR",
    "flyid": "FlyID",
    "fly": "FlyID",
    "animal": "AnimalID",
    "file": "SourceFolder",
    "folder": "SourceFolder",
    "source_file": "SourceFile",
    "sex": "Sex",
    "comment": "SessionComment",
    "experimenter": "ExperimenterName",
    "stepName": "StepName",
    "step_name": "StepName",
    "loopIndex": "LoopIndex",
    "loop_index": "LoopIndex",
    "swapSide": "SwapSide",
    "swap_side": "SwapSide",
}


def _has_values(values) -> bool:
    if values is None:
        return False
    try:
        return len(values) > 0
    except TypeError:
        return bool(values)


def _normalise_range(value_range):
    if not value_range:
        return None
    lo, hi = value_range
    if lo is None and hi is None:
        return None
    if lo is not None and hi is not None and float(lo) > float(hi):
        lo, hi = hi, lo
    return lo, hi


def _positive(value) -> bool:
    if value is None or value == "":
        return False
    try:
        return float(value) > 0
    except Exception:
        return False


@dataclass(frozen=True)
class FilterSpec:
    """Serializable filter/subset description for a trajectory frame."""

    vel_threshold: float | None = None
    min_displacement: float | None = None
    edge_trim_samples: int = 0
    jump_buffer_ms: float | None = 100
    configs: tuple[str, ...] | None = None
    vrs: tuple[str, ...] | None = None
    fly_ids: tuple[str, ...] | None = None
    scenes: tuple[str, ...] | None = None
    folders: tuple[str, ...] | None = None
    files: tuple[str, ...] | None = None
    animals: tuple[str, ...] | None = None
    sex: tuple[str, ...] | None = None
    comment: tuple[str, ...] | None = None
    experimenter: tuple[str, ...] | None = None
    step_name: tuple[str, ...] | None = None
    loop_index: tuple[str, ...] | None = None
    swap_side: tuple[str, ...] | None = None
    trial_range: tuple[float | None, float | None] | None = None
    step_range: tuple[float | None, float | None] | None = None
    replicate_range: tuple[float | None, float | None] | None = None
    local_time_range: tuple[float | None, float | None] | None = None
    resultant_range: tuple[float | None, float | None] | None = None
    resultant_source: str = "orientation"
    velocity_range: tuple[float, float] | None = None
    displacement_range: tuple[float, float] | None = None
    distance_walked_range: tuple[float, float] | None = None
    coordinate_space: str = "arena"
    exclude_empty_rigs: bool = False
    min_steering_var: float | None = None
    flight_only: bool = False
    min_flight_fraction: float | None = None
    flight_variance_threshold: float | None = None
    flight_gap_fill_ms: float = 0.0
    flight_min_bout_ms: float = 0.0
    max_trial_flight_stops: int | None = None
    max_run_flight_stops: int | None = None
    max_bout_stops: int | None = None
    max_run_stopped_trials: int | None = None
    flight_sample_mode: str = "dim"
    solo_segment: str | int | None = None
    excluded_segments: tuple[str | int, ...] | None = None


@dataclass(frozen=True)
class FilterResult:
    """The standard dashboard filtering outputs."""

    filtered: pd.DataFrame | None
    subset: pd.DataFrame | None
    stats: pd.DataFrame | None


def ordered_values(values, config_order: dict[str, int] | None = None, labeler=None) -> list:
    """Sort values with optional experiment/config order first."""

    vals = [str(v) for v in values]
    if not config_order:
        return sorted(vals, key=lambda v: (labeler(v).lower() if labeler else v.lower(), v))
    return sorted(
        vals,
        key=lambda v: (
            config_order.get(v, 10**9),
            labeler(v).lower() if labeler else v.lower(),
            v,
        ),
    )


def _animal_key_series(df: pd.DataFrame) -> pd.Series:
    fly = (
        df["FlyID"].astype("string")
        if "FlyID" in df.columns
        else pd.Series("unknown", index=df.index, dtype="string")
    )
    vr = (
        df["VR"].astype("string")
        if "VR" in df.columns
        else pd.Series("unknown", index=df.index, dtype="string")
    )
    return fly + "@" + vr


def _evaluate_flight_gates(
    df: pd.DataFrame,
    *,
    flight_only: bool = False,
    min_flight_fraction: float | None = None,
    flight_variance_threshold: float | None = None,
    flight_gap_fill_ms: float = 0.0,
    flight_min_bout_ms: float = 0.0,
    max_trial_flight_stops: int | None = None,
    max_run_flight_stops: int | None = None,
    max_bout_stops: int | None = None,
    max_run_stopped_trials: int | None = None,
    need_status: bool = False,
) -> tuple[np.ndarray | None, np.ndarray | None]:
    """Return ``(row_segment_keep_mask, cleaned_row_status)`` over ``df``, or ``(None, None)``."""

    has_frac = bool(flight_only or min_flight_fraction is not None)
    has_stop_gates = any(
        v is not None
        for v in (
            max_trial_flight_stops,
            max_run_flight_stops,
            max_bout_stops,
            max_run_stopped_trials,
        )
    )
    if not has_frac and not has_stop_gates and not need_status:
        return None, None

    codes, starts, ends = _segment_codes_and_bounds(df)
    if len(starts) == 0:
        return None, None

    use_morph = float(flight_gap_fill_ms or 0.0) > 0.0 or float(flight_min_bout_ms or 0.0) > 0.0
    if (
        has_frac
        and not has_stop_gates
        and not need_status
        and not use_morph
        and flight_variance_threshold is None
        and "_flight_fraction" in df.columns
    ):
        min_frac = float(min_flight_fraction) if min_flight_fraction is not None else 0.8
        row_frac = pd.to_numeric(df["_flight_fraction"], errors="coerce").to_numpy(dtype=np.float64)
        return np.isfinite(row_frac) & ((row_frac + 1e-7) >= min_frac), None

    mot = compute_flight_motivation_metrics(
        df,
        starts,
        ends,
        variance_threshold=flight_variance_threshold,
        gap_fill_ms=flight_gap_fill_ms,
        min_bout_ms=flight_min_bout_ms,
    )
    if mot is None:
        return None, None

    keep_seg = np.ones(len(starts), dtype=bool)
    if has_frac:
        min_frac = float(min_flight_fraction) if min_flight_fraction is not None else 0.8
        fracs = mot["flight_fraction"]
        keep_seg &= np.isfinite(fracs) & ((fracs + 1e-7) >= min_frac)
    if max_trial_flight_stops is not None:
        keep_seg &= (mot["trial_bouts"] >= 1) & (mot["trial_stops"] <= int(max_trial_flight_stops))
    if max_bout_stops is not None:
        keep_seg &= (mot["trial_bouts"] >= 1) & (
            mot["trial_non_flying_bouts"] <= int(max_bout_stops)
        )
    if max_run_flight_stops is not None:
        keep_seg &= (mot["run_total_bouts"] >= 1) & (
            mot["run_stops"] <= int(max_run_flight_stops)
        )
    if max_run_stopped_trials is not None:
        keep_seg &= (mot["run_total_bouts"] >= 1) & (
            mot["run_stopped_trials"] <= int(max_run_stopped_trials)
        )

    row_keep = keep_seg[codes] if (has_frac or has_stop_gates) else None
    return row_keep, (mot["status"] if need_status else None)


def subset_frame(
    df: pd.DataFrame,
    configs=None,
    vrs=None,
    fly_ids=None,
    scenes=None,
    folders=None,
    trial_range: tuple[float | None, float | None] | None = None,
    step_range: tuple[float | None, float | None] | None = None,
    replicate_range: tuple[float | None, float | None] | None = None,
    *,
    files=None,
    animals=None,
    sex=None,
    comment=None,
    experimenter=None,
    step_name=None,
    loop_index=None,
    swap_side=None,
    flight_only: bool = False,
    min_flight_fraction: float | None = None,
    flight_variance_threshold: float | None = None,
    flight_gap_fill_ms: float = 0.0,
    flight_min_bout_ms: float = 0.0,
    max_trial_flight_stops: int | None = None,
    max_run_flight_stops: int | None = None,
    max_bout_stops: int | None = None,
    max_run_stopped_trials: int | None = None,
) -> pd.DataFrame:
    """Return rows matching optional metadata and complete-segment subsets.

    Passing ``None`` for a category selector leaves that dimension unconstrained;
    passing an explicit empty sequence (``()`` or ``[]``) matches zero rows.
    """

    if df is None or len(df) == 0:
        return df
    trng = _normalise_range(trial_range)
    srng = _normalise_range(step_range)
    rrng = _normalise_range(replicate_range)
    cat_pairs = (
        ("ConfigFile", configs),
        ("VR", vrs),
        ("FlyID", fly_ids),
        ("SceneName", scenes),
        ("SourceFolder", folders),
        ("SourceFile", files),
        ("AnimalID", animals),
        ("Sex", sex),
        ("SessionComment", comment),
        ("ExperimenterName", experimenter),
        ("StepName", step_name),
        ("LoopIndex", loop_index),
        ("SwapSide", swap_side),
    )
    flight_row_keep, _ = _evaluate_flight_gates(
        df,
        flight_only=flight_only,
        min_flight_fraction=min_flight_fraction,
        flight_variance_threshold=flight_variance_threshold,
        flight_gap_fill_ms=flight_gap_fill_ms,
        flight_min_bout_ms=flight_min_bout_ms,
        max_trial_flight_stops=max_trial_flight_stops,
        max_run_flight_stops=max_run_flight_stops,
        max_bout_stops=max_bout_stops,
        max_run_stopped_trials=max_run_stopped_trials,
    )
    if (
        all(values is None for _, values in cat_pairs)
        and not trng
        and not srng
        and not rrng
        and flight_row_keep is None
    ):
        return df

    mask = pd.Series(True, index=df.index)
    if flight_row_keep is not None:
        mask &= flight_row_keep
    for col, values in cat_pairs:
        if values is None:
            continue
        str_vals = [str(v) for v in values]
        if len(str_vals) == 0:
            return df.iloc[0:0].copy()
        if col == "AnimalID":
            animal_keys = _animal_key_series(df)
            cond = animal_keys.isin(str_vals)
            if "AnimalID" in df.columns:
                cond = cond | df["AnimalID"].astype("string").isin(str_vals)
            mask &= cond
        elif col in df.columns:
            mask &= df[col].astype("string").isin(str_vals)
        elif "unknown" not in str_vals:
            return df.iloc[0:0].copy()

    if trng:
        lo, hi = trng
        trial = pd.to_numeric(df["CurrentTrial"], errors="coerce")
        if lo is not None:
            mask &= trial >= float(lo)
        if hi is not None:
            mask &= trial <= float(hi)
    if srng:
        lo, hi = srng
        step = pd.to_numeric(df["CurrentStep"], errors="coerce")
        if lo is not None:
            mask &= step >= float(lo)
        if hi is not None:
            mask &= step <= float(hi)
    if rrng:
        lo, hi = rrng
        replicate = pd.to_numeric(df["TrialIndex"], errors="coerce")
        if lo is not None:
            mask &= replicate >= float(lo)
        if hi is not None:
            mask &= replicate <= float(hi)
    return df[mask].copy()


def _filter_resultant_range(
    df: pd.DataFrame,
    value_range: tuple[float | None, float | None] | None,
    source: str,
    coordinate_space: str = "arena",
) -> pd.DataFrame:
    value_range = _normalise_range(value_range)
    if not value_range or len(df) == 0:
        return df
    lo, hi = value_range
    if (lo is None or float(lo) <= 0) and (hi is None or float(hi) >= 1):
        return df
    codes, starts, ends = _segment_codes_and_bounds(df)
    lens = ends - starts
    count = len(starts)
    is_mov = str(source).lower() == "movement"
    if is_mov:
        x, z = _active_space_xy(df, coordinate_space)
        dx = np.empty(len(df), dtype=float); dz = np.empty(len(df), dtype=float)
        dx[0] = np.nan; dz[0] = np.nan
        dx[1:] = np.diff(x); dz[1:] = np.diff(z)
        dx[starts] = np.nan; dz[starts] = np.nan
        step_len = np.hypot(dx, dz)
        valid = np.isfinite(step_len) & (step_len > 1e-9)
        angles = np.where(valid, np.arctan2(dx, dz), np.nan)
    else:
        rot_deg = pd.to_numeric(df["GameObjectRotY"], errors="coerce").to_numpy(dtype=float)
        valid = np.isfinite(rot_deg)
        angles = np.deg2rad(rot_deg)

    sine = np.bincount(codes[valid], weights=np.sin(angles[valid]), minlength=count)
    cosine = np.bincount(codes[valid], weights=np.cos(angles[valid]), minlength=count)
    samples = np.bincount(codes[valid], minlength=count)
    resultant = np.full(count, np.nan, dtype=float)
    present = (lens >= 2) & (samples >= (1 if is_mov else 2))
    resultant[present] = np.minimum(1.0, np.hypot(sine[present], cosine[present]) / samples[present])
    keep = np.isfinite(resultant)
    if lo is not None:
        keep &= resultant >= float(lo)
    if hi is not None:
        keep &= resultant <= float(hi)
    return df[keep[codes]].copy()


def _filter_local_time(
    df: pd.DataFrame,
    value_range: tuple[float | None, float | None] | None,
) -> pd.DataFrame:
    value_range = _normalise_range(value_range)
    if not value_range or len(df) == 0:
        return df
    time_ns = df["Current Time"].astype("int64", copy=False).to_numpy(dtype=np.int64)
    starts = df["_seg_id"].ne(df["_seg_id"].shift()).to_numpy()
    start_rows = np.maximum.accumulate(np.where(starts, np.arange(len(df)), 0))
    elapsed = (time_ns - time_ns[start_rows]) / 1e9
    lo, hi = value_range
    keep = np.ones(len(df), dtype=bool)
    if lo is not None:
        keep &= elapsed >= float(lo)
    if hi is not None:
        keep &= elapsed <= float(hi)
    return df[keep].copy()


def _resolve_segment_ref_id(ref: str | int | None, ordered_seg_ids: list[str]) -> str | None:
    if ref is None or ref == "":
        return None
    if isinstance(ref, bool):
        return None
    if isinstance(ref, int):
        return ordered_seg_ids[ref] if 0 <= ref < len(ordered_seg_ids) else "__unmatched_ordinal__"
    text = str(ref)
    if text in ordered_seg_ids:
        return text
    try:
        idx = int(text)
        return ordered_seg_ids[idx] if 0 <= idx < len(ordered_seg_ids) else "__unmatched_ordinal__"
    except ValueError:
        return text


def _space_displacement_and_distance(df: pd.DataFrame, coordinate_space: str) -> tuple[pd.Series, pd.Series]:
    _, starts, ends = _segment_codes_and_bounds(df)
    seg_labels = df["_seg_id"].iloc[starts].astype(str).to_numpy()
    x, z = _active_space_xy(df, coordinate_space)
    disp = np.hypot(x[ends - 1] - x[starts], z[ends - 1] - z[starts])
    disp[~np.isfinite(disp)] = 0.0
    step = np.zeros(len(df), dtype=np.float64)
    if len(df) > 1:
        step[1:] = np.hypot(np.diff(x), np.diff(z))
    step[starts] = 0.0
    step[~np.isfinite(step)] = 0.0
    dist = np.add.reduceat(step, starts)
    return pd.Series(disp, index=seg_labels), pd.Series(dist, index=seg_labels)


def filter_frame(
    df: pd.DataFrame,
    spec: FilterSpec,
    stats: pd.DataFrame | None = None,
    compute_stats: bool = True,
) -> FilterResult:
    """Apply metadata subsets, histogram ranges, and quality filters."""

    if df is None or len(df) == 0:
        return FilterResult(None, None, None)

    # Resolve positional solo/excluded segment ordinals against full dataset order before subsetting.
    solo_seg_id: str | None = None
    excl_seg_ids: set[str] = set()
    if spec.solo_segment is not None or spec.excluded_segments:
        _, full_starts, _ = _segment_codes_and_bounds(df)
        ordered_seg_ids = df["_seg_id"].iloc[full_starts].astype(str).tolist()
        if spec.solo_segment is not None:
            solo_seg_id = _resolve_segment_ref_id(spec.solo_segment, ordered_seg_ids)
        if spec.excluded_segments:
            for item in spec.excluded_segments:
                resolved = _resolve_segment_ref_id(item, ordered_seg_ids)
                if resolved is not None:
                    excl_seg_ids.add(resolved)

    sample_mode = str(spec.flight_sample_mode or "dim").strip().lower()
    is_mask_mode = sample_mode == "mask"
    flight_row_keep, cleaned_status_full = _evaluate_flight_gates(
        df,
        flight_only=spec.flight_only,
        min_flight_fraction=spec.min_flight_fraction,
        flight_variance_threshold=spec.flight_variance_threshold,
        flight_gap_fill_ms=spec.flight_gap_fill_ms,
        flight_min_bout_ms=spec.flight_min_bout_ms,
        max_trial_flight_stops=spec.max_trial_flight_stops,
        max_run_flight_stops=spec.max_run_flight_stops,
        max_bout_stops=spec.max_bout_stops,
        max_run_stopped_trials=spec.max_run_stopped_trials,
        need_status=is_mask_mode,
    )

    tmp_status_col = "_tmp_cleaned_flight_status"
    work_df = df
    if is_mask_mode and cleaned_status_full is not None:
        work_df = df.copy()
        work_df[tmp_status_col] = cleaned_status_full
    if flight_row_keep is not None:
        if work_df is df:
            work_df = df.loc[flight_row_keep].copy()
        else:
            work_df = work_df.loc[flight_row_keep].copy()
        if len(work_df) == 0:
            empty_out = work_df.drop(columns=[tmp_status_col], errors="ignore")
            return FilterResult(empty_out, empty_out, None)

    def _clean_return(
        f_df: pd.DataFrame | None,
        s_df: pd.DataFrame | None,
        st_df: pd.DataFrame | None,
    ) -> FilterResult:
        if f_df is not None and tmp_status_col in f_df.columns:
            f_df = f_df.drop(columns=[tmp_status_col])
        if s_df is not None and tmp_status_col in s_df.columns:
            s_df = s_df.drop(columns=[tmp_status_col])
        return FilterResult(f_df, s_df, st_df)

    subset = subset_frame(
        work_df,
        configs=spec.configs,
        vrs=spec.vrs,
        fly_ids=spec.fly_ids,
        scenes=spec.scenes,
        folders=spec.folders,
        files=spec.files,
        animals=spec.animals,
        sex=spec.sex,
        comment=spec.comment,
        experimenter=spec.experimenter,
        step_name=spec.step_name,
        loop_index=spec.loop_index,
        swap_side=spec.swap_side,
        trial_range=spec.trial_range,
        step_range=spec.step_range,
        replicate_range=spec.replicate_range,
    )
    if len(subset) == 0:
        return _clean_return(subset, subset, None)

    has_seg_gate = flight_row_keep is not None
    if spec.exclude_empty_rigs and "_segment_empty_rig" in subset.columns:
        subset = subset[subset["_segment_empty_rig"].to_numpy(dtype=np.uint8) == 0].copy()
        has_seg_gate = True
    if len(subset) and excl_seg_ids:
        subset = subset[~subset["_seg_id"].astype("string").isin(excl_seg_ids)].copy()
        has_seg_gate = True
    if len(subset) and solo_seg_id is not None:
        subset = subset[subset["_seg_id"].astype("string") == solo_seg_id].copy()
        has_seg_gate = True
    if len(subset) == 0:
        return _clean_return(subset, subset, None)

    if _positive(spec.min_steering_var):
        thr = float(spec.min_steering_var)
        if "_segment_steering_var" in subset.columns:
            svar = pd.to_numeric(subset["_segment_steering_var"], errors="coerce").to_numpy(dtype=np.float64)
            subset = subset[np.isfinite(svar) & (svar >= thr)].copy()
        else:
            codes_s, starts_s, ends_s = _segment_codes_and_bounds(subset)
            kin_s = compute_pre_retention_kinematics(subset, starts_s, ends_s)
            keep_seg = np.isfinite(kin_s["steering_var"]) & (kin_s["steering_var"] >= thr)
            subset = subset[keep_seg[codes_s]].copy()
        has_seg_gate = True
        if len(subset) == 0:
            return _clean_return(subset, subset, None)

    subset_stats = None
    if stats is not None and len(stats):
        visible_ids = pd.Index(subset["_seg_id"].astype(str).unique())
        subset_stats = stats[stats["seg_id"].astype(str).isin(visible_ids)].copy()

    coord_space = str(spec.coordinate_space or "arena").strip().lower()
    space_disp_series = None
    space_dist_series = None
    if coord_space in ("sensor", "altitude") and (spec.displacement_range or spec.distance_walked_range):
        space_disp_series, space_dist_series = _space_displacement_and_distance(subset, coord_space)

    has_range = bool(
        has_seg_gate or spec.displacement_range or spec.distance_walked_range
        or spec.velocity_range)
    if spec.displacement_range:
        lo, hi = spec.displacement_range
        if space_disp_series is not None:
            keep_ids = space_disp_series[(space_disp_series >= lo) & (space_disp_series <= hi)].index
            subset = subset[subset["_seg_id"].astype(str).isin(keep_ids)].copy()
        else:
            subset_stats = subset_stats if subset_stats is not None else compute_segment_stats(subset)
            subset = filter_by_stat_range(subset, subset_stats, "displacement", lo, hi)
    if spec.distance_walked_range and len(subset):
        lo, hi = spec.distance_walked_range
        if space_dist_series is not None:
            keep_ids = space_dist_series[(space_dist_series >= lo) & (space_dist_series <= hi)].index
            subset = subset[subset["_seg_id"].astype(str).isin(keep_ids)].copy()
        else:
            subset_stats = subset_stats if subset_stats is not None else compute_segment_stats(subset)
            subset = filter_by_stat_range(subset, subset_stats, "distance_walked", lo, hi)
    if spec.velocity_range and len(subset):
        subset_stats = subset_stats if subset_stats is not None else compute_segment_stats(subset)
        lo, hi = spec.velocity_range
        subset = filter_by_stat_range(subset, subset_stats, "peak_velocity", lo, hi)
    if spec.resultant_range and len(subset):
        subset = _filter_resultant_range(
            subset, spec.resultant_range, spec.resultant_source, coord_space
        )
        has_range = True
    if has_range:
        if subset_stats is not None and len(subset):
            kept_ids = pd.Index(subset["_seg_id"].astype(str).unique())
            subset_stats = subset_stats[
                subset_stats["seg_id"].astype(str).isin(kept_ids)
            ].copy()
        elif len(subset):
            subset_stats = compute_segment_stats(subset)
        else:
            subset_stats = None
    elif compute_stats and subset_stats is None:
        subset_stats = compute_segment_stats(subset)
    elif not compute_stats:
        subset_stats = None

    if spec.local_time_range and len(subset):
        subset = _filter_local_time(subset, spec.local_time_range)
        if compute_stats:
            subset_stats = compute_segment_stats(subset) if len(subset) else None

    if len(subset) and (_positive(spec.vel_threshold) or _positive(spec.min_displacement) or _positive(spec.edge_trim_samples)):
        filtered = apply_filters(
            subset,
            spec.vel_threshold,
            spec.min_displacement,
            spec.edge_trim_samples,
            jump_buffer_seconds(spec.jump_buffer_ms),
            coordinate_space=coord_space,
        )
    else:
        filtered = subset

    if is_mask_mode and len(filtered) and tmp_status_col in filtered.columns:
        row_st = filtered[tmp_status_col].to_numpy(dtype=np.uint8)
        filtered = filtered.loc[row_st != 1].reset_index(drop=True)
        if subset_stats is not None:
            if len(filtered):
                kept_after_mask = pd.Index(filtered["_seg_id"].astype(str).unique())
                subset_stats = subset_stats[
                    subset_stats["seg_id"].astype(str).isin(kept_after_mask)
                ].copy()
            else:
                subset_stats = subset_stats.iloc[0:0].copy()

    return _clean_return(filtered, subset, subset_stats)


def group_frames(
    df: pd.DataFrame,
    group_by: str = "config",
    pool_mode: str = "separate",
    *,
    config_order: dict[str, int] | None = None,
    labeler=None,
) -> dict[str, pd.DataFrame]:
    """Split a frame into plot/analysis groups.

    `group_by="config"` uses config order when provided; other groupings keep
    input order via `groupby(..., sort=False)`.
    """

    if df is None or len(df) == 0:
        return {"All Data": df}
    if pool_mode == "pooled" or group_by == "all":
        return {"All Data": df}
    if group_by == "animal":
        keys = _animal_key_series(df)
        return {
            str(key): frame
            for key, frame in df.groupby(keys, sort=False, observed=True)
        }
    column = GROUP_BY_COLUMNS.get(group_by, "ConfigFile")
    if column not in df.columns:
        return {"All Data": df}
    if column == "ConfigFile":
        values = ordered_values(pd.unique(df[column]), config_order=config_order, labeler=labeler)
        return {str(value): df[df[column] == value] for value in values}
    return {
        str(key): frame
        for key, frame in df.groupby(column, sort=False, observed=True)
    }
