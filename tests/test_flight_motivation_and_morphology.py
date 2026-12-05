"""Tests for Rekkefly zero-motion rig recognition, 1-D flight morphology, and motivation gates."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import struct
from urllib.parse import quote

import numpy as np
import pandas as pd
import pytest

import native_dashboard.dataset as nd_dataset
from trajectory_dashboard.filters import (
    clean_flight_status_morphology,
    compute_flight_motivation_metrics,
    compute_segment_flight_fraction,
    is_rekkefly_flight_rig,
)
from trajectory_dashboard.grouping import FilterSpec, filter_frame, subset_frame
from trajectory_dashboard.io import load_dataset
from trajectory_dashboard.recipe import (
    ViewRecipe,
    filter_spec_from_recipe,
    load_view_recipe,
    recipe_from_url,
)


def _unpack_header(payload: bytes) -> tuple[dict, int]:
    hlen = struct.unpack_from("<I", payload, 0)[0]
    header = json.loads(payload[4 : 4 + hlen])
    body_offset = 4 + hlen + header["bodyPadding"]
    return header, body_offset


def _unpack_array(payload: bytes, header: dict, body_offset: int, name: str) -> np.ndarray:
    desc = header["arrays"][name]
    dtype = np.dtype(desc["dtype"])
    return np.frombuffer(
        payload,
        dtype=dtype,
        count=desc["length"],
        offset=body_offset + desc["offset"],
    )


def test_closing_bridges_internal_micro_dropouts_without_shifting_outer_boundaries():
    # 50 ms cadence (21 samples = 1.00 s segment)
    times_s = np.arange(21, dtype=np.float64) * 0.05
    starts = np.array([0], dtype=np.int64)
    ends = np.array([21], dtype=np.int64)

    # Pre-takeoff 150ms (rows 0..2 = 1), fly 250ms (rows 3..7 = 2),
    # internal 150ms dip (rows 8..10 = 1, < 250ms -> MUST fill to 2!),
    # fly 200ms (rows 11..14 = 2), internal 300ms stop (rows 15..20? No, let's end with 150ms stop!)
    status = np.array(
        [1, 1, 1, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1],
        dtype=np.uint8,
    )
    cleaned = clean_flight_status_morphology(
        status, times_s, starts, ends, gap_fill_ms=250.0, min_bout_ms=0.0
    )
    # Leading [0..2] and trailing [18..20] are NOT flanked on both sides by 2 -> remain 1!
    assert cleaned[:3].tolist() == [1, 1, 1]
    assert cleaned[3:18].tolist() == [2] * 15
    assert cleaned[18:].tolist() == [1, 1, 1]

    # Internal gap >= 250 ms (6 samples * 50 ms = 300 ms) is NOT bridged
    long_gap = np.array([2] * 6 + [1] * 6 + [2] * 9, dtype=np.uint8)
    cleaned_long = clean_flight_status_morphology(
        long_gap, times_s, starts, ends, gap_fill_ms=250.0, min_bout_ms=0.0
    )
    assert cleaned_long.tolist() == long_gap.tolist()

    # Unmeasured status == 0 stays 0 and blocks bridging across unmeasured gaps
    with_unmeasured = np.array([2] * 6 + [1, 1, 0, 0] + [2] * 11, dtype=np.uint8)
    cleaned_unm = clean_flight_status_morphology(
        with_unmeasured, times_s, starts, ends, gap_fill_ms=500.0, min_bout_ms=0.0
    )
    assert cleaned_unm.tolist() == with_unmeasured.tolist()


def test_opening_erodes_micro_twitches_and_preserves_100pct_flying_segments():
    # Seg 0: 2.0s (41 samples @ 50ms) with 100ms start twitch + 150ms mid twitch + 500ms real bout
    # Seg 1: 0.30s (7 samples @ 50ms) 100%-flying exact threshold boundary -> MUST stay 100% 2!
    # Seg 2: 0.15s (4 samples @ 50ms) short 100%-flying segment (< min_bout_ms) -> MUST stay 100% 2!
    # Seg 3: 1.0s (21 samples @ 50ms) two 200ms bouts separated by 100ms dip -> Closing bridges to 500ms, survives Opening!
    t0 = np.arange(41, dtype=np.float64) * 0.05
    s0 = np.array(
        [2, 2] + [1] * 6 + [2, 2, 2] + [1] * 10 + [2] * 10 + [1] * 10,
        dtype=np.uint8,
    )
    t1 = 10.0 + np.arange(7, dtype=np.float64) * 0.05
    s1 = np.full(7, 2, dtype=np.uint8)

    t2 = 20.0 + np.arange(4, dtype=np.float64) * 0.05
    s2 = np.full(4, 2, dtype=np.uint8)

    t3 = 30.0 + np.arange(21, dtype=np.float64) * 0.05
    s3 = np.array([1] * 5 + [2] * 4 + [1] * 2 + [2] * 4 + [1] * 6, dtype=np.uint8)

    times_s = np.concatenate([t0, t1, t2, t3])
    raw = np.concatenate([s0, s1, s2, s3])
    starts = np.array([0, 41, 48, 52], dtype=np.int64)
    ends = np.array([41, 48, 52, 73], dtype=np.int64)

    cleaned = clean_flight_status_morphology(
        raw, times_s, starts, ends, gap_fill_ms=250.0, min_bout_ms=300.0
    )
    # Seg 0: 100ms start twitch & 150ms mid twitch eroded to 1; 500ms bout [21..30] kept!
    assert cleaned[0:21].tolist() == [1] * 21
    assert cleaned[21:31].tolist() == [2] * 10
    assert cleaned[31:41].tolist() == [1] * 10
    # Seg 1 & Seg 2: 100%-flying segments untouched!
    assert cleaned[41:48].tolist() == [2] * 7
    assert cleaned[48:52].tolist() == [2] * 4
    # Seg 3: 200ms + 100ms dip + 200ms bridged to 500ms -> survives 300ms Opening!
    assert cleaned[52:57].tolist() == [1] * 5
    assert cleaned[57:67].tolist() == [2] * 10
    assert cleaned[67:73].tolist() == [1] * 6


def test_zero_motion_rekkefly_rig_recognized_while_hejjetrac_and_navrug_stay_walking(tmp_path):
    # 1. Zero-motion Rekkefly session (20250926_221615-style: SensRotYRad == 0, SensPosZ == 0, aglHeight / Choice_Migration)
    zero_dir = tmp_path / "20250926_221615"
    zero_dir.mkdir()
    (zero_dir / "20250926_221615_ControlScene_choice__SM_agl1000.json").write_text(
        json.dumps({
            "objects": [],
            "closedLoopOrientation": True,
            "closedLoopPosition": False,
            "initialPosition": {"x": 0, "y": 300.7, "z": 0},
            "windSpeed": 0,
            "aglHeight": 1000.0,
        }),
        encoding="utf-8",
    )
    n = 20
    pd.DataFrame({
        "Current Time": [
            pd.Timestamp("2025-09-26T22:16:15") + pd.Timedelta(milliseconds=i * 50)
            for i in range(n)
        ],
        "VR": ["VR1"] * n,
        "Scene": ["Choice_Migration"] * n,
        "CurrentSequenceScene": ["Choice_Migration"] * n,
        "ConfigFile": ["choice__SM_agl1000.json"] * n,
        "CurrentTrial": [0] * 10 + [1] * 10,
        "CurrentStep": [0] * n,
        "GameObjectPosX": [0.0] * n,
        "GameObjectPosY": [300.7 - i * 15.0 for i in range(n)],
        "GameObjectPosZ": [0.0] * n,
        "GameObjectRotY": [45.0] * n,
        "SensPosX": [0.0] * n,
        "SensPosY": [0.0] * n,
        "SensPosZ": [0.0] * n,
        "SensRotXRad": [0.0] * n,
        "SensRotYRad": [0.0] * n,
        "SensRotZRad": [0.0] * n,
        "FlyID": ["moth-dead"] * n,
    }).to_csv(zero_dir / "20250926_221615_Choice_Migration_VR1_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(zero_dir), keep_frame=True)
    header, body = _unpack_header(nds.binary)
    assert header["flight"] == {"recorded": True, "variance": True}
    assert header["flightStats"] == {
        "varianceMedian": 0.0,
        "varianceP90": 0.0,
        "defaultThreshold": 0.01,
    }
    st = _unpack_array(nds.binary, header, body, "flightStatus")
    fracs = _unpack_array(nds.binary, header, body, "segmentFlightFraction")
    fvar = _unpack_array(nds.binary, header, body, "flightVariance")
    assert st.tolist() == [1] * n
    assert np.allclose(fracs, [0.0, 0.0])
    assert np.allclose(fvar, 0.0)

    io_ds = load_dataset(str(zero_dir))
    assert io_ds.frame is not None
    mot = compute_flight_motivation_metrics(io_ds.frame, metadata=io_ds.metadata)
    assert mot is not None
    assert mot["trial_bouts"].tolist() == [0, 0]
    assert mot["trial_stops"].tolist() == [0, 0]
    assert mot["trial_non_flying_bouts"].tolist() == [1, 1]
    assert mot["run_total_bouts"].tolist() == [0, 0]
    assert mot["run_stopped_trials"].tolist() == [2, 2]

    # Rejects 100% of 0%-flying trials/runs under maxTrialFlightStops=0 and maxRunFlightStops=0!
    for spec in (
        FilterSpec(max_trial_flight_stops=0),
        FilterSpec(max_bout_stops=0),
        FilterSpec(max_run_flight_stops=0),
        FilterSpec(max_run_stopped_trials=0),
    ):
        res = filter_frame(io_ds.frame, spec, stats=io_ds.stats)
        assert len(res.filtered) == 0

    # 2. NavRug hilly walking session (including a motionless VR2 at Y=3.49 and active walking VR1) -> flight == {}!
    nav_dir = tmp_path / "navrug_session"
    nav_dir.mkdir()
    (nav_dir / "20260810_ControlScene_Homing_Sun_Tree.json").write_text(
        json.dumps({"objects": [], "initialPosition": {"x": 0, "y": 1, "z": 0}}),
        encoding="utf-8",
    )
    # VR1: active walking [0, 2pi) ball yaw, |SensPosX| > 5
    pd.DataFrame({
        "Current Time": [
            pd.Timestamp("2026-08-10T10:00:00") + pd.Timedelta(milliseconds=i * 50)
            for i in range(n)
        ],
        "VR": ["VR1"] * n,
        "Scene": ["navrug_rr"] * n,
        "ConfigFile": ["Homing_Sun_Tree.json"] * n,
        "CurrentTrial": [0] * n,
        "CurrentStep": [0] * n,
        "GameObjectPosX": [float(i) for i in range(n)],
        "GameObjectPosY": [1.0 + 0.25 * i for i in range(n)],
        "GameObjectPosZ": [float(i) * 1.5 for i in range(n)],
        "SensPosX": [float(i) * 12.0 for i in range(n)],
        "SensPosY": [float(i) * 8.0 for i in range(n)],
        "SensPosZ": [0.0] * n,
        "SensRotYRad": [float((i * 0.4) % (2 * math.pi)) for i in range(n)],
    }).to_csv(nav_dir / "20260810_navrug_rr_VR1_.csv", index=False)
    # VR2: motionless on hilly terrain (Y = 3.49 > 2.0, SensXY = 0, SensRotYRad = 0)
    pd.DataFrame({
        "Current Time": [
            pd.Timestamp("2026-08-10T10:00:00") + pd.Timedelta(milliseconds=i * 50)
            for i in range(n)
        ],
        "VR": ["VR2"] * n,
        "Scene": ["navrug_rr"] * n,
        "ConfigFile": ["Homing_Sun_Tree.json"] * n,
        "CurrentTrial": [0] * n,
        "CurrentStep": [0] * n,
        "GameObjectPosX": [0.0] * n,
        "GameObjectPosY": [3.49] * n,
        "GameObjectPosZ": [0.0] * n,
        "SensPosX": [0.0] * n,
        "SensPosY": [0.0] * n,
        "SensPosZ": [0.0] * n,
        "SensRotYRad": [0.0] * n,
    }).to_csv(nav_dir / "20260810_navrug_rr_VR2_.csv", index=False)

    nav_nds = nd_dataset.load_native_dataset(str(nav_dir), keep_frame=True)
    assert nav_nds.header["flight"] == {}
    assert nav_nds.header["flightStats"] == {}
    assert is_rekkefly_flight_rig(nav_nds.frame, metadata=nav_nds.metadata) is False
    assert compute_segment_flight_fraction(nav_nds.frame, metadata=nav_nds.metadata) is None


def test_motivation_gates_sample_masking_and_recipe_url_parity(tmp_path):
    """Verify trial/run stop gates, pre-takeoff hesitation vs in-flight stops, mask mode, and URL recipes."""
    sdir = tmp_path / "motivation_assay"
    sdir.mkdir()

    # Build 3 animals @ 100ms cadence (20 samples = 1.9s per trial):
    # 1. moth-perfect (VR1):
    #    - Trial 0 (CfgA): 100% flying [True]*20 -> bouts=1, stops=0, non_flying=0
    #    - Trial 1 (CfgB): flying with one 100ms dip [True]*8 + [False]*1 + [True]*11 -> raw stops=1, morphed (250ms) stops=0!
    # 2. moth-hesitant (VR2):
    #    - Trial 0 (CfgA): pre-takeoff hesitation 400ms then unbroken flight [False]*4 + [True]*16 -> bouts=1, stops=0, non_flying=1!
    #    - Trial 1 (CfgB): mid-trial 500ms stop [True]*6 + [False]*5 + [True]*9 -> bouts=2, stops=1, non_flying=1!
    # 3. moth-sitting (VR3):
    #    - Trial 0 (CfgA): 0% flying except a 50ms tail twitch [False]*19 + [True]*1 -> raw bouts=1/stops=0, morphed (300ms) bouts=0!
    #    - Trial 1 (CfgB): 0% flying [False]*20 -> bouts=0, stops=0, non_flying=1!
    base_t = pd.Timestamp("2026-01-22T12:00:00")

    def _write_moth(vr: str, fly_id: str, t0_det: list[bool], t1_det: list[bool]):
        rows = []
        for trial, (cfg, det_seq) in enumerate([("CfgA.json", t0_det), ("CfgB.json", t1_det)]):
            for i, det in enumerate(det_seq):
                rows.append({
                    "Current Time": base_t + pd.Timedelta(seconds=trial * 10) + pd.Timedelta(milliseconds=i * 100),
                    "VR": vr,
                    "FlyID": fly_id,
                    "Scene": "Choice_Migration",
                    "ConfigFile": cfg,
                    "CurrentTrial": trial,
                    "CurrentStep": trial,
                    "GameObjectPosX": float(i),
                    "GameObjectPosY": 10.7,
                    "GameObjectPosZ": float(i) * 0.5,
                    "GameObjectRotY": 30.0,
                    "flightDetected": det,
                    "flightVarianceRadiansSquared": 0.08 if det else 0.001,
                })
        pd.DataFrame(rows).to_csv(sdir / f"20260122_Choice_{vr}_.csv", index=False)

    _write_moth("VR1", "moth-perfect", [True] * 20, [True] * 8 + [False] * 1 + [True] * 11)
    _write_moth("VR2", "moth-hesitant", [False] * 4 + [True] * 16, [True] * 6 + [False] * 5 + [True] * 9)
    _write_moth("VR3", "moth-sitting", [False] * 19 + [True] * 1, [False] * 20)

    nds = nd_dataset.load_native_dataset(str(sdir))
    assert nds.header["flight"] == {"recorded": True, "variance": True}
    assert nds.header["flightStats"]["defaultThreshold"] == 0.01
    assert nds.header["flightStats"]["varianceP90"] == pytest.approx(0.08, abs=1e-4)

    ds = load_dataset(str(sdir))
    assert ds.frame is not None

    # Default FilterSpec() has gap_fill_ms=0.0, min_bout_ms=0.0
    default_spec = FilterSpec()
    assert default_spec.flight_gap_fill_ms == 0.0
    assert default_spec.flight_min_bout_ms == 0.0
    assert default_spec.flight_sample_mode == "dim"

    # Without morphology (0/0): VR1 Trial 1 has 1 stop (from 100ms dip), VR3 Trial 0 has 1 bout (from 100ms twitch)
    raw_zero_stops = filter_frame(ds.frame, FilterSpec(max_trial_flight_stops=0))
    raw_kept = set(raw_zero_stops.filtered["FlyID"].astype(str) + ":T" + raw_zero_stops.filtered["CurrentTrial"].astype(int).astype(str))
    assert raw_kept == {"moth-perfect:T0", "moth-hesitant:T0", "moth-sitting:T0"}

    # With morphology (gap_fill_ms=250, min_bout_ms=300):
    # - VR1 Trial 1's 100ms dip is bridged -> 0 stops!
    # - VR3 Trial 0's 100ms twitch is eroded -> 0 bouts -> REJECTED by max_trial_flight_stops=0!
    morph_zero_stops = filter_frame(
        ds.frame,
        FilterSpec(
            flight_gap_fill_ms=250.0,
            flight_min_bout_ms=300.0,
            max_trial_flight_stops=0,
        ),
    )
    morph_kept = set(
        morph_zero_stops.filtered["FlyID"].astype(str)
        + ":T"
        + morph_zero_stops.filtered["CurrentTrial"].astype(int).astype(str)
    )
    assert morph_kept == {"moth-perfect:T0", "moth-perfect:T1", "moth-hesitant:T0"}

    # max_bout_stops=0 rejects pre-takeoff hesitation (VR2 Trial 0 has 1 non-flying bout), keeping ONLY VR1!
    unbroken_res = filter_frame(
        ds.frame,
        FilterSpec(
            flight_gap_fill_ms=250.0,
            flight_min_bout_ms=300.0,
            max_bout_stops=0,
        ),
    )
    assert set(unbroken_res.filtered["FlyID"].astype(str)) == {"moth-perfect"}
    assert unbroken_res.filtered["_seg_id"].nunique() == 2

    # Whole-run gate (max_run_flight_stops=0 & max_run_stopped_trials=0) even when subsetting to CfgA!
    # In CfgA alone, moth-hesitant had 0 stops, but across its whole run (CfgA + CfgB) it had 1 stop!
    run_gated_cfg_a = filter_frame(
        ds.frame,
        FilterSpec(
            configs=("CfgA.json",),
            flight_gap_fill_ms=250.0,
            flight_min_bout_ms=300.0,
            max_run_flight_stops=0,
        ),
    )
    assert set(run_gated_cfg_a.filtered["FlyID"].astype(str)) == {"moth-perfect"}
    assert run_gated_cfg_a.filtered["_seg_id"].nunique() == 1

    # Direct subset_frame keyword parity
    sub_direct = subset_frame(
        ds.frame,
        configs=("CfgA.json",),
        flight_gap_fill_ms=250.0,
        flight_min_bout_ms=300.0,
        max_run_stopped_trials=0,
    )
    assert set(sub_direct["FlyID"].astype(str)) == {"moth-perfect"}

    # Sample-level masking (flight_sample_mode="mask") with morphology:
    # - VR1: 20 + 20 = 40 kept rows (the 100ms dip in Trial 1 was bridged to status=2!)
    # - VR2: 16 (4 pre-takeoff masked) + 15 (5 mid-stop masked) = 31 kept rows
    # - VR3: 0 + 0 = 0 kept rows (entire sitting moth disappears from filtered & stats!)
    masked_res = filter_frame(
        ds.frame,
        FilterSpec(
            flight_gap_fill_ms=250.0,
            flight_min_bout_ms=300.0,
            flight_sample_mode="mask",
        ),
        stats=ds.stats,
    )
    assert "_tmp_cleaned_flight_status" not in masked_res.filtered.columns
    assert "_tmp_cleaned_flight_status" not in masked_res.subset.columns
    counts_by_fly = masked_res.filtered.groupby("FlyID", observed=True).size().to_dict()
    assert counts_by_fly == {"moth-perfect": 40, "moth-hesitant": 31}
    assert masked_res.stats is not None and len(masked_res.stats) == 4

    # Recipe & URL roundtrip parity (including blank morphology keys defaulting to 250/300 when present)
    blank_morph_spec = filter_spec_from_recipe(
        ViewRecipe(
            source=str(sdir),
            state={"flightGapFillMs": "", "flightMinBoutMs": None, "maxTrialFlightStops": "0"},
            filters_by_label={},
            visuals={},
        ),
        ds,
    )
    assert blank_morph_spec.flight_gap_fill_ms == 250.0
    assert blank_morph_spec.flight_min_bout_ms == 300.0
    assert blank_morph_spec.max_trial_flight_stops == 0

    quality_json = quote(json.dumps({
        "flightGapFillMs": 250,
        "flightMinBoutMs": 300,
        "maxTrialFlightStops": 0,
        "maxRunStoppedTrials": 1,
        "flightSampleMode": "mask",
    }))
    url = f"http://127.0.0.1:8060/?source={quote(str(sdir))}&group=fly&quality={quality_json}"
    parsed_url = recipe_from_url(url)
    assert parsed_url.state["maxTrialFlightStops"] == 0
    assert parsed_url.state["flightSampleMode"] == "mask"
    url_res = load_view_recipe(url)
    assert url_res.filter_spec.max_trial_flight_stops == 0
    assert url_res.filter_spec.max_run_stopped_trials == 1
    assert url_res.filter_spec.flight_sample_mode == "mask"
    # VR1 (2 trials, 40 rows) and VR2 T0 (16 rows; VR2 had 1 stopped trial <= 1) survive!
    assert set(url_res.groups.keys()) == {"moth-perfect", "moth-hesitant"}
    assert len(url_res.groups["moth-perfect"]) == 40
    assert len(url_res.groups["moth-hesitant"]) == 16


def test_variance_threshold_override_subsampled_recipe_parity_and_walking_noop(monkeypatch, tmp_path):
    # 1. Rekkefly recording with moderate WBA amplitude (var ~ 0.02 rad²):
    #    passes threshold=0.005, fails threshold=0.05!
    fdir = tmp_path / "rekkefly_thresh"
    fdir.mkdir()
    n = 60
    # Alternating ±0.14 rad -> variance = 0.0196 rad² (between 0.005 and 0.05!)
    wba = [0.14 if i % 2 == 0 else -0.14 for i in range(n)]
    pd.DataFrame({
        "Current Time": [
            pd.Timestamp("2026-01-22T15:00:00") + pd.Timedelta(milliseconds=i * 50)
            for i in range(n)
        ],
        "VR": ["VR1"] * n,
        "FlyID": ["moth-mid"] * n,
        "Scene": ["Choice_Migration"] * n,
        "ConfigFile": ["choice_agl1000.json"] * n,
        "CurrentTrial": [0] * 30 + [1] * 30,
        "CurrentStep": [0] * n,
        "GameObjectPosX": [float(i) * 0.2 for i in range(n)],
        "GameObjectPosY": [300.7] * n,
        "GameObjectPosZ": [float(i) * 0.5 for i in range(n)],
        "SensPosX": [0.5 * v for v in wba],
        "SensPosY": [-0.5 * v for v in wba],
        "SensPosZ": [0.0] * n,
        "SensRotYRad": wba,
    }).to_csv(fdir / "20260122_Migration_VR1_.csv", index=False)

    # Subsample via TRAJ_LOAD_ROW_BUDGET=20 and verify NativeDataset <-> load_view_recipe row & segment parity!
    monkeypatch.setenv("TRAJ_LOAD_ROW_BUDGET", "20")
    monkeypatch.setattr(nd_dataset, "LOAD_ROW_BUDGET", 20)
    nds = nd_dataset._build_native_dataset(str(fdir), keep_frame=True)

    low_thr_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(fdir),
        "state": {
            "groupBy": "all",
            "flightVarianceThreshold": 0.005,
            "flightGapFillMs": 250,
            "flightMinBoutMs": 300,
            "maxTrialFlightStops": 0,
        },
    })
    assert len(low_thr_view.dataset.frame) == len(nds.frame) == 20
    assert low_thr_view.filter_result.filtered["_seg_id"].nunique() == 2

    high_thr_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(fdir),
        "state": {
            "groupBy": "all",
            "flightVarianceThreshold": 0.05,
            "flightGapFillMs": 250,
            "flightMinBoutMs": 300,
            "maxTrialFlightStops": 0,
        },
    })
    # At threshold 0.05 rad², variance 0.0196 is classified as status=1 (0 bouts) -> rejected!
    assert len(high_thr_view.filter_result.filtered) == 0

    # 2. Walking dataset without flight telemetry ignores flight gates gracefully (no-op)
    wdir = tmp_path / "walk_noop"
    wdir.mkdir()
    pd.DataFrame({
        "Current Time": ["2026-01-01T00:00:00", "2026-01-01T00:00:01", "2026-01-01T00:00:02"],
        "CurrentTrial": [0, 0, 0],
        "CurrentStep": [0, 0, 0],
        "GameObjectPosX": [0.0, 1.0, 2.0],
        "GameObjectPosZ": [0.0, 1.0, 2.0],
    }).to_csv(wdir / "walk_VR1_.csv", index=False)
    w_ds = load_dataset(str(wdir))
    w_res = filter_frame(
        w_ds.frame,
        FilterSpec(
            flight_only=True,
            max_trial_flight_stops=0,
            max_run_flight_stops=0,
            flight_sample_mode="mask",
        ),
    )
    assert len(w_res.filtered) == 3


@pytest.mark.skipif(
    not Path("/Volumes/PavanKumar/Experiment Data/Nick/Migration/20250926_221615").exists(),
    reason="External MATREX Experiment Data volume not mounted",
)
def test_real_nick_migration_and_navrug_read_only_parity():
    root = Path("/Volumes/PavanKumar/Experiment Data")
    mig_zero = root / "Nick" / "Migration" / "20250926_221615"

    nds = nd_dataset.load_native_dataset(str(mig_zero))
    assert nds.header["flight"] == {"recorded": True, "variance": True}
    assert nds.header["flightStats"]["varianceMedian"] == 0.0
    assert nds.header["flightStats"]["defaultThreshold"] == 0.01

    res_trial = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(mig_zero),
        "state": {
            "groupBy": "all",
            "flightGapFillMs": 250,
            "flightMinBoutMs": 300,
            "maxTrialFlightStops": 0,
        },
    })
    assert len(res_trial.filter_result.filtered) == 0

    res_run = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(mig_zero),
        "state": {
            "groupBy": "all",
            "flightGapFillMs": 250,
            "flightMinBoutMs": 300,
            "maxRunFlightStops": 0,
        },
    })
    assert len(res_run.filter_result.filtered) == 0

    navrug_dir = root / "Julius" / "Navrug" / "Big" / "RunDataLong" / "20260810_100729"
    if navrug_dir.exists():
        nav_nds = nd_dataset.load_native_dataset(str(navrug_dir))
        assert nav_nds.header["flight"] == {}
        assert nav_nds.header["flightStats"] == {}
