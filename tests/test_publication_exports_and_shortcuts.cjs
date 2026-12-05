'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'native_dashboard', 'static');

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

function resolveStaticModulePath(fromFile, spec) {
  if (spec.startsWith('/static/')) {
    return path.join(STATIC_DIR, spec.slice('/static/'.length));
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return path.resolve(path.dirname(fromFile), spec);
  }
  throw new Error(`Unsupported specifier "${spec}" in ${fromFile}`);
}

function makeFakeElement(tag = 'div') {
  const listeners = new Map();
  const children = [];
  const classSet = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    textContent: '',
    innerHTML: '',
    title: '',
    dataset: {},
    style: {
      cssText: '',
      setProperty() {},
      removeProperty() {},
    },
    classList: {
      add: (...names) => names.forEach(n => n && classSet.add(n)),
      remove: (...names) => names.forEach(n => classSet.delete(n)),
      toggle: (n, force) => {
        const next = force !== undefined ? Boolean(force) : !classSet.has(n);
        if (next) classSet.add(n); else classSet.delete(n);
        return next;
      },
      contains: n => classSet.has(n),
    },
    setAttribute(k, v) { this[k] = String(v); },
    getAttribute(k) { return this[k] ?? null; },
    appendChild(child) { children.push(child); return child; },
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    remove() {},
    focus() {},
    blur() {},
    click() { this.dispatchEvent({type: 'click', target: this, preventDefault() {}}); },
    scrollIntoView() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600}),
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    dispatchEvent(event) {
      const arr = listeners.get(event.type) || [];
      for (const fn of arr) fn(event);
      return true;
    },
    get children() { return children; },
  };
  Object.defineProperty(el, 'className', {
    get: () => [...classSet].join(' '),
    set: v => {
      classSet.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(t => classSet.add(t));
    },
  });
  return el;
}

async function main() {
  // 1. V8 SourceTextModule link check across app.js & ui/*.js
  if (typeof vm.SourceTextModule === 'function') {
    const modCache = new Map();
    const loadVmMod = filePath => {
      if (modCache.has(filePath)) return modCache.get(filePath);
      const m = new vm.SourceTextModule(fs.readFileSync(filePath, 'utf8'), {identifier: filePath});
      modCache.set(filePath, m);
      return m;
    };
    const appMod = loadVmMod(path.join(STATIC_DIR, 'app.js'));
    await appMod.link((spec, refMod) => loadVmMod(resolveStaticModulePath(refMod.identifier, spec)));
    assert.equal(appMod.status, 'linked');
  }

  // 2. HTML shell defaults, presets, clipboard button & complete '?' modal check
  const indexHtml = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, /id="fig-panel-width"[^>]*value="1120"/, 'Default spatial export width is 1120');
  assert.match(indexHtml, /id="fig-panel-height"[^>]*value="1040"/, 'Default spatial export height is 1040');
  assert.match(indexHtml, /id="trajectory-width"[^>]*value="1\.35"/, 'Journal preset default width 1.35');
  assert.match(indexHtml, /id="trajectory-opacity"[^>]*value="0\.56"/, 'Journal preset default opacity 0.56');
  assert.match(indexHtml, /id="figure-preset"/, 'Figure style preset select present');
  assert.match(indexHtml, /data-sync-select="figure-preset"/, 'Quick preset pills synced in Path style and Style & Recipe tab');
  assert.match(indexHtml, /id="copy-plot-button"/, 'Copy PNG button present in top rail');

  const shortcutsModalIdx = indexHtml.indexOf('id="shortcuts-modal"');
  assert.ok(shortcutsModalIdx > 0, 'Shortcuts modal exists');
  const shortcutsHtml = indexHtml.slice(shortcutsModalIdx);
  for (const token of ['⌘K', '/', '1', '7', '⌥1', '⌥6', '+', '−', '0', 'R', 'L', 'G', 'B', 'U', 'C', 'O', 'M', 'F', 'Space', ',', '.', '[', ']', 'P', 'S', 'Esc']) {
    assert.ok(shortcutsHtml.includes(token), `Shortcuts modal documents "${token}"`);
  }

  // 3. Aspect-aware 300-DPI sizing, presets & snapshot export tests
  const exportMod = await import(toNodeModuleUrl('/static/ui/report_export.js'));

  assert.deepEqual(exportMod.FIGURE_PRESET_ORDER, ['journal', 'talk', 'dense']);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.journal.width, 1.35);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.journal.opacity, 0.56);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.talk.width, 2.15);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.talk.opacity, 0.74);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.dense.width, 0.85);
  assert.equal(exportMod.FIGURE_STYLE_PRESETS.dense.opacity, 0.34);
  assert.equal(exportMod.resolveFigurePresetKey(1.35, 0.56), 'journal');
  assert.equal(exportMod.resolveFigurePresetKey(2.15, 0.74), 'talk');
  assert.equal(exportMod.resolveFigurePresetKey(0.85, 0.34), 'dense');
  assert.equal(exportMod.resolveFigurePresetKey(2.9, 0.2), 'custom');

  const defaultNum = (id, fb) => (id === 'fig-panel-width' ? 1120 : (id === 'fig-panel-height' ? 1040 : fb));
  const g1 = exportMod.talkGrid({panelCount: 1}, defaultNum, () => 2, false);
  assert.equal(g1.columns, 1);
  assert.equal(g1.pixelWidth, 1240);
  assert.equal(g1.pixelHeight, 1160);

  const g2 = exportMod.talkGrid({panelCount: 2}, defaultNum, () => 2, false);
  assert.equal(g2.columns, 2);
  assert.equal(g2.pixelWidth, 2200);
  assert.equal(g2.pixelHeight, 1140);

  const g3 = exportMod.talkGrid({panelCount: 3}, defaultNum, () => 2, false);
  assert.equal(g3.columns, 3);
  assert.equal(g3.pixelWidth, 3000);
  assert.equal(g3.pixelHeight, 1080);

  const g4 = exportMod.talkGrid({panelCount: 4}, defaultNum, () => 2, false);
  assert.equal(g4.columns, 2);
  assert.equal(g4.rows, 2);
  assert.equal(g4.pixelWidth, 2200);
  assert.equal(g4.pixelHeight, 2120);

  const g9 = exportMod.talkGrid({panelCount: 9}, defaultNum, () => 2, false);
  assert.equal(g9.columns, 3);
  assert.equal(g9.rows, 3);
  assert.equal(g9.pixelWidth, 3000);
  assert.equal(g9.pixelHeight, 2940);

  // Custom user override is respected
  const customNum = id => (id === 'fig-panel-width' ? 1000 : 950);
  const gCustom = exportMod.talkGrid({panelCount: 2}, customNum, () => 2, false);
  assert.equal(gCustom.pixelWidth, 2000);
  assert.equal(gCustom.pixelHeight, 950);

  // Chart 300-DPI layout at pixelRatio = 2.5
  const c2x2 = exportMod.chartExportLayout(defaultNum, 700, null, 4);
  assert.equal(c2x2.pixelRatio, 2.5);
  assert.equal(c2x2.stageWidth, 1024);
  assert.equal(c2x2.stageHeight, 728);
  assert.equal(c2x2.pixelWidth, 2560);
  assert.equal(c2x2.pixelHeight, 1820);

  const cHist = exportMod.chartExportLayout(defaultNum, 430, null, 1);
  assert.equal(cHist.pixelRatio, 2.5);
  assert.equal(cHist.stageWidth, 720);
  assert.equal(cHist.stageHeight, 288);
  assert.equal(cHist.pixelWidth, 1800);
  assert.equal(cHist.pixelHeight, 720);

  const cPolar = exportMod.chartExportLayout(defaultNum, 700, {panelCount: 2}, null);
  assert.equal(cPolar.pixelRatio, 2.5);
  assert.equal(cPolar.pixelWidth, 2200);
  assert.equal(cPolar.pixelHeight, 1240);

  // snapshotSpatialRenderer passes { exportScale: 2.5, exportMode: true }
  let capturedSnapArgs = null;
  let redrawnAfterSnap = false;
  const mockSpatialRenderer = {
    data: {columns: 1, panelCount: 2},
    width: 600,
    height: 500,
    exportMode: false,
    snapshotDataUrl(w, h, exportScaleOpts) {
      capturedSnapArgs = {w, h, opts: exportScaleOpts, colsDuring: this.data.columns, exportModeDuring: this.exportMode};
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    },
    draw() { redrawnAfterSnap = true; },
  };
  const snapUrl = exportMod.snapshotSpatialRenderer(mockSpatialRenderer, {panelCount: 2}, defaultNum, () => 2);
  assert.ok(snapUrl.startsWith('data:image/png;base64,'));
  assert.deepEqual(capturedSnapArgs, {
    w: Math.round(2200 / 2.5),
    h: Math.round(1140 / 2.5),
    opts: {exportScale: 2.5, exportMode: true},
    colsDuring: 2,
    exportModeDuring: true,
  });
  assert.equal(mockSpatialRenderer.data.columns, 1, 'Restores panel columns');
  assert.equal(mockSpatialRenderer.exportMode, false, 'Restores exportMode');
  assert.equal(redrawnAfterSnap, true);

  // snapshotChart strips toolbox + slider dataZoom and renders at pixelRatio 2.5
  const prevDoc = globalThis.document;
  const prevEcharts = globalThis.echarts;
  let capturedChartOption = null;
  let capturedDataUrlOpts = null;
  globalThis.document = {
    createElement: tag => makeFakeElement(tag),
    body: makeFakeElement('body'),
  };
  globalThis.echarts = {
    init() {
      return {
        setOption(opt) { capturedChartOption = opt; },
        getDataURL(opts) {
          capturedDataUrlOpts = opts;
          return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        },
        dispose() {},
      };
    },
  };
  try {
    const mockChartRenderer = {
      host: makeFakeElement('div'),
      data: {columns: 2},
      exportMode: false,
      cleanMode: false,
      option() {
        return {
          toolbox: {show: true},
          dataZoom: [{type: 'inside'}, {type: 'slider', id: 'y-slider-0'}],
          series: [{type: 'scatter', progressive: 400}],
        };
      },
    };
    const chartPng = exportMod.snapshotChart(mockChartRenderer, defaultNum, () => 2, 700, null, 4);
    assert.ok(chartPng.startsWith('data:image/png;base64,'));
    assert.equal(capturedDataUrlOpts.pixelRatio, 2.5);
    assert.deepEqual(capturedChartOption.toolbox, {show: false}, 'Strips toolbox icons in export');
    assert.equal(capturedChartOption.dataZoom.length, 1, 'Strips slider scrollbar in export');
    assert.equal(capturedChartOption.dataZoom[0].type, 'inside');
    assert.equal(mockChartRenderer.exportMode, false);
    assert.equal(mockChartRenderer.cleanMode, false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.echarts = prevEcharts;
  }

  // 4. Clipboard PNG copy & graceful download fallback
  const samplePngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  let clipboardItemsWritten = null;
  class FakeClipboardItem {
    constructor(items) { this.items = items; }
  }
  const clipOk = await exportMod.writePngDataUrlToClipboard(samplePngUrl, 'fallback.png', {
    ClipboardItemCtor: FakeClipboardItem,
    navigatorObj: {
      clipboard: {
        async write(items) { clipboardItemsWritten = items; },
      },
    },
    downloadFn: () => { throw new Error('Should not fallback when clipboard succeeds'); },
  });
  assert.equal(clipOk.mode, 'clipboard');
  assert.equal(clipboardItemsWritten.length, 1);
  assert.ok(clipboardItemsWritten[0].items['image/png'] instanceof Blob);

  let fallbackSaved = null;
  const clipFallback = await exportMod.writePngDataUrlToClipboard(samplePngUrl, 'daarideepa-paths.png', {
    ClipboardItemCtor: FakeClipboardItem,
    navigatorObj: {
      clipboard: {
        async write() { throw new Error('NotAllowedError'); },
      },
    },
    downloadFn: (blob, name) => { fallbackSaved = {size: blob.size, name}; },
  });
  assert.equal(clipFallback.mode, 'download-fallback');
  assert.equal(fallbackSaved.name, 'daarideepa-paths.png');
  assert.ok(fallbackSaved.size > 20);

  // 5. Composite 2×2 Overview SVG `a/b/c/d` tags + aspect-aware sizing
  const squareSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 620 580"><defs><clipPath id="c0"><rect width="620" height="580"/></clipPath></defs><g clip-path="url(#c0)"><circle cx="100" cy="100" r="20"/></g></svg>`;
  const overviewSvg = exportMod.composeOverview2x2Svg([
    ['Paths · Trajectory field', squareSvg],
    ['Occupancy · Spatial density', squareSvg],
    ['Flow · Local direction field', squareSvg],
    ['Polar · Trial resultants', squareSvg],
  ]);
  for (const tag of ['>a</text>', '>b</text>', '>c</text>', '>d</text>']) {
    assert.ok(overviewSvg.includes(tag), `Overview 2x2 SVG contains quadrant tag ${tag}`);
  }

  // 6. Journal-Grade Offline HTML Report generation & inline VM execution
  const captionMeta = {
    splitLabel: 'Treatment',
    panelSummary: 'Bar Left (−30°), Bar Right (+30°)',
    visibleSegments: 40,
    totalSegments: 40,
    visibleAnimals: 8,
    visibleRows: 12000,
    sourceRows: 12000,
    coordLabel: 'Arena ground plane X/Z',
    coordShort: 'Arena X/Z',
    unitText: '1 data unit = 1 cm',
    statsUnitLabel: 'trial segment',
    lineWidth: 1.35,
    lineOpacity: 0.56,
    trialFractionPct: 100,
    heatMetric: 'Seconds',
    heatScale: 'linear',
    angleSourceLabel: 'body orientation',
    roiNullPct: 50,
  };
  const figSpecs = [
    ['paths', 'Paths', 'Trajectory field'],
    ['occupancy', 'Occupancy', 'Spatial occupancy'],
    ['flow', 'Flow', 'Local direction field'],
    ['polar', 'Polar', 'Polar direction'],
    ['targets', 'Targets', 'Target outcomes'],
    ['heading', 'Heading', 'Heading over local time'],
    ['metrics', 'Metrics', 'Trial metrics'],
    ['diagnostics', 'Diagnostics', 'Load-time diagnostics'],
  ].map(([kind, shortToc, title], i) => ({
    id: `sec-fig-${i + 1}`,
    number: i + 1,
    kind,
    tocLabel: `Fig ${i + 1} · ${shortToc}`,
    title,
    image: samplePngUrl,
    filename: `fig-${i + 1}.png`,
    caption: exportMod.buildScientificCaption({kind}, captionMeta),
  }));

  const reportHtml = exportMod.buildOfflineReportHtml({
    titlePattern: 'daarideepa:demo',
    exportedIso: '2026-12-05 14:00:00 UTC',
    logoUrl: samplePngUrl,
    meta: captionMeta,
    overviewPlate: {
      id: 'sec-overview',
      kind: 'overview',
      title: 'Linked 2×2 spatial overview',
      image: samplePngUrl,
      filename: 'overview-2x2.png',
      caption: exportMod.buildScientificCaption({kind: 'overview'}, captionMeta),
    },
    figures: figSpecs,
    flowSnapshot: {
      nx: 2, nz: 2, x0: -10, z0: -10, bin: 10,
      panelCount: 2, panelNames: ['Left', 'Right'], panelCounts: [20, 20],
      bounds: {xmin: -10, xmax: 10, zmin: -10, zmax: 10},
      angle: [15, -20, 30, 0, -15, 25, 10, -5],
      strength: [0.8, 0.7, 0.6, 0.5, 0.85, 0.7, 0.6, 0.4],
      abundance: [12, 8, 5, 3, 14, 9, 4, 2],
    },
    unitScale: 1,
    unitName: 'cm',
    choiceHtml: '<div class="choice-summary-grid"><article class="statistics-card"><h3>Left</h3></article></div>',
    windowsHtml: '',
    statisticsHtml: '<div class="statistics-grid"><article class="statistics-card"><h3>Distance</h3></article></div>',
    trialRows: [
      {animal: 'fly1@VR1', displayConfig: 'Bar Left', sex: 'F', replicate: 1, trial: 1, step: 0, duration: 12.4, distance: 45.2, displacement: 30.1, medianSpeed: 3.6, tortuosity: 1.32, orientationR: 0.91},
      {animal: 'fly2@VR2', displayConfig: 'Bar Right', sex: 'M', replicate: 2, trial: 2, step: 0, duration: 18.0, distance: 68.0, displacement: 52.4, medianSpeed: 4.1, tortuosity: 1.18, orientationR: 0.84},
    ],
    animalRows: [
      {animal: 'fly1@VR1', panelName: 'Bar Left', sex: 'F', trials: 1, meanDuration: 12.4, distance: 45.2, displacement: 30.1, medianSpeed: 3.6, tortuosity: 1.32, r: 0.91},
      {animal: 'fly2@VR2', panelName: 'Bar Right', sex: 'M', trials: 1, meanDuration: 18.0, distance: 68.0, displacement: 52.4, medianSpeed: 4.1, tortuosity: 1.18, r: 0.84},
    ],
    embeddedRecipeJson: JSON.stringify({schema: 'daari-deepa-view/v1', source: 'daarideepa:demo'}),
    analyticalTablesJson: JSON.stringify({choice: [], statistics: null}),
  });

  for (const expectedLink of [
    'Summary', 'Overview 2×2', 'Fig 1 · Paths', 'Fig 2 · Occupancy', 'Fig 3 · Flow',
    'Fig 4 · Polar', 'Fig 5 · Targets', 'Fig 6 · Heading', 'Fig 7 · Metrics',
    'Fig 8 · Diagnostics', 'Statistics', 'Trial Table', 'Methods &amp; Recipe',
  ]) {
    assert.ok(reportHtml.includes(`>${expectedLink}</a>`), `Offline report TOC has "${expectedLink}"`);
  }
  assert.ok(reportHtml.includes('Download PNG'), 'Every figure plate includes inline Download PNG');
  assert.ok(reportHtml.includes('Reset Zoom'), 'Every figure plate includes inline Reset Zoom');
  assert.ok(reportHtml.includes('id="flow-live"'), 'Includes live vector flow canvas');
  assert.ok(reportHtml.includes('@media print'), 'Includes print stylesheet');
  assert.ok(reportHtml.includes('Kruskal–Wallis') && reportHtml.includes('Holm-adjusted'), 'Scientific captions include statistical notes');

  // Parse and execute the offline report's inline <script> in a sandboxed VM to verify 0 syntax/runtime errors!
  const inlineScripts = [...reportHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.equal(inlineScripts.length, 1, 'Single clean inline controller script in offline HTML');
  const scriptCompiled = new vm.Script(inlineScripts[0], {filename: 'offline-report-inline.js'});

  const theadRowEl = makeFakeElement('tr');
  const tbodyEl = makeFakeElement('tbody');
  const searchEl = makeFakeElement('input');
  const countEl = makeFakeElement('small');
  const recipePreEl = makeFakeElement('pre');
  const flowCanvasEl = Object.assign(makeFakeElement('canvas'), {
    width: 0,
    height: 0,
    getContext: () => ({
      setTransform() {}, fillRect() {}, strokeRect() {}, fillText() {},
      measureText: t => ({width: String(t).length * 6}),
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    }),
  });
  const byOfflineId = {
    'view-recipe': {textContent: JSON.stringify({schema: 'daari-deepa-view/v1'})},
    'offline-recipe-pre': recipePreEl,
    'copy-offline-recipe': makeFakeElement('button'),
    'report-table-dataset': {textContent: reportHtml.match(/id="report-table-dataset">([\s\S]*?)<\/script>/)[1]},
    'offline-thead-row': theadRowEl,
    'offline-tbody': tbodyEl,
    'offline-table-search': searchEl,
    'offline-table-count': countEl,
    'offline-table-csv': makeFakeElement('button'),
    'flow-live': flowCanvasEl,
    'flow-toggle-btn': makeFakeElement('button'),
  };
  const sandbox = {
    window: {
      devicePixelRatio: 2,
      matchMedia: () => ({matches: true}), // reduced motion in VM so RAF does not loop forever
    },
    document: {
      getElementById: id => byOfflineId[id] || null,
      querySelectorAll: sel => {
        if (sel === '[data-table-mode]') return [];
        if (sel === '.figure-plate' || sel === '.report-nav a' || sel === 'header[id], section[id]') return [];
        return [];
      },
      createElement: tag => makeFakeElement(tag),
      body: makeFakeElement('body'),
    },
    requestAnimationFrame: () => 1,
    URL: {createObjectURL: () => 'blob:mock', revokeObjectURL() {}},
    Blob,
    JSON, Math, Number, String, Array, Map, Set, Object,
  };
  scriptCompiled.runInNewContext(sandbox);
  assert.equal(tbodyEl.children.length, 2, 'Offline table rendered 2 trial rows');
  assert.ok(flowCanvasEl.width > 1000, 'Offline #flow-live scaled by devicePixelRatio');

  // Test live search & column sort inside offline HTML report!
  searchEl.value = 'fly2';
  searchEl.dispatchEvent({type: 'input'});
  assert.equal(tbodyEl.children.length, 1, 'Offline table search filters rows live');
  searchEl.value = '';
  searchEl.dispatchEvent({type: 'input'});
  // Click Distance column header to sort descending
  const distTh = theadRowEl.children.find(th => th.dataset.sortKey === 'distance');
  assert.ok(distTh, 'Distance sortable header exists');
  distTh.dispatchEvent({type: 'click'});
  assert.ok(tbodyEl.children[0].innerHTML.includes('68.0'), 'Offline table column sort reorders rows');

  // 7. Playback ±2% stepping (',' and '.') & Command Palette actions
  const playbackMod = await import(toNodeModuleUrl('/static/ui/playback.js'));
  const pbDom = {
    'playback-scope': Object.assign(makeFakeElement('select'), {value: 'all'}),
    'playback-cap': Object.assign(makeFakeElement('select'), {value: '95'}),
    'playback-trial': makeFakeElement('select'),
    'trial-prev': makeFakeElement('button'),
    'trial-next': makeFakeElement('button'),
    'play-button': makeFakeElement('button'),
    'time-scrubber': Object.assign(makeFakeElement('input'), {min: 0, max: 100, value: 50, disabled: false}),
    'time-output': makeFakeElement('output'),
  };
  let lastSetTime = null;
  const pb = playbackMod.createPlaybackController({
    byId: id => pbDom[id] || null,
    getDatasetHeader: () => ({playbackMax: 100, playbackQuantiles: {p95: 100}}),
    trajectoryRenderer: {
      setSequentialAccumulate() {},
      setPlaybackSegment() {},
      setTime(t) { lastSetTime = t; },
    },
    formatNumber: (v, d = 1) => Number(v).toFixed(d),
    numberValue: (id, fb = 0) => Number(pbDom[id]?.value ?? fb),
    persistState() {},
    scheduleCompute() {},
  });
  // First step starts from full span (100) and steps -2% -> 98s, then +2% -> 100s
  assert.equal(pb.stepPlaybackByFraction(-0.02), true);
  assert.ok(Math.abs(lastSetTime - 98) < 1e-6, `Expected 98s after -2% step, got ${lastSetTime}`);
  assert.equal(pb.stepPlaybackByFraction(-0.02), true);
  assert.ok(Math.abs(lastSetTime - 96) < 1e-6, `Expected 96s after second -2% step, got ${lastSetTime}`);
  assert.equal(pb.stepPlaybackByFraction(0.02), true);
  assert.ok(Math.abs(lastSetTime - 98) < 1e-6, `Expected 98s after +2% step, got ${lastSetTime}`);

  // 8. Clean Mode CSS, 140ms transitions & app.js shortcut wiring checks
  const shellCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'shell.css'), 'utf8');
  for (const hiddenSel of [
    '.clean-mode .sidebar',
    '.clean-mode .primary-toolbar',
    '.clean-mode #active-filter-bar',
    '.clean-mode .scroll-escape-pill',
    '.clean-mode #pinned-inspector',
  ]) {
    assert.ok(shellCss.includes(hiddenSel), `shell.css hides ${hiddenSel} in clean-mode`);
  }
  assert.match(shellCss, /\.clean-mode\s+#download-plot-button[\s\S]*display:\s*inline-flex\s*!important/, 'Clean mode keeps subtle PNG button');
  assert.match(shellCss, /background:\s*#ffffff\s*!important/, 'Clean mode uses crisp #ffffff sheet');

  const tokensCss = fs.readFileSync(path.join(STATIC_DIR, 'css', 'tokens.css'), 'utf8');
  assert.match(tokensCss, /--dur-ui:\s*140ms/, 'Defines 140ms UI transition token');

  const appJs = fs.readFileSync(path.join(STATIC_DIR, 'app.js'), 'utf8');
  for (const hook of [
    'redrawCharts(',
    'zoomActiveSpatial(',
    'panActiveSpatial(',
    'cycleFigurePreset(',
    'toggleSpatialGrid(',
    'toggleTargetRings(',
    'toggleStatsUnit(',
    'copyActivePlot(',
    'renderer.zoomBy(',
    'renderer.panByFraction(',
    'renderer.animateToView(',
    'hasActivePrimaryWork(',
    'armDeferredOnComplete',
    'control.id === "coordinate-space"',
  ]) {
    assert.ok(appJs.includes(hook), `app.js wires ${hook}`);
  }

  console.log('PASS: Wave-6 aspect-aware 300-DPI exports, style presets, clipboard PNG, Clean mode, shortcuts, and journal HTML report verified');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
