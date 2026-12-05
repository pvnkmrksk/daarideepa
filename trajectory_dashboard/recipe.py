"""Readable bridge from a native-dashboard view to the Python pipeline.

The browser exports ``daari-deepa-view/v1`` JSON.  This module deliberately
keeps the translation small and explicit so the same subset can be inspected,
modified, and plotted with Matplotlib or another publication workflow.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
from typing import Any, Mapping
from urllib.parse import parse_qs, urlparse

import pandas as pd

from .grouping import FilterResult, FilterSpec, filter_frame, group_frames
from .io import TrajectoryDataset, load_dataset


_FILTER_COLUMNS = {
    "config": "ConfigFile",
    "scene": "SceneName",
    "vr": "VR",
    "fly": "FlyID",
    "animal": "AnimalID",
    "folder": "SourceFolder",
    "file": "SourceFile",
    "sex": "Sex",
    "comment": "SessionComment",
    "experimenter": "ExperimenterName",
    "stepName": "StepName",
    "loopIndex": "LoopIndex",
    "swapSide": "SwapSide",
}


@dataclass(frozen=True)
class ViewRecipe:
    """Serializable browser view with a source and analysis state."""

    source: str
    state: Mapping[str, Any]
    filters_by_label: Mapping[str, list[str]]
    visuals: Mapping[str, Any]
    schema: str = "daari-deepa-view/v1"


@dataclass(frozen=True)
class RecipeResult:
    """Loaded data and transparent outputs corresponding to a view recipe."""

    recipe: ViewRecipe
    dataset: TrajectoryDataset
    filter_spec: FilterSpec
    filter_result: FilterResult
    groups: Mapping[str, pd.DataFrame]


def _json_param(query: Mapping[str, list[str]], key: str, default):
    try:
        return json.loads(query.get(key, [""])[0])
    except (json.JSONDecodeError, TypeError, IndexError):
        return default


def _parse_segment_ref(raw: Any) -> int | str | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if raw >= 0 else None
    text = str(raw).strip()
    if not text:
        return None
    try:
        idx = int(text)
        return idx if idx >= 0 else None
    except ValueError:
        return text


def _parse_nonneg_int(raw: Any) -> int | None:
    if raw is None or raw == "" or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return int(val)


def _parse_morph_ms(state: Mapping[str, Any], key: str, default_when_present: float) -> float:
    if key not in state:
        return 0.0
    raw = state.get(key)
    if raw is None or raw == "" or isinstance(raw, bool):
        return float(default_when_present)
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return float(default_when_present)
    if not math.isfinite(val):
        return float(default_when_present)
    return max(0.0, val)


def recipe_from_url(url: str) -> ViewRecipe:
    """Parse the analysis state persisted in a native-dashboard URL."""

    query = parse_qs(urlparse(str(url)).query)
    quality = _json_param(query, "quality", {})
    if not isinstance(quality, Mapping):
        quality = {}
    solo_raw = query.get("solo", [None])[0]
    solo_ref = _parse_segment_ref(solo_raw)
    excl_raw = _json_param(query, "excl", None)
    excl_list = (
        [ref for item in excl_raw if (ref := _parse_segment_ref(item)) is not None]
        if isinstance(excl_raw, list)
        else []
    )
    state: dict[str, Any] = {
        "filters": _json_param(query, "filters", {}),
        "ranges": _json_param(query, "ranges", {}),
        "panelOrders": _json_param(query, "order", {}),
        "groupBy": query.get("group", ["config"])[0],
        "colorBy": query.get("color", ["categorical"])[0],
        "coordinateSpace": query.get("coord", ["arena"])[0] or "arena",
        "angleSource": query.get("angle", ["orientation"])[0],
        "mirrorPool": query.get("mirror", ["0"])[0] == "1",
        **quality,
    }
    if solo_ref is not None:
        state["soloSegment"] = solo_ref
    if excl_list:
        state["excludedSegments"] = excl_list
    for url_key, state_key in (
        ("flightGapFillMs", "flightGapFillMs"),
        ("flightMinBoutMs", "flightMinBoutMs"),
        ("maxTrialFlightStops", "maxTrialFlightStops"),
        ("maxRunFlightStops", "maxRunFlightStops"),
        ("maxBoutStops", "maxBoutStops"),
        ("maxRunStoppedTrials", "maxRunStoppedTrials"),
        ("flightSampleMode", "flightSampleMode"),
    ):
        if state_key not in state and url_key in query and query[url_key]:
            state[state_key] = query[url_key][0]
    live_filters = _json_param(query, "liveFilters", None)
    filters_by_label = (
        {str(k): [str(x) for x in v] for k, v in live_filters.items() if isinstance(v, list)}
        if isinstance(live_filters, Mapping)
        else {}
    )
    return ViewRecipe(
        source=query.get("source", [""])[0],
        state=state,
        filters_by_label=filters_by_label,
        visuals={},
    )


def parse_view_recipe(value: str | Path | Mapping[str, Any]) -> ViewRecipe:
    """Read a recipe dictionary, JSON file/text, or native-dashboard URL."""

    if isinstance(value, Mapping):
        payload = dict(value)
    else:
        text = str(value)
        if text.startswith(("http://", "https://")):
            return recipe_from_url(text)
        if text.lstrip().startswith("{"):
            payload = json.loads(text)
        else:
            payload = json.loads(Path(text).read_text())
    schema = payload.get("schema", "")
    if schema != "daari-deepa-view/v1":
        raise ValueError("Expected a daari-deepa-view/v1 recipe")
    return ViewRecipe(
        source=str(payload.get("source", "")),
        state=payload.get("state") or {},
        filters_by_label=payload.get("filtersByLabel") if isinstance(payload.get("filtersByLabel"), Mapping) else {},
        visuals=payload.get("visuals") or {},
        schema=schema,
    )


def _category_values(frame: pd.DataFrame, key: str) -> list[str]:
    first = frame.drop_duplicates("_seg_id", keep="first")
    if key == "animal":
        fly = (
            first["FlyID"].astype("string")
            if "FlyID" in first.columns
            else pd.Series("unknown", index=first.index, dtype="string")
        )
        vr = (
            first["VR"].astype("string")
            if "VR" in first.columns
            else pd.Series("unknown", index=first.index, dtype="string")
        )
        return [str(value) for value in pd.unique(fly + "@" + vr)]
    column = _FILTER_COLUMNS[key]
    if column not in frame.columns:
        return ["unknown"]
    return [str(value) for value in pd.unique(first[column].astype("string"))]


def _selected_labels(recipe: ViewRecipe, dataset: TrajectoryDataset, key: str) -> tuple[str, ...] | None:
    if key in recipe.filters_by_label:
        explicit = recipe.filters_by_label.get(key)
        if isinstance(explicit, (list, tuple)):
            return tuple(str(v) for v in explicit)
    raw_filters = recipe.state.get("filters")
    if not isinstance(raw_filters, Mapping) or key not in raw_filters:
        return None
    codes = raw_filters.get(key)
    if codes is None:
        return None
    if not isinstance(codes, (list, tuple)):
        return None
    if len(codes) == 0:
        return ()
    if dataset.frame is None:
        return ()
    values = _category_values(dataset.frame, key)
    resolved: list[str] = []
    for code in codes:
        try:
            idx = int(code)
        except (TypeError, ValueError):
            continue
        if 0 <= idx < len(values):
            resolved.append(values[idx])
    return tuple(resolved)


def filter_spec_from_recipe(
    recipe: ViewRecipe,
    dataset: TrajectoryDataset,
) -> FilterSpec:
    """Translate browser state to the public, serializable ``FilterSpec``."""

    state = recipe.state
    ranges = state.get("ranges") or {}
    peak_range = ranges.get("peak")

    has_empty_rigs = bool(
        dataset.frame is not None
        and "_segment_empty_rig" in dataset.frame.columns
        and len(dataset.frame) > 0
        and int(dataset.frame["_segment_empty_rig"].max()) > 0
    )
    exclude_empty_rigs = bool(
        has_empty_rigs and state.get("excludeEmptyRigs", True) is not False
    )

    min_steer_raw = state.get("minSteeringVar")
    min_steering_var: float | None = None
    if min_steer_raw is not None and min_steer_raw != "":
        try:
            if float(min_steer_raw) > 0:
                min_steering_var = float(min_steer_raw)
        except (TypeError, ValueError):
            pass

    flight_only = bool(state.get("flightOnly"))
    min_flight_fraction: float | None = None
    if flight_only:
        raw_pct = state.get("minimumFlightPercent")
        try:
            pct = float(raw_pct) if raw_pct is not None and raw_pct != "" else 80.0
        except (TypeError, ValueError):
            pct = 80.0
        min_flight_fraction = max(0.0, min(1.0, pct / 100.0))

    f_var_raw = state.get("flightVarianceThreshold")
    flight_var_threshold: float | None = None
    if f_var_raw is not None and f_var_raw != "" and not isinstance(f_var_raw, bool):
        try:
            val = float(f_var_raw)
            if math.isfinite(val) and val >= 0:
                flight_var_threshold = val
        except (TypeError, ValueError):
            pass

    flight_gap_fill_ms = _parse_morph_ms(state, "flightGapFillMs", 250.0)
    flight_min_bout_ms = _parse_morph_ms(state, "flightMinBoutMs", 300.0)
    max_trial_flight_stops = _parse_nonneg_int(state.get("maxTrialFlightStops"))
    max_run_flight_stops = _parse_nonneg_int(state.get("maxRunFlightStops"))
    max_bout_stops = _parse_nonneg_int(state.get("maxBoutStops"))
    max_run_stopped_trials = _parse_nonneg_int(state.get("maxRunStoppedTrials"))

    raw_sample_mode = str(state.get("flightSampleMode") or "").strip().lower()
    if raw_sample_mode in ("dim", "mask", "full"):
        flight_sample_mode = raw_sample_mode
    elif state.get("dimNonFlying") is False:
        flight_sample_mode = "full"
    else:
        flight_sample_mode = "dim"

    solo_ref = _parse_segment_ref(state.get("soloSegmentId"))
    if solo_ref is None:
        solo_ref = _parse_segment_ref(state.get("soloSegment"))

    excl_refs: list[int | str] = []
    for key_name in ("excludedSegmentIds", "excludedSegments"):
        if excl_refs:
            break
        seq = state.get(key_name)
        if isinstance(seq, (list, tuple)):
            for item in seq:
                ref = _parse_segment_ref(item)
                if ref is not None and ref not in excl_refs:
                    excl_refs.append(ref)

    return FilterSpec(
        vel_threshold=state.get("jumpThreshold"),
        min_displacement=state.get("minDisplacement"),
        edge_trim_samples=int(state.get("edgeTrim") or 0),
        jump_buffer_ms=state.get("jumpBufferMs", 100),
        configs=_selected_labels(recipe, dataset, "config"),
        scenes=_selected_labels(recipe, dataset, "scene"),
        vrs=_selected_labels(recipe, dataset, "vr"),
        fly_ids=_selected_labels(recipe, dataset, "fly"),
        folders=_selected_labels(recipe, dataset, "folder"),
        files=_selected_labels(recipe, dataset, "file"),
        animals=_selected_labels(recipe, dataset, "animal"),
        sex=_selected_labels(recipe, dataset, "sex"),
        comment=_selected_labels(recipe, dataset, "comment"),
        experimenter=_selected_labels(recipe, dataset, "experimenter"),
        step_name=_selected_labels(recipe, dataset, "stepName"),
        loop_index=_selected_labels(recipe, dataset, "loopIndex"),
        swap_side=_selected_labels(recipe, dataset, "swapSide"),
        trial_range=tuple(ranges["trial"]) if ranges.get("trial") else None,
        step_range=tuple(ranges["step"]) if ranges.get("step") else None,
        replicate_range=tuple(ranges["replicate"]) if ranges.get("replicate") else None,
        local_time_range=tuple(ranges["time"]) if ranges.get("time") else None,
        resultant_range=tuple(ranges["resultant"]) if ranges.get("resultant") else None,
        resultant_source=state.get("angleSource", "orientation"),
        velocity_range=tuple(peak_range) if peak_range else None,
        displacement_range=tuple(ranges["displacement"]) if ranges.get("displacement") else None,
        distance_walked_range=tuple(ranges["distance"]) if ranges.get("distance") else None,
        coordinate_space=str(state.get("coordinateSpace") or "arena"),
        exclude_empty_rigs=exclude_empty_rigs,
        min_steering_var=min_steering_var,
        flight_only=flight_only,
        min_flight_fraction=min_flight_fraction,
        flight_variance_threshold=flight_var_threshold,
        flight_gap_fill_ms=flight_gap_fill_ms,
        flight_min_bout_ms=flight_min_bout_ms,
        max_trial_flight_stops=max_trial_flight_stops,
        max_run_flight_stops=max_run_flight_stops,
        max_bout_stops=max_bout_stops,
        max_run_stopped_trials=max_run_stopped_trials,
        flight_sample_mode=flight_sample_mode,
        solo_segment=solo_ref,
        excluded_segments=tuple(excl_refs) if excl_refs else None,
    )


def load_view_recipe(value: str | Path | Mapping[str, Any]) -> RecipeResult:
    """Load and filter the source represented by a browser recipe or URL."""

    recipe = parse_view_recipe(value)
    if not recipe.source:
        raise ValueError("The view recipe does not contain a data source")
    row_budget = max(0, int(os.environ.get("TRAJ_LOAD_ROW_BUDGET", "2000000")))
    dataset = load_dataset(
        recipe.source,
        row_budget=row_budget if row_budget > 0 else None,
        include_numeric=False,
    )
    if dataset.frame is None:
        raise ValueError(f"No trajectory rows matched {recipe.source!r}")
    spec = filter_spec_from_recipe(recipe, dataset)
    result = filter_frame(dataset.frame, spec, stats=dataset.stats)
    group_key = {"fly": "flyid", "file": "source_file"}.get(
        recipe.state.get("groupBy"), recipe.state.get("groupBy", "config")
    )
    groups = group_frames(result.filtered, group_by=group_key)
    return RecipeResult(recipe, dataset, spec, result, groups)
