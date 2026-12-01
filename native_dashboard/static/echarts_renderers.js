import {NATIVE_PALETTE, NEUTRAL_INDEX, SEQUENTIAL_OFFSET, NON_FLYING_COLOR_BIT, NON_FLYING_OPACITY, desaturateNonFlying, displayUnits, formatNumber} from "/static/renderers.js";

const SEQUENTIAL_BAR = Array.from({length: 32}, (_, index) => NATIVE_PALETTE[SEQUENTIAL_OFFSET + index]);

const ECHARTS = globalThis.echarts;
const INK = "#162420";
const MUTED = "#556660";
const SUBTLE = "#73847e";
const GRID = "rgba(26, 46, 41, .09)";
const AXIS_LINE = "#b8c5c0";
const PAPER = "#ffffff";
const TEAL = "#0b766c";
const CORAL = "#d95d3e";
const AXIS_NUMBER = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 4});

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>\"]/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;",
  })[character]);
}

function formatCount(value) {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString("en-US") : "—";
}

function autoColumns(count, requested = 0) {
  if (requested > 0) return Math.max(1, Math.min(4, Math.max(1, count), requested));
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  return 4;
}

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at), hi = Math.ceil(at), f = at - lo;
  return sorted[lo] * (1 - f) + sorted[hi] * f;
}

function wrapDeg(angle) {
  let wrapped = ((angle + 180) % 360 + 360) % 360 - 180;
  if (wrapped <= -180) wrapped += 360;
  return wrapped;
}

function circularAbsDiff(a, b) {
  const d = Math.abs(wrapDeg(a - b));
  return d > 180 ? 360 - d : d;
}

function circularMedianAngle(angles, meanFallback = NaN) {
  const n = angles.length;
  if (!n) return NaN;
  if (n === 1) return wrapDeg(angles[0]);
  if (n === 2) {
    const diff = wrapDeg(angles[1] - angles[0]);
    return wrapDeg(angles[0] + diff / 2);
  }
  const score = candidate => {
    let total = 0;
    for (let i = 0; i < n; i += 1) total += circularAbsDiff(angles[i], candidate);
    return total;
  };
  let bestAngle = Number.isFinite(meanFallback) ? wrapDeg(meanFallback) : wrapDeg(angles[0]);
  let bestScore = Infinity;
  const prefer = (candidate, candidateScore) => {
    if (candidateScore < bestScore - 1e-7) {
      bestScore = candidateScore; bestAngle = wrapDeg(candidate);
    } else if (Math.abs(candidateScore - bestScore) <= 1e-7 && Number.isFinite(meanFallback)) {
      if (circularAbsDiff(candidate, meanFallback) < circularAbsDiff(bestAngle, meanFallback)) {
        bestAngle = wrapDeg(candidate);
      }
    }
  };
  if (n <= 400) {
    const sorted = angles.map(wrapDeg).sort((a, b) => a - b);
    for (let i = 0; i < n; i += 1) {
      prefer(sorted[i], score(sorted[i]));
      const next = i + 1 < n ? sorted[i + 1] : sorted[0] + 360;
      const mid = wrapDeg((sorted[i] + next) / 2);
      prefer(mid, score(mid));
    }
  } else {
    for (let deg = -180; deg < 180; deg += 1) prefer(deg, score(deg));
    const center = bestAngle;
    for (let offset = -1.5; offset <= 1.5; offset += 0.1) {
      const candidate = wrapDeg(center + offset);
      prefer(candidate, score(candidate));
    }
  }
  return bestAngle;
}

function distributionRange(values, {zeroFloor = true, minFloor = null} = {}) {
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
  let clipped = 0;
  for (const value of sorted) if (value > coreUpper) clipped += 1;
  const upperPad = Math.max(1e-6, (coreUpper - lower) * .08);
  const upper = clipped > 0 ? coreUpper : coreUpper + upperPad;
  return {
    lower,
    upper,
    dataMin: Math.min(lower, dataMin),
    dataMax: Math.max(upper, dataMax + upperPad),
    clipped,
  };
}

function rangeNote(range, unit = "") {
  const parts = [];
  if (unit) parts.push(unit);
  if (range.clipped) parts.push(`P99 view · ${range.clipped.toLocaleString()} above view · scroll/drag to zoom`);
  else parts.push("scroll or drag bar to zoom Y · double-click resets");
  return parts.join(" · ");
}

function deterministicJitter(index, trial, step, animal, width = 16) {
  let hash = (index + 1) ^ ((Number(trial) || 0) * 2654435761)
    ^ ((Number(step) || 0) * 2246822519) ^ ((Number(animal) || 0) * 3266489917);
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507) >>> 0;
  return (hash / 4294967295 - .5) * width;
}

function densityProfile(sorted, bins = 35) {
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
  const stride = Math.max(1, Math.ceil(sorted.length / 2400));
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

function boxStats(sorted) {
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

function visibilityKey(animalVisibility, count) {
  if (!animalVisibility) return "all";
  let key = "";
  for (let i = 0; i < count; i += 1) key += animalVisibility[i] === false ? "0" : "1";
  return key;
}

function metricScaleFor(key) {
  return key === "tortuosity" ? 1 : (displayUnits?.perData || 1);
}

function metricUnitFor(key) {
  if (key === "distance" || key === "displacement") return displayUnits?.name || "cm";
  if (key === "speed") return `${displayUnits?.name || "cm"}/s`;
  return "path / chord";
}

function metricSummary(data, key, animalVisibility) {
  const scale = metricScaleFor(key);
  const groups = Array.from({length: data.panelCount}, () => []);
  const animalRows = Array.from({length: data.animalNames?.length || 0}, () => []);
  const allVisibleValues = [];
  for (let index = 0; index < data[key].length; index += 1) {
    const raw = data[key][index];
    if (!Number.isFinite(raw)) continue;
    const animal = data.animal[index];
    const scaled = raw * scale;
    animalRows[animal]?.push({index, value: scaled});
    if (animalVisibility?.[animal] === false) continue;
    groups[data.panel[index]]?.push(scaled);
    allVisibleValues.push(scaled);
  }
  const boxes = [], stats = [], profiles = [];
  for (let panel = 0; panel < groups.length; panel += 1) {
    const values = groups[panel].sort((a, b) => a - b);
    const summary = boxStats(values);
    stats.push(summary);
    boxes.push(summary ? summary.fullBox : [NaN, NaN, NaN, NaN, NaN]);
    const profile = densityProfile(values);
    if (profile) profiles.push({...profile, panel});
  }
  const range = key === "tortuosity"
    ? distributionRange(allVisibleValues, {zeroFloor: false, minFloor: 1})
    : distributionRange(allVisibleValues, {zeroFloor: true});
  return {boxes, stats, profiles, animalRows, range, unit: metricUnitFor(key)};
}

function roiSummary(data, animalVisibility) {
  const animalCount = data.animalNames?.length || 0;
  const animals = Array.from({length: animalCount}, () => ({pairs: [], time: [], error: []}));
  const fracGroups = [[], []], resGroups = [[], []], timeGroups = [[], []], errGroups = [[], []];
  for (let index = 0; index < data.animalCode.length; index += 1) {
    const animal = data.animalCode[index];
    animals[animal]?.pairs.push(index);
    if (animalVisibility?.[animal] === false) continue;
    if (Number.isFinite(data.leftFraction[index])) fracGroups[0].push(data.leftFraction[index]);
    if (Number.isFinite(data.rightFraction[index])) fracGroups[1].push(data.rightFraction[index]);
    if (Number.isFinite(data.leftResidence[index])) resGroups[0].push(data.leftResidence[index]);
    if (Number.isFinite(data.rightResidence[index])) resGroups[1].push(data.rightResidence[index]);
  }
  for (const kind of ["time", "error"]) {
    const target = kind === "time" ? timeGroups : errGroups;
    for (let index = 0; index < data[`${kind}Values`].length; index += 1) {
      const animal = data[`${kind}Animals`][index];
      const val = data[`${kind}Values`][index];
      if (!Number.isFinite(val)) continue;
      const side = data[`${kind}Sides`][index] ? 1 : 0;
      const jitter = deterministicJitter(index, data[`${kind}Trials`][index], side, animal, 26);
      animals[animal]?.[kind].push({
        value: [side, val, jitter],
        sideLabel: side ? "Right" : "Left",
        animal: data.animalNames[animal],
        panel: data.panelNames[data[`${kind}Panels`][index]],
        trial: data[`${kind}Trials`][index],
        metric: kind === "time" ? "Time to first reach" : "Heading error",
      });
      if (animalVisibility?.[animal] !== false) target[side].push(val);
    }
  }
  const makeStats = pair => pair.map((arr, side) => {
    const sorted = arr.slice().sort((a, b) => a - b);
    const summary = boxStats(sorted);
    return summary ? {side, ...summary} : {side, n: 0};
  });
  return {
    animals,
    groupStats: [makeStats(fracGroups), makeStats(resGroups), makeStats(timeGroups), makeStats(errGroups)],
    ranges: [
      {lower: 0, upper: 1.04, dataMin: 0, dataMax: 1.04, clipped: 0},
      distributionRange([...resGroups[0], ...resGroups[1]], {zeroFloor: true}),
      distributionRange([...timeGroups[0], ...timeGroups[1]], {zeroFloor: true}),
      {lower: -180, upper: 180, dataMin: -180, dataMax: 180, clipped: 0},
    ],
  };
}

function animalColor(code) {
  return NATIVE_PALETTE[Number(code) % 16];
}

function paletteColor(index) {
  const value = Number(index);
  if (!Number.isFinite(value)) return NATIVE_PALETTE[NEUTRAL_INDEX];
  return NATIVE_PALETTE[Math.max(0, Math.min(NATIVE_PALETTE.length - 1, value | 0))];
}

function tooltipBase() {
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

function toolbox(name, zoom = true, {yOnly = false} = {}) {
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

function axisBase() {
  return {
    axisLine: {lineStyle: {color: AXIS_LINE}},
    axisTick: {lineStyle: {color: AXIS_LINE}},
    axisLabel: {
      color: MUTED, fontSize: 11, hideOverlap: true,
      formatter: value => typeof value === "number" ? AXIS_NUMBER.format(value) : value,
    },
    splitLine: {lineStyle: {color: GRID, type: "dashed"}},
    nameTextStyle: {color: MUTED, fontSize: 11},
  };
}

function selectedMap(data, visible) {
  const result = {};
  for (let i = 0; i < (data?.animalNames?.length || 0); i += 1) {
    result[data.animalNames[i]] = visible?.[i] !== false;
  }
  return result;
}

export function compactLetters(count, tests = []) {
  let columns = [new Set(Array.from({length: count}, (_, index) => index))];
  for (const test of tests.filter(test => Number(test.adjustedP) < .05)) {
    const next = [];
    for (const column of columns) {
      if (column.has(test.first) && column.has(test.second)) {
        const a = new Set(column); a.delete(test.first);
        const b = new Set(column); b.delete(test.second);
        if (a.size) next.push(a); if (b.size) next.push(b);
      } else next.push(column);
    }
    const unique = [...new Map(next.map(column => [[...column].sort((a, b) => a - b).join(","), column])).values()];
    columns = unique.filter((column, index, all) => !all.some((other, otherIndex) =>
      otherIndex !== index && column.size < other.size && [...column].every(value => other.has(value))));
  }
  const label = index => index < 26 ? String.fromCharCode(65 + index)
    : `${String.fromCharCode(65 + Math.floor(index / 26) - 1)}${String.fromCharCode(65 + index % 26)}`;
  return Array.from({length: count}, (_, panel) => columns.map((column, index) =>
    column.has(panel) ? label(index) : "").join(""));
}

function significanceStars(value) {
  return value < .001 ? "***" : value < .01 ? "**" : value < .05 ? "*" : "";
}

function verticalSliderZoom(range, index, gridRect) {
  return {
    type: "slider",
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

class EChartRenderer {
  constructor(host) {
    if (!ECHARTS) throw new Error("Apache ECharts did not load.");
    this.host = host;
    this.data = null;
    this.fraction = 1;
    this.animalVisibility = null;
    this.appliedAnimalVisibility = [];
    this.dimNonFlying = false;
    this.onAnimalVisibilityChange = null;
    this.chart = ECHARTS.init(host, null, {renderer: "canvas", useDirtyRect: true});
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
    return {
      backgroundColor: PAPER,
      animation: false,
      textStyle: {fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, ui-sans-serif, sans-serif", color: INK},
      color: NATIVE_PALETTE,
      aria: {enabled: true},
      toolbox: this.exportMode ? {show: false} : toolbox(name, zoom, options),
    };
  }
  draw(preserveZoom = false) {
    if (!this.data) return;
    const option = this.option();
    if (preserveZoom && option.dataZoom) option.dataZoom = option.dataZoom.map(item => {
      const {startValue, endValue, start, end, ...configuration} = item;
      return configuration;
    });
    this.chart.setOption(option, {
      notMerge: !preserveZoom,
      ...(preserveZoom ? {replaceMerge: ["series"]} : {}),
      lazyUpdate: false,
    });
    this.appliedAnimalVisibility = (this.data.animalNames || []).map(
      (_, index) => this.animalVisibility?.[index] !== false,
    );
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

export class EChartsPolarRenderer extends EChartRenderer {
  constructor(host) {
    super(host);
    this.radialMax = 1;
    this.densityRadialZoom = 1;
    this.radialZoomEnabled = true;
    host.addEventListener("wheel", event => {
      if (event.shiftKey || !this.radialZoomEnabled || !this.data) return;
      const count = Math.max(1, this.data.panelCount);
      const cols = autoColumns(count, this.data.columns), rows = Math.ceil(count / cols);
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      const top = 56, cellW = Math.max(300, host.clientWidth) / cols;
      const cellH = (Math.max(300, host.clientHeight) - top) / rows;
      let inside = false;
      for (let panel = 0; panel < count; panel += 1) {
        const col = panel % cols, row = Math.floor(panel / cols);
        const cx = col * cellW + cellW / 2, cy = top + row * cellH + cellH * .54;
        const radius = Math.max(36, Math.min(cellW, cellH) * .38) + 12;
        if (Math.hypot(x - cx, y - cy) <= radius) { inside = true; break; }
      }
      if (!inside) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? .82 : 1 / .82;
      if ((this.data.mode || "vectors") === "vectors") {
        this.radialMax = Math.max(.1, Math.min(1, this.radialMax * factor));
      } else {
        this.densityRadialZoom = Math.max(.15, Math.min(2, this.densityRadialZoom * factor));
      }
      this.draw();
    }, {passive: false});
    host.addEventListener("dblclick", () => {
      if (!this.radialZoomEnabled) return;
      this.radialMax = 1;
      this.densityRadialZoom = 1;
      this.draw();
    });
  }
  setRadialZoomEnabled(value) { this.radialZoomEnabled = !!value; }
  onVisibilityMutated() { this.draw(); }
  setAnimalVisibility(value) {
    const next = value ? [...value] : null;
    if (JSON.stringify(next) === JSON.stringify(this.animalVisibility)) return;
    this.animalVisibility = next;
    this.draw();
  }
  _visibleStats(data) {
    const count = Math.max(1, data.panelCount);
    const popSin = new Float64Array(count);
    const popCos = new Float64Array(count);
    const popWeight = new Float64Array(count);
    const anglesByPanel = Array.from({length: count}, () => []);
    const rsByPanel = Array.from({length: count}, () => []);
    for (let i = 0; i < data.angle.length; i += 1) {
      const a = data.angle[i], rr = data.r[i];
      if (!Number.isFinite(a) || !Number.isFinite(rr)) continue;
      if (data.sample[i] > this.fraction) continue;
      if (this.animalVisibility?.[data.animal[i]] === false) continue;
      const p = data.panel[i];
      const w = data.weight ? Math.max(1e-6, data.weight[i]) : 1;
      const rad = a * Math.PI / 180;
      popSin[p] += w * rr * Math.sin(rad);
      popCos[p] += w * rr * Math.cos(rad);
      popWeight[p] += w;
      anglesByPanel[p].push(a);
      rsByPanel[p].push(rr);
    }
    const stats = [];
    for (let p = 0; p < count; p += 1) {
      const n = anglesByPanel[p].length;
      const meanR = popWeight[p] > 0 ? Math.hypot(popSin[p], popCos[p]) / popWeight[p] : NaN;
      const meanAngle = Number.isFinite(meanR) && meanR > 1e-12
        ? Math.atan2(popSin[p], popCos[p]) * 180 / Math.PI : NaN;
      const medianAngle = n ? circularMedianAngle(anglesByPanel[p], meanAngle) : NaN;
      const sortedR = rsByPanel[p].slice().sort((a, b) => a - b);
      const medianR = n ? quantile(sortedR, .5) : NaN;
      stats.push({meanAngle, meanR: Number.isFinite(meanR) ? meanR : NaN, medianAngle, medianR, n});
    }
    return stats;
  }
  option() {
    const data = this.data;
    const count = Math.max(1, data.panelCount);
    const cols = autoColumns(count, data.columns), rows = Math.ceil(count / cols);
    const scale = data.colorScale;
    const rightReserve = scale ? 68 : 0;
    const width = Math.max(320, this.host.clientWidth - rightReserve), height = Math.max(320, this.host.clientHeight);
    const top = 56, cellW = width / cols, cellH = (height - top) / rows;
    const polar = [], angleAxis = [], radiusAxis = [], titles = [];
    const circularLetters = compactLetters(count, this.statistics?.circularPairwise || []);
    const visibleStats = this._visibleStats(data);
    const radialMax = Number.isFinite(this.radialMax) ? this.radialMax : 1;
    const densityZoom = Number.isFinite(this.densityRadialZoom) ? this.densityRadialZoom : 1;
    const rStep = radialMax / 4;
    const rDigits = rStep >= 0.2 ? 2 : 3;

    for (let panel = 0; panel < count; panel += 1) {
      const col = panel % cols, row = Math.floor(panel / cols);
      const panelRadius = Math.max(40, Math.min(cellW * .38, (cellH - 36) * .41));
      polar.push({
        center: [col * cellW + cellW / 2, top + row * cellH + cellH * .54],
        radius: panelRadius,
      });
      angleAxis.push({
        polarIndex: panel, type: "value", min: -180, max: 180, interval: 90,
        startAngle: -90, clockwise: true,
        axisLabel: {
          color: MUTED, fontSize: 10.5, margin: 7,
          formatter: value => (value === 180 ? "" : `${value}°`),
        },
        axisLine: {lineStyle: {color: AXIS_LINE}},
        splitLine: {lineStyle: {color: GRID}},
      });
      radiusAxis.push({
        polarIndex: panel, type: "value", min: 0, max: radialMax, interval: rStep,
        axisLabel: {
          color: SUBTLE, fontSize: 9.5, showMinLabel: false, showMaxLabel: false,
          margin: 5, align: "left",
          formatter: value => formatNumber(value, rDigits),
        },
        axisLine: {show: false},
        axisTick: {show: false},
        splitLine: {lineStyle: {color: GRID}},
      });
      const rayleigh = this.statistics?.rayleigh?.find(result => result.panel === panel);
      const annotation = rayleigh?.p < .05
        ? `  ${circularLetters[panel] || ""}${significanceStars(rayleigh.p)}` : "";
      const st = visibleStats[panel];
      const subParts = [];
      if (st?.n) {
        subParts.push(`n=${st.n}`);
        if (Number.isFinite(st.meanAngle)) subParts.push(`mean ${formatNumber(st.meanAngle, 1)}° (R=${formatNumber(st.meanR, 2)})`);
        if (Number.isFinite(st.medianAngle)) subParts.push(`med ${formatNumber(st.medianAngle, 1)}°`);
      }
      titles.push({
        text: `${data.panelNames?.[panel] || "All data"}${annotation}`,
        subtext: subParts.join(" · "),
        itemGap: 2,
        left: col * cellW + 14, top: top + row * cellH + 2,
        textStyle: {fontSize: 12.5, fontWeight: 680, color: INK},
        subtextStyle: {fontSize: 10, color: SUBTLE},
      });
    }

    const mode = data.mode || "vectors";
    if (mode !== "vectors") {
      const bins = mode === "histogram" ? 36 : data.densityBins;
      const counts = Array.from({length: count}, () => new Float64Array(bins));
      if (mode === "histogram") {
        for (let index = 0; index < data.angle.length; index += 1) {
          if (!Number.isFinite(data.angle[index])) continue;
          if (data.sample[index] > this.fraction || this.animalVisibility?.[data.animal[index]] === false) continue;
          const bin = Math.max(0, Math.min(bins - 1,
            Math.floor((((data.angle[index] + 180) % 360 + 360) % 360) / 360 * bins)));
          counts[data.panel[index]][bin] += 1;
        }
      } else {
        const animalCount = Math.max(1, data.animalNames?.length || 1);
        for (let panel = 0; panel < count; panel += 1) for (let animal = 0; animal < animalCount; animal += 1) {
          if (this.animalVisibility?.[animal] === false) continue;
          const offset = (panel * animalCount + animal) * bins;
          for (let bin = 0; bin < bins; bin += 1) counts[panel][bin] += data.headingDensity[offset + bin] || 0;
        }
      }
      let maximum = 0;
      for (let panel = 0; panel < count; panel += 1) {
        if (mode === "density") {
          const source = counts[panel], smoothed = new Float64Array(bins);
          const kernel = [1, 4, 7, 10, 7, 4, 1], kernelTotal = 34;
          for (let bin = 0; bin < bins; bin += 1) for (let shift = -3; shift <= 3; shift += 1) {
            smoothed[bin] += source[(bin + shift + bins) % bins] * kernel[shift + 3] / kernelTotal;
          }
          counts[panel] = smoothed;
        }
        const total = counts[panel].reduce((sum, value) => sum + value, 0);
        if (total > 0) for (let bin = 0; bin < bins; bin += 1) {
          counts[panel][bin] = counts[panel][bin] / total * 100;
          maximum = Math.max(maximum, counts[panel][bin]);
        }
      }
      const scaledMax = Math.max(1, maximum * 1.12 * densityZoom);
      for (const axis of radiusAxis) Object.assign(axis, {
        min: 0, max: scaledMax, interval: scaledMax / 4,
        axisLabel: {
          color: SUBTLE, fontSize: 9.5, showMinLabel: false, showMaxLabel: false,
          margin: 5, align: "left",
          formatter: value => `${formatNumber(value, 1)}%`,
        },
      });
      const series = [];
      for (let panel = 0; panel < count; panel += 1) {
        const panelColor = NATIVE_PALETTE[panel % 16];
        const values = Array.from({length: bins}, (_, bin) => [
          Math.min(scaledMax, counts[panel][bin]), -180 + (bin + .5) * 360 / bins,
        ]);
        series.push({
          name: data.panelNames?.[panel] || "All data", type: "line",
          coordinateSystem: "polar", polarIndex: panel,
          data: [...values, values[0]], encode: {radius: 0, angle: 1},
          showSymbol: false, smooth: mode === "density" ? .42 : false,
          step: mode === "histogram" ? "middle" : false,
          lineStyle: {color: panelColor, width: mode === "histogram" ? 1.7 : 2.1},
          areaStyle: {color: panelColor, opacity: mode === "histogram" ? .28 : .20},
        });
        const st = visibleStats[panel];
        if (st && Number.isFinite(st.meanAngle)) {
          const tipR = scaledMax * 0.94;
          series.push({
            name: "Population mean", type: "lines", coordinateSystem: "polar", polarIndex: panel,
            data: [{
              coords: [[0, st.meanAngle], [tipR, st.meanAngle]],
              value: [st.meanR, st.meanAngle], population: true,
              medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
              panel: data.panelNames?.[panel] || "All data",
            }],
            lineStyle: {color: INK, width: 2.6, opacity: .92}, z: 10,
          });
        }
        if (st && Number.isFinite(st.medianAngle)) {
          series.push({
            name: "Circular median", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
            symbol: "diamond", symbolSize: 9,
            data: [{
              value: [scaledMax * 0.97, st.medianAngle], medianMarker: true,
              medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
              panel: data.panelNames?.[panel] || "All data",
            }],
            itemStyle: {color: CORAL, borderColor: "#ffffff", borderWidth: 1.5}, z: 12,
          });
        }
      }
      const modeCaption = mode === "histogram"
        ? `Replicate direction histogram · outer ring ${formatNumber(scaledMax, 1)}% · black line = mean · coral ◆ = median`
        : `Circularly smoothed heading density · outer ring ${formatNumber(scaledMax, 1)}% · black line = mean · coral ◆ = median`;
      return {
        ...this.base(mode === "histogram" ? "polar-resultant-histogram" : "polar-heading-density", false),
        title: titles, legend: {show: false},
        tooltip: {
          ...tooltipBase(),
          formatter: params => {
            const item = params.data || {};
            if (item.population) {
              return `<b>${escapeHtml(item.panel)}</b><br>Population mean: <b>${formatNumber(item.value?.[1], 1)}°</b> · R ${formatNumber(item.value?.[0], 2)}<br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · n = ${formatCount(item.n)}`;
            }
            if (item.medianMarker) {
              return `<b>${escapeHtml(item.panel)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · n = ${formatCount(item.n)}`;
            }
            const value = Array.isArray(item) ? item : [];
            return `<b>${escapeHtml(params.seriesName)}</b><br>${formatNumber(value[1], 1)}° · <b>${formatNumber(value[0], 1)}%</b>`;
          },
        },
        polar, angleAxis, radiusAxis, series,
        graphic: [{
          type: "text", left: 14, top: 14, silent: true,
          style: {text: modeCaption, fill: MUTED, font: "500 11px Inter, system-ui, sans-serif"},
        }],
      };
    }

    const grouped = new Map();
    for (let i = 0; i < data.angle.length; i += 1) {
      if (!Number.isFinite(data.angle[i]) || !Number.isFinite(data.r[i])) continue;
      if (data.sample[i] > this.fraction) continue;
      if (this.animalVisibility?.[data.animal[i]] === false) continue;
      const colorIndex = data.color?.[i] ?? (data.animal[i] % 16);
      const key = `${data.panel[i]}|${data.animal[i]}|${colorIndex}`;
      if (!grouped.has(key)) grouped.set(key, []);
      const animal = data.animalNames?.[data.animal[i]] || `Animal ${data.animal[i] + 1}`;
      const displayR = Math.min(radialMax, data.r[i]);
      grouped.get(key).push({
        coords: [[0, data.angle[i]], [displayR, data.angle[i]]],
        value: [displayR, data.angle[i]],
        trueR: data.r[i],
        clipped: data.r[i] > radialMax,
        animal,
        panel: data.panelNames?.[data.panel[i]] || "All data",
        replicate: data.replicate[i], trial: data.trial[i], step: data.step[i],
      });
    }
    const series = [];
    for (const [key, values] of grouped) {
      const [panel, animal, colorIndex] = key.split("|").map(Number);
      const name = data.animalNames?.[animal] || `Animal ${animal + 1}`;
      const color = paletteColor(colorIndex);
      series.push({
        name,
        type: "lines", coordinateSystem: "polar", polarIndex: panel,
        data: values, polyline: false, silent: true, large: values.length > 2000,
        lineStyle: {color, width: 1.1, opacity: .36},
        emphasis: {disabled: true}, select: {disabled: true},
      });
      series.push({
        name, type: "scatter", coordinateSystem: "polar", polarIndex: panel,
        data: values.map(item => ({...item, value: item.value})),
        symbolSize: 4.5,
        itemStyle: {color, opacity: .55},
        emphasis: {scale: 1.8, itemStyle: {opacity: 1}},
      });
    }
    // Keep explicitly hidden animals in the legend so clicking restores them
    for (let animal = 0; animal < (data.animalNames?.length || 0); animal += 1) {
      if (this.animalVisibility?.[animal] !== false) continue;
      series.push({
        name: data.animalNames[animal], type: "scatter",
        coordinateSystem: "polar", polarIndex: 0, data: [],
        itemStyle: {color: animalColor(animal)},
      });
    }
    for (let panel = 0; panel < count; panel += 1) {
      const st = visibleStats[panel];
      if (!st || !st.n) continue;
      if (Number.isFinite(st.medianAngle) && Number.isFinite(st.medianR)) {
        const medR = Math.min(radialMax, st.medianR);
        series.push({
          name: "Circular median", type: "lines", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            coords: [[0, st.medianAngle], [medR, st.medianAngle]],
            value: [st.medianR, st.medianAngle], medianMarker: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          lineStyle: {color: CORAL, width: 2.2, type: "dashed", opacity: .92},
          silent: false, z: 11,
        });
        series.push({
          name: "Circular median", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
          symbol: "diamond", symbolSize: 9,
          data: [{
            value: [medR, st.medianAngle], medianMarker: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          itemStyle: {color: CORAL, borderColor: "#ffffff", borderWidth: 1.4},
          z: 12,
        });
      }
      if (Number.isFinite(st.meanAngle) && Number.isFinite(st.meanR)) {
        const meanR = Math.min(radialMax, st.meanR);
        series.push({
          name: "Population mean", type: "lines", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            coords: [[0, st.meanAngle], [meanR, st.meanAngle]],
            value: [st.meanR, st.meanAngle], population: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          lineStyle: {color: INK, width: 3.6, opacity: .95},
          silent: false, z: 13,
        });
        series.push({
          name: "Population mean", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            value: [meanR, st.meanAngle], trueR: st.meanR, population: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          symbolSize: 8.5,
          itemStyle: {color: INK, borderColor: "#ffffff", borderWidth: 1.5},
          z: 14,
        });
      }
    }
    const scaleHi = scale && scale.hi === scale.lo ? scale.lo + 1 : scale?.hi;
    const visualMap = scale ? [{
      show: true,
      type: "continuous",
      min: scale.lo,
      max: scaleHi,
      calculable: false,
      realtime: false,
      orient: "vertical",
      right: 10,
      top: 62,
      itemWidth: 9,
      itemHeight: 96,
      seriesIndex: [],
      inRange: {color: SEQUENTIAL_BAR},
      text: [
        scale.integer ? String(Math.round(scale.hi)) : formatNumber(scale.hi, 1),
        scale.integer ? String(Math.round(scale.lo)) : formatNumber(scale.lo, 1),
      ],
      textStyle: {color: MUTED, fontSize: 10},
      formatter: value => (scale.integer ? String(Math.round(value)) : formatNumber(value, 1)),
    }] : undefined;

    const legendData = [
      ...(data.animalNames || []).map((name, idx) => (scale
        ? {
          name,
          icon: "emptyCircle",
          itemStyle: {color: "transparent", borderColor: "#6c7d77", borderWidth: 1.5},
        }
        : {
          name,
          icon: "circle",
          itemStyle: {
            color: data.colorBy === "fly" || data.colorBy === "categorical"
              ? animalColor(idx) : MUTED,
          },
        })),
      {name: "Population mean", icon: "roundRect", itemStyle: {color: INK}},
      {name: "Circular median", icon: "diamond", itemStyle: {color: CORAL}},
    ];

    const zoomText = radialMax < .999
      ? `Radial zoom 0–${formatNumber(radialMax, 2)} · double-click resets`
      : `Outer ring R = 1.0 · wheel to zoom radius · black = mean · coral ◆ = median`;

    return {
      ...this.base("polar-direction", false), title: titles,
      legend: {
        type: "scroll", left: 14, right: scale ? 132 : 112, top: 8, height: 24,
        data: legendData,
        selected: {...selectedMap(data, this.animalVisibility), "Population mean": true, "Circular median": true},
        textStyle: {fontSize: 10.5, color: MUTED}, itemWidth: 10, itemHeight: 10, itemGap: 12,
      },
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (item.population) {
            return `<b>${escapeHtml(item.panel)}</b><br>Population mean: <b>${formatNumber(item.value?.[1], 1)}°</b> · R = <b>${formatNumber(item.trueR ?? item.value?.[0], 2)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · median R = ${formatNumber(item.medianR, 2)}<br>Visible units: ${formatCount(item.n)}`;
          }
          if (item.medianMarker) {
            return `<b>${escapeHtml(item.panel)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · median R = <b>${formatNumber(item.medianR, 2)}</b><br>Visible units: ${formatCount(item.n)}`;
          }
          const trial = Number.isFinite(item.trial)
            ? `<br>Replicate ${formatNumber(item.replicate, 0)} · trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}${trial}<br>Angle <b>${formatNumber(item.value?.[1], 1)}°</b> · R = <b>${formatNumber(item.trueR ?? item.value?.[0], 2)}</b>${item.clipped ? " (clipped at zoom)" : ""}`;
        },
      },
      polar, angleAxis, radiusAxis, series, visualMap,
      graphic: [{
        type: "text", left: 14, top: 34, silent: true,
        style: {text: zoomText, fill: SUBTLE, font: "500 10px Inter, system-ui, sans-serif"},
      }, ...(scale?.title ? [{
        type: "text", right: 20, top: 164, silent: true, rotation: Math.PI / 2,
        style: {text: scale.title, fill: MUTED, font: "600 10px Inter, system-ui, sans-serif"},
      }] : [])],
    };
  }
}

export class EChartsHeadingRenderer extends EChartRenderer {
  option() {
    const data = this.data;
    const count = Math.max(1, data.panelCount), cols = autoColumns(count, data.columns), rows = Math.ceil(count / cols);
    const width = Math.max(320, this.host.clientWidth), height = Math.max(360, this.host.clientHeight);
    const top = 56, bottom = 46, cellW = width / cols, cellH = (height - top - bottom) / rows;
    const grid = [], xAxis = [], yAxis = [], titles = [];
    for (let panel = 0; panel < count; panel += 1) {
      const col = panel % cols, row = Math.floor(panel / cols);
      grid.push({
        left: col * cellW + 56,
        top: top + row * cellH + 28,
        width: Math.max(60, cellW - 76),
        height: Math.max(60, cellH - 48),
        containLabel: false,
      });
      xAxis.push({gridIndex: panel, type: "value", min: Math.max(0, Number(data.minTime) || 0), max: Math.max(.001, data.maxTime), ...axisBase()});
      yAxis.push({gridIndex: panel, type: "value", min: -180, max: 180, interval: 90, ...axisBase(), axisLabel: {...axisBase().axisLabel, formatter: value => `${value}°`}});
      titles.push({
        text: data.panelNames?.[panel] || "All data",
        left: col * cellW + 56, top: top + row * cellH + 4,
        textStyle: {fontSize: 12.5, fontWeight: 680, color: INK},
      });
    }
    const axisIndices = Array.from({length: count}, (_, i) => i);
    const dataZoom = [
      {type: "inside", xAxisIndex: axisIndices, filterMode: "none", throttle: 40,
        zoomOnMouseWheel: true, moveOnMouseWheel: false, moveOnMouseMove: true},
      {type: "slider", xAxisIndex: axisIndices, filterMode: "none", left: 60, right: 26, bottom: 10, height: 18,
        borderColor: "rgba(184, 197, 192, .55)", fillerColor: "rgba(11, 118, 108, .16)", handleStyle: {color: "#fff", borderColor: TEAL}},
    ];
    if (data.mode === "density") {
      const timeLabels = Array.from({length: data.nTime}, (_, tx) => Math.min(data.maxTime, (tx + .5) * data.timeBin));
      const angleLabels = Array.from({length: data.sectors}, (_, ay) => -180 + (ay + .5) * 360 / data.sectors);
      const timeLabelEvery = Math.max(1, Math.ceil(data.nTime / 5));
      const angleLabelEvery = Math.max(1, Math.round(data.sectors / 4));
      for (let panel = 0; panel < count; panel += 1) {
        xAxis[panel] = {
          gridIndex: panel, type: "category", data: timeLabels, boundaryGap: true,
          axisTick: {show: false}, axisLine: axisBase().axisLine, splitLine: {show: false},
          axisLabel: {
            ...axisBase().axisLabel,
            interval: (index) => index % timeLabelEvery === 0,
            formatter: value => formatNumber(Number(value), 1),
          },
        };
        yAxis[panel] = {
          gridIndex: panel, type: "category", data: angleLabels, boundaryGap: true,
          axisTick: {show: false}, axisLine: axisBase().axisLine, splitLine: {show: false},
          axisLabel: {
            ...axisBase().axisLabel,
            interval: (index) => index % angleLabelEvery === 0,
            formatter: value => `${formatNumber(Number(value), 0)}°`,
          },
        };
      }
      const series = [];
      let maximum = 0;
      for (let panel = 0; panel < count; panel += 1) {
        const values = [];
        for (let tx = 0; tx < data.nTime; tx += 1) {
          for (let ay = 0; ay < data.sectors; ay += 1) {
            const value = data.density[(panel * data.nTime + tx) * data.sectors + ay];
            maximum = Math.max(maximum, value);
            if (value > 0) values.push([tx, ay, value]);
          }
        }
        series.push({
          name: data.panelNames?.[panel] || "All data",
          type: "heatmap", xAxisIndex: panel, yAxisIndex: panel,
          data: values, progressive: 4000,
          itemStyle: {borderWidth: 0},
          emphasis: {itemStyle: {borderColor: "#1b2a26", borderWidth: 1}},
        });
      }
      return {
        ...this.base("heading-density"), title: titles,
        tooltip: {
          ...tooltipBase(),
          formatter: params => {
            const value = params.data || [];
            return `<b>${escapeHtml(params.seriesName)}</b><br>${formatNumber(timeLabels[value[0]], 1)} s · ${formatNumber(angleLabels[value[1]], 1)}°<br><b>${formatNumber(value[2], 1)}%</b> of samples in this time bin`;
          },
        },
        visualMap: {
          min: 0, max: Math.max(1, maximum), calculable: true,
          orient: "horizontal", right: 144, top: 8, itemWidth: 12, itemHeight: 130,
          textStyle: {color: MUTED, fontSize: 10},
          inRange: {color: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"]},
        },
        grid, xAxis, yAxis, dataZoom, series,
      };
    }
    const grouped = new Map();
    const colorByFlight = data.colorBy === "flight";
    const dimNonFlying = this.dimNonFlying && data.mode === "trial";
    for (let i = 0; i < data.panels.length; i += 2) {
      const animal = data.animals[i];
      if (data.samples[i] > this.fraction) continue;
      const panel = data.panels[i];
      const packedColor = data.colors?.[i] ?? NEUTRAL_INDEX;
      const flightColor = colorByFlight ? packedColor & (NON_FLYING_COLOR_BIT - 1) : NEUTRAL_INDEX;
      const dim = dimNonFlying && (packedColor & NON_FLYING_COLOR_BIT) !== 0;
      const key = `${panel}|${animal}|${flightColor}|${dim ? 1 : 0}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push({
        coords: [[data.vertices[i * 2], data.vertices[i * 2 + 1]], [data.vertices[(i + 1) * 2], data.vertices[(i + 1) * 2 + 1]]],
        animal: data.animalNames?.[animal] || `Animal ${animal + 1}`,
        panel: data.panelNames?.[panel] || "All data", trial: data.trials[i],
        step: data.steps[i], r: data.mode === "mean" ? data.steps[i] : NaN,
      });
    }
    const series = [];
    for (const [key, values] of grouped) {
      const [panel, animal, flightColor, dim] = key.split("|").map(Number);
      const base = colorByFlight ? paletteColor(flightColor) : animalColor(data.animalColors?.[animal] ?? animal);
      const opacity = data.lineOpacity ?? (data.mode === "mean" ? .82 : .26);
      series.push({
        name: data.animalNames?.[animal] || `Animal ${animal + 1}`,
        type: "lines", coordinateSystem: "cartesian2d", xAxisIndex: panel, yAxisIndex: panel,
        data: values, polyline: false, progressive: 5000, progressiveThreshold: 3000,
        lineStyle: {
          color: dim ? desaturateNonFlying(base) : base,
          width: data.lineWidth ?? (data.mode === "mean" ? 1.8 : .8),
          opacity: dim ? opacity * NON_FLYING_OPACITY : opacity,
        },
        emphasis: {disabled: values.length > 12000},
      });
    }
    return {
      ...this.base("heading-local-time"), title: titles,
      aria: {enabled: true, label: {description: `Signed heading from -180 to +180 degrees. Time ${formatNumber(Math.max(0, Number(data.minTime) || 0), 1)} to ${formatNumber(data.maxTime, 1)} seconds. ${(data.animalNames || []).length} animal series. Circular wraps break the line.`}},
      legend: {
        type: "scroll", left: 16, right: 148, top: 8, height: 24,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: 10.5, color: MUTED}, itemWidth: 16, itemHeight: 7, itemGap: 12,
      },
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {}, end = item.coords?.[1] || [];
          if (data.mode === "mean") return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>${formatNumber(end[0], 1)} s · circular mean <b>${formatNumber(end[1], 1)}°</b><br>Across-trial R ${formatNumber(item.r, 2)}`;
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>Trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}<br>${formatNumber(end[0], 1)} s · <b>${formatNumber(end[1], 1)}°</b>`;
        },
      },
      grid, xAxis, yAxis,
      dataZoom,
      series,
    };
  }
}

export class EChartsMetricsRenderer extends EChartRenderer {
  constructor(host) {
    super(host);
    this.installPerGridWheelZoom();
  }
  onVisibilityMutated() { this.draw(true); }
  draw(preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.draw(preserveZoom);
  }
  setData(data, preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.setData(data, preserveZoom);
  }
  option() {
    const data = this.data;
    const zoomState = (this._yZoomState ||= []);
    const visKey = `${visibilityKey(this.animalVisibility, data.animalNames?.length || 0)}|${displayUnits?.perData || 1}|${displayUnits?.name || "cm"}`;
    if (this.metricSource !== data || this.metricCacheKey !== visKey) {
      this.metricSource = data;
      this.metricCacheKey = visKey;
      this.metricCache = new Map();
    }
    const metrics = [
      ["distance", "Distance walked"],
      ["displacement", "Net displacement"],
      ["speed", "Median velocity"],
      ["tortuosity", "Local tortuosity"],
    ];
    const width = Math.max(480, this.host.clientWidth);
    const height = Math.max(540, this.host.clientHeight);
    const topBand = 44;
    const cellW = width / 2;
    const cellH = (height - topBand) / 2;
    const grid = [], xAxis = [], yAxis = [], titles = [], series = [], dataZoom = [];
    this._gridRects = [];
    this._defaultYRanges = [];

    metrics.forEach(([key, baseTitle], metricIndex) => {
      const col = metricIndex % 2, row = Math.floor(metricIndex / 2);
      const gridRect = {
        left: col * cellW + 64,
        top: topBand + row * cellH + 46,
        width: Math.max(100, cellW - 102),
        height: Math.max(100, cellH - 92),
      };
      grid.push(gridRect);
      this._gridRects.push(gridRect);
      const metricStatistics = this.statistics?.metrics?.find(result => result.metric === key);
      const letters = compactLetters(data.panelCount, metricStatistics?.pairwise || []);
      if (!this.metricCache.has(key)) {
        this.metricCache.set(key, metricSummary(data, key, this.animalVisibility));
      }
      const {boxes, stats, profiles, animalRows, range, unit} = this.metricCache.get(key);
      xAxis.push({
        gridIndex: metricIndex, type: "category", data: data.panelNames, ...axisBase(),
        axisLabel: {
          ...axisBase().axisLabel,
          rotate: data.panelCount > 5 ? 26 : 0,
          margin: 8,
          formatter: (value, index) => {
            const count = stats[index]?.n;
            const letter = metricStatistics && letters[index] ? letters[index] : "";
            const meta = [letter, Number.isFinite(count) ? `n=${count}` : ""].filter(Boolean).join(" · ");
            return meta ? `${value}\n${meta}` : value;
          },
        },
      });
      yAxis.push({gridIndex: metricIndex, type: "value", scale: true, ...axisBase()});
      this._defaultYRanges.push(range);
      const activeRange = zoomState[metricIndex]
        ? {lower: zoomState[metricIndex].lo, upper: zoomState[metricIndex].hi}
        : range;
      dataZoom.push(verticalSliderZoom(activeRange, metricIndex, gridRect));

      const kwP = metricStatistics?.omnibus?.p;
      const kwText = Number.isFinite(kwP)
        ? `KW p ${kwP < .001 ? "< 0.001" : formatNumber(kwP, 3)}`
        : "";
      const subParts = [kwText, rangeNote(range, unit)].filter(Boolean);
      titles.push({
        text: baseTitle,
        subtext: subParts.join(" · "),
        itemGap: 3,
        left: gridRect.left, top: topBand + row * cellH + 6,
        textStyle: {fontSize: 13, fontWeight: 680, color: INK},
        subtextStyle: {fontSize: 10, color: SUBTLE},
      });
      const halfWidth = Math.max(12, Math.min(34, gridRect.width / Math.max(2, data.panelCount) * .28));
      const boxHalfW = Math.max(7, Math.min(20, halfWidth * .55));

      series.push({
        type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: profiles.map(profile => [profile.panel, profile.median]),
        silent: true, clip: true, z: 1,
        renderItem: (params, api) => {
          const profile = profiles[params.dataIndex];
          if (!profile || !params.coordSys) return null;
          const topY = params.coordSys.y;
          const bottomY = params.coordSys.y + params.coordSys.height;
          const clampY = py => Math.max(topY, Math.min(bottomY, py));
          const center = api.coord([profile.panel, profile.median])[0];
          const right = profile.points.map(([value, density]) => [
            center + density * halfWidth, clampY(api.coord([profile.panel, value])[1]),
          ]);
          const left = [...profile.points].reverse().map(([value, density]) => [
            center - density * halfWidth, clampY(api.coord([profile.panel, value])[1]),
          ]);
          return {
            type: "polygon",
            shape: {points: [...right, ...left]},
            style: {fill: "rgba(11, 118, 108, .11)", stroke: "rgba(11, 118, 108, .38)", lineWidth: 1},
          };
        },
      });

      series.push({
        type: "boxplot", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: boxes, silent: false, clip: true, z: 3,
        boxWidth: [Math.max(12, boxHalfW * 1.8), Math.max(14, boxHalfW * 2)],
        itemStyle: {color: "rgba(255, 255, 255, .82)", borderColor: TEAL, borderWidth: 1.4},
      });

      const jitterSpan = Math.min(22, halfWidth * 1.1);
      for (let animal = 0; animal < (data.animalNames?.length || 0); animal += 1) {
        const points = [];
        for (const {index: i, value} of animalRows[animal]) {
          points.push({
            value: [data.panel[i], value, deterministicJitter(i, data.trial[i], data.step[i], animal, jitterSpan)],
            animal: data.animalNames[animal], panel: data.panelNames[data.panel[i]],
            replicate: data.replicate[i], trial: data.trial[i], step: data.step[i],
            metric: baseTitle, unit,
          });
        }
        if (points.length) {
          series.push({
            name: data.animalNames[animal], type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
            data: points, encode: {x: 0, y: 1}, clip: true, z: 4,
            itemStyle: {color: animalColor(animal), opacity: .45},
            renderItem: (params, api) => {
              const point = api.coord([api.value(0), api.value(1)]);
              if (params.coordSys && (point[1] < params.coordSys.y || point[1] > params.coordSys.y + params.coordSys.height)) {
                return null;
              }
              return {
                type: "circle",
                shape: {cx: point[0] + api.value(2), cy: point[1], r: 2.3},
                style: {fill: animalColor(animal), opacity: .45},
              };
            },
          });
        }
      }

      const medianEntries = stats
        .map((st, panel) => (st ? {panel, ...st, panelName: data.panelNames?.[panel] || `Panel ${panel + 1}`} : null))
        .filter(Boolean);
      const medianDigits = key === "tortuosity" ? 3 : 1;
      const showMedianText = data.panelCount <= 8;
      series.push({
        type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: medianEntries.map(entry => ({value: [entry.panel, entry.median], ...entry, metric: baseTitle, unit})),
        silent: false, clip: true, z: 6,
        renderItem: (params, api) => {
          const entry = medianEntries[params.dataIndex];
          if (!entry || !params.coordSys) return null;
          const pt = api.coord([entry.panel, entry.median]);
          if (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height) return null;
          const bar = {
            type: "line",
            shape: {x1: pt[0] - boxHalfW - 2, y1: pt[1], x2: pt[0] + boxHalfW + 2, y2: pt[1]},
            style: {stroke: INK, lineWidth: 2.6, lineCap: "round"},
          };
          if (!showMedianText) return bar;
          return {
            type: "group",
            children: [
              bar,
              {
                type: "text",
                style: {
                  text: formatNumber(entry.median, medianDigits),
                  x: pt[0] + boxHalfW + 6,
                  y: pt[1],
                  fill: INK,
                  font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
                  textAlign: "left",
                  textVerticalAlign: "middle",
                  stroke: "rgba(255,255,255,0.92)",
                  lineWidth: 3,
                },
              },
            ],
          };
        },
      });
    });

    return {
      ...this.base("trial-metrics", true, {yOnly: true}),
      title: titles,
      legend: {
        type: "scroll", orient: "horizontal", left: 16, right: 148, top: 8, height: 26,
        pageButtonPosition: "end", pageIconSize: 10, pageTextStyle: {fontSize: 10, color: MUTED},
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: 10.5, color: MUTED}, itemWidth: 11, itemHeight: 11, itemGap: 12,
        tooltip: {show: true},
      },
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (params.seriesType === "boxplot" && Array.isArray(item)) {
            return `<b>${escapeHtml(params.name)}</b><br>Median: <b>${formatNumber(item[2], 2)}</b><br>IQR: ${formatNumber(item[1], 2)} – ${formatNumber(item[3], 2)}<br>Range: ${formatNumber(item[0], 2)} – ${formatNumber(item[4], 2)}`;
          }
          if (item.whiskerLo != null) {
            const u = item.unit ? ` ${escapeHtml(item.unit)}` : "";
            return `<b>${escapeHtml(item.panelName || params.name)}</b> (n = ${formatCount(item.n)})<br>Median: <b>${formatNumber(item.median, 2)}${u}</b><br>IQR: ${formatNumber(item.q1, 2)} – ${formatNumber(item.q3, 2)}${u}<br>Range: ${formatNumber(item.min, 2)} – ${formatNumber(item.max, 2)}${u}`;
          }
          const u = item.unit ? ` ${escapeHtml(item.unit)}` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>Replicate ${formatNumber(item.replicate, 0)} · trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}<br>${escapeHtml(item.metric)}: <b>${formatNumber(item.value?.[1], 2)}${u}</b>`;
        },
      },
      dataZoom,
      grid, xAxis, yAxis, series,
    };
  }
}

export class EChartsRoiRenderer extends EChartRenderer {
  constructor(host) {
    super(host);
    this.installPerGridWheelZoom();
  }
  onVisibilityMutated() { this.draw(true); }
  draw(preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.draw(preserveZoom);
  }
  setData(data, preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.setData(data, preserveZoom);
  }
  option() {
    const data = this.data;
    const zoomState = (this._yZoomState ||= []);
    const visKey = visibilityKey(this.animalVisibility, data.animalNames?.length || 0);
    const labelKey = JSON.stringify([data.panelNames, data.animalNames, visKey]);
    if (this.roiSource !== data || this.roiLabelKey !== labelKey) {
      this.roiSource = data; this.roiLabelKey = labelKey;
      this.roiCache = roiSummary(data, this.animalVisibility);
    }
    const {animals, groupStats, ranges} = this.roiCache;
    const width = Math.max(480, this.host.clientWidth);
    const height = Math.max(520, this.host.clientHeight);
    const topBand = 44;
    const cellW = width / 2;
    const cellH = (height - topBand) / 2;
    const titlesText = [
      "Fraction ever reaching", "Residence seconds / trial",
      "Time to first reach (s)", "Heading error (°)",
    ];
    const choice = (data.choice || []).reduce((total, result) => {
      for (const field of ["left", "right", "ambiguous", "neither"]) total[field] += Number(result[field]) || 0;
      return total;
    }, {left: 0, right: 0, ambiguous: 0, neither: 0});
    const firstReachNote = data.choice?.length
      ? `First: ${choice.left} left · ${choice.right} right · ${choice.ambiguous} tied · ${choice.neither} neither`
      : "Per animal · reaching trials / all trials";
    const grid = [], xAxis = [], yAxis = [], titles = [], series = [], dataZoom = [];
    this._gridRects = [];
    this._defaultYRanges = [];

    for (let index = 0; index < 4; index += 1) {
      const col = index % 2, row = Math.floor(index / 2);
      const gridRect = {
        left: col * cellW + 64,
        top: topBand + row * cellH + 46,
        width: Math.max(100, cellW - 102),
        height: Math.max(100, cellH - 86),
      };
      grid.push(gridRect);
      this._gridRects.push(gridRect);
      this._defaultYRanges.push(ranges[index]);
      const activeRange = zoomState[index]
        ? {lower: zoomState[index].lo, upper: zoomState[index].hi}
        : ranges[index];
      dataZoom.push(verticalSliderZoom(activeRange, index, gridRect));

      xAxis.push({gridIndex: index, type: "category", data: ["Left", "Right"], ...axisBase()});
      yAxis.push({
        gridIndex: index, type: "value", scale: true, ...axisBase(),
        ...(index === 0 ? {axisLabel: {...axisBase().axisLabel, formatter: value => `${formatNumber(value * 100, 0)}%`}} : {}),
        ...(index === 3 ? {axisLabel: {...axisBase().axisLabel, formatter: value => `${formatNumber(value, 0)}°`}} : {}),
      });
      titles.push({
        text: titlesText[index],
        subtext: index === 0 ? firstReachNote : rangeNote(ranges[index]),
        itemGap: 3,
        left: gridRect.left, top: topBand + row * cellH + 6,
        textStyle: {fontSize: 13, fontWeight: 680, color: INK},
        subtextStyle: {fontSize: 10, color: SUBTLE},
      });
    }

    for (let animal = 0; animal < (data.animalNames?.length || 0); animal += 1) {
      const name = data.animalNames[animal], color = animalColor(animal);
      const {pairs, time, error} = animals[animal];
      for (const i of pairs) {
        const panel = data.panelNames[data.animalPanel[i]];
        series.push({
          name, type: "line", xAxisIndex: 0, yAxisIndex: 0, clip: true, z: 4,
          data: [
            {value: ["Left", data.leftFraction[i]], animal: name, panel, metric: "Fraction ever reaching", reached: data.leftReachedCount?.[i], trials: data.animalTrials?.[i], fraction: true},
            {value: ["Right", data.rightFraction[i]], animal: name, panel, metric: "Fraction ever reaching", reached: data.rightReachedCount?.[i], trials: data.animalTrials?.[i], fraction: true},
          ], symbolSize: 6, itemStyle: {color}, lineStyle: {color, opacity: .30, width: 1.1},
        });
        series.push({
          name, type: "line", xAxisIndex: 1, yAxisIndex: 1, clip: true, z: 4,
          data: [
            {value: ["Left", data.leftResidence[i]], animal: name, panel, metric: "Residence seconds / trial"},
            {value: ["Right", data.rightResidence[i]], animal: name, panel, metric: "Residence seconds / trial"},
          ], symbolSize: 6, itemStyle: {color}, lineStyle: {color, opacity: .30, width: 1.1},
        });
      }
      if (time.length) {
        series.push({
          name, type: "custom", xAxisIndex: 2, yAxisIndex: 2, data: time, encode: {x: 0, y: 1},
          clip: true, z: 4, itemStyle: {color, opacity: .48},
          renderItem: (params, api) => {
            const pt = api.coord([api.value(0), api.value(1)]);
            if (params.coordSys && (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height)) return null;
            return {type: "circle", shape: {cx: pt[0] + api.value(2), cy: pt[1], r: 2.5}, style: {fill: color, opacity: .48}};
          },
        });
      }
      if (error.length) {
        series.push({
          name, type: "custom", xAxisIndex: 3, yAxisIndex: 3, data: error, encode: {x: 0, y: 1},
          clip: true, z: 4, itemStyle: {color, opacity: .34},
          renderItem: (params, api) => {
            const pt = api.coord([api.value(0), api.value(1)]);
            if (params.coordSys && (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height)) return null;
            return {type: "circle", shape: {cx: pt[0] + api.value(2), cy: pt[1], r: 2.1}, style: {fill: color, opacity: .34}};
          },
        });
      }
    }

    for (let index = 0; index < 4; index += 1) {
      const panelStats = groupStats[index];
      const boxHalfW = Math.max(14, Math.min(26, grid[index].width * 0.08));
      series.push({
        type: "boxplot", xAxisIndex: index, yAxisIndex: index, silent: false, clip: true, z: 2,
        boxWidth: [boxHalfW * 1.6, boxHalfW * 2],
        itemStyle: {color: "rgba(11, 118, 108, .08)", borderColor: TEAL, borderWidth: 1.3},
        data: panelStats.map(st => st.n
          ? {value: st.tukeyBox, ...st, panelName: st.side ? "Right" : "Left", isPercent: index === 0}
          : {value: [NaN, NaN, NaN, NaN, NaN], n: 0, panelName: st.side ? "Right" : "Left"}),
      });
      const validStats = panelStats.filter(st => st.n > 0);
      const formatRoiMed = val => (index === 0 ? `${formatNumber(val * 100, 1)}%`
        : (index === 3 ? `${formatNumber(val, 1)}°` : `${formatNumber(val, 2)}s`));
      series.push({
        type: "custom", xAxisIndex: index, yAxisIndex: index, silent: true, clip: true, z: 6,
        data: validStats.map(st => [st.side, st.median]),
        renderItem: (params, api) => {
          const st = validStats[params.dataIndex];
          if (!st || !params.coordSys) return null;
          const pt = api.coord([st.side, st.median]);
          if (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height) return null;
          const labelY = Math.max(
            params.coordSys.y + 8,
            Math.min(pt[1], params.coordSys.y + params.coordSys.height - 9),
          );
          return {
            type: "group",
            children: [
              {
                type: "line",
                shape: {x1: pt[0] - boxHalfW - 3, y1: pt[1], x2: pt[0] + boxHalfW + 3, y2: pt[1]},
                style: {stroke: INK, lineWidth: 2.6, lineCap: "round"},
              },
              {
                type: "text",
                style: {
                  text: `${formatRoiMed(st.median)} (n=${st.n})`,
                  x: pt[0] + boxHalfW + 7,
                  y: labelY,
                  fill: INK,
                  font: "600 10px ui-monospace, SFMono-Regular, Menlo, monospace",
                  textAlign: "left",
                  textVerticalAlign: "middle",
                  stroke: "rgba(255,255,255,0.92)",
                  lineWidth: 3,
                },
              },
            ],
          };
        },
      });
    }

    return {
      ...this.base("roi-outcomes", true, {yOnly: true}),
      title: titles,
      legend: {
        type: "scroll", left: 16, right: 148, top: 8, height: 24,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: 10.5, color: MUTED}, itemWidth: 14, itemHeight: 8, itemGap: 12,
      },
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (params.seriesType === "boxplot" || item.whiskerLo != null) {
            const fmt = v => item.isPercent ? `${formatNumber(v * 100, 1)}%` : formatNumber(v, 2);
            return `<b>${escapeHtml(item.panelName || params.name)}</b> (n = ${formatCount(item.n)})<br>Median: <b>${fmt(item.median)}</b><br>IQR: ${fmt(item.q1)} – ${fmt(item.q3)}<br>Range: ${fmt(item.min)} – ${fmt(item.max)}`;
          }
          const trial = Number.isFinite(item.trial) ? `<br>Trial ${formatNumber(item.trial, 0)}` : "";
          const sideLabel = item.sideLabel || item.value?.[0];
          const value = item.fraction ? `${formatNumber(item.value?.[1] * 100, 1)}%` : formatNumber(item.value?.[1], 2);
          const count = item.fraction && Number.isFinite(item.reached) && Number.isFinite(item.trials)
            ? `<br>${formatCount(item.reached)} / ${formatCount(item.trials)} trials · each side counted independently` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}${trial}<br>${escapeHtml(item.metric)} · ${escapeHtml(sideLabel)}: <b>${value}</b>${count}`;
        },
      },
      dataZoom,
      grid, xAxis, yAxis, series,
    };
  }
}

export class EChartsHistogramRenderer extends EChartRenderer {
  constructor(host, name = "distribution") {
    super(host);
    this.name = name;
    this.installPerGridWheelZoom();
  }
  draw(preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.draw(preserveZoom);
  }
  option() {
    const data = this.data, bars = [];
    const zoomState = (this._yZoomState ||= []);
    let maxCount = 0;
    for (let i = 0; i < data.counts.length; i += 1) {
      const c = Number(data.counts[i]) || 0;
      if (c > maxCount) maxCount = c;
      bars.push({value: [(data.edges[i] + data.edges[i + 1]) / 2, c], lo: data.edges[i], hi: data.edges[i + 1]});
    }
    const unit = this.name.includes("displacement") ? "trials" : "samples";
    const displayed = data.displayedCount ?? data.counts.reduce((sum, count) => sum + count, 0);
    const percentile = Number.isFinite(data.upperPercentile) ? data.upperPercentile * 100 : null;
    const overflow = Number(data.overflow) || 0, underflow = Number(data.underflow) || 0;
    const note = [`${formatCount(displayed)} / ${formatCount(data.finiteCount ?? displayed)} ${unit}`,
      ...(overflow ? [`${formatCount(overflow)} above ${percentile ? `P${formatNumber(percentile, 0)}` : "range"}`] : []),
      ...(underflow ? [`${formatCount(underflow)} below range`] : []),
    ].join(" · ");
    const width = Math.max(320, this.host.clientWidth);
    const height = Math.max(260, this.host.clientHeight);
    const gridRect = {left: 60, top: 44, width: Math.max(120, width - 98), height: Math.max(100, height - 102)};
    const yMax = Math.max(1, maxCount * 1.08);
    const yRange = {lower: 0, upper: yMax, dataMin: 0, dataMax: yMax, clipped: 0};
    this._gridRects = [gridRect];
    this._defaultYRanges = [yRange];
    const activeY = zoomState[0] ? {lower: zoomState[0].lo, upper: zoomState[0].hi} : yRange;
    return {
      ...this.base(this.name),
      grid: [gridRect],
      graphic: [{type: "text", left: 60, top: 12, silent: true, style: {text: `${note} · wheel/slider zooms Y`, fill: MUTED, font: "500 11px Inter, system-ui, sans-serif"}}],
      tooltip: {
        ...tooltipBase(),
        formatter: params => `${formatNumber(params.data.lo, 2)} – ${formatNumber(params.data.hi, 2)}<br><b>${formatCount(params.data.value[1])}</b> ${unit}`,
      },
      xAxis: {type: "value", min: data.edges[0], max: data.edges[data.edges.length - 1], ...axisBase()},
      yAxis: {type: "value", scale: true, ...axisBase()},
      dataZoom: [
        {type: "slider", xAxisIndex: 0, filterMode: "none", left: 60, right: 38, bottom: 10, height: 18,
          borderColor: "rgba(184, 197, 192, .55)", fillerColor: "rgba(11, 118, 108, .16)", handleStyle: {color: "#fff", borderColor: TEAL}},
        verticalSliderZoom(activeY, 0, gridRect),
      ],
      series: [{
        type: "bar", data: bars, barWidth: "94%", clip: true,
        itemStyle: {color: "rgba(36, 107, 120, .78)", borderRadius: [3, 3, 0, 0]},
        emphasis: {itemStyle: {color: TEAL}},
      }],
    };
  }
}
