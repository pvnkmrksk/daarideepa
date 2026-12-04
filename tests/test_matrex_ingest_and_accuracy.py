"""Comprehensive regression and accuracy suite for MATREX 7-gen ingestion, DDPK v2.1, and /api/browse."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import shutil
import struct

import numpy as np
import pandas as pd
import pytest

import native_dashboard.dataset as nd_dataset
from native_dashboard.config_labels import _config_presentation, _display_config
from native_dashboard.server import create_native_app
from trajectory_dashboard.filters import (
    compute_segment_stats,
    compute_tortuosity,
    smoothed_velocity,
)
from trajectory_dashboard.io import find_csv_files, load_dataset, load_folder_metadata
from trajectory_dashboard.recipe import load_view_recipe


def _unpack_header(payload: bytes) -> tuple[dict, int]:
    hlen = struct.unpack_from("<I", payload, 0)[0]
    header = json.loads(payload[4:4 + hlen])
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


def test_appledouble_sidecars_never_crash_or_break_drop_resolution(monkeypatch, tmp_path):
    session = tmp_path / "20240827_165610"
    session.mkdir()
    pd.DataFrame({
        "Current Time": ["2024-08-27 16:56:12.000", "2024-08-27 16:56:13.000", "2024-08-27 16:56:14.000"],
        "VR": ["VR1", "VR1", "VR1"],
        "Scene": ["Choice", "Choice", "Choice"],
        "CurrentTrial": [0, 0, 0],
        "CurrentStep": [0, 0, 0],
        "GameObjectPosX": [0.0, 2.0, 4.0],
        "GameObjectPosZ": [0.0, 1.0, 2.0],
        "GameObjectRotY": [10.0, 20.0, 30.0],
    }).to_csv(session / "20240827_165610_Choice_VR1_.csv", index=False)

    (session / "20240827165612_FlyMetaData.json").write_text(json.dumps({
        "ExperimenterName": "Konstantin",
        "Comments": "CS-WT",
        "Flies": [{"VR": "VR1", "FlyID": "157", "Sex": "Female"}],
    }), encoding="utf-8")
    (session / "20240827_165610_ControlScene_sequenceConfig.json").write_text(json.dumps({
        "sequences": [{"sceneName": "Choice", "duration": 60, "parameters": {"configFile": "Choice_A_B.json"}}],
    }), encoding="utf-8")

    # Binary macOS exFAT AppleDouble resource forks sort lexicographically BEFORE '2'!
    apple_double_bytes = b"\x00\x05\x16\x07\x00\x02\x00\x00Mac OS X        \xb0\xff\xfe\x81"
    (session / "._20240827_165610_Choice_VR1_.csv").write_bytes(apple_double_bytes)
    (session / "._20240827165612_FlyMetaData.json").write_bytes(apple_double_bytes)
    (session / "._20240827_165610_ControlScene_sequenceConfig.json").write_bytes(apple_double_bytes)
    (session / ".DS_Store").write_bytes(apple_double_bytes)

    csvs = find_csv_files(str(session))
    assert [Path(p).name for p in csvs] == ["20240827_165610_Choice_VR1_.csv"]

    meta = load_folder_metadata(str(session))
    assert meta["fly_metadata"]["ExperimenterName"] == "Konstantin"

    io_ds = load_dataset(str(session))
    assert io_ds.frame is not None
    assert set(io_ds.frame["FlyID"].astype(str)) == {"157"}
    assert set(io_ds.frame["ConfigFile"].astype(str)) == {"Choice_A_B.json"}

    nds = nd_dataset.load_native_dataset(str(session))
    assert nds.header["categories"]["animal"] == ["157@VR1"]
    assert nds.header["categories"]["sex"] == ["Female"]
    assert nds.header["categories"]["comment"] == ["CS-WT"]
    assert nds.header["categories"]["experimenter"] == ["Konstantin"]

    # Browser drop manifest omits hidden ._* files while exFAT disk has them
    monkeypatch.setenv("TRAJ_DATA_ROOT", str(tmp_path))
    client = create_native_app().test_client()
    real_csv = session / "20240827_165610_Choice_VR1_.csv"
    resp = client.post("/api/resolve-drop", json={
        "folder": session.name,
        "files": [{"path": f"{session.name}/{real_csv.name}", "size": real_csv.stat().st_size}],
    })
    assert resp.status_code == 200
    assert resp.json["source"].endswith(session.name)


def test_fast_skip_sidecars_and_exclude_virtual_clones(tmp_path):
    pd.DataFrame({
        "Current Time": ["2025-06-28 09:55:20.000", "2025-06-28 09:55:21.000"],
        "VR": ["VR1", "VR1"],
        "Scene": ["Choice", "Choice"],
        "ConfigFile": ["Choice_Test.json", "Choice_Test.json"],
        "CurrentTrial": [0, 0],
        "CurrentStep": [0, 0],
        "GameObjectPosX": [0.0, 5.0],
        "GameObjectPosZ": [0.0, 5.0],
        "GameObjectRotY": [0.0, 45.0],
    }).to_csv(tmp_path / "20250628_095448_Choice_VR1_.csv", index=False)

    # Corrupt non-gzip bytes prove SimulatedData/BandData .csv.gz are skipped BEFORE gzip.open!
    (tmp_path / "2025-06-28_SimulatedData_Locust_VR1.csv.gz").write_bytes(b"NOT_VALID_GZIP_STREAM")
    (tmp_path / "2025-06-28_BandData_Mormon_VR1.csv.gz").write_bytes(b"NOT_VALID_GZIP_STREAM")
    (tmp_path / "DL220THP_Thermo3_250628.csv").write_text("Start Time: 28-06-2025 09:00:00\nEnd Time: 10:00\n")

    # Virtual clone CSVs with all 5 REQUIRED_COLUMNS (both via filename and via VR column)
    for fname, vr_val in [
        ("20250628_095448_Choice_LeaderLocust(Clone)_.csv", "LeaderLocust(Clone)"),
        ("20250628_095448_Optomotor_OptomotorDrum(Clone)_.csv", "OptomotorDrum(Clone)"),
        ("20250628_095448_stimulus_object.csv", "Grating Generator"),
    ]:
        pd.DataFrame({
            "Current Time": ["2025-06-28 09:55:20.000", "2025-06-28 09:55:21.000"],
            "VR": [vr_val, vr_val],
            "Scene": ["Choice", "Choice"],
            "CurrentTrial": [0, 0],
            "CurrentStep": [0, 0],
            "GameObjectPosX": [10.0, 20.0],
            "GameObjectPosZ": [10.0, 20.0],
        }).to_csv(tmp_path / fname, index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    counts = nds.header["counts"]
    assert counts["files"] == 1
    assert counts["sidecarFilesSkipped"] == 3
    assert counts["cloneFilesSkipped"] == 3
    assert counts["animals"] == 1
    assert "unknown" not in nds.header["categories"]["vr"]

    io_ds = load_dataset(str(tmp_path))
    assert io_ds.frame is not None
    assert len(io_ds.frame) == 2


def test_legacy_missing_current_trial_defaults_to_zero(tmp_path):
    pd.DataFrame({
        "Current Time": ["2023-11-30 20:10:29.000", "2023-11-30 20:10:30.000",
                         "2023-11-30 20:10:31.000", "2023-11-30 20:10:32.000"],
        "VR": ["VR1"] * 4,
        "Scene": ["ChoiceAssay"] * 4,
        "CurrentStep": [1, 1, 2, 2],
        "GameObjectPosX": [0.0, 1.0, 2.0, 3.0],
        "GameObjectPosZ": [0.0, 0.5, 1.0, 1.5],
        "GameObjectRotY": [0.0, 10.0, 20.0, 30.0],
    }).to_csv(tmp_path / "20231130_200720_ChoiceAssay_VR1_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    header, body = _unpack_header(nds.binary)
    assert header["counts"]["segments"] == 2
    assert _unpack_array(nds.binary, header, body, "segmentTrial").tolist() == [0.0, 0.0]
    assert _unpack_array(nds.binary, header, body, "segmentStep").tolist() == [1.0, 2.0]


def test_mtime_shifted_duplicates_and_recipe_parity_across_colliding_basenames(tmp_path):
    run_dir = tmp_path / "RunData" / "20250626_171635"
    backup_dir = tmp_path / "Backup" / "20250626_171635"
    other_dir = tmp_path / "RunData" / "20250626_180000"
    for d in (run_dir, backup_dir, other_dir):
        d.mkdir(parents=True)

    csv_a = run_dir / "test.csv"
    pd.DataFrame({
        "Current Time": ["2025-06-26 17:16:35.000", "2025-06-26 17:16:36.000"],
        "VR": ["VR1", "VR1"],
        "ConfigFile": ["Choice_A.json", "Choice_A.json"],
        "CurrentTrial": [0, 0],
        "CurrentStep": [0, 0],
        "GameObjectPosX": [0.0, 3.0],
        "GameObjectPosZ": [0.0, 4.0],
        "FlyID": ["fly-A", "fly-A"],
    }).to_csv(csv_a, index=False)
    (run_dir / "meta.json").write_text("{}")

    # Copy to Backup and shift mtime by +6 hours + 1.88s (simulating exFAT/ZIP timezone shift)
    csv_dup = backup_dir / "test.csv"
    shutil.copyfile(csv_a, csv_dup)
    st = csv_a.stat()
    os.utime(csv_dup, (st.st_atime + 21601.88, st.st_mtime + 21601.88))

    # Independent recording with colliding basename `test.csv`
    csv_b = other_dir / "test.csv"
    pd.DataFrame({
        "Current Time": ["2025-06-26 18:00:00.000", "2025-06-26 18:00:01.000", "2025-06-26 18:00:02.000"],
        "VR": ["VR1", "VR1", "VR1"],
        "ConfigFile": ["Choice_B.json", "Choice_B.json", "Choice_B.json"],
        "CurrentTrial": [0, 0, 0],
        "CurrentStep": [0, 0, 0],
        "GameObjectPosX": [0.0, -3.0, -6.0],
        "GameObjectPosZ": [0.0, 4.0, 8.0],
        "FlyID": ["fly-B", "fly-B", "fly-B"],
    }).to_csv(csv_b, index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    assert nds.header["counts"]["discoveredFiles"] == 3
    assert nds.header["counts"]["duplicateFilesSkipped"] == 1
    assert nds.header["counts"]["files"] == 2
    assert nds.header["counts"]["segments"] == 2

    io_ds = load_dataset(str(tmp_path))
    assert io_ds.frame is not None
    assert list(io_ds.frame["_seg_id"].cat.categories) == nds.header["segmentIds"]

    # URL-style integer filter code [1] in load_view_recipe matches native category index 1
    recipe = {
        "schema": "daari-deepa-view/v1",
        "source": str(tmp_path),
        "state": {"groupBy": "config", "filters": {"config": [1]}, "ranges": {}},
    }
    res = load_view_recipe(recipe)
    assert list(res.groups) == [nds.header["categories"]["config"][1]]


def test_interleaved_scenes_keep_trial_numbers_while_sequential_restarts_concatenate(tmp_path):
    # Session 1: 2 interleaved scenes over overlapping wall-clock times -> MUST NOT shift trials
    interleaved = tmp_path / "interleaved"
    interleaved.mkdir()
    for idx, scene in enumerate(("Landscape_None", "Landscape_Tree")):
        rows = []
        for trial in (0, 1):
            t0 = pd.Timestamp("2026-06-18T17:00:00") + pd.Timedelta(seconds=trial * 60 + idx * 10)
            for s in (0, 1):
                rows.append({
                    "Current Time": t0 + pd.Timedelta(seconds=s),
                    "VR": "VR1",
                    "Scene": scene,
                    "ConfigFile": "cfg.json",
                    "CurrentTrial": trial,
                    "CurrentStep": idx,
                    "GameObjectPosX": float(s),
                    "GameObjectPosZ": float(trial),
                    "FlyID": "10",
                })
        pd.DataFrame(rows).to_csv(interleaved / f"20260618_{scene}_VR1_.csv", index=False)

    nds_inter = nd_dataset.load_native_dataset(str(interleaved))
    h_i, b_i = _unpack_header(nds_inter.binary)
    assert sorted(set(_unpack_array(nds_inter.binary, h_i, b_i, "segmentTrial").tolist())) == [0.0, 1.0]

    # Session 2: Sequential restart in the SAME scene with non-overlapping times -> MUST continue trials
    restarted = tmp_path / "restarted"
    restarted.mkdir()
    for part, base_min in (("part1", 0), ("part2", 10)):
        rows = []
        for trial in (0, 1):
            t0 = pd.Timestamp("2026-06-18T18:00:00") + pd.Timedelta(minutes=base_min, seconds=trial * 20)
            for s in (0, 1):
                rows.append({
                    "Current Time": t0 + pd.Timedelta(seconds=s),
                    "VR": "VR1",
                    "Scene": "Choice",
                    "ConfigFile": "cfg.json",
                    "CurrentTrial": trial,
                    "CurrentStep": 0,
                    "GameObjectPosX": float(s + 1),
                    "GameObjectPosZ": float(trial),
                    "FlyID": "10",
                })
        pd.DataFrame(rows).to_csv(restarted / f"20260618_{part}_VR1_.csv", index=False)

    nds_res = nd_dataset.load_native_dataset(str(restarted))
    h_r, b_r = _unpack_header(nds_res.binary)
    assert _unpack_array(nds_res.binary, h_r, b_r, "segmentTrial").tolist() == [0.0, 1.0, 2.0, 3.0]


def test_placeholder_fly_ids_and_system_config_flag_empty_rigs(tmp_path):
    for s_idx, s_name in enumerate(("20260728_114631", "20260728_120023")):
        sdir = tmp_path / s_name
        sdir.mkdir()
        (sdir / f"{s_name}_ControlScene_system_config.json").write_text(json.dumps({
            "configs": [{"vrId": "VR1"}, {"vrId": "VR2"}],
        }))
        (sdir / f"{s_name}_FlyMetaData.json").write_text(json.dumps({
            "ExperimenterName": "Experimenter Name\n",
            "Comments": "Comments\n",
            "Flies": [
                {"VR": "VR1", "FlyID": f"ant-{s_idx}", "Sex": "Female"},
                {"VR": "VR2", "FlyID": "Ant ID", "Sex": "Female"},
                {"VR": "VR3", "FlyID": "0", "Sex": "Female"},
            ],
        }))
        # VR1 moves; VR2 has placeholder "Ant ID" and sits motionless; VR3 is unconfigured in system_config
        for vr, dx in (("VR1", 5.0), ("VR2", 0.0), ("VR3", 0.0)):
            pd.DataFrame({
                "Current Time": ["2026-07-28 11:46:35.000", "2026-07-28 11:46:36.000"],
                "VR": [vr, vr],
                "Scene": ["Choice", "Choice"],
                "ConfigFile": ["cfg.json", "cfg.json"],
                "CurrentTrial": [0, 0],
                "CurrentStep": [0, 0],
                "GameObjectPosX": [0.0, dx],
                "GameObjectPosZ": [0.0, dx],
                "GameObjectRotY": [90.0, 90.0 + dx * 5],
            }).to_csv(sdir / f"{s_name}_Choice_{vr}_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    header, body = _unpack_header(nds.binary)
    # "Ant ID" and "0" must NOT merge across the two sessions!
    assert len(header["categories"]["animal"]) == 6
    assert not any(a.startswith(("Ant ID@", "0@")) for a in header["categories"]["animal"])
    # Default placeholders "Comments" and "Experimenter Name" must be stripped (not emitted as categories)
    assert "comment" not in header["categories"]
    assert "experimenter" not in header["categories"]
    empty_flags = _unpack_array(nds.binary, header, body, "segmentEmptyRig").tolist()
    assert sum(empty_flags) == 4
    assert header["counts"]["emptyRigSegments"] == 4
    assert header["telemetry"]["hasEmptyRigs"] is True


def test_chronological_sort_preserves_step_execution_order_under_jitter(tmp_path):
    # Step 2 ran FIRST (t=0..2s), Step 0 ran SECOND (t=10..12s), with one jittered timestamp
    pd.DataFrame({
        "Current Time": [
            "2026-01-01T00:00:00.000",
            "2026-01-01T00:00:02.000",
            "2026-01-01T00:00:01.000",  # out-of-order triggers sort_frame_for_segments
            "2026-01-01T00:00:10.000",
            "2026-01-01T00:00:11.000",
        ],
        "CurrentTrial": [0, 0, 0, 0, 0],
        "CurrentStep": [2, 2, 2, 0, 0],
        "GameObjectPosX": [0.0, 2.0, 1.0, 0.0, 1.0],
        "GameObjectPosZ": [0.0, 0.0, 0.0, 1.0, 2.0],
        "ConfigFile": ["Step2.json", "Step2.json", "Step2.json", "Step0.json", "Step0.json"],
        "FlyID": ["fly-1"] * 5,
    }).to_csv(tmp_path / "jitter_VR1_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    header, body = _unpack_header(nds.binary)
    assert _unpack_array(nds.binary, header, body, "segmentStep").tolist() == [2.0, 0.0]
    assert _unpack_array(nds.binary, header, body, "segmentReplicate").tolist() == [1.0, 2.0]


def test_parameter_sweep_roi_conflicts_scope_by_folder_and_streaming_assets(tmp_path):
    sa_dir = tmp_path / "StreamingAssets"
    sa_dir.mkdir()
    (sa_dir / "Choice_Shared.json").write_text(json.dumps({
        "objects": [
            {"type": "tree", "position": {"x": -15, "z": 20}},
            {"type": "tree", "position": {"x": 15, "z": 20}},
        ]
    }))

    for s_name, tree_angle in (("session_0deg", 0), ("session_45deg", 45)):
        sdir = tmp_path / s_name
        sdir.mkdir()
        (sdir / f"{s_name}_ControlScene_Homing_Sun_Tree.json").write_text(json.dumps({
            "objects": [{"type": "tree01", "position": {"radius": 300, "angle": tree_angle}}],
        }))
        (sdir / f"{s_name}_ControlScene_sequenceConfig.json").write_text(json.dumps({
            "sequences": [
                {"sceneName": "Choice", "duration": 6, "parameters": {"configFile": "Homing_Sun_Tree.json"}},
                {"sceneName": "Choice", "duration": 6, "parameters": {"configFile": "Choice_Shared.json"}},
            ]
        }))
        pd.DataFrame({
            "Current Time": ["2025-02-13 11:51:58.000", "2025-02-13 11:51:59.000"],
            "VR": ["VR1", "VR1"],
            "CurrentTrial": [0, 0],
            "CurrentStep": [0, 1],
            "GameObjectPosX": [0.0, 1.0],
            "GameObjectPosZ": [0.0, 1.0],
        }).to_csv(sdir / f"{s_name}_Choice_VR1_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(tmp_path))
    assert nds.header["roiConflicts"] == ["Homing_Sun_Tree.json"]
    assert "Homing_Sun_Tree.json" not in nds.header["rois"]
    assert "Choice_Shared.json" in nds.header["rois"]
    fc = nds.header["roisByFolderConfig"]
    assert fc["session_0deg::Homing_Sun_Tree.json"][0]["angle"] == pytest.approx(0.0)
    assert fc["session_45deg::Homing_Sun_Tree.json"][0]["angle"] == pytest.approx(45.0)
    assert nds.header["suggestedUnits"]["label"] == "m"  # radius 300 / extent

    # Corrupt non-finite target geometry MUST still raise NativeDatasetError
    broken = tmp_path / "broken_session"
    broken.mkdir()
    (broken / "bad_ControlScene_Broken.json").write_text('{"objects":[{"position":{"x":1e309,"z":0}}]}')
    pd.DataFrame({
        "Current Time": ["2025-02-13 12:00:00", "2025-02-13 12:00:01"],
        "CurrentTrial": [0, 0], "CurrentStep": [0, 0],
        "GameObjectPosX": [0, 1], "GameObjectPosZ": [0, 1],
    }).to_csv(broken / "broken_VR1_.csv", index=False)
    with pytest.raises(nd_dataset.NativeDatasetError, match="Invalid target geometry"):
        nd_dataset.load_native_dataset(str(broken))


def test_config_labels_preserve_negative_signs_celestial_codes_and_multi_object_targets():
    neg = _display_config("StripeFixationConfig_white_cylinder_up_-30.json")
    pos = _display_config("StripeFixationConfig_white_cylinder_up_30.json")
    assert neg != pos
    assert "-30" in neg

    assert _display_config("choice____.json") != _display_config("choice_LSM.json")
    assert "agl1000" in _display_config("choice__SM_agl1000.json")

    multi_targets = [
        {"x": -10, "z": 5, "r": 11.18, "side": "left", "type": "Locust"},
        {"x": -10, "z": 10, "r": 14.14, "side": "left", "type": "Locust"},
        {"x": -10, "z": 15, "r": 18.03, "side": "left", "type": "Locust"},
        {"x": 10, "z": 5, "r": 11.18, "side": "right", "type": "Locust_black"},
        {"x": 10, "z": 10, "r": 14.14, "side": "right", "type": "Locust_black"},
        {"x": 10, "z": 15, "r": 18.03, "side": "right", "type": "Locust_black"},
    ]
    pres_a = _config_presentation("Choice_GreenSwarm_BlackSwarm.json", multi_targets)
    pres_b = _config_presentation("Choice_BlackSwarm_GreenSwarm.json", [
        {**t, "type": "Locust_black" if t["side"] == "left" else "Locust"} for t in multi_targets
    ])
    assert pres_a["label"] == "Left: GreenSwarm · Right: BlackSwarm"
    assert pres_b["label"] == "Left: BlackSwarm · Right: GreenSwarm"
    assert pres_a["mirrorKey"] == pres_b["mirrorKey"]
    assert pres_a["mirrorSign"] == -pres_b["mirrorSign"]


def test_retention_invariance_row_dt_pre_retention_r_and_edge_cases(monkeypatch, tmp_path):
    # File 1: uncompressed .csv with 1 short 2s segment (21 pts) + 1 long 60s noisy walk (601 pts) + 1 single-row seg + 1 stationary seg
    rng = np.random.default_rng(42)
    rows_plain = []
    t0 = pd.Timestamp("2026-01-01T00:00:00")
    # Seg 0: short 2s (21 rows at 100ms)
    for i in range(21):
        rows_plain.append({
            "Current Time": t0 + pd.Timedelta(milliseconds=i * 100),
            "CurrentTrial": 0, "CurrentStep": 0,
            "GameObjectPosX": float(i) * 0.2, "GameObjectPosY": 300.0 - i * 0.5,
            "GameObjectPosZ": float(i) * 0.5, "GameObjectRotY": 20.0,
            "SensPosX": float(i) * 0.1, "SensPosY": float(i) * 0.2,
            "SensRotYRad": float(np.sin(i * 0.5) * 0.4),
            "stepName": "approach", "loopIndex": 1, "blackSideAtTrialStart": "left",
        })
    # Seg 1: long 60s noisy walk (601 rows at 100ms) with high-frequency sway so chord-subsampling would inflate R!
    x, z = 0.0, 0.0
    for i in range(601):
        if i > 0:
            ang = math.radians(55.0 if i % 2 == 0 else -55.0)  # true step R = cos(55°) ≈ 0.5736, subsampled even stride -> R = 1.0!
            x += math.sin(ang)
            z += math.cos(ang)
        rows_plain.append({
            "Current Time": t0 + pd.Timedelta(seconds=10) + pd.Timedelta(milliseconds=i * 100),
            "CurrentTrial": 0, "CurrentStep": 1,
            "GameObjectPosX": x, "GameObjectPosY": 250.0,
            "GameObjectPosZ": z, "GameObjectRotY": 55.0 if i % 2 == 0 else -55.0,
            "SensPosX": x * 0.5, "SensPosY": z * 0.5,
            "SensRotYRad": float(rng.normal(0.0, 0.35)),
            "stepName": "stimulus", "loopIndex": 2, "blackSideAtTrialStart": "right",
        })
    # Seg 2: 1-row segment
    rows_plain.append({
        "Current Time": t0 + pd.Timedelta(seconds=100),
        "CurrentTrial": 0, "CurrentStep": 2,
        "GameObjectPosX": 5.0, "GameObjectPosY": 250.0, "GameObjectPosZ": 5.0,
        "GameObjectRotY": 135.0, "SensPosX": 0.0, "SensPosY": 0.0, "SensRotYRad": 0.0,
        "stepName": "abort", "loopIndex": 2, "blackSideAtTrialStart": "right",
    })
    # Seg 3: Stationary 30-row segment (3.0s, distance = 0) + multi-day offset (200,000s later!)
    for i in range(30):
        rows_plain.append({
            "Current Time": t0 + pd.Timedelta(seconds=200_000) + pd.Timedelta(milliseconds=i * 100),
            "CurrentTrial": 0, "CurrentStep": 3,
            "GameObjectPosX": 0.0, "GameObjectPosY": 250.0, "GameObjectPosZ": 0.0,
            "GameObjectRotY": 90.0, "SensPosX": 0.0, "SensPosY": 0.0, "SensRotYRad": 0.0,
            "stepName": "immobile", "loopIndex": 2, "blackSideAtTrialStart": "right",
        })
    plain_df = pd.DataFrame(rows_plain)
    plain_df.to_csv(tmp_path / "plain_VR1_.csv", index=False)

    # File 2: gzipped .csv.gz with identical row count to verify fair uncompressed row-quota!
    gz_df = plain_df.copy()
    gz_df.to_csv(tmp_path / "compressed_VR2_.csv.gz", index=False, compression="gzip")

    # Reference full-resolution dataset (budget = 0)
    monkeypatch.setattr(nd_dataset, "LOAD_ROW_BUDGET", 0)
    full_ds = nd_dataset._build_native_dataset(str(tmp_path))
    fh, fb = _unpack_header(full_ds.binary)
    full_mov_r = _unpack_array(full_ds.binary, fh, fb, "segmentMovementR").copy()
    full_ori_r = _unpack_array(full_ds.binary, fh, fb, "segmentOrientationR").copy()

    # Subsampled dataset (budget = 160 across both files -> ~8x subsampling)
    monkeypatch.setattr(nd_dataset, "LOAD_ROW_BUDGET", 160)
    sub_ds = nd_dataset._build_native_dataset(str(tmp_path))
    sh, sb = _unpack_header(sub_ds.binary)

    sub_mov_r = _unpack_array(sub_ds.binary, sh, sb, "segmentMovementR")
    sub_ori_r = _unpack_array(sub_ds.binary, sh, sb, "segmentOrientationR")
    np.testing.assert_allclose(sub_mov_r, full_mov_r, rtol=1e-5, equal_nan=True)
    np.testing.assert_allclose(sub_ori_r, full_ori_r, rtol=1e-5, equal_nan=True)
    # Zigzag segment 1 true R ≈ cos(55°) ≈ 0.5736 (NOT inflated toward 1.0!)
    assert sub_mov_r[1] == pytest.approx(math.cos(math.radians(55.0)), abs=0.02)

    # Verify 1-row segment (index 2) and stationary segment (index 3) invariants
    pts = _unpack_array(sub_ds.binary, sh, sb, "segmentPoints")
    tort = _unpack_array(sub_ds.binary, sh, sb, "segmentTortuosity")
    assert pts[2] == 1
    assert np.isnan(sub_ori_r[2]) and np.isnan(sub_mov_r[2]) and np.isnan(tort[2])
    assert np.isnan(tort[3])  # stationary segment must be NaN, never 1.0!

    # Verify sum(rowDt[s:e]) == segmentDuration[seg] and fair .csv vs .csv.gz retention
    seg_arr = _unpack_array(sub_ds.binary, sh, sb, "segment")
    row_dt = _unpack_array(sub_ds.binary, sh, sb, "rowDt")
    seg_dur = _unpack_array(sub_ds.binary, sh, sb, "segmentDuration")
    for s_idx in range(sh["counts"]["segments"]):
        mask = seg_arr == s_idx
        assert float(row_dt[mask].sum()) == pytest.approx(float(seg_dur[s_idx]), abs=1e-3)

    # Long 60s seg (index 1) retains vastly more rows than short 2s seg (index 0), and .csv.gz ~= .csv
    assert int((seg_arr == 1).sum()) > int((seg_arr == 0).sum()) * 5
    plain_kept = int((seg_arr < 4).sum())
    gz_kept = int((seg_arr >= 4).sum())
    assert abs(plain_kept - gz_kept) <= 4

    # Verify Float64 replayTime preserves exact 100ms delta after 200,000s offset!
    replay_t = _unpack_array(sub_ds.binary, sh, sb, "replayTime")
    assert replay_t.dtype == np.float64
    seg3_t = replay_t[seg_arr == 3]
    assert np.all(np.diff(seg3_t) > 0.05)

    # Verify Rekkefly SensRotYRad auto-flight, y altitude, sensPosX/Y, and extra categories
    assert sh["flight"] == {"recorded": True, "variance": True}
    assert "flightVariance" in sh["arrays"] and "y" in sh["arrays"] and "sensPosX" in sh["arrays"]
    assert sh["telemetry"]["hasAltitudeY"] is True
    assert sh["telemetry"]["hasSensorPos"] is True
    assert sh["telemetry"]["hasSteeringVar"] is True
    assert set(sh["categories"]["stepName"]) >= {"approach", "stimulus", "abort", "immobile"}
    assert set(sh["categories"]["loopIndex"]) == {"1", "2"}
    assert set(sh["categories"]["swapSide"]) == {"left", "right"}


def test_mad_gated_smoothed_velocity_preserves_clean_sprint_and_clips_teleport():
    # Clean trajectory accelerating smoothly from 10 to 30 u/s (no tracking reset)
    n = 400
    t = pd.date_range("2026-01-01", periods=n, freq="10ms")
    dt = 0.01
    speeds_true = 15.0 + 5.0 * np.sin(np.linspace(0, 4 * np.pi, n))
    speeds_true[200:215] = 32.0  # genuine sprint within MAD envelope
    x = np.cumsum(speeds_true * dt)
    clean_df = pd.DataFrame({
        "_seg_id": ["s0"] * n,
        "Current Time": t,
        "GameObjectPosX": x,
        "GameObjectPosZ": np.zeros(n),
    })
    clean_sm = smoothed_velocity(clean_df, window=5)
    assert float(np.nanmax(clean_sm)) == pytest.approx(32.0, abs=0.5)

    # Inject a 1-frame arena teleport jump (+500 units in 10ms = 50,000 u/s)
    jump_x = x.copy()
    jump_x[300:] += 500.0
    jump_df = clean_df.assign(GameObjectPosX=jump_x)
    jump_sm = smoothed_velocity(jump_df, window=5)
    assert float(np.nanmax(jump_sm)) < 50.0

    # Time-windowed tortuosity on stationary frame stays all-NaN
    stat_df = clean_df.assign(GameObjectPosX=np.zeros(n), GameObjectPosZ=np.zeros(n))
    assert np.isnan(compute_tortuosity(stat_df)).all()
    st = compute_segment_stats(stat_df)
    assert np.isnan(float(st.iloc[0]["median_local_tortuosity"]))


def test_browse_endpoint_gzip_caching_and_idle_frame_release(monkeypatch, tmp_path):
    s1 = tmp_path / "0114"
    s2 = tmp_path / "0115"
    s1.mkdir(); s2.mkdir()
    for sdir in (s1, s2):
        pd.DataFrame({
            "Current Time": ["2026-01-14T10:00:00", "2026-01-14T10:00:01"],
            "CurrentTrial": [0, 0], "CurrentStep": [0, 0],
            "GameObjectPosX": [0.0, 1.0], "GameObjectPosZ": [0.0, 1.0],
        }).to_csv(sdir / "20260114_Choice_Migration_VR1_.csv", index=False)
        (sdir / "._20260114_Choice_Migration_VR1_.csv").write_bytes(b"\x00\x05\x16\x07")
        (sdir / "SimulatedData_swarm.csv.gz").write_bytes(b"skip")

    monkeypatch.setenv("TRAJ_DATA_ROOT", str(tmp_path))
    app = create_native_app()
    client = app.test_client()

    browse_resp = client.get(f"/api/browse?path={s1}")
    assert browse_resp.status_code == 200
    bjson = browse_resp.json
    assert bjson["ok"] is True
    assert bjson["path"] == str(s1)
    assert [e["name"] for e in bjson["entries"]] == ["20260114_Choice_Migration_VR1_.csv"]
    assert bjson["entries"][0]["rigHint"] == "Flight"
    assert [sib["name"] for sib in bjson["siblings"]] == ["0114", "0115"]
    assert all(sib["csvCount"] == 1 for sib in bjson["siblings"])

    # Live-only server blocks /api/browse
    live_client = create_native_app(live_only=True).test_client()
    assert live_client.get("/api/browse").status_code == 403

    # Loopback skips gzip even when Accept-Encoding: gzip is sent; _frame is dropped in cache
    loop_resp = client.post(
        "/api/load",
        json={"source": str(s1)},
        headers={"Accept-Encoding": "gzip"},
        environ_base={"REMOTE_ADDR": "127.0.0.1"},
    )
    assert loop_resp.status_code == 200
    assert loop_resp.headers.get("Content-Encoding") is None

    cached_ds = nd_dataset.load_native_dataset(str(s1))
    assert cached_ds._frame is None  # idle DataFrame released!
    assert len(cached_ds.frame) == 2  # lazy property still works for Python callers!

    # Non-loopback client receives cached gzip payload
    remote_resp = client.post(
        "/api/load",
        json={"source": str(s1)},
        headers={"Accept-Encoding": "gzip"},
        environ_base={"REMOTE_ADDR": "192.168.1.50"},
    )
    assert remote_resp.status_code == 200
    assert remote_resp.headers.get("Content-Encoding") == "gzip"
    assert cached_ds._binary_gzip is not None


def test_walking_deg2rad_sens_rot_does_not_hallucinate_flight_or_wraparound_variance(tmp_path):
    # 1. Walking rig (2026+ HejjeTrac): SensRotY crosses 0 <-> 360° and SensRotYRad == deg2rad(SensRotY)
    walk_dir = tmp_path / "walking"
    walk_dir.mkdir()
    yaw_deg = [359.0 if i % 2 == 0 else 1.0 for i in range(40)]  # tight 2° sway across 0/360° wrap!
    pd.DataFrame({
        "Current Time": [pd.Timestamp("2026-07-28T12:00:00") + pd.Timedelta(milliseconds=i * 50) for i in range(40)],
        "CurrentTrial": [0] * 40,
        "CurrentStep": [0] * 40,
        "GameObjectPosX": [float(i) * 0.1 for i in range(40)],
        "GameObjectPosZ": [float(i) * 0.5 for i in range(40)],
        "GameObjectRotY": yaw_deg,
        "SensPosX": [float(i) * -2.0 for i in range(40)],
        "SensPosY": [float(i) * 1.5 for i in range(40)],
        "SensRotY": yaw_deg,
        "SensRotYRad": [math.radians(d) for d in yaw_deg],
    }).to_csv(walk_dir / "walk_VR1_.csv", index=False)

    walk_ds = nd_dataset.load_native_dataset(str(walk_dir))
    wh, wb = _unpack_header(walk_ds.binary)
    assert wh.get("flight", {}) == {}
    walk_svar = float(_unpack_array(walk_ds.binary, wh, wb, "segmentSteeringVar")[0])
    # Circular variance of ±1° around 0° is 2 * (1 - cos(1°)) ≈ 0.000305 rad² (NOT ~9.8 rad² wraparound!)
    assert walk_svar < 0.01

    # 2. Rekkefly flight rig: SensPosX = WBA_L, SensPosY = WBA_R, SensRotYRad = WBA_L - WBA_R != deg2rad(SensRotY)
    fly_dir = tmp_path / "flight"
    fly_dir.mkdir()
    wba_diff = [0.35 if i % 2 == 0 else -0.35 for i in range(40)]
    pd.DataFrame({
        "Current Time": [pd.Timestamp("2026-09-26T23:00:00") + pd.Timedelta(milliseconds=i * 50) for i in range(40)],
        "CurrentTrial": [0] * 40,
        "CurrentStep": [0] * 40,
        "GameObjectPosX": [float(i) * 0.2 for i in range(40)],
        "GameObjectPosY": [300.0 for _ in range(40)],
        "GameObjectPosZ": [float(i) * 1.0 for i in range(40)],
        "GameObjectRotY": [float((i * 7) % 360) for i in range(40)],
        "SensPosX": [0.5 * d for d in wba_diff],
        "SensPosY": [-0.5 * d for d in wba_diff],
        "SensRotY": [float((i * 7) % 360) for i in range(40)],
        "SensRotYRad": wba_diff,
    }).to_csv(fly_dir / "flight_VR1_.csv", index=False)

    fly_ds = nd_dataset.load_native_dataset(str(fly_dir))
    fh, fb = _unpack_header(fly_ds.binary)
    assert fh["flight"]["recorded"] is True
    assert fh["flight"]["variance"] is True
    assert fh["telemetry"]["hasAltitudeY"] is False  # flat Y == 300.0 -> not 3D altitude space!
    fly_frac = float(_unpack_array(fly_ds.binary, fh, fb, "segmentFlightFraction")[0])
    assert fly_frac > 0.8


def test_recipe_and_url_full_parity_empty_selection_gates_and_sensor_space(tmp_path):
    from urllib.parse import quote
    from trajectory_dashboard.recipe import recipe_from_url

    sdir = tmp_path / "optomotor_session"
    sdir.mkdir()
    (sdir / "20260628_ControlScene_system_config.json").write_text(json.dumps({
        "configs": [{"vrId": "VR1"}, {"vrId": "VR2"}],
    }))
    (sdir / "20260628_FlyMetaData.json").write_text(json.dumps({
        "ExperimenterName": "Dr. Rao",
        "Comments": "id3 light pano, original position",
        "Flies": [
            {"VR": "VR1", "FlyID": "mormon-1", "Sex": "Female"},
            {"VR": "VR2", "FlyID": "mormon-2", "Sex": "Male"},
            {"VR": "VR3", "FlyID": "0", "Sex": "Female"},
        ],
    }))

    # VR1: open-loop treadmill run (GameObjectPos == 0, SensPos moves 15 units, active yaw sway)
    pd.DataFrame({
        "Current Time": [pd.Timestamp("2026-06-28T10:00:00") + pd.Timedelta(milliseconds=i * 100) for i in range(20)],
        "VR": ["VR1"] * 20,
        "ConfigFile": ["Optomotor_A.json"] * 20,
        "CurrentTrial": [0] * 10 + [1] * 10,
        "CurrentStep": [0] * 20,
        "GameObjectPosX": [0.0] * 20,
        "GameObjectPosY": [1.0] * 20,  # flat eye height -> hasAltitudeY must stay False
        "GameObjectPosZ": [0.0] * 20,
        "GameObjectRotY": [float((i * 25) % 360) for i in range(20)],
        "SensPosX": [float(i) * 0.8 for i in range(20)],
        "SensPosY": [float(i) * 0.6 for i in range(20)],
        "stepName": ["habituation"] * 10 + ["stimulus"] * 10,
        "loopIndex": [1] * 10 + [2] * 10,
        "blackSideAtTrialStart": ["left"] * 10 + ["right"] * 10,
    }).to_csv(sdir / "20260628_Optomotor_VR1_.csv", index=False)

    # VR2: tethered stationary segment with zero steering variance
    pd.DataFrame({
        "Current Time": ["2026-06-28T10:00:00", "2026-06-28T10:00:01", "2026-06-28T10:00:02"],
        "VR": ["VR2", "VR2", "VR2"],
        "ConfigFile": ["Optomotor_B.json"] * 3,
        "CurrentTrial": [0, 0, 0],
        "CurrentStep": [0, 0, 0],
        "GameObjectPosX": [0.0, 0.0, 0.0],
        "GameObjectPosY": [1.0, 1.0, 1.0],
        "GameObjectPosZ": [0.0, 0.0, 0.0],
        "GameObjectRotY": [45.0, 45.0, 45.0],
        "SensPosX": [0.0, 0.0, 0.0],
        "SensPosY": [0.0, 0.0, 0.0],
        "stepName": ["stimulus"] * 3,
        "loopIndex": [1] * 3,
        "blackSideAtTrialStart": ["left"] * 3,
    }).to_csv(sdir / "20260628_Optomotor_VR2_.csv", index=False)

    # VR3: unconfigured empty rig (VR3 not in system_config.json)
    pd.DataFrame({
        "Current Time": ["2026-06-28T10:00:00", "2026-06-28T10:00:01"],
        "VR": ["VR3", "VR3"],
        "ConfigFile": ["Optomotor_A.json"] * 2,
        "CurrentTrial": [0, 0],
        "CurrentStep": [0, 0],
        "GameObjectPosX": [0.0, 0.0],
        "GameObjectPosZ": [0.0, 0.0],
    }).to_csv(sdir / "20260628_Optomotor_VR3_.csv", index=False)

    nds = nd_dataset.load_native_dataset(str(sdir))
    assert nds.header["telemetry"]["hasAltitudeY"] is False
    assert nds.header["telemetry"]["hasSensorPos"] is True
    assert nds.header["telemetry"]["hasEmptyRigs"] is True

    # 1. Explicit "None" selection ([] in filtersByLabel or [-1] in filters) -> 0 rows!
    none_label_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(sdir),
        "filtersByLabel": {"config": []},
        "state": {"groupBy": "config", "filters": {}},
    })
    assert none_label_view.filter_spec.configs == ()
    assert len(none_label_view.filter_result.filtered) == 0

    none_code_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(sdir),
        "state": {"groupBy": "config", "filters": {"config": [-1]}},
    })
    assert none_code_view.filter_spec.configs == ()
    assert len(none_code_view.filter_result.filtered) == 0

    # 2. Default excludeEmptyRigs=True drops unconfigured VR3 (keeps 3 of 4 segments); False keeps all 4
    default_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(sdir),
        "state": {"groupBy": "animal", "filters": {}},
    })
    assert default_view.filter_spec.exclude_empty_rigs is True
    assert default_view.filter_result.filtered["_seg_id"].nunique() == 3
    assert set(default_view.groups.keys()) == {"mormon-1@VR1", "mormon-2@VR2"}

    all_rigs_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(sdir),
        "state": {"groupBy": "vr", "excludeEmptyRigs": False, "filters": {}},
    })
    assert all_rigs_view.filter_result.filtered["_seg_id"].nunique() == 4

    # 3. Dynamic MATREX category filters (sex, comment, stepName, loopIndex, swapSide) + minSteeringVar + sensor minDisplacement
    sensor_view = load_view_recipe({
        "schema": "daari-deepa-view/v1",
        "source": str(sdir),
        "filtersByLabel": {
            "sex": ["Female"],
            "comment": ["id3 light pano, original position"],
            "stepName": ["stimulus"],
            "loopIndex": ["2"],
            "swapSide": ["right"],
        },
        "state": {
            "groupBy": "stepName",
            "coordinateSpace": "sensor",
            "minSteeringVar": 0.05,
            "minDisplacement": 5.0,  # 0 in arena space, ~9.0 in sensor space!
        },
    })
    assert sensor_view.filter_result.filtered["_seg_id"].nunique() == 1
    assert list(sensor_view.groups.keys()) == ["stimulus"]

    # 4. URL query parsing for coord, solo, excl, and quality JSON
    quality_q = quote(json.dumps({"minSteeringVar": 0.05, "excludeEmptyRigs": True}))
    url = (
        f"http://127.0.0.1:8060/?source={quote(str(sdir))}"
        f"&group=file&coord=sensor&solo=1&excl=%5B0%5D&quality={quality_q}"
    )
    parsed = recipe_from_url(url)
    assert parsed.state["coordinateSpace"] == "sensor"
    assert parsed.state["soloSegment"] == 1
    assert parsed.state["excludedSegments"] == [0]
    url_view = load_view_recipe(url)
    assert url_view.filter_result.filtered["_seg_id"].nunique() == 1
    assert list(url_view.filter_result.filtered["_seg_id"].unique()) == [nds.header["segmentIds"][1]]


def test_smoke_routes_and_ci_spec_path_are_valid():
    repo_root = Path(__file__).resolve().parents[1]
    wf_text = (repo_root / ".github" / "workflows" / "native-build.yml").read_text(encoding="utf-8")
    assert "'daarideepa.spec'" in wf_text
    assert "'daari-deepa.spec'" not in wf_text

    client = create_native_app().test_client()
    for route in (
        "/static/dashboard.css",
        "/static/css/shell.css",
        "/static/worker/table.js",
        "/static/worker/filter_engine.js",
        "/static/spatial/trajectory_gl.js",
        "/static/charts/roi.js",
        "/static/ui/store.js",
        "/static/ui/url_recipe.js",
        "/api/browse?path=daarideepa:demo",
    ):
        resp = client.get(route)
        assert resp.status_code == 200, f"Route failed: {route}"
        assert len(resp.data) > 100


def test_load_view_recipe_supports_synthetic_demo_source():
    demo_recipe = {
        "schema": "daari-deepa-view/v1",
        "source": "daarideepa:demo",
        "state": {"groupBy": "config", "filters": {}, "ranges": {}},
    }
    res = load_view_recipe(demo_recipe)
    assert res.dataset.pattern == "daarideepa:demo"
    assert res.filter_result.filtered is not None
    assert int(res.filter_result.filtered["_seg_id"].nunique()) == 40
    assert len(res.groups) == 2

    empty_demo = {
        "schema": "daari-deepa-view/v1",
        "source": "daarideepa:demo",
        "filtersByLabel": {"config": []},
        "state": {"groupBy": "config", "filters": {"config": []}, "ranges": {}},
    }
    empty_res = load_view_recipe(empty_demo)
    assert empty_res.filter_result.filtered is None or len(empty_res.filter_result.filtered) == 0



