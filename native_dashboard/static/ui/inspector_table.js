import {
  downloadBlob,
} from "/static/ui/url_recipe.js";
import {
  escapeHtml, formatCount, formatResultantR,
} from "/static/ui/store.js";

const SPATIAL_EXPLORE_VIEWS = new Set([
  "trajectory", "occupancy", "direction", "polar", "transitions", "compare",
]);

/**
 * Build an O(1) segmentId -> seg index lookup map for v1 inspect-result compatibility.
 */
export function buildSegmentIdLookup(segmentCatalog = []) {
  const map = new Map();
  for (const item of segmentCatalog) {
    if (item?.segId) map.set(item.segId, item.seg);
  }
  return map;
}

function optFinite(val, fallback = NaN) {
  if (val !== null && val !== undefined && val !== "" && Number.isFinite(Number(val))) {
    return Number(val);
  }
  if (fallback !== null && fallback !== undefined && fallback !== "" && Number.isFinite(Number(fallback))) {
    return Number(fallback);
  }
  return NaN;
}

/**
 * Format compact flight & motivation summary for the Pinned Trial Inspector card:
 * e.g. `84% · 1 bout · 0 stops · run: 2 stops`.
 */
export function formatPinnedFlightSummary(detail, formatNumber = (v, d = 1) => Number(v).toFixed(d)) {
  const frac = optFinite(detail?.flightFraction);
  if (!Number.isFinite(frac)) return null;
  const pct = Math.max(0, Math.min(100, frac * 100));
  const pctText = pct > 0 && pct < 1 ? `${formatNumber(pct, 1)}%` : `${Math.round(pct)}%`;
  const parts = [pctText];
  const bouts = optFinite(detail?.flightBouts);
  if (Number.isFinite(bouts)) {
    const n = Math.trunc(bouts);
    parts.push(`${formatCount(n)} bout${n === 1 ? "" : "s"}`);
  }
  const stops = optFinite(detail?.flightStops);
  if (Number.isFinite(stops)) {
    const n = Math.trunc(stops);
    parts.push(`${formatCount(n)} stop${n === 1 ? "" : "s"}`);
  }
  const runStops = optFinite(detail?.runFlightStops);
  if (Number.isFinite(runStops)) {
    const n = Math.trunc(runStops);
    parts.push(`run: ${formatCount(n)} stop${n === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}

/**
 * Normalize Animal-mode summary row fields across worker `animalTable` (`panelName`,
 * `meanDuration`, `r`, `meanFlightFraction`, `totalFlightStops`) and main-thread fallback.
 */
export function resolveAnimalRowMetrics(row = {}) {
  const meanFlightFrac = optFinite(row.meanFlightFraction);
  return {
    treatments: row.panelName || row.config || "—",
    meanDuration: Number.isFinite(Number(row.meanDuration)) ? Number(row.meanDuration) : Number(row.duration),
    meanR: Number.isFinite(Number(row.r)) ? Number(row.r) : Number(row.orientationR),
    meanFlightPct: Number.isFinite(meanFlightFrac) ? meanFlightFrac * 100 : NaN,
    totalFlightStops: optFinite(row.totalFlightStops),
    stoppedTrials: optFinite(row.stoppedTrials),
  };
}

/**
 * Normalize a trial record from either v2.1 `detail`, v1 `match`, or the
 * main-thread `segmentCatalog` so the Pinned Trial Card always has rich fields.
 */
export function normalizeTrialDetail(raw, segIndex, uiStore) {
  const catalogItem = Number.isInteger(segIndex) && segIndex >= 0
    ? uiStore.segmentCatalog[segIndex]
    : null;
  if (!raw && !catalogItem) return null;
  const base = catalogItem || {};
  const m = raw || {};
  const fly = m.fly ?? base.fly ?? "";
  const vr = m.vr ?? base.vr ?? "";
  const animal = m.animal || base.animal || (fly && vr ? `${fly}@${vr}` : fly || vr || "Unknown");
  const seg = Number.isInteger(m.seg) ? m.seg : (Number.isInteger(segIndex) ? segIndex : base.seg ?? null);

  return {
    seg,
    segId: m.segId || m.segmentId || base.segId || "",
    animal,
    animalCode: Number.isInteger(m.animalCode) ? m.animalCode : (base.animalCode ?? -1),
    fly,
    vr,
    sex: m.sex ?? base.sex ?? "",
    comment: m.comment ?? base.comment ?? "",
    experimenter: m.experimenter ?? base.experimenter ?? "",
    stepName: m.stepName ?? base.stepName ?? "",
    loopIndex: m.loopIndex ?? base.loopIndex ?? "",
    swapSide: m.swapSide ?? base.swapSide ?? "",
    config: m.displayConfig || m.config || base.displayConfig || base.config || "—",
    rawConfig: m.config || base.config || "",
    scene: m.scene || base.scene || "",
    folder: m.folder || base.folder || "",
    file: m.file || m.sourceFile || base.file || "",
    trial: Number.isFinite(Number(m.trial)) ? Number(m.trial) : (base.trial ?? 0),
    step: Number.isFinite(Number(m.step)) ? Number(m.step) : (base.step ?? 0),
    replicate: Number.isFinite(Number(m.replicate)) ? Number(m.replicate) : (base.replicate ?? 1),
    duration: Number.isFinite(Number(m.duration)) ? Number(m.duration) : base.duration,
    points: Number.isFinite(Number(m.points)) ? Number(m.points) : base.points,
    distance: Number.isFinite(Number(m.distance)) ? Number(m.distance) : base.distance,
    displacement: Number.isFinite(Number(m.displacement)) ? Number(m.displacement) : base.displacement,
    medianSpeed: Number.isFinite(Number(m.medianSpeed)) ? Number(m.medianSpeed) : base.medianSpeed,
    peakSpeed: Number.isFinite(Number(m.peakSpeed)) ? Number(m.peakSpeed) : base.peakSpeed,
    tortuosity: Number.isFinite(Number(m.tortuosity)) ? Number(m.tortuosity) : base.tortuosity,
    orientationR: Number.isFinite(Number(m.orientationR)) ? Number(m.orientationR) : base.orientationR,
    movementR: Number.isFinite(Number(m.movementR)) ? Number(m.movementR) : base.movementR,
    steeringVar: Number.isFinite(Number(m.steeringVar)) ? Number(m.steeringVar) : base.steeringVar,
    altitudeMin: Number.isFinite(Number(m.altitudeMin)) ? Number(m.altitudeMin) : NaN,
    altitudeMax: Number.isFinite(Number(m.altitudeMax)) ? Number(m.altitudeMax) : NaN,
    emptyRig: Boolean(m.emptyRig ?? base.emptyRig),
    flightStatus: m.flightStatus,
    flightFraction: optFinite(m.flightFraction, base.flightFraction),
    flightBouts: optFinite(m.flightBouts, base.flightBouts),
    flightStops: optFinite(m.flightStops, base.flightStops),
    nonFlyingBouts: optFinite(m.nonFlyingBouts, base.nonFlyingBouts),
    runFlightStops: optFinite(m.runFlightStops, base.runFlightStops),
    runStoppedTrials: optFinite(m.runStoppedTrials, base.runStoppedTrials),
  };
}

/**
 * Mounts both the Pinned Trial / Outlier Inspector card (`#pinned-inspector`)
 * and the Sortable / Filterable Summary Table (`#summary-table-host`).
 */
export function mountInspectorAndSummaryTable(ctx) {
  const {
    byId, uiStore, getDatasetHeader, formatNumber, trajectoryRenderer, setDashboardView,
    playSingleSegment, soloAnimalByIndex, scheduleDataUpdate,
    renderActiveFilterBar, requestWorkerInspectSegment, getVisibleSegmentSet,
    getDisplayUnits,
  } = ctx;

  let segmentIdLookup = new Map();
  let tableMode = "trials"; // "trials" | "animals"
  let tableQuery = "";
  let sortKey = "replicate";
  let sortDir = "asc"; // "asc" | "desc"
  let lastStatistics = null;

  const card = byId("pinned-inspector");
  const titleEl = byId("pinned-inspector-title");
  const subEl = byId("pinned-inspector-subtitle");
  const metricsEl = byId("pinned-inspector-metrics");
  const soloTrialBtn = byId("pinned-solo-trial");
  const playTrialBtn = byId("pinned-play-trial");
  const soloAnimalBtn = byId("pinned-solo-animal");
  const jumpPathsBtn = byId("pinned-jump-paths");
  const excludeTrialBtn = byId("pinned-exclude-trial");
  const segBanner = byId("segment-inspector");

  function unitSpec() {
    const raw = getDisplayUnits?.() || {};
    const perData = Number(raw.perData) > 0 ? Number(raw.perData) : (Number(byId("unit-scale")?.value) > 0 ? Number(byId("unit-scale").value) : 1);
    const name = raw.name || byId("unit-name")?.value || "cm";
    const speedName = name === "world units" ? "u/s" : `${name}/s`;
    return {perData, name, speedName};
  }

  function refreshCatalogLookup() {
    segmentIdLookup = buildSegmentIdLookup(uiStore.segmentCatalog);
  }

  function syncActionButtons(detail) {
    if (!detail) return;
    const hasSeg = Number.isInteger(detail.seg) && detail.seg >= 0;
    const isSolo = hasSeg && uiStore.soloSegment === detail.seg;
    const isExcluded = hasSeg && uiStore.excludedSegments.has(detail.seg);
    if (soloTrialBtn) {
      soloTrialBtn.disabled = !hasSeg;
      soloTrialBtn.textContent = isSolo ? "Unsolo trial" : "Solo trial";
      soloTrialBtn.classList.toggle("active", isSolo);
    }
    if (playTrialBtn) playTrialBtn.disabled = !hasSeg;
    if (soloAnimalBtn) soloAnimalBtn.disabled = !(detail.animalCode >= 0);
    if (excludeTrialBtn) {
      excludeTrialBtn.disabled = !hasSeg;
      excludeTrialBtn.textContent = isExcluded ? "Restore trial" : "Exclude trial";
    }
  }

  function highlightSegmentOnPaths(seg) {
    if (!trajectoryRenderer?.data) return;
    if (uiStore.soloSegment != null) {
      trajectoryRenderer.setSegmentObserver([uiStore.soloSegment], false);
    } else if (Number.isInteger(seg) && seg >= 0 && !byId("ring-enabled")?.checked) {
      trajectoryRenderer.setSegmentObserver([seg], true);
    } else if (!byId("ring-enabled")?.checked) {
      trajectoryRenderer.setSegmentObserver([], false);
    }
  }

  function showPinnedTrial(rawMatchOrDetail, explicitSeg = null, {preserveMinimized = false} = {}) {
    let segIdx = explicitSeg;
    if (!Number.isInteger(segIdx) && rawMatchOrDetail) {
      if (Number.isInteger(rawMatchOrDetail.seg)) segIdx = rawMatchOrDetail.seg;
      else if (rawMatchOrDetail.segmentId && segmentIdLookup.has(rawMatchOrDetail.segmentId)) {
        segIdx = segmentIdLookup.get(rawMatchOrDetail.segmentId);
      } else if (rawMatchOrDetail.segId && segmentIdLookup.has(rawMatchOrDetail.segId)) {
        segIdx = segmentIdLookup.get(rawMatchOrDetail.segId);
      }
    }
    const detail = normalizeTrialDetail(rawMatchOrDetail, segIdx, uiStore);
    if (!detail) {
      if (segBanner) segBanner.textContent = "No retained path was close enough; click nearer a visible line.";
      return;
    }

    uiStore.pinnedSegment = detail.seg;
    uiStore.pinnedDetail = detail;
    const {perData, name: uName, speedName} = unitSpec();
    const scaledDist = Number(detail.distance) * perData;
    const scaledDisp = Number(detail.displacement) * perData;
    const scaledMedSpd = Number(detail.medianSpeed) * perData;
    const scaledPeakSpd = Number(detail.peakSpeed) * perData;

    if (segBanner) {
      const flightBanner = Number.isFinite(detail.flightFraction)
        ? `, flight ${Math.round(detail.flightFraction * 100)}%${Number.isFinite(detail.flightStops) ? ` (${Math.trunc(detail.flightStops)} stop${Math.trunc(detail.flightStops) === 1 ? "" : "s"})` : ""}`
        : "";
      segBanner.textContent = `${detail.animal} · rep ${detail.replicate} (T${detail.trial}/S${detail.step}) · ${detail.config} · path ${formatNumber(scaledDist, 1)} ${uName}, disp ${formatNumber(scaledDisp, 1)} ${uName}, R ${formatResultantR(detail.orientationR, 2)}${flightBanner}`;
    }

    if (!card) return;
    card.hidden = false;
    if (!preserveMinimized) card.classList.remove("is-minimized");
    const metaTags = [detail.sex, detail.stepName, detail.comment, detail.experimenter].filter(Boolean);
    titleEl.textContent = `${detail.animal} · ${detail.config}`;
    titleEl.title = "Click header to collapse or expand trial card";
    subEl.textContent = [
      `Rep ${detail.replicate} · Trial ${detail.trial} / Step ${detail.step}`,
      detail.scene ? `Scene ${detail.scene}` : "",
      ...metaTags,
      detail.file || detail.folder,
    ].filter(Boolean).join(" · ");

    const cells = [
      ["Duration", Number.isFinite(detail.duration) ? `${formatNumber(detail.duration, 1)} s` : "—", false],
      [`Path / Disp (${uName})`, `${formatNumber(scaledDist, 1)} / ${formatNumber(scaledDisp, 1)}`, false],
      [`Med / Peak (${speedName})`, `${formatNumber(scaledMedSpd, 1)} / ${formatNumber(scaledPeakSpd, 1)}`, false],
      ["Body / Move R", `${formatResultantR(detail.orientationR, 2)} / ${formatResultantR(detail.movementR, 2)}`, false],
      ["Tortuosity", formatNumber(detail.tortuosity, 2), false],
      ["Samples", formatCount(detail.points), false],
    ];
    const flightText = formatPinnedFlightSummary(detail, formatNumber);
    if (flightText) {
      cells.push(["Flight", flightText, true]);
    }
    if (Number.isFinite(detail.altitudeMin) && Number.isFinite(detail.altitudeMax)
        && (Math.abs(detail.altitudeMin) > 1e-3 || Math.abs(detail.altitudeMax) > 1e-3)) {
      cells.push([
        `Altitude Y (${uName})`,
        `${formatNumber(detail.altitudeMin * perData, 1)}…${formatNumber(detail.altitudeMax * perData, 1)}`,
        false,
      ]);
    }
    if (Number.isFinite(detail.steeringVar)) {
      cells.push(["Steer var", formatNumber(detail.steeringVar, 3), false]);
    }
    metricsEl.innerHTML = cells.map(([k, v, spanFull]) => (
      `<div class="pinned-metric"${spanFull ? ' style="grid-column:1 / -1"' : ""}><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`
    )).join("");
    syncActionButtons(detail);
    highlightSegmentOnPaths(detail.seg);
  }

  function syncViewMode(activeView) {
    if (!card || card.hidden) return;
    card.classList.toggle("is-minimized", !SPATIAL_EXPLORE_VIEWS.has(activeView));
  }

  function closePinnedTrial() {
    if (card) {
      card.hidden = true;
      card.classList.remove("is-minimized");
    }
    uiStore.pinnedSegment = null;
    uiStore.pinnedDetail = null;
    highlightSegmentOnPaths(null);
  }

  function toggleSoloSegment(seg) {
    if (!Number.isInteger(seg) || seg < 0) return;
    uiStore.soloSegment = uiStore.soloSegment === seg ? null : seg;
    if (uiStore.pinnedDetail) syncActionButtons(uiStore.pinnedDetail);
    highlightSegmentOnPaths(uiStore.pinnedSegment);
    renderActiveFilterBar?.();
    scheduleDataUpdate(20);
  }

  function clearSoloSegment() {
    if (uiStore.soloSegment == null) return;
    uiStore.soloSegment = null;
    if (uiStore.pinnedDetail) syncActionButtons(uiStore.pinnedDetail);
    highlightSegmentOnPaths(uiStore.pinnedSegment);
    renderActiveFilterBar?.();
    scheduleDataUpdate(20);
  }

  function toggleExcludeSegment(seg) {
    if (!Number.isInteger(seg) || seg < 0) return;
    if (uiStore.excludedSegments.has(seg)) uiStore.excludedSegments.delete(seg);
    else {
      uiStore.excludedSegments.add(seg);
      if (uiStore.soloSegment === seg) uiStore.soloSegment = null;
    }
    if (uiStore.pinnedDetail) syncActionButtons(uiStore.pinnedDetail);
    renderActiveFilterBar?.();
    scheduleDataUpdate(20);
  }

  function clearExcludedSegments() {
    if (!uiStore.excludedSegments.size) return;
    uiStore.excludedSegments.clear();
    if (uiStore.pinnedDetail) syncActionButtons(uiStore.pinnedDetail);
    renderActiveFilterBar?.();
    scheduleDataUpdate(20);
  }

  card?.querySelector(".pinned-inspector-head > div")?.addEventListener("click", () => {
    card.classList.toggle("is-minimized");
  });
  byId("pinned-inspector-close")?.addEventListener("click", closePinnedTrial);
  soloTrialBtn?.addEventListener("click", () => {
    if (uiStore.pinnedDetail) toggleSoloSegment(uiStore.pinnedDetail.seg);
  });
  playTrialBtn?.addEventListener("click", () => {
    const seg = uiStore.pinnedDetail?.seg;
    if (Number.isInteger(seg) && seg >= 0) {
      setDashboardView("trajectory");
      playSingleSegment(seg);
    }
  });
  soloAnimalBtn?.addEventListener("click", () => {
    const code = uiStore.pinnedDetail?.animalCode;
    if (Number.isInteger(code) && code >= 0) soloAnimalByIndex(code);
  });
  jumpPathsBtn?.addEventListener("click", () => {
    setDashboardView("trajectory");
    if (uiStore.pinnedDetail) highlightSegmentOnPaths(uiStore.pinnedDetail.seg);
  });
  excludeTrialBtn?.addEventListener("click", () => {
    if (uiStore.pinnedDetail) toggleExcludeSegment(uiStore.pinnedDetail.seg);
  });

  // Listen to Track C custom DOM event `daarideepa:select-segment` from Metrics / Polar / Targets charts
  document.addEventListener("daarideepa:select-segment", event => {
    const detail = event.detail || {};
    const seg = Number.isInteger(detail.seg) ? detail.seg : (Number.isInteger(detail.segment) ? detail.segment : null);
    if (seg != null && seg >= 0) {
      showPinnedTrial(detail, seg);
      requestWorkerInspectSegment?.(seg);
    } else if (detail.segmentId && segmentIdLookup.has(detail.segmentId)) {
      const mapped = segmentIdLookup.get(detail.segmentId);
      showPinnedTrial(detail, mapped);
      requestWorkerInspectSegment?.(mapped);
    }
  });

  // --- Sortable & Filterable Summary Table ---
  function buildTrialRows() {
    const workerRows = lastStatistics?.segmentTable;
    if (Array.isArray(workerRows)) {
      return workerRows.map(row => normalizeTrialDetail(row, row.seg, uiStore)).filter(Boolean);
    }
    const visibleSet = getVisibleSegmentSet?.();
    const catalog = uiStore.segmentCatalog || [];
    return catalog.filter(item => {
      if (uiStore.excludedSegments.has(item.seg)) return false;
      if (uiStore.soloSegment != null && item.seg !== uiStore.soloSegment) return false;
      if (visibleSet && !visibleSet.has(item.seg)) return false;
      return true;
    });
  }

  function buildAnimalRows(trialRows) {
    const workerAnimals = lastStatistics?.animalTable;
    if (Array.isArray(workerAnimals)) return workerAnimals;
    const byAnimal = new Map();
    const degToRad = Math.PI / 180;
    for (const row of trialRows) {
      let entry = byAnimal.get(row.animal);
      if (!entry) {
        entry = {
          animal: row.animal,
          animalCode: row.animalCode,
          sex: row.sex || "",
          configs: new Set(),
          trials: 0,
          sumDuration: 0, nDur: 0,
          sumDistance: 0, nDist: 0,
          sumDisplacement: 0, nDisp: 0,
          sumSpeed: 0, nSpd: 0,
          sumTort: 0, nTort: 0,
          sinSum: 0, cosSum: 0, vecWeight: 0,
          sumOriR: 0, nOriR: 0,
          sumFlightFrac: 0, nFlightFrac: 0,
          sumFlightStops: 0, hasFlightStops: false,
          stoppedTrials: 0,
        };
        byAnimal.set(row.animal, entry);
      }
      if (row.displayConfig || row.config) entry.configs.add(row.displayConfig || row.config);
      if (!entry.sex && row.sex) entry.sex = row.sex;
      entry.trials += 1;
      if (Number.isFinite(row.duration)) { entry.sumDuration += row.duration; entry.nDur += 1; }
      if (Number.isFinite(row.distance)) { entry.sumDistance += row.distance; entry.nDist += 1; }
      if (Number.isFinite(row.displacement)) { entry.sumDisplacement += row.displacement; entry.nDisp += 1; }
      if (Number.isFinite(row.medianSpeed)) { entry.sumSpeed += row.medianSpeed; entry.nSpd += 1; }
      if (Number.isFinite(row.tortuosity)) { entry.sumTort += row.tortuosity; entry.nTort += 1; }
      if (Number.isFinite(row.angle) && Number.isFinite(row.orientationR)) {
        const w = Number.isFinite(row.duration) && row.duration > 0 ? row.duration : 1;
        entry.sinSum += Math.sin(row.angle * degToRad) * row.orientationR * w;
        entry.cosSum += Math.cos(row.angle * degToRad) * row.orientationR * w;
        entry.vecWeight += w;
      }
      if (Number.isFinite(row.orientationR)) { entry.sumOriR += row.orientationR; entry.nOriR += 1; }
      if (Number.isFinite(row.flightFraction)) {
        entry.sumFlightFrac += row.flightFraction;
        entry.nFlightFrac += 1;
      }
      if (Number.isFinite(row.flightStops)) {
        entry.sumFlightStops += Math.trunc(row.flightStops);
        entry.hasFlightStops = true;
        if (row.flightStops > 0 || row.flightBouts === 0) entry.stoppedTrials += 1;
      }
    }
    return [...byAnimal.values()].map(e => {
      const vecR = e.vecWeight > 0
        ? Math.min(1, Math.hypot(e.sinSum, e.cosSum) / e.vecWeight)
        : (e.nOriR ? e.sumOriR / e.nOriR : NaN);
      const label = [...e.configs].join(", ");
      const meanDur = e.nDur ? e.sumDuration / e.nDur : NaN;
      return {
        animal: e.animal,
        animalCode: e.animalCode,
        panelName: label,
        config: label,
        sex: e.sex,
        trials: e.trials,
        duration: e.sumDuration,
        meanDuration: meanDur,
        distance: e.nDist ? e.sumDistance / e.nDist : NaN,
        displacement: e.nDisp ? e.sumDisplacement / e.nDisp : NaN,
        medianSpeed: e.nSpd ? e.sumSpeed / e.nSpd : NaN,
        tortuosity: e.nTort ? e.sumTort / e.nTort : NaN,
        r: vecR,
        orientationR: vecR,
        meanFlightFraction: e.nFlightFrac ? e.sumFlightFrac / e.nFlightFrac : NaN,
        totalFlightStops: e.hasFlightStops ? e.sumFlightStops : NaN,
        stoppedTrials: e.hasFlightStops ? e.stoppedTrials : NaN,
      };
    });
  }

  function hasFlightColumns() {
    const hdr = getDatasetHeader?.();
    if (hdr?.flight?.recorded || hdr?.flight?.variance) return true;
    const sampleRow = lastStatistics?.segmentTable?.[0];
    return Boolean(sampleRow && Number.isFinite(optFinite(sampleRow.flightFraction)));
  }

  function currentColumns() {
    const {perData, name: uName, speedName} = unitSpec();
    const showFlight = hasFlightColumns();
    if (tableMode === "animals") {
      const cols = [
        {key: "animal", label: "Animal (fly@VR)", numeric: false},
        {key: "config", label: "Treatments", numeric: false, read: r => resolveAnimalRowMetrics(r).treatments},
        {key: "sex", label: "Sex", numeric: false},
        {key: "trials", label: "Trials", numeric: true, fmt: v => formatCount(v)},
        {key: "duration", label: "Mean dur (s)", numeric: true, read: r => resolveAnimalRowMetrics(r).meanDuration, fmt: v => formatNumber(v, 1)},
        {key: "distance", label: `Mean path (${uName})`, numeric: true, read: r => Number(r.distance) * perData, fmt: v => formatNumber(v, 1)},
        {key: "displacement", label: `Mean disp (${uName})`, numeric: true, read: r => Number(r.displacement) * perData, fmt: v => formatNumber(v, 1)},
        {key: "medianSpeed", label: `Mean speed (${speedName})`, numeric: true, read: r => Number(r.medianSpeed) * perData, fmt: v => formatNumber(v, 2)},
        {key: "tortuosity", label: "Mean tort.", numeric: true, fmt: v => formatNumber(v, 2)},
        {key: "orientationR", label: "Mean R", numeric: true, read: r => resolveAnimalRowMetrics(r).meanR, fmt: v => formatResultantR(v, 2)},
      ];
      if (showFlight) {
        cols.push(
          {key: "meanFlightFraction", label: "Flight %", numeric: true, read: r => resolveAnimalRowMetrics(r).meanFlightPct, fmt: v => Number.isFinite(v) ? `${formatNumber(v, 1)}%` : "—"},
          {key: "totalFlightStops", label: "Stops", numeric: true, read: r => resolveAnimalRowMetrics(r).totalFlightStops, fmt: v => Number.isFinite(v) ? formatCount(v) : "—"},
        );
      }
      return cols;
    }
    const cols = [
      {key: "animal", label: "Animal (fly@VR)", numeric: false},
      {key: "config", label: "Treatment", numeric: false, read: r => r.displayConfig || r.config},
      {key: "sex", label: "Meta", numeric: false, read: r => [r.sex, r.stepName, r.comment].filter(Boolean).join(" · ") || "—"},
      {key: "replicate", label: "Rep (T/S)", numeric: true, fmt: (_, r) => `${r.replicate} (T${r.trial ?? 0}/S${r.step ?? 0})`},
      {key: "duration", label: "Dur (s)", numeric: true, fmt: v => formatNumber(v, 1)},
      {key: "distance", label: `Path (${uName})`, numeric: true, read: r => Number(r.distance) * perData, fmt: v => formatNumber(v, 1)},
      {key: "displacement", label: `Disp (${uName})`, numeric: true, read: r => Number(r.displacement) * perData, fmt: v => formatNumber(v, 1)},
      {key: "medianSpeed", label: `Med speed (${speedName})`, numeric: true, read: r => Number(r.medianSpeed) * perData, fmt: v => formatNumber(v, 2)},
      {key: "tortuosity", label: "Tort.", numeric: true, fmt: v => formatNumber(v, 2)},
      {key: "orientationR", label: "Body R", numeric: true, fmt: v => formatResultantR(v, 2)},
    ];
    if (showFlight) {
      cols.push(
        {key: "flightFraction", label: "Flight %", numeric: true, read: r => Number.isFinite(optFinite(r.flightFraction)) ? optFinite(r.flightFraction) * 100 : NaN, fmt: v => Number.isFinite(v) ? `${formatNumber(v, 1)}%` : "—"},
        {key: "flightStops", label: "Stops", numeric: true, read: r => optFinite(r.flightStops), fmt: v => Number.isFinite(v) ? formatCount(v) : "—"},
      );
    }
    return cols;
  }

  function filterAndSortRows() {
    const trialRows = buildTrialRows();
    const rawRows = tableMode === "animals" ? buildAnimalRows(trialRows) : trialRows;
    const q = tableQuery.trim().toLowerCase();
    const filtered = q ? rawRows.filter(r => {
      const hay = `${r.animal} ${r.panelName || r.displayConfig || r.config || ""} ${r.scene || ""} ${r.sex || ""} ${r.comment || ""} ${r.folder || ""} ${r.file || ""}`.toLowerCase();
      return hay.includes(q);
    }) : rawRows;

    const cols = currentColumns();
    const col = cols.find(c => c.key === sortKey) || cols[0];
    const mult = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = col.read ? col.read(a) : a[col.key];
      const bv = col.read ? col.read(b) : b[col.key];
      if (col.numeric) {
        const na = Number(av);
        const nb = Number(bv);
        if (!Number.isFinite(na) && !Number.isFinite(nb)) return 0;
        if (!Number.isFinite(na)) return 1;
        if (!Number.isFinite(nb)) return -1;
        return (na - nb) * mult;
      }
      return String(av ?? "").localeCompare(String(bv ?? ""), undefined, {numeric: true}) * mult;
    });
  }

  function exportSummaryCsv() {
    const rows = filterAndSortRows();
    if (!rows.length) return;
    const cols = currentColumns();
    const q = val => `"${String(val ?? "").replaceAll('"', '""')}"`;
    const headerLine = cols.map(c => q(c.label)).join(",");
    const bodyLines = rows.map(row => cols.map(c => {
      const raw = c.read ? c.read(row) : row[c.key];
      if (c.key === "orientationR") return q(Number.isFinite(Number(raw)) ? Number(raw).toFixed(4) : "");
      if (c.key === "flightFraction" || c.key === "meanFlightFraction") {
        return q(Number.isFinite(Number(raw)) ? Number(raw).toFixed(2) : "");
      }
      if (c.key === "flightStops" || c.key === "totalFlightStops") {
        return q(Number.isFinite(Number(raw)) ? Math.trunc(Number(raw)) : "");
      }
      if (typeof raw === "number") return q(Number.isFinite(raw) ? raw : "");
      return q(raw ?? "");
    }).join(","));
    downloadBlob(
      new Blob([[headerLine, ...bodyLines].join("\r\n")], {type: "text/csv;charset=utf-8"}),
      `daarideepa-summary-${tableMode}-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  }

  function renderSummaryTable(statisticsData = lastStatistics) {
    lastStatistics = statisticsData;
    const host = byId("summary-table-host");
    if (!host) return;
    if (!uiStore.segmentCatalog.length && !statisticsData) {
      host.replaceChildren();
      return;
    }

    const rows = filterAndSortRows();
    const cols = currentColumns();
    const shownRows = rows.slice(0, 300);

    let cardEl = host.querySelector(".summary-table-card");
    if (!cardEl) {
      host.innerHTML = `
        <article class="statistics-card summary-table-card">
          <div class="summary-table-header">
            <div>
              <h3>Retained summary table<button type="button" class="doc-badge" data-doc="inference-stats" aria-expanded="false" aria-label="Explain retained summary table and statistical units">ⓘ</button></h3>
              <small id="summary-table-count"></small>
            </div>
            <div class="summary-table-controls">
              <div class="quick-pills" id="summary-mode-pills" role="group" aria-label="Summary table level">
                <button type="button" data-mode="trials" class="active">Trials</button>
                <button type="button" data-mode="animals">Animals</button>
              </div>
              <input id="summary-table-search" type="search" placeholder="Filter animal, treatment, sex…" aria-label="Filter summary table">
              <button class="compact" id="summary-export-csv" type="button">Export table · CSV</button>
            </div>
          </div>
          <div class="summary-table-scroll">
            <table class="summary-table">
              <thead><tr id="summary-thead-row"></tr></thead>
              <tbody id="summary-tbody"></tbody>
            </table>
          </div>
        </article>`;
      host.querySelector("#summary-mode-pills")?.addEventListener("click", event => {
        const btn = event.target.closest("button[data-mode]");
        if (!btn) return;
        tableMode = btn.dataset.mode;
        sortKey = tableMode === "animals" ? "trials" : "replicate";
        sortDir = tableMode === "animals" ? "desc" : "asc";
        for (const b of host.querySelectorAll("#summary-mode-pills button[data-mode]")) {
          b.classList.toggle("active", b === btn);
        }
        renderSummaryTable();
      });
      host.querySelector("#summary-table-search")?.addEventListener("input", event => {
        tableQuery = event.target.value || "";
        renderSummaryTable();
      });
      host.querySelector("#summary-export-csv")?.addEventListener("click", exportSummaryCsv);
    }

    const countNoteEl = host.querySelector("#summary-table-count");
    const theadRowEl = host.querySelector("#summary-thead-row");
    const tbodyEl = host.querySelector("#summary-tbody");

    if (countNoteEl) {
      const capText = rows.length > shownRows.length ? ` (showing top ${formatCount(shownRows.length)}; CSV exports all ${formatCount(rows.length)})` : "";
      countNoteEl.textContent = `${formatCount(rows.length)} ${tableMode === "animals" ? "animals" : "replicate segments"} in current subset${capText} · click any column to sort or any row to inspect`;
    }

    theadRowEl.replaceChildren();
    for (const col of cols) {
      const th = document.createElement("th");
      const arrow = sortKey === col.key ? (sortDir === "asc" ? " ▲" : " ▼") : "";
      th.textContent = `${col.label}${arrow}`;
      th.addEventListener("click", () => {
        if (sortKey === col.key) sortDir = sortDir === "asc" ? "desc" : "asc";
        else {
          sortKey = col.key;
          sortDir = col.numeric ? "desc" : "asc";
        }
        renderSummaryTable();
      });
      theadRowEl.appendChild(th);
    }

    tbodyEl.replaceChildren();
    if (!shownRows.length) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td colspan="${cols.length}" style="color:var(--subtle);padding:12px">No matching ${tableMode} in the active subset.</td>`;
      tbodyEl.appendChild(tr);
      return;
    }

    for (const row of shownRows) {
      const tr = document.createElement("tr");
      tr.dataset.seg = String(tableMode === "trials" ? row.seg : row.animalCode ?? "");
      if (tableMode === "trials" && uiStore.pinnedSegment === row.seg) tr.classList.add("is-selected");
      tr.innerHTML = cols.map(col => {
        const raw = col.read ? col.read(row) : row[col.key];
        const formatted = col.fmt ? col.fmt(raw, row) : (raw || "—");
        return `<td>${escapeHtml(formatted)}</td>`;
      }).join("");
      tr.addEventListener("click", () => {
        if (tableMode === "trials") {
          showPinnedTrial(row, row.seg);
          requestWorkerInspectSegment?.(row.seg);
          for (const other of tbodyEl.querySelectorAll("tr.is-selected")) other.classList.remove("is-selected");
          tr.classList.add("is-selected");
        } else if (Number.isInteger(row.animalCode) && row.animalCode >= 0) {
          soloAnimalByIndex(row.animalCode);
        }
      });
      tbodyEl.appendChild(tr);
    }
  }

  function refreshUnits() {
    if (uiStore.pinnedDetail) {
      showPinnedTrial(uiStore.pinnedDetail, uiStore.pinnedSegment, {preserveMinimized: true});
    }
    if (byId("summary-table-host")?.querySelector(".summary-table-card")) {
      renderSummaryTable(lastStatistics);
    }
  }

  return {
    refreshCatalogLookup,
    showPinnedTrial,
    syncViewMode,
    refreshUnits,
    closePinnedTrial,
    clearSoloSegment,
    clearExcludedSegments,
    highlightSegmentOnPaths,
    renderSummaryTable,
  };
}
