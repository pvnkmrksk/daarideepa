'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

/**
 * Resolve any `/static/...` or `./...` specifier to an absolute path inside `STATIC_DIR`.
 */
function resolveStaticModulePath(fromFile, spec) {
  if (spec.startsWith('/static/')) {
    return path.join(STATIC_DIR, spec.slice('/static/'.length));
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return path.resolve(path.dirname(fromFile), spec);
  }
  throw new Error(`Unsupported module specifier "${spec}" in ${fromFile}`);
}

function stripJsComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const exportSetCache = new Map();
function collectModuleExports(absFile, seen = new Set()) {
  if (exportSetCache.has(absFile)) return exportSetCache.get(absFile);
  if (seen.has(absFile)) return new Set();
  seen.add(absFile);

  const raw = stripJsComments(fs.readFileSync(absFile, 'utf8'));
  const exportsSet = new Set();

  for (const m of raw.matchAll(/\bexport\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    exportsSet.add(m[1]);
  }
  if (/\bexport\s+default\b/.test(raw)) {
    exportsSet.add('default');
  }
  for (const m of raw.matchAll(/\bexport\s*\{([^}]+)\}(?:\s*from\s*["']([^"']+)["'])?/g)) {
    const list = m[1];
    const fromSpec = m[2];
    const targetExports = fromSpec ? collectModuleExports(resolveStaticModulePath(absFile, fromSpec), new Set(seen)) : null;
    for (const part of list.split(',')) {
      const token = part.trim();
      if (!token) continue;
      const [orig, alias] = token.split(/\s+as\s+/).map(s => s.trim());
      if (targetExports && !targetExports.has(orig)) {
        throw new Error(`Re-export "${orig}" in ${path.relative(ROOT, absFile)} missing from ${fromSpec}`);
      }
      exportsSet.add(alias || orig);
    }
  }
  for (const m of raw.matchAll(/\bexport\s*\*\s*from\s*["']([^"']+)["']/g)) {
    const sub = collectModuleExports(resolveStaticModulePath(absFile, m[1]), new Set(seen));
    for (const item of sub) {
      if (item !== 'default') exportsSet.add(item);
    }
  }

  exportSetCache.set(absFile, exportsSet);
  return exportsSet;
}

function verifyStaticEsmImports(entryFiles) {
  for (const absFile of entryFiles) {
    const raw = stripJsComments(fs.readFileSync(absFile, 'utf8'));
    for (const m of raw.matchAll(/\bimport\s+([\s\S]*?)\s+from\s*["']([^"']+)["']/g)) {
      const clause = m[1].trim();
      const spec = m[2].trim();
      const targetFile = resolveStaticModulePath(absFile, spec);
      assert.ok(fs.existsSync(targetFile), `Missing imported file ${spec} from ${path.relative(ROOT, absFile)}`);
      const targetExports = collectModuleExports(targetFile);

      if (clause.startsWith('* as ')) continue;
      const braceMatch = clause.match(/\{([\s\S]*)\}/);
      if (braceMatch) {
        for (const part of braceMatch[1].split(',')) {
          const token = part.trim();
          if (!token) continue;
          const [imported] = token.split(/\s+as\s+/).map(s => s.trim());
          assert.ok(
            targetExports.has(imported),
            `Static ESM link error: ${path.relative(ROOT, absFile)} imports "${imported}" from ${spec}, which is not exported`,
          );
        }
      }
    }
  }
}

function buildSyntheticBinaryPayload() {
  const f32 = values => new Float32Array(values);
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

  addTyped('segmentTrial', '<u4', new Uint32Array([1, 2]));
  addTyped('segmentStep', '<u4', new Uint32Array([1, 1]));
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
    segmentIds: ['runA.csv::1::1', 'runB.csv::2::1'],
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
    rois: {
      Bar_Left: [{x: -5, z: 10, r: 3, side: 'left'}],
    },
    roisByFolderConfig: {
      'Session_01::Bar_Left': [{x: -5, z: 10, r: 3, side: 'left'}],
      'Session_02::Bar_Left': [{x: -8, z: 12, r: 3, side: 'left'}],
    },
    roiConflicts: ['Bar_Left'],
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
  // 0. Static ES module import/export binding check across app.js, live.js, and ui/*.js
  const uiDir = path.join(STATIC_DIR, 'ui');
  const uiFiles = fs.readdirSync(uiDir).filter(f => f.endsWith('.js')).map(f => path.join(uiDir, f));
  verifyStaticEsmImports([
    path.join(STATIC_DIR, 'app.js'),
    path.join(STATIC_DIR, 'live.js'),
    ...uiFiles,
  ]);

  if (typeof vm.SourceTextModule === 'function') {
    const modCache = new Map();
    const loadVmMod = filePath => {
      if (modCache.has(filePath)) return modCache.get(filePath);
      const m = new vm.SourceTextModule(fs.readFileSync(filePath, 'utf8'), {identifier: filePath});
      modCache.set(filePath, m);
      return m;
    };
    for (const f of uiFiles) {
      const m = loadVmMod(f);
      if (m.status === 'unlinked') {
        await m.link(spec => loadVmMod(resolveStaticModulePath(f, spec)));
      }
    }
  }

  // 1. Store & binary catalog extraction tests
  const storeMod = await import(toNodeModuleUrl('/static/ui/store.js'));
  assert.equal(storeMod.formatResultantR(0.954, 2), '0.95', 'Bug #14: R=0.954 must never round to 1');
  assert.equal(storeMod.formatResultantR(0.999, 2), '1.00', 'Bug #14: R near 1 preserves 2 decimal places');
  assert.equal(storeMod.formatResultantR(NaN, 2), '—');

  const rSteps = storeMod.adaptiveRangeSteps([0, 1], false, 'resultant');
  assert.equal(rSteps.inputStep, 0.01);
  assert.equal(rSteps.digits, 2);
  assert.ok(rSteps.sliderStep <= 0.005);

  const buffer = buildSyntheticBinaryPayload();
  const parsed = storeMod.parseBinaryPayload(buffer);
  assert.equal(parsed.header.counts.segments, 2);
  assert.deepEqual(
    storeMod.activeCategoryKeys(parsed.header),
    ['config', 'scene', 'vr', 'fly', 'folder', 'sex', 'comment'],
  );

  const catalog = storeMod.extractSegmentCatalog(parsed.header, buffer, parsed.bodyOffset);
  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].animal, 'fly07@VR1');
  assert.equal(catalog[0].displayConfig, 'Bar Left (−30°)');
  assert.equal(catalog[0].sex, 'F');
  assert.equal(catalog[0].trial, 1);
  assert.equal(catalog[0].step, 1);
  assert.ok(Math.abs(catalog[0].orientationR - 0.954) < 1e-5);
  assert.equal(catalog[1].emptyRig, true);

  // 2. URL & Recipe state collection tests (including soloSegmentId, excludedSegmentIds, roisByFolderConfig)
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
  uiStore.segmentCatalog = catalog;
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
  assert.deepEqual(collected.ranges.time, [0, 180]);
  assert.equal(collected.soloSegment, 0);
  assert.equal(collected.soloSegmentId, 'runA.csv::1::1');
  assert.deepEqual(collected.excludedSegments, [1]);
  assert.deepEqual(collected.excludedSegmentIds, ['runB.csv::2::1']);

  const recipe = urlMod.buildViewRecipe(stateCtx, (v, d = 1) => Number(v).toFixed(d));
  assert.equal(recipe.schema, 'daari-deepa-view/v1');
  assert.ok(recipe.targetFrame.targetsByFolderTreatment['Session_02::Bar_Left'], 'roisByFolderConfig exported');
  assert.deepEqual(recipe.targetFrame.roiConflicts, ['Bar_Left']);

  // 3. Inspector normalization, Animals-mode schema alignment & unit scaling
  const inspectorMod = await import(toNodeModuleUrl('/static/ui/inspector_table.js'));
  const idMap = inspectorMod.buildSegmentIdLookup(catalog);
  assert.equal(idMap.get('runB.csv::2::1'), 1);

  const workerAnimalMetrics = inspectorMod.resolveAnimalRowMetrics({
    panelName: 'Bar Left (−30°)',
    trials: 10,
    duration: 120.0, // summed duration across 10 trials
    meanDuration: 12.0, // true mean duration
    r: 0.876,
  });
  assert.equal(workerAnimalMetrics.treatments, 'Bar Left (−30°)', 'Reads panelName from worker animalTable');
  assert.equal(workerAnimalMetrics.meanDuration, 12.0, 'Uses meanDuration instead of summed duration');
  assert.equal(workerAnimalMetrics.meanR, 0.876, 'Reads r from worker animalTable');

  // 4. Composite 2x2 Overview SVG test (collision-free clipPath IDs)
  const exportMod = await import(toNodeModuleUrl('/static/ui/report_export.js'));
  const quadSample = name => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><clipPath id="pane-clip-0"><rect width="800" height="450"/></clipPath></defs><g clip-path="url(#pane-clip-0)"><text>${name}</text></g></svg>`;
  const compositeSvg = exportMod.composeOverview2x2Svg([
    ['Paths', quadSample('P')],
    ['Occupancy', quadSample('O')],
    ['Flow', quadSample('F')],
    ['Polar', quadSample('R')],
  ]);
  assert.ok(compositeSvg.startsWith('<svg ') && compositeSvg.endsWith('</svg>'));
  for (const qIdx of [0, 1, 2, 3]) {
    assert.ok(compositeSvg.includes(`id="q${qIdx}-pane-clip-0"`), `Quadrant ${qIdx} clipPath id namespaced`);
    assert.ok(compositeSvg.includes(`url(#q${qIdx}-pane-clip-0)`), `Quadrant ${qIdx} clip-path url namespaced`);
  }
  assert.ok(!compositeSvg.includes('id="pane-clip-0"'), 'No un-namespaced duplicate clipPath IDs');

  // 5. CSS @layer + @container architecture & Phase 4 regression assertions
  const dashboardCss = fs.readFileSync(path.join(STATIC_DIR, 'dashboard.css'), 'utf8');
  assert.match(dashboardCss, /@layer\s+tokens,\s*base,\s*shell,\s*sidebar,\s*workspace,\s*overlays;/);

  const shellCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'shell.css'), 'utf8');
  assert.match(shellCss, /container-type:\s*inline-size/);
  assert.match(shellCss, /\.clean-mode\s+\.sidebar\s*\{\s*display:\s*none\s*!important;/s, 'Phase 4 #24 §2: .clean-mode .sidebar must beat @layer sidebar');
  assert.ok(!shellCss.includes('--z-Modal'), 'Phase 4 #24 §10: --z-modal case typo fixed');
  assert.match(shellCss, /@container\s+workspace\s*\(max-width:\s*1680px\)/, 'Phase 4 #24 §4: container query compacts wide open-sidebar rail');

  const overlaysCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'overlays.css'), 'utf8');
  assert.match(overlaysCss, /\.pinned-inspector\.is-minimized\s+\.pinned-inspector-metrics[\s\S]*display:\s*none/);

  // 6. app.js Phase 4 state & lifecycle checks
  const appJs = fs.readFileSync(path.join(STATIC_DIR, 'app.js'), 'utf8');
  assert.ok(appJs.includes('byId("coordinate-space").value = "arena"'), 'Phase 4 #24 §3: coordinate space resets on new dataset load');
  assert.ok(appJs.includes('skipUnpooledPolar'), 'Phase 4 #23 §6a: pooled Overview Polar quadrant guarded from background clobber');
  assert.ok(appJs.includes('polarRenderer.statistics = null') && appJs.includes('metricsRenderer.statistics = null'), 'Phase 4 #23 §6b: stale chart statistics cleared on invalidation');
  assert.ok(appJs.includes('svgRequestId'), 'Phase 4 #24 §6: pending SVG export compute queue wired');

  console.log('PASS: Track D Phase 4 static ESM link check, unit-scaled inspector/table, 2x2 composite SVG, @layer Clean mode, @container rail, and recipe/overview sync');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
