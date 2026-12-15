"""CSV, config, and metadata loading for trajectory analysis."""

from __future__ import annotations

from dataclasses import dataclass
import concurrent.futures
import glob
import json
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlparse

import numpy as np
import pandas as pd

# The numerical reference pipeline assumes pandas 2 nanosecond timestamps and
# writable NumPy views. pandas 3 changes both contracts; reject it explicitly
# rather than silently reporting durations or velocities at the wrong scale.
if int(pd.__version__.split(".", 1)[0]) >= 3:
    raise ImportError(
        "daarideepa requires pandas 2.x. Install requirements-native.txt or "
        "requirements.txt; pandas 3 changes datetime units and view semantics."
    )

from .filters import compute_segment_stats
from .ingest import (
    discover_streaming_assets_configs,
    has_trajectory_columns,
    is_appledouble_name,
    is_candidate_csv,
    is_virtual_clone_vr,
    preflight_csv_files,
    read_text_safe,
)


REQUIRED_COLUMNS = [
    "Current Time",
    "CurrentTrial",
    "CurrentStep",
    "GameObjectPosX",
    "GameObjectPosZ",
]


_VR_RE = re.compile(r"(?<![A-Za-z0-9])VR\s*0*([0-9]+)(?![A-Za-z0-9])", re.IGNORECASE)
_FILENAME_ID_RE = re.compile(r"(?:^|[_-])ID([A-Za-z0-9-]+)(?:$|[_.-])", re.IGNORECASE)
SORT_COLUMNS = ["SourceFolder", "SourceFile", "CurrentTrial", "CurrentStep", "Current Time"]
SCENE_COLUMN_PRIORITY = (
    "SceneName",
    "CurrentSequenceScene",
    "Scene",
    "CurrentScene",
    "SequenceScene",
)
_MISSING_SCENE_LABELS = frozenset({"", "nan", "none", "null", "unknown", "n/a", "na"})
_PLACEHOLDER_FLY_IDS = frozenset({
    "", "nan", "none", "null", "unknown", "0", "0.0",
    "ant id", "fly id", "animal id", "id",
})
_PLACEHOLDER_COMMENTS = frozenset({
    "", "nan", "none", "null", "unknown", "n/a", "na", "comments", "comment",
})
_PLACEHOLDER_EXPERIMENTERS = frozenset({
    "", "nan", "none", "null", "unknown", "n/a", "na",
    "experimenter name", "experimenter",
})
_PLACEHOLDER_SEX = frozenset({
    "", "nan", "none", "null", "unknown", "n/a", "na", "sex",
})
FLIGHT_COLUMNS = ("flightDetected", "flightVarianceRadiansSquared", "flightThresholdRadiansSquared")
TELEMETRY_EXTRA_COLUMNS = (
    "GameObjectPosY",
    "SensPosX", "SensPosY", "SensPosZ",
    "SensRotY", "SensRotXRad", "SensRotYRad", "SensRotZRad",
    "stepIndex", "stepName", "loopIndex", "cumulativeStep",
    "swapElapsedSec", "swapWallClock", "grayAtTrialStart", "blackSideAtTrialStart",
)
_ANALYSIS_LOAD_COLUMNS = frozenset({
    *REQUIRED_COLUMNS,
    *SCENE_COLUMN_PRIORITY,
    *FLIGHT_COLUMNS,
    *TELEMETRY_EXTRA_COLUMNS,
    "ConfigFile", "VR", "Sex", "GameObjectRotY",
    "FlyID", "FlyId", "fly_id", "flyid", "Fly ID",
    "AnimalID", "AnimalId", "animal_id", "Animal ID",
})


@dataclass(frozen=True)
class TrajectoryDataset:
    """Loaded trajectory data and folder metadata.

    Attributes:
        frame: Row-level samples sorted so each `_seg_id` is contiguous.
        stats: Per-segment summary table from `compute_segment_stats`.
        metadata: One metadata dictionary per source folder.
        pattern: The file, folder, or glob used to load the data.
    """

    frame: pd.DataFrame | None
    stats: pd.DataFrame | None
    metadata: list[dict]
    pattern: str


def _normalize_source_pattern(pattern: str) -> str:
    """Normalize pasted paths, quotes, file:// URIs, ~ home prefixes, and escaped spaces."""

    text = str(pattern or "").strip()
    if not text:
        return ""
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        text = text[1:-1].strip()
    if text == "daarideepa:demo":
        return str(Path(__file__).resolve().parents[1] / "examples" / "demo")
    if text.lower().startswith("file://"):
        parsed = urlparse(text)
        decoded = unquote(parsed.path or "")
        if parsed.netloc and parsed.netloc.lower() != "localhost":
            decoded = f"//{parsed.netloc}{decoded}"
        elif os.name == "nt" and len(decoded) >= 3 and decoded[0] == "/" and decoded[2] == ":":
            decoded = decoded[1:]
        text = decoded
    text = os.path.expanduser(text)
    if not os.path.exists(text) and "\\ " in text:
        unescaped = re.sub(r"\\([ ()'\"&;,])", r"\1", text)
        if os.path.exists(unescaped):
            text = unescaped
    return text


def find_csv_files(pattern: str) -> list[str]:
    """Resolve a file, folder, or glob into CSV file paths (excluding ``._*`` AppleDouble)."""

    pattern = _normalize_source_pattern(pattern)
    if not pattern:
        return []
    if os.path.isfile(pattern):
        return [pattern] if pattern.lower().endswith((".csv", ".csv.gz")) and not is_appledouble_name(pattern) else []
    if os.path.isdir(pattern):
        root = Path(pattern)
        resolved_root = root.resolve()

        def inside(path: Path) -> bool:
            if is_appledouble_name(path.name):
                return False
            try:
                return os.path.commonpath(
                    (str(resolved_root), str(path.resolve()))
                ) == str(resolved_root)
            except (OSError, ValueError):
                return False

        found = sorted(
            Path(folder, name) for folder, _, names in os.walk(root)
            for name in names if name.lower().endswith((".csv", ".csv.gz"))
            and inside(Path(folder, name))
        )
        return [str(path) for path in found if path.is_file()]
    found = sorted(glob.glob(pattern, recursive=True))
    if not found and not pattern.endswith((".csv", ".csv.gz")):
        found = sorted({
            *glob.glob(pattern + ".csv", recursive=True),
            *glob.glob(pattern + ".csv.gz", recursive=True),
        })
    return [
        path for path in found
        if path.lower().endswith((".csv", ".csv.gz"))
        and not is_appledouble_name(path)
        and os.path.isfile(path)
    ]


def loads_tolerant(text: str | None):
    """Parse JSON with a small tolerance for Unity-style trailing commas."""

    if not text:
        return None
    try:
        return json.loads(text)
    except Exception:
        try:
            return json.loads(re.sub(r",(\s*[}\]])", r"\1", text))
        except Exception:
            return None


def _find_sequence_config(csv_dir: str, csv_basename: str) -> str | None:
    parts = csv_basename.split("_")
    prefixes = ["_".join(parts[:2]), "_".join(parts[:3]), parts[0]] if len(parts) >= 2 else [parts[0]]
    for prefix in prefixes:
        path = os.path.join(csv_dir, f"{prefix}_ControlScene_sequenceConfig.json")
        if not is_appledouble_name(path) and os.path.exists(path):
            return path
    # Fallback: single sequenceConfig in folder
    try:
        hits = sorted(
            os.path.join(csv_dir, name)
            for name in os.listdir(csv_dir)
            if name.endswith("_sequenceConfig.json") and not is_appledouble_name(name)
        )
        if len(hits) == 1:
            return hits[0]
    except OSError:
        pass
    return None


def _find_fly_metadata(csv_dir: str) -> str | None:
    """Find fly/animal metadata beside a CSV, skipping AppleDouble ``._*`` sidecars."""

    folder = Path(csv_dir)
    for pattern in (
        "*AnimalMetaData.json",
        "*AnimalMetadata.json",
        "animal_metadata.json",
        "*FlyMetaData.json",
        "*metadata.json",
    ):
        try:
            hits = sorted(
                p for p in folder.glob(pattern)
                if not is_appledouble_name(p.name) and p.is_file()
            )
        except OSError:
            hits = []
        if hits:
            return str(hits[0])
    return None


def _find_system_config(csv_dir: str) -> str | None:
    try:
        hits = sorted(
            os.path.join(csv_dir, name)
            for name in os.listdir(csv_dir)
            if "system_config" in name.lower()
            and name.lower().endswith(".json")
            and not is_appledouble_name(name)
        )
        return hits[0] if hits else None
    except OSError:
        return None


def _active_vrs_from_system_config(data: object) -> set[str]:
    if not isinstance(data, dict):
        return set()
    configs = data.get("configs")
    if not isinstance(configs, list):
        return set()
    active = set()
    for item in configs:
        if isinstance(item, dict):
            vr = _normalise_vr(item.get("vrId") or item.get("VR") or item.get("vr"))
            if vr:
                active.add(vr)
    return active


def _normalise_vr(value) -> str | None:
    """Return a canonical VR label such as ``VR2`` from filenames or CSV text."""

    if value is None:
        return None
    if not isinstance(value, str):
        try:
            value = str(value)
        except Exception:
            return None
    match = _VR_RE.search(value)
    if not match:
        return None
    return f"VR{int(match.group(1))}"


def _vr_from_frame(df: pd.DataFrame) -> str | None:
    if "VR" not in df.columns:
        return None
    col = df["VR"]
    values = col.cat.categories if isinstance(col.dtype, pd.CategoricalDtype) else col.dropna().unique()[:10]
    for value in values:
        vr = _normalise_vr(str(value))
        if vr:
            return vr
    return None


def _frame_is_virtual_clone(df: pd.DataFrame) -> bool:
    if "VR" not in df.columns:
        return False
    col = df["VR"]
    values = col.cat.categories if isinstance(col.dtype, pd.CategoricalDtype) else col.dropna().unique()[:5]
    for value in values:
        if is_virtual_clone_vr(value):
            return True
    return False


def _session_label(csv_base: str) -> str:
    stem = Path(csv_base).stem
    if stem.lower().endswith(".csv"):
        stem = Path(stem).stem
    stem = stem.strip("_ ")
    match = re.match(r"^(\d{8}_\d{6})", stem)
    return match.group(1) if match else stem


def _filename_animal_id(csv_base: str) -> str | None:
    stem = Path(csv_base).stem
    match = _FILENAME_ID_RE.search(stem)
    if not match:
        return None
    cleaned = _clean_id_value(match.group(1))
    return cleaned


def _fallback_fly_id(csv_base: str, vr_number: str | None) -> str:
    explicit_fn_id = _filename_animal_id(csv_base)
    if explicit_fn_id:
        return explicit_fn_id
    session = _session_label(csv_base)
    return f"{session}:{vr_number}" if vr_number else session


def _clean_id_value(value) -> str | None:
    if value is None or pd.isna(value):
        return None
    text = str(value).strip()
    if text.lower() in _PLACEHOLDER_FLY_IDS:
        return None
    return text


def _clean_meta_text(value: object, placeholders: frozenset[str]) -> str:
    if value is None or pd.isna(value):
        return "unknown"
    text = re.sub(r"\s+", " ", str(value)).strip()
    if not text or text.lower() in placeholders:
        return "unknown"
    return text


def _clean_row_series_text(series: pd.Series, *, default: str = "unknown") -> pd.Series:
    """Fast dictionary-based text normalization for low-cardinality CSV columns."""

    cat = series.astype("category")
    cleaned_map = {}
    for val in cat.cat.categories:
        txt = str(val).strip()
        if not txt or txt.lower() in _MISSING_SCENE_LABELS:
            cleaned_map[val] = default
        else:
            cleaned_map[val] = txt
    mapped = cat.map(cleaned_map)
    return mapped.astype("string").fillna(default)


def _scene_name_from_frame(df: pd.DataFrame) -> pd.Series:
    """Resolve row-level scene labels via fast categorical dictionary lookup."""

    resolved: pd.Series | None = None
    for column in SCENE_COLUMN_PRIORITY:
        if column not in df.columns:
            continue
        cat = df[column].astype("category")
        valid_cats = {}
        for raw_cat in cat.cat.categories:
            s = str(raw_cat).strip()
            if s and s.lower() not in _MISSING_SCENE_LABELS:
                valid_cats[raw_cat] = s
        if not valid_cats:
            continue
        candidate = cat.map(valid_cats).astype("string")
        resolved = candidate if resolved is None else resolved.fillna(candidate)
        if resolved.notna().all():
            break
    if resolved is None:
        return pd.Series("unknown", index=df.index, dtype="string")
    return resolved.fillna("unknown")


def _modal_label_per_segment(df: pd.DataFrame, column: str, *, default: str = "unknown") -> None:
    """Stabilize a categorical/string column to one modal value per `_seg_id`."""

    if len(df) == 0 or "_seg_id" not in df or column not in df:
        return
    col = df[column]
    if col.nunique(dropna=False) <= 1:
        val = str(col.iloc[0]) if len(col) and pd.notna(col.iloc[0]) else default
        df[column] = pd.Series(val or default, index=df.index, dtype="string")
        return
    counts = df.groupby(["_seg_id", column], sort=False, observed=True).size()
    if counts.empty:
        return
    winners = counts.groupby(level=0, sort=False, observed=True).idxmax()
    winner_index = pd.MultiIndex.from_tuples(winners.to_numpy())
    winner_by_segment = pd.Series(
        winner_index.get_level_values(1).astype(str).to_numpy(),
        index=winners.index,
        dtype="string",
    )
    seg_str = df["_seg_id"].astype("string")
    col_str = col.astype("string")
    df[column] = seg_str.map(winner_by_segment).fillna(col_str).fillna(default).astype("string")


def _stabilise_scene_per_segment(df: pd.DataFrame) -> None:
    """Assign each segment its modal scene without per-segment Python loops."""

    _modal_label_per_segment(df, "SceneName", default="unknown")


def _fly_id_from_frame(df: pd.DataFrame) -> pd.Series | None:
    """Return a FlyID-like column already present in a CSV, if any."""

    candidates = (
        "AnimalID", "AnimalId", "animal_id", "Animal ID",
        "FlyID", "FlyId", "fly_id", "flyid", "Fly ID",
    )
    for col in candidates:
        if col not in df.columns:
            continue
        cat = df[col].astype("category")
        valid_map = {
            raw: cleaned
            for raw in cat.cat.categories
            if (cleaned := _clean_id_value(raw)) is not None
        }
        if valid_map:
            return cat.map(valid_map).astype("string").fillna("unknown")
    return None


def _metadata_flies(meta) -> list[dict]:
    if not isinstance(meta, dict):
        return []
    for key in ("Animals", "animals", "Flies", "flies", "FlyMetaData", "fly_metadata"):
        flies = meta.get(key)
        if isinstance(flies, list):
            return [fly for fly in flies if isinstance(fly, dict)]
    return []


def _lookup_fly(meta, vr_number: str | None) -> dict | None:
    if not vr_number:
        return None
    for fly in _metadata_flies(meta):
        if _normalise_vr(fly.get("VR")) == vr_number:
            return fly
    return None


def assign_trial_index(df: pd.DataFrame | None) -> pd.DataFrame | None:
    """Add a 1-based per-file segment ordinal used for early/late trial windows."""

    if df is None or len(df) == 0 or "_seg_id" not in df.columns:
        return df
    seg_col = df["_seg_id"]
    raw = seg_col.cat.codes.to_numpy() if isinstance(seg_col.dtype, pd.CategoricalDtype) else seg_col.to_numpy()
    starts = np.empty(len(df), dtype=np.int32)
    starts[0] = 1
    if len(df) > 1:
        starts[1:] = (raw[1:] != raw[:-1]).astype(np.int32)
    if "_multi_rig" in df:
        df["TrialIndex"] = pd.Series(starts, index=df.index).groupby(
            [df["SourceFile"], df["VR"]], sort=False, observed=True
        ).cumsum()
        return df
    seg_ord = np.cumsum(starts, dtype=np.int32)
    if "SourceFile" in df.columns:
        sf_col = df["SourceFile"]
        sf_raw = sf_col.cat.codes.to_numpy() if isinstance(sf_col.dtype, pd.CategoricalDtype) else sf_col.to_numpy()
        file_breaks = np.flatnonzero(sf_raw[1:] != sf_raw[:-1]) + 1 if len(df) > 1 else np.zeros(0, dtype=np.int64)
        f_starts = np.concatenate((np.array([0], dtype=np.int64), file_breaks))
        f_ends = np.concatenate((f_starts[1:], np.array([len(df)], dtype=np.int64)))
        # Verify files are contiguous; otherwise fallback to groupby transform
        if len(f_starts) == int(df["SourceFile"].nunique()):
            first_per_row = np.repeat(seg_ord[f_starts], f_ends - f_starts)
            df["TrialIndex"] = (seg_ord - first_per_row + 1).astype("int32")
            return df
        first_in_file = pd.Series(seg_ord, index=df.index).groupby(
            df["SourceFile"], sort=False, observed=True
        ).transform("first").to_numpy(dtype=np.int32)
        df["TrialIndex"] = (seg_ord - first_in_file + 1).astype("int32")
    else:
        df["TrialIndex"] = seg_ord
    return df


def _split_inner_sequences(df: pd.DataFrame) -> None:
    """Detect per-rig MATREX resets in acquisition order, before sampling or sorting.

    DynamicSequenceController calls SetStep on each rig at ResetVR. Ordinary
    loggers also emit these fields, but keep (-1, 0, 0) throughout. Count
    changes within the original file/trial/step so a restarted counter or a
    repeated step name never reconnects an earlier path.
    """
    markers = {}
    for column in ("stepIndex", "loopIndex", "cumulativeStep"):
        if column in df:
            values = pd.to_numeric(df[column], errors="coerce")
            if values.nunique() > 1:
                markers[column] = values
    if "StepName" in df and not {"stepIndex", "cumulativeStep"}.intersection(markers):
        names = df["StepName"].replace("unknown", pd.NA)
        if names.nunique() > 1:
            markers["name"] = names
    if not markers and "_multi_rig" not in df:
        return
    outer = df["_seg_id"].cat.codes
    if "_multi_rig" in df:
        outer = df.groupby([outer, "VR"], sort=False, observed=True).ngroup()
    runs = pd.Series(0, index=df.index, dtype="int32")
    if markers:
        states = pd.DataFrame(markers)
        if states.isna().any().any():
            states = states.groupby(outer, sort=False).ffill()
        previous = states.groupby(outer, sort=False).shift()
        changed = (previous.notna() & states.ne(previous)).any(axis=1)
        if changed.any():
            runs = changed.groupby(outer, sort=False).cumsum().astype("int32")
        elif "_multi_rig" not in df:
            return
    if "_multi_rig" in df:
        runs = df.groupby(["VR", runs], sort=False, observed=True).ngroup().astype("int32")
    df["_inner_run"] = runs
    _rebuild_segment_ids(df)


def _rebuild_segment_ids(df: pd.DataFrame) -> None:
    """Build file/trial/step IDs, preserving inner runs across source and trial remaps."""

    if len(df) == 0:
        df["_seg_id"] = pd.Series(dtype="category")
        return
    trials = pd.to_numeric(df["CurrentTrial"], errors="coerce").fillna(0).to_numpy(dtype=np.int64)
    steps = pd.to_numeric(df["CurrentStep"], errors="coerce").fillna(0).to_numpy(dtype=np.int64)
    inner = df["_inner_run"].fillna(0).to_numpy(dtype=np.int32) if "_inner_run" in df else None

    sf = df["SourceFile"]
    if isinstance(sf.dtype, pd.CategoricalDtype):
        sf_codes = sf.cat.codes.to_numpy(dtype=np.int64)
        sf_cats = [str(v) for v in sf.cat.categories]
    else:
        sf_codes_raw, sf_uniques = pd.factorize(sf, sort=False)
        sf_codes = sf_codes_raw.astype(np.int64, copy=False)
        sf_cats = [str(v) for v in sf_uniques]

    # Fast path when rows are already grouped or few unique combinations exist:
    # detect run boundaries first, then factorize only the run heads!
    same_prev = np.zeros(len(df), dtype=bool)
    if len(df) > 1:
        same_prev[1:] = (
            (sf_codes[1:] == sf_codes[:-1])
            & (trials[1:] == trials[:-1])
            & (steps[1:] == steps[:-1])
        )
        if inner is not None:
            same_prev[1:] &= inner[1:] == inner[:-1]
    run_starts = np.flatnonzero(~same_prev)
    run_ends = np.concatenate((run_starts[1:], np.array([len(df)], dtype=np.int64)))
    run_lens = run_ends - run_starts

    head_sf = sf_codes[run_starts]
    head_tr = trials[run_starts]
    head_st = steps[run_starts]
    head_inner = inner[run_starts] if inner is not None else np.zeros(len(run_starts), dtype=np.int32)
    head_tuples = pd.MultiIndex.from_arrays([head_sf, head_tr, head_st, head_inner])
    head_codes, uniques = pd.factorize(head_tuples, sort=False)
    labels = [
        f"{sf_cats[int(u_sf)]}_T{int(u_tr)}_S{int(u_st)}"
        + (f"_R{int(run)}" if run else "")
        for u_sf, u_tr, u_st, run in uniques
    ]
    row_codes = np.repeat(head_codes, run_lens)
    df["_seg_id"] = pd.Categorical.from_codes(row_codes, categories=labels)


def concatenate_restarted_trials(df: pd.DataFrame | None) -> pd.DataFrame | None:
    """Make genuinely restarted files for the same real animal continue trial numbering.

    To avoid corrupting interleaved multi-scene protocols (e.g. ``NavRug`` or
    ``Longrun`` recording 4 parallel scene CSVs over overlapping wall-clock spans)
    or merging placeholder/fallback IDs (``session:VR``, ``VR="unknown"``), trial
    concatenation requires:
    1. A real non-fallback ``FlyID`` and a known ``VR`` rig;
    2. Matching primary ``SceneName``; and
    3. Strictly non-overlapping wall-clock intervals (``next_start >= prev_end``).
    """

    needed = {"FlyID", "VR", "SourceFile", "CurrentTrial", "Current Time"}
    if df is None or len(df) == 0 or not needed.issubset(df.columns):
        return df
    if df["SourceFile"].nunique(dropna=True) <= 1:
        return df

    _, starts, ends = _segment_bounds_fast(df)
    # Aggregate at segment-head / file level rather than scanning 2M strings in Python
    sf_col = df["SourceFile"]
    sf_raw = sf_col.cat.codes.to_numpy() if isinstance(sf_col.dtype, pd.CategoricalDtype) else sf_col.to_numpy()
    file_breaks = np.flatnonzero(sf_raw[1:] != sf_raw[:-1]) + 1
    f_starts = np.concatenate((np.array([0], dtype=np.int64), file_breaks))
    f_ends = np.concatenate((f_starts[1:], np.array([len(df)], dtype=np.int64)))

    if len(f_starts) == int(df["SourceFile"].nunique(dropna=True)):
        t_ns = df["Current Time"].astype("int64", copy=False).to_numpy(dtype=np.int64)
        tr_num = pd.to_numeric(df["CurrentTrial"], errors="coerce").to_numpy(dtype=np.float64)
        min_t = np.minimum.reduceat(t_ns, f_starts)
        max_t = np.maximum.reduceat(t_ns, f_starts)
        tr_min = np.minimum.reduceat(tr_num, f_starts)
        tr_max = np.maximum.reduceat(tr_num, f_starts)
        fly_vals = df["FlyID"].iloc[f_starts].astype(str).to_numpy()
        vr_vals = df["VR"].iloc[f_starts].astype(str).to_numpy()
        sf_vals = df["SourceFile"].iloc[f_starts].astype(str).to_numpy()
        sc_vals = (
            df["SceneName"].iloc[f_starts].astype(str).to_numpy()
            if "SceneName" in df.columns
            else np.full(len(f_starts), "unknown", dtype=object)
        )
        placeholder_vals = (
            df["_placeholder_id"].iloc[f_starts].to_numpy(dtype=bool)
            if "_placeholder_id" in df.columns
            else np.zeros(len(f_starts), dtype=bool)
        )
        files = pd.DataFrame({
            "fly": fly_vals,
            "vr": vr_vals,
            "scene": sc_vals,
            "SourceFile": sf_vals,
            "start_ns": min_t,
            "end_ns": max_t,
            "trial_min": tr_min,
            "trial_max": tr_max,
            "placeholder": placeholder_vals,
        })
    else:
        files = (
            pd.DataFrame({
                "fly": df["FlyID"].astype(str),
                "vr": df["VR"].astype(str),
                "scene": df["SceneName"].astype(str) if "SceneName" in df.columns else "unknown",
                "SourceFile": df["SourceFile"].astype(str),
                "time_ns": df["Current Time"].astype("int64", copy=False),
                "trial": pd.to_numeric(df["CurrentTrial"], errors="coerce"),
                "placeholder": df["_placeholder_id"].to_numpy(dtype=bool) if "_placeholder_id" in df.columns else False,
            })
            .groupby("SourceFile", sort=False, observed=True)
            .agg(
                fly=("fly", "first"),
                vr=("vr", "first"),
                scene=("scene", "first"),
                start_ns=("time_ns", "min"),
                end_ns=("time_ns", "max"),
                trial_min=("trial", "min"),
                trial_max=("trial", "max"),
                placeholder=("placeholder", "any"),
            )
            .reset_index()
        )

    if files.empty:
        return df

    # One file-wide trial offset cannot represent several independent rigs.
    if "_multi_rig" in df:
        combined = df.loc[df["_multi_rig"].eq(True), "SourceFile"].unique()
        files = files.loc[~files["SourceFile"].isin(combined)]

    # Filter out unknown VRs, placeholder IDs, and session:VR fallback IDs
    valid_mask = (
        ~files["placeholder"]
        & (files["vr"] != "unknown")
        & (files["fly"] != "unknown")
        & (~files["fly"].str.contains(":", regex=False))
    )
    valid_files = files.loc[valid_mask].copy()
    if len(valid_files) <= 1:
        return df

    valid_files["group_key"] = valid_files["fly"] + "@" + valid_files["vr"] + "::" + valid_files["scene"]
    valid_files.sort_values(["group_key", "start_ns", "SourceFile"], kind="mergesort", inplace=True)

    file_offsets: dict[str, float] = {}
    for _, group in valid_files.groupby("group_key", sort=False):
        if len(group) <= 1:
            continue
        running_max: float | None = None
        prev_end_ns: int | None = None
        for row in group.itertuples(index=False):
            lo = float(row.trial_min)
            hi = float(row.trial_max)
            offset = 0.0
            if (
                running_max is not None
                and prev_end_ns is not None
                and int(row.start_ns) >= int(prev_end_ns)
                and lo <= running_max
            ):
                offset = running_max - lo + 1.0
            if offset:
                file_offsets[str(row.SourceFile)] = offset
            adjusted_hi = hi + offset
            running_max = adjusted_hi if running_max is None else max(running_max, adjusted_hi)
            prev_end_ns = int(row.end_ns) if prev_end_ns is None else max(prev_end_ns, int(row.end_ns))

    if not file_offsets:
        return df

    if "OriginalCurrentTrial" not in df.columns:
        df["OriginalCurrentTrial"] = df["CurrentTrial"]
    sf_series = df["SourceFile"]
    if isinstance(sf_series.dtype, pd.CategoricalDtype):
        cat_offsets = np.array(
            [file_offsets.get(str(cat), 0.0) for cat in sf_series.cat.categories],
            dtype=np.float64,
        )
        offset_arr = cat_offsets[sf_series.cat.codes.to_numpy()]
    else:
        offset_arr = sf_series.astype(str).map(file_offsets).fillna(0.0).to_numpy(dtype=np.float64)
    df["CurrentTrial"] = pd.to_numeric(df["CurrentTrial"], errors="coerce") + offset_arr
    _rebuild_segment_ids(df)
    return df


def _segment_bounds_fast(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    seg_col = df["_seg_id"]
    raw = seg_col.cat.codes.to_numpy() if isinstance(seg_col.dtype, pd.CategoricalDtype) else seg_col.to_numpy()
    breaks = np.flatnonzero(raw[1:] != raw[:-1]).astype(np.int64) + 1 if len(df) > 1 else np.zeros(0, dtype=np.int64)
    starts = np.concatenate((np.array([0], dtype=np.int64), breaks))
    ends = np.concatenate((starts[1:], np.array([len(df)], dtype=np.int64)))
    return raw, starts, ends


def is_segment_time_sorted(df: pd.DataFrame | None) -> bool:
    """Return True when each `_seg_id` is one contiguous time-sorted block."""

    if df is None or len(df) < 2 or "_seg_id" not in df.columns:
        return True
    _, starts, _ = _segment_bounds_fast(df)
    if len(starts) != int(df["_seg_id"].nunique()):
        return False
    # Also verify SourceFile blocks are contiguous when SourceFile exists
    if "SourceFile" in df.columns:
        sf_col = df["SourceFile"]
        sf_raw = sf_col.cat.codes.to_numpy() if isinstance(sf_col.dtype, pd.CategoricalDtype) else sf_col.to_numpy()
        sf_starts = 1 + int(np.count_nonzero(sf_raw[1:] != sf_raw[:-1]))
        if sf_starts != int(df["SourceFile"].nunique()):
            return False
    time_values = df["Current Time"]
    if not (
        pd.api.types.is_datetime64_any_dtype(time_values.dtype)
        or isinstance(time_values.dtype, pd.DatetimeTZDtype)
    ):
        time_values = pd.to_datetime(time_values, errors="coerce", utc=True)
    t = time_values.astype("int64", copy=False).to_numpy(dtype=np.int64)
    is_start = np.zeros(len(df), dtype=bool)
    is_start[starts] = True
    same_segment = ~is_start[1:]
    return not bool(np.any(np.diff(t)[same_segment] < 0))


def sort_frame_for_segments(df: pd.DataFrame) -> pd.DataFrame:
    """Ensure segment rows are contiguous and sorted chronologically per file, then assign TrialIndex.

    Unlike sorting numerically by ``(CurrentTrial, CurrentStep)`` (which flips
    ``TrialIndex`` whenever Step 2 ran chronologically before Step 0 and a 1ms
    timestamp jitter triggers sorting), this orders segments within each
    ``SourceFile`` by their true ``seg_min_time`` using stable ``mergesort``.
    """

    if len(df) >= 2 and not is_segment_time_sorted(df):
        time_values = df["Current Time"]
        if not pd.api.types.is_datetime64_any_dtype(time_values.dtype):
            time_values = pd.to_datetime(time_values, errors="coerce", utc=True).dt.tz_localize(None)
        t_ns = time_values.astype("int64", copy=False).to_numpy(dtype=np.int64)

        sf = df["SourceFile"] if "SourceFile" in df.columns else pd.Series("", index=df.index)
        sf_codes = (
            sf.cat.codes.to_numpy(dtype=np.int64)
            if isinstance(sf.dtype, pd.CategoricalDtype)
            else pd.factorize(sf, sort=False)[0].astype(np.int64)
        )
        seg = df["_seg_id"]
        seg_codes = (
            seg.cat.codes.to_numpy(dtype=np.int64)
            if isinstance(seg.dtype, pd.CategoricalDtype)
            else pd.factorize(seg, sort=False)[0].astype(np.int64)
        )
        n_segs = int(seg_codes.max()) + 1 if len(seg_codes) else 0
        seg_min_t = np.full(n_segs, np.iinfo(np.int64).max, dtype=np.int64)
        np.minimum.at(seg_min_t, seg_codes, t_ns)
        row_seg_min_t = seg_min_t[seg_codes]

        order = np.lexsort((t_ns, seg_codes, row_seg_min_t, sf_codes))
        df = df.iloc[order].copy()
    df.reset_index(drop=True, inplace=True)
    assign_trial_index(df)
    return df


def load_folder_metadata(folder: str) -> dict:
    """Load sequence order, fly/animal metadata, system_config, and scene JSONs for a folder."""

    meta = {
        "folder": folder,
        "folder_label": os.path.basename(os.path.normpath(folder)),
        "configs": {},
        "sequence_order": [],
        "fly_metadata": None,
        "system_config": None,
        "active_vrs": [],
    }
    metadata_path = _find_fly_metadata(folder)
    try:
        json_paths = sorted(
            p for p in Path(folder).glob("*.json")
            if not is_appledouble_name(p.name) and p.is_file()
        )
    except OSError:
        json_paths = []

    for path in json_paths:
        text = read_text_safe(path)
        if not text:
            continue
        data = loads_tolerant(text)
        if data is None:
            continue
        lname = path.name.lower()
        if "metadata" in lname:
            if str(path) == metadata_path or meta["fly_metadata"] is None:
                if str(path) == metadata_path:
                    meta["fly_metadata"] = data
                    meta["animal_metadata"] = data
        elif "sequenceconfig" in lname:
            order = []
            for seq in data.get("sequences", []) if isinstance(data, dict) else []:
                cfg = seq.get("parameters", {}).get("configFile") if isinstance(seq, dict) else None
                if cfg and cfg not in order:
                    order.append(cfg)
            meta["sequence_order"].extend(order)
        elif "system_config" in lname:
            meta["system_config"] = data
            meta["active_vrs"] = sorted(_active_vrs_from_system_config(data))
        else:
            meta["configs"][path.name] = data
    return meta


def _sequence_mapping(path: str | None) -> dict[int, str]:
    if not path:
        return {}
    data = loads_tolerant(read_text_safe(path))
    if not isinstance(data, dict):
        return {}
    mapping = {}
    for i, seq in enumerate(data.get("sequences", [])):
        cfg = seq.get("parameters", {}).get("configFile") if isinstance(seq, dict) else None
        if cfg:
            mapping[i] = cfg
    return mapping


def _parse_timestamps_utc_naive(series: pd.Series) -> pd.Series:
    """Fast ISO8601-first UTC timestamp parsing with mixed-format fallback."""

    try:
        parsed = pd.to_datetime(series, errors="coerce", utc=True, format="ISO8601")
    except (TypeError, ValueError):
        try:
            parsed = pd.to_datetime(series, errors="coerce", utc=True, format="mixed")
        except (TypeError, ValueError):
            parsed = pd.to_datetime(series, errors="coerce", utc=True)
    return parsed.dt.tz_localize(None)


def _apply_rig_metadata(df: pd.DataFrame, csv_dir: str, csv_base: str, vr_number: str | None) -> None:
    """Apply the shared rig identity and metadata rules to one animal stream."""
    df["VR"] = vr_number or "unknown"

    sys_cfg_path = _find_system_config(csv_dir)
    active_vrs = (
        _active_vrs_from_system_config(loads_tolerant(read_text_safe(sys_cfg_path)))
        if sys_cfg_path else set()
    )
    vr_unconfigured = bool(active_vrs and vr_number and vr_number not in active_vrs)

    meta_path = _find_fly_metadata(csv_dir)
    csv_fly_id = _fly_id_from_frame(df)
    fallback_id = _fallback_fly_id(csv_base, vr_number)
    fly_id = fallback_id
    metadata_matched = False
    has_fly_metadata = False
    is_placeholder_id = False
    session_comment = "unknown"
    experimenter_name = "unknown"

    if meta_path:
        meta = loads_tolerant(read_text_safe(meta_path))
        if isinstance(meta, dict):
            has_fly_metadata = True
            session_comment = _clean_meta_text(meta.get("Comments"), _PLACEHOLDER_COMMENTS)
            experimenter_name = _clean_meta_text(
                meta.get("ExperimenterName"), _PLACEHOLDER_EXPERIMENTERS
            )
            fly = _lookup_fly(meta, vr_number)
            if fly:
                raw_id = fly.get("AnimalID") if "AnimalID" in fly else fly.get("FlyID")
                cleaned_id = _clean_id_value(raw_id)
                if cleaned_id is not None:
                    metadata_matched = True
                    fly_id = cleaned_id
                else:
                    is_placeholder_id = True
                df["SpeciesName"] = _clean_meta_text(
                    fly.get("SpeciesName"), _MISSING_SCENE_LABELS
                )
                df["Sex"] = _clean_meta_text(fly.get("Sex"), _PLACEHOLDER_SEX)
            elif vr_number:
                is_placeholder_id = True

    if "Sex" in df.columns and not metadata_matched:
        df["Sex"] = _clean_row_series_text(df["Sex"], default="unknown")
    elif "Sex" not in df.columns:
        df["Sex"] = "unknown"

    if metadata_matched:
        df["FlyID"] = str(fly_id)
    elif csv_fly_id is not None:
        df["FlyID"] = csv_fly_id
        is_placeholder_id = False
    else:
        df["FlyID"] = str(fly_id)
        if not _filename_animal_id(csv_base):
            is_placeholder_id = True

    df["AnimalID"] = df["FlyID"]
    if "SpeciesName" not in df.columns:
        df["SpeciesName"] = "unknown"
    df["SessionComment"] = session_comment
    df["ExperimenterName"] = experimenter_name
    df["_placeholder_id"] = bool(is_placeholder_id)
    df["_has_fly_metadata"] = bool(has_fly_metadata)
    df["_vr_unconfigured"] = bool(vr_unconfigured)


def load_csv_fast(
    filepath: str,
    *,
    include_numeric: bool = True,
    source_key: str | None = None,
) -> pd.DataFrame | None:
    """Load and normalize one trajectory CSV.

    Supports all 7 MATREX VR CSV generations (including 2023 files missing
    ``CurrentTrial``), skips AppleDouble and virtual ``*Clone*`` GameObjects,
    sanitizes placeholder ``FlyID``/``Comments``/``ExperimenterName``, and tags
    unconfigured/placeholder rigs for empty-rig gating.
    """

    if not is_candidate_csv(filepath):
        return None
    try:
        read_options: dict = {"low_memory": False}
        if not include_numeric:
            read_options["usecols"] = lambda column: column in _ANALYSIS_LOAD_COLUMNS
        df = pd.read_csv(filepath, **read_options)
    except Exception:
        return None
    if not has_trajectory_columns(df.columns):
        return None
    if _frame_is_virtual_clone(df):
        return None
    if "CurrentTrial" not in df.columns:
        df["CurrentTrial"] = 0
    if "CurrentStep" not in df.columns:
        df["CurrentStep"] = 0

    df["Current Time"] = _parse_timestamps_utc_naive(df["Current Time"])

    for col in ("CurrentTrial", "CurrentStep", "GameObjectPosX", "GameObjectPosZ"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df.dropna(subset=REQUIRED_COLUMNS, inplace=True)
    if len(df) == 0:
        return None

    # Downcast high-volume float64 coordinate/sensor columns immediately to cut peak RSS ~50%.
    for f32_col in (
        "GameObjectPosX", "GameObjectPosY", "GameObjectPosZ",
        "GameObjectRotX", "GameObjectRotY", "GameObjectRotZ",
        "SensPosX", "SensPosY", "SensPosZ",
        "SensRotX", "SensRotY", "SensRotZ",
        "SensRotXRad", "SensRotYRad", "SensRotZRad",
    ):
        if f32_col in df.columns:
            df[f32_col] = pd.to_numeric(df[f32_col], errors="coerce").astype("float32")

    csv_dir = os.path.dirname(filepath)
    csv_base = os.path.basename(filepath)

    if "ConfigFile" not in df.columns:
        mapping = _sequence_mapping(_find_sequence_config(csv_dir, csv_base))
        if mapping:
            step_key = df["CurrentStep"].astype("int64")
            df["ConfigFile"] = step_key.map(mapping).fillna("unknown")
        else:
            df["ConfigFile"] = "unknown"
    else:
        df["ConfigFile"] = _clean_row_series_text(df["ConfigFile"], default="unknown")

    df["SceneName"] = _scene_name_from_frame(df)

    # MATREX normally writes one file per rig. For combined exports, preserve
    # acquisition order within each rig and resolve its metadata independently.
    rigs = None
    if "VR" in df and df["VR"].nunique() > 1:
        labels = df["VR"].astype("category")
        normalized = labels.map({v: _normalise_vr(v) for v in labels.cat.categories})
        if normalized.nunique() > 1:
            rigs = normalized.astype("string").fillna("unknown")
    if rigs is None:
        _apply_rig_metadata(df, csv_dir, csv_base, _normalise_vr(csv_base) or _vr_from_frame(df))
    else:
        streams = []
        for rig, stream in df.groupby(rigs, sort=False, observed=True):
            stream = stream.copy()
            _apply_rig_metadata(stream, csv_dir, csv_base, rig)
            streams.append(stream)
        df = pd.concat(streams, ignore_index=True)
        df["_multi_rig"] = True

    # Normalize optional rapid-EDA sequence / dynamic-swap columns when present
    if "stepName" in df.columns:
        df["StepName"] = _clean_row_series_text(df["stepName"], default="unknown")
    if "loopIndex" in df.columns:
        loop_num = pd.to_numeric(df["loopIndex"], errors="coerce")
        if loop_num.notna().any():
            df["LoopIndex"] = loop_num.fillna(0).astype("int64").astype(str)
    if "blackSideAtTrialStart" in df.columns:
        df["SwapSide"] = _clean_row_series_text(df["blackSideAtTrialStart"], default="unknown")

    df["SourceFolder"] = os.path.basename(csv_dir)
    df["SourceFile"] = str(source_key) if source_key else csv_base

    _rebuild_segment_ids(df)
    _split_inner_sequences(df)
    _stabilise_scene_per_segment(df)
    for seg_cat_col in ("StepName", "LoopIndex", "SwapSide"):
        if seg_cat_col in df.columns:
            _modal_label_per_segment(df, seg_cat_col, default="unknown")
    df = sort_frame_for_segments(df)

    base_keep = {
        "Current Time", "CurrentTrial", "CurrentStep", "GameObjectPosX",
        "GameObjectPosY", "GameObjectPosZ", "ConfigFile", "SceneName", "VR",
        "FlyID", "Sex", "SessionComment", "ExperimenterName", "StepName",
        "LoopIndex", "SwapSide", "SourceFolder", "SourceFile", "_seg_id",
        "TrialIndex", "AnimalID", "SpeciesName", "OriginalCurrentTrial", "_inner_run", "_multi_rig",
        "_placeholder_id", "_has_fly_metadata", "_vr_unconfigured",
        "SensPosX", "SensPosY", "SensPosZ",
        "SensRotY", "SensRotXRad", "SensRotYRad", "SensRotZRad",
        *FLIGHT_COLUMNS,
    }
    numeric_keep = {
        col for col in df.columns
        if (include_numeric or col == "GameObjectRotY")
        and pd.api.types.is_numeric_dtype(df[col])
        and col not in base_keep
        and col not in {"stepIndex", "loopIndex"}
        and not df[col].isna().all()
    }
    # Drop all-NaN optional telemetry columns so minimal CSVs stay slim
    for opt_num in (
        "GameObjectPosY", "SensPosX", "SensPosY", "SensPosZ",
        "SensRotY", "SensRotXRad", "SensRotYRad", "SensRotZRad",
    ):
        if opt_num in df.columns and df[opt_num].isna().all():
            base_keep.discard(opt_num)

    df = df[[col for col in df.columns if col in (base_keep | numeric_keep)]].copy()
    for col in (
        "ConfigFile", "SceneName", "VR", "FlyID", "AnimalID", "SpeciesName",
        "Sex", "SessionComment", "ExperimenterName", "StepName", "LoopIndex",
        "SwapSide", "SourceFolder", "SourceFile", "_seg_id",
    ):
        if col in df.columns:
            df[col] = df[col].astype("category")
    return df


def load_dataset(
    pattern: str,
    *,
    row_budget: int | None = None,
    include_numeric: bool = True,
) -> TrajectoryDataset:
    """Load all compatible CSVs matching `pattern` into a sorted `TrajectoryDataset`."""

    discovered = find_csv_files(pattern)
    if not discovered:
        return TrajectoryDataset(None, None, [], pattern)

    preflight = preflight_csv_files(discovered)
    files = preflight.compatible_files
    if not files:
        return TrajectoryDataset(None, None, [], pattern)

    metadata = []
    meta_by_folder: dict[str, dict] = {}
    seen_folders = set()
    for path in files:
        folder = os.path.dirname(path)
        if folder not in seen_folders:
            seen_folders.add(folder)
            m = load_folder_metadata(folder)
            metadata.append(m)
            meta_by_folder[folder] = m

    if seen_folders:
        streaming_configs = discover_streaming_assets_configs(seen_folders, loads_tolerant)
        if streaming_configs:
            for m in metadata:
                m["streaming_configs"] = streaming_configs

    from .filters import (
        _extract_raw_flight_arrays,
        _segment_codes_and_bounds,
        compute_pre_retention_kinematics,
        compute_segment_stats,
        compute_tortuosity,
        smoothed_velocity,
        velocity_all,
    )
    from .retention import (
        allocate_file_quotas,
        segment_boundaries_from_labels,
        segment_endpoint_keep,
    )

    use_budget = row_budget is not None and int(row_budget) > 0
    quotas = (
        allocate_file_quotas(files, int(row_budget), preflight.estimated_rows)
        if use_budget
        else {}
    )
    workers = min(8, max(1, int(os.environ.get("TRAJ_LOAD_WORKERS", "2"))))

    def _load_one(item: tuple[int, str]):
        idx, path = item
        frame = load_csv_fast(
            path,
            include_numeric=include_numeric,
            source_key=preflight.source_keys.get(path),
        )
        if frame is None:
            return idx, None, None
        if not use_budget:
            return idx, frame, None

        raw_speed = velocity_all(frame)
        speed = smoothed_velocity(frame, window=10, raw_speed=raw_speed)
        tortuosity = compute_tortuosity(frame)
        f_stats = compute_segment_stats(frame, speed=speed, tortuosity=tortuosity)

        seg_col = frame["_seg_id"]
        raw_seg = (
            seg_col.cat.codes.to_numpy()
            if isinstance(seg_col.dtype, pd.CategoricalDtype)
            else seg_col.to_numpy()
        )
        starts_f, ends_f = segment_boundaries_from_labels(raw_seg)
        lens_f = ends_f - starts_f
        kin_f = compute_pre_retention_kinematics(frame, starts_f, ends_f)
        first_f = frame.iloc[starts_f]
        unconf_f = (
            first_f["_vr_unconfigured"].to_numpy(dtype=bool)
            if "_vr_unconfigured" in first_f
            else np.zeros(len(starts_f), dtype=bool)
        )
        has_meta_f = (
            first_f["_has_fly_metadata"].to_numpy(dtype=bool)
            if "_has_fly_metadata" in first_f
            else np.zeros(len(starts_f), dtype=bool)
        )
        is_ph_f = (
            first_f["_placeholder_id"].to_numpy(dtype=bool)
            if "_placeholder_id" in first_f
            else np.zeros(len(starts_f), dtype=bool)
        )
        dist_f = (
            f_stats["distance_walked"].to_numpy(dtype=np.float64)
            if len(f_stats)
            else np.zeros(len(starts_f))
        )
        still_f = (
            (dist_f <= 1e-5)
            & (kin_f["sensor_span"] <= 1e-5)
            & (np.nan_to_num(kin_f["steering_var"], nan=0.0) <= 1e-6)
        )
        empty_f = (unconf_f | (has_meta_f & is_ph_f & still_f)).astype(np.uint8)

        frame["_smoothed_velocity"] = np.asarray(speed, dtype=np.float32)
        frame["_raw_velocity"] = np.asarray(raw_speed, dtype=np.float32)
        frame["_local_tortuosity"] = np.asarray(tortuosity, dtype=np.float32)
        frame["_segment_empty_rig"] = np.repeat(empty_f, lens_f)
        frame["_segment_steering_var"] = np.repeat(kin_f["steering_var"], lens_f)

        quota = quotas.get(path)
        keep = segment_endpoint_keep(raw_seg, quota) if (quota and len(frame) > quota) else None

        times_ns = frame["Current Time"].to_numpy(dtype="datetime64[ns]").view("int64")
        f_meta = meta_by_folder.get(os.path.dirname(path))
        extracted = _extract_raw_flight_arrays(
            frame, starts_f, ends_f, times_ns, metadata=f_meta
        )
        flight_frac_f = None
        if extracted is not None:
            raw_st, var_arr, span_w = extracted
            dur_f = (times_ns[ends_f - 1] - times_ns[starts_f]) / 1e9
            obs_f = np.add.reduceat(span_w * (raw_st != 0), starts_f)
            fly_f = np.add.reduceat(span_w * (raw_st == 2), starts_f)
            flight_frac_f = np.divide(
                fly_f,
                dur_f,
                out=np.full(len(starts_f), np.nan, dtype=np.float64),
                where=(obs_f > 0) & (dur_f > 0),
            )
            frame["_flight_status"] = raw_st
            frame["_flight_fraction"] = np.repeat(flight_frac_f.astype(np.float32), lens_f)
            if var_arr is not None:
                frame["_flight_variance"] = var_arr.astype(np.float32)
                weights = span_w * np.isfinite(var_arr)
                if keep is not None:
                    kept = np.flatnonzero(keep)
                    if len(kept):
                        weights[kept] = np.add.reduceat(weights, kept)
                frame["_flight_variance_seconds"] = weights.astype(np.float32)
            frame.drop(columns=list(FLIGHT_COLUMNS), errors="ignore", inplace=True)

        if len(f_stats) == len(starts_f):
            f_stats["orientation_r"] = kin_f["orientation_r"]
            f_stats["movement_r"] = kin_f["movement_r"]
            f_stats["steering_var"] = kin_f["steering_var"]
            f_stats["empty_rig"] = empty_f
            if flight_frac_f is not None:
                f_stats["flight_fraction"] = flight_frac_f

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
        return idx, frame, f_stats

    if len(files) > 1 and workers > 1:
        with concurrent.futures.ThreadPoolExecutor(
            max_workers=min(workers, len(files)),
            thread_name_prefix="traj-load",
        ) as pool:
            futs = [pool.submit(_load_one, item) for item in enumerate(files)]
            loaded = [f.result() for f in concurrent.futures.as_completed(futs)]
        loaded.sort(key=lambda item: item[0])
    else:
        loaded = [_load_one(item) for item in enumerate(files)]

    frames = [item[1] for item in loaded if item[1] is not None]
    if not frames:
        return TrajectoryDataset(None, None, metadata, pattern)

    df = pd.concat(frames, ignore_index=True)

    if use_budget:
        stat_parts = [item[2] for item in loaded if item[2] is not None]
        seg_pre = df["_seg_id"]
        raw_pre = (
            seg_pre.cat.codes.to_numpy()
            if isinstance(seg_pre.dtype, pd.CategoricalDtype)
            else seg_pre.to_numpy()
        )
        head_idx, _ = segment_boundaries_from_labels(raw_pre)
        old_ids = df["_seg_id"].iloc[head_idx].astype(str).tolist()
        concatenate_restarted_trials(df)
        new_ids = df["_seg_id"].iloc[head_idx].astype(str).tolist()
        seg_id_map = dict(zip(old_ids, new_ids)) if old_ids != new_ids else {}
        df.drop(columns=["_placeholder_id"], errors="ignore", inplace=True)
        df = sort_frame_for_segments(df)
        stats = pd.concat(stat_parts, ignore_index=True) if stat_parts else compute_segment_stats(df)
        if len(stats) and seg_id_map:
            cur_s = stats["seg_id"].astype(str)
            stats["seg_id"] = cur_s.map(seg_id_map).fillna(cur_s)
        _, final_starts, _ = _segment_codes_and_bounds(df)
        ordered_ids = df["_seg_id"].iloc[final_starts].astype(str).tolist()
        if len(stats) and ordered_ids:
            stats = (
                stats.assign(_k=stats["seg_id"].astype(str))
                .drop_duplicates("_k", keep="last")
                .set_index("_k")
                .reindex(ordered_ids)
                .reset_index(drop=True)
            )
    else:
        concatenate_restarted_trials(df)
        df = sort_frame_for_segments(df)

        stats = compute_segment_stats(df)
        _, starts, ends = _segment_codes_and_bounds(df)
        lens = ends - starts
        kin = compute_pre_retention_kinematics(df, starts, ends)
        first_rows = df.iloc[starts]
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
        dist_vals = stats["distance_walked"].to_numpy(dtype=np.float64) if len(stats) else np.zeros(len(starts))
        still = (
            (dist_vals <= 1e-5)
            & (kin["sensor_span"] <= 1e-5)
            & (np.nan_to_num(kin["steering_var"], nan=0.0) <= 1e-6)
        )
        empty_rig = (unconf | (has_meta & is_ph & still)).astype(np.uint8)

        times_ns = df["Current Time"].to_numpy(dtype="datetime64[ns]").view("int64")
        extracted = _extract_raw_flight_arrays(df, starts, ends, times_ns, metadata=metadata)
        flight_frac = None
        if extracted is not None:
            raw_st, var_arr, span_w = extracted
            dur = (times_ns[ends - 1] - times_ns[starts]) / 1e9
            obs = np.add.reduceat(span_w * (raw_st != 0), starts)
            fly = np.add.reduceat(span_w * (raw_st == 2), starts)
            flight_frac = np.divide(
                fly,
                dur,
                out=np.full(len(starts), np.nan, dtype=np.float64),
                where=(obs > 0) & (dur > 0),
            )
            df["_flight_status"] = raw_st
            if var_arr is not None:
                df["_flight_variance"] = var_arr.astype(np.float32)
                df["_flight_variance_seconds"] = (span_w * np.isfinite(var_arr)).astype(np.float32)

        df["_segment_empty_rig"] = np.repeat(empty_rig, lens)
        df["_segment_steering_var"] = np.repeat(kin["steering_var"], lens)
        if flight_frac is not None:
            df["_flight_fraction"] = np.repeat(flight_frac.astype(np.float32), lens)
        if len(stats) == len(starts):
            stats["orientation_r"] = kin["orientation_r"]
            stats["movement_r"] = kin["movement_r"]
            stats["steering_var"] = kin["steering_var"]
            stats["empty_rig"] = empty_rig
            if flight_frac is not None:
                stats["flight_fraction"] = flight_frac

        # Drop internal empty-rig helper flags once _segment_empty_rig is materialized
        df.drop(columns=["_placeholder_id", "_has_fly_metadata", "_vr_unconfigured"], errors="ignore", inplace=True)

    for col in (
        "ConfigFile", "SceneName", "VR", "FlyID", "AnimalID", "SpeciesName",
        "Sex", "SessionComment", "ExperimenterName", "StepName", "LoopIndex",
        "SwapSide", "SourceFolder", "SourceFile", "_seg_id",
    ):
        if col in df.columns:
            df[col] = df[col].astype("category")
    return TrajectoryDataset(df, stats, metadata, pattern)
