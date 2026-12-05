import * as SpatialModule from "/static/renderers.js";
import * as ChartsModule from "/static/echarts_renderers.js";
import {LiveWindow} from "/static/live_dataset.js";
import {mountLiveControls} from "/static/live.js";

import {
  ALL_CATEGORY_KEYS, GROUP_SINGULAR_LABELS, activeCategoryKeys, adaptiveRangeSteps,
  createUiStore, displayRangeBound, escapeHtml, extractSegmentCatalog, formatCount,
  formatP, formatResultantR, parseBinaryPayload,
} from "/static/ui/store.js";
import {
  DEFAULT_FLIGHT_GAP_FILL_MS, DEFAULT_FLIGHT_MIN_BOUT_MS, RANGE_IDS,
  applyFlightStateControls, buildViewRecipe, collectAnalysisState, downloadBlob,
  normalizeFlightSampleMode, persistUrlState, restoreStateFromUrl,
} from "/static/ui/url_recipe.js";
import {mountSourceBrowser} from "/static/ui/source_browser.js";
import {mountCommandPalette} from "/static/ui/command_palette.js";
import {installInlineDocs} from "/static/ui/inline_docs.js";
import {
  bindSidebarTabs, createAdaptiveRangeControl, populateCategoryChecklists,
  renderActiveFilterBar, renderAnimalToggles, renderDatasetSummary,
  renderFilterAudit, setSidebarTab, syncDatasetCapabilities,
} from "/static/ui/controls_sidebar.js";
import {mountInspectorAndSummaryTable} from "/static/ui/inspector_table.js";
import {createPlaybackController} from "/static/ui/playback.js";
import {
  DEFAULT_SPATIAL_PANEL_HEIGHT, DEFAULT_SPATIAL_PANEL_WIDTH, FIGURE_PRESET_ORDER,
  FIGURE_STYLE_PRESETS, captureSelfContainedReport, exportActiveFigureSvg,
  resolveFigurePresetKey, snapshotChart, snapshotDiagnosticsComposite,
  snapshotOverviewComposite, snapshotSpatialRenderer, talkGrid,
  writePngDataUrlToClipboard,
} from "/static/ui/report_export.js";

const {
  TrajectoryRenderer, HeatmapRenderer, DirectionRenderer, TransitionRenderer,
  NATIVE_PALETTE, formatNumber, setDisplayUnits, effectiveDevicePixelRatio,
} = SpatialModule;
const {
  EChartsPolarRenderer, EChartsHeadingRenderer, EChartsMetricsRenderer,
  EChartsRoiRenderer, EChartsHistogramRenderer,
} = ChartsModule;

const liveMode = location.pathname === "/live/";
let liveViewFixed = false;
let liveUnitsFixed = false;
let recipeViewportPending = false;
const byId = id => document.getElementById(id);
const shell = byId("app-shell");
const statusDock = byId("status-dock");
const statusTitle = byId("status-title");
const statusDetail = byId("status-detail");
const sourceInput = byId("source-input");
const applyButton = byId("apply-button");
const resetViewButton = byId("reset-view-button");

const uiStore = createUiStore();

let datasetHeader = null;
let worker = null;
let workerReady = false;
let loadEpoch = 0;
let loadingDataset = false;
let loadController = null;
let workerBusy = false;
let pendingCompute = null;
let latestRequest = 0;
let displayedRequest = 0;
let latestInspectRequest = 0;
let products = {};
let sharedView = null;
let newDataset = false;
let sampleSeed = 0;
let rings = [{x: 0, z: 0, r: 3}];
let activeRing = 0;
let animalVisibility = [];
let displayNames = {};
let lastSummary = null;
let ringFrame = null;
let currentLens = "trajectory";
let currentView = "trajectory";
let transitionSelectionActive = false;
let panelOrders = {};
let mirrorRules = [];
let mirrorAxis = "x";
let mirrorCoordinate = 0;
let initialUrlStateAvailable = true;
const rangeControls = new Map();

function syncAngleSourceControls(value) {
  const next = value === "movement" ? "movement" : "orientation";
  for (const id of ["angle-source", "polar-angle-source"]) {
    const control = byId(id);
    if (control) control.value = next;
  }
}

let statusToastTimer = null;
function hideStatusToast() {
  clearTimeout(statusToastTimer);
  statusToastTimer = null;
  const toast = byId("status-toast");
  if (!toast) return;
  toast.hidden = true;
  toast.className = "status-toast";
}

function showStatusToast(kind, title, detail) {
  const toast = byId("status-toast");
  if (!toast) return;
  toast.className = `status-toast ${kind || ""}`;
  const titleEl = byId("toast-title");
  const detailEl = byId("toast-detail");
  const dismissEl = byId("toast-dismiss");
  if (titleEl) titleEl.textContent = title || "";
  if (detailEl) {
    detailEl.textContent = detail || "";
    detailEl.hidden = !detail;
  }
  if (dismissEl) dismissEl.hidden = kind !== "error";
  toast.hidden = false;
}

function setStatus(kind, title, detail) {
  if (!statusDock) return;
  statusDock.className = `status-dock ${kind || ""}`;
  shell?.setAttribute("aria-busy", String(kind === "working"));
  statusDock.title = detail ? `${title} — ${detail}` : title;
  if (statusTitle) statusTitle.textContent = title;
  if (statusDetail) statusDetail.textContent = detail || "";
  clearTimeout(statusToastTimer);
  statusToastTimer = null;
  if (kind === "error") {
    showStatusToast("error", title, detail);
  } else if (kind === "working") {
    const progress = byId("load-progress");
    const immediate = loadingDataset || (progress && !progress.hidden);
    if (immediate) {
      showStatusToast("working", title, detail);
    } else {
      statusToastTimer = setTimeout(() => {
        statusToastTimer = null;
        if (statusDock.classList.contains("working")) showStatusToast("working", title, detail);
      }, 180);
    }
  } else {
    hideStatusToast();
  }
}

function setLoadProgress(value = null) {
  const progress = byId("load-progress");
  const toastProgress = byId("toast-progress");
  const numeric = value != null ? Math.max(0, Math.min(100, Number(value) || 0)) : null;
  if (progress) {
    progress.hidden = numeric == null;
    if (numeric != null) progress.value = numeric;
  }
  if (toastProgress) {
    toastProgress.hidden = numeric == null;
    if (numeric != null) toastProgress.value = numeric;
  }
}

function showTransientToast(title, detail = "", durationMs = 1900) {
  clearTimeout(statusToastTimer);
  showStatusToast("info", title, detail);
  statusToastTimer = setTimeout(() => {
    statusToastTimer = null;
    hideStatusToast();
  }, durationMs);
}

byId("toast-dismiss")?.addEventListener("click", hideStatusToast);

let trajectoryRenderer = null;
let heatmapRenderer = null;
let directionRenderer = null;
let polarRenderer = null;
let headingRenderer = null;
let metricsRenderer = null;
let roiRenderer = null;
let velocityHistogram = null;
let displacementHistogram = null;
let transitionRenderer = null;
let spatialRenderers = [];
let echartsAnimalRenderers = [];

function syncView(view, source) {
  if (!view) return;
  sharedView = {...view};
  for (const renderer of spatialRenderers) {
    if (renderer && renderer !== source && renderer.data) renderer.setView(sharedView, false);
  }
}

function handleSpatialViewChange(view, source) {
  if (liveMode) liveViewFixed = true;
  syncView(view, source);
}

// Bug #18 fix: Resilient renderer setup so UI controls & Source browser remain
// 100% functional even if WebGL2 fails on unaccelerated / remote displays.
try {
  trajectoryRenderer = new TrajectoryRenderer(byId("trajectory-plot"), handleSpatialViewChange);
  heatmapRenderer = new HeatmapRenderer(byId("heatmap-plot"), handleSpatialViewChange);
  directionRenderer = new DirectionRenderer(byId("direction-plot"), handleSpatialViewChange);
  polarRenderer = new EChartsPolarRenderer(byId("polar-plot"));
  headingRenderer = new EChartsHeadingRenderer(byId("heading-plot"));
  metricsRenderer = new EChartsMetricsRenderer(byId("metrics-plot"));
  roiRenderer = new EChartsRoiRenderer(byId("roi-plot"));
  velocityHistogram = new EChartsHistogramRenderer(byId("velocity-hist"), "velocity-distribution");
  displacementHistogram = new EChartsHistogramRenderer(byId("displacement-hist"), "displacement-distribution");
  transitionRenderer = new TransitionRenderer(byId("transition-plot"), handleSpatialViewChange);
  spatialRenderers = [trajectoryRenderer, heatmapRenderer, directionRenderer, transitionRenderer].filter(Boolean);
  echartsAnimalRenderers = [polarRenderer, headingRenderer, metricsRenderer, roiRenderer].filter(Boolean);
  trajectoryRenderer?.setLineStyle?.(numberValue("trajectory-width", 1.35), numberValue("trajectory-opacity", 0.56));
} catch (error) {
  spatialRenderers = [trajectoryRenderer, heatmapRenderer, directionRenderer, transitionRenderer].filter(Boolean);
  echartsAnimalRenderers = [polarRenderer, headingRenderer, metricsRenderer, roiRenderer].filter(Boolean);
  setStatus(
    "error",
    "Graphics acceleration unavailable",
    `${error.message || "WebGL2 could not initialize."} Enable hardware acceleration or inspect tables and exports.`,
  );
}

for (const chart of echartsAnimalRenderers) {
  chart.setAnimalVisibilityChangeHandler?.(nextVisibility => {
    animalVisibility = [...nextVisibility];
    renderAnimalVisibility();
    applyAnimalVisibility();
    refreshActiveFilterPills();
  });
}

trajectoryRenderer?.setInspectHandler((point, view) => {
  if (!workerReady || !worker) return;
  const requestId = ++latestInspectRequest;
  worker.postMessage({
    type: "inspect",
    requestId,
    panel: point.panel,
    x: point.x,
    z: point.z,
    tolerance: Math.max(view.xmax - view.xmin, view.zmax - view.zmin) * 0.018,
  });
  byId("segment-inspector").textContent = "Finding the nearest retained segment…";
});

function handleRingMove(source, index, x, z, final, radius = null) {
  if (!rings[index]) return;
  rings[index] = {
    ...rings[index],
    x,
    z,
    r: Number.isFinite(radius) ? Math.max(0.01, radius) : rings[index].r,
  };
  activeRing = index;
  updateRingControlValues();
  for (const renderer of spatialRenderers) {
    if (renderer === source || !renderer?.data) continue;
    renderer.setRings(rings, byId("ring-enabled").checked, byId("ring-match").value, false);
  }
  scheduleLocalRingObserver(final, source);
}

function selectRing(index) {
  activeRing = Math.max(0, Math.min(rings.length - 1, Number(index) || 0));
  renderRingControls();
}

function deleteRing(index = activeRing) {
  if (!rings.length) return;
  rings.splice(Math.max(0, Math.min(rings.length - 1, Number(index) || 0)), 1);
  activeRing = Math.max(0, Math.min(rings.length - 1, activeRing));
  if (!rings.length) byId("ring-enabled").checked = false;
  renderRingControls();
  scheduleLocalRingObserver(true);
}

for (const renderer of spatialRenderers) {
  renderer.setRingMoveHandler?.((...args) => handleRingMove(renderer, ...args));
  renderer.setRingSelectHandler?.(selectRing);
  renderer.setRingDeleteHandler?.(deleteRing);
}

function clearTransitionSelection() {
  if (!transitionSelectionActive) return;
  transitionSelectionActive = false;
  transitionRenderer?.clearTrajectoryOverlay?.();
  byId("segment-inspector").textContent = "Transition selection cleared. Click a supported cell to reveal its raw paths.";
  setStatus("ready", "Transition selection cleared", "The shared curtain and analytical subset remain active.");
}

transitionRenderer?.setInspectHandler?.(point => {
  const cell = transitionRenderer.cellAt(point);
  if (!cell) {
    clearTransitionSelection();
    return;
  }
  if (!workerReady || !worker) return;
  const requestId = ++latestInspectRequest;
  worker.postMessage({
    type: "transition-inspect",
    requestId,
    panel: cell.panel,
    ix: cell.ix,
    iz: cell.iz,
    x: cell.x,
    z: cell.z,
  });
  setStatus("working", "Selecting transition paths", "Finding the unique segments that entered the selected spatial cell.");
});
transitionRenderer?.setBackgroundHandler?.(clearTransitionSelection);

function numberValue(id, fallback = 0) {
  const value = Number(byId(id)?.value);
  return Number.isFinite(value) ? value : fallback;
}

function optionalNumber(id) {
  const text = byId(id)?.value;
  if (text === "" || text == null) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function rangeValue(minId, maxId, fallback) {
  let lo = liveMode && byId(minId)?.value === "" ? fallback[0] : numberValue(minId, fallback[0]);
  let hi = liveMode && byId(maxId)?.value === "" ? fallback[1] : numberValue(maxId, fallback[1]);
  if (lo > hi) [lo, hi] = [hi, lo];
  return [lo, hi];
}

function observationWindows() {
  return ["a", "b"].map((key, index) => {
    let xmin = numberValue(`window-${key}-xmin`);
    let xmax = numberValue(`window-${key}-xmax`);
    let zmin = numberValue(`window-${key}-zmin`);
    let zmax = numberValue(`window-${key}-zmax`);
    if (xmin > xmax) [xmin, xmax] = [xmax, xmin];
    if (zmin > zmax) [zmin, zmax] = [zmax, zmin];
    return {name: `Window ${String.fromCharCode(65 + index)}`, xmin, xmax, zmin, zmax};
  });
}

function filterChoices(key) {
  return [...(byId(`filter-${key}`)?.querySelectorAll('input[type="checkbox"][data-code]') || [])];
}

function setFilterSelection(key, selected, defaultAll = true) {
  const choices = filterChoices(key);
  const wanted = new Set((selected || []).map(Number));
  for (const choice of choices) {
    choice.checked = defaultAll && !wanted.size ? true : wanted.has(Number(choice.value));
  }
}

function selectedCodes(key) {
  const selected = filterChoices(key).filter(choice => choice.checked).map(choice => Number(choice.value));
  return selected.length ? selected : [-1];
}

function flightControlsAvailable() {
  const {recorded, variance} = datasetHeader?.flight || {};
  return !liveMode && Boolean(recorded || variance);
}

function dimNonFlyingEnabled() {
  if (!flightControlsAvailable()) return false;
  const control = byId("flight-sample-mode");
  if (control && !control.disabled) {
    return normalizeFlightSampleMode(control.value) === "dim";
  }
  return true;
}

function syncFlightDebounceBadge() {
  const badge = byId("flight-debounce-badge");
  if (!badge) return;
  const gap = Math.max(0, optionalNumber("flight-gap-fill-ms") ?? DEFAULT_FLIGHT_GAP_FILL_MS);
  const minBout = Math.max(0, optionalNumber("flight-min-bout-ms") ?? DEFAULT_FLIGHT_MIN_BOUT_MS);
  badge.textContent = gap === 0 && minBout === 0 ? "Off" : `${Math.round(gap)} / ${Math.round(minBout)} ms`;
}

function formatFlightStatHint(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  if (num === 0) return "0";
  if (Math.abs(num) < 1e-3) return num.toExponential(2);
  if (Math.abs(num) < 0.1) return Number(num.toPrecision(3)).toString();
  return formatNumber(num, 3);
}

function applyFlightEmphasis(redraw = true) {
  const enabled = dimNonFlyingEnabled();
  trajectoryRenderer?.setDimNonFlying?.(enabled, redraw && ["trajectory", "compare"].includes(currentView));
  if (headingRenderer) {
    headingRenderer.dimNonFlying = enabled;
    if (redraw && currentView === "heading") headingRenderer.draw(true);
  }
}

function syncFlightControls() {
  const {variance} = datasetHeader?.flight || {};
  const fStats = datasetHeader?.flightStats || datasetHeader?.flight || {};
  const available = flightControlsAvailable();
  byId("flight-controls").hidden = !available;
  const flightOption = byId("color-by")?.querySelector('option[value="flight"]');
  if (flightOption) flightOption.disabled = !available;
  if (!available && byId("color-by")?.value === "flight") byId("color-by").value = "categorical";
  for (const id of [
    "flight-only",
    "minimum-flight-percent",
    "flight-sample-mode",
    "flight-gap-fill-ms",
    "flight-min-bout-ms",
    "max-trial-flight-stops",
    "max-run-flight-stops",
    "max-bout-stops",
    "max-run-stopped-trials",
  ]) {
    const el = byId(id);
    if (el) el.disabled = !available;
  }
  const defThr = Number.isFinite(Number(fStats.defaultThreshold)) && Number(fStats.defaultThreshold) > 0
    ? Number(fStats.defaultThreshold)
    : 0.01;
  const thrEl = byId("flight-variance-threshold");
  if (thrEl) {
    thrEl.disabled = !(available && variance);
    thrEl.placeholder = variance ? `${defThr} (auto)` : "Recorded detector";
  }
  const medTxt = formatFlightStatHint(fStats.varianceMedian);
  const p90Txt = formatFlightStatHint(fStats.varianceP90);
  const helpEl = byId("flight-help");
  if (helpEl) {
    if (variance && (medTxt != null || p90Txt != null)) {
      const statParts = [];
      if (medTxt != null) statParts.push(`median ${medTxt}`);
      if (p90Txt != null) statParts.push(`p90 ${p90Txt}`);
      helpEl.textContent = `Dataset WBA variance: ${statParts.join(" · ")} rad² (auto > ${defThr} rad²). Override reclassifies bouts & stops live.`;
    } else if (variance) {
      helpEl.textContent = `Auto uses saved state or > ${defThr} rad² rolling WBA variance. Override reclassifies bouts & stops live; unmeasured time is not flying.`;
    } else {
      helpEl.textContent = "Uses recorded flight decisions (variance array not present in this recording). Unmeasured time is not flying.";
    }
  }
  syncFlightDebounceBadge();
  applyFlightEmphasis(false);
}

function applyAnimalVisibility() {
  trajectoryRenderer?.setAnimalVisibility?.(animalVisibility);
  for (const chart of echartsAnimalRenderers) {
    if (typeof chart.setAnimalVisibility === "function") chart.setAnimalVisibility(animalVisibility);
    else chart.animalVisibility = [...animalVisibility];
  }
}

function setAnimalVisibilityState(next, rerenderPills = true) {
  animalVisibility = [...next];
  if (rerenderPills) renderAnimalVisibility();
  applyAnimalVisibility();
}

function soloAnimalByIndex(animalIndex) {
  const names = datasetHeader?.categories?.animal || [];
  if (!names.length || animalIndex < 0 || animalIndex >= names.length) return;
  const alreadySolo = animalVisibility.length === names.length
    && animalVisibility.every((v, i) => (i === animalIndex ? v !== false : v === false));
  const next = alreadySolo ? names.map(() => true) : names.map((_, i) => i === animalIndex);
  setAnimalVisibilityState(next, true);
  refreshActiveFilterPills();
}

let inspectorTable = null;

function refreshActiveFilterPills() {
  renderActiveFilterBar({
    byId,
    datasetHeader,
    liveMode,
    uiStore,
    rangeControls,
    filterChoices,
    setFilterSelection,
    getAnimalVisibility: () => animalVisibility,
    setAnimalVisibility: (next, rerender) => {
      setAnimalVisibilityState(next, rerender);
      refreshActiveFilterPills();
    },
    rings,
    clearSoloSegment: () => inspectorTable?.clearSoloSegment(),
    clearExcludedSegments: () => inspectorTable?.clearExcludedSegments(),
    scheduleDataUpdate,
    applyLocalRingObserver,
    applyFlightEmphasis,
    syncFlightDebounceBadge,
  });
}

function renderAnimalVisibility() {
  renderAnimalToggles({
    byId,
    datasetHeader,
    getAnimalVisibility: () => animalVisibility,
    setAnimalVisibility: setAnimalVisibilityState,
    palette: NATIVE_PALETTE,
    renderActiveFilterBar: refreshActiveFilterPills,
  });
}

function datasetSummary(visible = null) {
  renderDatasetSummary({datasetHeader, visible, liveMode, byId, formatNumber});
}

function loadDisplayNames() {
  displayNames = structuredClone(datasetHeader.displayCategories || datasetHeader.categories || {});
  try {
    const stored = JSON.parse(localStorage.getItem("daari-deepa-labels") || "{}");
    for (const key of activeCategoryKeys(datasetHeader)) {
      const raw = datasetHeader.categories[key] || [];
      const overrides = stored[key] && typeof stored[key] === "object" ? stored[key] : {};
      displayNames[key] = raw.map((name, index) =>
        overrides[name]
        || (key === "config" ? stored[name] : null)
        || displayNames[key]?.[index]
        || name);
    }
  } catch (_) {
    /* device-local overrides are optional */
  }
}

function renderDisplayLabels() {
  const key = byId("label-axis").value;
  const host = byId("panel-labels");
  if (!host || !datasetHeader) return;
  host.replaceChildren();
  const raw = datasetHeader.categories?.[key] || [];
  raw.forEach((name, index) => {
    const label = document.createElement("label");
    const source = document.createElement("span");
    source.textContent = name;
    source.title = name;
    const input = document.createElement("input");
    input.value = displayNames[key]?.[index] || name;
    input.title = input.value;
    label.append(source, input);
    host.appendChild(label);
    input.addEventListener("change", () => {
      displayNames[key] = displayNames[key] || [];
      displayNames[key][index] = input.value.trim() || name;
      input.title = displayNames[key][index];
      try {
        const stored = JSON.parse(localStorage.getItem("daari-deepa-labels") || "{}");
        stored[key] = stored[key] && typeof stored[key] === "object" ? stored[key] : {};
        stored[key][name] = displayNames[key][index];
        localStorage.setItem("daari-deepa-labels", JSON.stringify(stored));
      } catch (_) {
        /* local persistence is best-effort */
      }
      const option = byId(`filter-${key}`)?.querySelector(`span[data-code="${index}"]`);
      if (option) option.textContent = displayNames[key][index];
      scheduleDataUpdate(20);
    });
  });
}

function inferredMirrorRules() {
  const configs = datasetHeader?.categories?.config || [];
  const groups = new Map();
  configs.forEach((name, code) => {
    const presentation = datasetHeader?.configPresentation?.[name];
    if (!presentation?.poolable || !presentation.mirrorKey) return;
    const group = groups.get(presentation.mirrorKey) || [];
    group.push({code, sign: Number(presentation.mirrorSign) || 1, label: presentation.mirrorLabel});
    groups.set(presentation.mirrorKey, group);
  });
  return [...groups.values()].filter(group => group.length >= 2).map(group => {
    const reference = group.find(item => item.sign >= 0) || group[0];
    const reflected = group.find(item => item !== reference && item.sign < 0) || group.find(item => item !== reference);
    return {
      reference: reference.code,
      reflected: reflected.code,
      groupBy: "config",
      label: reference.label || "Mirrored pair",
      automatic: true,
    };
  });
}

function mirrorGroupKey() {
  const key = byId("group-by")?.value || "config";
  return ALL_CATEGORY_KEYS.includes(key) ? key : null;
}

function activeMirrorRules() {
  const key = mirrorGroupKey();
  return key ? mirrorRules.filter(rule => (rule.groupBy || "config") === key) : [];
}

function mirrorOrderKey(key = mirrorGroupKey()) {
  if (!key) return "all";
  return key === "config" ? "mirrorConfig" : `mirror:${key}`;
}

function mirrorGroupLabel(key = mirrorGroupKey()) {
  return GROUP_SINGULAR_LABELS[key] || "Pooled";
}

function mirrorPreferencesKey() {
  return "daari-deepa-mirror-configs/v2";
}

function saveMirrorPreferences() {
  if (!datasetHeader || !sourceInput.value) return;
  try {
    const stored = JSON.parse(localStorage.getItem(mirrorPreferencesKey()) || "{}");
    stored[sourceInput.value] = {
      rules: mirrorRules.map(rule => ({
        reference: Number(rule.reference),
        reflected: Number(rule.reflected),
        groupBy: rule.groupBy || "config",
        label: rule.label || "",
      })),
      axis: mirrorAxis,
      coordinate: mirrorCoordinate,
    };
    localStorage.setItem(mirrorPreferencesKey(), JSON.stringify(stored));
  } catch (_) {
    /* device-local persistence is best-effort */
  }
}

function loadMirrorPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(mirrorPreferencesKey()) || "{}")?.[sourceInput.value];
    if (!stored || !Array.isArray(stored.rules)) return false;
    mirrorRules = stored.rules.map(rule => ({...rule, groupBy: rule.groupBy || "config"}));
    mirrorAxis = stored.axis === "z" ? "z" : "x";
    mirrorCoordinate = Number(stored.coordinate) || 0;
    return true;
  } catch (_) {
    return false;
  }
}

function setMirrorGuide(rule = null) {
  const guide = rule ? {axis: mirrorAxis, coordinate: mirrorCoordinate} : null;
  for (const renderer of spatialRenderers) renderer.setMirrorGuide?.(guide);
}

function syncMirrorAvailability() {
  const key = mirrorGroupKey();
  const labels = key ? (datasetHeader?.categories?.[key] || []) : [];
  const rules = activeMirrorRules();
  const available = labels.length >= 2 && rules.length > 0;
  byId("mirror-pool").disabled = !available;
  if (!available) byId("mirror-pool").checked = false;
  byId("mirror-pool-label").textContent = key
    ? `Pool matched ${mirrorGroupLabel(key).toLowerCase()} pairs`
    : "Choose a categorical panel split to pool pairs";
}

function renderMirrorPairs() {
  const host = byId("mirror-pair-list");
  if (!host) return;
  host.replaceChildren();
  const key = mirrorGroupKey();
  const categories = key ? (datasetHeader?.categories?.[key] || []) : [];
  const names = key ? (displayNames[key] || categories) : [];
  const rules = activeMirrorRules();
  const optionHtml = categories.map((name, code) => `<option value="${code}" title="${escapeHtml(name)}">${escapeHtml(names[code] || name)}</option>`).join("");
  byId("mirror-group-label").textContent = key ? `${mirrorGroupLabel(key)} panels` : "Choose a panel split";
  byId("mirror-axis").value = mirrorAxis;
  byId("mirror-coordinate").value = mirrorCoordinate;
  if (!rules.length) {
    const empty = document.createElement("span");
    empty.className = "empty-control";
    empty.textContent = !key
      ? "Select a categorical panel split first."
      : (categories.length > 1 ? `No ${mirrorGroupLabel(key).toLowerCase()} pairs yet. Add one to define a common frame.` : `At least two ${mirrorGroupLabel(key).toLowerCase()} values are required.`);
    host.appendChild(empty);
  }
  rules.forEach(rule => {
    const row = document.createElement("div");
    row.className = "mirror-pair";
    row.innerHTML = `
      <label>Keep as reference<select class="mirror-reference">${optionHtml}</select></label>
      <span class="mirror-arrow" title="Reflect the second treatment into the first treatment's frame">↑ reflect into reference frame</span>
      <label>Reflect this treatment<select class="mirror-reflected">${optionHtml}</select></label>
      <button class="quiet mirror-remove" type="button" aria-label="Delete pair">×</button>`;
    const reference = row.querySelector(".mirror-reference");
    const reflected = row.querySelector(".mirror-reflected");
    reference.value = rule.reference;
    reflected.value = rule.reflected;
    const update = () => {
      rule.reference = Number(reference.value);
      rule.reflected = Number(reflected.value);
      rule.groupBy = key;
      rule.automatic = false;
      setMirrorGuide(rule);
      syncMirrorAvailability();
      saveMirrorPreferences();
      scheduleDataUpdate(110);
    };
    for (const control of [reference, reflected]) {
      control.addEventListener("focus", () => setMirrorGuide(rule));
      control.addEventListener("change", update);
    }
    row.querySelector(".mirror-remove").addEventListener("click", () => {
      mirrorRules.splice(mirrorRules.indexOf(rule), 1);
      renderMirrorPairs();
      setMirrorGuide(null);
      syncMirrorAvailability();
      saveMirrorPreferences();
      scheduleDataUpdate(80);
    });
    host.appendChild(row);
  });
  byId("mirror-pair-add").disabled = categories.length < 2;
  byId("mirror-pair-clear").disabled = !rules.length;
  syncMirrorAvailability();
}

function stateContext() {
  return {
    byId,
    datasetHeader,
    sourceInput,
    sharedView,
    liveMode,
    liveUnitsFixed,
    selectedCodes,
    rangeValue,
    numberValue,
    optionalNumber,
    dimNonFlyingEnabled,
    mirrorRules,
    mirrorAxis,
    mirrorCoordinate,
    mirrorGroupKey,
    rings,
    displayNames,
    observationWindows,
    currentLens,
    currentView,
    panelOrders,
    sampleSeed,
    uiStore,
    saveMirrorPreferences,
  };
}

function collectState() {
  return collectAnalysisState(stateContext());
}

function persistState() {
  if (!datasetHeader) return;
  const state = collectState();
  persistUrlState(stateContext(), state);
  refreshActiveFilterPills();
}

const playback = createPlaybackController({
  byId,
  getDatasetHeader: () => datasetHeader,
  trajectoryRenderer,
  formatNumber,
  numberValue,
  persistState,
  scheduleCompute: (scope, delay) => scheduleCompute(scope, delay),
});

function populateControls(restoreUrl = false) {
  const params = new URLSearchParams(location.search);
  const hasUrlUnitOverride = restoreUrl && (params.has("uscale") || params.has("uname"));

  if (!restoreUrl) {
    if (byId("coordinate-space")) byId("coordinate-space").value = "arena";
    if (byId("color-by")?.value === "altitude") byId("color-by").value = "categorical";
  }

  syncDatasetCapabilities({
    byId,
    datasetHeader,
    liveMode,
    uiStore,
    hasUrlUnitOverride,
    applyDisplayUnits,
  });

  datasetSummary();
  loadDisplayNames();

  const mirrorPairs = Object.values(datasetHeader.configPresentation || {})
    .filter(config => config?.poolable).length / 2;
  if (!restoreUrl) {
    mirrorRules = [];
    mirrorAxis = "x";
    mirrorCoordinate = 0;
    if (!loadMirrorPreferences()) mirrorRules = inferredMirrorRules();
  } else if (!mirrorRules.length) {
    mirrorRules = inferredMirrorRules();
  }
  byId("mirror-pool").closest("label").title = mirrorPairs >= 1
    ? `${formatCount(mirrorPairs)} mirrored left/right treatment pair${mirrorPairs === 1 ? "" : "s"} detected.`
    : "Open Mirror pairing to match values from the current categorical panel split.";

  populateCategoryChecklists({
    byId,
    datasetHeader,
    displayNames,
    filterChoices,
    setFilterSelection,
    scheduleDataUpdate,
  });

  byId("range-filters").replaceChildren();
  rangeControls.clear();
  const rangeCtx = {byId, datasetHeader, liveMode, rangeControls, rangeValue, scheduleDataUpdate};
  createAdaptiveRangeControl(rangeCtx, "trial", "Trial number", "trial-min", "trial-max");
  createAdaptiveRangeControl(rangeCtx, "step", "Step / segment", "step-min", "step-max");
  createAdaptiveRangeControl(rangeCtx, "replicate", "Replicate order (trial × step)", "replicate-min", "replicate-max");
  createAdaptiveRangeControl(rangeCtx, "time", "Local trial time (seconds)", "time-min", "time-max");
  createAdaptiveRangeControl(rangeCtx, "resultant", "Trial resultant R", "resultant-min", "resultant-max");
  createAdaptiveRangeControl(rangeCtx, "peak", "Peak smoothed velocity", "peak-min", "peak-max");
  createAdaptiveRangeControl(rangeCtx, "displacement", "Net displacement", "disp-min", "disp-max");
  createAdaptiveRangeControl(rangeCtx, "distance", "Distance walked", "distance-min", "distance-max");

  const grouped = byId("group-by").value;
  if (activeCategoryKeys(datasetHeader).includes(grouped)) byId("label-axis").value = grouped;
  renderDisplayLabels();

  applyButton.disabled = false;
  resetViewButton.disabled = false;
  byId("resample-button").disabled = false;
  if (byId("hud-reset-view")) byId("hud-reset-view").disabled = false;
  byId("export-button").disabled = false;

  const maxTime = Math.max(0, datasetHeader.playbackQuantiles?.p95 ?? datasetHeader.playbackMax ?? 0);
  byId("time-scrubber").max = maxTime;
  byId("time-scrubber").value = maxTime;
  byId("time-scrubber").disabled = false;
  byId("play-button").disabled = false;
  byId("time-output").textContent = "all time";

  if (restoreUrl) restoreViewStateFromUrl();
  else {
    byId("overview-grouping").value = "panels";
    byId("mirror-pool").checked = false;
    byId("moving-only").checked = false;
    byId("roi-entered").checked = false;
    byId("roi-trim").checked = false;
    byId("ring-enabled").checked = false;
    applyFlightStateControls(byId, {});
    byId("exclude-empty-rigs").checked = true;
    byId("min-steering-var").value = 0;
  }

  syncFlightControls();
  renderMirrorPairs();
  byId("transition-split-label").textContent = `Split ${byId("transition-axis").value.toUpperCase()}`;
  renderRingControls();
  animalVisibility = (datasetHeader.categories.animal || []).map(() => true);
  renderAnimalVisibility();
  syncQuickPills();
  refreshActiveFilterPills();
}

function restoreViewStateFromUrl() {
  const params = new URLSearchParams(location.search);
  const values = {
    "coordinate-space": params.get("coord"),
    "group-by": params.get("group"),
    "color-by": params.get("color"),
    "overview-grouping": params.get("overview"),
    "panel-columns": params.get("cols"),
    "bin-size": params.get("bin"),
    "mirror-axis": params.get("maxis"),
    "mirror-coordinate": params.get("mline"),
    "bound-percent": params.get("bound"),
    "angle-source": params.get("angle"),
    "polar-mode": params.get("pmode"),
    "stats-unit": params.get("unit"),
    "playback-cap": params.get("pcap"),
    "playback-scope": params.get("pscope"),
    "unit-scale": params.get("uscale"),
    "unit-name": params.get("uname"),
    "fig-panel-width": params.get("figw"),
    "fig-panel-height": params.get("figh"),
    "plot-host-height": params.get("pheight"),
    "heading-mode": params.get("hmode"),
    "heading-bin": params.get("hbin"),
    "heading-sectors": params.get("hsec"),
    "figure-preset": params.get("fpreset"),
    "trajectory-width": params.get("tw"),
    "trajectory-opacity": params.get("topacity"),
    "heat-metric": params.get("hmetric"),
    "heat-scale": params.get("hscale"),
    "heat-range-mode": params.get("hrange"),
    "heat-cmin": params.get("hcmin"),
    "heat-cmax": params.get("hcmax"),
    "flow-metric": params.get("fmetric"),
    "flow-range-mode": params.get("frange"),
    "flow-cmin": params.get("fcmin"),
    "flow-cmax": params.get("fcmax"),
    "particle-rate": params.get("prate"),
    "trail-length": params.get("trail"),
    "flow-speed": params.get("fspeed"),
    "flow-variability": params.get("fvar"),
    "flow-color-mode": params.get("fcolor"),
    "flow-velocity-mode": params.get("fvelocity"),
    "transition-split": params.get("tsplit"),
    "transition-axis": params.get("taxis"),
    "transition-outcome": params.get("toutcome"),
    "transition-display": params.get("tdisplay"),
    "transition-support": params.get("tsupport"),
  };
  if (liveMode) liveUnitsFixed = params.has("uscale") || params.has("uname");
  else if (params.has("uscale") || params.has("uname")) {
    uiStore.userModifiedUnits = true;
    uiStore.autoUnitsApplied = false;
  }

  for (const [id, value] of Object.entries(values)) {
    const el = byId(id);
    if (value !== null && el) {
      el.value = value;
      if (el.tagName === "SELECT" && el.selectedOptions?.[0]?.disabled) {
        el.selectedIndex = 0;
      }
    }
  }
  syncAngleSourceControls(byId("angle-source").value);
  byId("mirror-pool").checked = params.get("mirror") === "1" && !byId("mirror-pool").disabled;
  byId("grid-center-origin").checked = params.get("gcenter") !== "0";
  mirrorAxis = byId("mirror-axis").value === "z" ? "z" : "x";
  mirrorCoordinate = numberValue("mirror-coordinate", 0);
  byId("show-marginals").checked = params.get("marginals") === "1";

  try {
    const restoredRules = JSON.parse(params.get("mirrorRules") || "null");
    if (Array.isArray(restoredRules)) {
      mirrorRules = restoredRules.map(rule => ({...rule, groupBy: rule.groupBy || "config"}));
      if (mirrorRules.length) byId("mirror-pool").disabled = false;
      if (params.get("mirror") === "1") byId("mirror-pool").checked = true;
    }
  } catch (_) { /* ignore malformed */ }

  byId("window-show").checked = params.get("wshow") === "1";
  setDashboardView(params.get("view") || params.get("lens") || "trajectory", false);

  try {
    const restoredOrder = JSON.parse(params.get("order") || "{}");
    panelOrders = restoredOrder && typeof restoredOrder === "object" ? restoredOrder : {};
  } catch (_) { panelOrders = {}; }

  try {
    const restoredWindows = JSON.parse(params.get("windows") || "null");
    if (Array.isArray(restoredWindows)) {
      for (const [index, window] of restoredWindows.slice(0, 2).entries()) {
        const key = index ? "b" : "a";
        for (const bound of ["xmin", "xmax", "zmin", "zmax"]) {
          if (window?.[bound] != null) byId(`window-${key}-${bound}`).value = window[bound];
        }
      }
    }
  } catch (_) { /* ignore malformed */ }

  try {
    const filters = JSON.parse(params.get(liveMode ? "liveFilters" : "filters") || "{}");
    for (const [key, selected] of Object.entries(filters)) {
      if (!byId(`filter-${key}`) || !Array.isArray(selected)) continue;
      setFilterSelection(
        key,
        liveMode
          ? selected.map(label => datasetHeader.categories[key].indexOf(label)).filter(code => code >= 0)
          : selected,
        false,
      );
    }
  } catch (_) { /* ignore malformed */ }

  try {
    const ranges = JSON.parse(params.get("ranges") || "{}");
    for (const [key, valuesForRange] of Object.entries(ranges)) {
      if (!RANGE_IDS[key] || !Array.isArray(valuesForRange)) continue;
      const integer = key === "trial" || key === "step" || key === "replicate";
      const control = rangeControls.get(key);
      const digits = control?.digits ?? (integer ? 0 : 1);
      if (valuesForRange[0] != null) byId(RANGE_IDS[key][0]).value = displayRangeBound(valuesForRange[0], integer, false, digits);
      if (valuesForRange[1] != null) byId(RANGE_IDS[key][1]).value = displayRangeBound(valuesForRange[1], integer, true, digits);
      if (control) {
        control.low.value = valuesForRange[0];
        control.high.value = valuesForRange[1];
        control.redraw();
      }
    }
  } catch (_) { /* ignore malformed */ }

  try {
    const quality = restoreStateFromUrl(byId, location.search);
    if (quality.excludeEmptyRigs != null) byId("exclude-empty-rigs").checked = Boolean(quality.excludeEmptyRigs);
    if (quality.minSteeringVar != null) byId("min-steering-var").value = quality.minSteeringVar;
    const numbers = {
      jumpThreshold: "jump-threshold",
      jumpBufferMs: "jump-buffer",
      minDisplacement: "min-displacement",
      edgeTrim: "edge-trim",
      walkThreshold: "walk-threshold",
      roiReach: "roi-reach",
      roiNullProbability: "roi-null-probability",
      polarValidMin: "polar-valid-min",
    };
    for (const [key, id] of Object.entries(numbers)) if (quality[key] != null) byId(id).value = quality[key];
    if (Array.isArray(quality.polarR)) {
      byId("polar-r-min").value = quality.polarR[0];
      byId("polar-r-max").value = quality.polarR[1];
    }
    for (const [key, id] of Object.entries({movingOnly: "moving-only", roiEntered: "roi-entered", roiTrim: "roi-trim"})) {
      if (quality[key] != null) byId(id).checked = Boolean(quality[key]);
    }
  } catch (_) { /* ignore malformed */ }

  if (params.has("solo")) {
    const soloVal = Number(params.get("solo"));
    uiStore.soloSegment = Number.isInteger(soloVal) && soloVal >= 0 ? soloVal : null;
  }
  try {
    const excl = JSON.parse(params.get("excl") || "null");
    if (Array.isArray(excl)) {
      uiStore.excludedSegments = new Set(excl.map(Number).filter(n => Number.isInteger(n) && n >= 0));
    }
  } catch (_) { /* ignore malformed */ }

  byId("ring-enabled").checked = params.get("ring") === "1";
  byId("ring-context").checked = params.get("ringcontext") !== "0";
  byId("ring-match").value = params.get("ringmatch") || "any";
  try {
    const restored = JSON.parse(params.get("rings") || "null");
    if (Array.isArray(restored)) {
      rings = restored.map(ring => ({
        x: Number(ring.x) || 0,
        z: Number(ring.z) || 0,
        r: Math.max(0.01, Number(ring.r) || 3),
      }));
    }
  } catch (_) { /* retain safe default */ }

  applyDisplayUnits(false);
  applyPlotHostHeight(false);
  if (params.get("fpreset") && !params.has("tw") && !params.has("topacity") && FIGURE_STYLE_PRESETS[params.get("fpreset")]) {
    const preset = FIGURE_STYLE_PRESETS[params.get("fpreset")];
    if (byId("trajectory-width")) byId("trajectory-width").value = preset.width;
    if (byId("trajectory-opacity")) byId("trajectory-opacity").value = preset.opacity;
  } else if (byId("figure-preset")) {
    byId("figure-preset").value = resolveFigurePresetKey(
      numberValue("trajectory-width", 1.35),
      numberValue("trajectory-opacity", 0.56),
    );
  }
  syncQuickPills();
}

const scopeProducts = {
  layout: [],
  trajectory: ["trajectory"],
  playback: ["heading"],
  heading: ["heading"],
  polar: ["polar"],
  spatial: ["heatmap", "direction", "transition"],
  heatmap: ["heatmap"],
  direction: ["direction"],
  overview: ["trajectory", "heatmap", "direction", "polar"],
  overviewPreview: ["heatmap", "direction"],
  color: ["trajectory", "polar", "heading"],
  sample: ["trajectory", "polar", "heading"],
  metrics: ["metrics"],
  roi: ["roi"],
  diagnostics: ["diagnostics"],
  background: ["polar", "heading", "metrics", "roi", "windows"],
  statistics: ["polar", "metrics", "roi", "statistics"],
  transition: ["transition"],
  windows: ["windows"],
  movement: ["trajectory", "direction", "polar", "heading", "roi"],
};

let computeTimer = null;
let scheduledScope = null;
let scheduledExtra = {};
let deferredAnalysisTimer = null;
let deferredStatisticsTimer = null;
let currentDataEpoch = 0;
let inFlightQuiet = false;

function hasActivePrimaryWork() {
  return Boolean(
    (computeTimer != null && scheduledScope && !scheduledExtra?.quiet)
    || (pendingCompute && !pendingCompute.quiet)
    || (workerBusy && !inFlightQuiet)
  );
}

function scheduleCompute(scope = "full", delay = 0, extra = {}) {
  if (!workerReady || !datasetHeader) return;
  if (extra.quiet && hasActivePrimaryWork()) {
    if (scope === "background") armDeferredAnalysis(120);
    else if (scope === "statistics") armDeferredStatistics(120);
    return;
  }
  if (scope !== "report") cancelPendingReport();
  clearTimeout(computeTimer);
  scheduledScope = scope;
  scheduledExtra = {...extra};
  computeTimer = setTimeout(() => {
    computeTimer = null;
    const chosenScope = scheduledScope || "full";
    const chosenExtra = scheduledExtra;
    scheduledScope = null;
    scheduledExtra = {};
    if (chosenExtra.quiet && ((pendingCompute && !pendingCompute.quiet) || (workerBusy && !inFlightQuiet))) {
      if (chosenScope === "background") armDeferredAnalysis(120);
      else if (chosenScope === "statistics") armDeferredStatistics(120);
      return;
    }
    queueCompute(chosenScope, chosenExtra);
  }, delay);
}

function scopeForCurrentView() {
  return {
    trajectory: "trajectory",
    occupancy: "heatmap",
    direction: "direction",
    polar: "polar",
    compare: "overview",
    transitions: "transition",
    roi: "roi",
    windows: "windows",
    heading: "heading",
    metrics: "metrics",
    statistics: "statistics",
    diagnostics: "diagnostics",
  }[currentView] || "trajectory";
}

function invalidateDerivedProducts() {
  cancelPendingReport();
  currentDataEpoch += 1;
  latestRequest += 1;
  pendingCompute = null;
  clearTimeout(deferredAnalysisTimer);
  clearTimeout(deferredStatisticsTimer);
  deferredAnalysisTimer = null;
  deferredStatisticsTimer = null;
  for (const key of [
    "trajectory", "heatmap", "direction", "polar", "heading",
    "metrics", "roi", "statistics", "transition", "windows",
  ]) {
    delete products[key];
  }
  if (polarRenderer) polarRenderer.statistics = null;
  if (metricsRenderer) metricsRenderer.statistics = null;
  byId("download-choice-button").disabled = true;
  byId("roi-choice-summary").textContent = "Refreshing target counts for the active subset…";
  byId("statistics-content").innerHTML = '<div class="analysis-empty">Refreshing inferential statistics and summary tables…</div>';
  byId("windows-content").innerHTML = '<div class="analysis-empty">Refreshing spatial window summaries…</div>';
}

function invalidateCurtainProducts() {
  cancelPendingReport();
  clearTimeout(computeTimer);
  computeTimer = null;
  scheduledScope = null;
  scheduledExtra = {};
  pendingCompute = null;
  currentDataEpoch += 1;
  latestRequest += 1;
  clearTimeout(deferredAnalysisTimer);
  clearTimeout(deferredStatisticsTimer);
  deferredAnalysisTimer = null;
  deferredStatisticsTimer = null;
  for (const key of [
    "heatmap", "direction", "polar", "heading", "metrics",
    "roi", "statistics", "transition", "windows",
  ]) {
    delete products[key];
  }
  if (polarRenderer) polarRenderer.statistics = null;
  if (metricsRenderer) metricsRenderer.statistics = null;
  byId("download-choice-button").disabled = true;
  byId("roi-choice-summary").textContent = "Open Targets to calculate counts for the current curtain and filters.";
  byId("statistics-content").innerHTML = '<div class="analysis-empty">Open Statistics to calculate inference for the current curtain and filter intersection.</div>';
  byId("windows-content").innerHTML = '<div class="analysis-empty">Open Windows to calculate summaries for the current curtain and filter intersection.</div>';
}

function deferredPanelEstimate() {
  return Math.max(
    1,
    Number(lastSummary?.panels)
      || (byId("group-by")?.value === "config" && byId("mirror-pool")?.checked
        ? datasetHeader?.categories?.mirrorConfig?.length
        : datasetHeader?.categories?.[byId("group-by")?.value]?.length)
      || 1,
  );
}

function armDeferredStatistics(delayOverride = null) {
  clearTimeout(deferredStatisticsTimer);
  deferredStatisticsTimer = null;
  const panels = deferredPanelEstimate();
  const statisticsDelay = delayOverride ?? (panels > 8 ? 240 : 120);
  const epochAtArm = currentDataEpoch;
  deferredStatisticsTimer = setTimeout(() => {
    deferredStatisticsTimer = null;
    if (!workerReady || !datasetHeader || epochAtArm !== currentDataEpoch) return;
    if (reportRequestId != null || reportCapturing) return;
    if (hasActivePrimaryWork() || workerBusy || pendingCompute) {
      armDeferredStatistics(120);
      return;
    }
    if (!products.statistics) {
      scheduleCompute("statistics", 0, {quiet: true});
    }
  }, statisticsDelay);
}

// Bug #15 fix: Cut background / statistics idle delay from 16–75s down to 140–260ms,
// sequenced strictly after primary visible-view completion so deferred passes never preempt live views.
function armDeferredAnalysis(delayOverride = null) {
  clearTimeout(deferredAnalysisTimer);
  clearTimeout(deferredStatisticsTimer);
  deferredAnalysisTimer = null;
  deferredStatisticsTimer = null;
  const panels = deferredPanelEstimate();
  const analysisDelay = delayOverride ?? (panels > 8 ? 260 : 140);
  const epochAtArm = currentDataEpoch;
  deferredAnalysisTimer = setTimeout(() => {
    deferredAnalysisTimer = null;
    if (!workerReady || !datasetHeader || epochAtArm !== currentDataEpoch) return;
    if (reportRequestId != null || reportCapturing) return;
    if (hasActivePrimaryWork() || workerBusy || pendingCompute) {
      armDeferredAnalysis(120);
      return;
    }
    const bgNeeded = ["polar", "heading", "metrics", "roi", "windows"].some(k => !products[k]);
    if (bgNeeded) {
      scheduleCompute("background", 0, {quiet: true, chainStatistics: true});
    } else if (!products.statistics) {
      armDeferredStatistics(60);
    }
  }, analysisDelay);
}

function scheduleDataUpdate(delay = 0) {
  if (!workerReady || !datasetHeader) return;
  invalidateDerivedProducts();
  scheduleCompute(scopeForCurrentView(), delay, {armDeferredOnComplete: true});
  refreshActiveFilterPills();
}

const requestScopes = new Map();

function queueCompute(scope, extra = {}) {
  const requestId = ++latestRequest;
  if (requestScopes.size > 64) {
    requestScopes.delete(requestScopes.keys().next().value);
  }
  requestScopes.set(requestId, {
    scope,
    quiet: Boolean(extra.quiet),
    dataEpoch: currentDataEpoch,
    armDeferredOnComplete: Boolean(extra.armDeferredOnComplete),
    chainStatistics: Boolean(extra.chainStatistics),
  });
  pendingCompute = {type: "compute", requestId, state: collectState(), scope, ...extra};
  if (!extra.liveRefresh) persistState();
  if (!extra.quiet && !extra.liveRefresh) {
    setStatus(
      "working",
      scope === "full" ? "Updating analysis" : "Refreshing view",
      "The retained table is running in a browser worker; the page remains interactive.",
    );
  }
  flushCompute();
  return requestId;
}

let reportRequestId = null;
let reportCapturing = false;
let pngRequestId = null;
let svgRequestId = null;
let copyRequestId = null;

function cancelPendingReport() {
  if (pngRequestId != null) {
    if (pendingCompute?.requestId === pngRequestId) pendingCompute = null;
    pngRequestId = null;
    byId("download-plot-button").disabled = false;
  }
  if (typeof svgRequestId !== "undefined" && svgRequestId != null) {
    if (pendingCompute?.requestId === svgRequestId) pendingCompute = null;
    svgRequestId = null;
    if (byId("download-svg-button")) byId("download-svg-button").disabled = false;
  }
  if (typeof copyRequestId !== "undefined" && copyRequestId != null) {
    if (pendingCompute?.requestId === copyRequestId) pendingCompute = null;
    copyRequestId = null;
    if (byId("copy-plot-button")) byId("copy-plot-button").disabled = false;
  }
  if (reportRequestId == null) return;
  if (pendingCompute?.requestId === reportRequestId) pendingCompute = null;
  reportRequestId = null;
  byId("export-button").disabled = !datasetHeader;
  byId("export-button").textContent = "Export native report";
}

function flushCompute() {
  if (!workerReady || workerBusy || !pendingCompute) return;
  const message = pendingCompute;
  pendingCompute = null;
  workerBusy = true;
  inFlightQuiet = Boolean(message.quiet);
  worker.postMessage(message);
}

const panelPlotSpecs = [
  ["trajectory", "trajectory-plot"],
  ["heatmap", "heatmap-plot"],
  ["direction", "direction-plot"],
  ["transition", "transition-plot"],
  ["polar", "polar-plot"],
  ["heading", "heading-plot"],
];

function sizePanelPlot(host, product) {
  if (!host || !product) return;
  const panelCount = Math.max(1, Number(product.panelCount) || 1);
  const requested = Math.max(1, Number(product.columns) || numberValue("panel-columns", 2));
  const columns = Math.min(panelCount, requested);
  const rows = Math.max(1, Math.ceil(panelCount / columns));
  const explicitHeight = byId("plot-host-height")?.value || "auto";

  const isCompare = currentView === "compare" && host.closest("#explore-section");
  const isHeading = host.id === "heading-plot";
  let gridHeight;
  if (explicitHeight !== "auto" && !isCompare) {
    const baseH = Math.max(420, Number(explicitHeight) || 720);
    gridHeight = rows <= 2 ? baseH : Math.round(rows * Math.max(320, baseH / 2));
  } else if (isCompare) {
    const compareAvailable = Math.max(520, innerHeight - 126);
    const quadHeight = Math.max(250, Math.floor((compareAvailable - 14) / 2));
    gridHeight = rows <= 2 ? quadHeight : Math.round(rows * Math.max(240, quadHeight / 2));
  } else {
    const chrome = isHeading ? 142 : (host.id === "trajectory-plot" ? 164 : 152);
    const available = Math.max(500, innerHeight - chrome);
    if (rows <= 2) {
      gridHeight = available;
    } else {
      const rowHeight = Math.round(Math.max(330, Math.min(430, available / 2)));
      gridHeight = rows * rowHeight;
    }
  }

  host.dataset.panelGrid = "true";
  host.dataset.panelCount = String(panelCount);
  host.dataset.panelColumns = String(columns);
  host.dataset.panelRows = String(rows);
  host.style.setProperty("--panel-grid-height", `${gridHeight}px`);
}

function updatePanelGridSizing() {
  for (const [productName, hostId] of panelPlotSpecs) {
    sizePanelPlot(byId(hostId), products[productName]);
  }
}

function updateColumns() {
  const columns = numberValue("panel-columns");
  for (const value of Object.values(products)) {
    if (value && typeof value === "object" && "columns" in value) value.columns = columns;
  }
  updatePanelGridSizing();
  for (const renderer of [...spatialRenderers, polarRenderer, headingRenderer]) {
    renderer?.setColumns?.(columns);
  }
  requestAnimationFrame(updatePanelGridSizing);
  persistState();
}

function applyHeatmapVisuals() {
  if (!heatmapRenderer?.data) return;
  heatmapRenderer.setMetricScale(
    byId("heat-metric").value,
    byId("heat-scale").value,
    byId("heat-range-mode").value,
    optionalNumber("heat-cmin"),
    optionalNumber("heat-cmax"),
  );
}

function applyDirectionVisuals() {
  if (!directionRenderer?.data) return;
  directionRenderer.setVisualOptions({
    metric: byId("flow-metric").value,
    clipMode: byId("flow-range-mode").value,
    clipMin: optionalNumber("flow-cmin"),
    clipMax: optionalNumber("flow-cmax"),
    particleRate: numberValue("particle-rate", 1),
    trailLength: numberValue("trail-length", 1),
    speed: numberValue("flow-speed", 1),
    variability: numberValue("flow-variability", 1),
    colorMode: byId("flow-color-mode").value,
    velocityMode: byId("flow-velocity-mode").value,
  });
}

function applyTransitionVisuals() {
  if (!transitionRenderer?.data) return;
  transitionRenderer.setVisualOptions({
    outcome: byId("transition-outcome").value,
    display: byId("transition-display").value,
    minimumSupport: numberValue("transition-support", 5),
    split: optionalNumber("transition-split"),
    pathWidth: numberValue("transition-path-width", 1.4),
    pathOpacity: numberValue("transition-path-opacity", 0.42),
  });
}

function compactLetters(count, tests = []) {
  let columns = [new Set(Array.from({length: count}, (_, index) => index))];
  for (const test of tests.filter(test => Number(test.adjustedP) < .05)) {
    const next = [];
    for (const column of columns) {
      if (column.has(test.first) && column.has(test.second)) {
        const withoutFirst = new Set(column); withoutFirst.delete(test.first);
        const withoutSecond = new Set(column); withoutSecond.delete(test.second);
        if (withoutFirst.size) next.push(withoutFirst);
        if (withoutSecond.size) next.push(withoutSecond);
      } else next.push(column);
    }
    const unique = [...new Map(next.map(column => [
      [...column].sort((a, b) => a - b).join(","), column,
    ])).values()];
    columns = unique.filter((column, index, all) => !all.some((other, otherIndex) =>
      otherIndex !== index && column.size < other.size && [...column].every(value => other.has(value))));
  }
  const letter = index => index < 26 ? String.fromCharCode(65 + index)
    : `${String.fromCharCode(65 + Math.floor(index / 26) - 1)}${String.fromCharCode(65 + index % 26)}`;
  return Array.from({length: count}, (_, panel) => columns
    .map((column, index) => column.has(panel) ? letter(index) : "").join(""));
}

function renderStatistics(data) {
  const host = byId("statistics-content");
  const metricLabels = {
    distance: "Distance walked",
    displacement: "Net displacement",
    speed: "Median velocity",
    tortuosity: "Local tortuosity",
  };
  const metricCards = data.metrics.map(result => {
    const letters = compactLetters(data.panels.length, result.pairwise);
    const significant = result.pairwise.filter(test => Number(test.adjustedP) < 0.05);
    const rows = significant.length
      ? significant.map(test => `
        <tr><td>${escapeHtml(data.panels[test.first])}</td><td>${escapeHtml(data.panels[test.second])}</td>
        <td><span class="stat-pill significant">${formatP(test.adjustedP)}</span></td></tr>`).join("")
      : `<tr><td colspan="3">No Holm-adjusted pairwise differences at α = .05.</td></tr>`;
    return `<article class="statistics-card"><h3>${escapeHtml(metricLabels[result.metric] || result.metric)}</h3>
      <small>Kruskal–Wallis H(${result.omnibus.df}) = ${formatNumber(result.omnibus.h, 1)} · p ${formatP(result.omnibus.p)} · groups ${letters.join(" / ")} · n ${result.counts.join(" / ")}</small>
      <table><thead><tr><th>Panel</th><th>Panel</th><th>Holm p</th></tr></thead><tbody>${rows}</tbody></table></article>`;
  }).join("");
  const circularLetters = compactLetters(data.panels.length, data.circularPairwise);
  // Bug #14 fix: format Rayleigh R to 2 decimals via formatResultantR (never round 0.96 -> 1)
  const rayleighRows = data.rayleigh.map(result => `<tr><td>${escapeHtml(data.panels[result.panel])}</td><td>${result.p < 0.05 ? escapeHtml(circularLetters[result.panel]) : "—"}</td><td>${formatNumber(result.n, 0)}</td><td>${formatNumber(result.angle, 1)}°</td><td>${formatResultantR(result.r, 2)}</td><td><span class="stat-pill ${result.p < 0.05 ? "significant" : ""}">${formatP(result.p)}${result.p < 0.001 ? " ***" : result.p < 0.01 ? " **" : result.p < 0.05 ? " *" : ""}</span></td></tr>`).join("");
  const circularRows = (data.circularPairwise || []).map(test => `<tr><td>${escapeHtml(data.panels[test.first])}</td><td>${escapeHtml(data.panels[test.second])}</td><td>${formatNumber(test.difference, 1)}°</td><td><span class="stat-pill ${test.adjustedP < 0.05 ? "significant" : ""}">${test.comparable === false ? "not directional" : formatP(test.adjustedP)}</span></td></tr>`).join("");
  const audit = lastSummary?.filterAudit || [];
  const sourceRows = Math.max(1, Number(audit[0]?.rows) || 1);
  const sourceSegments = Math.max(1, Number(audit[0]?.segments) || 1);
  const auditRows = audit.map((stage, index) => {
    const previous = audit[Math.max(0, index - 1)] || stage;
    const rows = Number(stage.rows) || 0;
    const segments = Number(stage.segments) || 0;
    const removed = index ? Math.max(0, (Number(previous.rows) || 0) - rows) : 0;
    const retained = Math.max(0, Math.min(100, (rows / sourceRows) * 100));
    const replicateRetained = Math.max(0, Math.min(100, (segments / sourceSegments) * 100));
    return `<tr title="${escapeHtml(`${stage.label}: ${stage.detail || "Applied"}`)}"><td><b>${escapeHtml(stage.label)}</b><small>${escapeHtml(stage.detail || "Applied")}</small></td>
      <td>${formatCount(segments)} / ${formatCount(sourceSegments)}<small>${formatNumber(replicateRetained, 1)}%</small></td>
      <td>${formatCount(rows)} / ${formatCount(sourceRows)}<small>${formatNumber(retained, 1)}%</small></td>
      <td>${index ? `−${formatCount(removed)}` : "—"}</td></tr>`;
  }).join("");
  const auditCard = `<article class="statistics-card filter-statistics-card"><details class="statistics-audit-details"><summary><span>Included-data audit</span><small>${formatCount(audit[audit.length - 1]?.segments ?? 0)} / ${formatCount(sourceSegments)} replicates · ${formatCount(audit[audit.length - 1]?.rows ?? 0)} / ${formatCount(sourceRows)} rows</small></summary>
    <p class="control-note">Every inferential test above uses the final intersection shown here. Replicates are exact Source file × Trial × Step segments.</p>
    <table><thead><tr><th>Filter and setting</th><th>Replicates retained</th><th>Rows retained</th><th>Rows removed here</th></tr></thead><tbody>${auditRows}</tbody></table></details></article>`;
  host.innerHTML = `<div class="statistics-grid">${metricCards}<article class="statistics-card"><h3>Circular direction</h3>
    <small>Rayleigh stars show non-uniformity; letters summarize Holm-adjusted mean-angle comparisons among directional groups.</small>
    <table><thead><tr><th>Panel</th><th>Group</th><th>n</th><th>Mean</th><th>R</th><th>Rayleigh p</th></tr></thead><tbody>${rayleighRows}</tbody></table>
    <table><thead><tr><th>Panel</th><th>Panel</th><th>Δ mean</th><th>Holm p</th></tr></thead><tbody>${circularRows || '<tr><td colspan="4">At least two directional panels are needed.</td></tr>'}</tbody></table></article>
    <article class="statistics-card"><h3>Method</h3><small>${escapeHtml(data.method)}</small><p class="control-note">Inferential work is calculated on demand in the browser worker, so trajectory interaction and playback remain responsive.</p></article>${auditCard}</div>`;
  inspectorTable?.renderSummaryTable(data);
}

function renderChoiceSummary(roi) {
  const host = byId("roi-choice-summary");
  if (!host) return;
  const wasMethodsOpen = Boolean(host.querySelector?.(".methods-strip")?.open);
  const choices = roi.choice || [];
  const pct = value => Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—";
  host.innerHTML = `<div class="choice-summary-grid">${choices.map(item => `
    <article class="statistics-card"><h3>${escapeHtml(roi.panelNames?.[item.panel] || `Panel ${item.panel + 1}`)}</h3>
      <div class="choice-counts"><div class="choice-count" data-side="left"><b>${formatCount(item.left)}</b><span>Left first</span></div><div class="choice-count" data-side="right"><b>${formatCount(item.right)}</b><span>Right first</span></div></div>
      <p>${formatCount(item.informative)} decisive / ${formatCount(item.total)} trials · ${formatCount(item.neither)} neither · ${formatCount(item.ambiguous)} simultaneous</p>
      <p>Right fraction <b>${pct(item.rightFraction)}</b> · exact 95% CI ${pct(item.ciLow)}–${pct(item.ciHigh)}</p>
      <p>Two-sided binomial p <b>${formatP(item.pValue)}</b> · expected right ${pct(item.nullProbability)} · Holm p ${formatP(item.adjustedP)}</p>
      <small>Ever reached: left ${formatCount(item.leftReached)} · right ${formatCount(item.rightReached)} · both ${formatCount(item.bothReached)}${item.noTargets ? ` · ${formatCount(item.noTargets)} without target metadata` : ""}</small>
    </article>`).join("")}</div>
    <details class="methods-strip"${wasMethodsOpen ? " open" : ""}>
      <summary>
        <span class="methods-pill">Methods</span>
        <span class="methods-headline">Continuous chord–circle ROI entry · exact 95% Clopper–Pearson CI · Holm-adjusted two-sided binomial p</span>
        <span class="methods-expand-hint">Details</span>
      </summary>
      <div class="methods-grid">
        <div class="methods-item"><b>Segment &amp; denominator</b><p>Each replicate is a unique <code>SourceFile + Trial + Step</code> segment. Choice fractions use quality- and curtain-filtered trials before reached-only or tail-trim masks.</p></div>
        <div class="methods-item"><b>Continuous chord span</b><p>Analytic line-segment/circle intersection detects exact sub-frame first L/R entries and integrates per-sample <code>rowDt</code> residence seconds.</p></div>
        <div class="methods-item"><b>Exact binomial &amp; CI</b><p>Two-sided exact binomial test of <code>R / (L + R)</code> against expected right fraction (ties &amp; unreached excluded), exact 95% Clopper–Pearson CI, and Holm adjustment across panels.</p></div>
      </div>
    </details>`;
  byId("download-choice-button").disabled = !choices.length;
}

function exportChoiceCounts() {
  if (loadingDataset) return;
  const roi = products.roi;
  if (!roi?.choice?.length) return;
  const columns = [
    "panel", "total", "left", "right", "ambiguous", "neither", "informative",
    "leftReached", "rightReached", "bothReached", "noTargets", "rightFraction",
    "nullProbability", "pValue", "adjustedP", "ciLow", "ciHigh",
  ];
  const cell = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const rows = roi.choice.map(item => columns.map(key => cell(key === "panel"
    ? roi.panelNames?.[item.panel]
    : (Number.isFinite(item[key]) ? item[key] : ""))).join(","));
  downloadBlob(
    new Blob([[columns.join(","), ...rows].join("\r\n")], {type: "text/csv;charset=utf-8"}),
    `daarideepa-target-counts-${new Date().toISOString().slice(0, 10)}.csv`,
  );
}

function renderWindows(data) {
  const host = byId("windows-content");
  const cards = data.panels.map((panelName, panel) => {
    const summaries = data.summaries.filter(item => item.panel === panel);
    const inference = data.paired.find(item => item.panel === panel);
    const rows = summaries.map(item => `<tr><td>${escapeHtml(data.windows[item.window].name)}</td><td>${formatCount(item.segments)}</td><td>${formatNumber(item.seconds, 1)}</td><td>${formatNumber(item.distance, 1)}</td><td>${formatNumber(item.angle, 1)}° / ${formatResultantR(item.r, 2)}</td></tr>`).join("");
    return `<article class="statistics-card"><h3>${escapeHtml(panelName)}</h3><small>Totals inside each editable spatial rectangle.</small>
      <table><thead><tr><th>Window</th><th>Segments</th><th>Seconds</th><th>Path</th><th>Direction / R</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="control-note">Paired residence p <span class="stat-pill ${inference?.residence?.p < 0.05 ? "significant" : ""}">${formatP(inference?.residence?.p)}</span> · paired path p <span class="stat-pill ${inference?.distance?.p < 0.05 ? "significant" : ""}">${formatP(inference?.distance?.p)}</span></p></article>`;
  }).join("");
  host.innerHTML = `<div class="statistics-grid">${cards}<article class="statistics-card"><h3>Window geometry</h3>
    <table><thead><tr><th>Window</th><th>X</th><th>Z</th></tr></thead><tbody>${data.windows.map(window => `<tr><td>${escapeHtml(window.name)}</td><td>${formatNumber(window.xmin, 1)} to ${formatNumber(window.xmax, 1)}</td><td>${formatNumber(window.zmin, 1)} to ${formatNumber(window.zmax, 1)}</td></tr>`).join("")}</tbody></table><p class="control-note">${escapeHtml(data.method)}</p></article></div>`;
}

function renderProducts(incoming, summary, quiet = false, completedScope = null) {
  lastSummary = summary;
  const isPooledOverview = currentView === "compare" && byId("overview-grouping")?.value === "pooled";
  const skipUnpooledPolar = Boolean(
    isPooledOverview
    && completedScope
    && !["overview", "full", "overviewPreview"].includes(completedScope)
  );
  if (skipUnpooledPolar && incoming.polar) {
    const {polar: _ignoredPolar, ...restIncoming} = incoming;
    Object.assign(products, restIncoming);
  } else {
    Object.assign(products, incoming);
  }
  if (liveMode) {
    document.body.dataset.liveEmpty = String(!(datasetHeader?.counts?.retainedRows > 0));
  }
  if (!quiet) {
    datasetSummary(summary);
    renderFilterAudit(summary.filterAudit || [], byId, formatNumber);
    if (summary.segmentOptions) {
      playback.populatePlaybackSegments(summary.segmentOptions);
    }
    playback.updatePlaybackLimit(summary.durationSummary);
    if (summary.panelKeys) renderPanelOrder(summary.panelKeys);
    inspectorTable?.renderSummaryTable(products.statistics || null);
    if (Number.isInteger(uiStore.pinnedSegment) && uiStore.pinnedSegment >= 0 && workerReady && worker) {
      worker.postMessage({
        type: "inspectSegment",
        requestId: ++latestInspectRequest,
        seg: uiStore.pinnedSegment,
        preserveMinimized: true,
      });
    }
  }
  applyFlightEmphasis(false);
  const preserve = Boolean(sharedView) && (recipeViewportPending || (liveMode ? liveViewFixed : !newDataset));
  if (incoming.trajectory && trajectoryRenderer) {
    incoming.trajectory.columns = numberValue("panel-columns");
    trajectoryRenderer.setData(incoming.trajectory, preserve);
    trajectoryRenderer.setLineStyle(numberValue("trajectory-width", 1.35), numberValue("trajectory-opacity", 0.56));
    trajectoryRenderer.setObservationWindows(byId("window-show").checked ? observationWindows() : []);
    playback.updatePlaybackScope();
    if (preserve) trajectoryRenderer.setView(sharedView, false);
    else sharedView = {...trajectoryRenderer.view};
    syncView(sharedView, trajectoryRenderer);
    updateTrajectorySummary(applyLocalRingObserver(false));
    if (uiStore.soloSegment != null || uiStore.pinnedSegment != null) {
      inspectorTable?.highlightSegmentOnPaths(uiStore.pinnedSegment);
    }
  }
  if (incoming.heatmap && heatmapRenderer) {
    incoming.heatmap.columns = numberValue("panel-columns");
    heatmapRenderer.setData(incoming.heatmap, liveMode ? preserve || Boolean(incoming.trajectory) : Boolean(sharedView));
    if (liveMode && !preserve && !incoming.trajectory) syncView(heatmapRenderer.view, heatmapRenderer);
    applyHeatmapVisuals();
    if (sharedView) heatmapRenderer.setView(sharedView, false);
  }
  if (incoming.direction && directionRenderer) {
    incoming.direction.columns = numberValue("panel-columns");
    directionRenderer.setData(incoming.direction, liveMode ? preserve || Boolean(incoming.trajectory) || Boolean(incoming.heatmap) : Boolean(sharedView));
    if (liveMode && !preserve && !incoming.trajectory && !incoming.heatmap) syncView(directionRenderer.view, directionRenderer);
    applyDirectionVisuals();
    if (sharedView) directionRenderer.setView(sharedView, false);
  }
  if (incoming.polar && polarRenderer && !skipUnpooledPolar) {
    incoming.polar.columns = numberValue("panel-columns");
    if (currentView === "polar" || currentView === "compare") polarRenderer.setData(incoming.polar);
    else polarRenderer.data = incoming.polar;
    const polarMode = byId("polar-mode").value;
    byId("polar-summary").textContent = polarMode === "density"
      ? "Circular density of all retained headings in the selected trial-time window"
      : `${formatCount(incoming.polar.units)} ${byId("stats-unit").value === "animal" ? "animal" : "replicate"} resultants retained by the quality gates`;
  }
  if (incoming.heading && headingRenderer) {
    incoming.heading.columns = numberValue("panel-columns");
    if (currentView === "heading") headingRenderer.setData(incoming.heading);
    else headingRenderer.data = incoming.heading;
  }
  if (incoming.metrics && metricsRenderer) {
    if (currentView === "metrics") metricsRenderer.setData(incoming.metrics);
    else metricsRenderer.data = incoming.metrics;
  }
  if (incoming.statistics) {
    renderStatistics(incoming.statistics);
    const polarPanelMismatch = isPooledOverview
      && polarRenderer?.data
      && incoming.statistics.panels?.length !== polarRenderer.data.panelCount;
    if (polarPanelMismatch) {
      if (polarRenderer) polarRenderer.statistics = null;
    } else if (currentView === "polar" || currentView === "compare") {
      polarRenderer?.setStatistics?.(incoming.statistics);
    } else if (polarRenderer) {
      polarRenderer.statistics = incoming.statistics;
    }
    if (currentView === "metrics") metricsRenderer?.setStatistics?.(incoming.statistics);
    else if (metricsRenderer) metricsRenderer.statistics = incoming.statistics;
  }
  if (incoming.windows) renderWindows(incoming.windows);
  if (incoming.transition && transitionRenderer) {
    incoming.transition.columns = numberValue("panel-columns");
    transitionRenderer.setData(incoming.transition, liveMode ? preserve : Boolean(sharedView));
    if (liveMode && !preserve) syncView(transitionRenderer.view, transitionRenderer);
    transitionRenderer.clearTrajectoryOverlay();
    transitionSelectionActive = false;
    applyTransitionVisuals();
    if (sharedView) transitionRenderer.setView(sharedView, false);
  }
  if (incoming.roi && roiRenderer) {
    if (currentView === "roi") roiRenderer.setData(incoming.roi);
    else roiRenderer.data = incoming.roi;
    byId("roi-summary").textContent = `${formatCount(incoming.roi.baseSegments)} quality-filtered segments contribute to fraction and residence denominators.`;
    renderChoiceSummary(incoming.roi);
  }
  if (incoming.diagnostics) {
    velocityHistogram?.setData?.(incoming.diagnostics.velocity);
    displacementHistogram?.setData?.(incoming.diagnostics.displacement);
  }
  if (incoming.filterHistograms) {
    for (const [key, histogram] of Object.entries(incoming.filterHistograms)) {
      rangeControls.get(key)?.setHistogram(histogram);
    }
  }
  const fraction = numberValue("trial-fraction", 100) / 100;
  trajectoryRenderer?.setFraction?.(fraction);
  polarRenderer?.setFraction?.(fraction);
  headingRenderer?.setFraction?.(fraction);
  applyAnimalVisibility();
  for (const renderer of spatialRenderers) {
    renderer.setRoisVisible?.(byId("roi-show").checked);
    renderer.setGridVisible?.(byId("spatial-grid").checked);
    renderer.setMarginalsVisible?.(byId("show-marginals").checked);
  }
  updatePanelGridSizing();
  requestAnimationFrame(() => requestAnimationFrame(updatePanelGridSizing));
  if (incoming.trajectory || incoming.heatmap || incoming.direction || incoming.transition) {
    recipeViewportPending = false;
  }
  newDataset = false;
}

function handleWorkerMessage(event) {
  const message = event.data;
  if (message.type === "ready") {
    workerReady = true;
    if (datasetHeader && Number.isFinite(message.medianDt) && message.medianDt > 0) {
      datasetHeader.medianDtMs = message.medianDt * 1000;
    }
    if (message.live) {
      queueCompute(scopeForCurrentView(), {liveRefresh: true});
      return;
    }
    datasetSummary();
    applyButton.disabled = false;
    byId("export-button").disabled = false;
    setStatus("working", "Preparing visible view", "The current layer is calculated first; other analyses refresh immediately afterward.");
    scheduleDataUpdate(0);
    return;
  }
  if (message.type === "result") {
    workerBusy = false;
    inFlightQuiet = false;
    const reqMeta = requestScopes.get(message.requestId) || null;
    const completedScope = typeof reqMeta === "string" ? reqMeta : (reqMeta?.scope || null);
    requestScopes.delete(message.requestId);
    const latestMeta = requestScopes.get(latestRequest) || null;
    const sameEpochNonObsolete = Boolean(
      reqMeta
      && typeof reqMeta === "object"
      && reqMeta.dataEpoch === currentDataEpoch
      && !reqMeta.quiet
      && latestMeta
      && typeof latestMeta === "object"
      && latestMeta.dataEpoch === currentDataEpoch
      && latestMeta.quiet
    );
    if (message.requestId === latestRequest || sameEpochNonObsolete) {
      displayedRequest = Math.max(displayedRequest, message.requestId);
      renderProducts(message.products, message.summary, message.quiet, completedScope);
      const clearStaleWorking = message.quiet && statusDock?.classList.contains("working") && !pendingCompute;
      if ((!message.quiet || clearStaleWorking) && !liveMode) {
        setStatus(
          "ready",
          "Ready for exploration",
          `${formatCount(message.summary.visibleRows)} points · ${formatCount(message.summary.visibleSegments)} segments · worker filter ${message.summary.filterMs.toFixed(0)} ms`,
        );
      }
      if (reqMeta && typeof reqMeta === "object" && reqMeta.dataEpoch === currentDataEpoch) {
        if (reqMeta.armDeferredOnComplete) armDeferredAnalysis(80);
        else if (reqMeta.chainStatistics && !products.statistics) armDeferredStatistics(60);
      }
      if (message.requestId === reportRequestId) {
        reportRequestId = null;
        void runReportCapture();
      }
      if (message.requestId === pngRequestId) {
        pngRequestId = null;
        byId("download-plot-button").disabled = false;
        void downloadActivePlot();
      }
      if (message.requestId === svgRequestId) {
        svgRequestId = null;
        if (byId("download-svg-button")) byId("download-svg-button").disabled = false;
        downloadActiveSvg();
      }
      if (message.requestId === copyRequestId) {
        copyRequestId = null;
        if (byId("copy-plot-button")) byId("copy-plot-button").disabled = false;
        void copyActivePlot();
      }
    }
    flushCompute();
    return;
  }
  if (message.type === "inspect-result" || message.type === "inspectSegment-result") {
    const payload = message.detail || message.match || null;
    if (!payload && transitionSelectionActive) {
      clearTransitionSelection();
      return;
    }
    inspectorTable?.showPinnedTrial(
      payload,
      Number.isInteger(message.seg) ? message.seg : null,
      {preserveMinimized: Boolean(message.preserveMinimized)},
    );
    return;
  }
  if (message.type === "transition-inspect-result") {
    transitionSelectionActive = true;
    transitionRenderer?.setTrajectoryOverlay?.(products.trajectory, message.segments, {
      panel: message.panel,
      ix: message.ix,
      iz: message.iz,
    });
    byId("segment-inspector").textContent = `${formatCount(message.segments.length)} unique segments entered the selected transition cell at X ${formatNumber(message.x, 1)}, Z ${formatNumber(message.z, 1)}. Click unsupported white space to clear.`;
    if (message.segments?.length === 1) {
      inspectorTable?.showPinnedTrial(null, message.segments[0]);
    }
    setStatus("ready", "Transition paths selected", `${formatCount(message.segments.length)} unique segments entered the selected cell.`);
    return;
  }
  if (message.type === "error") {
    workerBusy = false;
    cancelPendingReport();
    setStatus("error", "Browser analysis failed", String(message.error).split("\n")[0]);
    console.error(message.error);
    flushCompute();
  }
}

let sourceBrowser = null;

/**
 * Bug #3 fix: Zero-Zombie Atomic Load Lifecycle!
 * Never terminate the active worker or wipe mounted plots until `/api/load`
 * succeeds and `parseBinaryPayload` validates the new dataset buffer.
 */
async function loadDatasetFromRequest({requestFactory, sourceValue = "", restoreUrl = false, workingTitle, workingDetail}) {
  if (liveMode) return;
  cancelPendingReport();
  const epoch = ++loadEpoch;
  loadingDataset = true;
  loadController?.abort();
  loadController = new AbortController();
  sourceBrowser?.showSourceError("");

  setStatus(
    "working",
    workingTitle || "Loading and preprocessing",
    workingDetail || "Python is applying the trusted loader once, then packaging typed browser columns.",
  );
  setLoadProgress(6);
  const progressTimer = setInterval(() => {
    const progress = byId("load-progress");
    if (!progress || progress.hidden) return;
    progress.value = Math.min(72, progress.value + Math.max(0.25, (76 - progress.value) * 0.02));
  }, 180);

  byId("load-button").disabled = true;
  applyButton.disabled = true;
  byId("export-button").disabled = true;

  try {
    const response = await requestFactory(loadController.signal);
    if (epoch !== loadEpoch) return;
    if (!response.ok) {
      const errBody = await response.json().catch(() => ({error: `HTTP ${response.status}`}));
      throw new Error(errBody.error || `Load failed with HTTP ${response.status}`);
    }
    setLoadProgress(78);
    const resolvedSource = response.headers.get("X-Resolved-Source") || sourceValue;
    const buffer = await response.arrayBuffer();
    if (epoch !== loadEpoch) return;
    setLoadProgress(92);

    // Parse header and extract compact main-thread segment catalog BEFORE touching existing worker!
    const parsed = parseBinaryPayload(buffer);
    const nextCatalog = extractSegmentCatalog(parsed.header, buffer, parsed.bodyOffset);

    // Commit atomic swap now that the new payload is 100% verified
    playback.stopPlayback(true);
    clearTimeout(computeTimer);
    computeTimer = null;
    clearTimeout(deferredAnalysisTimer);
    clearTimeout(deferredStatisticsTimer);
    deferredAnalysisTimer = null;
    deferredStatisticsTimer = null;
    if (worker) worker.terminate();
    worker = null;
    workerReady = false;
    workerBusy = false;
    inFlightQuiet = false;
    currentDataEpoch += 1;
    latestRequest += 1;
    pendingCompute = null;

    datasetHeader = parsed.header;
    uiStore.segmentCatalog = nextCatalog;
    uiStore.soloSegment = null;
    uiStore.excludedSegments.clear();
    inspectorTable?.closePinnedTrial();
    inspectorTable?.refreshCatalogLookup();
    if (byId("segment-inspector")) {
      byId("segment-inspector").textContent = "Click near a path to inspect its exact segment.";
    }

    if (resolvedSource) sourceInput.value = resolvedSource;
    byId("source-popover").open = false;
    const welcome = byId("empty-welcome");
    if (welcome) welcome.hidden = true;

    playback.resetForNewDataset(datasetHeader.playbackQuantiles || null);
    products = {};
    sharedView = null;
    recipeViewportPending = false;
    newDataset = true;
    sampleSeed = 0;

    populateControls(restoreUrl);
    void sourceBrowser?.syncLoadedSource(resolvedSource || sourceValue);

    worker = new Worker("/static/worker.js");
    const activeWorker = worker;
    worker.onmessage = event => {
      if (worker === activeWorker) handleWorkerMessage(event);
    };
    worker.onerror = event => {
      workerBusy = false;
      workerReady = false;
      pendingCompute = null;
      cancelPendingReport();
      setStatus("error", "Worker crashed", event.message);
    };
    worker.postMessage({type: "init", header: datasetHeader, buffer, bodyOffset: parsed.bodyOffset}, [buffer]);
    setLoadProgress(100);
    const sourceTag = response.headers.get("X-Source-Label");
    setStatus(
      "working",
      "Data loaded",
      `${formatCount(datasetHeader.counts.retainedRows)} retained rows from ${formatCount(datasetHeader.counts.files)} files${sourceTag ? ` (${sourceTag})` : ""} transferred once. Building local views.`,
    );
  } catch (error) {
    if (epoch === loadEpoch && error?.name !== "AbortError") {
      sourceBrowser?.showSourceError(error.message);
      setStatus("error", "Could not load data", error.message);
    }
  } finally {
    clearInterval(progressTimer);
    if (epoch === loadEpoch) {
      loadingDataset = false;
      setTimeout(() => {
        if (epoch === loadEpoch) setLoadProgress(null);
      }, 400);
      byId("load-button").disabled = false;
      applyButton.disabled = !workerReady;
      byId("export-button").disabled = !workerReady;
    }
  }
}

async function loadDataset(source) {
  if (liveMode) return;
  source = String(source || "").trim();
  if (!source) {
    sourceBrowser?.showSourceError("Enter a CSV path, folder, or recursive glob, or choose a folder below.");
    setStatus("error", "A data source is required", "Enter a CSV, folder, or recursive glob.");
    return;
  }
  const urlSource = new URLSearchParams(location.search).get("source") || "";
  const restoreUrl = initialUrlStateAvailable && urlSource === source;
  initialUrlStateAvailable = false;
  await loadDatasetFromRequest({
    sourceValue: source,
    restoreUrl,
    requestFactory: signal => fetch("/api/load", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({source}),
      signal,
    }),
  });
}

async function loadDroppedFiles(items, folderLabel = "dropped-data") {
  if (liveMode) return;
  initialUrlStateAvailable = false;
  const form = new FormData();
  form.append("folder", folderLabel || "dropped-data");
  for (const item of items) {
    form.append("paths", item.path);
    form.append("files", item.file, item.file.name || item.path.split("/").pop() || "data.csv");
  }
  const csvCount = items.filter(item => /\.csv(?:\.gz)?$/i.test(item.path)).length;
  const jsonCount = items.length - csvCount;
  await loadDatasetFromRequest({
    sourceValue: folderLabel,
    restoreUrl: false,
    workingTitle: `Loading ${folderLabel || "dropped files"}`,
    workingDetail: `Uploading ${formatCount(csvCount)} CSV file${csvCount === 1 ? "" : "s"}${jsonCount ? ` and ${formatCount(jsonCount)} config JSON${jsonCount === 1 ? "" : "s"}` : ""} to the local server.`,
    requestFactory: signal => fetch("/api/load-files", {
      method: "POST",
      body: form,
      signal,
    }),
  });
}

function applyDisplayUnits(redraw = true) {
  setDisplayUnits({
    perData: numberValue("unit-scale", 1),
    name: byId("unit-name").value || "cm",
  });
  const hint = byId("trajectory-hint-text");
  if (hint) {
    const unit = byId("unit-name").value || "cm";
    const scale = numberValue("unit-scale", 1);
    const scaleText = scale === 1 ? `1 data unit = 1 ${unit}` : `1 data unit = ${formatNumber(scale, 3)} ${unit}`;
    hint.textContent = `Drag to pan · wheel to zoom · Shift + wheel scrolls page · double-click resets · click a path to inspect · ${scaleText}`;
  }
  if (redraw) {
    for (const renderer of spatialRenderers) if (renderer?.data) renderer.draw();
    if (metricsRenderer?.data) metricsRenderer.draw(false);
    inspectorTable?.refreshUnits();
  }
}

function applyPlotHostHeight(redraw = true) {
  const value = byId("plot-host-height").value || "auto";
  shell.dataset.plotHeight = value;
  if (value === "auto") shell.style.removeProperty("--plot-host-height");
  else shell.style.setProperty("--plot-host-height", value);
  updatePanelGridSizing();
  if (redraw) {
    requestAnimationFrame(() => {
      for (const renderer of spatialRenderers) {
        if (!renderer?.host) continue;
        const rect = renderer.host.getBoundingClientRect();
        renderer.width = Math.max(1, rect.width);
        renderer.height = Math.max(1, rect.height);
        renderer.resize();
        renderer.draw();
      }
      for (const renderer of [
        polarRenderer, headingRenderer, metricsRenderer, roiRenderer,
        velocityHistogram, displacementHistogram,
      ]) {
        renderer?.chart?.resize?.({animation: {duration: 0}});
        renderer?.draw?.(true);
      }
    });
  }
}

function allChartRenderers() {
  return [
    polarRenderer, headingRenderer, metricsRenderer, roiRenderer,
    velocityHistogram, displacementHistogram,
  ].filter(Boolean);
}

function redrawCharts(preserveZoom = true) {
  const isClean = Boolean(shell?.classList.contains("clean-mode"));
  const hasNativePubHook = "isPublicationMode" in ChartsModule;
  for (const renderer of allChartRenderers()) {
    renderer.chart?.resize?.({animation: {duration: 0}});
    renderer.cleanMode = isClean;
    renderer.publicationMode = isClean;
    if (!hasNativePubHook && typeof renderer.setCleanMode !== "function") {
      renderer.exportMode = isClean;
    }
    if (renderer.data) {
      renderer.draw?.(preserveZoom);
      if (isClean && !hasNativePubHook && typeof renderer.setCleanMode !== "function" && renderer.chart) {
        const opt = renderer.chart.getOption?.();
        if (opt && Array.isArray(opt.dataZoom) && opt.dataZoom.some(dz => dz?.type === "slider")) {
          renderer.chart.setOption({
            toolbox: {show: false},
            dataZoom: opt.dataZoom.map(dz => (dz?.type === "slider" ? {...dz, show: false} : dz)),
          });
        }
      }
    }
  }
}

function redrawForPixelRatio() {
  for (const renderer of spatialRenderers) {
    if (!renderer?.host) continue;
    const rect = renderer.host.getBoundingClientRect();
    renderer.width = Math.max(1, rect.width);
    renderer.height = Math.max(1, rect.height);
    renderer.resize();
    renderer.draw();
  }
  redrawCharts(true);
}

function installDevicePixelRatioWatcher() {
  let dpr = window.devicePixelRatio || 1;
  const arm = () => {
    const media = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => {
      media.removeEventListener?.("change", onChange);
      arm();
      if ((window.devicePixelRatio || 1) !== dpr) {
        dpr = window.devicePixelRatio || 1;
        redrawForPixelRatio();
      }
    };
    if (media.addEventListener) media.addEventListener("change", onChange);
    else media.addListener?.(onChange);
  };
  arm();
  visualViewport?.addEventListener("resize", () => {
    if ((window.devicePixelRatio || 1) !== dpr) {
      dpr = window.devicePixelRatio || 1;
      redrawForPixelRatio();
    }
  });
}

function setDashboardView(view, save = true) {
  const allowed = new Set([
    "trajectory", "occupancy", "direction", "polar", "compare",
    "roi", "windows", "heading", "metrics", "statistics", "transitions", "diagnostics",
  ]);
  const previousView = currentView;
  currentView = allowed.has(view) ? view : "trajectory";
  inspectorTable?.syncViewMode(currentView);
  polarRenderer?.setRadialZoomEnabled?.(currentView === "polar" || currentView === "compare");
  const spatial = new Set(["trajectory", "occupancy", "direction", "polar", "transitions", "compare"]);
  if (spatial.has(currentView)) currentLens = currentView;
  byId("explore-section").dataset.lens = currentLens;
  byId("workspace").dataset.activeView = currentView;
  byId("workspace").dataset.spatial = spatial.has(currentView) ? "true" : "false";
  for (const button of document.querySelectorAll("[data-view-button]")) {
    const selected = spatial.has(currentView) ? "trajectory" : currentView;
    button.classList.toggle("active", button.dataset.viewButton === selected);
  }
  for (const button of document.querySelectorAll("[data-layer-button]")) {
    button.classList.toggle("active", button.dataset.layerButton === currentLens);
    button.setAttribute("aria-selected", String(button.dataset.layerButton === currentLens));
  }
  const railView = spatial.has(currentView) ? "trajectory" : currentView;
  document.querySelector(`[data-view-button="${railView}"]`)?.scrollIntoView({
    behavior: "smooth",
    block: "nearest",
    inline: "center",
  });
  const viewMeta = {
    trajectory: ["Paths", "Spatial trajectories"],
    occupancy: ["Occupancy", "Spatial density"],
    direction: ["Flow", "Local direction field"],
    polar: ["Polar", "Trial resultants"],
    roi: ["Targets", "ROI outcomes"],
    heading: ["Heading", "Local trial time"],
    windows: ["Windows", "Spatial subset comparison"],
    metrics: ["Metrics", "Exact segment summaries"],
    statistics: ["Statistics", "Inference & tables"],
    transitions: ["Transitions", "Cell-entry outcomes"],
    diagnostics: ["Diagnostics", "Load-time distributions"],
    compare: ["Overview 2×2", "Linked spatial views"],
  }[currentView] || ["Paths", "Spatial trajectories"];
  byId("view-title").textContent = viewMeta[0];
  byId("view-subtitle").textContent = viewMeta[1];

  const activeSection = spatial.has(currentView) ? "explore-section" : `${currentView}-section`;
  const order = [...document.querySelectorAll("[data-view-button]")].map(button => button.dataset.viewButton);
  const previousRail = spatial.has(previousView) ? "trajectory" : previousView;
  const direction = order.indexOf(railView) >= order.indexOf(previousRail) ? "nav-forward" : "nav-back";
  for (const section of document.querySelectorAll(".plot-section")) {
    section.classList.toggle("active-section", section.id === activeSection);
    section.classList.remove("nav-forward", "nav-back");
    if (section.id === activeSection && previousView !== currentView) section.classList.add(direction);
  }

  const productForView = {
    trajectory: "trajectory",
    occupancy: "heatmap",
    direction: "direction",
    polar: "polar",
    transitions: "transition",
    roi: "roi",
    windows: "windows",
    heading: "heading",
    metrics: "metrics",
    statistics: "statistics",
    diagnostics: "diagnostics",
  }[currentView];

  if (currentView === "statistics" && datasetHeader) {
    inspectorTable?.renderSummaryTable(products.statistics || null);
  }

  if (datasetHeader && (liveMode || currentView === "compare" || previousView === "compare" || !products[productForView])) {
    scheduleCompute(scopeForCurrentView(), 0);
  }

  requestAnimationFrame(() => requestAnimationFrame(() => {
    updatePanelGridSizing();
    const shown = currentView === "compare"
      ? new Set(["trajectory", "occupancy", "direction", "polar"])
      : new Set([currentView]);
    if (shown.has("trajectory")) { trajectoryRenderer?.resize?.(); trajectoryRenderer?.draw?.(); }
    if (shown.has("occupancy")) { heatmapRenderer?.resize?.(); heatmapRenderer?.draw?.(); }
    if (shown.has("direction")) { directionRenderer?.resize?.(); directionRenderer?.draw?.(); }
    if (shown.has("polar")) { polarRenderer?.chart?.resize?.({animation: {duration: 0}}); polarRenderer?.draw?.(); }
    if (shown.has("heading")) { headingRenderer?.chart?.resize?.({animation: {duration: 0}}); headingRenderer?.draw?.(); }
    if (shown.has("metrics")) { metricsRenderer?.chart?.resize?.({animation: {duration: 0}}); metricsRenderer?.draw?.(); }
    if (shown.has("transitions")) { transitionRenderer?.resize?.(); transitionRenderer?.draw?.(); }
    if (shown.has("roi")) { roiRenderer?.chart?.resize?.({animation: {duration: 0}}); roiRenderer?.draw?.(); }
    if (shown.has("diagnostics")) {
      velocityHistogram?.chart?.resize?.({animation: {duration: 0}});
      velocityHistogram?.draw?.();
      displacementHistogram?.chart?.resize?.({animation: {duration: 0}});
      displacementHistogram?.draw?.();
    }
    applyAnimalVisibility();
  }));
  if (save) persistState();
}

function missingProductForExport() {
  if (currentView === "compare") {
    const needed = ["trajectory", "heatmap", "direction", "polar"];
    return needed.some(k => !products[k]) ? "overview" : null;
  }
  const productKey = {
    occupancy: "heatmap",
    direction: "direction",
    transitions: "transition",
    diagnostics: "diagnostics",
    roi: "roi",
    metrics: "metrics",
    heading: "heading",
    polar: "polar",
    trajectory: "trajectory",
  }[currentView];
  return productKey && !products[productKey] ? scopeForCurrentView() : null;
}

async function captureActivePlotDataUrl() {
  if (currentView === "compare") {
    return snapshotOverviewComposite({
      products,
      trajectoryRenderer,
      heatmapRenderer,
      directionRenderer,
      polarRenderer,
      numberValue,
      effectiveDevicePixelRatio,
    });
  }
  const lens = currentView;
  const exports = {
    trajectory: () => snapshotSpatialRenderer(trajectoryRenderer, products.trajectory, numberValue, effectiveDevicePixelRatio),
    occupancy: () => snapshotSpatialRenderer(heatmapRenderer, products.heatmap, numberValue, effectiveDevicePixelRatio),
    direction: () => snapshotSpatialRenderer(directionRenderer, products.direction, numberValue, effectiveDevicePixelRatio),
    transitions: () => snapshotSpatialRenderer(transitionRenderer, products.transition, numberValue, effectiveDevicePixelRatio),
    polar: () => snapshotChart(polarRenderer, numberValue, effectiveDevicePixelRatio, 700, products.polar),
    heading: () => snapshotChart(headingRenderer, numberValue, effectiveDevicePixelRatio, 700, products.heading),
    roi: () => snapshotChart(roiRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4),
    metrics: () => snapshotChart(metricsRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4),
    diagnostics: () => snapshotDiagnosticsComposite(velocityHistogram, displacementHistogram, numberValue, effectiveDevicePixelRatio),
  };
  return exports[lens] ? await exports[lens]() : null;
}

async function downloadActivePlot() {
  if (!workerReady || loadingDataset || reportCapturing) return;
  const missingScope = missingProductForExport();
  if (missingScope) {
    clearTimeout(computeTimer);
    scheduledScope = null;
    byId("download-plot-button").disabled = true;
    setStatus(
      "working",
      missingScope === "overview" ? "Preparing 2×2 overview" : "Preparing current plot",
      "Calculating the active view before rendering the 300-DPI PNG.",
    );
    pngRequestId = queueCompute(missingScope, {quiet: true});
    return;
  }

  const lens = currentView === "compare" ? "overview-2x2" : currentView;
  setStatus(
    "working",
    currentView === "compare" ? "Compositing 2×2 Overview PNG" : "Rendering 300-DPI PNG",
    "Capturing aspect-aware publication plate at 2.5× high-DPI resolution.",
  );
  try {
    const url = await captureActivePlotDataUrl();
    if (!url) throw new Error("Open a rendered plot before exporting it.");
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `daarideepa-${lens}-${new Date().toISOString().slice(0, 10)}.png`;
    anchor.click();
    setStatus("ready", "300-DPI PNG exported", `Saved crisp publication ${lens} plate.`);
  } catch (error) {
    setStatus("error", "PNG export failed", error.message || String(error));
  }
}

async function copyActivePlot() {
  if (!workerReady || loadingDataset || reportCapturing) return;
  const missingScope = missingProductForExport();
  if (missingScope) {
    clearTimeout(computeTimer);
    scheduledScope = null;
    if (byId("copy-plot-button")) byId("copy-plot-button").disabled = true;
    setStatus("working", "Preparing figure for clipboard", "Calculating the active view before copying the PNG.");
    copyRequestId = queueCompute(missingScope, {quiet: true});
    return;
  }

  const lens = currentView === "compare" ? "overview-2x2" : currentView;
  const fallbackName = `daarideepa-${lens}-${new Date().toISOString().slice(0, 10)}.png`;
  try {
    const url = await captureActivePlotDataUrl();
    if (!url) throw new Error("Open a rendered plot before copying it.");
    const res = await writePngDataUrlToClipboard(url, fallbackName);
    if (res.mode === "clipboard") {
      setStatus("ready", "Copied PNG to clipboard", `High-DPI ${lens} figure ready to paste into Keynote, PowerPoint, BioRender, or Illustrator.`);
      showTransientToast("Copied high-DPI PNG", `Ready to paste (${lens}).`);
    } else {
      setStatus("ready", "Clipboard unavailable · PNG downloaded", `Downloaded ${fallbackName} (${res.reason}).`);
      showTransientToast("Clipboard unavailable · PNG saved", fallbackName);
    }
  } catch (error) {
    setStatus("error", "Copy figure failed", error.message || String(error));
  }
}

function downloadActiveSvg() {
  if (!workerReady || loadingDataset || reportCapturing) return;
  if (currentView === "compare") {
    const needed = ["trajectory", "heatmap", "direction", "polar"];
    if (needed.some(k => !products[k])) {
      clearTimeout(computeTimer);
      scheduledScope = null;
      if (byId("download-svg-button")) byId("download-svg-button").disabled = true;
      setStatus("working", "Preparing 2×2 overview for SVG", "Calculating all four spatial layers before compositing the vector SVG.");
      svgRequestId = queueCompute("overview", {quiet: true});
      return;
    }
  } else {
    const productKey = {
      trajectory: "trajectory",
      occupancy: "heatmap",
      direction: "direction",
      transitions: "transition",
      polar: "polar",
      heading: "heading",
      roi: "roi",
      metrics: "metrics",
      diagnostics: "diagnostics",
    }[currentView];
    if (productKey && !products[productKey]) {
      clearTimeout(computeTimer);
      scheduledScope = null;
      if (byId("download-svg-button")) byId("download-svg-button").disabled = true;
      setStatus("working", "Preparing current plot for SVG", "Calculating the active view before exporting SVG.");
      svgRequestId = queueCompute(scopeForCurrentView(), {quiet: true});
      return;
    }
  }
  exportActiveFigureSvg({
    currentView,
    products,
    SpatialModule,
    ChartsModule,
    trajectoryRenderer,
    heatmapRenderer,
    directionRenderer,
    transitionRenderer,
    polarRenderer,
    headingRenderer,
    roiRenderer,
    metricsRenderer,
    velocityHistogram,
    byId,
    numberValue,
    formatNumber,
    effectiveDevicePixelRatio,
    setStatus,
  });
}

function remapCategoryCodes(previous) {
  const code = (key, index) => datasetHeader.categories?.[key]?.indexOf(previous?.[key]?.[index]) ?? -1;
  mirrorRules = mirrorRules.map(rule => {
    const key = rule.groupBy || "config";
    return {...rule, reference: code(key, rule.reference), reflected: code(key, rule.reflected)};
  }).filter(rule => rule.reference >= 0 && rule.reflected >= 0);
  panelOrders = Object.fromEntries(
    Object.entries(panelOrders)
      .filter(([, values]) => Array.isArray(values))
      .map(([key, values]) => {
        if (key === "mirrorConfig") {
          const prevMirror = previous?.mirrorConfig;
          const nextMirror = datasetHeader.categories?.mirrorConfig;
          if (Array.isArray(prevMirror) && Array.isArray(nextMirror)) {
            return [
              key,
              JSON.stringify(prevMirror) === JSON.stringify(nextMirror)
                ? values
                : values.map(index => nextMirror.indexOf(prevMirror[index])).filter(index => index >= 0),
            ];
          }
          return [key, values.filter(index => Number.isInteger(index) && index >= 0)];
        }
        if (key.startsWith("mirror:")) {
          const baseKey = key.slice("mirror:".length);
          const sameBase = JSON.stringify(previous?.[baseKey]) === JSON.stringify(datasetHeader.categories?.[baseKey]);
          return [key, sameBase ? values : []];
        }
        return [
          key,
          JSON.stringify(previous?.[key]) === JSON.stringify(datasetHeader.categories?.[key])
            ? values
            : values.map(index => code(key, index)).filter(index => index >= 0),
        ];
      })
      .filter(([, values]) => values.length > 0),
  );
}

function currentRecipe() {
  return buildViewRecipe(stateContext(), formatNumber);
}

function captureRecipe() {
  if (!datasetHeader) return null;
  const recipe = currentRecipe();
  byId("recipe-json").value = JSON.stringify(recipe, null, 2);
  return recipe;
}

function applyRecipeControls(recipe) {
  const state = recipe?.state || {};
  const viewport = recipe.viewport;
  if (
    viewport
    && ["xmin", "xmax", "zmin", "zmax"].every(key => Number.isFinite(viewport[key]))
    && viewport.xmin < viewport.xmax
    && viewport.zmin < viewport.zmax
  ) {
    liveViewFixed = liveMode;
    recipeViewportPending = true;
    syncView(viewport);
  }
  const filterCodes = state.filters || {};
  for (const key of activeCategoryKeys(datasetHeader)) {
    if (!byId(`filter-${key}`)) continue;
    let selected = Array.isArray(filterCodes[key]) ? filterCodes[key].map(Number) : [];
    const labels = recipe.filtersByLabel?.[key];
    if (Array.isArray(labels)) {
      selected = labels.map(label => datasetHeader.categories[key].indexOf(label)).filter(code => code >= 0);
    }
    setFilterSelection(key, selected, recipe.source !== datasetHeader.pattern || filterCodes[key]?.[0] !== -1);
  }
  for (const [key, ids] of Object.entries(RANGE_IDS)) {
    const values = liveMode
      ? recipe.openRanges?.[key] ?? state.ranges?.[key]
      : (recipe.source === "MATREX live" ? recipe.openRanges?.[key] : state.ranges?.[key]);
    if (!Array.isArray(values)) continue;
    if (liveMode && !recipe.openRanges && recipe.source !== datasetHeader.pattern && !recipe.categoryLabels) continue;
    const integer = key === "trial" || key === "step" || key === "replicate";
    const control = rangeControls.get(key);
    const digits = control?.digits ?? (integer ? 0 : 1);
    for (const [index, id] of ids.entries()) {
      if (values[index] == null) {
        if (liveMode) byId(id).value = "";
      } else {
        byId(id).value = displayRangeBound(values[index], integer, index === 1, digits);
      }
    }
    if (control) {
      control.low.value = values[0] ?? control.low.min;
      control.high.value = values[1] ?? control.high.max;
      control.redraw();
    }
  }
  const valueIds = {
    coordinateSpace: "coordinate-space",
    minSteeringVar: "min-steering-var",
    jumpThreshold: "jump-threshold",
    jumpBufferMs: "jump-buffer",
    minDisplacement: "min-displacement",
    edgeTrim: "edge-trim",
    groupBy: "group-by",
    panelColumns: "panel-columns",
    colorBy: "color-by",
    pointBudget: "point-budget",
    overviewGrouping: "overview-grouping",
    walkThreshold: "walk-threshold",
    binSize: "bin-size",
    boundPercent: "bound-percent",
    angleSource: "angle-source",
    statsUnit: "stats-unit",
    polarValidMin: "polar-valid-min",
    polarMode: "polar-mode",
    roiReach: "roi-reach",
    roiNullProbability: "roi-null-probability",
    ringMatch: "ring-match",
    playbackPercentile: "playback-cap",
    headingMode: "heading-mode",
    headingBin: "heading-bin",
    headingSectors: "heading-sectors",
    transitionAxis: "transition-axis",
    mirrorAxis: "mirror-axis",
    mirrorCoordinate: "mirror-coordinate",
  };
  for (const [key, id] of Object.entries(valueIds)) {
    if (state[key] != null && byId(id)) byId(id).value = state[key];
  }
  applyFlightStateControls(byId, state);
  if (state.excludeEmptyRigs != null) byId("exclude-empty-rigs").checked = Boolean(state.excludeEmptyRigs);
  syncFlightControls();
  applyFlightEmphasis(true);
  syncAngleSourceControls(byId("angle-source").value);

  for (const [key, id] of Object.entries({
    movingOnly: "moving-only",
    mirrorPool: "mirror-pool",
    roiEntered: "roi-entered",
    roiTrim: "roi-trim",
    ringEnabled: "ring-enabled",
    ringContext: "ring-context",
    windowsVisible: "window-show",
    showMarginals: "show-marginals",
  })) {
    if (state[key] != null && !(id === "mirror-pool" && byId(id).disabled)) {
      byId(id).checked = Boolean(state[key]);
    }
  }
  if (state.gridOrigin != null) byId("grid-center-origin").checked = state.gridOrigin !== "edge";
  if (Array.isArray(state.polarR)) {
    byId("polar-r-min").value = state.polarR[0];
    byId("polar-r-max").value = state.polarR[1];
  }
  if (state.labels && typeof state.labels === "object") {
    const categories = recipe.categoryLabels;
    displayNames = categories
      ? Object.fromEntries(Object.entries(datasetHeader.categories).map(([key, labels]) => [
        key,
        labels.map(label => state.labels[key]?.[categories[key]?.indexOf(label)] || label),
      ]))
      : structuredClone(state.labels);
    for (const key of activeCategoryKeys(datasetHeader)) {
      const choices = filterChoices(key);
      for (let index = 0; index < choices.length; index += 1) {
        const caption = choices[index].closest("label")?.querySelector("span[data-code]");
        if (caption) caption.textContent = displayNames[key]?.[index] || datasetHeader.categories[key][index];
      }
    }
  }
  panelOrders = state.panelOrders && typeof state.panelOrders === "object" ? structuredClone(state.panelOrders) : panelOrders;
  if (Array.isArray(state.mirrorRules)) {
    mirrorRules = structuredClone(state.mirrorRules).map(rule => ({...rule, groupBy: rule.groupBy || "config"}));
  }
  if (recipe.categoryLabels) remapCategoryCodes(recipe.categoryLabels);
  mirrorAxis = state.mirrorAxis === "z" ? "z" : (byId("mirror-axis").value === "z" ? "z" : "x");
  mirrorCoordinate = Number(state.mirrorCoordinate ?? byId("mirror-coordinate").value) || 0;
  if (Array.isArray(state.rings)) {
    rings = state.rings.map(ring => ({
      x: Number(ring.x) || 0,
      z: Number(ring.z) || 0,
      r: Math.max(0.01, Number(ring.r) || 0.01),
    }));
  }
  if (Array.isArray(state.windows)) {
    for (const [index, window] of state.windows.slice(0, 2).entries()) {
      const key = index ? "b" : "a";
      for (const bound of ["xmin", "xmax", "zmin", "zmax"]) {
        if (window?.[bound] != null) byId(`window-${key}-${bound}`).value = window[bound];
      }
    }
  }
  const segIds = datasetHeader?.segmentIds || [];
  const resolveSegId = segId => (typeof segId === "string" && segId ? segIds.indexOf(segId) : -1);
  if (state.soloSegmentId) {
    const mappedSolo = resolveSegId(state.soloSegmentId);
    uiStore.soloSegment = mappedSolo >= 0 ? mappedSolo : (Number.isInteger(state.soloSegment) ? state.soloSegment : null);
  } else {
    uiStore.soloSegment = Number.isInteger(state.soloSegment) ? state.soloSegment : null;
  }
  if (Array.isArray(state.excludedSegmentIds) && state.excludedSegmentIds.length) {
    const mappedExcl = state.excludedSegmentIds.map(resolveSegId).filter(idx => idx >= 0);
    uiStore.excludedSegments = new Set(mappedExcl.length ? mappedExcl : (Array.isArray(state.excludedSegments) ? state.excludedSegments.map(Number) : []));
  } else {
    uiStore.excludedSegments = new Set(Array.isArray(state.excludedSegments) ? state.excludedSegments.map(Number) : []);
  }
  sampleSeed = Number(state.sampleSeed) || 0;
  if (liveMode && (recipe.visuals?.["unit-scale"] != null || recipe.visuals?.["unit-name"] != null)) liveUnitsFixed = true;
  for (const [id, value] of Object.entries(recipe.visuals || {})) {
    if (byId(id) && value != null) byId(id).value = value;
  }
  setDashboardView(state.view || state.lens || "trajectory", false);
  renderRingControls();
  renderMirrorPairs();
  if (state.mirrorPool && !byId("mirror-pool").disabled) byId("mirror-pool").checked = true;
  renderDisplayLabels();
  renderPanelOrder(panelOrders[byId("group-by").value] || []);
  saveMirrorPreferences();
  trajectoryRenderer?.setLineStyle?.(numberValue("trajectory-width", 1.35), numberValue("trajectory-opacity", 0.56));
  if (byId("figure-preset")) {
    byId("figure-preset").value = resolveFigurePresetKey(
      numberValue("trajectory-width", 1.35),
      numberValue("trajectory-opacity", 0.56),
    );
  }
  trajectoryRenderer?.setObservationWindows?.(byId("window-show").checked ? observationWindows() : []);
  for (const renderer of spatialRenderers) renderer.setMarginalsVisible?.(byId("show-marginals").checked);
  applyHeatmapVisuals();
  applyDirectionVisuals();
  updateFraction();
  playback.updatePlaybackLimit();
  applyLocalRingObserver(false);
  applyDisplayUnits(false);
  applyPlotHostHeight(false);
  syncQuickPills();
  refreshActiveFilterPills();
}

async function applyRecipe() {
  try {
    const recipe = JSON.parse(byId("recipe-json").value);
    if (!recipe || recipe.schema !== "daari-deepa-view/v1") {
      throw new Error("Expected a daari-deepa-view/v1 recipe.");
    }
    if (liveMode) {
      liveRecipeTargets = readRecipeTargets(recipe.targetFrame?.targetsByTreatment);
      liveWindow.revision += 1;
      if (!datasetHeader) {
        pendingLiveRecipe = recipe;
        setStatus("ready", "View recipe queued", "The viewport and controls will be applied when telemetry arrives.");
        return;
      }
    }
    const requestedSource = String(recipe.source || "").trim();
    if (!liveMode && requestedSource && requestedSource !== "MATREX live" && requestedSource !== datasetHeader?.pattern) {
      await loadDataset(requestedSource);
    }
    if (!worker || (!liveMode && requestedSource && requestedSource !== "MATREX live" && requestedSource !== datasetHeader?.pattern)) {
      throw new Error("Load the recipe's source successfully before applying its controls.");
    }
    applyRecipeControls(recipe);
    if (workerReady) scheduleDataUpdate(0);
    setStatus("ready", "View recipe applied", "The source, subsets, ordering, labels, analysis gates, and visual settings were restored.");
  } catch (error) {
    setStatus("error", "Could not apply recipe", error.message);
  }
}

async function copyRecipe() {
  if (!byId("recipe-json").value.trim()) captureRecipe();
  await navigator.clipboard.writeText(byId("recipe-json").value);
}

function downloadRecipe() {
  if (!byId("recipe-json").value.trim()) captureRecipe();
  downloadBlob(
    new Blob([byId("recipe-json").value], {type: "application/json"}),
    `daarideepa-view-${new Date().toISOString().slice(0, 10)}.json`,
  );
}

async function exportNativeReport() {
  if (!datasetHeader || loadingDataset || !workerReady || reportRequestId != null || reportCapturing) return;
  cancelPendingReport();
  setMirrorGuide(null);
  const exportButton = byId("export-button");
  exportButton.disabled = true;
  exportButton.textContent = "Preparing report…";
  setStatus("working", "Preparing native report", "Capturing the current linked views and analytical tables locally in your browser.");
  clearTimeout(computeTimer);
  clearTimeout(deferredAnalysisTimer);
  clearTimeout(deferredStatisticsTimer);
  scheduledScope = null;
  scheduledExtra = {};
  reportRequestId = queueCompute("report", {quiet: true});
}

async function runReportCapture() {
  reportCapturing = true;
  try {
    await captureSelfContainedReport({
      byId,
      shell,
      datasetHeader,
      products,
      lastSummary,
      currentRecipe,
      uiStore,
      trajectoryRenderer,
      heatmapRenderer,
      directionRenderer,
      transitionRenderer,
      polarRenderer,
      roiRenderer,
      headingRenderer,
      metricsRenderer,
      velocityHistogram,
      displacementHistogram,
      numberValue,
      effectiveDevicePixelRatio,
      setStatus,
    });
  } finally {
    reportCapturing = false;
  }
}

function updateFraction() {
  const value = numberValue("trial-fraction", 100);
  byId("fraction-output").textContent = `${value}%`;
  trajectoryRenderer?.setFraction?.(value / 100);
  polarRenderer?.setFraction?.(value / 100);
  headingRenderer?.setFraction?.(value / 100);
}

function renderRingControls() {
  activeRing = rings.length ? Math.max(0, Math.min(rings.length - 1, activeRing)) : 0;
  for (const renderer of spatialRenderers) renderer.activeRing = activeRing;
  const select = byId("ring-active");
  select.replaceChildren();
  rings.forEach((_, index) => select.add(new Option(`Ring ${index + 1}`, String(index))));
  if (!rings.length) select.add(new Option("No rings", ""));
  select.value = String(activeRing);
  updateRingControlValues();
  byId("ring-delete").disabled = !rings.length;
  byId("ring-quick-delete").disabled = !rings.length;
  byId("curtain-state").textContent = byId("ring-enabled").checked && rings.length
    ? `${rings.length} curtain ${rings.length === 1 ? "ring" : "rings"}`
    : "Curtain off";
  updateCurtainLabels();
}

function updateCurtainLabels() {
  const enabled = byId("ring-enabled").checked && rings.length;
  byId("curtain-toggle").innerHTML = `<span class="curtain-icon" aria-hidden="true"></span><span class="curtain-label">Curtain${enabled ? ` · ${rings.length}` : ""}</span>`;
  const center = byId("curtain-center");
  if (center) {
    center.classList.toggle("active", Boolean(enabled));
    const b = center.querySelector("b");
    if (b) b.textContent = enabled ? `${rings.length} ring${rings.length === 1 ? "" : "s"}` : "Curtain";
  }
}

function updateRingControlValues() {
  const ring = rings[activeRing] || {x: 0, z: 0, r: 3};
  byId("ring-x").value = Number(ring.x.toFixed(1));
  byId("ring-z").value = Number(ring.z.toFixed(1));
  byId("ring-radius").value = Number(ring.r.toFixed(1));
  const slider = byId("ring-radius-slider");
  slider.max = Math.max(
    30,
    ring.r * 2,
    Math.abs(datasetHeader?.ranges?.x?.[1] || 0),
    Math.abs(datasetHeader?.ranges?.z?.[1] || 0),
  );
  slider.value = ring.r;
}

function renderPanelOrder(codes = lastSummary?.panelKeys || []) {
  const host = byId("panel-order");
  if (!host) return;
  host.replaceChildren();
  const key = byId("group-by").value;
  if (key === "all" || !codes.length) {
    const empty = document.createElement("span");
    empty.className = "empty-control";
    empty.textContent = key === "all" ? "All data is pooled into one panel." : "No visible panels.";
    host.appendChild(empty);
    return;
  }
  const orderKey = byId("mirror-pool").checked ? mirrorOrderKey(key) : key;
  const summaryNames = new Map((lastSummary?.panelKeys || []).map((panelKey, index) => [
    Number(panelKey),
    lastSummary?.panelNames?.[index],
  ]));
  const names = orderKey === "mirrorConfig"
    ? (datasetHeader?.displayCategories?.mirrorConfig || datasetHeader?.categories?.mirrorConfig || [])
    : (displayNames[key] || datasetHeader?.categories?.[key] || []);
  const commit = next => {
    panelOrders = {...panelOrders, [orderKey]: next};
    renderPanelOrder(next);
    scheduleDataUpdate(30);
  };
  codes.map(Number).forEach((code, index) => {
    const item = document.createElement("div");
    item.className = "panel-order-item";
    item.draggable = true;
    item.dataset.code = code;
    const grip = document.createElement("span"); grip.className = "grip"; grip.textContent = "⋮⋮";
    const text = document.createElement("span");
    text.textContent = summaryNames.get(code) || names[code] || `Panel ${code + 1}`;
    text.title = text.textContent;
    const up = document.createElement("button"); up.type = "button"; up.textContent = "↑"; up.disabled = index === 0;
    const down = document.createElement("button"); down.type = "button"; down.textContent = "↓"; down.disabled = index === codes.length - 1;
    up.addEventListener("click", () => {
      const next = codes.map(Number);
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      commit(next);
    });
    down.addEventListener("click", () => {
      const next = codes.map(Number);
      [next[index + 1], next[index]] = [next[index], next[index + 1]];
      commit(next);
    });
    item.addEventListener("dragstart", event => {
      item.classList.add("dragging");
      event.dataTransfer.setData("text/plain", String(code));
    });
    item.addEventListener("dragend", () => item.classList.remove("dragging"));
    item.addEventListener("dragover", event => event.preventDefault());
    item.addEventListener("drop", event => {
      event.preventDefault();
      const moved = Number(event.dataTransfer.getData("text/plain"));
      const next = codes.map(Number).filter(value => value !== moved);
      next.splice(next.indexOf(code), 0, moved);
      commit(next);
    });
    item.append(grip, text, up, down);
    host.appendChild(item);
  });
}

function updateTrajectorySummary(ringStats = null) {
  const trajectory = products.trajectory;
  if (!trajectory || !lastSummary) return;
  const ringText = byId("ring-enabled").checked
    ? ` · ${formatCount(ringStats?.matches ?? trajectory.ringMatches)} ring matches · local ${formatNumber(ringStats?.buildMs ?? 0, 1)} ms`
    : "";
  byId("trajectory-summary").textContent = `${formatCount(lastSummary.visibleSegments)} segments · ${formatCount(lastSummary.visibleRows)} retained points · ${formatCount(trajectory.links)} GPU line segments${ringText}`;
}

function applyLocalRingObserver(save = false) {
  const enabled = byId("ring-enabled").checked && rings.length > 0;
  const stats = trajectoryRenderer?.setRingObserver?.(
    enabled,
    rings,
    byId("ring-match").value,
    byId("ring-context").checked,
  );
  const activeRenderer = {
    occupancy: heatmapRenderer,
    direction: directionRenderer,
    transitions: transitionRenderer,
  }[currentView];
  for (const renderer of [heatmapRenderer, directionRenderer, transitionRenderer]) {
    renderer?.setRings?.(
      rings,
      enabled,
      byId("ring-match").value,
      currentView === "compare" || renderer === activeRenderer,
    );
  }
  byId("curtain-state").hidden = !enabled;
  byId("curtain-state").textContent = enabled
    ? `${rings.length} curtain ${rings.length === 1 ? "ring" : "rings"}`
    : "Curtain off";
  updateCurtainLabels();
  updateTrajectorySummary(stats);
  if (save) persistState();
  return stats;
}

let curtainPreviewTimer = null;
let curtainPreviewAt = 0;
function curtainPreviewScope() {
  return {
    occupancy: "heatmap",
    direction: "direction",
    transitions: "transition",
    polar: "polar",
    heading: "heading",
    compare: "overviewPreview",
  }[currentView] || null;
}

function scheduleCurtainPreview() {
  const scope = curtainPreviewScope();
  if (!scope || currentView === "trajectory" || curtainPreviewTimer || workerBusy) return;
  const panels = Math.max(1, Number(lastSummary?.panels) || 1);
  const cadence = panels > 8 ? 1100 : (panels > 4 ? 700 : 380);
  const wait = Math.max(0, cadence - (performance.now() - curtainPreviewAt));
  curtainPreviewTimer = setTimeout(() => {
    curtainPreviewTimer = null;
    curtainPreviewAt = performance.now();
    scheduleCompute(scope, 0, {quiet: true});
  }, wait);
}

function scheduleLocalRingObserver(final = false, source = null) {
  if (final && ringFrame) cancelAnimationFrame(ringFrame);
  if (final) {
    if (curtainPreviewTimer) clearTimeout(curtainPreviewTimer);
    curtainPreviewTimer = null;
    ringFrame = null;
    applyLocalRingObserver(true);
    transitionSelectionActive = false;
    transitionRenderer?.clearTrajectoryOverlay?.();
    invalidateCurtainProducts();
    const scope = curtainPreviewScope();
    if (scope) scheduleCompute(scope, currentView === "compare" ? 200 : 100);
    armDeferredAnalysis();
    refreshActiveFilterPills();
    return;
  }
  if (ringFrame) return;
  ringFrame = requestAnimationFrame(() => {
    ringFrame = null;
    const enabled = byId("ring-enabled").checked && rings.length > 0;
    if (currentView === "trajectory" || currentView === "compare" || source === trajectoryRenderer) {
      const stats = trajectoryRenderer?.setRingObserver?.(
        enabled,
        rings,
        byId("ring-match").value,
        byId("ring-context").checked,
      );
      updateTrajectorySummary(stats);
    }
    for (const renderer of [heatmapRenderer, directionRenderer, transitionRenderer]) {
      if (renderer && renderer !== source) renderer.setRings?.(rings, enabled, byId("ring-match").value, false);
    }
    if (currentView !== "trajectory") scheduleCurtainPreview();
  });
}

function updateActiveRing() {
  if (!rings.length) rings.push({x: 0, z: 0, r: 3});
  rings[activeRing] = {
    x: numberValue("ring-x"),
    z: numberValue("ring-z"),
    r: Math.max(0.01, numberValue("ring-radius", 3)),
  };
  byId("ring-radius-slider").value = rings[activeRing].r;
  scheduleLocalRingObserver(false);
}

// Mount modular UI controllers
bindSidebarTabs(byId);
playback.bindEvents();

sourceBrowser = mountSourceBrowser({
  byId,
  uiStore,
  loadDataset,
  liveMode,
});

inspectorTable = mountInspectorAndSummaryTable({
  byId,
  uiStore,
  getDatasetHeader: () => datasetHeader,
  formatNumber,
  trajectoryRenderer,
  setDashboardView,
  playSingleSegment: seg => playback.playSingleSegment(seg),
  soloAnimalByIndex,
  scheduleDataUpdate,
  renderActiveFilterBar: refreshActiveFilterPills,
  getVisibleSegmentSet: () => (lastSummary ? playback.getVisibleSegmentSet() : null),
  getDisplayUnits: () => SpatialModule.displayUnits || {
    perData: numberValue("unit-scale", 1),
    name: byId("unit-name")?.value || "cm",
  },
  requestWorkerInspectSegment: seg => {
    if (!workerReady || !worker || !Number.isInteger(seg) || seg < 0) return;
    worker.postMessage({type: "inspectSegment", requestId: ++latestInspectRequest, seg});
  },
});

function toggleSidebar() {
  const collapsed = shell.classList.toggle("controls-collapsed");
  if (collapsed) setMirrorGuide(null);
  byId("controls-toggle").setAttribute("aria-expanded", String(!collapsed));
  requestAnimationFrame(() => redrawForPixelRatio());
}

function setCurtainPalette(open) {
  const palette = byId("curtain-palette");
  palette.hidden = !open;
  byId("curtain-toggle").setAttribute("aria-expanded", String(open));
  if (open) {
    byId("source-popover").open = false;
    inlineDocs?.closePopover?.();
    for (const details of document.querySelectorAll(".context-settings[open]")) details.open = false;
    renderRingControls();
  }
}

function setCleanMode(enabled) {
  const next = Boolean(enabled);
  shell.classList.toggle("clean-mode", next);
  document.body.classList.toggle("clean-mode", next);
  document.documentElement?.classList?.toggle("clean-mode", next);
  if (next) {
    if (byId("source-popover")) byId("source-popover").open = false;
    setCurtainPalette(false);
    inlineDocs?.closePopover?.();
    inlineDocs?.closeGuide?.();
    for (const details of document.querySelectorAll(".context-settings[open]")) details.open = false;
  }
  byId("clean-button").textContent = next ? "Full view" : "Clean view";
  byId("rail-clean-button")?.classList.toggle("active", next);
  for (const renderer of spatialRenderers) renderer.setCleanMode?.(next);
  redrawCharts(true);
  requestAnimationFrame(() => requestAnimationFrame(redrawForPixelRatio));
}

function activeSpatialRenderer() {
  const byView = {
    trajectory: trajectoryRenderer,
    occupancy: heatmapRenderer,
    direction: directionRenderer,
    transitions: transitionRenderer,
    compare: trajectoryRenderer,
  }[currentView];
  if (byView?.data) return byView;
  return spatialRenderers.find(item => item?.data) || trajectoryRenderer;
}

let viewportAnimFrame = null;
function animateSpatialViewTo(renderer, targetView, durationMs = 140) {
  if (!renderer || !targetView) return;
  if (viewportAnimFrame) {
    cancelAnimationFrame(viewportAnimFrame);
    viewportAnimFrame = null;
  }
  if (typeof renderer.animateToView === "function") {
    renderer.animateToView(targetView, durationMs, true);
    return;
  }
  const startView = renderer.view ? {...renderer.view} : null;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!startView || reduced || typeof requestAnimationFrame !== "function") {
    renderer.setView?.(targetView, true);
    return;
  }
  const interp = t => ({
    xmin: startView.xmin + (targetView.xmin - startView.xmin) * t,
    xmax: startView.xmax + (targetView.xmax - startView.xmax) * t,
    zmin: startView.zmin + (targetView.zmin - startView.zmin) * t,
    zmax: startView.zmax + (targetView.zmax - startView.zmax) * t,
  });
  renderer.setView?.(interp(0.24), true);
  const startAt = performance.now();
  const tick = now => {
    const raw = Math.min(1, Math.max(0, (now - startAt) / Math.max(16, durationMs)));
    const eased = 1 - ((1 - raw) ** 3);
    const blended = 0.24 + 0.76 * eased;
    renderer.setView?.(raw >= 1 ? targetView : interp(blended), true);
    if (raw < 1) viewportAnimFrame = requestAnimationFrame(tick);
    else viewportAnimFrame = null;
  };
  viewportAnimFrame = requestAnimationFrame(tick);
}

function zoomActiveSpatial(zoomIn = true) {
  const renderer = activeSpatialRenderer();
  if (!renderer?.data || !renderer.view) return false;
  const factor = zoomIn ? 1.25 : 1 / 1.25;
  if (typeof renderer.zoomBy === "function") {
    renderer.zoomBy(factor);
    return true;
  }
  const v = renderer.view;
  const cx = (v.xmin + v.xmax) / 2;
  const cz = (v.zmin + v.zmax) / 2;
  const baseBounds = SpatialModule.squareBounds?.(renderer.data.bounds) || v;
  const baseSpanX = Math.max(1e-6, baseBounds.xmax - baseBounds.xmin);
  const nextSpanX = Math.max(baseSpanX / 60, Math.min(baseSpanX * 8, (v.xmax - v.xmin) / factor));
  const nextSpanZ = Math.max(baseSpanX / 60, Math.min(baseSpanX * 8, (v.zmax - v.zmin) / factor));
  animateSpatialViewTo(renderer, {
    xmin: cx - nextSpanX / 2,
    xmax: cx + nextSpanX / 2,
    zmin: cz - nextSpanZ / 2,
    zmax: cz + nextSpanZ / 2,
  });
  return true;
}

function panActiveSpatial(fracX = 0, fracZ = 0) {
  const renderer = activeSpatialRenderer();
  if (!renderer?.data || !renderer.view) return false;
  if (typeof renderer.panByFraction === "function") {
    renderer.panByFraction(fracX, fracZ);
    return true;
  }
  const pane = renderer.paneFor?.(0);
  const shown = (pane && SpatialModule.equalScaleView)
    ? SpatialModule.equalScaleView(renderer.view, pane)
    : renderer.view;
  const dx = fracX * (shown.xmax - shown.xmin);
  const dz = fracZ * (shown.zmax - shown.zmin);
  const v = renderer.view;
  animateSpatialViewTo(renderer, {
    xmin: v.xmin + dx,
    xmax: v.xmax + dx,
    zmin: v.zmin + dz,
    zmax: v.zmax + dz,
  });
  return true;
}

function resetSpatialView() {
  const renderer = activeSpatialRenderer();
  if (renderer?.data?.bounds) {
    if (typeof renderer.animateToView === "function") {
      renderer.animateToView(SpatialModule.squareBounds(renderer.data.bounds), 140, true);
    } else if (renderer.view && SpatialModule.squareBounds) {
      animateSpatialViewTo(renderer, SpatialModule.squareBounds(renderer.data.bounds));
    } else {
      renderer.resetView?.(true);
    }
  } else {
    renderer?.resetView?.(true);
  }
  for (const chart of allChartRenderers()) {
    chart._yZoomState = [];
    if (typeof chart.resetZoom === "function") chart.resetZoom();
    else {
      chart.chart?.dispatchAction?.({type: "restore"});
      if (chart.data) chart.draw?.(false);
    }
  }
  if (liveMode) liveViewFixed = false;
  recipeViewportPending = false;
}

function applyFigurePreset(presetKey, {announce = false, persist = true} = {}) {
  const preset = FIGURE_STYLE_PRESETS[presetKey];
  if (!preset) return false;
  if (byId("figure-preset")) byId("figure-preset").value = preset.key;
  if (byId("trajectory-width")) byId("trajectory-width").value = preset.width;
  if (byId("trajectory-opacity")) byId("trajectory-opacity").value = preset.opacity;
  trajectoryRenderer?.setLineStyle?.(preset.width, preset.opacity);
  for (const r of spatialRenderers) r?.setFigurePreset?.(preset.key, preset);
  syncQuickPills();
  if (persist) persistState();
  if (announce) {
    showTransientToast(
      `Style preset · ${preset.label}`,
      `Line width ${preset.width.toFixed(2)} · opacity ${preset.opacity.toFixed(2)}`,
    );
  }
  return true;
}

function cycleFigurePreset() {
  const current = resolveFigurePresetKey(
    numberValue("trajectory-width", 1.35),
    numberValue("trajectory-opacity", 0.56),
  );
  const idx = FIGURE_PRESET_ORDER.indexOf(current);
  const nextKey = FIGURE_PRESET_ORDER[(idx + 1) % FIGURE_PRESET_ORDER.length];
  return applyFigurePreset(nextKey, {announce: true, persist: true});
}

function toggleSpatialGrid() {
  const gridBox = byId("spatial-grid") || byId("show-grid");
  if (!gridBox) return;
  gridBox.checked = !gridBox.checked;
  gridBox.dispatchEvent(new Event("change", {bubbles: true}));
  showTransientToast(gridBox.checked ? "Spatial grid shown" : "Spatial grid hidden", "Shortcut G");
}

function toggleTargetRings() {
  const roiBox = byId("roi-show");
  if (!roiBox) return;
  roiBox.checked = !roiBox.checked;
  roiBox.dispatchEvent(new Event("change", {bubbles: true}));
  showTransientToast(roiBox.checked ? "Target ROI rings shown" : "Target ROI rings hidden", "Shortcut B");
}

function toggleStatsUnit() {
  const unitSel = byId("stats-unit");
  if (!unitSel) return;
  unitSel.value = unitSel.value === "animal" ? "trial" : "animal";
  unitSel.dispatchEvent(new Event("change", {bubbles: true}));
  syncQuickPills();
  showTransientToast(
    unitSel.value === "animal" ? "Unit · Animal (mean per fly@VR)" : "Unit · Trial (segment)",
    "Refreshing circular & metric inference (U)",
  );
}

let inlineDocs = null;

function focusWorkspaceControl(spec = {}) {
  if (shell.classList.contains("clean-mode")) setCleanMode(false);
  if (spec.openCurtain) {
    setCurtainPalette(true);
  }
  if (spec.sidebarTab) {
    if (shell.classList.contains("controls-collapsed")) toggleSidebar();
    setSidebarTab(byId, spec.sidebarTab, true);
  }
  let card = spec.cardId ? byId(spec.cardId) : null;
  if (card?.hidden && spec.fallbackCardId) {
    card = byId(spec.fallbackCardId);
    showTransientToast(
      "Flight controls auto-appear on flight recordings",
      "Highlighted MATREX rig & quality gates in the active dataset.",
    );
  }
  const ctrl = spec.controlId ? byId(spec.controlId) : null;
  if (card?.tagName === "DETAILS" && !card.hidden) card.open = true;
  const parentDetails = ctrl?.closest?.("details.control-card");
  if (parentDetails && !parentDetails.hidden) parentDetails.open = true;
  const morphDetails = ctrl?.closest?.("details.flight-morphology-details");
  if (morphDetails && !morphDetails.hidden) morphDetails.open = true;

  const highlightEl = (ctrl && !ctrl.closest?.("[hidden]")) ? (ctrl.closest?.("label") || ctrl) : (card || ctrl);
  if (highlightEl) {
    requestAnimationFrame(() => {
      highlightEl.scrollIntoView?.({behavior: "smooth", block: "center"});
      if (ctrl && !ctrl.disabled && !ctrl.closest?.("[hidden]")) ctrl.focus?.({preventScroll: true});
      const prevShadow = highlightEl.style.boxShadow;
      const prevRadius = highlightEl.style.borderRadius;
      highlightEl.dataset.docHighlight = "true";
      highlightEl.style.borderRadius = prevRadius || "7px";
      highlightEl.style.boxShadow = "0 0 0 2px #0a746a, 0 0 0 6px rgba(10, 116, 106, 0.18)";
      setTimeout(() => {
        delete highlightEl.dataset.docHighlight;
        highlightEl.style.boxShadow = prevShadow;
        highlightEl.style.borderRadius = prevRadius;
      }, 1500);
    });
  }
}

const commandPalette = mountCommandPalette({
  byId,
  uiStore,
  getDatasetHeader: () => datasetHeader,
  getDisplayNames: () => displayNames,
  setDashboardView,
  loadDataset,
  toggleSidebar,
  setSidebarTab: (tab, open) => setSidebarTab(byId, tab, open),
  resetView: resetSpatialView,
  toggleCleanMode: () => setCleanMode(!shell.classList.contains("clean-mode")),
  toggleCurtain: () => setCurtainPalette(byId("curtain-palette").hidden),
  toggleMirrorPool: () => {
    const mp = byId("mirror-pool");
    if (mp && !mp.disabled) {
      mp.checked = !mp.checked;
      scheduleDataUpdate(40);
    }
  },
  clearSubsetOverrides: () => {
    uiStore.soloSegment = null;
    uiStore.excludedSegments.clear();
    inspectorTable?.closePinnedTrial();
    refreshActiveFilterPills();
    scheduleDataUpdate(20);
  },
  soloAnimalByIndex,
  downloadActivePlot: () => void downloadActivePlot(),
  downloadActiveSvg,
  copyActivePlot: () => void copyActivePlot(),
  exportNativeReport: () => void exportNativeReport(),
  openSourceBrowser: () => sourceBrowser.openSourceBrowser(),
  zoomSpatialBy: zoomIn => zoomActiveSpatial(zoomIn),
  toggleGrid: toggleSpatialGrid,
  toggleTargetRings,
  cycleFigurePreset,
  applyFigurePreset: key => applyFigurePreset(key, {announce: true, persist: true}),
  toggleStatsUnit,
  openFieldGuide: topicOrChapter => {
    if (shell.classList.contains("clean-mode")) setCleanMode(false);
    inlineDocs?.openGuide(topicOrChapter);
  },
  closeOverlays: () => {
    inlineDocs?.closePopover();
    inlineDocs?.closeGuide();
  },
});

inlineDocs = installInlineDocs({
  byId,
  openWorkspace: view => setDashboardView(view),
  focusControl: focusWorkspaceControl,
  showToast: (title, detail) => showTransientToast(title, detail),
});

// Wire top-level UI events
byId("source-form").addEventListener("submit", event => {
  event.preventDefault();
  loadDataset(sourceInput.value);
});
byId("load-demo-button").addEventListener("click", () => loadDataset("daarideepa:demo"));
byId("welcome-sample-btn")?.addEventListener("click", () => loadDataset("daarideepa:demo"));
byId("welcome-browse-btn")?.addEventListener("click", () => sourceBrowser.openSourceBrowser());

byId("controls-toggle").addEventListener("click", toggleSidebar);
byId("sidebar-close").addEventListener("click", () => {
  setMirrorGuide(null);
  if (!shell.classList.contains("controls-collapsed")) toggleSidebar();
});

document.querySelector(".mirror-card")?.addEventListener("focusout", () => setTimeout(() => {
  if (!document.querySelector(".mirror-card")?.contains(document.activeElement)) setMirrorGuide(null);
}, 0));

byId("curtain-toggle").addEventListener("click", () => setCurtainPalette(byId("curtain-palette").hidden));
byId("curtain-center")?.addEventListener("click", () => setCurtainPalette(true));
byId("curtain-close").addEventListener("click", () => setCurtainPalette(false));
applyButton.addEventListener("click", () => scheduleDataUpdate(0));
resetViewButton.addEventListener("click", resetSpatialView);
byId("clean-button").addEventListener("click", () => setCleanMode(!shell.classList.contains("clean-mode")));
byId("clean-exit").addEventListener("click", () => setCleanMode(false));

byId("export-button").addEventListener("click", exportNativeReport);
byId("download-choice-button").addEventListener("click", exportChoiceCounts);
byId("download-plot-button").addEventListener("click", () => void downloadActivePlot());
byId("copy-plot-button")?.addEventListener("click", () => void copyActivePlot());
byId("download-svg-button")?.addEventListener("click", downloadActiveSvg);

byId("recipe-capture").addEventListener("click", captureRecipe);
byId("recipe-apply").addEventListener("click", applyRecipe);
byId("recipe-copy").addEventListener("click", () => copyRecipe().catch(error => setStatus("error", "Could not copy recipe", error.message)));
byId("recipe-download").addEventListener("click", downloadRecipe);
byId("label-axis").addEventListener("change", renderDisplayLabels);

byId("group-by").addEventListener("change", () => {
  const grouped = byId("group-by").value;
  if (activeCategoryKeys(datasetHeader).includes(grouped)) {
    byId("label-axis").value = grouped;
    renderDisplayLabels();
  }
  renderMirrorPairs();
  setMirrorGuide(null);
  renderPanelOrder([]);
});

for (const button of document.querySelectorAll("[data-view-button]")) {
  button.addEventListener("click", () => setDashboardView(button.dataset.viewButton));
}
for (const button of document.querySelectorAll("[data-layer-button]")) {
  button.addEventListener("click", () => setDashboardView(button.dataset.layerButton));
}

function stepDashboardView(delta) {
  const views = [...document.querySelectorAll("[data-view-button]")].map(button => button.dataset.viewButton);
  const currentRailView = ["trajectory", "occupancy", "direction", "polar", "transitions", "compare"].includes(currentView)
    ? "trajectory"
    : currentView;
  const index = Math.max(0, views.indexOf(currentRailView));
  setDashboardView(views[(index + delta + views.length) % views.length]);
}

byId("view-prev").addEventListener("click", () => stepDashboardView(-1));
byId("view-next").addEventListener("click", () => stepDashboardView(1));
byId("overview-grouping").addEventListener("change", () => scheduleCompute("overview", 0));

let railWheelLocked = false;
byId("workspace").addEventListener("wheel", event => {
  const onRail = event.target.closest(".view-rail-track, .rail-context");
  if (!onRail || Math.abs(event.deltaY) + Math.abs(event.deltaX) < 18) return;
  event.preventDefault();
  if (railWheelLocked) return;
  railWheelLocked = true;
  stepDashboardView((Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) > 0 ? 1 : -1);
  setTimeout(() => { railWheelLocked = false; }, 320);
}, {passive: false});

let panelResizeFrame = null;
window.addEventListener("resize", () => {
  cancelAnimationFrame(panelResizeFrame);
  panelResizeFrame = requestAnimationFrame(updatePanelGridSizing);
});

// Unified Global Keyboard Shortcuts
document.addEventListener("keydown", event => {
  // Cmd+K / Ctrl+K opens or closes the Command Palette from anywhere
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (commandPalette.isCmdkOpen()) commandPalette.closeCmdk();
    else commandPalette.openCmdk();
    return;
  }

  const typingTarget = event.target?.closest?.('input, select, textarea, [contenteditable="true"], [contenteditable=""]');

  if (event.key === "Escape") {
    if (inlineDocs?.isPopoverOpen()) { event.preventDefault(); inlineDocs.closePopover({restoreFocus: true}); return; }
    if (inlineDocs?.isGuideOpen()) { event.preventDefault(); inlineDocs.closeGuide(); return; }
    if (commandPalette.isCmdkOpen()) { event.preventDefault(); commandPalette.closeCmdk(); return; }
    if (commandPalette.isShortcutsOpen()) { event.preventDefault(); commandPalette.closeShortcuts(); return; }
    if (byId("source-popover")?.open) { event.preventDefault(); byId("source-popover").open = false; return; }
    if (!byId("curtain-palette")?.hidden) { event.preventDefault(); setCurtainPalette(false); return; }
    const openContext = document.querySelector(".context-settings[open]");
    if (openContext) { event.preventDefault(); openContext.open = false; return; }
    if (typingTarget) { event.preventDefault(); typingTarget.blur?.(); return; }
    if (shell.classList.contains("clean-mode")) { event.preventDefault(); setCleanMode(false); return; }
    if (!byId("pinned-inspector")?.hidden) { event.preventDefault(); inspectorTable.closePinnedTrial(); return; }
    if (transitionSelectionActive) { event.preventDefault(); clearTransitionSelection(); return; }
    if (uiStore.soloSegment != null) { event.preventDefault(); inspectorTable.clearSoloSegment(); return; }
    return;
  }

  if (typingTarget) return;

  const spatialViews = ["trajectory", "occupancy", "direction", "polar", "transitions", "compare"];

  // Alt+1..Alt+6 switches directly to Spatial Layers (Paths..Overview 2×2);
  // when focus is specifically on #sidebar-tabs, Alt+1..3 switches sidebar tabs.
  if (event.altKey && !event.metaKey && !event.ctrlKey) {
    const digit = /^[1-6]$/.test(event.key)
      ? Number(event.key)
      : (/^Digit([1-6])$/.test(event.code || "") ? Number(event.code.slice(5)) : 0);
    if (digit >= 1 && digit <= 3 && (event.shiftKey || event.target?.closest?.("#sidebar-tabs"))) {
      event.preventDefault();
      const tabOrder = ["subset", "filters", "style"];
      setSidebarTab(byId, tabOrder[digit - 1], true);
      return;
    }
    if (!event.shiftKey && digit >= 1 && digit <= 6) {
      event.preventDefault();
      setDashboardView(spatialViews[digit - 1]);
      return;
    }
    return;
  }

  if (event.metaKey || event.ctrlKey) return;

  if (!event.shiftKey && event.key === "/") {
    event.preventDefault();
    commandPalette.openCmdk();
    return;
  }
  if (event.key === "?" || (event.shiftKey && event.code === "Slash")) {
    event.preventDefault();
    if (commandPalette.isShortcutsOpen()) commandPalette.closeShortcuts();
    else commandPalette.openShortcuts();
    return;
  }

  // Smooth Zoom (+ / = and - / _)
  if (event.key === "+" || event.key === "=") {
    if (zoomActiveSpatial(true)) event.preventDefault();
    return;
  }
  if (!event.shiftKey && (event.key === "-" || event.key === "_")) {
    if (zoomActiveSpatial(false)) event.preventDefault();
    return;
  }

  // Smooth 15% Pan (Shift + Arrow keys)
  if (event.shiftKey && event.key.startsWith("Arrow") && spatialViews.includes(currentView)) {
    const panMap = {
      ArrowLeft: [-0.15, 0],
      ArrowRight: [0.15, 0],
      ArrowUp: [0, 0.15],
      ArrowDown: [0, -0.15],
    }[event.key];
    if (panMap && panActiveSpatial(panMap[0], panMap[1])) {
      event.preventDefault();
    }
    return;
  }

  // Sibling experiment folder stepper (Shift+[ / Shift+])
  if (event.key === "{" || (event.shiftKey && event.code === "BracketLeft")) {
    if (sourceBrowser.stepSibling(-1)) event.preventDefault();
    return;
  }
  if (event.key === "}" || (event.shiftKey && event.code === "BracketRight")) {
    if (sourceBrowser.stepSibling(1)) event.preventDefault();
    return;
  }

  const lower = event.key.toLowerCase();

  // Shift+ letter shortcuts: Shift+B (Source browser), Shift+C (Copy PNG), Shift+E (HTML Report)
  if (event.shiftKey) {
    if (lower === "b") {
      event.preventDefault();
      const pop = byId("source-popover");
      if (pop?.open) pop.open = false;
      else sourceBrowser.openSourceBrowser();
      return;
    }
    if (lower === "c") {
      event.preventDefault();
      void copyActivePlot();
      return;
    }
    if (lower === "e") {
      event.preventDefault();
      void exportNativeReport();
      return;
    }
    return;
  }

  // Unshifted shortcuts
  if (lower === "f") {
    event.preventDefault();
    toggleSidebar();
    return;
  }
  if (lower === "h") {
    event.preventDefault();
    if (shell.classList.contains("clean-mode")) setCleanMode(false);
    commandPalette.closeCmdk();
    commandPalette.closeShortcuts();
    inlineDocs?.toggleGuide();
    return;
  }
  if (event.key >= "1" && event.key <= "7") {
    const targets = ["trajectory", "roi", "windows", "heading", "metrics", "statistics", "diagnostics"];
    const chosen = targets[Number(event.key) - 1];
    if (chosen) {
      event.preventDefault();
      setDashboardView(chosen);
    }
    return;
  }
  if (event.key === "0" || lower === "r") {
    event.preventDefault();
    resetSpatialView();
    return;
  }
  if (event.key === " " && !event.target?.closest?.("button, summary, a")) {
    event.preventDefault();
    playback.togglePlayback();
    return;
  }
  if (event.key === "," || event.key === ".") {
    if (playback.stepPlaybackByFraction(event.key === "." ? 0.02 : -0.02)) {
      event.preventDefault();
    }
    return;
  }
  if (event.key === "[" || event.key === "]") {
    event.preventDefault();
    playback.stepPlaybackSegment(event.key === "]" ? 1 : -1);
    return;
  }
  if (lower === "g") {
    event.preventDefault();
    toggleSpatialGrid();
    return;
  }
  if (lower === "b") {
    event.preventDefault();
    toggleTargetRings();
    return;
  }
  if (lower === "l") {
    event.preventDefault();
    cycleFigurePreset();
    return;
  }
  if (lower === "u") {
    event.preventDefault();
    toggleStatsUnit();
    return;
  }
  if (lower === "c") {
    event.preventDefault();
    setCleanMode(!shell.classList.contains("clean-mode"));
    return;
  }
  if (lower === "o") {
    event.preventDefault();
    setCurtainPalette(byId("curtain-palette").hidden);
    return;
  }
  if (lower === "m") {
    const mp = byId("mirror-pool");
    if (mp && !mp.disabled) {
      event.preventDefault();
      mp.checked = !mp.checked;
      scheduleDataUpdate(40);
    }
    return;
  }
  if (lower === "p") {
    event.preventDefault();
    void downloadActivePlot();
    return;
  }
  if (lower === "s") {
    event.preventDefault();
    downloadActiveSvg();
    return;
  }

  if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && spatialViews.includes(currentView)) {
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const index = spatialViews.indexOf(currentView);
    setDashboardView(spatialViews[(index + delta + spatialViews.length) % spatialViews.length]);
  } else if (event.key === "ArrowDown" || (event.key === "ArrowRight" && !spatialViews.includes(currentView))) {
    event.preventDefault();
    stepDashboardView(1);
  } else if (event.key === "ArrowUp" || (event.key === "ArrowLeft" && !spatialViews.includes(currentView))) {
    event.preventDefault();
    stepDashboardView(-1);
  }
});

for (const details of document.querySelectorAll(".context-settings")) {
  details.addEventListener("toggle", () => {
    if (!details.open) return;
    setCurtainPalette(false);
    inlineDocs?.closePopover?.();
    for (const other of document.querySelectorAll(".context-settings[open]")) {
      if (other !== details) other.open = false;
    }
  });
}

byId("source-popover").addEventListener("toggle", () => {
  if (!byId("source-popover").open) return;
  setCurtainPalette(false);
  inlineDocs?.closePopover?.();
  for (const details of document.querySelectorAll(".context-settings[open]")) details.open = false;
});

byId("animals-all").addEventListener("click", () => {
  animalVisibility.fill(true);
  renderAnimalVisibility();
  applyAnimalVisibility();
  refreshActiveFilterPills();
});
byId("animals-none").addEventListener("click", () => {
  animalVisibility.fill(false);
  renderAnimalVisibility();
  applyAnimalVisibility();
  refreshActiveFilterPills();
});
byId("animals-invert").addEventListener("click", () => {
  animalVisibility = animalVisibility.map(value => value === false);
  renderAnimalVisibility();
  applyAnimalVisibility();
  refreshActiveFilterPills();
});
byId("animal-search-input")?.addEventListener("input", () => renderAnimalVisibility());

byId("trial-fraction").addEventListener("input", updateFraction);
byId("resample-button").addEventListener("click", () => {
  sampleSeed += 1;
  delete products.trajectory;
  delete products.polar;
  delete products.heading;
  const scope = scopeForCurrentView();
  if (["trajectory", "polar", "heading", "overview"].includes(scope)) scheduleCompute(scope);
});
byId("roi-show").addEventListener("change", () => {
  for (const renderer of spatialRenderers) renderer.setRoisVisible?.(byId("roi-show").checked);
});

byId("ring-enabled").addEventListener("change", () => scheduleLocalRingObserver(true));
byId("ring-context").addEventListener("change", () => applyLocalRingObserver(true));
byId("ring-match").addEventListener("change", () => scheduleLocalRingObserver(true));
byId("ring-active").addEventListener("change", () => {
  activeRing = Number(byId("ring-active").value) || 0;
  renderRingControls();
});
for (const id of ["ring-x", "ring-z", "ring-radius"]) {
  byId(id).addEventListener("input", updateActiveRing);
  byId(id).addEventListener("change", () => scheduleLocalRingObserver(true));
  byId(id).addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      scheduleLocalRingObserver(true);
      byId(id).blur();
    }
  });
}
byId("ring-radius-slider").addEventListener("input", () => {
  byId("ring-radius").value = byId("ring-radius-slider").value;
  updateActiveRing();
});
byId("ring-radius-slider").addEventListener("change", () => scheduleLocalRingObserver(true));

function addRing() {
  const current = rings[activeRing] || {x: 0, z: 0, r: 3};
  rings.push({...current, x: current.x + current.r * 0.5});
  activeRing = rings.length - 1;
  byId("ring-enabled").checked = true;
  renderRingControls();
  scheduleLocalRingObserver(true);
}
byId("ring-add").addEventListener("click", addRing);
byId("ring-quick-add").addEventListener("click", addRing);
byId("ring-delete").addEventListener("click", () => deleteRing(activeRing));
byId("ring-quick-delete").addEventListener("click", () => deleteRing(activeRing));

for (const id of ["heat-metric", "heat-scale", "heat-range-mode", "heat-cmin", "heat-cmax"]) {
  byId(id).addEventListener(id.startsWith("heat-c") ? "input" : "change", () => {
    applyHeatmapVisuals();
    persistState();
  });
}
for (const id of [
  "flow-metric", "flow-color-mode", "flow-velocity-mode", "flow-range-mode",
  "flow-cmin", "flow-cmax", "particle-rate", "trail-length", "flow-speed", "flow-variability",
]) {
  const event = ["flow-metric", "flow-color-mode", "flow-velocity-mode", "flow-range-mode"].includes(id) ? "change" : "input";
  byId(id).addEventListener(event, () => {
    applyDirectionVisuals();
    persistState();
  });
}
byId("figure-preset")?.addEventListener("change", () => {
  applyFigurePreset(byId("figure-preset").value, {announce: true, persist: true});
});
for (const id of ["trajectory-width", "trajectory-opacity"]) {
  byId(id).addEventListener("input", () => {
    const w = numberValue("trajectory-width", 1.35);
    const o = numberValue("trajectory-opacity", 0.56);
    trajectoryRenderer?.setLineStyle?.(w, o);
    if (byId("figure-preset")) {
      byId("figure-preset").value = resolveFigurePresetKey(w, o);
      syncQuickPills();
    }
    persistState();
  });
}
for (const id of ["transition-outcome", "transition-display", "transition-support"]) {
  byId(id).addEventListener(id === "transition-support" ? "input" : "change", applyTransitionVisuals);
}
for (const id of ["transition-path-width", "transition-path-opacity"]) {
  byId(id).addEventListener("input", () => {
    transitionRenderer?.setOverlayStyle?.(
      numberValue("transition-path-width", 1.4),
      numberValue("transition-path-opacity", 0.42),
    );
    persistState();
  });
}
byId("transition-split").addEventListener("change", () => scheduleCompute("transition", 20));
byId("transition-axis").addEventListener("change", () => {
  byId("transition-split-label").textContent = `Split ${byId("transition-axis").value.toUpperCase()}`;
  scheduleCompute("transition", 20);
});
byId("window-show").addEventListener("change", () => {
  trajectoryRenderer?.setObservationWindows?.(byId("window-show").checked ? observationWindows() : []);
  persistState();
});
byId("spatial-grid").addEventListener("change", () => {
  for (const renderer of spatialRenderers) renderer.setGridVisible?.(byId("spatial-grid").checked);
});
byId("show-marginals").addEventListener("change", () => {
  for (const renderer of spatialRenderers) renderer.setMarginalsVisible?.(byId("show-marginals").checked);
  persistState();
});

for (const id of ["mirror-axis", "mirror-coordinate"]) {
  byId(id).addEventListener("focus", () => setMirrorGuide({}));
  byId(id).addEventListener("input", () => {
    mirrorAxis = byId("mirror-axis").value === "z" ? "z" : "x";
    mirrorCoordinate = numberValue("mirror-coordinate", 0);
    setMirrorGuide({});
  });
  byId(id).addEventListener("change", () => {
    mirrorAxis = byId("mirror-axis").value === "z" ? "z" : "x";
    mirrorCoordinate = numberValue("mirror-coordinate", 0);
    saveMirrorPreferences();
    if (byId("mirror-pool").checked) scheduleDataUpdate(80);
    else persistState();
  });
}
byId("mirror-pair-add").addEventListener("click", () => {
  const key = mirrorGroupKey();
  const count = key ? (datasetHeader?.categories?.[key]?.length || 0) : 0;
  if (count < 2) return;
  const used = new Set(activeMirrorRules().flatMap(rule => [Number(rule.reference), Number(rule.reflected)]));
  const available = Array.from({length: count}, (_, code) => code).filter(code => !used.has(code));
  mirrorRules.push({
    reference: available[0] ?? 0,
    reflected: available[1] ?? (available[0] === 0 ? 1 : 0),
    groupBy: key,
  });
  renderMirrorPairs();
  setMirrorGuide(activeMirrorRules().at(-1));
  saveMirrorPreferences();
  persistState();
});
byId("mirror-pair-clear").addEventListener("click", () => {
  const key = mirrorGroupKey();
  mirrorRules = mirrorRules.filter(rule => (rule.groupBy || "config") !== key);
  renderMirrorPairs();
  setMirrorGuide(null);
  saveMirrorPreferences();
  scheduleDataUpdate(80);
});

for (const id of ["angle-source", "polar-angle-source"]) {
  byId(id).addEventListener("change", event => {
    syncAngleSourceControls(event.target.value);
    syncQuickPills();
  });
}
syncAngleSourceControls(byId("angle-source").value);

for (const id of ["unit-scale", "unit-name"]) {
  byId(id).addEventListener("change", () => {
    if (liveMode) liveUnitsFixed = true;
    else {
      uiStore.userModifiedUnits = true;
      uiStore.autoUnitsApplied = false;
      if (byId("unit-auto-badge")) byId("unit-auto-badge").hidden = true;
    }
    applyDisplayUnits(true);
    persistState();
  });
  byId(id).addEventListener("input", () => {
    if (liveMode) liveUnitsFixed = true;
    else {
      uiStore.userModifiedUnits = true;
      uiStore.autoUnitsApplied = false;
      if (byId("unit-auto-badge")) byId("unit-auto-badge").hidden = true;
    }
    applyDisplayUnits(true);
  });
}
for (const id of ["fig-panel-width", "fig-panel-height"]) {
  byId(id).addEventListener("change", () => persistState());
}
byId("plot-host-height").addEventListener("change", () => {
  applyPlotHostHeight(true);
  persistState();
});
applyDisplayUnits(false);
applyPlotHostHeight(false);
installDevicePixelRatioWatcher();

const FLIGHT_INTEGER_GATE_IDS = new Set([
  "max-trial-flight-stops",
  "max-run-flight-stops",
  "max-bout-stops",
  "max-run-stopped-trials",
]);
const FLIGHT_DEBOUNCE_IDS = new Set([
  "flight-gap-fill-ms",
  "flight-min-bout-ms",
]);

for (const id of [...FLIGHT_INTEGER_GATE_IDS, ...FLIGHT_DEBOUNCE_IDS, "flight-variance-threshold"]) {
  byId(id)?.addEventListener("input", () => {
    if (FLIGHT_DEBOUNCE_IDS.has(id)) syncFlightDebounceBadge();
    scheduleDataUpdate(160);
  });
}

for (const control of document.querySelectorAll("[data-scope]")) {
  control.addEventListener("change", () => {
    let scope = control.dataset.scope;
    const isFlightControl = (
      control.id === "flight-only"
      || control.id === "minimum-flight-percent"
      || control.id === "flight-variance-threshold"
      || control.id === "flight-sample-mode"
      || FLIGHT_INTEGER_GATE_IDS.has(control.id)
      || FLIGHT_DEBOUNCE_IDS.has(control.id)
    );
    if (control.id === "minimum-flight-percent") {
      control.value = Math.min(100, Math.max(0, optionalNumber(control.id) ?? 80));
      if (!byId("flight-only").checked) {
        persistState();
        return;
      }
    }
    if (control.id === "flight-variance-threshold" || scope === "flight") {
      const threshold = optionalNumber(control.id);
      control.value = threshold == null ? "" : Math.max(0, threshold);
      scope = "full";
    }
    if (FLIGHT_INTEGER_GATE_IDS.has(control.id)) {
      const val = optionalNumber(control.id);
      control.value = val == null ? "" : String(Math.max(0, Math.trunc(val)));
      scope = "full";
    }
    if (FLIGHT_DEBOUNCE_IDS.has(control.id)) {
      const val = optionalNumber(control.id);
      control.value = String(Math.max(0, val ?? 0));
      syncFlightDebounceBadge();
      scope = "full";
    }
    if (control.id === "flight-sample-mode") {
      control.value = normalizeFlightSampleMode(control.value);
      syncFlightDebounceBadge();
      applyFlightEmphasis(true);
      scope = "full";
    }
    if (scope === "layout") {
      updateColumns();
      persistState();
      return;
    }
    const hadPendingWork = workerBusy || Boolean(pendingCompute) || Boolean(scheduledScope);
    cancelPendingReport();
    currentDataEpoch += 1;
    latestRequest += 1;
    pendingCompute = null;
    clearTimeout(computeTimer);
    computeTimer = null;
    scheduledScope = null;
    scheduledExtra = {};
    if (control.id === "coordinate-space") {
      sharedView = null;
      recipeViewportPending = false;
      if (liveMode) liveViewFixed = false;
    }
    if (control.id === "roi-null-probability") {
      control.value = Math.max(0, Math.min(1, optionalNumber("roi-null-probability") ?? 0.5));
    }
    persistState();
    if (scope === "windows") {
      trajectoryRenderer?.setObservationWindows?.(byId("window-show").checked ? observationWindows() : []);
      delete products.windows;
      if (currentView === "windows") scheduleCompute("windows", 40);
      else armDeferredAnalysis();
    } else if (scope === "full" || scope === "movement") {
      scheduleDataUpdate(isFlightControl ? 0 : (scope === "full" ? 140 : 70));
    } else if (scope === "spatial") {
      delete products.heatmap;
      delete products.direction;
      delete products.transition;
      if (["occupancy", "direction", "transitions", "compare"].includes(currentView)) {
        scheduleCompute(scopeForCurrentView(), 70);
      }
    } else {
      const dependencies = new Set(scopeProducts[scope] || []);
      for (const product of dependencies) delete products[product];
      if (dependencies.has("roi")) {
        byId("download-choice-button").disabled = true;
        byId("roi-choice-summary").textContent = "Target counts will refresh for the current settings when Targets is opened.";
      }
      const visibleScope = scopeForCurrentView();
      const visibleProducts = scopeProducts[visibleScope] || [];
      if (visibleProducts.some(product => dependencies.has(product))) scheduleCompute(visibleScope, 70);
      else armDeferredAnalysis();
    }
    if (hadPendingWork && !scheduledScope) scheduleCompute(scopeForCurrentView(), 70);
  });
}

// Drag-and-drop & folder/file picker ingest
const DROP_SUPPORTED_RE = /\.(?:csv(?:\.gz)?|json)$/i;
const DROP_CSV_RE = /\.csv(?:\.gz)?$/i;

async function readDroppedEntry(entry, prefix, items) {
  if (entry.isFile) {
    if (DROP_SUPPORTED_RE.test(entry.name)) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      items.push({path: `${prefix}${entry.name}`, size: file.size, file});
    }
    return;
  }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  while (true) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const child of batch) await readDroppedEntry(child, `${prefix}${entry.name}/`, items);
  }
}

async function collectDroppedItems(transfer) {
  const items = [];
  const entries = [...(transfer.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) {
    for (const entry of entries) await readDroppedEntry(entry, "", items);
  } else {
    for (const file of transfer.files || []) {
      const path = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
      if (DROP_SUPPORTED_RE.test(path)) items.push({path, size: file.size, file});
    }
  }
  return items;
}

function collectPickedFiles(fileList) {
  const items = [];
  for (const file of fileList || []) {
    const path = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    if (DROP_SUPPORTED_RE.test(path)) items.push({path, size: file.size, file});
  }
  return items;
}

async function handleFileCollection(items, fallbackLabel = "dropped-data") {
  const csvItems = items.filter(item => DROP_CSV_RE.test(item.path));
  if (!csvItems.length) throw new Error("No .csv or .csv.gz files were found in that selection.");
  const firstParts = csvItems[0].path.split("/");
  const singleFolder = firstParts.length > 1 && csvItems.every(item => item.path.split("/")[0] === firstParts[0]);
  const folder = singleFolder ? firstParts[0] : "";
  if (singleFolder) {
    setStatus("working", "Locating dropped folder", `${formatCount(csvItems.length)} CSV files detected; checking local path.`);
    try {
      const response = await fetch("/api/resolve-drop", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({folder, files: csvItems.map(({path, size}) => ({path, size}))}),
      });
      if (response.ok) {
        const result = await response.json();
        if (result?.source) {
          sourceInput.value = result.source;
          await loadDataset(result.source);
          return;
        }
      }
    } catch (_) {
      /* fall through to direct file ingest */
    }
  }
  const label = folder || (csvItems.length === 1 ? csvItems[0].path.replace(/\.csv(?:\.gz)?$/i, "") : fallbackLabel);
  await loadDroppedFiles(items, label);
}

byId("choose-folder-button")?.addEventListener("click", () => byId("folder-picker")?.click());
byId("choose-files-button")?.addEventListener("click", () => byId("files-picker")?.click());
byId("folder-picker")?.addEventListener("change", async event => {
  const input = event.target;
  try {
    const items = collectPickedFiles(input.files);
    if (items.length) await handleFileCollection(items, "selected-folder");
  } catch (error) {
    sourceBrowser?.showSourceError(error.message);
    setStatus("error", "Could not load the selected folder", error.message);
  } finally {
    input.value = "";
  }
});
byId("files-picker")?.addEventListener("change", async event => {
  const input = event.target;
  try {
    const items = collectPickedFiles(input.files);
    if (items.length) await handleFileCollection(items, "selected-csvs");
  } catch (error) {
    sourceBrowser?.showSourceError(error.message);
    setStatus("error", "Could not load the selected files", error.message);
  } finally {
    input.value = "";
  }
});

let dragDepth = 0;
const dropOverlay = byId("drop-overlay");
function isExternalFileDrag(event) {
  const types = [...(event.dataTransfer?.types || [])];
  return types.includes("Files") || types.includes("text/uri-list");
}
window.addEventListener("dragenter", event => {
  if (liveMode || !isExternalFileDrag(event)) return;
  event.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
});
window.addEventListener("dragover", event => {
  if (liveMode || !isExternalFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  dropOverlay.hidden = false;
});
window.addEventListener("dragleave", event => {
  if (!dragDepth) return;
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener("drop", async event => {
  if (liveMode || !isExternalFileDrag(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  byId("source-popover").open = false;
  try {
    const items = await collectDroppedItems(event.dataTransfer);
    if (items.length) {
      await handleFileCollection(items, "dropped-files");
      return;
    }
    const uriList = (event.dataTransfer?.getData("text/uri-list") || "")
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line && !line.startsWith("#"));
    if (uriList && uriList.toLowerCase().startsWith("file://")) {
      sourceInput.value = uriList;
      await loadDataset(uriList);
      return;
    }
    throw new Error("No .csv or .csv.gz files were found in that drop.");
  } catch (error) {
    sourceBrowser?.showSourceError(error.message);
    setStatus("error", "Could not load the dropped data", error.message);
  }
});

// Live MATREX telemetry mode
const liveWindow = liveMode ? new LiveWindow() : null;
let liveRecipeTargets = {};
let pendingLiveRecipe = null;
let liveTargets = {};
let livePaused = false;
let liveRenderedRevision = -1;
let liveRenderedBoundary = -1;
let liveLastRefresh = 0;
let liveClearPending = false;
let livePublisher = null;

function readRecipeTargets(targets) {
  return Object.fromEntries(
    Object.entries(targets || {})
      .slice(0, 256)
      .filter(([, value]) => Array.isArray(value))
      .map(([key, values]) => [
        key,
        values
          .slice(0, 32)
          .filter(target => Number.isFinite(target?.x) && Number.isFinite(target?.z))
          .map(({x, z, r, angle, scale, type, side}) => ({
            x,
            z,
            r,
            angle,
            scale,
            type: typeof type === "string" ? type.slice(0, 120) : "Target",
            side: side === "left" || side === "right" ? side : (x < 0 ? "left" : (x > 0 ? "right" : "center")),
          })),
      ]),
  );
}

function refreshLiveCategories(previous) {
  const keys = [...activeCategoryKeys(datasetHeader), "animal"];
  if (keys.every(key => JSON.stringify(previous.categories?.[key]) === JSON.stringify(datasetHeader.categories?.[key]))) return;
  const selections = Object.fromEntries(keys.slice(0, -1).map(key => {
    const choices = filterChoices(key);
    const all = choices.every(choice => choice.checked);
    return [
      key,
      all ? null : new Set(choices.filter(choice => choice.checked).map(choice => previous.categories?.[key]?.[Number(choice.value)])),
    ];
  }));
  const oldVisibility = new Map((previous.categories?.animal || []).map((label, index) => [label, animalVisibility[index]]));
  for (const key of keys) {
    const previousNames = new Map((previous.categories?.[key] || []).map((label, index) => [label, displayNames[key]?.[index] || label]));
    displayNames[key] = (datasetHeader.categories?.[key] || []).map(label => previousNames.get(label) || label);
  }
  remapCategoryCodes(previous.categories || {});
  populateCategoryChecklists({
    byId,
    datasetHeader,
    displayNames,
    filterChoices,
    setFilterSelection,
    scheduleDataUpdate,
  });
  for (const [key, selected] of Object.entries(selections)) {
    if (selected) {
      for (const choice of filterChoices(key)) {
        choice.checked = selected.has(datasetHeader.categories?.[key]?.[Number(choice.value)]);
      }
    }
  }
  animalVisibility = (datasetHeader.categories?.animal || []).map(label => oldVisibility.get(label) !== false);
  renderAnimalVisibility();
  renderDisplayLabels();
  renderMirrorPairs();
}

function refreshLive(force = false) {
  force ||= liveClearPending;
  if (
    (livePaused && !force)
    || workerBusy
    || pendingCompute
    || scheduledScope
    || reportCapturing
    || (worker && !workerReady)
    || liveRenderedRevision === liveWindow.revision
  ) {
    return;
  }
  if (!force && transitionSelectionActive && liveRenderedBoundary === liveWindow.boundary) return;
  const now = performance.now();
  const cadence = ["trajectory", "heading", "compare"].includes(currentView) ? 750 : 4000;
  if (!force && liveRenderedBoundary === liveWindow.boundary && now - liveLastRefresh < cadence) return;
  const {header, columns} = liveWindow.dataset({...liveRecipeTargets, ...liveTargets});
  liveClearPending = false;
  document.body.dataset.liveEmpty = String(!(header.counts.retainedRows > 0));
  if (!datasetHeader && !header.counts.retainedRows) return;
  const previous = datasetHeader;
  datasetHeader = header;
  if (header.counts.retainedRows > 0 && byId("empty-welcome")) {
    byId("empty-welcome").hidden = true;
  }
  updateLiveUnits();
  if (!previous) {
    populateControls(true);
    if (pendingLiveRecipe) {
      applyRecipeControls(pendingLiveRecipe);
      pendingLiveRecipe = null;
    }
    worker = new Worker("/static/worker.js");
    worker.onmessage = handleWorkerMessage;
    worker.onerror = event => {
      workerBusy = false;
      workerReady = false;
      setStatus("error", "Worker crashed", event.message);
    };
  } else {
    refreshLiveCategories(previous);
    datasetSummary();
    for (const [key, control] of rangeControls) control.updateRange(header.filterHistograms[key]);
  }
  products = {};
  workerReady = false;
  liveRenderedRevision = liveWindow.revision;
  liveRenderedBoundary = liveWindow.boundary;
  liveLastRefresh = now;
  worker.postMessage({type: "init", header, columns}, Object.values(columns).map(column => column.buffer));
}

function updateLiveUnits() {
  if (liveUnitsFixed) return;
  const units = liveWindow.scale;
  byId("unit-scale").value = units && units !== 100 ? 1 / units : 1;
  byId("unit-name").value = units === 100 ? "cm" : (units ? "m" : "world units");
  applyDisplayUnits(false);
}

function setLiveStatus(status) {
  const title = livePaused ? "View paused" : status;
  if (statusTitle.textContent !== title) {
    setStatus("ready", title, "Live samples · bounded observation window · open Live for receiver and rig status.");
  }
}

function startLiveMode() {
  document.body.classList.add("live-mode");
  document.body.dataset.liveEmpty = "true";
  if (byId("empty-welcome")) byId("empty-welcome").hidden = true;
  updateLiveUnits();
  byId("source-popover").hidden = true;
  byId("live-controls").hidden = false;
  byId("live-link").hidden = true;
  document.title = "daarideepa · Live MATREX trajectories";
  setStatus("ready", "Waiting for publisher", "Open Live for connection and rig status.");
  mountLiveControls({
    receive(data, frame, context, status) {
      liveWindow.ingest(data, frame, context);
      const identity = JSON.stringify([liveWindow.publisher, liveWindow.session, liveWindow.scale]);
      if (identity !== livePublisher) {
        liveTargets = {};
        livePublisher = identity;
      }
      const treatment = context.experiment?.configFile || context.experiment?.design;
      if (
        frame
        && treatment
        && Array.isArray(context.targets)
        && (!frame.system?.phase || frame.system.phase === context.experiment?.phase)
      ) {
        const targets = readRecipeTargets({[treatment]: context.targets})[treatment];
        if (JSON.stringify(targets) !== JSON.stringify(liveTargets[treatment])) {
          liveTargets = {...liveTargets, [treatment]: targets};
          liveWindow.revision += 1;
        }
      }
      setLiveStatus(status);
    },
    connectionLost() {
      setLiveStatus("Viewer connection lost · reconnecting");
    },
    clear() {
      const sequence = liveWindow.sequence;
      liveWindow.clear();
      liveWindow.sequence = sequence;
      liveClearPending = true;
      refreshLive(true);
    },
    pause(paused) {
      livePaused = paused;
      setLiveStatus(livePaused ? "View paused" : "Waiting for publisher");
      if (!paused) refreshLive(true);
    },
  });
  setInterval(refreshLive, 250);
}

const urlSource = new URLSearchParams(location.search).get("source");

function syncQuickPills() {
  for (const group of document.querySelectorAll("[data-sync-select]")) {
    const select = byId(group.dataset.syncSelect);
    if (!select) continue;
    for (const btn of group.querySelectorAll("button[data-value]")) {
      const active = btn.dataset.value === select.value;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }
}

for (const group of document.querySelectorAll("[data-sync-select]")) {
  const select = byId(group.dataset.syncSelect);
  if (!select) continue;
  group.addEventListener("click", event => {
    const btn = event.target.closest("button[data-value]");
    if (!btn || btn.disabled || btn.dataset.value === select.value) return;
    select.value = btn.dataset.value;
    select.dispatchEvent(new Event("change", {bubbles: true}));
    syncQuickPills();
  });
  select.addEventListener("change", syncQuickPills);
}

byId("hud-reset-view")?.addEventListener("click", () => resetViewButton.click());
byId("rail-clean-button")?.addEventListener("click", () => byId("clean-button").click());
syncQuickPills();

if (liveMode) {
  startLiveMode();
} else {
  fetch("/native-config.json")
    .then(response => response.json())
    .then(config => {
      const source = urlSource || config.defaultSource || "";
      sourceInput.value = source;
      if (source) {
        if (byId("empty-welcome")) byId("empty-welcome").hidden = true;
        loadDataset(source);
      }
    })
    .catch(() => {
      if (urlSource) {
        if (byId("empty-welcome")) byId("empty-welcome").hidden = true;
        loadDataset(urlSource);
      }
    });
}
