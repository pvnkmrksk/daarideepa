import {
  ALL_CATEGORY_KEYS, CATEGORY_LABELS, GROUP_SINGULAR_LABELS, activeCategoryKeys,
  adaptiveRangeSteps, displayRangeBound, escapeHtml, formatBytes, formatCount,
} from "/static/ui/store.js";
import {
  DEFAULT_FLIGHT_GAP_FILL_MS, DEFAULT_FLIGHT_MIN_BOUT_MS,
} from "/static/ui/url_recipe.js";

/**
 * Switch the 3-tab scoped Controls sidebar ("subset" | "filters" | "style")
 * and optionally open the drawer if currently collapsed.
 */
export function setSidebarTab(byId, tabName, openDrawer = false) {
  const sidebar = byId("analysis-sidebar");
  if (!sidebar) return;
  const valid = new Set(["subset", "filters", "style"]);
  const chosen = valid.has(tabName) ? tabName : "subset";
  sidebar.dataset.activeTab = chosen;
  for (const btn of document.querySelectorAll("#sidebar-tabs [data-sidebar-tab]")) {
    const active = btn.dataset.sidebarTab === chosen;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  }
  if (openDrawer) {
    const shell = byId("app-shell");
    if (shell?.classList.contains("controls-collapsed")) {
      shell.classList.remove("controls-collapsed");
      byId("controls-toggle")?.setAttribute("aria-expanded", "true");
    }
  }
}

export function bindSidebarTabs(byId) {
  const tabs = byId("sidebar-tabs");
  if (!tabs) return;
  const order = ["subset", "filters", "style"];
  tabs.addEventListener("click", event => {
    const btn = event.target.closest("[data-sidebar-tab]");
    if (!btn) return;
    setSidebarTab(byId, btn.dataset.sidebarTab, false);
  });
  tabs.addEventListener("keydown", event => {
    const currentBtn = event.target.closest("[data-sidebar-tab]");
    if (!currentBtn) return;
    const idx = Math.max(0, order.indexOf(currentBtn.dataset.sidebarTab));
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % order.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + order.length) % order.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = order.length - 1;
    else if (!event.metaKey && !event.ctrlKey && (event.key === "1" || event.key === "2" || event.key === "3")) {
      nextIdx = Number(event.key) - 1;
    }
    if (nextIdx >= 0) {
      event.preventDefault();
      event.stopPropagation();
      const chosen = order[nextIdx];
      setSidebarTab(byId, chosen, false);
      tabs.querySelector(`[data-sidebar-tab="${chosen}"]`)?.focus();
    }
  });
}

/**
 * Synchronize MATREX v2.1 telemetry capabilities (coordinate spaces, extra
 * categories, empty-rig / steering gates) and auto-apply suggestedUnits when
 * the user hasn't explicitly overridden display units.
 */
export function syncDatasetCapabilities(ctx) {
  const {
    byId, datasetHeader, liveMode, uiStore, hasUrlUnitOverride, applyDisplayUnits,
  } = ctx;
  if (!datasetHeader) return;

  // 1. Dynamic MATREX category options in Split / Colour / Label selects
  for (const opt of document.querySelectorAll("option[data-dynamic-cat]")) {
    const cat = opt.dataset.dynamicCat;
    const values = datasetHeader.categories?.[cat];
    const available = Array.isArray(values) && values.length > 0;
    opt.hidden = !available;
    opt.disabled = !available;
  }
  for (const [id, fallback] of [["group-by", "config"], ["color-by", "categorical"], ["label-axis", "config"]]) {
    const sel = byId(id);
    if (!sel) continue;
    const selectedOpt = sel.selectedOptions?.[0];
    if (selectedOpt && (selectedOpt.disabled || selectedOpt.hidden)) {
      sel.value = fallback;
    }
  }

  // 2. Coordinate spaces (Arena X/Z vs unwrapped Sensor vs Altitude Z/Y)
  const hasSensor = datasetHeader.telemetry && "hasSensorPos" in datasetHeader.telemetry
    ? Boolean(datasetHeader.telemetry.hasSensorPos)
    : Boolean(datasetHeader.arrays?.sensPosX || datasetHeader.arrays?.sensPosY || datasetHeader.arrays?.sensPosZ);
  const yRange = datasetHeader.ranges?.y;
  const hasNonFlatY = Array.isArray(yRange) ? Math.abs(Number(yRange[1]) - Number(yRange[0])) > 1e-4 : true;
  const hasAltitude = (datasetHeader.telemetry && "hasAltitudeY" in datasetHeader.telemetry
    ? Boolean(datasetHeader.telemetry.hasAltitudeY)
    : Boolean(datasetHeader.arrays?.y)) && hasNonFlatY;
  for (const node of document.querySelectorAll('[data-requires="sensor"]')) {
    node.hidden = !hasSensor;
    node.disabled = !hasSensor;
  }
  for (const node of document.querySelectorAll('[data-requires="altitude"]')) {
    node.hidden = !hasAltitude;
    node.disabled = !hasAltitude;
  }
  const coordSelect = byId("coordinate-space");
  if (coordSelect) {
    if ((coordSelect.value === "sensor" && !hasSensor) || (coordSelect.value === "altitude" && !hasAltitude)) {
      coordSelect.value = "arena";
    }
  }
  const coordRow = byId("coordinate-space-row");
  if (coordRow) coordRow.hidden = !hasSensor && !hasAltitude;
  const hudCoordPills = byId("hud-coord-pills");
  if (hudCoordPills) hudCoordPills.hidden = !hasSensor && !hasAltitude;

  // 3. Empty-rig and steering-variance gates
  const emptyCount = Number(datasetHeader.counts?.emptyRigSegments) || 0;
  const hasEmptyRigs = Boolean(
    datasetHeader.telemetry?.hasEmptyRigs
    || datasetHeader.arrays?.segmentEmptyRig
    || emptyCount > 0
  );
  const emptyRow = byId("exclude-empty-rigs-row");
  if (emptyRow) emptyRow.hidden = !hasEmptyRigs;
  const emptyBadge = byId("empty-rig-badge");
  if (emptyBadge) emptyBadge.textContent = emptyCount > 0 ? `(${formatCount(emptyCount)} detected)` : "";

  const hasSteering = Boolean(
    datasetHeader.telemetry?.hasSteeringVar
    || datasetHeader.arrays?.segmentSteeringVar
    || datasetHeader.arrays?.segmentOrientationR
  );
  const steerRow = byId("min-steering-var-row");
  if (steerRow) steerRow.hidden = !hasSteering;

  // 4. Auto-apply suggestedUnits when untouched (Bug #19 fix)
  const autoBadge = byId("unit-auto-badge");
  if (!liveMode && !uiStore.userModifiedUnits && !hasUrlUnitOverride) {
    const suggested = datasetHeader.suggestedUnits;
    if (suggested && typeof suggested === "object") {
      const scale = Number(suggested.scale);
      const rawLabel = String(suggested.label || "").trim().toLowerCase();
      const validNames = new Set(["cm", "m", "mm", "world units"]);
      const mappedName = validNames.has(rawLabel)
        ? rawLabel
        : (rawLabel.startsWith("met") ? "m" : (rawLabel.startsWith("cent") ? "cm" : (rawLabel.startsWith("milli") ? "mm" : "world units")));
      if (byId("unit-scale")) byId("unit-scale").value = Number.isFinite(scale) && scale > 0 ? scale : 1;
      if (byId("unit-name")) byId("unit-name").value = mappedName;
      uiStore.autoUnitsApplied = suggested.auto !== false;
      if (autoBadge) autoBadge.hidden = !uiStore.autoUnitsApplied;
      applyDisplayUnits(false);
    } else {
      uiStore.autoUnitsApplied = false;
      if (autoBadge) autoBadge.hidden = true;
    }
  } else if (autoBadge) {
    autoBadge.hidden = !uiStore.autoUnitsApplied;
  }
}

export function renderDatasetSummary({datasetHeader, visible = null, liveMode, byId, formatNumber}) {
  const counts = datasetHeader?.counts;
  if (!counts) return;
  const rows = visible?.visibleRows ?? counts.retainedRows;
  const segments = visible?.visibleSegments ?? counts.segments;
  const animals = visible?.animals ?? counts.animals;

  const summaryHost = byId("dataset-summary");
  if (summaryHost) {
    const size = formatBytes(counts.sourceBytes);
    summaryHost.innerHTML = `
      <div><b>${formatCount(rows)}</b><span>visible / ${formatCount(counts.retainedRows)} rows</span></div>
      <div><b>${formatCount(segments)}</b><span>visible / ${formatCount(counts.segments)} segments</span></div>
      <div><b>${formatCount(counts.animals)}</b><span>animals</span></div>
      <div><b>${liveMode ? "Live" : size || formatCount(counts.files)}</b><span>${liveMode ? "observation window" : size ? `${formatCount(counts.files)} animal CSV${counts.files === 1 ? "" : "s"}` : "files"}</span></div>`;
  }

  const provenance = byId("dataset-provenance");
  if (provenance) {
    const sourceRows = Number(counts.sourceRows) || Number(counts.retainedRows) || 0;
    const retainPct = sourceRows > 0 ? Math.round((counts.retainedRows / sourceRows) * 100) : 100;
    const parts = [`Retained ${formatCount(counts.retainedRows)} / ${formatCount(sourceRows)} source rows (${retainPct}%)`];
    if (counts.asyncFiles) parts.unshift(`Asynchronous steps detected in ${formatCount(counts.asyncFiles)} of ${formatCount(counts.files)} files`);
    const workerDtMs = Number.isFinite(Number(visible?.medianDt)) && Number(visible.medianDt) > 0
      ? Number(visible.medianDt) * 1000
      : NaN;
    const dtMs = Number(datasetHeader.medianDtMs ?? datasetHeader.telemetry?.medianDtMs ?? workerDtMs);
    const hz = Number(datasetHeader.cadenceHz ?? datasetHeader.telemetry?.cadenceHz);
    if (Number.isFinite(hz) && hz > 0) parts.push(`${formatNumber(hz, 0)} Hz`);
    else if (Number.isFinite(dtMs) && dtMs > 0) parts.push(`eff. Δt ${formatNumber(dtMs, 1)} ms`);

    const notes = [];
    if (counts.duplicateFilesSkipped) notes.push(`${formatCount(counts.duplicateFilesSkipped)} duplicates skipped`);
    if (counts.cloneFilesSkipped) notes.push(`${formatCount(counts.cloneFilesSkipped)} agents or clones skipped`);
    if (counts.sidecarFilesSkipped) notes.push(`${formatCount(counts.sidecarFilesSkipped)} sidecars skipped`);
    const unsupported = counts.unsupportedFilesSkipped - (counts.sidecarFilesSkipped || 0);
    if (unsupported > 0) notes.push(`${formatCount(unsupported)} non-trajectory CSVs skipped`);
    if (counts.emptyRigSegments) notes.push(`${formatCount(counts.emptyRigSegments)} empty-rig trials flagged`);
    if (notes.length) parts.push(notes.join(" · "));

    provenance.textContent = parts.join(" · ");
    provenance.hidden = false;
  }

  const kpi = byId("workspace-kpi");
  if (kpi) {
    const filtered = segments < counts.segments || rows < counts.retainedRows;
    const pct = counts.segments ? Math.round((segments / counts.segments) * 100) : 100;
    const compactRows = rows >= 1e6 ? `${(rows / 1e6).toFixed(1)}M` : (rows >= 1e3 ? `${(rows / 1e3).toFixed(1)}k` : String(rows));
    kpi.classList.toggle("is-filtered", filtered);
    kpi.innerHTML = filtered
      ? `<b>${formatCount(segments)}</b><span>/ ${formatCount(counts.segments)} trials (${pct}%)</span><span class="kpi-animals"><i>·</i><b>${formatCount(animals)}</b><span>animals</span></span><span class="kpi-pts"><i>·</i><span>${compactRows} pts</span></span>`
      : `<b>${formatCount(segments)}</b><span>trials</span><span class="kpi-animals"><i>·</i><b>${formatCount(animals)}</b><span>animals</span></span><span class="kpi-pts"><i>·</i><span>${compactRows} pts</span></span>`;
    kpi.title = `${formatCount(segments)} of ${formatCount(counts.segments)} trials (${pct}%) · ${formatCount(animals)} of ${formatCount(counts.animals)} animals · ${formatCount(rows)} of ${formatCount(counts.retainedRows)} retained rows`;
  }
}

export function renderFilterAudit(audit = [], byId, formatNumber) {
  const host = byId("filter-audit");
  if (!host) return;
  if (!audit.length) {
    host.innerHTML = "";
    return;
  }
  const source = audit[0] || {segments: 0, rows: 0};
  const finalStage = audit[audit.length - 1] || source;
  const baseRows = Math.max(1, Number(source.rows) || 1);
  const baseSegments = Math.max(1, Number(source.segments) || 1);
  const finalPct = Math.max(0, Math.min(100, (Number(finalStage.segments) / baseSegments) * 100));
  const rowsHtml = audit.map((stage, index) => {
    const previous = audit[Math.max(0, index - 1)] || source;
    const kept = Math.max(0, Math.min(100, (Number(stage.segments) / baseSegments) * 100));
    const rowKept = Math.max(0, Math.min(100, (Number(stage.rows) / baseRows) * 100));
    const lostRows = Math.max(0, (Number(previous.rows) || 0) - (Number(stage.rows) || 0));
    const lostSegments = Math.max(0, (Number(previous.segments) || 0) - (Number(stage.segments) || 0));
    const detail = stage.detail || "Applied to the retained source";
    const title = `${stage.label} · ${detail}: ${formatCount(stage.segments)} of ${formatCount(source.segments)} replicate segments and ${formatCount(stage.rows)} of ${formatCount(source.rows)} rows retained.${index ? ` This step removed ${formatCount(lostSegments)} segments and ${formatCount(lostRows)} rows.` : ""}`;
    return `<div class="filter-audit-row" title="${escapeHtml(title)}">
      <div class="audit-copy"><b>${escapeHtml(stage.label)}</b><span>${escapeHtml(detail)}</span></div>
      <i aria-hidden="true"><span style="width:${kept.toFixed(1)}%"></span></i>
      <small><b>${formatCount(stage.segments)} / ${formatCount(source.segments)}</b><span>${formatNumber(kept, 1)}% · ${formatNumber(rowKept, 1)}% rows</span></small>
    </div>`;
  }).join("");
  const wasOpen = host.querySelector("details")?.open ?? false;
  host.innerHTML = `<details class="filter-audit-details"${wasOpen ? " open" : ""}>
    <summary><span>Filter audit</span><b>${formatCount(finalStage.segments)} / ${formatCount(source.segments)} (${formatNumber(finalPct, 0)}%)</b></summary>
    <div class="filter-audit-list">${rowsHtml}</div>
  </details>`;
}

export function drawMiniHistogram(canvas, histogram, selected) {
  const width = Math.max(180, canvas.clientWidth || 260);
  const height = 42;
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  const counts = histogram.counts || [];
  const edges = histogram.edges || [0, 1];
  const maximum = Math.max(1, ...counts);
  const span = Math.max(1e-12, edges[edges.length - 1] - edges[0]);
  for (let index = 0; index < counts.length; index += 1) {
    const x0 = ((edges[index] - edges[0]) / span) * width;
    const x1 = ((edges[index + 1] - edges[0]) / span) * width;
    const bar = Math.max(1, (counts[index] / maximum) * (height - 4));
    const midpoint = (edges[index] + edges[index + 1]) / 2;
    context.fillStyle = midpoint >= selected[0] && midpoint <= selected[1]
      ? "rgba(8,124,114,.76)"
      : "rgba(113,132,126,.22)";
    context.fillRect(x0, height - bar, Math.max(1, x1 - x0 - 0.5), bar);
  }
  if (histogram.overflow) {
    context.fillStyle = "rgba(221,101,72,.72)";
    context.fillRect(width - 3, 0, 3, height);
  }
}

export function createAdaptiveRangeControl(ctx, key, label, idMin, idMax) {
  const {byId, datasetHeader, liveMode, rangeControls, rangeValue, scheduleDataUpdate} = ctx;
  let histogram = datasetHeader.filterHistograms?.[key];
  if (!histogram) return;
  const exact = histogram.range || [0, 1];
  const display = histogram.displayRange || exact;
  const integer = key === "trial" || key === "step" || key === "replicate";
  const {sliderStep, inputStep, digits} = adaptiveRangeSteps(display, integer, key);
  const shownExact = [
    displayRangeBound(exact[0], integer, false, digits),
    displayRangeBound(exact[1], integer, true, digits),
  ];

  const host = document.createElement("section");
  host.className = "range-filter";
  host.innerHTML = `
    <div class="range-filter-head"><b>${escapeHtml(label)}</b><small>${histogram.overflow ? `${formatCount(histogram.overflow)} above mini-chart` : "complete distribution"}</small></div>
    <canvas class="mini-hist" aria-label="${escapeHtml(label)} distribution"></canvas>
    <div class="dual-range">
      <input class="range-low" type="range" min="${display[0]}" max="${display[1]}" step="${sliderStep}" value="${display[0]}" aria-label="${escapeHtml(label)} lower bound">
      <input class="range-high" type="range" min="${display[0]}" max="${display[1]}" step="${sliderStep}" value="${display[1]}" aria-label="${escapeHtml(label)} upper bound">
    </div>
    <div class="range-values">
      <label>Minimum<input id="${idMin}" type="number" step="${inputStep}" value="${liveMode ? "" : shownExact[0]}" placeholder="${shownExact[0]}"></label>
      <label>Maximum<input id="${idMax}" type="number" step="${inputStep}" value="${liveMode ? "" : shownExact[1]}" placeholder="${shownExact[1]}"></label>
    </div>`;
  byId("range-filters").appendChild(host);

  const canvas = host.querySelector("canvas");
  const low = host.querySelector(".range-low");
  const high = host.querySelector(".range-high");
  const distributionNote = host.querySelector(".range-filter-head small");
  const loInput = byId(idMin);
  const hiInput = byId(idMax);
  const redraw = () => drawMiniHistogram(canvas, histogram, rangeValue(idMin, idMax, histogram.range));

  const updateRange = next => {
    if (!liveMode || !next) return;
    histogram = {...histogram, ...next};
    const nextSteps = adaptiveRangeSteps(histogram.displayRange, integer, key);
    for (const [slider, input, index] of [[low, loInput, 0], [high, hiInput, 1]]) {
      slider.min = histogram.displayRange[0];
      slider.max = histogram.displayRange[1];
      slider.step = nextSteps.sliderStep;
      slider.value = input.value || (index === 0 ? slider.min : slider.max);
      input.placeholder = displayRangeBound(histogram.range[index], integer, index === 1, nextSteps.digits);
    }
  };

  const fromSlider = changed => {
    if (Number(low.value) > Number(high.value)) {
      if (changed === low) high.value = low.value;
      else low.value = high.value;
    }
    loInput.value = displayRangeBound(low.value, integer, false, digits);
    hiInput.value = displayRangeBound(high.value, integer, true, digits);
    redraw();
    scheduleDataUpdate(110);
  };

  low.addEventListener("input", () => fromSlider(low));
  high.addEventListener("input", () => fromSlider(high));
  for (const input of [loInput, hiInput]) {
    input.addEventListener("change", () => {
      low.value = Math.max(Number(low.min), Math.min(Number(low.max), Number(loInput.value)));
      high.value = Math.max(Number(high.min), Math.min(Number(high.max), Number(hiInput.value)));
      redraw();
      scheduleDataUpdate(90);
    });
  }
  if (globalThis.ResizeObserver) new ResizeObserver(redraw).observe(canvas);
  redraw();

  const setHistogram = next => {
    if (!next) return;
    histogram = {...histogram, ...next};
    distributionNote.textContent = `${formatCount(next.visible)} in current AND subset${next.overflow ? ` · ${formatCount(next.overflow)} above chart` : ""}`;
    redraw();
  };

  rangeControls.set(key, {
    host, redraw, setHistogram, low, high, loInput, hiInput, updateRange,
    exactRange: shownExact, integer, digits, label,
  });
}

export function populateCategoryChecklists(ctx) {
  const {byId, datasetHeader, displayNames, filterChoices, setFilterSelection, scheduleDataUpdate} = ctx;
  const host = byId("category-filters");
  if (!host) return;
  host.replaceChildren();
  const keys = activeCategoryKeys(datasetHeader);
  for (const key of keys) {
    const values = datasetHeader.categories?.[key] || [];
    if (!values.length) continue;
    const fieldset = document.createElement("fieldset");
    fieldset.className = "category-filter";
    const legend = document.createElement("legend");
    legend.textContent = CATEGORY_LABELS[key] || key;
    const actions = document.createElement("span");
    actions.className = "category-filter-actions";
    const all = document.createElement("button"); all.type = "button"; all.textContent = "All";
    const none = document.createElement("button"); none.type = "button"; none.textContent = "None";
    const invert = document.createElement("button"); invert.type = "button"; invert.textContent = "Invert";
    actions.append(all, none, invert);
    legend.appendChild(actions);

    const checklist = document.createElement("div");
    checklist.id = `filter-${key}`;
    checklist.className = "category-checklist";
    for (const [index, text] of values.entries()) {
      const option = document.createElement("label");
      option.className = "category-check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = index;
      input.dataset.code = index;
      input.checked = true;
      input.dataset.scope = "full";
      const caption = document.createElement("span");
      caption.dataset.code = index;
      caption.textContent = displayNames[key]?.[index] || text;
      caption.title = text;
      option.append(input, caption);
      checklist.appendChild(option);
    }
    fieldset.append(legend, checklist);
    host.appendChild(fieldset);
    checklist.addEventListener("change", () => scheduleDataUpdate(130));
    all.addEventListener("click", () => { setFilterSelection(key, []); scheduleDataUpdate(70); });
    none.addEventListener("click", () => { setFilterSelection(key, [], false); scheduleDataUpdate(70); });
    invert.addEventListener("click", () => {
      for (const choice of filterChoices(key)) choice.checked = !choice.checked;
      scheduleDataUpdate(70);
    });
  }
}

export function renderAnimalToggles(ctx) {
  const {byId, datasetHeader, getAnimalVisibility, setAnimalVisibility, palette, renderActiveFilterBar} = ctx;
  const host = byId("animal-visibility");
  if (!host) return;
  host.replaceChildren();
  const names = datasetHeader?.categories?.animal || [];
  let visibility = getAnimalVisibility();
  if (visibility.length !== names.length) {
    visibility = names.map(() => true);
  }
  const searchInput = byId("animal-search-input");
  if (searchInput) {
    searchInput.hidden = names.length <= 8;
  }
  const filterText = (searchInput?.value || "").trim().toLowerCase();

  names.forEach((name, index) => {
    const label = document.createElement("label");
    label.className = `animal-toggle${visibility[index] === false ? " muted" : ""}`;
    label.style.setProperty("--animal-color", palette[index % palette.length]);
    label.title = `${name} (double-click to solo)`;
    if (filterText && !String(name).toLowerCase().includes(filterText)) {
      label.hidden = true;
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = visibility[index] !== false;
    checkbox.setAttribute("aria-label", `Show ${name}`);
    const dot = document.createElement("span");
    dot.className = "animal-dot";
    const text = document.createElement("span");
    text.textContent = name;
    label.append(checkbox, dot, text);
    host.appendChild(label);

    checkbox.addEventListener("change", () => {
      const next = [...getAnimalVisibility()];
      next[index] = checkbox.checked;
      label.classList.toggle("muted", !checkbox.checked);
      setAnimalVisibility(next, false);
      renderActiveFilterBar?.();
    });

    label.addEventListener("dblclick", event => {
      event.preventDefault();
      const curr = getAnimalVisibility();
      const alreadySolo = curr.every((v, i) => (i === index ? v !== false : v === false));
      const next = alreadySolo ? names.map(() => true) : names.map((_, i) => i === index);
      setAnimalVisibility(next, true);
      renderActiveFilterBar?.();
    });
  });

  byId("animals-all").disabled = !names.length;
  byId("animals-none").disabled = !names.length;
  byId("animals-invert").disabled = !names.length;
}

/**
 * Render the horizontal Active Filter Pill Bar immediately below the top rail
 * so narrowed subsets, gates, soloed/excluded trials, or hidden animals are
 * never invisible when the Controls drawer is closed.
 */
export function renderActiveFilterBar(ctx) {
  const {
    byId, datasetHeader, liveMode, uiStore, rangeControls, filterChoices,
    setFilterSelection, getAnimalVisibility, setAnimalVisibility, rings,
    clearSoloSegment, clearExcludedSegments, scheduleDataUpdate, applyLocalRingObserver,
    applyFlightEmphasis, syncFlightDebounceBadge,
  } = ctx;
  const bar = byId("active-filter-bar");
  if (!bar || !datasetHeader) {
    if (bar) bar.hidden = true;
    return;
  }

  const chips = [];

  // 1. Soloed segment
  if (uiStore.soloSegment != null) {
    const rec = uiStore.segmentCatalog[uiStore.soloSegment];
    const tag = rec ? `${rec.animal} · T${rec.trial}` : `#${uiStore.soloSegment + 1}`;
    chips.push({
      label: `Solo: ${tag}`,
      clear: () => clearSoloSegment(),
    });
  }

  // 2. Excluded segments
  if (uiStore.excludedSegments.size > 0) {
    chips.push({
      label: `${uiStore.excludedSegments.size} excluded trial${uiStore.excludedSegments.size === 1 ? "" : "s"}`,
      clear: () => clearExcludedSegments(),
    });
  }

  // 3. Animal visibility subset
  const vis = getAnimalVisibility();
  const shownAnimals = vis.filter(v => v !== false).length;
  if (vis.length > 0 && shownAnimals < vis.length) {
    chips.push({
      label: `Animals: ${shownAnimals}/${vis.length}`,
      clear: () => setAnimalVisibility(vis.map(() => true), true),
    });
  }

  // 4. Category subsets
  for (const key of activeCategoryKeys(datasetHeader)) {
    const boxes = filterChoices(key);
    if (!boxes.length) continue;
    const checked = boxes.filter(b => b.checked);
    if (checked.length < boxes.length) {
      chips.push({
        label: `${GROUP_SINGULAR_LABELS[key] || key}: ${checked.length}/${boxes.length}`,
        clear: () => {
          setFilterSelection(key, []);
          scheduleDataUpdate(50);
        },
      });
    }
  }

  // 5. Range filters narrowed from exact bounds
  if (!liveMode) {
    for (const [, ctrl] of rangeControls.entries()) {
      const lo = Number(ctrl.loInput?.value);
      const hi = Number(ctrl.hiInput?.value);
      const [exLo, exHi] = ctrl.exactRange;
      if ((Number.isFinite(lo) && Math.abs(lo - exLo) > 1e-6) || (Number.isFinite(hi) && Math.abs(hi - exHi) > 1e-6)) {
        chips.push({
          label: `${ctrl.label}: ${lo}–${hi}`,
          clear: () => {
            ctrl.loInput.value = exLo;
            ctrl.hiInput.value = exHi;
            ctrl.low.value = ctrl.low.min;
            ctrl.high.value = ctrl.high.max;
            ctrl.redraw();
            scheduleDataUpdate(50);
          },
        });
      }
    }
  }

  // 6. Active gates / observer toggles
  if (byId("ring-enabled")?.checked && rings.length > 0) {
    chips.push({
      label: `Curtain (${rings.length} ring${rings.length === 1 ? "" : "s"})`,
      clear: () => {
        byId("ring-enabled").checked = false;
        applyLocalRingObserver(true);
        scheduleDataUpdate(60);
      },
    });
  }
  if (byId("mirror-pool")?.checked) {
    chips.push({
      label: "Mirror pooled",
      clear: () => {
        byId("mirror-pool").checked = false;
        scheduleDataUpdate(50);
      },
    });
  }
  if (byId("moving-only")?.checked) {
    chips.push({
      label: "Moving only",
      clear: () => {
        byId("moving-only").checked = false;
        scheduleDataUpdate(50);
      },
    });
  }
  const flightEnabled = !liveMode
    && Boolean(datasetHeader?.flight?.recorded || datasetHeader?.flight?.variance)
    && !byId("flight-only")?.disabled;
  if (flightEnabled) {
    if (byId("flight-only")?.checked) {
      chips.push({
        label: `Flight ≥ ${byId("minimum-flight-percent")?.value || 80}%`,
        clear: () => {
          byId("flight-only").checked = false;
          scheduleDataUpdate(40);
        },
      });
    }
    for (const [id, prefix] of [
      ["max-trial-flight-stops", "Stops/trial ≤"],
      ["max-run-flight-stops", "Stops/run ≤"],
      ["max-bout-stops", "Non-flying bouts ≤"],
      ["max-run-stopped-trials", "Stopped trials/run ≤"],
    ]) {
      const el = byId(id);
      const raw = el?.value;
      if (el && !el.disabled && raw !== "" && raw != null && Number.isFinite(Number(raw)) && Number(raw) >= 0) {
        chips.push({
          label: `${prefix} ${Math.trunc(Number(raw))}`,
          clear: () => {
            el.value = "";
            scheduleDataUpdate(40);
          },
        });
      }
    }
    const sampleModeEl = byId("flight-sample-mode");
    if (sampleModeEl && !sampleModeEl.disabled && sampleModeEl.value === "mask") {
      chips.push({
        label: "Non-flying: masked",
        clear: () => {
          sampleModeEl.value = "dim";
          applyFlightEmphasis?.(true);
          scheduleDataUpdate(40);
        },
      });
    }
    const varThrEl = byId("flight-variance-threshold");
    if (varThrEl && !varThrEl.disabled && varThrEl.value !== "" && varThrEl.value != null && Number.isFinite(Number(varThrEl.value))) {
      chips.push({
        label: `Flight var > ${Number(varThrEl.value)} rad²`,
        clear: () => {
          varThrEl.value = "";
          scheduleDataUpdate(40);
        },
      });
    }
    const gapEl = byId("flight-gap-fill-ms");
    const boutEl = byId("flight-min-bout-ms");
    const gapVal = gapEl && gapEl.value !== "" && gapEl.value != null ? Number(gapEl.value) : DEFAULT_FLIGHT_GAP_FILL_MS;
    const boutVal = boutEl && boutEl.value !== "" && boutEl.value != null ? Number(boutEl.value) : DEFAULT_FLIGHT_MIN_BOUT_MS;
    if (
      (Number.isFinite(gapVal) && Math.abs(gapVal - DEFAULT_FLIGHT_GAP_FILL_MS) > 1e-6)
      || (Number.isFinite(boutVal) && Math.abs(boutVal - DEFAULT_FLIGHT_MIN_BOUT_MS) > 1e-6)
    ) {
      chips.push({
        label: `Debounce: ${Math.round(gapVal)}/${Math.round(boutVal)} ms`,
        clear: () => {
          if (gapEl) gapEl.value = DEFAULT_FLIGHT_GAP_FILL_MS;
          if (boutEl) boutEl.value = DEFAULT_FLIGHT_MIN_BOUT_MS;
          syncFlightDebounceBadge?.();
          scheduleDataUpdate(40);
        },
      });
    }
  }
  if (byId("roi-entered")?.checked) {
    chips.push({
      label: "ROI reached only",
      clear: () => {
        byId("roi-entered").checked = false;
        scheduleDataUpdate(50);
      },
    });
  }
  if (byId("roi-trim")?.checked) {
    chips.push({
      label: "Trimmed at ROI exit",
      clear: () => {
        byId("roi-trim").checked = false;
        scheduleDataUpdate(50);
      },
    });
  }
  for (const [id, name] of [
    ["min-steering-var", "Steer var >"],
    ["jump-threshold", "Jump ≤"],
    ["min-displacement", "Disp ≥"],
    ["edge-trim", "Edge trim"],
    ["polar-r-min", "Polar R ≥"],
  ]) {
    const val = Number(byId(id)?.value);
    if (Number.isFinite(val) && val > 0) {
      chips.push({
        label: `${name} ${val}`,
        clear: () => {
          byId(id).value = 0;
          scheduleDataUpdate(50);
        },
      });
    }
  }

  if (!chips.length) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }

  bar.hidden = false;
  bar.replaceChildren();
  const title = document.createElement("span");
  title.className = "filter-pill-summary";
  title.textContent = `${chips.length} active:`;
  bar.appendChild(title);

  for (const chip of chips) {
    const item = document.createElement("span");
    item.className = "filter-chip";
    const text = document.createElement("span");
    text.textContent = chip.label;
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.title = `Remove filter: ${chip.label}`;
    removeBtn.setAttribute("aria-label", `Remove ${chip.label}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => chip.clear());
    item.append(text, removeBtn);
    bar.appendChild(item);
  }

  if (chips.length >= 1) {
    const resetAll = document.createElement("button");
    resetAll.type = "button";
    resetAll.className = "quiet compact filter-pill-reset";
    resetAll.textContent = "Reset filters";
    resetAll.title = "Reset all active filters";
    resetAll.addEventListener("click", () => {
      for (const chip of chips) chip.clear();
    });
    bar.appendChild(resetAll);
  }
}
