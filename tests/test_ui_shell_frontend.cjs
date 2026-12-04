'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'native_dashboard', 'static');

/**
 * Load a browser ES module from `native_dashboard/static/...` into Node by
 * recursively rewriting `/static/...` imports into inline base64 data URLs.
 */
const moduleUrlCache = new Map();
function toNodeModuleUrl(relStaticPath) {
  const clean = relStaticPath.replace(/^\/static\//, '');
  if (moduleUrlCache.has(clean)) return moduleUrlCache.get(clean);
  const fullPath = path.join(STATIC_DIR, clean);
  let source = fs.readFileSync(fullPath, 'utf8');
  source = source.replace(
    /(from\s+["'])(\/static\/[^"']+)(["'])/g,
    (_, pre, spec, post) => `${pre}${toNodeModuleUrl(spec)}${post}`,
  );
  const url = 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64');
  moduleUrlCache.set(clean, url);
  return url;
}

function buildSyntheticBinaryPayload() {
  const f32 = values => new Float32Array(values);
  const i32 = values => new Int32Array(values);
  const u8 = values => new Uint8Array(values);

  const chunks = [];
  const arrays = {};
  let offset = 0;

  function addTyped(name, dtype, typed) {
    const byteAlign = typed.BYTES_PER_ELEMENT;
    if (offset % byteAlign !== 0) {
      const pad = byteAlign - (offset % byteAlign);
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    arrays[name] = {dtype, offset, length: typed.length};
    chunks.push(buf);
    offset += buf.byteLength;
  }

  addTyped('segmentTrial', '<u4', new Uint32Array([0, 1]));
  addTyped('segmentStep', '<u4', new Uint32Array([0, 0]));
  addTyped('segmentReplicate', '<u4', new Uint32Array([1, 2]));
  addTyped('segmentDuration', '<f4', f32([14.5, 22.0]));
  addTyped('segmentPoints', '<u4', new Uint32Array([145, 220]));
  addTyped('segmentDistance', '<f4', f32([42.25, 88.5]));
  addTyped('segmentDisplacement', '<f4', f32([31.0, 64.0]));
  addTyped('segmentMedianSpeed', '<f4', f32([3.1, 4.2]));
  addTyped('segmentPeakSpeed', '<f4', f32([8.4, 11.2]));
  addTyped('segmentTortuosity', '<f4', f32([1.36, 1.38]));
  addTyped('segmentOrientationR', '<f4', f32([0.954, 0.412]));
  addTyped('segmentMovementR', '<f4', f32([0.921, 0.388]));
  addTyped('segmentSteeringVar', '<f4', f32([0.18, 0.0]));
  addTyped('segmentEmptyRig', '|u1', u8([0, 1]));
  addTyped('segmentConfig', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentScene', '<u2', new Uint16Array([0, 0]));
  addTyped('segmentVr', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentFly', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentAnimal', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentFolder', '<u2', new Uint16Array([0, 0]));
  addTyped('segmentFile', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentSex', '<u2', new Uint16Array([0, 1]));
  addTyped('segmentComment', '<u2', new Uint16Array([0, 0]));

  const header = {
    schemaVersion: 2,
    pattern: '/Volumes/Mock/Session_01',
    segmentIds: ['runA.csv::0::0', 'runB.csv::1::0'],
    counts: {
      sourceRows: 400,
      retainedRows: 365,
      segments: 2,
      animals: 2,
      files: 2,
      emptyRigSegments: 1,
    },
    telemetry: {
      hasAltitudeY: true,
      hasSensorPos: true,
      hasSteeringVar: true,
      hasEmptyRigs: true,
    },
    suggestedUnits: {scale: 1, label: 'm', auto: true},
    categories: {
      config: ['Bar_Left', 'Bar_Right'],
      scene: ['Milkyway'],
      vr: ['VR1', 'VR2'],
      fly: ['fly07', 'empty'],
      animal: ['fly07@VR1', 'empty@VR2'],
      folder: ['Session_01'],
      file: ['runA.csv', 'runB.csv'],
      sex: ['F', 'U'],
      comment: ['afternoon_rig_check'],
      experimenter: [],
    },
    displayCategories: {
      config: ['Bar Left (−30°)', 'Bar Right (+30°)'],
    },
    arrays,
  };

  let headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const rem = (4 + headerBytes.byteLength) % 8;
  const bodyPadding = rem === 0 ? 0 : 8 - rem;
  header.bodyPadding = bodyPadding;
  headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const rem2 = (4 + headerBytes.byteLength) % 8;
  const finalPadding = rem2 === 0 ? 0 : 8 - rem2;
  if (finalPadding !== bodyPadding) {
    header.bodyPadding = finalPadding;
    headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  }

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(headerBytes.byteLength, 0);
  const padBuf = Buffer.alloc(header.bodyPadding || 0);
  const combined = Buffer.concat([lenBuf, headerBytes, padBuf, ...chunks]);
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
}

async function main() {
  // 1. Store & binary catalog extraction tests
  const storeMod = await import(toNodeModuleUrl('/static/ui/store.js'));
  assert.equal(storeMod.formatResultantR(0.954, 2), '0.95', 'Bug #14: R=0.954 must never round to 1');
  assert.equal(storeMod.formatResultantR(0.999, 2), '1.00', 'Bug #14: R near 1 preserves 2 decimal places');
  assert.equal(storeMod.formatResultantR(NaN, 2), '—');

  const rSteps = storeMod.adaptiveRangeSteps([0, 1], false, 'resultant');
  assert.equal(rSteps.inputStep, 0.01);
  assert.equal(rSteps.digits, 2);
  assert.ok(rSteps.sliderStep <= 0.005);

  const intSteps = storeMod.adaptiveRangeSteps([1, 20], true, 'trial');
  assert.equal(intSteps.inputStep, 1);
  assert.equal(intSteps.digits, 0);

  const buffer = buildSyntheticBinaryPayload();
  const parsed = storeMod.parseBinaryPayload(buffer);
  assert.equal(parsed.header.counts.segments, 2);
  assert.deepEqual(
    storeMod.activeCategoryKeys(parsed.header),
    ['config', 'scene', 'vr', 'fly', 'folder', 'sex', 'comment'],
    'Only populated extra MATREX categories become active',
  );

  const catalog = storeMod.extractSegmentCatalog(parsed.header, buffer, parsed.bodyOffset);
  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].animal, 'fly07@VR1');
  assert.equal(catalog[0].displayConfig, 'Bar Left (−30°)');
  assert.equal(catalog[0].sex, 'F');
  assert.equal(catalog[0].comment, 'afternoon_rig_check');
  assert.ok(Math.abs(catalog[0].orientationR - 0.954) < 1e-5);
  assert.equal(catalog[0].emptyRig, false);
  assert.equal(catalog[1].emptyRig, true);

  // 2. URL & Recipe state collection tests (including blank #time-max fallback!)
  const urlMod = await import(toNodeModuleUrl('/static/ui/url_recipe.js'));
  const domValues = {
    'coordinate-space': {value: 'sensor'},
    'exclude-empty-rigs': {checked: true},
    'min-steering-var': {value: '0.02'},
    'group-by': {value: 'sex'},
    'color-by': {value: 'altitude'},
    'panel-columns': {value: '2'},
    'overview-grouping': {value: 'panels'},
    'point-budget': {value: '150000'},
    'moving-only': {checked: false},
    'mirror-pool': {checked: false},
    'walk-threshold': {value: '0'},
    'bin-size': {value: ''},
    'grid-center-origin': {checked: true},
    'bound-percent': {value: '98'},
    'angle-source': {value: 'orientation'},
    'stats-unit': {value: 'animal'},
    'polar-r-min': {value: '0'},
    'polar-r-max': {value: '1'},
    'polar-valid-min': {value: '0'},
    'polar-mode': {value: 'vectors'},
    'roi-reach': {value: '3'},
    'roi-null-probability': {value: '0.5'},
    'roi-entered': {checked: false},
    'roi-trim': {checked: false},
    'flight-only': {disabled: true, checked: false},
    'flight-variance-threshold': {disabled: true, value: ''},
    'ring-enabled': {checked: false},
    'ring-context': {checked: true},
    'ring-match': {value: 'any'},
    'playback-cap': {value: '95'},
    'playback-scope': {value: 'all'},
    'heading-mode': {value: 'trial'},
    'heading-bin': {value: '2'},
    'transition-split': {value: ''},
    'transition-axis': {value: 'z'},
    'show-marginals': {checked: false},
    'heading-sectors': {value: '36'},
    'window-show': {checked: false},
    // Deliberately leave time-max blank (NaN) to verify fallback to ranges.time[1] = 180, NOT median = 15!
    'time-min': {value: '0'},
    'time-max': {value: ''},
  };
  const fakeById = id => domValues[id] || {value: '', checked: false, disabled: false};
  const headerWithMedianTrap = {
    ...parsed.header,
    playbackMax: 180,
    playbackQuantiles: {median: 15, p95: 90, p99: 150, max: 180},
    ranges: {
      trial: [0, 5],
      step: [0, 2],
      replicate: [1, 10],
      time: [0, 180],
      resultant: [0, 1],
      peakSpeed: [0, 25],
      displacement: [0, 100],
      distance: [0, 250],
    },
    filterHistograms: {
      resultant: {range: [0, 1], displayRange: [0, 1]},
    },
  };
  const uiStore = storeMod.createUiStore();
  uiStore.soloSegment = 0;
  uiStore.excludedSegments.add(1);

  const numberValue = (id, fb = 0) => {
    const raw = domValues[id]?.value;
    if (raw === '' || raw == null) return fb;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fb;
  };
  const optionalNumber = id => {
    const raw = domValues[id]?.value;
    if (raw === '' || raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const rangeValue = (minId, maxId, fb) => {
    let lo = numberValue(minId, fb[0]);
    let hi = numberValue(maxId, fb[1]);
    if (lo > hi) [lo, hi] = [hi, lo];
    return [lo, hi];
  };

  const stateCtx = {
    byId: fakeById,
    datasetHeader: headerWithMedianTrap,
    sourceInput: {value: '/Volumes/Mock/Session_01'},
    sharedView: {xmin: -10, xmax: 10, zmin: -10, zmax: 10},
    liveMode: false,
    selectedCodes: () => [0],
    rangeValue,
    numberValue,
    optionalNumber,
    dimNonFlyingEnabled: () => false,
    mirrorRules: [],
    mirrorAxis: 'x',
    mirrorCoordinate: 0,
    mirrorGroupKey: () => 'sex',
    rings: [{x: 0, z: 0, r: 3}],
    displayNames: parsed.header.displayCategories,
    observationWindows: () => [{name: 'Window A', xmin: -5, xmax: 0, zmin: -5, zmax: 5}],
    currentLens: 'trajectory',
    currentView: 'trajectory',
    panelOrders: {},
    sampleSeed: 0,
    uiStore,
  };

  const collected = urlMod.collectAnalysisState(stateCtx);
  assert.deepEqual(collected.ranges.time, [0, 180], 'Blank #time-max must fall back to full ranges.time[1], never median!');
  assert.equal(collected.coordinateSpace, 'sensor');
  assert.equal(collected.excludeEmptyRigs, true);
  assert.equal(collected.minSteeringVar, 0.02);
  assert.equal(collected.soloSegment, 0);
  assert.deepEqual(collected.excludedSegments, [1]);
  assert.deepEqual(Object.keys(collected.filters), ['config', 'scene', 'vr', 'fly', 'folder', 'sex', 'comment']);

  const recipe = urlMod.buildViewRecipe(stateCtx, (v, d = 1) => Number(v).toFixed(d));
  assert.equal(recipe.schema, 'daari-deepa-view/v1');
  assert.deepEqual(recipe.openRanges.resultant, [null, null]);

  // 3. Inspector normalization & v1 segmentId lookup
  const inspectorMod = await import(toNodeModuleUrl('/static/ui/inspector_table.js'));
  uiStore.segmentCatalog = catalog;
  const idMap = inspectorMod.buildSegmentIdLookup(catalog);
  assert.equal(idMap.get('runB.csv::1::0'), 1);

  const normalized = inspectorMod.normalizeTrialDetail(
    {segmentId: 'runA.csv::0::0', flightFraction: 0.875},
    idMap.get('runA.csv::0::0'),
    uiStore,
  );
  assert.equal(normalized.seg, 0);
  assert.equal(normalized.animal, 'fly07@VR1');
  assert.equal(normalized.sex, 'F');
  assert.equal(normalized.flightFraction, 0.875);

  // 4. CSS @layer + @container architecture & visual regression assertions
  const dashboardCss = fs.readFileSync(path.join(STATIC_DIR, 'dashboard.css'), 'utf8');
  assert.match(dashboardCss, /@layer\s+tokens,\s*base,\s*shell,\s*sidebar,\s*workspace,\s*overlays;/);
  for (const layerFile of ['tokens.css', 'base.css', 'shell.css', 'sidebar.css', 'workspace.css', 'overlays.css']) {
    const full = path.join(STATIC_DIR, 'css', layerFile);
    assert.ok(fs.existsSync(full), `Missing CSS layer file ${layerFile}`);
    assert.ok(dashboardCss.includes(`/static/css/${layerFile}`), `dashboard.css must import ${layerFile}`);
  }

  const shellCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'shell.css'), 'utf8');
  assert.match(shellCss, /container-type:\s*inline-size/, 'Workspace must be an inline-size CSS container');
  assert.match(shellCss, /\.app-shell\.clean-mode\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s, 'Bug #10: Clean mode must collapse the 344px left column');

  const overlaysCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'overlays.css'), 'utf8');
  assert.match(overlaysCss, /\.segment-inspector\s*\{[^}]*display:\s*inline-flex/s, 'Bug #1: .segment-inspector must be visible');
  assert.ok(!/segment-inspector\s*\{[^}]*display:\s*none/s.test(overlaysCss));

  const workspaceCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'workspace.css'), 'utf8');
  assert.match(workspaceCss, /\.playback-settings\s+\.trial-stepper\s*\{[^}]*width:\s*32px/s, 'Bug #11: compact stepper width');
  assert.match(workspaceCss, /#time-scrubber[^{]*\{[^}]*width:\s*100%/s, 'Bug #11: full-width time scrubber');
  assert.match(workspaceCss, /body\.live-mode\[data-live-empty="true"\]\s+#trajectory-section\s+\.primary-toolbar\s*\{\s*display:\s*none/s, 'Bug #20: hide recorded toolbar in empty live state');

  const replayCss = fs.readFileSync(path.join(STATIC_DIR, 'replay.css'), 'utf8');
  assert.match(replayCss, /#trajectory\s+\.ring-trash-target\s*\{\s*display:\s*none/s, 'Bug #17: replay hides unstyled ring trash target');

  // 5. HTML ID completeness & app.js atomic lifecycle invariants
  const indexHtml = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8');
  const requiredIds = [
    'app-shell', 'analysis-sidebar', 'sidebar-tabs', 'coordinate-space',
    'exclude-empty-rigs', 'min-steering-var', 'source-popover', 'source-browser',
    'source-roots', 'source-breadcrumbs', 'source-entries', 'source-error-banner',
    'sibling-stepper', 'sibling-prev', 'sibling-next', 'cmdk-button', 'cmdk-modal',
    'shortcuts-modal', 'active-filter-bar', 'empty-welcome', 'pinned-inspector',
    'summary-table-host', 'download-plot-button', 'download-svg-button',
    'polar-angle-source', 'live-controls',
  ];
  for (const id of requiredIds) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html missing required id="${id}"`);
  }

  const appJs = fs.readFileSync(path.join(STATIC_DIR, 'app.js'), 'utf8');
  assert.ok(appJs.includes('new Worker("/static/worker.js")'), 'Worker must remain a classic worker');
  assert.ok(!/new Worker\([^)]*type:\s*["']module["']/.test(appJs), 'Worker must NOT use {type: "module"}');

  // Verify parseBinaryPayload runs BEFORE worker.terminate() inside loadDatasetFromRequest
  const fnStart = appJs.indexOf('async function loadDatasetFromRequest');
  const fnBody = appJs.slice(fnStart, appJs.indexOf('async function loadDataset(', fnStart));
  const parseIdx = fnBody.indexOf('parseBinaryPayload(buffer)');
  const termIdx = fnBody.indexOf('worker.terminate()');
  assert.ok(parseIdx > 0 && termIdx > parseIdx, 'Bug #3: loadDatasetFromRequest must parse new buffer BEFORE terminating active worker');

  // Verify statisticsDelay is fast (< 1000 ms, not 16000-75000 ms)
  assert.ok(!appJs.includes('75000') && !appJs.includes('16000'), 'Bug #15: multi-second statistics delay must be eliminated');

  console.log('PASS: Track D UI shell store, MATREX v2.1 state/recipe, inspector lookup, @layer/@container CSS, and atomic load invariants');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
