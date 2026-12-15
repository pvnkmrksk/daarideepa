"""Recorded Choice_desync progression, excluded streams, and source resolution."""

from pathlib import Path
import shutil
import subprocess

import numpy as np
import pandas as pd
import pytest

import app
from native_dashboard import dataset as native
from native_dashboard.server import create_native_app
from trajectory_dashboard import io


def _recording(lengths=(3, 4, 3), start="2026-01-01", rig="VR1"):
    run = np.repeat(np.arange(len(lengths)), lengths)
    return pd.DataFrame({
        "Current Time": pd.date_range(start, periods=len(run), freq="100ms"),
        "VR": rig, "Scene": "Choice_desync", "FlyID": "animal7",
        "CurrentTrial": 2, "CurrentStep": 4,
        "GameObjectPosX": np.concatenate([np.arange(n) for n in lengths]),
        "GameObjectPosZ": 100 * run,
        "stepIndex": run % 2, "stepName": np.where(run % 2, "Choice", "Reset"),
        "loopIndex": run // 2, "cumulativeStep": run,
    })


def test_independent_rigs_and_reset_gaps_in_both_dashboards(tmp_path, monkeypatch):
    sizes = 0
    for rig, lengths in [("VR1", (3, 4, 3)), ("VR2", (5, 5))]:
        path = tmp_path / f"Choice_desync_{rig}_.csv"
        _recording(lengths, rig=rig).to_csv(path, index=False)
        sizes += path.stat().st_size
    (tmp_path / "raw.jsonl").write_text("raw")
    for name in ("LocoAgent_001.csv", "run_Locust-Agent_4.csv.gz", "agents.csv"):
        _recording().to_csv(tmp_path / name, index=False)
    _recording(rig="LocoAgent 34").to_csv(tmp_path / "other.csv", index=False)

    original = pd.read_csv
    parsed = []

    def read_animal(path, **kwargs):
        parsed.append(Path(path).name)
        return original(path, **kwargs)

    monkeypatch.setattr(pd, "read_csv", read_animal)
    monkeypatch.setattr(native, "LOAD_ROW_BUDGET", 10)
    calls = []
    dataset = native.load_native_dataset(str(tmp_path), keep_frame=True,
                                        progress=lambda *args: calls.append(args))
    assert calls[0] == (0, 2, 0, sizes)
    assert calls[-1] == (2, 2, sizes, sizes)
    assert dataset.header["counts"]["sourceBytes"] == sizes
    assert dataset.header["counts"]["asyncFiles"] == 2
    assert dataset.header["counts"]["segments"] == 5
    assert dataset.header["categories"]["stepName"] == ["Reset", "Choice"]
    assert dataset.stats.distance_walked.tolist() == [2, 3, 2, 4, 4]
    retained = dataset.frame.groupby("_seg_id", sort=False, observed=True)
    assert retained.TrialIndex.first().tolist() == [1, 2, 3, 1, 2]
    assert retained.GameObjectPosX.last().tolist() == [2, 3, 2, 4, 4]
    assert retained.GameObjectPosX.first().eq(0).all()
    frame, stats, _ = app._load_data(str(tmp_path))
    assert len(parsed) == 4 and all("Choice_desync_VR" in name for name in parsed)
    assert len(frame) == 20
    assert stats.distance_walked.tolist() == [2, 3, 2, 4, 4]
    _, records = app._prepare_merged_groups(frame, "config", "separate", 1, "none", 500)
    assert len(records) == 1
    _, z, _, _ = app._record_arrays(records[0])
    assert np.isnan(z).sum() == 4
    assert np.nanmax(np.abs(np.diff(z))) == 0


@pytest.mark.parametrize("markers", [
    {"cumulativeStep": [0, "0.0", 1, 1, 0, 0]},
    {"stepIndex": [-1, -1, 0, 0, 1, 1]},
    {"loopIndex": [0, 0, 1, 1, 2, 2]},
    {"stepName": ["A", "A", "B", "B", "A", "A"]},
])
def test_reset_markers_and_reused_values(tmp_path, markers):
    path = tmp_path / "session.csv.gz"
    data = _recording((2, 2, 2)).drop(columns=["stepIndex", "stepName", "loopIndex", "cumulativeStep"])
    if "cumulativeStep" in markers:
        data = data.drop(columns=["CurrentStep", "CurrentTrial"])
    data.assign(**markers).to_csv(path, index=False)
    for numeric in (True, False):
        df = io.load_csv_fast(str(path), include_numeric=numeric)
        assert df.TrialIndex.tolist() == [1, 1, 2, 2, 3, 3]
        assert df.CurrentStep.nunique() == df.CurrentTrial.nunique() == 1


def test_standard_defaults_and_restarted_file_id_rebuild(tmp_path):
    for i in range(2):
        folder = tmp_path / str(i)
        folder.mkdir()
        _recording(start=f"2026-01-0{i+1}").to_csv(folder / "same_VR1_.csv", index=False)
    path = tmp_path / "standard_VR2_.csv"
    _recording(rig="VR2").assign(stepIndex=-1, stepName="", loopIndex=0, cumulativeStep=0).to_csv(path, index=False)
    assert io.load_csv_fast(str(path))._seg_id.unique().tolist() == ["standard_VR2_.csv_T2_S4"]
    for result in (io.load_dataset(str(tmp_path), row_budget=17), native._build_native_dataset(str(tmp_path))):
        assert result.frame._seg_id.nunique() == 7
        assert set(result.frame._seg_id) == set(result.stats.seg_id)
        assert set(result.frame.CurrentTrial) == {2, 3}


def test_drop_resolves_only_the_selected_source_and_normalizes_uri(tmp_path, monkeypatch):
    monkeypatch.setenv("TRAJ_DATA_ROOT", str(tmp_path))
    folder = tmp_path / "Mounted share #1"
    folder.mkdir()
    path = folder / "VR1.csv"
    _recording().to_csv(path, index=False)
    (folder / "LocoAgents.csv").write_text("ignore")
    (folder / "raw.jsonl").write_text("ignore")
    client = create_native_app().test_client()
    for name, relative, expected in [(folder.name, f"{folder.name}/{path.name}", folder), ("", path.name, path)]:
        manifest = [{"path": relative, "size": path.stat().st_size}]
        result = client.post("/api/resolve-drop", json={"folder": name, "files": manifest})
        assert result.json["source"] == str(expected.resolve())
    assert io.find_csv_files(str(folder / "raw.jsonl")) == []
    response = client.post("/api/load", json={"source": folder.as_uri()})
    assert response.status_code == 200
    assert native.get_native_dataset(response.headers["X-Dataset-Id"]).pattern == str(folder)


def test_drop_transfer_prefers_real_paths_and_skips_non_animal_streams():
    if not shutil.which("node"):
        pytest.skip("Needs Node.js")
    script = r"""
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const js = readFileSync("native_dashboard/static/ui/drop.js");
const {droppedPath, collectDroppedItems} = await import("data:text/javascript;base64," + js.toString("base64"));
const transfer = (uri, text) => ({files: [{name:"fake.csv"}], getData: key => key === "text/plain" ? text : uri});
assert.equal(droppedPath(transfer("# ignored\r\nfile:///Volumes/My%20Share/Run", "")), "file:///Volumes/My%20Share/Run");
assert.equal(droppedPath(transfer("", '"/Volumes/Test share"')), "/Volumes/Test share");
assert.equal(droppedPath(transfer("", String.raw`\\server\share\folder`)), String.raw`\\server\share\folder`);
assert.equal(droppedPath(transfer("", "C:\\fakepath\\VR1.csv")), "");
const touched = [];
const entries = ["VR1.csv.gz", "world.jsonl", "LocoAgent_4.csv", "LocustAgents.csv.gz", "._VR1.csv", "config.json"].map(name =>
  ({webkitGetAsEntry: () => ({isFile:true, name, file: cb => { touched.push(name); cb({name, size:10}); }})}));
await collectDroppedItems({items:entries});
assert.deepEqual(touched, ["VR1.csv.gz"]);
const listeners = {};
const window = {addEventListener(key, cb) { listeners[key] = cb; }};
const liveMode = false, byId = () => ({}), sourceInput = {}, loaded = [];
const loadDataset = async path => loaded.push(path);
const sourceBrowser = {showSourceError: assert.fail};
"""
    root = Path(__file__).resolve().parents[1]
    app_js = (root / "native_dashboard/static/app.js").read_text()
    script += app_js[app_js.index("let dragDepth = 0;"):app_js.index("// Live MATREX telemetry mode")]
    script += r"""
const uri = "file:///Volumes/Mounted%20Share/Session";
const drag = {...transfer(uri, ""), types:["Files","text/uri-list"], items:entries};
await listeners.drop({preventDefault(){}, dataTransfer:drag});
assert.deepEqual(loaded, [uri]);
assert.equal(sourceInput.value, uri);
assert.deepEqual(touched, ["VR1.csv.gz"]);
"""
    subprocess.run(["node", "--input-type=module", "-e", script], check=True,
                   cwd=root)


def test_progress_scoped_to_load_and_cleared_on_completion(tmp_path, monkeypatch):
    path = tmp_path / "VR1.csv"
    _recording().to_csv(path, index=False)
    (tmp_path / "LocoAgents.csv").write_bytes(b"ignored")
    server = create_native_app()
    token = "a" * 32
    endpoint = f"/api/load-progress?id={token}"
    original = io.load_csv_fast
    snapshots = []

    def read(path, **kwargs):
        client = server.test_client()
        snapshots.append(client.get(endpoint).json)
        assert client.get(endpoint + "0").json == {}
        return original(path, **kwargs)

    monkeypatch.setattr(io, "load_csv_fast", read)
    client = server.test_client()
    response = client.post("/api/load", json={"source": str(tmp_path)}, headers={"X-Load-Id": token})
    assert response.status_code == 200
    assert snapshots == [{"done": 0, "total": 1, "completedBytes": 0, "totalBytes": path.stat().st_size}]
    assert client.get(endpoint).json == {}


def test_interleaved_rigs_have_independent_reset_counters(tmp_path):
    a = _recording((3, 5), rig="VR1")
    b = _recording((5, 3), rig="VR2").assign(FlyID="animal8")
    b["GameObjectPosX"] += 500
    path = tmp_path / "combined.csv"
    pd.concat([a, b]).sort_values("Current Time", kind="stable").to_csv(path, index=False)
    result = native.load_native_dataset(str(path), keep_frame=True)
    assert result.header["counts"]["files"] == 1
    assert result.header["counts"]["segments"] == 4
    assert set(result.header["categories"]["animal"]) == {"animal7@VR1", "animal8@VR2"}
    assert result.stats.distance_walked.tolist() == [2, 4, 4, 2]
    segments = result.frame.groupby("_seg_id", observed=True, sort=False)
    assert segments.VR.nunique().eq(1).all()
    assert segments.TrialIndex.first().tolist() == [1, 2, 1, 2]


def test_finder_launch_avoids_searching_entire_disk(monkeypatch, tmp_path):
    from native_dashboard import browse

    monkeypatch.delenv("TRAJ_DATA_ROOT", raising=False)
    monkeypatch.chdir(tmp_path.anchor)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    roots = browse.drop_search_roots()
    assert tmp_path.anchor not in roots
    assert str(tmp_path) in roots
    assert all(item["path"] != tmp_path.anchor for item in browse.discover_search_roots())
