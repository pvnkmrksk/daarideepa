/* Modular Web Worker coordinator: loads worker modules, manages product caches, and dispatches RPCs. */

const WORKER_SCRIPT_PARTS = [
  "/static/worker/table.js",
  "/static/worker/filter_engine.js",
  "/static/worker/spatial_builders.js",
  "/static/worker/chart_builders.js",
  "/static/worker/inference.js",
];

if (typeof importScripts === "function") {
  importScripts(...WORKER_SCRIPT_PARTS);
} else if (typeof self === "object" && typeof self?.importScripts === "function") {
  self.importScripts(...WORKER_SCRIPT_PARTS);
}

function containsTypedArray(value) {
  if (!value || typeof value !== "object") return false;
  if (ArrayBuffer.isView(value)) return true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) if (containsTypedArray(value[i])) return true;
    return false;
  }
  for (const child of Object.values(value)) if (containsTypedArray(child)) return true;
  return false;
}

function buffers(value, into = []) {
  if (!value || typeof value !== "object") return into;
  if (ArrayBuffer.isView(value)) { into.push(value.buffer); return into; }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) buffers(value[i], into);
    return into;
  }
  for (const child of Object.values(value)) buffers(child, into);
  return into;
}

// Only clone subtrees that hold detachable TypedArrays; plain JSON objects/tables
// (choice cards, segmentTable, animalTable) are already structured-cloned by postMessage.
function copyProduct(value) {
  if (!value || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) return value.slice();
  if (!containsTypedArray(value)) return value;
  if (Array.isArray(value)) return value.map(copyProduct);
  const out = {};
  for (const [key, child] of Object.entries(value)) out[key] = copyProduct(child);
  return out;
}

function cachedProduct(name, analysis, key, builder) {
  const cacheName = analysis?.overviewPooled ? `${name}:pooled` : name;
  const previous = analyticalProductCache.get(cacheName);
  const panels = name === "diagnostics" ? "" : lastPanelKey;
  if (previous?.analysis === analysis && previous.key === key && previous.panels === panels) {
    // postMessage transfers/detaches drawing buffers. Always return fresh views
    // so a warm interaction cannot consume the immutable worker-side cache.
    return copyProduct(previous.value);
  }
  const value = builder();
  analyticalProductCache.set(cacheName, {analysis, key, panels, value: copyProduct(value)});
  return value;
}

function compute(message) {
  const {state, requestId} = message;
  selectCoordinateFrame(state);
  currentFlight = state.flightOnly || state.colorBy === "flight" || flightThreshold(state) !== null
    ? selectFlight(state)
    : data.flightStatus ? {status: data.flightStatus, fractions: data.segmentFlightFraction} : null;
  const key = analysisKey(state);
  const ringKey = curtainKey(state);
  const layoutKey = panelKey(state);
  const analysisChanged = key !== lastAnalysisKey;
  const curtainChanged = ringKey !== lastCurtainKey;
  const panelChanged = layoutKey !== lastPanelKey;
  if (analysisChanged || !lastBaseAnalysis) {
    lastBaseAnalysis = buildAnalysis(state); lastAnalysisKey = key;
    lastPanelKey = layoutKey;
  } else if (panelChanged) {
    applyPanelMapping(state, lastBaseAnalysis); lastPanelKey = layoutKey;
  }
  if (analysisChanged || curtainChanged || panelChanged || !lastAnalysis) {
    lastAnalysis = applyCurtain(state, lastBaseAnalysis);
    lastCurtainKey = ringKey;
    lastOccupancy = null; lastOccupancyKey = "";
    lastTransitionGeometry = null;
  }
  const report = message.scope === "report";
  const scope = report ? "full" : (message.scope || "full");
  const productAnalysis = ["overview", "overviewPreview"].includes(scope) && state.overviewGrouping !== "panels"
    ? pooledAnalysis(lastAnalysis) : lastAnalysis;
  const products = {};
  const trajectoryKey = JSON.stringify([state.movingOnly, state.walkThreshold, state.pointBudget,
    state.sampleSeed, state.colorBy, flightThreshold(state), state.panelColumns,
    state.playbackPercentile, ringKey, activeCoordinateSpace]);
  const polarKey = JSON.stringify([state.angleSource, state.movingOnly, state.walkThreshold,
    state.polarR, state.polarValidMin, state.statsUnit, state.colorBy, state.sampleSeed,
    state.polarMode, state.panelColumns]);
  const transitionKey = JSON.stringify([state.binSize, state.boundPercent, state.gridOrigin,
    state.transitionAxis, state.transitionSplit, state.panelColumns, activeCoordinateSpace]);

  const directionKey = JSON.stringify([state.binSize, state.boundPercent, state.gridOrigin,
    state.angleSource, state.movingOnly, state.walkThreshold, state.panelColumns,
    ringKey, activeCoordinateSpace]);

  if (["full", "trajectory", "movement", "color", "sample", "overview"].includes(scope)) {
    products.trajectory = cachedProduct("trajectory", productAnalysis, trajectoryKey,
      () => buildTrajectory(state, productAnalysis));
  }
  if (["full", "spatial", "heatmap", "overview", "overviewPreview"].includes(scope)) {
    products.heatmap = buildOccupancy(state, productAnalysis);
  }
  if (["full", "spatial", "direction", "overview", "overviewPreview"].includes(scope)) {
    products.direction = cachedProduct("direction", productAnalysis, directionKey,
      () => buildDirection(state, productAnalysis));
    if (scope === "spatial") {
      products.transition = cachedProduct("transition", lastAnalysis, transitionKey,
        () => buildTransition(state, lastAnalysis));
      lastTransitionGeometry = {
        nx: products.transition.nx, nz: products.transition.nz,
        x0: products.transition.x0, z0: products.transition.z0, bin: products.transition.bin,
      };
    }
  } else if (scope === "movement") {
    products.direction = cachedProduct("direction", productAnalysis, directionKey,
      () => buildDirection(state, productAnalysis));
  }
  if (["full", "movement", "color", "sample", "statistics", "polar", "overview", "background"].includes(scope)) {
    products.polar = cachedProduct("polar", productAnalysis, polarKey, () => buildPolar(state, productAnalysis));
  }
  if (["full", "movement", "color", "sample", "heading", "playback", "background"].includes(scope)) {
    products.heading = cachedProduct("heading", productAnalysis, JSON.stringify([
      state.angleSource, state.movingOnly, state.walkThreshold, state.headingMode,
      state.headingBin, state.headingSectors, state.colorBy, state.sampleSeed,
      state.panelColumns, state.playbackPercentile, flightThreshold(state),
    ]), () => buildHeading(state, productAnalysis));
  }
  if (["full", "statistics", "metrics", "background"].includes(scope)) {
    products.metrics = cachedProduct("metrics", productAnalysis, state.statsUnit, () => buildMetrics(state, productAnalysis));
  }
  if (["full", "statistics", "movement", "roi", "background"].includes(scope)) {
    products.roi = cachedProduct("roi", productAnalysis, JSON.stringify([state.angleSource, state.roiNullProbability]),
      () => buildRoi(state, productAnalysis));
  }
  if (["full", "diagnostics"].includes(scope)) {
    products.diagnostics = cachedProduct("diagnostics", data, "", buildDiagnostics);
  }
  if (analysisChanged || curtainChanged || panelChanged || scope === "full") {
    products.filterHistograms = buildFilterHistograms(lastAnalysis, state);
  }
  if (scope === "statistics" || report) {
    products.statistics = cachedProduct("statistics", productAnalysis, JSON.stringify([
      state.statsUnit, state.angleSource, state.movingOnly, state.walkThreshold,
      state.polarR, state.polarValidMin, state.roiNullProbability,
    ]), () => buildStatistics(products.metrics, products.polar, productAnalysis, state, products.roi));
  }
  if (scope === "transition" || report) {
    products.transition = cachedProduct("transition", lastAnalysis, transitionKey,
      () => buildTransition(state, lastAnalysis));
    lastTransitionGeometry = {
      nx: products.transition.nx, nz: products.transition.nz,
      x0: products.transition.x0, z0: products.transition.z0, bin: products.transition.bin,
    };
  }
  if (["windows", "background"].includes(scope) || report) {
    products.windows = cachedProduct("windows", lastAnalysis, JSON.stringify([
      state.windows, state.angleSource, activeCoordinateSpace,
    ]), () => buildWindows(state, lastAnalysis));
  }
  const segmentOptions = analysisChanged || curtainChanged || panelChanged || scope === "full"
    ? experimentOrderedSegments(lastAnalysis.visibleSegments).map(seg => {
      const vr = header.categories.vr[data.segmentVr[seg]] || "VR";
      const fly = header.categories.fly[data.segmentFly[seg]] || "animal";
      return {
        code: seg,
        label: `${vr} · ${fly} · replicate ${data.segmentReplicate[seg]} · trial ${data.segmentTrial[seg]} / step ${data.segmentStep[seg]}`,
        duration: retainedTimeMaximum(seg, lastAnalysis.rowKeep),
        animal: data.segmentAnimal[seg],
        vr: data.segmentVr[seg],
        replicate: data.segmentReplicate[seg],
        trial: data.segmentTrial[seg],
        step: data.segmentStep[seg],
      };
    })
    : null;
  const sourceRows = header.counts?.sourceRows ?? data.segment.length;
  const retainedRows = header.counts?.retainedRows ?? data.segment.length;
  const result = {
    type: "result", requestId, scope: report ? "report" : scope, quiet: !!message.quiet, products,
    summary: {
      visibleRows: lastAnalysis.visibleRows,
      visibleSegments: lastAnalysis.visibleSegments.length,
      animals: lastAnalysis.animals,
      panels: lastAnalysis.panelCount,
      filterMs: lastAnalysis.filterMs,
      medianDt,
      hasExactRowDt: Boolean(data.rowDt),
      sourceRows,
      retainedRows,
      retentionRatio: sourceRows > 0 ? retainedRows / sourceRows : 1,
      coordinateSpace: activeCoordinateSpace,
      durationSummary: lastAnalysis.durationSummary,
      panelKeys: lastAnalysis.panelKeys,
      panelNames: lastAnalysis.panelNames,
      segmentOptions,
      filterAudit: lastAnalysis.filterAudit,
    },
  };
  postMessage(result, [...new Set(buffers(products))]);
}

self.onmessage = event => {
  try {
    const message = event.data;
    if (message.type === "init") initDataset(message);
    else if (message.type === "compute") compute(message);
    else if (message.type === "inspect") inspectPoint(message);
    else if (message.type === "inspectSegment" || message.type === "inspect-segment") inspectSegment(message);
    else if (message.type === "transition-inspect" || message.type === "inspectTransition") inspectTransition(message);
  } catch (error) {
    postMessage({type: "error", requestId: event.data?.requestId, error: error?.stack || String(error)});
  }
};
