import {
  NATIVE_PALETTE, NEUTRAL_INDEX, formatCount, formatNumber, quantile,
} from "../spatial/palette_units.js";

export const INK = "#111e1b";
export const TITLE_INK = "#111e1b";
export const LABEL_INK = "#1f302b";
export const MUTED = "#4a5d57";
export const SUBTLE = "#5c6f69";
export const GRID = "rgba(22, 36, 32, 0.065)";
export const AXIS_LINE = "#3d504b";
export const PAPER = "#ffffff";
export const TEAL = "#0b766c";
export const CORAL = "#d95d3e";
export const FONT_SANS = "Inter, -apple-system, Helvetica Neue, sans-serif";
export const MARKER_RIM = "rgba(255,255,255,0.88)";
export const MARKER_RIM_WIDTH = 0.85;
export const MARKER_OPACITY = 0.82;
export const AXIS_NUMBER = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 4});

export function isPublicationMode(renderer) {
  return Boolean(
    renderer?.exportMode
    || renderer?.cleanMode
    || renderer?.host?.closest?.(".clean-mode")
    || (typeof document !== "undefined" && (
      document.documentElement?.classList?.contains("clean-mode")
      || document.body?.classList?.contains("clean-mode")
      || document.getElementById?.("app-shell")?.classList?.contains("clean-mode")
    )),
  );
}

export function adaptiveMarkerSize(maxGroupN) {
  const n = Number(maxGroupN) || 0;
  return n <= 30 ? 5.6 : (n <= 120 ? 4.4 : 3.3);
}

export function subplotLetter(index) {
  const idx = Math.max(0, index | 0);
  if (idx < 26) return String.fromCharCode(97 + idx);
  return `${String.fromCharCode(97 + Math.floor(idx / 26) - 1)}${String.fromCharCode(97 + (idx % 26))}`;
}

export function subplotTagGraphic(index, left, top) {
  const tag = subplotLetter(index);
  return {
    type: "text",
    left: Math.max(4, Math.round(left)),
    top: Math.max(2, Math.round(top)),
    silent: true,
    z: 20,
    panelTag: tag,
    style: {
      text: tag,
      fill: TITLE_INK,
      font: `700 13.5px ${FONT_SANS}`,
    },
  };
}

export function subplotTitleStyle() {
  return {
    fontSize: 13,
    fontWeight: 650,
    fontFamily: FONT_SANS,
    color: TITLE_INK,
  };
}

export function subplotSubtitleStyle(exportMode = false) {
  return {
    fontSize: exportMode ? 11 : 10.5,
    fontFamily: FONT_SANS,
    color: SUBTLE,
  };
}

export function estimateLegendRows(itemNames, availWidth, {itemWidth = 11, itemGap = 12, fontSize = 11} = {}) {
  const names = Array.from(itemNames || [], item => (typeof item === "string" ? item : String(item?.name ?? "")));
  if (!names.length) return 0;
  const avail = Math.max(180, Number(availWidth) || 600);
  const charPx = (Number(fontSize) || 11) * 0.62;
  const iw = Number(itemWidth) || 11;
  const ig = Number(itemGap) || 12;
  let rows = 1;
  let rowUsed = 0;
  for (const name of names) {
    const chipW = Math.min(avail, iw + 6 + name.length * charPx + ig);
    if (rowUsed > 0 && rowUsed + chipW > avail) {
      rows += 1;
      rowUsed = chipW;
    } else {
      rowUsed += chipW;
    }
  }
  return rows;
}

export function finalizeLegend(
  legend,
  itemNames,
  publication = false,
  {maxPlainItems = 18, summaryData = null} = {},
) {
  if (!publication || !legend) return legend;
  const items = Array.from(itemNames || []);
  const {
    pageButtonPosition, pageButtonItemGap, pageIconSize, pageTextStyle, height: _fixedHeight, ...rest
  } = legend;
  if (items.length > maxPlainItems) {
    if (Array.isArray(summaryData) && summaryData.length) {
      return {
        ...rest,
        type: "plain",
        data: summaryData,
      };
    }
    return {
      ...rest,
      type: "plain",
      show: false,
    };
  }
  return {
    ...rest,
    type: "plain",
  };
}

export function getECharts() {
  return globalThis.echarts || null;
}

export function truncateLabel(text, maxChars = 24) {
  const str = String(text ?? "");
  if (str.length <= maxChars) return str;
  const limit = Math.max(7, maxChars);
  if (str.includes(" · ")) {
    const parts = str.split(" · ");
    if (parts.length >= 3) {
      const tailTokens = [parts[parts.length - 1]];
      for (let i = parts.length - 2; i >= 1; i -= 1) {
        const candidate = [parts[i], ...tailTokens].join(" · ");
        if (candidate.length + 6 <= limit) tailTokens.unshift(parts[i]);
      }
      const tail = tailTokens.join(" · ");
      const headBudget = limit - tail.length - 1;
      if (headBudget >= 4) {
        const head = parts[0].slice(0, Math.min(parts[0].length, headBudget)).trimEnd();
        return `${head}…${tail}`;
      }
    }
  }
  const budget = limit - 1;
  const tailLen = Math.max(3, Math.ceil(budget * 0.56));
  const headLen = Math.max(3, budget - tailLen);
  return `${str.slice(0, headLen).trimEnd()}…${str.slice(str.length - tailLen).trimStart()}`;
}

export function compactPanelLabels(panelNames, maxChars = 24) {
  const rawList = Array.from(panelNames || [], v => String(v ?? ""));
  const limit = Math.max(8, maxChars);
  if (rawList.length <= 1) {
    return rawList.map(name => truncateLabel(name, limit));
  }
  const tokenized = rawList.map(name => (name.includes(" · ") ? name.split(" · ") : null));
  const families = new Map();
  tokenized.forEach((toks, idx) => {
    if (!toks || toks.length < 2) return;
    const key = `${toks[0]}|${toks.length}`;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(idx);
  });

  const result = rawList.slice();
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const raw = rawList[idx];
    if (raw.length <= limit) continue;
    const toks = tokenized[idx];
    if (toks && toks.length >= 2) {
      const fam = families.get(`${toks[0]}|${toks.length}`) || [idx];
      if (fam.length >= 2) {
        const varies = toks.map((_, col) => {
          if (col === 0) return false;
          const first = tokenized[fam[0]][col];
          return fam.some(other => tokenized[other][col] !== first);
        });
        const keptIndices = new Set();
        for (let col = 1; col < toks.length; col += 1) {
          if (varies[col]) keptIndices.add(col);
        }
        if (!keptIndices.size) keptIndices.add(toks.length - 1);
        const head = toks[0].length > 9 ? `${toks[0].slice(0, 9).trimEnd()}…` : `${toks[0]} · `;
        for (let col = toks.length - 1; col >= 1; col -= 1) {
          if (keptIndices.has(col)) continue;
          const trialCols = [...keptIndices, col].sort((a, b) => a - b);
          const candidate = `${head}${trialCols.map(c => toks[c]).join(" · ")}`;
          if (candidate.length <= limit) keptIndices.add(col);
        }
        const orderedCols = [...keptIndices].sort((a, b) => a - b);
        const compact = `${head}${orderedCols.map(c => toks[c]).join(" · ")}`;
        result[idx] = truncateLabel(compact, limit);
        continue;
      }
    }
    result[idx] = truncateLabel(raw, limit);
  }
  return result;
}

export function distributionRange(values, {zeroFloor = true, minFloor = null} = {}) {
  const sorted = Array.from(values || []).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return {lower: 0, upper: 1, dataMin: 0, dataMax: 1, clipped: 0};
  const dataMin = sorted[0], dataMax = sorted[sorted.length - 1];
  const p01 = quantile(sorted, .01);
  const p99 = quantile(sorted, .99);
  let lower;
  if (zeroFloor) {
    lower = Math.min(0, dataMin);
  } else {
    const coreSpan = Math.max(1e-6, p99 - p01);
    lower = p01 - coreSpan * .08;
    if (minFloor != null) lower = Math.max(minFloor, lower);
    if (dataMin >= 0 && lower < 0) lower = 0;
  }
  const coreUpper = p99 > lower ? p99 : Math.max(dataMax, lower + Math.max(1, Math.abs(lower) * .01));
  const upperPad = Math.max(1e-6, (coreUpper - lower) * .08);
  const hasTail = dataMax > coreUpper + upperPad;
  let clipped = 0;
  if (hasTail) {
    for (const value of sorted) if (value > coreUpper) clipped += 1;
  }
  const upper = clipped > 0 ? coreUpper : Math.max(coreUpper + upperPad, dataMax + upperPad * 0.25);
  return {
    lower,
    upper,
    dataMin: Math.min(lower, dataMin),
    dataMax: Math.max(upper, dataMax + upperPad),
    clipped,
  };
}

export function rangeNote(range, unit = "", publication = false) {
  const parts = [];
  if (unit) parts.push(unit);
  if (publication) {
    if (range?.clipped) parts.push(`P99 display (+${range.clipped.toLocaleString()} above)`);
    return parts.join(" · ");
  }
  if (range?.clipped) parts.push(`P99 view · ${range.clipped.toLocaleString()} above view · scroll/drag to zoom`);
  else parts.push("scroll or drag bar to zoom Y · double-click resets");
  return parts.join(" · ");
}

export function deterministicJitter(index, trial, step, animal, width = 16) {
  let hash = (index + 1) ^ ((Number(trial) || 0) * 2654435761)
    ^ ((Number(step) || 0) * 2246822519) ^ ((Number(animal) || 0) * 3266489917);
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507) >>> 0;
  return (hash / 4294967295 - .5) * width;
}

export function densityProfile(sorted, bins = 49) {
  if (!sorted.length) return null;
  const q25 = quantile(sorted, .25), q50 = quantile(sorted, .5), q75 = quantile(sorted, .75);
  const iqr = Math.max(0, q75 - q25);
  const loFence = q25 - 1.5 * iqr, hiFence = q75 + 1.5 * iqr;
  const lower = sorted.length < 10 ? sorted[0] : Math.max(sorted[0], loFence);
  const upper = sorted.length < 10 ? sorted[sorted.length - 1] : Math.min(sorted[sorted.length - 1], hiFence);
  const span = Math.max(1e-9, upper - lower);
  let variance = 0, mean = 0;
  for (let i = 0; i < sorted.length; i += 1) mean += sorted[i];
  mean /= sorted.length;
  for (let i = 0; i < sorted.length; i += 1) {
    const d = sorted[i] - mean;
    variance += d * d;
  }
  const std = Math.sqrt(variance / Math.max(1, sorted.length - 1));
  const scale = iqr > 1e-9 ? Math.min(std || iqr / 1.34, iqr / 1.34) : (std || span / 6);
  const silverman = 0.9 * scale * Math.pow(sorted.length, -0.2);
  const bandwidth = Math.max(span / 24, Math.min(span / 4, silverman || span / 10), 1e-9);
  const stride = Math.max(1, Math.ceil(sorted.length / 512));
  const points = [];
  let maximum = 0;
  for (let bin = 0; bin < bins; bin += 1) {
    const value = lower + span * bin / (bins - 1);
    let density = 0;
    for (let index = 0; index < sorted.length; index += stride) {
      const distance = (sorted[index] - value) / bandwidth;
      density += Math.exp(-.5 * distance * distance);
    }
    maximum = Math.max(maximum, density);
    points.push([value, density]);
  }
  for (const point of points) point[1] = maximum > 0 ? point[1] / maximum : 0;
  return {median: q50, q1: q25, q3: q75, points};
}

export function boxStats(sorted) {
  if (!sorted.length) return null;
  const min = sorted[0], max = sorted[sorted.length - 1];
  const q1 = quantile(sorted, .25);
  const median = quantile(sorted, .5);
  const q3 = quantile(sorted, .75);
  const iqr = Math.max(0, q3 - q1);
  const loFence = q1 - 1.5 * iqr, hiFence = q3 + 1.5 * iqr;
  let whiskerLo = min;
  for (let i = 0; i < sorted.length; i += 1) if (sorted[i] >= loFence) { whiskerLo = sorted[i]; break; }
  let whiskerHi = max;
  for (let i = sorted.length - 1; i >= 0; i -= 1) if (sorted[i] <= hiFence) { whiskerHi = sorted[i]; break; }
  return {
    min, q1, median, q3, max, whiskerLo, whiskerHi, n: sorted.length,
    fullBox: [min, q1, median, q3, max],
    tukeyBox: [whiskerLo, q1, median, q3, whiskerHi],
  };
}

export function visibilityKey(animalVisibility, count) {
  if (!animalVisibility) return "all";
  let key = "";
  for (let i = 0; i < count; i += 1) key += animalVisibility[i] === false ? "0" : "1";
  return key;
}

export function animalColor(code) {
  return NATIVE_PALETTE[Number(code) % 16];
}

export function paletteColor(index) {
  const value = Number(index);
  if (!Number.isFinite(value)) return NATIVE_PALETTE[NEUTRAL_INDEX];
  return NATIVE_PALETTE[Math.max(0, Math.min(NATIVE_PALETTE.length - 1, value | 0))];
}

export function tooltipBase() {
  return {
    trigger: "item",
    confine: true,
    backgroundColor: "rgba(22, 36, 32, 0.94)",
    borderColor: "rgba(255, 255, 255, 0.12)",
    borderWidth: 1,
    padding: [8, 11],
    textStyle: {color: "#f5f9f8", fontSize: 11.5, lineHeight: 18},
    extraCssText: "border-radius: 9px; box-shadow: 0 12px 30px rgba(14, 30, 26, .24);",
  };
}

export function toolbox(name, zoom = true, {yOnly = false} = {}) {
  const feature = {
    restore: {title: "Reset zoom"},
    saveAsImage: {title: "Save PNG", name, pixelRatio: 2},
  };
  if (zoom) {
    feature.dataZoom = {
      title: {zoom: yOnly ? "Box zoom Y" : "Box zoom", back: "Undo zoom"},
      ...(yOnly ? {yAxisIndex: "all", xAxisIndex: false} : {}),
    };
  }
  return {
    show: true, right: 12, top: 7, itemSize: 15, itemGap: 9,
    iconStyle: {borderColor: MUTED},
    emphasis: {iconStyle: {borderColor: TEAL}},
    feature,
  };
}

export function axisBase({suppressBoundaryMax = false, exportMode = false} = {}) {
  const labelSize = exportMode ? 12.5 : 11.5;
  return {
    axisLine: {show: true, onZero: false, lineStyle: {color: AXIS_LINE, width: 1.15}},
    axisTick: {show: true, inside: false, length: 4.5, lineStyle: {color: AXIS_LINE, width: 1.1}},
    axisLabel: {
      color: LABEL_INK,
      fontFamily: FONT_SANS,
      fontSize: labelSize,
      hideOverlap: true,
      ...(suppressBoundaryMax ? {showMaxLabel: false} : {}),
      formatter: value => typeof value === "number" ? AXIS_NUMBER.format(value) : value,
    },
    splitLine: {show: true, lineStyle: {color: GRID, width: 1, type: [3, 3]}},
    nameTextStyle: {color: LABEL_INK, fontFamily: FONT_SANS, fontSize: labelSize, fontWeight: 500},
  };
}

export function selectedMap(data, visible) {
  const result = {};
  for (let i = 0; i < (data?.animalNames?.length || 0); i += 1) {
    result[data.animalNames[i]] = visible?.[i] !== false;
  }
  return result;
}

export function verticalSliderZoom(range, index, gridRect, {publication = false} = {}) {
  return {
    type: "slider",
    show: !publication,
    id: `y-slider-${index}`,
    yAxisIndex: index,
    filterMode: "none",
    realtime: true,
    startValue: range.lower,
    endValue: range.upper,
    left: gridRect.left + gridRect.width + 6,
    top: gridRect.top,
    height: gridRect.height,
    width: 11,
    borderColor: "rgba(184, 197, 192, 0.55)",
    backgroundColor: "rgba(238, 244, 242, 0.72)",
    fillerColor: "rgba(11, 118, 108, 0.18)",
    handleSize: "105%",
    handleStyle: {color: "#ffffff", borderColor: TEAL, borderWidth: 1.3},
    moveHandleSize: 0,
    showDetail: false,
    brushSelect: false,
  };
}

export function emitSegmentSelection(host, seg) {
  if (!Number.isInteger(seg) || seg < 0 || !host?.dispatchEvent) return false;
  const EventCtor = globalThis.CustomEvent || class {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.detail = init.detail;
    }
  };
  host.dispatchEvent(new EventCtor("daarideepa:select-segment", {
    bubbles: true,
    detail: {seg},
  }));
  return true;
}

export class EChartRenderer {
  constructor(host) {
    const ECHARTS = getECharts();
    if (!ECHARTS) throw new Error("Apache ECharts did not load.");
    this.host = host;
    this.data = null;
    this.fraction = 1;
    this.animalVisibility = null;
    this.appliedAnimalVisibility = [];
    this.dimNonFlying = false;
    this.onAnimalVisibilityChange = null;
    this.chart = ECHARTS.init(host, null, {renderer: "canvas", useDirtyRect: true});
    this.chart.on("click", params => {
      const seg = params?.data?.seg;
      if (Number.isInteger(seg) && seg >= 0) emitSegmentSelection(this.host, seg);
    });
    this.chart.on("legendselectchanged", event => {
      if (!this.data?.animalNames?.length || !event?.selected) return;
      const next = this.data.animalNames.map((name, index) => {
        if (Object.prototype.hasOwnProperty.call(event.selected, name)) {
          return event.selected[name] !== false;
        }
        return this.animalVisibility?.[index] !== false;
      });
      const prev = this.data.animalNames.map((_, index) => this.animalVisibility?.[index] !== false);
      if (JSON.stringify(next) === JSON.stringify(prev)) return;
      if (this.onAnimalVisibilityChange) {
        this.onAnimalVisibilityChange(next, this);
      } else {
        this.animalVisibility = next;
        this.onVisibilityMutated();
      }
    });
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeFrame) return;
      this.resizeFrame = requestAnimationFrame(() => {
        this.resizeFrame = null;
        if (!(host.clientWidth > 0 && host.clientHeight > 0)) return;
        if (this.chart.getWidth() === host.clientWidth && this.chart.getHeight() === host.clientHeight) return;
        this.chart.resize({animation: {duration: 0}});
        this.draw(true);
      });
    });
    this.resizeObserver.observe(host);
    this.visibilityObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) this.syncAnimalLegend();
    });
    this.visibilityObserver.observe(host);
  }
  setAnimalVisibilityChangeHandler(handler) { this.onAnimalVisibilityChange = handler; }
  setCleanMode(value) {
    const next = Boolean(value);
    if (next === Boolean(this.cleanMode)) return;
    this.cleanMode = next;
    if (this.data) this.draw(true);
  }
  setDimNonFlying(value) {
    const next = Boolean(value);
    if (next === this.dimNonFlying) return;
    this.dimNonFlying = next;
    if (this.data) this.draw(true);
  }
  onVisibilityMutated() { this.syncAnimalLegend(); }
  setData(data, preserveZoom = false) { this.data = data; this.draw(preserveZoom); }
  setStatistics(data) { this.statistics = data; this.draw(true); }
  setColumns(value) {
    if (!this.data) return;
    const next = Number(value) || 0;
    if (this.data.columns === next) return;
    this.data.columns = next;
    this.draw(true);
  }
  setFraction(value) {
    const next = Math.max(.01, Math.min(1, Number(value) || 1));
    if (next === this.fraction) return;
    this.fraction = next;
    this.draw(true);
  }
  setAnimalVisibility(value) {
    const next = value ? [...value] : null;
    const changed = JSON.stringify(next) !== JSON.stringify(this.animalVisibility);
    this.animalVisibility = next;
    if (!changed) return;
    const rect = this.host?.getBoundingClientRect?.();
    if (!rect || (rect.bottom > 0 && rect.top < innerHeight)) this.onVisibilityMutated();
  }
  syncAnimalLegend() {
    if (!this.data?.animalNames) return;
    for (let index = 0; index < this.data.animalNames.length; index += 1) {
      const visible = this.animalVisibility?.[index] !== false;
      if (this.appliedAnimalVisibility[index] === visible) continue;
      this.chart.dispatchAction({
        type: visible ? "legendSelect" : "legendUnSelect",
        name: this.data.animalNames[index],
      });
      this.appliedAnimalVisibility[index] = visible;
    }
  }
  base(name, zoom = true, options = {}) {
    const pub = isPublicationMode(this);
    return {
      backgroundColor: PAPER,
      animation: false,
      textStyle: {fontFamily: FONT_SANS, color: INK},
      color: NATIVE_PALETTE,
      aria: {enabled: true},
      toolbox: pub ? {show: false} : toolbox(name, zoom, options),
    };
  }
  resetZoom() {
    this._yZoomState = [];
    this.chart?.dispatchAction?.({type: "restore"});
    if (this.data) this.draw(false);
  }
  draw(preserveZoom = false) {
    if (!this.data) return;
    const option = this.option();
    if (preserveZoom && option.dataZoom) option.dataZoom = option.dataZoom.map(item => {
      const {startValue, endValue, start, end, ...configuration} = item;
      return configuration;
    });
    if (preserveZoom && !Object.prototype.hasOwnProperty.call(option, "graphic")) {
      option.graphic = [];
    }
    this.chart.setOption(option, {
      notMerge: !preserveZoom,
      ...(preserveZoom ? {replaceMerge: ["series", "graphic", "legend"]} : {}),
      lazyUpdate: false,
    });
    this.appliedAnimalVisibility = (this.data.animalNames || []).map(
      (_, index) => this.animalVisibility?.[index] !== false,
    );
  }
  exportSvg(options = {}) {
    return exportChartSvg(this, options);
  }
  installPerGridWheelZoom() {
    this._gridRects = [];
    this._defaultYRanges = [];
    this._yZoomState = [];
    this.chart.on("datazoom", () => {
      const opt = this.chart.getOption();
      const model = this.chart.getModel?.();
      for (const dz of opt?.dataZoom || []) {
        const idx = Array.isArray(dz.yAxisIndex) ? dz.yAxisIndex[0] : dz.yAxisIndex;
        if (!Number.isInteger(idx)) continue;
        if (Number.isFinite(dz.startValue) && Number.isFinite(dz.endValue)) {
          this._yZoomState[idx] = {lo: dz.startValue, hi: dz.endValue};
        } else {
          const extent = model?.getComponent?.("yAxis", idx)?.axis?.scale?.getExtent?.();
          if (Array.isArray(extent) && Number.isFinite(extent[0]) && Number.isFinite(extent[1])) {
            this._yZoomState[idx] = {lo: extent[0], hi: extent[1]};
          }
        }
      }
    });
    this.chart.on("restore", () => {
      this._yZoomState = this._defaultYRanges.map(r => ({lo: r.lower, hi: r.upper}));
    });
    const gridAt = (clientX, clientY) => {
      const rect = this.host.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      for (let i = 0; i < this._gridRects.length; i += 1) {
        const g = this._gridRects[i];
        if (x >= g.left - 36 && x <= g.left + g.width + 20 && y >= g.top && y <= g.top + g.height) {
          return {index: i, x, y, grid: g};
        }
      }
      return null;
    };
    this.host.addEventListener("wheel", event => {
      if (event.shiftKey || !this.data || !this._gridRects.length) return;
      const hit = gridAt(event.clientX, event.clientY);
      if (!hit) return;
      event.preventDefault();
      const {index, y, grid} = hit;
      const range = this._defaultYRanges[index];
      if (!range) return;
      const current = this._yZoomState[index] || {lo: range.lower, hi: range.upper};
      const span = Math.max(1e-9, current.hi - current.lo);
      const frac = Math.max(0, Math.min(1, 1 - (y - grid.top) / Math.max(1, grid.height)));
      const anchor = current.lo + span * frac;
      const factor = event.deltaY < 0 ? 0.80 : 1 / 0.80;
      const maxSpan = Math.max(range.dataMax - range.dataMin, span) * 2.5;
      const minSpan = Math.max(1e-6, (range.upper - range.lower) * 0.002);
      const nextSpan = Math.max(minSpan, Math.min(maxSpan, span * factor));
      let nextLo = anchor - nextSpan * frac;
      let nextHi = anchor + nextSpan * (1 - frac);
      const fullSpan = Math.max(1e-6, range.dataMax - range.dataMin);
      const hardLo = range.dataMin - fullSpan * 0.15;
      const hardHi = range.dataMax + fullSpan * 0.15;
      if (factor > 1 && nextLo <= hardLo && nextHi >= hardHi) {
        nextLo = range.dataMin; nextHi = range.dataMax;
      }
      this._yZoomState[index] = {lo: nextLo, hi: nextHi};
      this.chart.dispatchAction({
        type: "dataZoom",
        dataZoomId: `y-slider-${index}`,
        startValue: nextLo,
        endValue: nextHi,
      });
    }, {passive: false});
    this.host.addEventListener("dblclick", event => {
      const hit = gridAt(event.clientX, event.clientY);
      if (!hit) return;
      const range = this._defaultYRanges[hit.index];
      if (!range) return;
      this._yZoomState[hit.index] = {lo: range.lower, hi: range.upper};
      this.chart.dispatchAction({
        type: "dataZoom",
        dataZoomId: `y-slider-${hit.index}`,
        startValue: range.lower,
        endValue: range.upper,
      });
    });
  }
}

/**
 * Render any `EChartRenderer` instance into a standalone vector SVG string via
 * an offscreen `{renderer: "svg"}` ECharts instance, preserving exact option parity.
 */
export function exportChartSvg(
  chartRenderer,
  {width = null, height = null, columns = null, suppressSubplotTags = false} = {},
) {
  const ECHARTS = getECharts();
  if (!chartRenderer?.data || !ECHARTS) return null;
  const exportW = Math.max(320, Math.round(Number(width) || chartRenderer.host?.clientWidth || 1200));
  const exportH = Math.max(240, Math.round(Number(height) || chartRenderer.host?.clientHeight || 750));
  const previousColumns = chartRenderer.data.columns;
  const previousExportMode = chartRenderer.exportMode;
  const previousSuppressTags = chartRenderer.suppressSubplotTags;
  const originalHost = chartRenderer.host;
  if (columns != null) chartRenderer.data.columns = columns;
  chartRenderer.exportMode = true;
  chartRenderer.suppressSubplotTags = Boolean(suppressSubplotTags);

  let staging = null;
  if (typeof document !== "undefined" && document.createElement) {
    staging = document.createElement("div");
    staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${exportW}px;height:${exportH}px;background:#ffffff`;
    Object.defineProperty(staging, "clientWidth", {value: exportW, configurable: true});
    Object.defineProperty(staging, "clientHeight", {value: exportH, configurable: true});
    document.body?.appendChild?.(staging);
  } else {
    staging = {clientWidth: exportW, clientHeight: exportH};
  }

  let svgChart = null;
  try {
    chartRenderer.host = staging;
    const option = chartRenderer.option();
    chartRenderer.host = originalHost;
    option.animation = false;
    option.backgroundColor = PAPER;
    option.toolbox = {show: false};
    if (Array.isArray(option.dataZoom)) {
      option.dataZoom = option.dataZoom.map(dz => (
        dz?.type === "slider" ? {...dz, show: false} : dz
      ));
    }
    for (const series of option.series || []) {
      series.progressive = 0;
      series.progressiveThreshold = Infinity;
      series.animation = false;
    }
    const isSsr = typeof document === "undefined" || !document?.body;
    svgChart = ECHARTS.init(isSsr ? null : staging, null, {
      renderer: "svg",
      ssr: isSsr,
      width: exportW,
      height: exportH,
    });
    svgChart.setOption(option, {notMerge: true, lazyUpdate: false});
    if (typeof svgChart.renderToSVGString === "function") {
      const rendered = svgChart.renderToSVGString();
      return typeof rendered === "string" ? rendered.trim() : rendered;
    }
    const outer = staging?.querySelector?.("svg")?.outerHTML;
    return typeof outer === "string" ? outer.trim() : null;
  } finally {
    chartRenderer.host = originalHost;
    chartRenderer.data.columns = previousColumns;
    chartRenderer.exportMode = previousExportMode;
    chartRenderer.suppressSubplotTags = previousSuppressTags;
    svgChart?.dispose?.();
    staging?.remove?.();
  }
}
