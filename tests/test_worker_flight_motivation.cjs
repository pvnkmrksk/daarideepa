'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {performance} = require('node:perf_hooks');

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

function computeTrapezoidalRowDt(times, segs) {
  const n = times.length;
  const out = new Float32Array(n);
  let start = 0;
  while (start < n) {
    let end = start + 1;
    while (end < n && segs[end] === segs[start]) end += 1;
    const len = end - start;
    if (len >= 2) {
      out[start] = Math.max(0, 0.5 * (times[start + 1] - times[start]));
      for (let i = start + 1; i < end - 1; i += 1) {
        out[i] = Math.max(0, 0.5 * (times[i + 1] - times[i - 1]));
      }
      out[end - 1] = Math.max(0, 0.5 * (times[end - 1] - times[end - 2]));
    }
    start = end;
  }
  return out;
}

function testMorphologyClosingOpeningAndBoundaryPreservation() {
  // 20 Hz sampling (dt = 0.05s = 50 ms per interior sample).
  // 6 segments (40 samples = 1.95s each, except seg 5 which is 5 samples = 0.20s < 300ms):
  // Seg 0: Flying [0..14] + 150ms internal dip (3 samples [15..17] = 0.15s < 0.25s) + Flying [18..39]
  //        -> Raw: bouts=2, stops=1, nonFlyingBouts=1
  //        -> Closed(250ms)+Opened(300ms): 100% flying! bouts=1, stops=0, nonFlyingBouts=0, frac=1.0
  // Seg 1: Leading non-flying [0..2] (125ms) + Flying [3..36] + Trailing non-flying [37..39] (125ms)
  //        -> Boundary status===1 runs are NOT flanked on both sides by status===2 -> NEVER closed!
  //        -> bouts=1, stops=1, nonFlyingBouts=2
  // Seg 2: Pre-takeoff micro-twitch: status===1 [0..4] + 200ms status===2 [5..8] (4*50ms=0.20s < 0.30s) + status===1 [9..39]
  //        -> Raw: bouts=1, stops=1
  //        -> Opened(300ms): eroded to 0% flying! bouts=0, stops=0, nonFlyingBouts=1, frac=0.0
  // Seg 3: Sequential Closing -> Opening interaction!
  //        status===1 [0..9] + 200ms status===2 [10..13] + 100ms status===1 [14..15] + 200ms status===2 [16..19] + status===1 [20..39]
  //        -> Opening(300ms) ALONE (gapFill=0) erodes BOTH 200ms bouts -> bouts=0!
  //        -> Closing(250ms) THEN Opening(300ms) bridges the 100ms dip into a single 500ms bout (>= 300ms) -> bouts=1, stops=1!
  // Seg 4: Rekkefly 2-sample rolling-window warmup [0, 0] + 100% flying [2..6] on a 0.30s segment (7 samples at 0.05s, segDur=0.30s)
  //        -> Measured samples are 100% status===2 (zero status===1) -> MUST stay 100% status===2 (bouts=1, stops=0, nonFlyingBouts=0)!
  // Seg 5: Ultra-short segment (5 samples = 0.20s < 0.30s minBoutSec) with [2, 2, 1, 1, 1] (0.075s flying)
  //        -> segDuration (0.20s) < minBoutSec (0.30s) -> Opening MUST NOT erode short segment!
  const segSpecs = [
    Array.from({length: 40}, (_, i) => (i >= 15 && i <= 17 ? 1 : 2)),
    Array.from({length: 40}, (_, i) => (i < 3 || i >= 37 ? 1 : 2)),
    Array.from({length: 40}, (_, i) => (i >= 5 && i <= 8 ? 2 : 1)),
    Array.from({length: 40}, (_, i) => ((i >= 10 && i <= 13) || (i >= 16 && i <= 19) ? 2 : 1)),
    [0, 0, 2, 2, 2, 2, 2],
    [2, 2, 1, 1, 1],
  ];

  const ns = segSpecs.length;
  const totalRows = segSpecs.reduce((acc, s) => acc + s.length, 0);
  const x = new Float32Array(totalRows);
  const z = new Float32Array(totalRows);
  const time = new Float32Array(totalRows);
  const segment = new Uint32Array(totalRows);
  const breakBefore = new Uint8Array(totalRows);
  const flightStatus = new Uint8Array(totalRows);
  const flightVariance = new Float32Array(totalRows);
  const segDuration = new Float32Array(ns);
  const segPoints = new Float32Array(ns);
  const segFlightFrac = new Float32Array(ns);

  let cursor = 0;
  for (let s = 0; s < ns; s += 1) {
    const spec = segSpecs[s];
    breakBefore[cursor] = 1;
    segPoints[s] = spec.length;
    segDuration[s] = (spec.length - 1) * 0.05;
    let flyCount = 0;
    for (let i = 0; i < spec.length; i += 1) {
      const row = cursor + i;
      segment[row] = s;
      time[row] = i * 0.05;
      x[row] = i * 0.5;
      z[row] = s * 2;
      flightStatus[row] = spec[i];
      flightVariance[row] = spec[i] === 0 ? NaN : (spec[i] === 2 ? 0.05 : 0.002);
      if (i < spec.length - 1 && spec[i] === 2) flyCount += 1;
    }
    segFlightFrac[s] = flyCount * 0.05 / segDuration[s];
    cursor += spec.length;
  }
  const rowDt = computeTrapezoidalRowDt(time, segment);

  const headerBase = {
    version: 2,
    schemaVersion: '2.1',
    pattern: 'morph-test',
    datasetId: 'morph-test',
    flight: {recorded: true, variance: true, defaultThreshold: 0.01},
    counts: {files: 1, sourceRows: totalRows, retainedRows: totalRows, segments: ns, animals: ns},
    categories: {
      config: ['FlightArena'],
      mirrorConfig: ['FlightArena'],
      scene: ['Sky'],
      vr: Array.from({length: ns}, (_, i) => `VR${i + 1}`),
      fly: Array.from({length: ns}, (_, i) => `moth${i}`),
      folder: ['run'],
      file: ['f.csv'],
      animal: Array.from({length: ns}, (_, i) => `moth${i}@VR${i + 1}`),
    },
    segmentIds: Array.from({length: ns}, (_, i) => `seg_${i}`),
    ranges: {time: [0, 2], x: [0, 25], z: [0, 15], speed: [0, 10], rawSpeed: [0, 10]},
    playbackQuantiles: {median: 1.95, p95: 1.95, p99: 1.95, max: 1.95},
    rois: {},
  };
  const zeros16 = new Uint16Array(ns);
  const onesF = new Float32Array(ns).fill(1);
  const cols = {
    x, z, time, rowDt,
    speed: new Float32Array(totalRows).fill(5),
    rawSpeed: new Float32Array(totalRows).fill(5),
    orientation: new Float32Array(totalRows),
    movement: new Float32Array(totalRows),
    tortuosity: new Float32Array(totalRows).fill(1),
    segment, breakBefore,
    flightStatus, flightVariance,
    segmentFlightFraction: segFlightFrac,
    segmentConfig: zeros16,
    segmentMirrorConfig: zeros16,
    segmentMirrorSign: new Int8Array(ns).fill(1),
    segmentScene: zeros16,
    segmentVr: Uint16Array.from({length: ns}, (_, i) => i),
    segmentFly: Uint16Array.from({length: ns}, (_, i) => i),
    segmentFolder: zeros16,
    segmentFile: zeros16,
    segmentAnimal: Uint16Array.from({length: ns}, (_, i) => i),
    segmentTrial: Float32Array.from({length: ns}, (_, i) => i),
    segmentStep: new Float32Array(ns),
    segmentReplicate: onesF,
    segmentPoints: segPoints,
    segmentDuration: segDuration,
    segmentDistance: new Float32Array(ns).fill(10),
    segmentDisplacement: new Float32Array(ns).fill(10),
    segmentMedianSpeed: new Float32Array(ns).fill(5),
    segmentPeakSpeed: new Float32Array(ns).fill(5),
    segmentTortuosity: onesF,
    segmentOrientationR: onesF,
    segmentMovementR: onesF,
  };

  const bin = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness();
  harness.send({type: 'init', header: bin.header, buffer: bin.buffer, bodyOffset: bin.bodyOffset});

  // 1. Raw baseFlight (threshold=null, gapFillMs=0, minBoutMs=0)
  const rawFlight = harness.context.selectFlight({});
  assert.deepEqual([...rawFlight.trialBouts], [2, 1, 1, 2, 1, 1]);
  assert.deepEqual([...rawFlight.trialStops], [1, 1, 1, 2, 0, 1]);
  assert.deepEqual([...rawFlight.trialNonFlyingBouts], [1, 2, 2, 3, 0, 1]);
  // Repeat call must return identical cached object reference
  assert.equal(harness.context.selectFlight({}), rawFlight, 'baseFlight cached by key null|0|0');

  // 2. Opening alone (gapFillMs=0, minBoutMs=300): Seg 3's two 200ms bouts are both eroded to 0 bouts!
  const openOnly = harness.context.selectFlight({flightGapFillMs: 0, flightMinBoutMs: 300});
  assert.equal(openOnly.trialBouts[2], 0, 'Seg 2 200ms twitch eroded');
  assert.equal(openOnly.trialBouts[3], 0, 'Without Closing, two 200ms bouts separated by 100ms dip erode');
  assert.equal(openOnly.trialBouts[4], 1, '100%-flying Rekkefly trial with 2 warmup 0s preserved intact');
  assert.equal(openOnly.trialStops[4], 0);
  assert.equal(openOnly.trialNonFlyingBouts[4], 0);
  assert.equal(openOnly.trialBouts[5], 1, 'Segment shorter than minBoutMs (200ms < 300ms) is not eroded');

  // 3. Closing (250ms) THEN Opening (300ms) — default UI debounce!
  const cleaned = harness.context.selectFlight({flightGapFillMs: 250, flightMinBoutMs: 300});
  assert.equal(harness.context.selectFlight({flightGapFillMs: 250, flightMinBoutMs: 300}), cleaned, 'Morphology cached by key');

  // Seg 0: 150ms internal dip bridged -> 100% flying!
  assert.equal(cleaned.trialBouts[0], 1);
  assert.equal(cleaned.trialStops[0], 0);
  assert.equal(cleaned.trialNonFlyingBouts[0], 0);
  approx(cleaned.fractions[0], 1.0, 1e-5, 'Seg 0 bridged to 100% flying');

  // Seg 1: Boundary non-flying runs NOT closed!
  assert.equal(cleaned.trialBouts[1], 1);
  assert.equal(cleaned.trialStops[1], 1);
  assert.equal(cleaned.trialNonFlyingBouts[1], 2);

  // Seg 2: 200ms micro-twitch eroded -> 0% flying!
  assert.equal(cleaned.trialBouts[2], 0);
  assert.equal(cleaned.trialStops[2], 0);
  assert.equal(cleaned.trialNonFlyingBouts[2], 1);
  approx(cleaned.fractions[2], 0.0, 1e-6, 'Seg 2 micro-twitch eroded to 0%');

  // Seg 3: 100ms gap closed into 500ms bout -> survives 300ms Opening!
  assert.equal(cleaned.trialBouts[3], 1);
  assert.equal(cleaned.trialStops[3], 1);
  assert.equal(cleaned.trialNonFlyingBouts[3], 2);
  approx(cleaned.fractions[3], 0.5 / 1.95, 1e-5, 'Seg 3 merged 500ms bout preserved');

  // Seg 4: 100%-flying Rekkefly warmup trial stays 100% status===2 on all measured samples
  assert.deepEqual([...cleaned.status.slice(160, 167)], [0, 0, 2, 2, 2, 2, 2]);
  assert.equal(cleaned.trialBouts[4], 1);
  assert.equal(cleaned.trialStops[4], 0);
  assert.equal(cleaned.trialNonFlyingBouts[4], 0);

  // 4. Dynamic threshold override: variance is 0.05 on flying, 0.002 on non-flying.
  //    Setting threshold = 0.001 makes ALL finite rows status===2 (100% flying)!
  //    Setting threshold = 0.10 makes ALL finite rows status===1 (0% flying, 0 bouts)!
  const allFly = harness.context.selectFlight({flightVarianceThreshold: 0.001, flightGapFillMs: 250, flightMinBoutMs: 300});
  assert.deepEqual([...allFly.trialBouts], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual([...allFly.trialStops], [0, 0, 0, 0, 0, 0]);

  const noneFly = harness.context.selectFlight({flightVarianceThreshold: 0.10, flightGapFillMs: 250, flightMinBoutMs: 300});
  assert.deepEqual([...noneFly.trialBouts], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...noneFly.trialStops], [0, 0, 0, 0, 0, 0]);
  approx(noneFly.fractions[0], 0.0, 1e-6);

  // 5. Fallback time-difference duration path when data.rowDt is omitted!
  const fallbackCleaned = vm.runInContext(`(() => {
    const saved = data.rowDt;
    data.rowDt = null;
    try { return selectFlight({flightGapFillMs: 251, flightMinBoutMs: 301}); }
    finally { data.rowDt = saved; }
  })()`, harness.context);
  assert.deepEqual([...fallbackCleaned.trialBouts], [1, 1, 0, 1, 1, 1], 'Fallback data.time midpoint durations match rowDt');
  assert.deepEqual([...fallbackCleaned.trialStops], [0, 1, 0, 1, 0, 1]);
}

function testMotivationFiltersSampleMaskingAndTelemetry() {
  // 4 animals across 7 trials (20 samples per trial at 0.1s -> 1.9s duration):
  // Animal 0 (Moth_Clean@VR1):
  //   Seg 0: 100% flying [2 * 20] -> bouts=1, stops=0, nonFly=0, frac=1.0
  //   Seg 1: Hesitates 2 samples [1, 1] then flies [2 * 18] -> bouts=1, stops=0, nonFly=1, frac=18.5/19
  //   => Whole run Animal 0: runTotalBouts=2, runStops=0, runStoppedTrials=0
  // Animal 1 (Moth_MidStop@VR2):
  //   Seg 2: Flies [0..5] (6 samples), stops [6..11] (6 samples = 0.6s >= gapFill), flies [12..19] (8 samples)
  //          -> bouts=2, stops=1, nonFly=1
  //   Seg 3: 100% flying [2 * 20] -> bouts=1, stops=0, nonFly=0, frac=1.0
  //   => Whole run Animal 1: runTotalBouts=3, runStops=1, runStoppedTrials=1
  // Animal 2 (Moth_Unmotivated@VR3 — 20250926_221615-style sitting moth!):
  //   Seg 4: 0% flying [1 * 20] -> bouts=0, stops=0, nonFly=1, frac=0.0
  //   Seg 5: 0% flying after Opening (1-sample 100ms twitch at row 5 < 300ms minBoutMs!)
  //          -> Cleaned: bouts=0, stops=0, nonFly=1, frac=0.0
  //   => Whole run Animal 2 (cleaned): runTotalBouts=0, runStops=0, runStoppedTrials=2
  // Animal 3 (Moth_Unmeasured@VR4):
  //   Seg 6: Unmeasured [0 * 20] -> bouts=0, stops=0, nonFly=0, frac=NaN
  //   => Whole run Animal 3: runTotalBouts=0, runStops=0, runStoppedTrials=1
  const perSeg = 20;
  const segSpecs = [
    Array(perSeg).fill(2),
    [1, 1, ...Array(18).fill(2)],
    [...Array(6).fill(2), ...Array(6).fill(1), ...Array(8).fill(2)],
    Array(perSeg).fill(2),
    Array(perSeg).fill(1),
    Array.from({length: perSeg}, (_, i) => (i === 5 ? 2 : 1)),
    Array(perSeg).fill(0),
  ];
  const segAnimalCodes = [0, 0, 1, 1, 2, 2, 3];
  const ns = segSpecs.length;
  const nRows = ns * perSeg;

  const x = new Float32Array(nRows);
  const z = new Float32Array(nRows);
  const time = new Float32Array(nRows);
  const segment = new Uint32Array(nRows);
  const breakBefore = new Uint8Array(nRows);
  const flightStatus = new Uint8Array(nRows);
  const flightVariance = new Float32Array(nRows);

  for (let s = 0; s < ns; s += 1) {
    const base = s * perSeg;
    breakBefore[base] = 1;
    for (let i = 0; i < perSeg; i += 1) {
      const r = base + i;
      segment[r] = s;
      time[r] = i * 0.1;
      // Distinct X progression so chord-across-gap vs split-path is unmistakable!
      x[r] = i * 2.0;
      z[r] = s * 5.0;
      const st = segSpecs[s][i];
      flightStatus[r] = st;
      flightVariance[r] = st === 0 ? NaN : (st === 2 ? 0.04 : 0.0);
    }
  }
  const rowDt = computeTrapezoidalRowDt(time, segment);

  const headerBase = {
    version: 2,
    schemaVersion: '2.1',
    pattern: 'motivation-gates',
    datasetId: 'motivation-gates',
    flight: {recorded: true, variance: true, defaultThreshold: 0.01},
    counts: {files: 4, sourceRows: nRows, retainedRows: nRows, segments: ns, animals: 4},
    categories: {
      config: ['Migration'],
      mirrorConfig: ['Migration'],
      scene: ['Sky'],
      vr: ['VR1', 'VR2', 'VR3', 'VR4'],
      fly: ['Moth_Clean', 'Moth_MidStop', 'Moth_Unmotivated', 'Moth_Unmeasured'],
      folder: ['Nick_Migration'],
      file: ['vr1.csv', 'vr2.csv', 'vr3.csv', 'vr4.csv'],
      animal: ['Moth_Clean@VR1', 'Moth_MidStop@VR2', 'Moth_Unmotivated@VR3', 'Moth_Unmeasured@VR4'],
    },
    segmentIds: Array.from({length: ns}, (_, s) => `trial_${s}`),
    ranges: {time: [0, 1.9], x: [0, 38], z: [0, 30], speed: [0, 20], rawSpeed: [0, 20]},
    playbackQuantiles: {median: 1.9, p95: 1.9, p99: 1.9, max: 1.9},
    rois: {},
  };
  const zeros16 = new Uint16Array(ns);
  const onesF = new Float32Array(ns).fill(1);
  const cols = {
    x, z, time, rowDt,
    speed: new Float32Array(nRows).fill(20),
    rawSpeed: new Float32Array(nRows).fill(20),
    orientation: new Float32Array(nRows).fill(45),
    movement: new Float32Array(nRows).fill(90),
    tortuosity: new Float32Array(nRows).fill(1),
    segment, breakBefore,
    flightStatus, flightVariance,
    segmentFlightFraction: Float32Array.of(1.0, 18 / 19, 13 / 19, 1.0, 0.0, 1 / 19, NaN),
    segmentConfig: zeros16,
    segmentMirrorConfig: zeros16,
    segmentMirrorSign: new Int8Array(ns).fill(1),
    segmentScene: zeros16,
    segmentVr: Uint16Array.from(segAnimalCodes),
    segmentFly: Uint16Array.from(segAnimalCodes),
    segmentFolder: zeros16,
    segmentFile: Uint16Array.from(segAnimalCodes),
    segmentAnimal: Uint16Array.from(segAnimalCodes),
    segmentTrial: Float32Array.from({length: ns}, (_, s) => s),
    segmentStep: new Float32Array(ns),
    segmentReplicate: onesF,
    segmentPoints: new Float32Array(ns).fill(perSeg),
    segmentDuration: new Float32Array(ns).fill(1.9),
    segmentDistance: new Float32Array(ns).fill(38),
    segmentDisplacement: new Float32Array(ns).fill(38),
    segmentMedianSpeed: new Float32Array(ns).fill(20),
    segmentPeakSpeed: new Float32Array(ns).fill(20),
    segmentTortuosity: onesF,
    segmentOrientationR: onesF,
    segmentMovementR: onesF,
  };

  const bin = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness();
  harness.send({type: 'init', header: bin.header, buffer: bin.buffer, bodyOffset: bin.bodyOffset});

  let reqId = 1;
  const baseState = {groupBy: 'all', flightGapFillMs: 250, flightMinBoutMs: 300};
  const keptCodes = res => res.summary.segmentOptions.map(opt => opt.code).sort((a, b) => a - b);

  // a) flightOnly (minimumFlightPercent = 80) -> Seg 0 (100%), Seg 1 (~92%), Seg 3 (100%)
  const rFlightPct = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, flightOnly: true, minimumFlightPercent: 80},
  });
  assert.deepEqual(keptCodes(rFlightPct), [0, 1, 3]);
  assert.ok(rFlightPct.summary.filterAudit.some(a => a.label === 'Flight percent' && a.segments === 3));

  // b) maxTrialFlightStops = 0 -> CRITICAL: 0%-flying Seg 4, Seg 5 (twitch eroded!), Seg 6 MUST be rejected!
  //    Seg 0 (1 bout, 0 stops), Seg 1 (1 bout after hesitation, 0 stops), Seg 3 (1 bout, 0 stops) pass!
  const rTrialStops0 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxTrialFlightStops: 0},
  });
  assert.deepEqual(keptCodes(rTrialStops0), [0, 1, 3], '0%-flying dead/sitting trials rejected on maxTrialFlightStops=0');
  assert.ok(rTrialStops0.summary.filterAudit.some(a => a.label === 'Max stops / trial' && a.segments === 3));

  // maxTrialFlightStops = 1 -> adds Seg 2 (2 bouts, 1 stop), STILL rejects 0-bout Seg 4, 5, 6!
  const rTrialStops1 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxTrialFlightStops: 1},
  });
  assert.deepEqual(keptCodes(rTrialStops1), [0, 1, 2, 3]);

  // c) maxBoutStops = 0 -> requires unbroken flight from t=0 to t=end (rejects Seg 1 hesitation & Seg 2 stop & 0-bout trials)
  const rBoutStops0 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxBoutStops: 0},
  });
  assert.deepEqual(keptCodes(rBoutStops0), [0, 3]);
  assert.ok(rBoutStops0.summary.filterAudit.some(a => a.label === 'Max non-flying bouts' && a.segments === 2));

  // d) maxRunFlightStops = 0 -> rejects Animal 1 (runStops=1) AND rejects 0%-flying Animal 2 & 3 (runTotalBouts=0)!
  const rRunStops0 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxRunFlightStops: 0},
  });
  assert.deepEqual(keptCodes(rRunStops0), [0, 1], 'Unmotivated 0-bout runs and >0-stop runs excluded');
  assert.ok(rRunStops0.summary.filterAudit.some(a => a.label === 'Max stops / run' && a.segments === 2));

  // e) maxRunStoppedTrials = 0 vs 1
  const rRunStopped0 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxRunStoppedTrials: 0},
  });
  assert.deepEqual(keptCodes(rRunStopped0), [0, 1]);
  assert.ok(rRunStopped0.summary.filterAudit.some(a => a.label === 'Max stopped trials / run' && a.segments === 2));

  const rRunStopped1 = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, maxRunStoppedTrials: 1},
  });
  assert.deepEqual(keptCodes(rRunStopped1), [0, 1, 2, 3]);

  // f) Sample-level flightSampleMode: "dim" vs "full" vs "mask" on Seg 2
  //    Seg 2 has flying [0..5] (x = 0..10), non-flying [6..11] (x = 12..22), flying [12..19] (x = 24..38)
  const seg2Dim = harness.send({
    type: 'compute', scope: 'trajectory', requestId: reqId++,
    state: {...baseState, soloSegment: 2, colorBy: 'categorical', flightSampleMode: 'dim'},
  });
  assert.equal(seg2Dim.products.trajectory.links, 19, 'All 19 links present in dim mode');
  assert.ok(seg2Dim.products.trajectory.colors.some(c => (c & 64) !== 0), 'dim mode sets NON_FLYING_COLOR_BIT');
  assert.ok(seg2Dim.products.trajectory.colors.some(c => (c & 64) === 0), 'dim mode leaves flying links undimmed');

  const seg2Full = harness.send({
    type: 'compute', scope: 'trajectory', requestId: reqId++,
    state: {...baseState, soloSegment: 2, colorBy: 'categorical', flightSampleMode: 'full'},
  });
  assert.equal(seg2Full.products.trajectory.links, 19, 'All 19 links present in full mode');
  assert.ok(seg2Full.products.trajectory.colors.every(c => (c & 64) === 0), 'full mode never sets NON_FLYING_COLOR_BIT');

  const seg2Mask = harness.send({
    type: 'compute', scope: 'full', requestId: reqId++,
    state: {...baseState, soloSegment: 2, colorBy: 'categorical', flightSampleMode: 'mask'},
  });
  // Kept rows in Seg 2: 6 pre-stop [0..5] (5 links: x 0->2..8->10) + 8 post-stop [12..19] (7 links: x 24->26..36->38) = 14 rows, 12 links!
  assert.equal(seg2Mask.summary.visibleRows, 14, '6 non-flying samples masked out of 20');
  assert.equal(seg2Mask.products.trajectory.links, 12, '5 pre-stop links + 7 post-stop links = 12 links (no chord across stop!)');
  assert.ok(seg2Mask.summary.filterAudit.some(a => a.label === 'Mask non-flying samples' && a.rows === 14));
  const verts = seg2Mask.products.trajectory.vertices;
  for (let v = 0; v < verts.length; v += 4) {
    const dx = Math.abs(verts[v + 2] - verts[v]);
    assert.ok(dx <= 2.001, `Masked polyline must split cleanly across stop instead of bridging ${verts[v]} -> ${verts[v + 2]}`);
  }
  // Also confirm 100%-sitting Seg 4 drops to 0 visible segments when flightSampleMode === "mask"
  const seg4Mask = harness.send({
    type: 'compute', scope: 'trajectory', requestId: reqId++,
    state: {...baseState, soloSegment: 4, flightSampleMode: 'mask'},
  });
  assert.equal(seg4Mask.summary.visibleSegments, 0);
  assert.equal(seg4Mask.summary.visibleRows, 0);

  // g) Telemetry surfacing on inspectSegment, inspect, segmentTable, and animalTable
  const reportRes = harness.send({
    type: 'compute', scope: 'report', requestId: reqId++,
    state: {...baseState, statsUnit: 'trial'},
  });
  const segTable = reportRes.products.statistics.segmentTable;
  assert.equal(segTable.length, 7);
  assert.equal(segTable[2].flightBouts, 2);
  assert.equal(segTable[2].flightStops, 1);
  assert.equal(segTable[2].nonFlyingBouts, 1);
  assert.equal(segTable[2].runFlightStops, 1);
  assert.equal(segTable[2].runStoppedTrials, 1);
  assert.equal(segTable[4].flightBouts, 0);
  assert.equal(segTable[4].flightStops, 0);
  assert.equal(segTable[4].runStoppedTrials, 2);

  const animTable = reportRes.products.statistics.animalTable;
  assert.equal(animTable.length, 4);
  const anim0 = animTable.find(a => a.animal === 'Moth_Clean@VR1');
  const anim1 = animTable.find(a => a.animal === 'Moth_MidStop@VR2');
  const anim2 = animTable.find(a => a.animal === 'Moth_Unmotivated@VR3');
  assert.equal(anim0.totalFlightStops, 0);
  assert.equal(anim0.stoppedTrials, 0);
  assert.ok(anim0.meanFlightFraction > 0.9);
  assert.equal(anim1.totalFlightStops, 1);
  assert.equal(anim1.stoppedTrials, 1);
  assert.equal(anim2.totalFlightStops, 0);
  assert.equal(anim2.stoppedTrials, 2);
  approx(anim2.meanFlightFraction, 0.0, 1e-6);

  const inspected = harness.send({type: 'inspectSegment', seg: 2, requestId: reqId++});
  assert.equal(inspected.detail.flightBouts, 2);
  assert.equal(inspected.detail.flightStops, 1);
  assert.equal(inspected.detail.nonFlyingBouts, 1);
  assert.equal(inspected.detail.runFlightStops, 1);
  assert.equal(inspected.detail.runStoppedTrials, 1);

  const pointInspected = harness.send({type: 'inspect', panel: 0, x: 4, z: 10, tolerance: 0.5, requestId: reqId++});
  assert.equal(pointInspected.seg, 2);
  assert.equal(pointInspected.detail.flightStops, 1);
  assert.equal(pointInspected.detail.runFlightStops, 1);
}

function testWalkingDatasetNoFlightFallback() {
  const headerBase = {
    version: 2,
    schemaVersion: '2.1',
    pattern: 'walking-test',
    datasetId: 'walking-test',
    flight: {},
    counts: {files: 1, sourceRows: 4, retainedRows: 4, segments: 1, animals: 1},
    categories: {
      config: ['WalkingArena'], mirrorConfig: ['WalkingArena'], scene: ['Floor'],
      vr: ['VR1'], fly: ['Beetle1'], folder: ['run'], file: ['w.csv'], animal: ['Beetle1@VR1'],
    },
    segmentIds: ['walk_0'],
    ranges: {time: [0, 0.3], x: [0, 3], z: [0, 3], speed: [0, 10], rawSpeed: [0, 10]},
    playbackQuantiles: {median: 0.3, p95: 0.3, p99: 0.3, max: 0.3},
    rois: {},
  };
  const cols = {
    x: Float32Array.of(0, 1, 2, 3),
    z: Float32Array.of(0, 1, 2, 3),
    time: Float32Array.of(0, 0.1, 0.2, 0.3),
    rowDt: Float32Array.of(0.05, 0.1, 0.1, 0.05),
    speed: new Float32Array(4).fill(10),
    rawSpeed: new Float32Array(4).fill(10),
    orientation: new Float32Array(4).fill(45),
    movement: new Float32Array(4).fill(45),
    tortuosity: new Float32Array(4).fill(1),
    segment: new Uint32Array(4),
    breakBefore: Uint8Array.of(1, 0, 0, 0),
    segmentConfig: Uint16Array.of(0),
    segmentMirrorConfig: Uint16Array.of(0),
    segmentMirrorSign: Int8Array.of(1),
    segmentScene: Uint16Array.of(0),
    segmentVr: Uint16Array.of(0),
    segmentFly: Uint16Array.of(0),
    segmentFolder: Uint16Array.of(0),
    segmentFile: Uint16Array.of(0),
    segmentAnimal: Uint16Array.of(0),
    segmentTrial: Float32Array.of(0),
    segmentStep: Float32Array.of(0),
    segmentReplicate: Float32Array.of(1),
    segmentPoints: Float32Array.of(4),
    segmentDuration: Float32Array.of(0.3),
    segmentDistance: Float32Array.of(Math.hypot(3, 3)),
    segmentDisplacement: Float32Array.of(Math.hypot(3, 3)),
    segmentMedianSpeed: Float32Array.of(10),
    segmentPeakSpeed: Float32Array.of(10),
    segmentTortuosity: Float32Array.of(1),
    segmentOrientationR: Float32Array.of(1),
    segmentMovementR: Float32Array.of(1),
  };
  const bin = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness();
  harness.send({type: 'init', header: bin.header, buffer: bin.buffer, bodyOffset: bin.bodyOffset});

  const res = harness.send({
    type: 'compute', scope: 'report', requestId: 1,
    state: {
      groupBy: 'all',
      flightOnly: true,
      maxTrialFlightStops: 0,
      maxRunFlightStops: 0,
      flightSampleMode: 'mask',
    },
  });
  assert.equal(res.summary.visibleSegments, 1, 'Walking dataset unaffected by flight gates');
  const s0 = res.products.statistics.segmentTable[0];
  assert.ok(Number.isNaN(s0.flightFraction));
  assert.ok(Number.isNaN(s0.flightBouts));
  assert.ok(Number.isNaN(s0.flightStops));
  assert.ok(Number.isNaN(s0.nonFlyingBouts));
  assert.ok(Number.isNaN(s0.runFlightStops));
  assert.ok(Number.isNaN(s0.runStoppedTrials));

  const a0 = res.products.statistics.animalTable[0];
  assert.ok(Number.isNaN(a0.meanFlightFraction));
  assert.ok(Number.isNaN(a0.totalFlightStops));
  assert.ok(Number.isNaN(a0.stoppedTrials));

  const insp = harness.send({type: 'inspectSegment', seg: 0, requestId: 2});
  assert.ok(Number.isNaN(insp.detail.flightStops));
  assert.ok(Number.isNaN(insp.detail.flightBouts));
}

function testTwoMillionRowMorphologySpeedGate() {
  const nRows = 2_000_000, nSegs = 2_000, perSeg = nRows / nSegs; // 1,000 samples/seg @ 50Hz = 20s
  const x = new Float32Array(nRows);
  const z = new Float32Array(nRows);
  const time = new Float32Array(nRows);
  const rowDt = new Float32Array(nRows).fill(0.02);
  const segment = new Uint32Array(nRows);
  const breakBefore = new Uint8Array(nRows);
  const flightStatus = new Uint8Array(nRows);
  const flightVariance = new Float32Array(nRows);

  for (let s = 0; s < nSegs; s += 1) {
    const base = s * perSeg;
    breakBefore[base] = 1;
    rowDt[base] = 0.01;
    rowDt[base + perSeg - 1] = 0.01;
    for (let i = 0; i < perSeg; i += 1) {
      const r = base + i;
      segment[r] = s;
      time[r] = i * 0.02;
      x[r] = i * 0.05;
      z[r] = (s % 20) * 2;
      // Realistic flight with a 100ms micro-dropout [200..204], a 100ms twitch, and a real stop on odd trials
      let st = 2;
      if (s % 10 === 0) {
        st = i >= 10 && i < 15 ? 2 : 1; // 100ms micro-twitch on sitting moth
      } else if (i >= 200 && i < 205) {
        st = 1; // 100ms micro-gap -> closed by 250ms Closing!
      } else if (s % 2 === 1 && i >= 600 && i < 650) {
        st = 1; // 1.0s real stop -> preserved!
      }
      flightStatus[r] = st;
      flightVariance[r] = st === 2 ? 0.05 : 0.001;
    }
  }

  const zeros16 = new Uint16Array(nSegs);
  const onesF = new Float32Array(nSegs).fill(1);
  const headerBase = {
    pattern: 'flight-perf-2m', datasetId: 'flight-perf-2m',
    flight: {recorded: true, variance: true, defaultThreshold: 0.01},
    counts: {files: 20, sourceRows: nRows, retainedRows: nRows, segments: nSegs, animals: 20},
    categories: {
      config: ['Sky'], mirrorConfig: ['Sky'], scene: ['Sky'],
      vr: ['VR1', 'VR2', 'VR3', 'VR4'],
      fly: Array.from({length: 20}, (_, i) => `Moth${i}`),
      folder: ['run'], file: ['f.csv'],
      animal: Array.from({length: 20}, (_, i) => `Moth${i}@VR${(i % 4) + 1}`),
    },
    segmentIds: Array.from({length: nSegs}, (_, i) => `s:${i}`),
    ranges: {time: [0, 20], x: [0, 50], z: [0, 40], speed: [0, 5], rawSpeed: [0, 5]},
    playbackQuantiles: {median: 20, p95: 20, p99: 20, max: 20},
    rois: {},
  };
  const cols = {
    x, z, time, rowDt,
    speed: new Float32Array(nRows).fill(2.5),
    rawSpeed: new Float32Array(nRows).fill(2.5),
    orientation: new Float32Array(nRows),
    movement: new Float32Array(nRows),
    tortuosity: new Float32Array(nRows).fill(1),
    segment, breakBefore, flightStatus, flightVariance,
    segmentFlightFraction: new Float32Array(nSegs).fill(0.9),
    segmentConfig: zeros16, segmentMirrorConfig: zeros16,
    segmentMirrorSign: new Int8Array(nSegs).fill(1),
    segmentScene: zeros16,
    segmentVr: Uint16Array.from({length: nSegs}, (_, s) => s % 4),
    segmentFly: Uint16Array.from({length: nSegs}, (_, s) => s % 20),
    segmentFolder: zeros16, segmentFile: zeros16,
    segmentAnimal: Uint16Array.from({length: nSegs}, (_, s) => s % 20),
    segmentTrial: Float32Array.from({length: nSegs}, (_, s) => s),
    segmentStep: new Float32Array(nSegs),
    segmentReplicate: onesF,
    segmentPoints: new Float32Array(nSegs).fill(perSeg),
    segmentDuration: new Float32Array(nSegs).fill((perSeg - 1) * 0.02),
    segmentDistance: new Float32Array(nSegs).fill(50),
    segmentDisplacement: new Float32Array(nSegs).fill(50),
    segmentMedianSpeed: new Float32Array(nSegs).fill(2.5),
    segmentPeakSpeed: new Float32Array(nSegs).fill(2.5),
    segmentTortuosity: onesF,
    segmentOrientationR: onesF,
    segmentMovementR: onesF,
  };

  const bin = encodeBinaryTable(headerBase, cols);
  const harness = createWorkerHarness({transferClone: false});
  harness.send({type: 'init', header: bin.header, buffer: bin.buffer, bodyOffset: bin.bodyOffset});

  // Warm V8 Maglev/TurboFan JIT tiers in this fresh vm.createContext, then measure uncached 2M-row morphology
  for (let w = 1; w <= 3; w += 1) {
    harness.context.selectFlight({flightGapFillMs: 50 * w, flightMinBoutMs: 60 * w});
  }

  let coldMs = Infinity;
  let cold = null;
  for (const [gap, bout] of [[250, 300], [255, 305], [260, 310]]) {
    const t0 = performance.now();
    const out = harness.context.selectFlight({flightGapFillMs: gap, flightMinBoutMs: bout});
    const dt = performance.now() - t0;
    if (gap === 250) cold = out;
    if (dt < coldMs) coldMs = dt;
  }

  const tWarm0 = performance.now();
  const warm = harness.context.selectFlight({flightGapFillMs: 250, flightMinBoutMs: 300});
  const warmMs = performance.now() - tWarm0;

  assert.equal(cold, warm);
  assert.equal(cold.trialBouts[0], 0, 's=0 100ms twitch eroded');
  assert.equal(cold.trialStops[2], 0, 's=2 100ms micro-gap closed');
  assert.equal(cold.trialStops[1], 1, 's=1 1.0s stop preserved');
  // Hosted VMs share CPUs. Report latency there and enforce budgets locally.
  if (process.env.REPORT_FLIGHT_TIMINGS === '1') {
    console.log(`Flight timing (targets <5 ms cold, <0.1 ms warm): ${coldMs.toFixed(2)} ms / ${warmMs.toFixed(4)} ms`);
  } else {
    assert.ok(coldMs < 5, `2M-row cold selectFlight morphology must be <5ms (got ${coldMs.toFixed(2)} ms)`);
    assert.ok(warmMs < 0.1, `2M-row warm cached selectFlight must be <0.1ms (got ${warmMs.toFixed(4)} ms)`);
  }
  return {coldMs: +coldMs.toFixed(2), warmMs: +warmMs.toFixed(4)};
}

function main() {
  testMorphologyClosingOpeningAndBoundaryPreservation();
  testMotivationFiltersSampleMaskingAndTelemetry();
  testWalkingDatasetNoFlightFallback();
  const perf = testTwoMillionRowMorphologySpeedGate();
  console.log('PASS: 1-D flight morphology, motivation gates, non-flying sample masking, telemetry, and 2M-row speed', JSON.stringify(perf));
}

main();
