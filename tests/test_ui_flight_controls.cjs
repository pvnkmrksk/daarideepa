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

function makeFakeElement(tag = 'div', props = {}) {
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
    querySelector(sel) {
      if (sel === '.summary-table-card') return this._cardEl || null;
      if (sel === '#summary-table-count') return this._countEl || null;
      if (sel === '#summary-thead-row') return this._theadRowEl || null;
      if (sel === '#summary-tbody') return this._tbodyEl || null;
      if (sel === '#summary-mode-pills') return this._modePillsEl || null;
      if (sel === '#summary-table-search') return this._searchEl || null;
      if (sel === '#summary-export-csv') return this._exportCsvEl || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.cmdk-item') return children.filter(c => c.classList?.contains('cmdk-item'));
      if (sel === '#summary-mode-pills button[data-mode]') return this._modeButtons || [];
      return [];
    },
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
  return Object.assign(el, props);
}

async function main() {
  // 1. Static ES module link check across app.js and ui/*.js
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

  // 2. HTML structure & defaults for Wave-7 Flight & Motivation card
  const indexHtml = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8');
  for (const requiredId of [
    'flight-controls',
    'flight-variance-threshold',
    'flight-sample-mode',
    'flight-help',
    'flight-only',
    'minimum-flight-percent',
    'max-trial-flight-stops',
    'max-run-flight-stops',
    'max-bout-stops',
    'max-run-stopped-trials',
    'flight-gap-fill-ms',
    'flight-min-bout-ms',
    'flight-debounce-badge',
  ]) {
    assert.match(indexHtml, new RegExp(`id="${requiredId}"`), `index.html contains #${requiredId}`);
  }
  assert.match(indexHtml, /id="flight-variance-threshold"[^>]*placeholder="0\.01 \(auto\)"/);
  assert.match(indexHtml, /id="flight-gap-fill-ms"[^>]*value="250"/);
  assert.match(indexHtml, /id="flight-min-bout-ms"[^>]*value="300"/);
  assert.match(indexHtml, /<option value="dim" selected>Dim on paths \(default\)<\/option>/);
  assert.match(indexHtml, /<option value="mask">Remove non-flying sections<\/option>/);
  assert.match(indexHtml, /<option value="full">Keep full colour<\/option>/);

  // Verify app.js hooks immediate full data updates without gating stop/bout/mask on #flight-only
  const appJs = fs.readFileSync(path.join(STATIC_DIR, 'app.js'), 'utf8');
  assert.ok(appJs.includes('datasetHeader?.flightStats || datasetHeader?.flight'), 'Reads header.flightStats || header.flight for WBA hints');
  assert.ok(appJs.includes('FLIGHT_INTEGER_GATE_IDS'), 'Sanitizes and triggers full scope on all integer motivation gates');
  assert.ok(appJs.includes('FLIGHT_DEBOUNCE_IDS'), 'Triggers full scope on dilate/erode debounce ms inputs');

  // 3. URL & Recipe persistence roundtrip for all Wave-7 keys
  const storeMod = await import(toNodeModuleUrl('/static/ui/store.js'));
  const urlMod = await import(toNodeModuleUrl('/static/ui/url_recipe.js'));

  const makeFlightDom = overrides => {
    const base = {
      'coordinate-space': {value: 'arena'},
      'exclude-empty-rigs': {checked: true},
      'min-steering-var': {value: '0'},
      'group-by': {value: 'config'},
      'color-by': {value: 'categorical'},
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
      'stats-unit': {value: 'trial'},
      'polar-r-min': {value: '0'},
      'polar-r-max': {value: '1'},
      'polar-valid-min': {value: '0'},
      'polar-mode': {value: 'vectors'},
      'roi-reach': {value: '3'},
      'roi-null-probability': {value: '0.5'},
      'roi-entered': {checked: false},
      'roi-trim': {checked: false},
      'flight-only': {disabled: false, checked: false},
      'minimum-flight-percent': {disabled: false, value: '80'},
      'flight-variance-threshold': {disabled: false, value: ''},
      'flight-sample-mode': {disabled: false, value: 'dim'},
      'flight-gap-fill-ms': {disabled: false, value: '250'},
      'flight-min-bout-ms': {disabled: false, value: '300'},
      'max-trial-flight-stops': {disabled: false, value: ''},
      'max-run-flight-stops': {disabled: false, value: ''},
      'max-bout-stops': {disabled: false, value: ''},
      'max-run-stopped-trials': {disabled: false, value: ''},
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
      'unit-scale': {value: '1'},
      'unit-name': {value: 'm'},
      'fig-panel-width': {value: '1120'},
      'fig-panel-height': {value: '1040'},
      'plot-host-height': {value: 'auto'},
      'figure-preset': {value: 'journal'},
      'trajectory-width': {value: '1.35'},
      'trajectory-opacity': {value: '0.56'},
      'heat-metric': {value: 'time'},
      'heat-scale': {value: 'linear'},
      'heat-range-mode': {value: 'percentile'},
      'heat-cmin': {value: '0'},
      'heat-cmax': {value: '99'},
      'flow-metric': {value: 'count'},
      'flow-range-mode': {value: 'percentile'},
      'flow-cmin': {value: '0'},
      'flow-cmax': {value: '99'},
      'particle-rate': {value: '1'},
      'trail-length': {value: '1'},
      'flow-speed': {value: '1'},
      'flow-variability': {value: '1'},
      'flow-color-mode': {value: 'direction'},
      'flow-velocity-mode': {value: 'illustrative'},
      'transition-outcome': {value: 'crossed'},
      'transition-display': {value: 'fraction'},
      'transition-support': {value: '5'},
      'transition-path-width': {value: '1.4'},
      'transition-path-opacity': {value: '0.42'},
      'trial-fraction': {value: '100'},
    };
    for (const [k, v] of Object.entries(overrides || {})) {
      base[k] = {...(base[k] || {}), ...v};
    }
    return base;
  };

  const flightHeader = {
    pattern: '/Volumes/Mock/Nick/Milkyway/0122',
    flight: {recorded: true, variance: true},
    flightStats: {varianceMedian: 0.042, varianceP90: 0.185, defaultThreshold: 0.01},
    categories: {
      config: ['MilkyWay_North', 'MilkyWay_South'],
      animal: ['moth1@VR1', 'moth2@VR2'],
    },
    ranges: {
      trial: [1, 20], step: [0, 1], replicate: [1, 20], time: [0, 120],
      resultant: [0, 1], peakSpeed: [0, 10], displacement: [0, 80], distance: [0, 200],
    },
  };

  const makeCtx = dom => {
    const byId = id => dom[id] || {value: '', checked: false, disabled: false};
    const numberValue = (id, fb = 0) => {
      const raw = dom[id]?.value;
      if (raw === '' || raw == null) return fb;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fb;
    };
    const optionalNumber = id => {
      const raw = dom[id]?.value;
      if (raw === '' || raw == null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    const rangeValue = (minId, maxId, fb) => [numberValue(minId, fb[0]), numberValue(maxId, fb[1])];
    return {
      byId,
      datasetHeader: flightHeader,
      sourceInput: {value: flightHeader.pattern},
      sharedView: {xmin: -20, xmax: 20, zmin: -20, zmax: 20},
      liveMode: false,
      selectedCodes: () => [0, 1],
      rangeValue,
      numberValue,
      optionalNumber,
      dimNonFlyingEnabled: () => (dom['flight-sample-mode']?.value || 'dim') === 'dim',
      mirrorRules: [],
      mirrorAxis: 'x',
      mirrorCoordinate: 0,
      mirrorGroupKey: () => 'config',
      rings: [{x: 0, z: 0, r: 3}],
      displayNames: {},
      observationWindows: () => [],
      currentLens: 'trajectory',
      currentView: 'trajectory',
      panelOrders: {},
      sampleSeed: 0,
      uiStore: storeMod.createUiStore(),
      saveMirrorPreferences() {},
    };
  };

  // 3a. Default UI state
  const defaultDom = makeFlightDom();
  const defaultState = urlMod.collectAnalysisState(makeCtx(defaultDom));
  assert.equal(defaultState.flightOnly, false);
  assert.equal(defaultState.minimumFlightPercent, 80);
  assert.equal(defaultState.flightVarianceThreshold, null);
  assert.equal(defaultState.flightGapFillMs, 250);
  assert.equal(defaultState.flightMinBoutMs, 300);
  assert.equal(defaultState.flightSampleMode, 'dim');
  assert.equal(defaultState.dimNonFlying, true);
  assert.equal(defaultState.maxTrialFlightStops, null);
  assert.equal(defaultState.maxRunFlightStops, null);
  assert.equal(defaultState.maxBoutStops, null);
  assert.equal(defaultState.maxRunStoppedTrials, null);

  // 3b. Active motivation + morphology + mask roundtrip via URL and Recipe
  const activeDom = makeFlightDom({
    'flight-only': {checked: true},
    'minimum-flight-percent': {value: '85'},
    'flight-variance-threshold': {value: '0.005'},
    'flight-sample-mode': {value: 'mask'},
    'flight-gap-fill-ms': {value: '0'},
    'flight-min-bout-ms': {value: '450'},
    'max-trial-flight-stops': {value: '0'},
    'max-run-flight-stops': {value: '5'},
    'max-bout-stops': {value: '1'},
    'max-run-stopped-trials': {value: '2'},
  });
  const activeCtx = makeCtx(activeDom);
  const activeState = urlMod.collectAnalysisState(activeCtx);
  assert.equal(activeState.flightOnly, true);
  assert.equal(activeState.minimumFlightPercent, 85);
  assert.equal(activeState.flightVarianceThreshold, 0.005);
  assert.equal(activeState.flightSampleMode, 'mask');
  assert.equal(activeState.dimNonFlying, false, 'Mask mode disables dimNonFlying overlay badge');
  assert.equal(activeState.flightGapFillMs, 0, 'Explicit 0 ms gap-fill preserved (never coerced to 250)');
  assert.equal(activeState.flightMinBoutMs, 450);
  assert.equal(activeState.maxTrialFlightStops, 0, 'Explicit 0 stops/trial preserved as integer 0');
  assert.equal(activeState.maxRunFlightStops, 5);
  assert.equal(activeState.maxBoutStops, 1);
  assert.equal(activeState.maxRunStoppedTrials, 2);

  const prevLocation = globalThis.location;
  const prevHistory = globalThis.history;
  let replacedUrl = null;
  globalThis.location = {href: 'http://127.0.0.1:8060/?source=test'};
  globalThis.history = {replaceState: (_s, _t, u) => { replacedUrl = new URL(String(u)); }};
  try {
    urlMod.persistUrlState(activeCtx, activeState);
    assert.ok(replacedUrl, 'persistUrlState updated browser URL');
    const qualityFromUrl = JSON.parse(replacedUrl.searchParams.get('quality'));
    assert.equal(qualityFromUrl.flightGapFillMs, 0);
    assert.equal(qualityFromUrl.flightMinBoutMs, 450);
    assert.equal(qualityFromUrl.maxTrialFlightStops, 0);
    assert.equal(qualityFromUrl.maxRunFlightStops, 5);
    assert.equal(qualityFromUrl.maxBoutStops, 1);
    assert.equal(qualityFromUrl.maxRunStoppedTrials, 2);
    assert.equal(qualityFromUrl.flightSampleMode, 'mask');

    // Restore into a fresh DOM from URL search string
    const restoredDom = makeFlightDom();
    urlMod.restoreStateFromUrl(id => restoredDom[id], replacedUrl.search);
    assert.equal(restoredDom['flight-only'].checked, true);
    assert.equal(String(restoredDom['minimum-flight-percent'].value), '85');
    assert.equal(String(restoredDom['flight-variance-threshold'].value), '0.005');
    assert.equal(restoredDom['flight-sample-mode'].value, 'mask');
    assert.equal(String(restoredDom['flight-gap-fill-ms'].value), '0');
    assert.equal(String(restoredDom['flight-min-bout-ms'].value), '450');
    assert.equal(restoredDom['max-trial-flight-stops'].value, '0');
    assert.equal(restoredDom['max-run-flight-stops'].value, '5');
    assert.equal(restoredDom['max-bout-stops'].value, '1');
    assert.equal(restoredDom['max-run-stopped-trials'].value, '2');

    // Build daari-deepa-view/v1 recipe and restore into another fresh DOM
    const recipe = urlMod.buildViewRecipe(activeCtx, (v, d = 1) => Number(v).toFixed(d));
    assert.equal(recipe.state.maxTrialFlightStops, 0);
    assert.equal(recipe.state.maxRunFlightStops, 5);
    assert.equal(recipe.state.maxBoutStops, 1);
    assert.equal(recipe.state.maxRunStoppedTrials, 2);
    assert.equal(recipe.state.flightSampleMode, 'mask');
    assert.equal(recipe.state.flightGapFillMs, 0);
    assert.equal(recipe.state.flightMinBoutMs, 450);

    const recipeDom = makeFlightDom();
    urlMod.applyFlightStateControls(id => recipeDom[id], recipe.state);
    assert.equal(recipeDom['max-trial-flight-stops'].value, '0');
    assert.equal(recipeDom['flight-sample-mode'].value, 'mask');
    assert.equal(String(recipeDom['flight-gap-fill-ms'].value), '0');
    assert.equal(String(recipeDom['flight-min-bout-ms'].value), '450');

    // Legacy URL/recipe compatibility: dimNonFlying: false without flightSampleMode -> "full"
    const legacyDom = makeFlightDom();
    urlMod.applyFlightStateControls(id => legacyDom[id], {dimNonFlying: false});
    assert.equal(legacyDom['flight-sample-mode'].value, 'full');
  } finally {
    globalThis.location = prevLocation;
    globalThis.history = prevHistory;
  }

  // 4. Active Filter Pills & Reset filters (`controls_sidebar.js`)
  const sidebarMod = await import(toNodeModuleUrl('/static/ui/controls_sidebar.js'));
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: tag => makeFakeElement(tag),
  };
  try {
    const pillBar = makeFakeElement('div');
    const pillDom = makeFlightDom({
      'active-filter-bar': pillBar,
      'flight-only': {checked: true, disabled: false},
      'minimum-flight-percent': {value: '85', disabled: false},
      'max-trial-flight-stops': {value: '0', disabled: false},
      'max-run-flight-stops': {value: '5', disabled: false},
      'max-bout-stops': {value: '1', disabled: false},
      'max-run-stopped-trials': {value: '2', disabled: false},
      'flight-sample-mode': {value: 'mask', disabled: false},
      'flight-variance-threshold': {value: '0.02', disabled: false},
      'flight-gap-fill-ms': {value: '100', disabled: false},
      'flight-min-bout-ms': {value: '400', disabled: false},
    });
    pillDom['active-filter-bar'] = pillBar;

    let updateCalls = 0;
    let emphasisCalls = 0;
    let badgeCalls = 0;
    sidebarMod.renderActiveFilterBar({
      byId: id => pillDom[id] || {value: '', checked: false, disabled: false},
      datasetHeader: flightHeader,
      liveMode: false,
      uiStore: storeMod.createUiStore(),
      rangeControls: new Map(),
      filterChoices: () => [],
      setFilterSelection: () => {},
      getAnimalVisibility: () => [true, true],
      setAnimalVisibility: () => {},
      rings: [],
      clearSoloSegment: () => {},
      clearExcludedSegments: () => {},
      scheduleDataUpdate: () => { updateCalls += 1; },
      applyLocalRingObserver: () => {},
      applyFlightEmphasis: () => { emphasisCalls += 1; },
      syncFlightDebounceBadge: () => { badgeCalls += 1; },
    });

    assert.equal(pillBar.hidden, false);
    const chipNodes = pillBar.children.filter(c => c.classList.contains('filter-chip'));
    const chipLabels = chipNodes.map(c => c.children[0].textContent);
    for (const expected of [
      'Flight ≥ 85%',
      'Stops/trial ≤ 0',
      'Stops/run ≤ 5',
      'Non-flying bouts ≤ 1',
      'Stopped trials/run ≤ 2',
      'Non-flying: masked',
      'Flight var > 0.02 rad²',
      'Debounce: 100/400 ms',
    ]) {
      assert.ok(chipLabels.includes(expected), `Active filter bar renders chip "${expected}"`);
    }

    const resetBtn = pillBar.children.find(c => c.classList.contains('filter-pill-reset'));
    assert.ok(resetBtn, 'Reset filters button rendered');
    assert.equal(resetBtn.textContent, 'Reset filters');
    resetBtn.click();

    assert.equal(pillDom['flight-only'].checked, false);
    assert.equal(pillDom['max-trial-flight-stops'].value, '');
    assert.equal(pillDom['max-run-flight-stops'].value, '');
    assert.equal(pillDom['max-bout-stops'].value, '');
    assert.equal(pillDom['max-run-stopped-trials'].value, '');
    assert.equal(pillDom['flight-sample-mode'].value, 'dim');
    assert.equal(pillDom['flight-variance-threshold'].value, '');
    assert.equal(Number(pillDom['flight-gap-fill-ms'].value), 250);
    assert.equal(Number(pillDom['flight-min-bout-ms'].value), 300);
    assert.ok(updateCalls >= 1);
    assert.equal(emphasisCalls, 1);
    assert.equal(badgeCalls, 1);
  } finally {
    globalThis.document = prevDoc;
  }

  // 5. Command Palette flight preset actions (`command_palette.js`)
  const cmdkMod = await import(toNodeModuleUrl('/static/ui/command_palette.js'));
  globalThis.document = {createElement: tag => makeFakeElement(tag)};
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };
  try {
    const cmdkModal = makeFakeElement('div', {hidden: true});
    const cmdkInput = makeFakeElement('input');
    const cmdkList = makeFakeElement('div');
    const stopsInput = makeFakeElement('input', {value: '', disabled: false});
    const sampleModeSelect = makeFakeElement('select', {value: 'dim', disabled: false});
    let stopsChanged = 0;
    let modeChanged = 0;
    stopsInput.addEventListener('change', () => { stopsChanged += 1; });
    sampleModeSelect.addEventListener('change', () => { modeChanged += 1; });

    const cmdDom = {
      'cmdk-modal': cmdkModal,
      'cmdk-input': cmdkInput,
      'cmdk-list': cmdkList,
      'shortcuts-modal': makeFakeElement('div', {hidden: true}),
      'flight-only': makeFakeElement('input', {disabled: false}),
      'max-trial-flight-stops': stopsInput,
      'flight-sample-mode': sampleModeSelect,
      'max-bout-stops': makeFakeElement('input', {disabled: false}),
    };
    let currentHdr = flightHeader;
    const palette = cmdkMod.mountCommandPalette({
      byId: id => cmdDom[id] || null,
      uiStore: storeMod.createUiStore(),
      getDatasetHeader: () => currentHdr,
      getDisplayNames: () => ({}),
      setDashboardView() {},
      loadDataset() {},
      toggleSidebar() {},
      setSidebarTab() {},
      resetView() {},
      toggleCleanMode() {},
      toggleCurtain() {},
      toggleMirrorPool() {},
      clearSubsetOverrides() {},
      soloAnimalByIndex() {},
      downloadActivePlot() {},
      downloadActiveSvg() {},
      copyActivePlot() {},
      exportNativeReport() {},
      openSourceBrowser() {},
    });

    palette.openCmdk();
    cmdkInput.value = 'Filter:';
    cmdkInput.dispatchEvent({type: 'input'});
    const renderedLabels = cmdkList.children
      .filter(c => c.classList.contains('cmdk-item'))
      .map(c => c.innerHTML);
    assert.ok(renderedLabels.some(h => h.includes('Filter: Continuous flight only (0 stops/trial)')));
    assert.ok(renderedLabels.some(h => h.includes('Filter: Mask non-flying sections')));
    assert.ok(renderedLabels.some(h => h.includes('Filter: Dim non-flying sections')));

    // Execute "Filter: Continuous flight only (0 stops/trial)"
    const contBtn = cmdkList.children.find(c => c.innerHTML?.includes('Continuous flight only'));
    contBtn.click();
    assert.equal(stopsInput.value, '0');
    assert.equal(stopsChanged, 1);

    // Execute "Filter: Mask non-flying sections"
    palette.openCmdk();
    cmdkInput.value = 'Mask non-flying';
    cmdkInput.dispatchEvent({type: 'input'});
    const maskBtn = cmdkList.children.find(c => c.innerHTML?.includes('Mask non-flying sections'));
    maskBtn.click();
    assert.equal(sampleModeSelect.value, 'mask');
    assert.equal(modeChanged, 1);

    // Walking dataset (`flight: {}`) hides flight presets
    currentHdr = {...flightHeader, flight: {}};
    palette.openCmdk();
    cmdkInput.value = 'Continuous flight only';
    cmdkInput.dispatchEvent({type: 'input'});
    assert.equal(cmdkList.children.filter(c => c.classList.contains('cmdk-item')).length, 0);
  } finally {
    globalThis.document = prevDoc;
  }

  // 6. Pinned Trial Inspector & Summary Table Flight % / Stops columns + CSV (`inspector_table.js`)
  const inspectorMod = await import(toNodeModuleUrl('/static/ui/inspector_table.js'));
  assert.equal(
    inspectorMod.formatPinnedFlightSummary({
      flightFraction: 0.84,
      flightBouts: 1,
      flightStops: 0,
      runFlightStops: 2,
    }),
    '84% · 1 bout · 0 stops · run: 2 stops',
  );
  assert.equal(
    inspectorMod.formatPinnedFlightSummary({
      flightFraction: 0,
      flightBouts: 0,
      flightStops: 0,
      runFlightStops: 0,
    }),
    '0% · 0 bouts · 0 stops · run: 0 stops',
  );
  assert.equal(inspectorMod.formatPinnedFlightSummary({flightFraction: null}), null, 'Walking null flightFraction returns null');

  globalThis.document = {
    createElement: tag => makeFakeElement(tag),
    addEventListener() {},
    body: makeFakeElement('body'),
  };
  const prevUrl = globalThis.URL;
  let capturedCsvBlob = null;
  globalThis.URL = {
    createObjectURL: blob => { capturedCsvBlob = blob; return 'blob:csv'; },
    revokeObjectURL() {},
  };
  try {
    const pinnedCard = makeFakeElement('aside', {hidden: true});
    const pinnedTitle = makeFakeElement('b');
    const pinnedSub = makeFakeElement('small');
    const pinnedMetrics = makeFakeElement('div');
    const segBanner = makeFakeElement('span');

    const trialsBtn = makeFakeElement('button', {dataset: {mode: 'trials'}});
    trialsBtn.classList.add('active');
    const animalsBtn = makeFakeElement('button', {dataset: {mode: 'animals'}});
    const modePills = makeFakeElement('div');
    const exportCsvBtn = makeFakeElement('button');
    const theadRow = makeFakeElement('tr');
    const tbody = makeFakeElement('tbody');
    const countSmall = makeFakeElement('small');
    const cardEl = makeFakeElement('article');

    const summaryHost = makeFakeElement('div');
    Object.defineProperty(summaryHost, 'innerHTML', {
      get() { return this._html || ''; },
      set(v) {
        this._html = v;
        this._cardEl = cardEl;
        this._countEl = countSmall;
        this._theadRowEl = theadRow;
        this._tbodyEl = tbody;
        this._modePillsEl = modePills;
        this._modeButtons = [trialsBtn, animalsBtn];
        this._searchEl = makeFakeElement('input');
        this._exportCsvEl = exportCsvBtn;
      },
    });

    const inspDom = {
      'pinned-inspector': pinnedCard,
      'pinned-inspector-title': pinnedTitle,
      'pinned-inspector-subtitle': pinnedSub,
      'pinned-inspector-metrics': pinnedMetrics,
      'segment-inspector': segBanner,
      'summary-table-host': summaryHost,
      'unit-scale': {value: '1'},
      'unit-name': {value: 'm'},
    };
    const uiStore = storeMod.createUiStore();
    uiStore.segmentCatalog = [{
      seg: 0, segId: 'moth1.csv::1::0', animal: 'moth1@VR1', animalCode: 0,
      config: 'MilkyWay_North', displayConfig: 'MilkyWay North',
      trial: 1, step: 0, replicate: 1, duration: 30, points: 300,
      distance: 120, displacement: 95, medianSpeed: 4.0, peakSpeed: 6.2,
      tortuosity: 1.26, orientationR: 0.92, movementR: 0.89,
    }];

    let activeHeader = flightHeader;
    const inspector = inspectorMod.mountInspectorAndSummaryTable({
      byId: id => inspDom[id] || null,
      uiStore,
      getDatasetHeader: () => activeHeader,
      formatNumber: (v, d = 1) => Number(v).toFixed(d),
      trajectoryRenderer: {data: null},
      setDashboardView() {},
      playSingleSegment() {},
      soloAnimalByIndex() {},
      scheduleDataUpdate() {},
      renderActiveFilterBar() {},
      requestWorkerInspectSegment() {},
      getVisibleSegmentSet: () => new Set([0]),
      getDisplayUnits: () => ({perData: 1, name: 'm'}),
    });

    inspector.showPinnedTrial({
      seg: 0,
      animal: 'moth1@VR1',
      displayConfig: 'MilkyWay North',
      trial: 1,
      step: 0,
      replicate: 1,
      duration: 30,
      points: 300,
      distance: 120,
      displacement: 95,
      medianSpeed: 4.0,
      peakSpeed: 6.2,
      tortuosity: 1.26,
      orientationR: 0.92,
      movementR: 0.89,
      flightFraction: 0.84,
      flightBouts: 1,
      flightStops: 0,
      runFlightStops: 2,
    }, 0);
    assert.ok(pinnedMetrics.innerHTML.includes('<span>Flight</span><b>84% · 1 bout · 0 stops · run: 2 stops</b>'));

    const statsPayload = {
      segmentTable: [{
        seg: 0, animal: 'moth1@VR1', animalCode: 0, displayConfig: 'MilkyWay North',
        sex: 'F', replicate: 1, trial: 1, step: 0, duration: 30, distance: 120,
        displacement: 95, medianSpeed: 4.0, tortuosity: 1.26, orientationR: 0.92,
        flightFraction: 0.842, flightBouts: 1, flightStops: 0, runFlightStops: 2,
      }],
      animalTable: [{
        animal: 'moth1@VR1', animalCode: 0, panelName: 'MilkyWay North',
        sex: 'F', trials: 4, meanDuration: 30, distance: 118, displacement: 92,
        medianSpeed: 3.9, tortuosity: 1.28, r: 0.90,
        meanFlightFraction: 0.875, totalFlightStops: 2, stoppedTrials: 1,
      }],
    };

    inspector.renderSummaryTable(statsPayload);
    const trialHeaders = theadRow.children.map(th => th.textContent);
    assert.ok(trialHeaders.includes('Flight %'), 'Trials summary table includes Flight % column');
    assert.ok(trialHeaders.includes('Stops'), 'Trials summary table includes Stops column');
    assert.ok(tbody.children[0].innerHTML.includes('84.2%'));
    assert.ok(tbody.children[0].innerHTML.includes('<td>0</td>'));

    exportCsvBtn.click();
    const trialCsv = await capturedCsvBlob.text();
    assert.ok(trialCsv.includes('"Flight %","Stops"'));
    assert.ok(trialCsv.includes('"84.20","0"'));

    // Switch to Animals mode -> uses meanFlightFraction & totalFlightStops
    animalsBtn.closest = sel => (sel === 'button[data-mode]' ? animalsBtn : null);
    modePills.dispatchEvent({type: 'click', target: animalsBtn});
    const animalHeaders = theadRow.children.map(th => th.textContent);
    assert.ok(animalHeaders.includes('Flight %'), 'Animals summary table includes Flight % column');
    assert.ok(animalHeaders.includes('Stops'), 'Animals summary table includes Stops column');
    assert.ok(tbody.children[0].innerHTML.includes('87.5%'));
    assert.ok(tbody.children[0].innerHTML.includes('<td>2</td>'));

    exportCsvBtn.click();
    const animalCsv = await capturedCsvBlob.text();
    assert.ok(animalCsv.includes('"Flight %","Stops"'));
    assert.ok(animalCsv.includes('"87.50","2"'));

    // Walking dataset omits Flight % & Stops columns
    activeHeader = {...flightHeader, flight: {}};
    inspector.renderSummaryTable({segmentTable: [{...statsPayload.segmentTable[0], flightFraction: null}], animalTable: []});
    assert.ok(!theadRow.children.map(th => th.textContent).includes('Flight %'));
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL = prevUrl;
  }

  // 7. Offline HTML Report Methods & Recipe flight morphology + motivation criteria (`report_export.js`)
  const exportMod = await import(toNodeModuleUrl('/static/ui/report_export.js'));
  const sampleRecipe = {
    schema: 'daari-deepa-view/v1',
    source: '/Volumes/Mock/Nick/Milkyway/0122',
    state: {
      flightOnly: true,
      minimumFlightPercent: 85,
      flightVarianceThreshold: 0.008,
      flightGapFillMs: 250,
      flightMinBoutMs: 300,
      flightSampleMode: 'mask',
      maxTrialFlightStops: 0,
      maxRunFlightStops: 3,
      maxBoutStops: 1,
      maxRunStoppedTrials: 2,
    },
  };
  const summaryText = exportMod.buildFlightMethodsSummary(sampleRecipe, flightHeader);
  assert.match(summaryText, /variance override > 0\.008 rad²/);
  assert.match(summaryText, /Closing \(dilate → erode, gapFillMs = 250 ms\)/);
  assert.match(summaryText, /Opening \(erode → dilate, minBoutMs = 300 ms\)/);
  assert.match(summaryText, /masked from retained rows/);
  assert.match(summaryText, /stops\/trial ≤ 0/);
  assert.match(summaryText, /stops\/whole run ≤ 3/);
  assert.match(summaryText, /non-flying bouts\/trial ≤ 1/);
  assert.match(summaryText, /stopped trials\/run ≤ 2/);

  const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const html = exportMod.buildOfflineReportHtml({
    titlePattern: sampleRecipe.source,
    exportedIso: '2026-12-05 18:00:00 UTC',
    logoUrl: samplePng,
    meta: {
      splitLabel: 'Treatment', panelSummary: 'North, South',
      visibleSegments: 12, totalSegments: 20, visibleAnimals: 4,
      visibleRows: 6000, sourceRows: 8000, coordLabel: 'Arena ground plane X/Z',
      coordShort: 'Arena X/Z', unitText: '1 data unit = 1 m', statsUnitLabel: 'trial segment',
      lineWidth: 1.35, lineOpacity: 0.56, trialFractionPct: 100,
      heatMetric: 'Seconds', heatScale: 'linear', angleSourceLabel: 'body orientation', roiNullPct: 50,
    },
    overviewPlate: null,
    figures: [],
    flowSnapshot: null,
    unitScale: 1,
    unitName: 'm',
    choiceHtml: '',
    windowsHtml: '',
    statisticsHtml: '',
    trialRows: [{
      animal: 'moth1@VR1', displayConfig: 'MilkyWay North', sex: 'F',
      replicate: 1, trial: 1, step: 0, duration: 30, distance: 120,
      displacement: 95, medianSpeed: 4.0, tortuosity: 1.26, orientationR: 0.92,
      flightFraction: 0.91, flightStops: 0,
    }],
    animalRows: [{
      animal: 'moth1@VR1', panelName: 'MilkyWay North', sex: 'F', trials: 1,
      meanDuration: 30, distance: 120, displacement: 95, medianSpeed: 4.0,
      tortuosity: 1.26, r: 0.92, meanFlightFraction: 0.91, totalFlightStops: 0,
    }],
    embeddedRecipeJson: JSON.stringify(sampleRecipe),
    analyticalTablesJson: JSON.stringify({choice: [], statistics: null}),
    hasFlight: true,
    flightMethodsSummary: summaryText,
  });
  assert.ok(html.includes('flight-methods-note'), 'Offline HTML report embeds flight-methods-note in Methods & Recipe');
  assert.ok(html.includes('gapFillMs = 250 ms') && html.includes('minBoutMs = 300 ms'));
  assert.ok(html.includes('stops/trial ≤ 0'));

  console.log('PASS: Wave-7 Flight & Motivation UI card, dilate/erode debounce, URL/recipe roundtrip, active pills, Cmd+K presets, Inspector/Table columns, and offline HTML Methods verified');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
