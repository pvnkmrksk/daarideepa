'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {performance} = require('node:perf_hooks');

const inference = require('../native_dashboard/static/worker/inference.js');

const STATIC_DIR = path.resolve(__dirname, '../native_dashboard/static');
const WORKER_ENTRY = path.join(STATIC_DIR, 'worker.js');

function createWorkerHarness({transferClone = true} = {}) {
  const messages = [];
  const sandbox = {
    self: {},
    console,
    performance,
    structuredClone,
    postMessage: (message, transfer = []) => {
      if (transferClone) {
        messages.push(structuredClone(message, {transfer}));
      } else {
        messages.push(message);
      }
    },
    importScripts: (...urls) => {
      for (const url of urls) {
        const clean = String(url).replace(/^\/static\//, '');
        const resolved = path.resolve(STATIC_DIR, clean);
        vm.runInContext(fs.readFileSync(resolved, 'utf8'), context, {filename: resolved});
      }
    },
  };
  sandbox.self.importScripts = sandbox.importScripts;
  const context = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(WORKER_ENTRY, 'utf8'), context, {filename: WORKER_ENTRY});
  return {
    context,
    messages,
    send(payload) {
      context.self.onmessage({data: payload});
      const last = messages.at(-1);
      if (last?.type === 'error') throw new Error(last.error);
      return last;
    },
  };
}

function encodeBinaryTable(headerBase, typedColumns) {
  const dtypeFor = view => {
    if (view instanceof Float64Array) return '<f8';
    if (view instanceof Float32Array) return '<f4';
    if (view instanceof Uint32Array) return '<u4';
    if (view instanceof Int32Array) return '<i4';
    if (view instanceof Uint16Array) return '<u2';
    if (view instanceof Int16Array) return '<i2';
    if (view instanceof Int8Array) return '|i1';
    if (view instanceof Uint8Array) return '|u1';
    throw new Error('Unsupported TypedArray in test encoder');
  };
  const arrays = {};
  let offset = 0;
  const parts = [];
  for (const [name, col] of Object.entries(typedColumns)) {
    const view = col.view || col;
    const dtype = col.dtype || dtypeFor(view);
    const align = view.BYTES_PER_ELEMENT;
    if (offset % align !== 0) offset += align - (offset % align);
    arrays[name] = {dtype, length: view.length, offset};
    parts.push({view, offset});
    offset += view.byteLength;
  }
  let headerObj = {...headerBase, bodyPadding: 0, arrays};
  let headerBytes = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const bodyPadding = (8 - ((4 + headerBytes.length) % 8)) % 8;
  headerObj = {...headerBase, bodyPadding, arrays};
  headerBytes = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const finalPadding = (8 - ((4 + headerBytes.length) % 8)) % 8;
  if (finalPadding !== bodyPadding) {
    headerObj = {...headerBase, bodyPadding: finalPadding, arrays};
    headerBytes = Buffer.from(JSON.stringify(headerObj), 'utf8');
  }
  const pad = headerObj.bodyPadding;
  const totalBytes = 4 + headerBytes.length + pad + offset;
  const buffer = new ArrayBuffer(totalBytes);
  new DataView(buffer).setUint32(0, headerBytes.length, true);
  new Uint8Array(buffer, 4, headerBytes.length).set(headerBytes);
  const bodyStart = 4 + headerBytes.length + pad;
  for (const {view, offset: colOffset} of parts) {
    new Uint8Array(buffer, bodyStart + colOffset, view.byteLength).set(
      new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
    );
  }
  return {buffer, header: headerObj, bodyOffset: bodyStart};
}

function approx(actual, expected, tol = 1e-5, msg = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${msg ? msg + ': ' : ''}expected ${actual} ≈ ${expected} (±${tol})`,
  );
}

async function testHighPrecisionCircularInference() {
  // 8 directional groups (28 pairs): 4,999 permutations resolve p = 1/5000 = 0.0002,
  // so Holm across all 28 pairs gives adjustedP = 0.0056 < 0.05 (impossible with 399!).
  const panelCount = 8, perPanel = 12, total = panelCount * perPanel;
  const angle = new Float32Array(total);
  const r = new Float32Array(total).fill(0.95);
  const panel = new Uint16Array(total);
  for (let p = 0; p < panelCount; p += 1) {
    const center = -150 + p * 40;
    for (let k = 0; k < perPanel; k += 1) {
      const idx = p * perPanel + k;
      panel[idx] = p;
      angle[idx] = center + ((k % 3) - 1) * 1.5;
    }
  }
  const metrics = {
    panelCount,
    panelNames: Array.from({length: panelCount}, (_, i) => `Group ${i + 1}`),
    panel,
    distance: Float32Array.from({length: total}, (_, i) => 10 + Math.floor(i / perPanel) * 5 + (i % 3) * 0.1),
    displacement: new Float32Array(total).fill(8),
    speed: new Float32Array(total).fill(2),
    tortuosity: new Float32Array(total).fill(1.2),
  };
  const polar = {panelCount, angle, r, panel};
  const started = performance.now();
  const stats = inference.buildStatistics(metrics, polar);
  const elapsedMs = performance.now() - started;
  assert.equal(stats.circularPairwise.length, 28);
  assert.equal(stats.circularPairwise[0].permutations, 4999);
  const significantCount = stats.circularPairwise.filter(pair => pair.adjustedP < 0.05).length;
  assert.equal(significantCount, 28, `All 28 well-separated directional pairs should survive Holm < 0.05 (got ${significantCount})`);
  assert.ok(elapsedMs < 250, `28-pair × 4999-permutation circular inference took ${elapsedMs.toFixed(1)} ms`);
}

async function testDdpkV21CoordinateSpacesAndReplayFloat64() {
  const replayModuleSource = fs.readFileSync(path.join(STATIC_DIR, 'replay_model.js'));
  const {decodeReplayTable, buildReplayProduct, replayCursors} = await import(
    'data:text/javascript;base64,' + replayModuleSource.toString('base64')
  );

  // 3 segments:
  // seg 0: sessionA, Choice.json, valid flight, variable rowDt [0.01, 0.01, 0.98], altitude y, sensor coords
  // seg 1: sessionB, Choice.json (different ROI coords in roisByFolderConfig!), mirrored sign -1 around x=10
  // seg 2: empty rig (segmentEmptyRig = 1) -> excluded by default!
  const headerBase = {
    version: 2,
    schemaVersion: '2.1',
    pattern: 'matrex-v2.1',
    datasetId: 'ddpk21',
    replayTimeline: {clock: 'recorded-wallclock-ticks', originTicks: '639000000000000000'},
    counts: {files: 3, sourceRows: 9, retainedRows: 9, segments: 3, animals: 3, emptyRigSegments: 1},
    telemetry: {hasAltitudeY: true, hasSensorPos: true, hasSteeringVar: true, hasEmptyRigs: true},
    categories: {
      config: ['Choice.json'],
      mirrorConfig: ['Choice pooled'],
      scene: ['Arena'],
      vr: ['VR1', 'VR2', 'VR4'],
      fly: ['fly1', 'fly2', '0'],
      folder: ['sessionA', 'sessionB'],
      file: ['a.csv', 'b.csv', 'c.csv'],
      animal: ['fly1@VR1', 'fly2@VR2', '0@VR4'],
      sex: ['F', 'M', 'Unknown'],
      comment: ['clean_tether', 'shifted_arena', 'empty_rig'],
      experimenter: ['Alice', 'Bob'],
      stepName: ['odor_on', 'odor_off'],
      loopIndex: ['0', '1'],
      swapSide: ['left', 'right'],
    },
    displayCategories: {
      config: ['Choice'],
      mirrorConfig: ['Choice pooled'],
    },
    segmentIds: ['a.csv:0:0', 'b.csv:0:0', 'c.csv:0:0'],
    ranges: {
      time: [0, 1], x: [-20, 30], z: [0, 30], y: [1, 9], altitude: [1, 9],
      sensPosX: [0, 100], sensPosY: [0, 200],
      speed: [0, 10], rawSpeed: [0, 10], trial: [0, 1], step: [0, 1], replicate: [1, 1],
      resultant: [0, 1], peak: [0, 10], peakSpeed: [0, 10], displacement: [0, 20], distance: [0, 25],
    },
    playbackQuantiles: {median: 1, p95: 1, p99: 1, max: 1},
    rois: {
      'Choice.json': [
        {x: -5, z: 5, side: 'left'},
        {x: 5, z: 5, side: 'right'},
      ],
    },
    roisByFolderConfig: {
      'sessionA::Choice.json': [
        {x: -4, z: 4, side: 'left'},
        {x: 4, z: 4, side: 'right'},
      ],
      'sessionB::Choice.json': [
        {x: 6, z: 8, side: 'left'},   // around mirror center x=10: left=6, right=14
        {x: 14, z: 8, side: 'right'},
      ],
    },
  };

  // Multi-day replay clock offset (3 days = 259,200s): Float32 precision here is ~0.03125s (31ms!),
  // whereas Float64 keeps sub-microsecond precision!
  const baseDaySec = 259200;
  const columns = {
    x: Float32Array.of(0, 2, 4, 10, 12, 14, 0, 0, 0),
    y: Float32Array.of(1.5, 3.0, 7.5, 2.0, 4.0, 6.0, 0, 0, 0),
    z: Float32Array.of(0, 2, 4, 0, 4, 8, 0, 0, 0),
    sensPosX: Float32Array.of(10, 20, 30, 40, 50, 60, 0, 0, 0),
    sensPosY: Float32Array.of(100, 120, 140, 160, 180, 200, 0, 0, 0),
    time: Float32Array.of(0, 0.01, 1.0, 0, 0.5, 1.0, 0, 0.5, 1.0),
    rowDt: Float32Array.of(0.01, 0.01, 0.98, 0.25, 0.50, 0.25, 0.33, 0.33, 0.34),
    replayTime: Float64Array.of(
      baseDaySec + 0.0001, baseDaySec + 0.0105, baseDaySec + 0.0209,
      baseDaySec + 1.0002, baseDaySec + 1.5006, baseDaySec + 2.0010,
      baseDaySec + 3.0, baseDaySec + 3.5, baseDaySec + 4.0,
    ),
    speed: Float32Array.of(2, 2, 4, 5, 5, 5, 0, 0, 0),
    rawSpeed: Float32Array.of(2, 2, 4, 5, 5, 5, 0, 0, 0),
    orientation: Float32Array.of(0, 0, 90, 0, 30, 45, 0, 0, 0),
    movement: Float32Array.of(0, 45, 45, 0, 26.565, 26.565, NaN, NaN, NaN),
    tortuosity: Float32Array.of(1.1, 1.1, 1.2, 1.05, 1.05, 1.05, NaN, NaN, NaN),
    segment: Uint32Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2),
    breakBefore: {view: Uint8Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0), dtype: '|b1'},
    segmentConfig: Uint16Array.of(0, 0, 0),
    segmentMirrorConfig: Uint16Array.of(0, 0, 0),
    segmentMirrorSign: {view: Int8Array.of(1, -1, 1), dtype: '|i1'},
    segmentScene: Uint16Array.of(0, 0, 0),
    segmentVr: Uint16Array.of(0, 1, 2),
    segmentFly: Uint16Array.of(0, 1, 2),
    segmentFolder: Uint16Array.of(0, 1, 0),
    segmentFile: Uint16Array.of(0, 1, 2),
    segmentAnimal: Uint16Array.of(0, 1, 2),
    segmentSex: Uint16Array.of(0, 1, 2),
    segmentComment: Uint16Array.of(0, 1, 2),
    segmentExperimenter: Uint16Array.of(0, 1, 0),
    segmentStepName: Uint16Array.of(0, 1, 0),
    segmentLoopIndex: {view: Int16Array.of(0, 1, 0), dtype: '<i2'},
    segmentSwapSide: Uint16Array.of(0, 1, 0),
    segmentEmptyRig: Uint8Array.of(0, 0, 1),
    segmentSteeringVar: Float32Array.of(0.25, 0.30, 0.00001),
    segmentTrial: {view: Int32Array.of(0, 1, 2), dtype: '<i4'},
    segmentStep: Float32Array.of(0, 0, 0),
    segmentReplicate: Float32Array.of(1, 1, 1),
    segmentPoints: Float32Array.of(3, 3, 3),
    segmentDuration: Float32Array.of(1.0, 1.0, 1.0),
    segmentDistance: Float32Array.of(Math.hypot(4, 4), Math.hypot(4, 8), 0),
    segmentDisplacement: Float32Array.of(Math.hypot(4, 4), Math.hypot(4, 8), 0),
    segmentMedianSpeed: Float32Array.of(2, 5, 0),
    segmentPeakSpeed: Float32Array.of(4, 5, 0),
    segmentTortuosity: Float32Array.of(1.1, 1.05, NaN),
    segmentOrientationR: Float32Array.of(0.8, 0.9, NaN),
    segmentMovementR: Float32Array.of(0.95, 0.99, NaN),
  };

  const {buffer, header, bodyOffset} = encodeBinaryTable(headerBase, columns);

  // 1. Verify replay_model.js handles all DDPK v2.1 dtypes + Float64 sub-ms precision + altitude y!
  const decodedReplay = decodeReplayTable(buffer);
  assert.ok(decodedReplay.data.replayTime instanceof Float64Array);
  assert.ok(decodedReplay.data.segmentTrial instanceof Int32Array);
  assert.ok(decodedReplay.data.segmentLoopIndex instanceof Int16Array);
  const replayOut = buildReplayProduct(decodedReplay.header, decodedReplay.data, '639000000000000000');
  const midCursor = replayCursors(replayOut.tracks, baseDaySec + 0.0053)[0];
  approx(midCursor.x, 1.0, 1e-4, 'Float64 sub-ms cursor x');
  approx(midCursor.y, 2.25, 1e-4, 'Altitude y cursor interpolation');

  // 2. Initialize worker and verify default empty-rig exclusion + audit + summary provenance
  const harness = createWorkerHarness({transferClone: true});
  const ready = harness.send({type: 'init', header, buffer, bodyOffset});
  assert.equal(ready.type, 'ready');

  const fullDefault = harness.send({
    type: 'compute', scope: 'full', requestId: 1,
    state: {groupBy: 'sex', colorBy: 'altitude', roiReach: 1.0, binSize: 1},
  });
  assert.equal(fullDefault.summary.visibleSegments, 2, 'Empty rig excluded by default');
  assert.equal(fullDefault.summary.hasExactRowDt, true);
  assert.equal(fullDefault.summary.coordinateSpace, 'arena');
  assert.deepEqual(fullDefault.products.trajectory.panelNames, ['F', 'M']);
  assert.equal(fullDefault.products.trajectory.colorScale.mode, 'altitude');
  assert.ok(fullDefault.summary.filterAudit.some(step => step.label === 'Mounted rigs' && step.segments === 2));

  // Include empty rigs explicitly -> 3 visible segments; minSteeringVar: 0.1 drops empty rig again!
  const withEmpty = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 2,
    state: {groupBy: 'all', excludeEmptyRigs: false},
  });
  assert.equal(withEmpty.summary.visibleSegments, 3);

  const steerGated = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 3,
    state: {groupBy: 'all', excludeEmptyRigs: false, minSteeringVar: 0.1},
  });
  assert.equal(steerGated.summary.visibleSegments, 2);

  // soloSegment: 0 (falsy index 0!) and excludedSegments: [1]
  const soloZero = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 4,
    state: {groupBy: 'all', soloSegment: 0},
  });
  assert.equal(soloZero.summary.visibleSegments, 1);

  const excludedOne = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 5,
    state: {groupBy: 'all', excludedSegments: [1]},
  });
  assert.equal(excludedOne.summary.visibleSegments, 1);

  // 3. Coordinate spaces: sensor [sensPosX, sensPosY] and altitude [z, y]
  const sensorView = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 6,
    state: {groupBy: 'all', coordinateSpace: 'sensor', soloSegment: 0},
  });
  assert.equal(sensorView.products.trajectory.rois.length, 0, 'Arena ROIs hidden in sensor space');
  assert.deepEqual([...sensorView.products.trajectory.vertices], [10, 100, 20, 120, 20, 120, 30, 140]);

  const altitudeView = harness.send({
    type: 'compute', scope: 'full', requestId: 7,
    state: {groupBy: 'all', coordinateSpace: 'altitude', soloSegment: 0, roiReach: 1.0},
  });
  assert.equal(altitudeView.products.trajectory.rois.length, 0, 'Arena ROIs hidden in altitude [z,y] space');
  assert.deepEqual([...altitudeView.products.trajectory.vertices], [0, 1.5, 2, 3.0, 2, 3.0, 4, 7.5]);
  // Even while viewing altitude [z, y], ROI reach MUST still evaluate in physical arena [x, z]!
  assert.equal(altitudeView.products.roi.choice[0].right, 1, 'Arena ROI reach preserved while viewing altitude');

  // 4. Exact rowDt weighting in Occupancy, ROI residence, Windows, and Polar!
  const rowDtCheck = harness.send({
    type: 'compute', scope: 'report', requestId: 8,
    state: {
      groupBy: 'all', soloSegment: 0, roiReach: 1.0, binSize: 1.5, boundPercent: 100,
      polarR: [0, 1], statsUnit: 'trial',
      windows: [
        {name: 'Start', xmin: -1, xmax: 2.5, zmin: -1, zmax: 2.5},
        {name: 'Dwell', xmin: 3.0, xmax: 5.0, zmin: 3.0, zmax: 5.0},
      ],
    },
  });
  // Total rowDt for seg 0 is 0.01 + 0.01 + 0.98 = 1.00s!
  const occTotalTime = rowDtCheck.products.heatmap.time.reduce((a, b) => a + b, 0);
  approx(occTotalTime, 1.0, 1e-4, 'Occupancy total time equals sum(rowDt)');
  const maxCellPct = Math.max(...rowDtCheck.products.heatmap.time) / occTotalTime * 100;
  approx(maxCellPct, 98.0, 1e-3, 'Dwell cell holds 98% of exact time (not 33.3% sample count)');
  // Continuous link (2,2)@0.01s -> (4,4)@1.00s enters radius-1 circle at distance 1 from (4,4):
  // chord fraction = 1 / hypot(2, 2), elapsed link time = 0.99s.
  approx(rowDtCheck.products.roi.animals.rightResidence[0], (1 / Math.hypot(2, 2)) * 0.99, 1e-4, 'ROI residence integrates continuous chord');
  approx(rowDtCheck.products.windows.summaries[0].seconds, 0.02, 1e-4, 'Window A exact rowDt seconds');
  approx(rowDtCheck.products.windows.summaries[1].seconds, 0.98, 1e-4, 'Window B exact rowDt seconds');
  // Polar angle weighted by rowDt: 0.02s at 0° (cos=0.02) + 0.98s at 90° (sin=0.98) -> atan2(0.98, 0.02) ≈ 88.83°!
  const expectedWeightedAngle = Math.atan2(0.98, 0.02) * 180 / Math.PI;
  approx(rowDtCheck.products.polar.populationAngle[0], expectedWeightedAngle, 1e-3, 'Polar population vector weighted by rowDt');

  // 5. Non-zero mirrorCoordinate reflection & roisByFolderConfig disambiguation!
  // Seg 1 is in sessionB::Choice.json with targets left=(6,8), right=(14,8) and segmentMirrorSign = -1.
  // In raw coordinates seg 1 moves (10,0) -> (12,4) -> (14,8), hitting right=(14,8).
  // When reflected across mirrorCoordinate = 10:
  //   seg 1 x' = 2*10 - [10, 12, 14] = [10, 8, 6]
  //   targets reflect across x=10: left(6,8) -> right(14,8), right(14,8) -> left(6,8)
  //   AND r' of reflected left(6,8) is hypot(6, 8) = 10 (NOT unreflected hypot(14, 8) = 16.1245!).
  const mirroredSeg1 = harness.send({
    type: 'compute', scope: 'full', requestId: 9,
    state: {
      groupBy: 'config', mirrorPool: true, mirrorAxis: 'x', mirrorCoordinate: 10,
      soloSegment: 1, roiReach: 1.0,
    },
  });
  assert.deepEqual([...mirroredSeg1.products.trajectory.vertices], [10, 0, 8, 4, 8, 4, 6, 8]);
  assert.equal(mirroredSeg1.products.roi.choice[0].left, 1, 'Mirrored seg 1 reaches reflected left target at (6, 8)');
  const reflectedTarget = harness.context.targetsForSegment(1).find(t => Math.abs(t.x - 6) < 1e-6);
  assert.ok(reflectedTarget, 'Reflected target at x=6 exists');
  approx(reflectedTarget.r, Math.hypot(6, 8), 1e-5, 'Reflected target r recomputed around non-zero mirrorCoordinate');
  approx(reflectedTarget.angle, Math.atan2(6, 8) * 180 / Math.PI, 1e-5, 'Reflected target angle recomputed');

  // 6.Additive #10 outputs: inspectSegment, inspect detail, roi.panelAnimals, segmentIndex, summary tables!
  const multiPanel = harness.send({
    type: 'compute', scope: 'report', requestId: 10,
    state: {groupBy: 'experimenter', roiReach: 1.0, statsUnit: 'trial'},
  });
  assert.equal(multiPanel.products.roi.panelCount, 2);
  assert.deepEqual(multiPanel.products.roi.panelNames, ['Alice', 'Bob']);
  assert.equal(multiPanel.products.roi.panelAnimals.panel.length, 2);
  assert.equal(multiPanel.products.roi.times.panel.length, 2);
  assert.equal(multiPanel.products.roi.errors.panel.length, 12);
  assert.deepEqual([...multiPanel.products.metrics.segmentIndex], [0, 1]);
  assert.deepEqual([...multiPanel.products.polar.segmentIndex], [0, 1]);
  assert.equal(multiPanel.products.statistics.segmentTable.length, 2);
  assert.equal(multiPanel.products.statistics.animalTable.length, 2);
  assert.equal(multiPanel.products.statistics.segmentTable[0].sex, 'F');
  assert.equal(multiPanel.products.statistics.segmentTable[0].comment, 'clean_tether');

  const animalMode = harness.send({
    type: 'compute', scope: 'polar', requestId: 11,
    state: {groupBy: 'experimenter', statsUnit: 'animal'},
  });
  assert.deepEqual([...animalMode.products.polar.segmentIndex], [-1, -1]);

  const inspectedSeg = harness.send({type: 'inspectSegment', seg: 0, requestId: 12});
  assert.equal(inspectedSeg.type, 'inspect-result');
  assert.equal(inspectedSeg.kind, 'inspectSegment');
  const d = inspectedSeg.detail;
  for (const key of [
    'seg', 'segId', 'animal', 'fly', 'vr', 'sex', 'comment', 'config', 'displayConfig',
    'scene', 'folder', 'file', 'trial', 'step', 'replicate', 'duration', 'points',
    'distance', 'displacement', 'medianSpeed', 'peakSpeed', 'tortuosity',
    'orientationR', 'movementR', 'flightFraction', 'steeringVar',
    'altitudeMin', 'altitudeMax', 'emptyRig',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(d, key), `detail missing required #10 field: ${key}`);
  }
  assert.equal(d.sex, 'F');
  assert.equal(d.comment, 'clean_tether');
  approx(d.altitudeMin, 1.5, 1e-5);
  approx(d.altitudeMax, 7.5, 1e-5);
  assert.equal(d.emptyRig, false);
}

function testMirrorPoolNoGhostPanels() {
  // 4 raw configs paired into 2 mirror groups: [0,1] -> group 0, [2,3] -> group 1.
  // Selecting ONLY config [0,1] with mirrorPool: true MUST produce 1 panel (no n=0 ghost panel for group 1!).
  const headerBase = {
    pattern: 'ghost-test', datasetId: 'ghost-test',
    counts: {files: 1, sourceRows: 8, retainedRows: 8, segments: 4, animals: 1},
    categories: {
      config: ['Left_A', 'Right_A', 'Left_B', 'Right_B'],
      mirrorConfig: ['Pair_A', 'Pair_B'],
      scene: ['S'], vr: ['VR1'], fly: ['F1'], folder: ['dir'], file: ['f.csv'], animal: ['F1@VR1'],
    },
    segmentIds: ['s0', 's1', 's2', 's3'],
    ranges: {time: [0, 1], x: [-5, 5], z: [0, 5], speed: [0, 5], rawSpeed: [0, 5]},
    playbackQuantiles: {median: 1, p95: 1, p99: 1, max: 1},
    rois: {},
  };
  const cols = {
    x: Float32Array.of(-2, -4, 2, 4, -3, -5, 3, 5),
    z: Float32Array.of(0, 2, 0, 2, 0, 2, 0, 2),
    time: Float32Array.of(0, 1, 0, 1, 0, 1, 0, 1),
    speed: new Float32Array(8).fill(2),
    rawSpeed: new Float32Array(8).fill(2),
    orientation: new Float32Array(8).fill(10),
    movement: new Float32Array(8).fill(10),
    tortuosity: new Float32Array(8).fill(1),
    segment: Uint32Array.of(0, 0, 1, 1, 2, 2, 3, 3),
    breakBefore: Uint8Array.of(1, 0, 1, 0, 1, 0, 1, 0),
    segmentConfig: Uint16Array.of(0, 1, 2, 3),
    segmentMirrorConfig: Uint16Array.of(0, 0, 1, 1),
    segmentMirrorSign: Int8Array.of(1, -1, 1, -1),
    segmentScene: new Uint16Array(4),
    segmentVr: new Uint16Array(4),
    segmentFly: new Uint16Array(4),
    segmentFolder: new Uint16Array(4),
    segmentFile: new Uint16Array(4),
    segmentAnimal: new Uint16Array(4),
    segmentTrial: Float32Array.of(0, 1, 2, 3),
    segmentStep: new Float32Array(4),
    segmentReplicate: new Float32Array(4).fill(1),
    segmentPoints: new Float32Array(4).fill(2),
    segmentDuration: new Float32Array(4).fill(1),
    segmentDistance: new Float32Array(4).fill(2.83),
    segmentDisplacement: new Float32Array(4).fill(2.83),
    segmentMedianSpeed: new Float32Array(4).fill(2),
    segmentPeakSpeed: new Float32Array(4).fill(2),
    segmentTortuosity: new Float32Array(4).fill(1),
    segmentOrientationR: new Float32Array(4).fill(0.9),
    segmentMovementR: new Float32Array(4).fill(0.9),
  };
  const {buffer, header, bodyOffset} = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness();
  harness.send({type: 'init', header, buffer, bodyOffset});

  const subset = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 1,
    state: {groupBy: 'config', mirrorPool: true, filters: {config: [0, 1]}},
  });
  assert.equal(subset.products.trajectory.panelCount, 1, 'No ghost panel for unchecked mirrorConfig');
  assert.deepEqual(subset.products.trajectory.panelNames, ['Pair_A']);

  // Also check custom mirrorRules with subset filter!
  const customSubset = harness.send({
    type: 'compute', scope: 'trajectory', requestId: 2,
    state: {
      groupBy: 'config',
      mirrorPool: true,
      filters: {config: [2, 3]},
      mirrorRules: [
        {groupBy: 'config', reference: 0, reflected: 1, label: 'Custom A'},
        {groupBy: 'config', reference: 2, reflected: 3, label: 'Custom B'},
      ],
    },
  });
  assert.equal(customSubset.products.trajectory.panelCount, 1, 'No ghost panel under custom mirrorRules');
  assert.deepEqual(customSubset.products.trajectory.panelNames, ['Custom B']);
}

function testGeometricAccuracyRoiTransitionsDisplacementAndAngles() {
  // Seg 0: fast subsampled flight (0, 0) at t=0 -> (0, 10) at t=1.0 grazing/crossing right target at (0.5, 5), r=1.5
  //        Neither endpoint (0,0) nor (0,10) is inside circle! Continuous intersection MUST catch exact entry!
  // Seg 1: closed loop with pose break: (0,0)->(10,0) then jump break (10,0)->(0,0) at t=0..3
  //        AND backward-flying heading crossing ±180° seam: +179° -> -179° -> +179°!
  const headerBase = {
    pattern: 'geom-test', datasetId: 'geom-test',
    counts: {files: 1, sourceRows: 6, retainedRows: 6, segments: 2, animals: 1},
    categories: {
      config: ['Grazing'], mirrorConfig: ['Grazing'],
      scene: ['S'], vr: ['VR1'], fly: ['F1'], folder: ['dir'], file: ['f.csv'], animal: ['F1@VR1'],
    },
    segmentIds: ['s0', 's1'],
    ranges: {time: [0, 3], x: [-2, 12], z: [-2, 12], speed: [0, 10], rawSpeed: [0, 10]},
    playbackQuantiles: {median: 3, p95: 3, p99: 3, max: 3},
    rois: {
      Grazing: [
        {x: -5, z: 5, side: 'left'},
        {x: 0.9, z: 5, side: 'right'}, // distance from z-axis is 0.9 <= reach 1.5 -> chord z in [3.8, 6.2]
      ],
    },
  };
  const cols = {
    x: Float32Array.of(0, 0, 0, 10, 10, 0),
    z: Float32Array.of(0, 10, 0, 0, 0, 0),
    time: Float32Array.of(0, 1.0, 0, 1.0, 2.0, 3.0),
    speed: new Float32Array(6).fill(10),
    rawSpeed: Float32Array.of(0, 10, 0, 10, 0, 10),
    orientation: Float32Array.of(0, 0, 179, -179, 179, 0),
    movement: Float32Array.of(0, 0, 90, 90, -90, -90),
    tortuosity: new Float32Array(6).fill(1),
    segment: Uint32Array.of(0, 0, 1, 1, 1, 1),
    breakBefore: Uint8Array.of(1, 0, 1, 0, 1, 0),
    segmentConfig: Uint16Array.of(0, 0),
    segmentMirrorConfig: Uint16Array.of(0, 0),
    segmentMirrorSign: Int8Array.of(1, 1),
    segmentScene: Uint16Array.of(0, 0),
    segmentVr: Uint16Array.of(0, 0),
    segmentFly: Uint16Array.of(0, 0),
    segmentFolder: Uint16Array.of(0, 0),
    segmentFile: Uint16Array.of(0, 0),
    segmentAnimal: Uint16Array.of(0, 0),
    segmentTrial: Float32Array.of(0, 1),
    segmentStep: Float32Array.of(0, 0),
    segmentReplicate: Float32Array.of(1, 1),
    segmentPoints: Float32Array.of(2, 4),
    segmentDuration: Float32Array.of(1, 3),
    segmentDistance: Float32Array.of(10, 20),
    segmentDisplacement: Float32Array.of(10, 0),
    segmentMedianSpeed: Float32Array.of(10, 10),
    segmentPeakSpeed: Float32Array.of(10, 10),
    segmentTortuosity: Float32Array.of(1, 1),
    segmentOrientationR: Float32Array.of(1, 0.5),
    segmentMovementR: Float32Array.of(1, 0),
  };
  const {buffer, header, bodyOffset} = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness();
  harness.send({type: 'init', header, buffer, bodyOffset});

  // 1. Continuous circleEntryFraction: line x=0, z=0..10 intersects circle (0.9, 5), r=1.5
  //    (0 - 0.9)^2 + (z - 5)^2 = 1.5^2 => (z - 5)^2 = 2.25 - 0.81 = 1.44 => z = 5 - 1.2 = 3.8 => t = 0.38s!
  const roiRes = harness.send({
    type: 'compute', scope: 'roi', requestId: 1,
    state: {groupBy: 'all', soloSegment: 0, roiReach: 1.5},
  });
  assert.equal(roiRes.products.roi.choice[0].right, 1, 'Grazing fast step detected via circleEntryFraction');
  approx(roiRes.products.roi.times.value[0], 0.38, 1e-4, 'Exact continuous entry time 0.38s interpolated');

  // 2. Amanatides-Woo grid traversal on long subsampled step (0,0)->(0,10) with fine binSize = 0.5:
  //    Step length 10 >> 0.5 * 0.5! Must mark ~20 traversed cells along x=0, z=0..10!
  const transRes = harness.send({
    type: 'compute', scope: 'transition', requestId: 2,
    state: {groupBy: 'all', soloSegment: 0, binSize: 0.5, boundPercent: 100, transitionSplit: 5},
  });
  const traversedCells = transRes.products.transition.entered.filter(v => v > 0).length;
  assert.ok(traversedCells >= 18, `Amanatides-Woo should traverse all intermediate cells (got ${traversedCells})`);

  // Also inspectTransition on an intermediate cell (0, 2.5) that had NO raw sample!
  const tg = transRes.products.transition;
  const midIx = Math.floor((0 - tg.x0) / tg.bin);
  const midIz = Math.floor((2.5 - tg.z0) / tg.bin);
  const inspectMid = harness.send({
    type: 'transition-inspect',
    requestId: 3,
    panel: 0, ix: midIx, iz: midIz, x: 0, z: 2.5,
  });
  assert.deepEqual(inspectMid.segments, [0], 'Intermediate cell without raw vertex still matches traversing segment');

  // 3. Vector-sum retainedDisplacement on closed loop with pose break under partial time range [0, 3]:
  const metricsLoop = harness.send({
    type: 'compute', scope: 'metrics', requestId: 4,
    state: {groupBy: 'all', soloSegment: 1, ranges: {time: [0, 3]}},
  });
  approx(metricsLoop.products.metrics.displacement[0], 0, 1e-5, 'Closed loop with breakBefore has 0 net vector displacement');
  approx(metricsLoop.products.metrics.distance[0], 20, 1e-5, 'Closed loop path distance remains 20');

  // 4. 0°-centered sectorBinIndex & ±180° seam-splitting in buildHeading!
  assert.equal(harness.context.sectorBinIndex(0, 36), 18);
  assert.equal(harness.context.sectorBinIndex(-4.9, 36), 18);
  assert.equal(harness.context.sectorBinIndex(4.9, 36), 18);
  assert.equal(harness.context.sectorBinIndex(-5.1, 36), 17);
  assert.equal(harness.context.sectorBinIndex(5.1, 36), 19);
  assert.equal(harness.context.sectorBinIndex(179, 36), 0);
  assert.equal(harness.context.sectorBinIndex(-179, 36), 0);

  // Seg 1 has continuous link row 2->3: +179° at t=0 -> -179° at t=1.0 (crosses ±180° seam by 2°!)
  const headingRes = harness.send({
    type: 'compute', scope: 'heading', requestId: 5,
    state: {groupBy: 'all', soloSegment: 1, headingMode: 'trial', angleSource: 'orientation'},
  });
  const verts = headingRes.products.heading.vertices;
  // Link 2->3 (+179 -> -179) splits into 2 sub-links (8 floats), and link 4->5 (+179 -> 0) is 1 link (4 floats) = 12 floats!
  assert.equal(verts.length, 12, 'Seam crossing splits into 2 clamped sub-links instead of dropping backward flight');
  for (let i = 0; i < verts.length; i += 4) {
    const a0 = verts[i + 1], a1 = verts[i + 3];
    assert.ok(Math.abs(a1 - a0) <= 180 + 1e-5, `Sub-link [${a0}, ${a1}] must never draw vertical wrap across chart`);
  }
  approx(verts[2], 0.5, 1e-5, 'Seam crossing interpolated at t = 0.5s');
  approx(verts[3], 180, 1e-5, 'First sub-link clamped at +180°');
  approx(verts[5], -180, 1e-5, 'Second sub-link resumes at -180°');
}

function testTwoMillionRowPerformanceGate() {
  const nRows = 2_000_000, nSegs = 2_000, perSeg = nRows / nSegs;
  const x = new Float32Array(nRows);
  const z = new Float32Array(nRows);
  const time = new Float32Array(nRows);
  const rowDt = new Float32Array(nRows).fill(0.02);
  const speed = new Float32Array(nRows).fill(4);
  const rawSpeed = new Float32Array(nRows).fill(4);
  const orientation = new Float32Array(nRows);
  const movement = new Float32Array(nRows);
  const tortuosity = new Float32Array(nRows).fill(1.15);
  const segment = new Uint32Array(nRows);
  const breakBefore = new Uint8Array(nRows);

  for (let s = 0; s < nSegs; s += 1) {
    const base = s * perSeg;
    breakBefore[base] = 1;
    const xOff = ((s % 25) - 12) * 4;
    const zOff = ((Math.floor(s / 25) % 20) - 10) * 4;
    const dir = (s % 2 === 0 ? 1 : -1) * 0.01;
    const ang = s % 2 === 0 ? 25 : -25;
    for (let i = 0; i < perSeg; i += 1) {
      const r = base + i;
      segment[r] = s;
      time[r] = i * 0.02;
      x[r] = xOff + i * dir;
      z[r] = zOff + i * 0.02;
      orientation[r] = ang;
      movement[r] = ang;
    }
  }

  const segZeros = new Uint16Array(nSegs);
  const segConfig = Uint16Array.from({length: nSegs}, (_, s) => s % 4);
  const segMirrorConfig = Uint16Array.from({length: nSegs}, (_, s) => Math.floor((s % 4) / 2));
  const segMirrorSign = Int8Array.from({length: nSegs}, (_, s) => (s % 2 === 0 ? 1 : -1));
  const segFly = Uint16Array.from({length: nSegs}, (_, s) => s % 20);
  const segVr = Uint16Array.from({length: nSegs}, (_, s) => s % 4);
  const segAnimal = Uint16Array.from({length: nSegs}, (_, s) => s % 20);
  const segOnes = new Float32Array(nSegs).fill(1);

  const header = {
    pattern: 'perf-2m', datasetId: 'perf-2m',
    counts: {files: 20, sourceRows: nRows, retainedRows: nRows, segments: nSegs, animals: 20},
    categories: {
      config: ['C0', 'C1', 'C2', 'C3'],
      mirrorConfig: ['Pair0', 'Pair1'],
      scene: ['Arena'],
      vr: ['VR1', 'VR2', 'VR3', 'VR4'],
      fly: Array.from({length: 20}, (_, i) => `Fly${i}`),
      folder: ['run1'],
      file: ['f0.csv'],
      animal: Array.from({length: 20}, (_, i) => `Fly${i}@VR${i % 4 + 1}`),
    },
    segmentIds: Array.from({length: nSegs}, (_, i) => `seg:${i}`),
    ranges: {time: [0, 20], x: [-35, 35], z: [0, 55], speed: [0, 10], rawSpeed: [0, 10]},
    playbackQuantiles: {median: 20, p95: 20, p99: 20, max: 20},
    rois: {
      C0: [{x: -15, z: 25, side: 'left'}, {x: 15, z: 25, side: 'right'}],
      C1: [{x: -15, z: 25, side: 'left'}, {x: 15, z: 25, side: 'right'}],
    },
  };
  const columns = {
    x, z, time, rowDt, speed, rawSpeed, orientation, movement, tortuosity, segment, breakBefore,
    segmentConfig: segConfig, segmentMirrorConfig: segMirrorConfig, segmentMirrorSign: segMirrorSign,
    segmentScene: segZeros, segmentVr: segVr, segmentFly: segFly,
    segmentFolder: segZeros, segmentFile: segZeros, segmentAnimal: segAnimal,
    segmentTrial: Float32Array.from({length: nSegs}, (_, s) => Math.floor(s / 4)),
    segmentStep: new Float32Array(nSegs),
    segmentReplicate: segOnes,
    segmentPoints: new Float32Array(nSegs).fill(perSeg),
    segmentDuration: new Float32Array(nSegs).fill(perSeg * 0.02),
    segmentDistance: new Float32Array(nSegs).fill(58),
    segmentDisplacement: new Float32Array(nSegs).fill(58),
    segmentMedianSpeed: new Float32Array(nSegs).fill(4),
    segmentPeakSpeed: new Float32Array(nSegs).fill(4),
    segmentTortuosity: new Float32Array(nSegs).fill(1.15),
    segmentOrientationR: new Float32Array(nSegs).fill(0.98),
    segmentMovementR: new Float32Array(nSegs).fill(0.98),
  };

  const {buffer, header: binHeader, bodyOffset} = encodeBinaryTable(header, columns);
  const harness = createWorkerHarness({transferClone: true});
  const tInit0 = performance.now();
  harness.send({type: 'init', header: binHeader, buffer, bodyOffset});
  const initMs = performance.now() - tInit0;

  const state = {
    groupBy: 'config', colorBy: 'categorical', pointBudget: 150000,
    roiReach: 3, binSize: 2, boundPercent: 98, panelColumns: 2,
  };
  let reqId = 1;
  const measure = (scope, overrideState = state) => {
    const t0 = performance.now();
    const res = harness.send({type: 'compute', scope, requestId: reqId++, state: overrideState});
    return {ms: performance.now() - t0, res};
  };

  const trajCold = measure('trajectory');
  const trajWarm = measure('trajectory');
  const heatCold = measure('heatmap');
  const heatWarm = measure('heatmap');
  const dirCold = measure('direction');
  const transCold = measure('transition');
  const transWarm = measure('transition');

  // Also exercise ringEnabled sparse CSR path on 2M rows!
  const ringHeat = measure('heatmap', {
    ...state, ringEnabled: true, rings: [{x: 0, z: 25, r: 20}],
  });
  assert.ok(ringHeat.res.products.heatmap.count.some(c => c > 0), 'CSR ring heatmap populated');
  measure('trajectory'); // restore base un-ringed state before inspectPoint

  // s = 0 starts at xOff = -48, zOff = -40 and moves to (-38, -20), midpoint (-43, -30)
  const tInspect0 = performance.now();
  const hit = harness.send({type: 'inspect', panel: 0, x: -43, z: -30, tolerance: 1.5, requestId: reqId++});
  const inspectMs = performance.now() - tInspect0;
  assert.ok(hit.match && hit.detail, '2M-row inspect found segment & detail');

  assert.ok(initMs < 200, `2M-row initDataset should be <200ms with lazy mirror frames (got ${initMs.toFixed(1)}ms)`);
  assert.ok(transWarm.ms < 15, `Warm cached transition should be <15ms (got ${transWarm.ms.toFixed(2)}ms)`);
  assert.ok(inspectMs < 5, `AABB-culled inspectPoint on 2M rows should be <5ms (got ${inspectMs.toFixed(2)}ms)`);

  return {
    initMs: +initMs.toFixed(2),
    trajColdMs: +trajCold.ms.toFixed(2),
    trajWarmMs: +trajWarm.ms.toFixed(2),
    heatColdMs: +heatCold.ms.toFixed(2),
    heatWarmMs: +heatWarm.ms.toFixed(2),
    dirColdMs: +dirCold.ms.toFixed(2),
    transColdMs: +transCold.ms.toFixed(2),
    transWarmMs: +transWarm.ms.toFixed(2),
    inspectMs: +inspectMs.toFixed(2),
  };
}

function testPhase4AuditFixes() {
  // 1. #25 §4.1: High-cardinality groupBy (92 animals across 3,220 trials) must NOT hang!
  //    Pairwise loops are skipped (> MAX_PAIRWISE_PANELS = 20), returning omnibus KW + Rayleigh < 30ms.
  const nPanels = 92, nTrials = 3220;
  const pArr = Uint16Array.from({length: nTrials}, (_, i) => i % nPanels);
  const metrics92 = {
    panelCount: nPanels,
    panelNames: Array.from({length: nPanels}, (_, i) => `Fly_${i}`),
    panel: pArr,
    distance: Float32Array.from({length: nTrials}, (_, i) => 10 + (i % nPanels) * 0.5 + (i % 7) * 0.1),
    displacement: Float32Array.from({length: nTrials}, (_, i) => 8 + (i % 5) * 0.2),
    speed: Float32Array.from({length: nTrials}, (_, i) => 2 + (i % 3) * 0.1),
    tortuosity: Float32Array.from({length: nTrials}, (_, i) => 1.1 + (i % 4) * 0.05),
  };
  const polar92 = {
    panelCount: nPanels,
    panel: pArr,
    angle: Float32Array.from({length: nTrials}, (_, i) => -90 + (i % nPanels) * 2),
    r: new Float32Array(nTrials).fill(0.92),
  };
  const t92Start = performance.now();
  const stats92 = inference.buildStatistics(metrics92, polar92);
  const stats92Ms = performance.now() - t92Start;
  assert.equal(stats92.pairwiseSkipped, true);
  assert.equal(stats92.populatedPanels, 92);
  assert.equal(stats92.maxPairwisePanels, 20);
  assert.equal(stats92.circularPairwise.length, 0);
  assert.ok(stats92.metrics.every(m => m.pairwise.length === 0 && m.pairwiseSkipped === true));
  assert.ok(Number.isFinite(stats92.metrics[0].omnibus.h) && stats92.metrics[0].omnibus.df === 91);
  assert.equal(stats92.rayleigh.length, 92);
  assert.ok(stats92.method.includes('skipped'), 'Method text explains skipped all-pairs post-hoc');
  assert.ok(stats92Ms < 50, `92-panel × 3220-trial buildStatistics should finish <50ms (got ${stats92Ms.toFixed(2)}ms)`);

  // Boundary check: 20 populated panels STILL runs pairwise (190 pairs)!
  const p20 = Uint16Array.from({length: 200}, (_, i) => i % 20);
  const stats20 = inference.buildStatistics(
    {
      panelCount: 20, panelNames: Array.from({length: 20}, (_, i) => `P${i}`), panel: p20,
      distance: Float32Array.from({length: 200}, (_, i) => i),
      displacement: new Float32Array(200).fill(1),
      speed: new Float32Array(200).fill(1),
      tortuosity: new Float32Array(200).fill(1),
    },
    {panelCount: 20, panel: p20, angle: new Float32Array(200).fill(10), r: new Float32Array(200).fill(0.9)},
  );
  assert.equal(stats20.pairwiseSkipped, false);
  assert.equal(stats20.circularPairwise.length, 190);

  // 2. #25 §4.2 & §4.3 + #24 §3:
  //    - Untouched ranges.resultant: [0, 1] preserves 1-row NaN segments & stationary/open-loop trials!
  //    - Open-loop Optomotor (x=0, z=0, sensPosX/Y moving) computes sensor movement headings & R in sensor space!
  //    - Flat Y ≡ 0 sets telemetry.hasAltitudeY = false and falls back altitude -> arena!
  const optoHeaderBase = {
    pattern: 'opto', datasetId: 'opto',
    counts: {files: 1, sourceRows: 4, retainedRows: 4, segments: 2, animals: 2},
    telemetry: {hasAltitudeY: true, hasSensorPos: true, hasSteeringVar: false, hasEmptyRigs: false},
    categories: {
      config: ['Optomotor'], mirrorConfig: ['Optomotor'], scene: ['Drum'],
      vr: ['VR1', 'VR2'], fly: ['F1', 'F2'], folder: ['dir'], file: ['f.csv'],
      animal: ['F1@VR1', 'F2@VR2'],
    },
    segmentIds: ['opto0', 'single1'],
    ranges: {time: [0, 2], x: [0, 0], z: [0, 0], y: [0, 0], speed: [0, 0], rawSpeed: [0, 0], resultant: [0, 1]},
    playbackQuantiles: {median: 2, p95: 2, p99: 2, max: 2},
    rois: {},
  };
  // Seg 0: 3 rows open-loop (x=0, z=0, y=0, sensPosX=[0,3,6], sensPosY=[0,4,8] -> sensor heading atan2(3,4)≈36.87°, R=1.0)
  // Seg 1: 1-row segment (segmentOrientationR = NaN, segmentMovementR = NaN)
  const optoCols = {
    x: new Float32Array(4), // all 0!
    y: new Float32Array(4), // flat 0 -> hasAltitudeY MUST become false!
    z: new Float32Array(4), // all 0!
    sensPosX: Float32Array.of(0, 3, 6, 1),
    sensPosY: Float32Array.of(0, 4, 8, 2),
    time: Float32Array.of(0, 1, 2, 0),
    rowDt: Float32Array.of(0.5, 1.0, 0.5, 0.0),
    speed: new Float32Array(4),
    rawSpeed: new Float32Array(4),
    orientation: Float32Array.of(15, 15, 15, 30),
    movement: new Float32Array(4).fill(NaN), // arena movement is 100% NaN in open-loop!
    tortuosity: new Float32Array(4).fill(NaN),
    segment: Uint32Array.of(0, 0, 0, 1),
    breakBefore: Uint8Array.of(1, 0, 0, 1),
    segmentConfig: new Uint16Array(2),
    segmentMirrorConfig: new Uint16Array(2),
    segmentMirrorSign: Int8Array.of(1, 1),
    segmentScene: new Uint16Array(2),
    segmentVr: Uint16Array.of(0, 1),
    segmentFly: Uint16Array.of(0, 1),
    segmentFolder: new Uint16Array(2),
    segmentFile: new Uint16Array(2),
    segmentAnimal: Uint16Array.of(0, 1),
    segmentTrial: Float32Array.of(0, 1),
    segmentStep: new Float32Array(2),
    segmentReplicate: Float32Array.of(1, 1),
    segmentPoints: Float32Array.of(3, 1),
    segmentDuration: Float32Array.of(2, 0),
    segmentDistance: new Float32Array(2),
    segmentDisplacement: new Float32Array(2),
    segmentMedianSpeed: new Float32Array(2),
    segmentPeakSpeed: new Float32Array(2),
    segmentTortuosity: new Float32Array(2).fill(NaN),
    segmentOrientationR: Float32Array.of(1.0, NaN), // Seg 1 is 1-row -> NaN!
    segmentMovementR: new Float32Array(2).fill(NaN), // Both NaN in arena!
  };
  const optoBin = encodeBinaryTable(optoHeaderBase, optoCols);
  const optoHarness = createWorkerHarness();
  const optoReady = optoHarness.send({type: 'init', header: optoBin.header, buffer: optoBin.buffer, bodyOffset: optoBin.bodyOffset});
  assert.equal(optoReady.telemetry.hasAltitudeY, false, 'Flat Y ≡ 0 must report hasAltitudeY: false');

  // Requesting altitude on flat Y ≡ 0 falls back to arena; untouched resultant [0, 1] keeps BOTH seg 0 & 1-row seg 1!
  const arenaUntouchedR = optoHarness.send({
    type: 'compute', scope: 'full', requestId: 1,
    state: {groupBy: 'all', coordinateSpace: 'altitude', angleSource: 'movement', ranges: {resultant: [0, 1]}},
  });
  assert.equal(arenaUntouchedR.summary.coordinateSpace, 'arena');
  assert.equal(arenaUntouchedR.summary.visibleSegments, 2, 'Untouched resultant [0, 1] preserves 1-row & open-loop NaN segments');

  // Actively narrowing resultant [0.5, 1] in arena movement drops NaN segments -> 0 segments
  const arenaNarrowedR = optoHarness.send({
    type: 'compute', scope: 'trajectory', requestId: 2,
    state: {groupBy: 'all', coordinateSpace: 'arena', angleSource: 'movement', ranges: {resultant: [0.5, 1]}},
  });
  assert.equal(arenaNarrowedR.summary.visibleSegments, 0);

  // Switching to sensor space with angleSource: 'movement' computes sensor headings (atan2(3,4) ≈ 36.87°, R = 1.0)!
  const sensorMove = optoHarness.send({
    type: 'compute', scope: 'report', requestId: 3,
    state: {
      groupBy: 'all', coordinateSpace: 'sensor', angleSource: 'movement',
      ranges: {resultant: [0.5, 1]}, minDisplacement: 5, headingMode: 'density',
    },
  });
  assert.equal(sensorMove.summary.coordinateSpace, 'sensor');
  assert.equal(sensorMove.summary.visibleSegments, 1, 'Seg 0 passes resultant >= 0.5 and sensor displacement >= 5');
  assert.equal(sensorMove.products.polar.units, 1, 'Sensor movement heading populates Polar');
  approx(sensorMove.products.polar.angle[0], Math.atan2(3, 4) * 180 / Math.PI, 1e-3, 'Sensor movement angle atan2(dx, dy)');
  approx(sensorMove.products.polar.r[0], 1.0, 1e-5, 'Sensor movement R == 1.0');
  assert.ok(sensorMove.products.direction.strength.some(v => v > 0.99), 'Sensor movement populates Flow arrows');
  // #23 §7 & §8: Heading density zeroCentered: true + animalTable config & orientationR aliases!
  assert.equal(sensorMove.products.heading.zeroCentered, true);
  assert.equal(sensorMove.products.statistics.animalTable[0].config, 'All data');
  approx(sensorMove.products.statistics.animalTable[0].orientationR, 1.0, 1e-5);

  // 3. #23 §2 & §3: Continuous ROI chord residence & roiTrim preservation!
  //    Seg 0: target-terminated (0,0)@0s -> (-3,0)@1s, r=1 at (-3,0), rowDt=[0.5, 0.0] => firstLeft=2/3s, leftRes=1/3s!
  //    Seg 1: start-inside (-2.5,0)@0s -> (+5,0)@2s, r=1 at (-3,0), rowDt=[1.0, 1.0] => firstLeft=0s, leftRes=2/15s, visible links=1 under roiTrim!
  //    Seg 2: start-inside Left (-3,0)@0s -> (+5,0)@1s (grazing Right (+3,0)!) -> (+6,0)@2s => roiTrim keeps grazed firstRight & trims row 2!
  const chordHeader = {
    pattern: 'chord', datasetId: 'chord',
    counts: {files: 1, sourceRows: 7, retainedRows: 7, segments: 3, animals: 3},
    categories: {
      config: ['Choice'], mirrorConfig: ['Choice'], scene: ['S'],
      vr: ['VR1'], fly: ['A', 'B', 'C'], folder: ['d'], file: ['f.csv'],
      animal: ['A@VR1', 'B@VR1', 'C@VR1'],
    },
    segmentIds: ['c0', 'c1', 'c2'],
    ranges: {time: [0, 2], x: [-5, 7], z: [-1, 1], speed: [0, 10], rawSpeed: [0, 10]},
    playbackQuantiles: {median: 2, p95: 2, p99: 2, max: 2},
    rois: {Choice: [{x: -3, z: 0, side: 'left'}, {x: 3, z: 0, side: 'right'}]},
  };
  const chordCols = {
    x: Float32Array.of(0, -3, -2.5, 5, -3, 5, 6),
    z: new Float32Array(7),
    time: Float32Array.of(0, 1, 0, 2, 0, 1, 2),
    rowDt: Float32Array.of(0.5, 0.0, 1.0, 1.0, 0.5, 1.0, 0.5),
    speed: new Float32Array(7).fill(4),
    rawSpeed: new Float32Array(7).fill(4),
    orientation: new Float32Array(7),
    movement: new Float32Array(7),
    tortuosity: new Float32Array(7).fill(1),
    segment: Uint32Array.of(0, 0, 1, 1, 2, 2, 2),
    breakBefore: Uint8Array.of(1, 0, 1, 0, 1, 0, 0),
    segmentConfig: new Uint16Array(3),
    segmentMirrorConfig: new Uint16Array(3),
    segmentMirrorSign: Int8Array.of(1, 1, 1),
    segmentScene: new Uint16Array(3),
    segmentVr: new Uint16Array(3),
    segmentFly: Uint16Array.of(0, 1, 2),
    segmentFolder: new Uint16Array(3),
    segmentFile: new Uint16Array(3),
    segmentAnimal: Uint16Array.of(0, 1, 2),
    segmentTrial: Float32Array.of(0, 1, 2),
    segmentStep: new Float32Array(3),
    segmentReplicate: Float32Array.of(1, 1, 1),
    segmentPoints: Float32Array.of(2, 2, 3),
    segmentDuration: Float32Array.of(1, 2, 2),
    segmentDistance: Float32Array.of(3, 7.5, 9),
    segmentDisplacement: Float32Array.of(3, 7.5, 9),
    segmentMedianSpeed: new Float32Array(3).fill(4),
    segmentPeakSpeed: new Float32Array(3).fill(4),
    segmentTortuosity: new Float32Array(3).fill(1),
    segmentOrientationR: new Float32Array(3).fill(1),
    segmentMovementR: new Float32Array(3).fill(1),
  };
  const chordBin = encodeBinaryTable(chordHeader, chordCols);
  const chordHarness = createWorkerHarness();
  chordHarness.send({type: 'init', header: chordBin.header, buffer: chordBin.buffer, bodyOffset: chordBin.bodyOffset});

  const chordRes = chordHarness.send({
    type: 'compute', scope: 'full', requestId: 1,
    state: {groupBy: 'all', roiReach: 1.0, roiEntered: true, roiTrim: true},
  });
  // Animal 0 (seg 0): target-terminated (0,0)->(-3,0) in 1s -> leftResidence = 1/3 s (NOT 0.0s!)
  approx(chordRes.products.roi.leftResidence[0], 1 / 3, 1e-4, 'Target-terminated residence == 1/3 s');
  // Animal 1 (seg 1): start-inside (-2.5,0)->(5,0) in 2s -> leftResidence = 2/15 s (NOT 2.0s!)
  approx(chordRes.products.roi.leftResidence[1], 2 / 15, 1e-4, 'Start-inside subsampled chord residence == 2/15 s');
  // All 3 segments emit 1 trajectory link (2 kept vertices each; seg 2's 3rd vertex at x=6 is trimmed!)
  assert.equal(chordRes.products.trajectory.links, 3, '2-sample start-inside trial stays visible under roiTrim & seg 2 tail is trimmed');
  // Both Seg 1 ((-2.5,0)->(5,0)@2s => enters (+3,0) r=1 at x=2 => 4.5/7.5 * 2 = 1.2s)
  // and Seg 2 ((-3,0)->(5,0)@1s => enters (+3,0) r=1 at x=2 => 5/8 * 1 = 0.625s) preserve grazed Right reaches under roiTrim!
  const rightTimes = [...chordRes.products.roi.timeValues].filter((_, i) => chordRes.products.roi.timeSides[i] === 1);
  assert.equal(rightTimes.length, 2, 'Grazed second-target latencies preserved under roiTrim');
  approx(rightTimes[0], 1.2, 1e-4, 'Seg 1 grazed Right entry time == 1.2s');
  approx(rightTimes[1], 5 / 8, 1e-4, 'Seg 2 grazed Right entry time == 0.625s');
}

async function main() {
  await testHighPrecisionCircularInference();
  await testDdpkV21CoordinateSpacesAndReplayFloat64();
  testMirrorPoolNoGhostPanels();
  testGeometricAccuracyRoiTransitionsDisplacementAndAngles();
  testPhase4AuditFixes();
  const perf = testTwoMillionRowPerformanceGate();
  console.log('PASS: worker accuracy, DDPK v2.1 coordinate spaces, geometry, statistics, Phase 4 fixes, and 2M-row performance', JSON.stringify(perf));
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
