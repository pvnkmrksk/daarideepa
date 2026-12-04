// Usage: node scripts/benchmark_native.mjs dataset.bin [worker.js] [flight variance threshold]
// A real retained binary payload exercises the worker without browser timing noise.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';

const binary = fs.readFileSync(process.argv[2]);
const buffer = binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength);
const headerLength = new DataView(buffer).getUint32(0, true);
const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
const workerPath = path.resolve(process.argv[3] || 'native_dashboard/static/worker.js');
const staticDir = path.dirname(workerPath);
let response;
const sandbox = {
  performance,
  console,
  self: {},
  postMessage: message => { response = message; },
  importScripts: (...urls) => {
    for (const url of urls) {
      const clean = String(url).replace(/^\/static\//, '');
      const resolved = path.resolve(staticDir, clean);
      vm.runInContext(fs.readFileSync(resolved, 'utf8'), context, {filename: resolved});
    }
  },
};
sandbox.self.importScripts = sandbox.importScripts;
const context = vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(workerPath, 'utf8'), context, {filename: workerPath});
const initStarted = performance.now();
context.self.onmessage({data: {type: 'init', header, buffer, bodyOffset: 4 + headerLength + header.bodyPadding}});
const initMs = +(performance.now() - initStarted).toFixed(2);
if (response.type === 'error') throw new Error(response.error);
const state = {
  filters: Object.fromEntries(['config', 'scene', 'vr', 'fly', 'folder'].map(key =>
    [key, (header.categories[key] || []).map((_, index) => index)])),
  ranges: {}, groupBy: 'config', colorBy: 'categorical', pointBudget: 150000,
  roiReach: 3, roiNullProbability: .5, binSize: 0, boundPercent: 98,
  angleSource: 'orientation', statsUnit: 'trial', panelColumns: 2,
  polarR: [0, 1], polarValidMin: 0, headingBin: 2, headingSectors: 36,
  windows: [{xmin: -10, xmax: 0, zmin: -10, zmax: 10}, {xmin: 0, xmax: 10, zmin: -10, zmax: 10}],
};
let requestId = 0;
const output = {counts: header.counts, initMs, runs: {}};
for (const scope of ['trajectory', 'heatmap', 'direction', 'transition', 'polar', 'heading', 'metrics', 'windows', 'roi', 'statistics']) {
  const timings = [];
  for (let repeat = 0; repeat < 4; repeat++) {
    const started = performance.now();
    context.self.onmessage({data: {type: 'compute', requestId: ++requestId, scope, state}});
    if (response.type === 'error') throw new Error(response.error);
    timings.push(+(performance.now() - started).toFixed(2));
    if (scope === 'roi' && response.products.roi.choice) output.choices = response.products.roi.choice;
  }
  output.runs[scope] = {firstMs: timings[0], warmMedianMs: timings.slice(1).sort((a,b) => a-b)[1]};
}
const inspectStarted = performance.now();
context.self.onmessage({data: {type: 'inspect', panel: 0, x: 0, z: 0, tolerance: 2, requestId: ++requestId}});
output.inspectPointMs = +(performance.now() - inspectStarted).toFixed(2);
if (header.flight?.recorded || header.flight?.variance) {
  const scenarios = {saved: null};
  if (header.flight.variance) scenarios.override = Number(process.argv[4] ?? .01);
  output.flight = {};
  for (const [mode, flightVarianceThreshold] of Object.entries(scenarios)) {
    const flightState = {...state, colorBy: 'flight', flightOnly: true, flightVarianceThreshold};
    function measure(scope) {
      const start = performance.now();
      context.self.onmessage({data: {type: 'compute', requestId: ++requestId, scope, state: flightState}});
      if (response.type === 'error') throw new Error(response.error);
      return +(performance.now() - start).toFixed(2);
    }
    const pathsMs = measure('trajectory');
    const firstMetricsMs = measure('metrics');
    output.flight[mode] = {flightVarianceThreshold, pathsMs, firstMetricsMs,
      warmMetricsMs: measure('metrics'), qualifyingSegments: response.summary.visibleSegments};
  }
}
// Burst updates must leave the last request with exactly its requested category subset.
const stress = performance.now();
for (let i = 0; i < 30; i++) {
  state.filters.vr = i === 29 ? [] : [i % header.categories.vr.length];
  context.self.onmessage({data: {type: 'compute', requestId: ++requestId, scope: 'trajectory', state}});
  if (response.type === 'error') throw new Error(response.error);
}
output.stress = {updates: 30, totalMs: +(performance.now() - stress).toFixed(2),
  finalVisibleSegments: response.summary.visibleSegments};
process.stdout.write(JSON.stringify(output, null, 2) + '\n');
