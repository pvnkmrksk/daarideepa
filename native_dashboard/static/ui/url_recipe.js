import {
  ALL_CATEGORY_KEYS, adaptiveRangeSteps, displayRangeBound,
} from "/static/ui/store.js";

export const RANGE_IDS = {
  trial: ["trial-min", "trial-max"],
  step: ["step-min", "step-max"],
  replicate: ["replicate-min", "replicate-max"],
  time: ["time-min", "time-max"],
  resultant: ["resultant-min", "resultant-max"],
  peak: ["peak-min", "peak-max"],
  displacement: ["disp-min", "disp-max"],
  distance: ["distance-min", "distance-max"],
};

export const RECIPE_VISUAL_IDS = [
  "figure-preset", "trajectory-width", "trajectory-opacity", "heat-metric", "heat-scale",
  "heat-range-mode", "heat-cmin", "heat-cmax", "flow-metric",
  "flow-range-mode", "flow-cmin", "flow-cmax", "particle-rate",
  "trail-length", "flow-speed", "flow-variability", "flow-color-mode",
  "flow-velocity-mode", "polar-mode", "playback-scope", "playback-speed",
  "playback-cap", "unit-scale", "unit-name", "fig-panel-width",
  "fig-panel-height", "plot-host-height", "transition-split", "trial-fraction",
  "transition-outcome", "transition-display", "transition-support",
  "transition-path-width", "transition-path-opacity",
];

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function liveRangesFromDom(byId) {
  return Object.fromEntries(Object.entries(RANGE_IDS).map(([key, ids]) => [
    key,
    ids.map(id => byId(id)?.value !== "" && byId(id)?.value != null ? Number(byId(id).value) : null),
  ]));
}

export function liveRangeFiltersFromDom(byId) {
  return Object.fromEntries(Object.entries(liveRangesFromDom(byId)).map(([key, [lo, hi]]) => [
    key,
    lo == null && hi == null
      ? null
      : (lo != null && hi != null && lo > hi ? [hi, lo] : [lo ?? -Infinity, hi ?? Infinity]),
  ]));
}

export const DEFAULT_FLIGHT_GAP_FILL_MS = 250;
export const DEFAULT_FLIGHT_MIN_BOUT_MS = 300;
export const VALID_FLIGHT_SAMPLE_MODES = new Set(["dim", "mask", "full"]);

function optionalNonNegativeInteger(byId, optionalNumber, id) {
  const el = byId(id);
  if (el?.disabled) return null;
  const raw = optionalNumber(id);
  return raw == null ? null : Math.max(0, Math.trunc(raw));
}

export function normalizeFlightSampleMode(value, legacyDimNonFlying = undefined) {
  if (VALID_FLIGHT_SAMPLE_MODES.has(value)) return value;
  if (legacyDimNonFlying === false) return "full";
  return "dim";
}

/**
 * Restore flight, morphological debounce, and motivation gate controls into the DOM
 * from either URL `quality` JSON (`restoreStateFromUrl`) or `recipe.state` (`applyRecipeControls`).
 */
export function applyFlightStateControls(byId, source = {}) {
  const s = source && typeof source === "object" ? source : {};
  const setVal = (id, val) => {
    const el = byId(id);
    if (el) el.value = val;
  };
  const setIntOrBlank = (id, val) => {
    const el = byId(id);
    if (!el) return;
    if (val === null || val === undefined || val === "") {
      el.value = "";
      return;
    }
    const n = Number(val);
    el.value = Number.isFinite(n) ? String(Math.max(0, Math.trunc(n))) : "";
  };

  if (byId("flight-only")) byId("flight-only").checked = s.flightOnly === true;
  setVal("minimum-flight-percent", s.minimumFlightPercent ?? 80);
  setVal("flight-variance-threshold", s.flightVarianceThreshold ?? "");
  setVal(
    "flight-gap-fill-ms",
    s.flightGapFillMs != null && Number.isFinite(Number(s.flightGapFillMs))
      ? Math.max(0, Number(s.flightGapFillMs))
      : DEFAULT_FLIGHT_GAP_FILL_MS,
  );
  setVal(
    "flight-min-bout-ms",
    s.flightMinBoutMs != null && Number.isFinite(Number(s.flightMinBoutMs))
      ? Math.max(0, Number(s.flightMinBoutMs))
      : DEFAULT_FLIGHT_MIN_BOUT_MS,
  );
  setIntOrBlank("max-trial-flight-stops", s.maxTrialFlightStops);
  setIntOrBlank("max-run-flight-stops", s.maxRunFlightStops);
  setIntOrBlank("max-bout-stops", s.maxBoutStops);
  setIntOrBlank("max-run-stopped-trials", s.maxRunStoppedTrials);
  setVal("flight-sample-mode", normalizeFlightSampleMode(s.flightSampleMode, s.dimNonFlying));
}

export function restoreStateFromUrl(byId, search = "") {
  const params = new URLSearchParams(search);
  let quality = {};
  try {
    quality = JSON.parse(params.get("quality") || "{}") || {};
  } catch (_) {
    quality = {};
  }
  applyFlightStateControls(byId, quality);
  return quality;
}

/**
 * Collect the complete worker compute state, including #10 MATREX v2.1 fields,
 * Wave-7 flight morphology + motivation gates, and fixing blank #time-max fallback.
 */
export function collectAnalysisState(ctx) {
  const {
    byId, datasetHeader, liveMode, selectedCodes, rangeValue, numberValue,
    optionalNumber, dimNonFlyingEnabled, mirrorRules, mirrorAxis, mirrorCoordinate,
    rings, displayNames, observationWindows, currentLens, currentView,
    panelOrders, sampleSeed, uiStore,
  } = ctx;

  const ranges = datasetHeader.ranges || {};
  const categoryKeys = ALL_CATEGORY_KEYS.filter(key => Array.isArray(datasetHeader?.categories?.[key]) && datasetHeader.categories[key].length > 0);
  const filters = Object.fromEntries(categoryKeys.map(key => [key, selectedCodes(key)]));

  const hasEmptyRigSegments = Boolean(
    datasetHeader?.telemetry?.hasEmptyRigs
    || datasetHeader?.arrays?.segmentEmptyRig
    || Number(datasetHeader?.counts?.emptyRigSegments) > 0
  );

  const rawSampleMode = byId("flight-sample-mode")?.disabled ? "" : byId("flight-sample-mode")?.value;
  const flightSampleMode = normalizeFlightSampleMode(rawSampleMode);
  const rawGapFill = byId("flight-gap-fill-ms")?.disabled ? null : optionalNumber("flight-gap-fill-ms");
  const rawMinBout = byId("flight-min-bout-ms")?.disabled ? null : optionalNumber("flight-min-bout-ms");
  const rawVarThr = byId("flight-variance-threshold")?.disabled ? null : optionalNumber("flight-variance-threshold");

  return {
    filters,
    ranges: liveMode ? liveRangeFiltersFromDom(byId) : {
      trial: rangeValue("trial-min", "trial-max", ranges.trial || [0, 0]),
      step: rangeValue("step-min", "step-max", ranges.step || [0, 0]),
      replicate: rangeValue("replicate-min", "replicate-max", ranges.replicate || [1, 1]),
      // Bug fix: blank #time-max falls back to full ranges.time[1], not playbackQuantiles.median!
      time: rangeValue("time-min", "time-max", [0, ranges.time?.[1] ?? datasetHeader.playbackMax ?? 0]),
      resultant: rangeValue("resultant-min", "resultant-max", ranges.resultant || [0, 1]),
      peak: rangeValue("peak-min", "peak-max", ranges.peakSpeed || [0, 1]),
      displacement: rangeValue("disp-min", "disp-max", ranges.displacement || [0, 1]),
      distance: rangeValue("distance-min", "distance-max", ranges.distance || [0, 1]),
    },
    coordinateSpace: byId("coordinate-space")?.value || "arena",
    excludeEmptyRigs: hasEmptyRigSegments ? Boolean(byId("exclude-empty-rigs")?.checked ?? true) : false,
    minSteeringVar: Math.max(0, numberValue("min-steering-var", 0)),
    excludedSegments: uiStore?.excludedSegments?.size ? [...uiStore.excludedSegments].sort((a, b) => a - b) : [],
    excludedSegmentIds: uiStore?.excludedSegments?.size
      ? [...uiStore.excludedSegments]
        .sort((a, b) => a - b)
        .map(seg => datasetHeader?.segmentIds?.[seg] || uiStore?.segmentCatalog?.[seg]?.segId)
        .filter(Boolean)
      : [],
    soloSegment: uiStore?.soloSegment != null ? Number(uiStore.soloSegment) : null,
    soloSegmentId: uiStore?.soloSegment != null
      ? (datasetHeader?.segmentIds?.[uiStore.soloSegment] || uiStore?.segmentCatalog?.[uiStore.soloSegment]?.segId || null)
      : null,
    jumpThreshold: numberValue("jump-threshold"),
    jumpBufferMs: numberValue("jump-buffer", 100),
    minDisplacement: numberValue("min-displacement"),
    edgeTrim: numberValue("edge-trim"),
    groupBy: byId("group-by").value,
    panelColumns: numberValue("panel-columns"),
    overviewGrouping: byId("overview-grouping").value,
    colorBy: byId("color-by").value,
    pointBudget: numberValue("point-budget", 150000),
    movingOnly: byId("moving-only").checked,
    mirrorPool: byId("mirror-pool").checked,
    mirrorRules: mirrorRules.map(rule => ({
      reference: Number(rule.reference),
      reflected: Number(rule.reflected),
      groupBy: rule.groupBy || "config",
      axis: mirrorAxis,
      coordinate: mirrorCoordinate,
      label: rule.label || "",
    })),
    mirrorAxis,
    mirrorCoordinate,
    walkThreshold: numberValue("walk-threshold"),
    binSize: numberValue("bin-size", 0),
    gridOrigin: byId("grid-center-origin").checked ? "center" : "edge",
    boundPercent: numberValue("bound-percent", 98),
    angleSource: byId("angle-source").value,
    statsUnit: byId("stats-unit").value,
    polarR: [numberValue("polar-r-min", 0), numberValue("polar-r-max", 1)],
    polarValidMin: numberValue("polar-valid-min", 0),
    polarMode: byId("polar-mode").value,
    roiReach: numberValue("roi-reach", 3),
    roiNullProbability: Math.max(0, Math.min(1, optionalNumber("roi-null-probability") ?? 0.5)),
    roiEntered: byId("roi-entered").checked,
    roiTrim: byId("roi-trim").checked,
    flightOnly: !byId("flight-only")?.disabled && Boolean(byId("flight-only")?.checked),
    dimNonFlying: typeof dimNonFlyingEnabled === "function" ? Boolean(dimNonFlyingEnabled()) : flightSampleMode === "dim",
    flightSampleMode,
    minimumFlightPercent: Math.min(100, Math.max(0, optionalNumber("minimum-flight-percent") ?? 80)),
    flightVarianceThreshold: rawVarThr == null ? null : Math.max(0, rawVarThr),
    flightGapFillMs: Math.max(0, rawGapFill ?? DEFAULT_FLIGHT_GAP_FILL_MS),
    flightMinBoutMs: Math.max(0, rawMinBout ?? DEFAULT_FLIGHT_MIN_BOUT_MS),
    maxTrialFlightStops: optionalNonNegativeInteger(byId, optionalNumber, "max-trial-flight-stops"),
    maxRunFlightStops: optionalNonNegativeInteger(byId, optionalNumber, "max-run-flight-stops"),
    maxBoutStops: optionalNonNegativeInteger(byId, optionalNumber, "max-bout-stops"),
    maxRunStoppedTrials: optionalNonNegativeInteger(byId, optionalNumber, "max-run-stopped-trials"),
    ringEnabled: byId("ring-enabled").checked,
    ringContext: byId("ring-context").checked,
    ringMatch: byId("ring-match").value,
    rings: rings.map(ring => ({...ring})),
    labels: displayNames,
    playbackPercentile: byId("playback-cap").value,
    headingMode: byId("heading-mode").value,
    headingBin: numberValue("heading-bin", 2),
    transitionSplit: optionalNumber("transition-split"),
    transitionAxis: byId("transition-axis").value,
    showMarginals: byId("show-marginals").checked,
    headingSectors: numberValue("heading-sectors", 36),
    windows: observationWindows(),
    windowsVisible: byId("window-show").checked,
    lens: currentLens,
    view: currentView,
    panelOrders,
    sampleSeed,
  };
}

export function persistUrlState(ctx, state) {
  const {byId, datasetHeader, liveMode, uiStore, rings, panelOrders, saveMirrorPreferences} = ctx;
  if (!datasetHeader) return;
  const url = new URL(location.href);
  const params = url.searchParams;
  if (liveMode) params.delete("source");
  else params.set("source", datasetHeader.pattern);

  params.set("group", state.groupBy);
  params.set("color", state.colorBy);
  if (state.coordinateSpace && state.coordinateSpace !== "arena") params.set("coord", state.coordinateSpace);
  else params.delete("coord");
  if (state.mirrorPool) params.set("mirror", "1"); else params.delete("mirror");
  if (state.mirrorRules.length) params.set("mirrorRules", JSON.stringify(state.mirrorRules)); else params.delete("mirrorRules");
  params.set("maxis", state.mirrorAxis);
  params.set("mline", state.mirrorCoordinate);
  if (state.panelColumns) params.set("cols", state.panelColumns); else params.delete("cols");
  if (state.binSize) params.set("bin", state.binSize); else params.delete("bin");
  params.set("gcenter", state.gridOrigin === "edge" ? "0" : "1");
  params.set("bound", state.boundPercent);
  params.set("angle", state.angleSource);
  params.set("unit", state.statsUnit);
  params.set("pmode", state.polarMode);
  params.set("pcap", state.playbackPercentile);
  params.set("pscope", byId("playback-scope").value);

  if ((!liveMode && uiStore?.userModifiedUnits) || ctx.liveUnitsFixed) {
    params.set("uscale", byId("unit-scale").value);
    params.set("uname", byId("unit-name").value);
  } else if (!uiStore?.autoUnitsApplied) {
    params.set("uscale", byId("unit-scale").value);
    params.set("uname", byId("unit-name").value);
  } else {
    params.delete("uscale");
    params.delete("uname");
  }

  params.set("figw", byId("fig-panel-width").value);
  params.set("figh", byId("fig-panel-height").value);
  params.set("pheight", byId("plot-host-height").value);
  params.set("hmode", state.headingMode);
  params.set("hbin", state.headingBin);
  params.set("hsec", state.headingSectors);
  params.set("windows", JSON.stringify(state.windows));
  if (state.windowsVisible) params.set("wshow", "1"); else params.delete("wshow");
  params.set("lens", state.lens);
  params.set("view", state.view);
  params.set("overview", state.overviewGrouping);
  if (Object.keys(panelOrders).length) params.set("order", JSON.stringify(panelOrders));
  else params.delete("order");

  if (liveMode) {
    const selected = Object.fromEntries(Object.entries(state.filters).filter(([key, codes]) =>
      codes.length !== (datasetHeader.categories[key]?.length || 0)).map(([key, codes]) =>
      [key, codes.map(code => datasetHeader.categories[key]?.[code]).filter(Boolean)]));
    params.set("liveFilters", JSON.stringify(selected));
    params.set("ranges", JSON.stringify(liveRangesFromDom(byId)));
  } else {
    params.set("filters", JSON.stringify(state.filters));
    params.set("ranges", JSON.stringify(state.ranges));
  }

  params.set("quality", JSON.stringify({
    jumpThreshold: state.jumpThreshold,
    jumpBufferMs: state.jumpBufferMs,
    minDisplacement: state.minDisplacement,
    edgeTrim: state.edgeTrim,
    movingOnly: state.movingOnly,
    walkThreshold: state.walkThreshold,
    roiReach: state.roiReach,
    roiNullProbability: state.roiNullProbability,
    roiEntered: state.roiEntered,
    roiTrim: state.roiTrim,
    flightOnly: state.flightOnly,
    minimumFlightPercent: state.minimumFlightPercent,
    dimNonFlying: state.dimNonFlying,
    flightSampleMode: state.flightSampleMode,
    flightVarianceThreshold: state.flightVarianceThreshold,
    flightGapFillMs: state.flightGapFillMs,
    flightMinBoutMs: state.flightMinBoutMs,
    maxTrialFlightStops: state.maxTrialFlightStops,
    maxRunFlightStops: state.maxRunFlightStops,
    maxBoutStops: state.maxBoutStops,
    maxRunStoppedTrials: state.maxRunStoppedTrials,
    polarR: state.polarR,
    polarValidMin: state.polarValidMin,
    excludeEmptyRigs: state.excludeEmptyRigs,
    minSteeringVar: state.minSteeringVar,
  }));

  if (state.soloSegment != null) params.set("solo", String(state.soloSegment));
  else params.delete("solo");
  if (state.excludedSegments?.length) params.set("excl", JSON.stringify(state.excludedSegments));
  else params.delete("excl");

  if (byId("figure-preset")?.value) params.set("fpreset", byId("figure-preset").value);
  params.set("tw", byId("trajectory-width").value);
  params.set("topacity", byId("trajectory-opacity").value);
  params.set("hmetric", byId("heat-metric").value);
  params.set("hscale", byId("heat-scale").value);
  params.set("hrange", byId("heat-range-mode").value);
  params.set("hcmin", byId("heat-cmin").value);
  params.set("hcmax", byId("heat-cmax").value);
  params.set("fmetric", byId("flow-metric").value);
  params.set("frange", byId("flow-range-mode").value);
  params.set("fcmin", byId("flow-cmin").value);
  params.set("fcmax", byId("flow-cmax").value);
  params.set("prate", byId("particle-rate").value);
  params.set("trail", byId("trail-length").value);
  params.set("fspeed", byId("flow-speed").value);
  params.set("fvar", byId("flow-variability").value);
  params.set("fcolor", byId("flow-color-mode").value);
  params.set("fvelocity", byId("flow-velocity-mode").value);
  if (state.transitionSplit == null) params.delete("tsplit"); else params.set("tsplit", state.transitionSplit);
  params.set("taxis", state.transitionAxis);
  if (state.showMarginals) params.set("marginals", "1"); else params.delete("marginals");
  params.set("toutcome", byId("transition-outcome").value);
  params.set("tdisplay", byId("transition-display").value);
  params.set("tsupport", byId("transition-support").value);
  if (state.ringEnabled) params.set("ring", "1"); else params.delete("ring");
  if (state.ringContext) params.set("ringcontext", "1"); else params.set("ringcontext", "0");
  params.set("rings", JSON.stringify(rings));
  params.set("ringmatch", state.ringMatch);

  history.replaceState(null, "", url);
  saveMirrorPreferences();
}

export function buildViewRecipe(ctx, formatNumber) {
  const {
    byId, datasetHeader, sourceInput, sharedView, liveMode,
    mirrorAxis, mirrorCoordinate, mirrorGroupKey,
  } = ctx;
  const state = collectAnalysisState(ctx);
  const allCatKeys = [...ALL_CATEGORY_KEYS, "mirrorConfig"].filter(
    key => Array.isArray(datasetHeader?.categories?.[key]),
  );
  return {
    schema: "daari-deepa-view/v1",
    source: datasetHeader?.pattern || sourceInput.value,
    filtersByLabel: Object.fromEntries(Object.entries(state.filters).map(([key, codes]) => [
      key, codes.map(code => datasetHeader?.categories?.[key]?.[code]).filter(Boolean),
    ])),
    state,
    viewport: sharedView ? {...sharedView} : null,
    categoryLabels: Object.fromEntries(allCatKeys.map(key => [key, datasetHeader?.categories?.[key] || []])),
    openRanges: liveMode ? liveRangesFromDom(byId) : Object.fromEntries(Object.entries(state.ranges).map(([key, limits]) => {
      const histogram = datasetHeader?.filterHistograms?.[key];
      const range = histogram?.range;
      const integer = key === "trial" || key === "step" || key === "replicate";
      const {digits} = adaptiveRangeSteps(histogram?.displayRange || range, integer, key);
      return [
        key,
        limits.map((value, index) => (
          range && value === displayRangeBound(range[index], integer, index === 1, digits) ? null : value
        )),
      ];
    })),
    targetFrame: {
      convention: "Unity left-handed X/Z; negative X is left, positive X is right",
      mirroredPoolTransform: mirrorAxis === "x"
        ? `X → ${formatNumber(2 * mirrorCoordinate, 1)} − X; orientation and movement heading → −angle; Z and time unchanged`
        : `Z → ${formatNumber(2 * mirrorCoordinate, 1)} − Z; orientation and movement heading → 180° − angle; X and time unchanged`,
      pairingAxis: mirrorGroupKey(),
      configs: datasetHeader?.configPresentation || {},
      targetsByTreatment: datasetHeader?.rois || {},
      targetsByFolderTreatment: datasetHeader?.roisByFolderConfig || {},
      roiConflicts: datasetHeader?.roiConflicts || [],
    },
    visuals: Object.fromEntries(RECIPE_VISUAL_IDS.map(id => [id, byId(id)?.value])),
  };
}
