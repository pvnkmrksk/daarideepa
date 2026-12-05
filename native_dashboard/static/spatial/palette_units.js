export const PANEL_PAD_X = 0.04;
export const PANEL_PAD_Y = 0.065;
export const CATEGORY_COLORS = 16;
export const NEUTRAL_INDEX = 20;
export const SEQUENTIAL_OFFSET = 24;
export const NON_FLYING_COLOR_BIT = 64;
export const NON_FLYING_OPACITY = .72;
export const NON_FLYING_SATURATION = .12;

const CATEGORICAL = [
  "#246b78", "#c95b3f", "#71813f", "#7a5b91", "#c58b2f", "#3f7a5d",
  "#9f4e68", "#506d9a", "#a56a39", "#567c73", "#8b664d", "#5d5f91",
  "#bd7160", "#6f874f", "#7c5571", "#2c768d", "#7f8c87", "#52645e",
  "#ad806a", "#496b64", "#8d918e", "#777b78", "#c6cbc8", "#9aa19d",
];

export function sequentialColor(t) {
  const stops = [
    [0.00, [68, 1, 84]], [0.13, [71, 44, 122]], [0.25, [59, 82, 139]],
    [0.38, [44, 113, 142]], [0.50, [33, 145, 140]], [0.63, [39, 173, 129]],
    [0.75, [92, 200, 99]], [0.88, [170, 220, 50]], [1.00, [253, 231, 37]],
  ];
  t = Math.max(0, Math.min(1, t));
  let i = 1;
  while (i < stops.length && t > stops[i][0]) i += 1;
  const [aT, a] = stops[i - 1];
  const [bT, b] = stops[Math.min(i, stops.length - 1)];
  const f = bT === aT ? 0 : (t - aT) / (bT - aT);
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * f)).join(",")})`;
}

const PALETTE = Array.from({length: 64}, (_, i) => {
  if (i >= SEQUENTIAL_OFFSET) return sequentialColor((i - SEQUENTIAL_OFFSET) / 31);
  return CATEGORICAL[i % CATEGORICAL.length];
});
PALETTE[NEUTRAL_INDEX] = "#7f8985";
PALETTE[56] = "#bf5a37";
PALETTE[57] = "#087d69";
export const NATIVE_PALETTE = PALETTE;
export const SEQUENTIAL_BAR = Array.from({length: 32}, (_, index) => NATIVE_PALETTE[SEQUENTIAL_OFFSET + index]);

export function hexRgb(color) {
  if (color.startsWith("rgb")) return color.match(/[\d.]+/g).slice(0, 3).map(Number);
  const value = color.replace("#", "");
  return [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16));
}

export function desaturateNonFlying(color) {
  const [r, g, b] = hexRgb(color);
  const gray = .2126 * r + .7152 * g + .0722 * b;
  return `rgb(${[r, g, b].map(channel =>
    Math.round(gray + (channel - gray) * NON_FLYING_SATURATION)).join(",")})`;
}

export const PALETTE_FLOATS = new Float32Array(PALETTE.flatMap(color => {
  const [r, g, b] = hexRgb(color);
  return [r / 255, g / 255, b / 255, color === "#7f8985" ? .32 : .46];
}));

export function oklchRgb(angle) {
  const hue = (((angle % 360) + 360) % 360) * Math.PI / 180;
  const lightness = .59, chroma = .145;
  const a = chroma * Math.cos(hue), b = chroma * Math.sin(hue);
  const l0 = lightness + .3963377774 * a + .2158037573 * b;
  const m0 = lightness - .1055613458 * a - .0638541728 * b;
  const s0 = lightness - .0894841775 * a - 1.291485548 * b;
  const l = l0 ** 3, m = m0 ** 3, s = s0 ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.707614701 * s,
  ];
  return linear.map(value => {
    const encoded = value <= .0031308 ? 12.92 * value : 1.055 * Math.max(0, value) ** (1 / 2.4) - .055;
    return Math.round(255 * Math.max(0, Math.min(1, encoded)));
  });
}

export function angleColor(angle, alpha = 1, mode = "direction") {
  if (mode !== "direction") return `rgba(31,111,102,${alpha})`;
  const [r, g, b] = oklchRgb(angle);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;",
  })[character]);
}

export function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k`;
  if (abs > 0 && abs < .01) return value.toExponential(1);
  return value.toFixed(digits).replace(/\.0+$|(?<=\.[0-9])0+$/, "");
}

export function formatCount(value) {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString("en-US") : "—";
}

export function formatResultant(value, digits = 2) {
  return Number.isFinite(value) ? Number(value).toFixed(digits) : "—";
}

export const MAX_DEVICE_PIXEL_RATIO = 3;

export function effectiveDevicePixelRatio() {
  const raw = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  return Math.min(Math.max(1, raw || 1), MAX_DEVICE_PIXEL_RATIO);
}

/** Physical display of raw data units. Default: 1 data unit = 1 cm. */
export const displayUnits = {perData: 1, name: "cm"};

export function setDisplayUnits({perData, name} = {}) {
  const scale = Number(perData);
  displayUnits.perData = Number.isFinite(scale) && scale > 0 ? scale : 1;
  displayUnits.name = ["cm", "m", "mm", "world units", "units"].includes(name)
    ? (name === "units" ? "world units" : name) : "cm";
}

export function formatPhysical(dataValue, digits = 1) {
  const value = Number(dataValue) * displayUnits.perData;
  if (!Number.isFinite(value)) return "—";
  return `${formatNumber(value, digits)} ${displayUnits.name}`;
}

export function speedUnitLabel() {
  return `${displayUnits.name}/s`;
}

export function spatialAxisLabels(data) {
  const unit = displayUnits.name || "cm";
  const formatAxis = (raw, fallbackSymbol) => {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return `${fallbackSymbol} (${unit})`;
    return text.includes("(") ? text : `${text} (${unit})`;
  };
  const custom = data?.axisLabels;
  const isAltitude = data?.coordinateSpace === "altitude";
  const defaultX = isAltitude ? "Z" : "X";
  const defaultZ = isAltitude ? "Y" : "Z";
  if (Array.isArray(custom)) {
    return {
      x: formatAxis(custom[0], defaultX),
      z: formatAxis(custom[1], defaultZ),
    };
  }
  if (custom && typeof custom === "object") {
    return {
      x: formatAxis(custom.x, defaultX),
      z: formatAxis(custom.z ?? custom.y, defaultZ),
    };
  }
  return {
    x: `${defaultX} (${unit})`,
    z: `${defaultZ} (${unit})`,
  };
}

export function subplotTag(index) {
  const n = Math.max(0, Math.trunc(Number(index) || 0));
  if (n < 26) return String.fromCharCode(97 + n);
  return `${String.fromCharCode(97 + Math.floor(n / 26) - 1)}${String.fromCharCode(97 + (n % 26))}`;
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

export function autoColumns(count, requested = 0) {
  if (requested > 0) return Math.max(1, Math.min(4, Math.max(1, count), requested));
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  return 4;
}

export function quantile(sorted, q) {
  if (!sorted?.length) return NaN;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at), hi = Math.ceil(at), f = at - lo;
  return sorted[lo] * (1 - f) + sorted[hi] * f;
}

export function wrapDeg(angle) {
  let wrapped = ((angle + 180) % 360 + 360) % 360 - 180;
  if (wrapped <= -180) wrapped += 360;
  return wrapped;
}

export function circularAbsDiff(a, b) {
  const d = Math.abs(wrapDeg(a - b));
  return d > 180 ? 360 - d : d;
}

export function circularMedianAngle(angles, meanFallback = NaN) {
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

export function compactLetters(count, tests = [], activeMask = null) {
  const indices = [];
  for (let i = 0; i < count; i += 1) {
    if (!activeMask || activeMask[i]) indices.push(i);
  }
  if (!indices.length) return Array(count).fill("");
  const activeSet = new Set(indices);
  let columns = [new Set(indices)];
  for (const test of tests.filter(item =>
    Number(item.adjustedP) < .05 && activeSet.has(item.first) && activeSet.has(item.second))) {
    const next = [];
    for (const column of columns) {
      if (column.has(test.first) && column.has(test.second)) {
        const a = new Set(column); a.delete(test.first);
        const b = new Set(column); b.delete(test.second);
        if (a.size) next.push(a);
        if (b.size) next.push(b);
      } else {
        next.push(column);
      }
    }
    const unique = [...new Map(next.map(column => [
      [...column].sort((a, b) => a - b).join(","), column,
    ])).values()];
    columns = unique.filter((column, index, all) => !all.some((other, otherIndex) =>
      otherIndex !== index && column.size < other.size && [...column].every(value => other.has(value))));
  }
  const label = index => index < 26 ? String.fromCharCode(65 + index)
    : `${String.fromCharCode(65 + Math.floor(index / 26) - 1)}${String.fromCharCode(65 + index % 26)}`;
  return Array.from({length: count}, (_, panel) => (
    activeSet.has(panel)
      ? columns.map((column, index) => (column.has(panel) ? label(index) : "")).join("")
      : ""
  ));
}

export function significanceStars(value) {
  return value < .001 ? "***" : value < .01 ? "**" : value < .05 ? "*" : "";
}

export function panelLayout(width, height, count, requested = 0, rightReserve = 0) {
  const cols = autoColumns(count, requested);
  const rows = Math.max(1, Math.ceil(Math.max(1, count) / cols));
  const usableW = Math.max(1, width - Math.max(0, rightReserve));
  return {cols, rows, cellW: usableW / cols, cellH: height / rows, rightReserve: Math.max(0, rightReserve)};
}

export function panelPane(layout, panel, rightGutter = 0) {
  const col = panel % layout.cols;
  const row = Math.floor(panel / layout.cols);
  const cellLeft = col * layout.cellW;
  const cellTop = row * layout.cellH;
  const roomyX = layout.cellW >= 260;
  const roomyY = layout.cellH >= 300;
  const left = cellLeft + (roomyX && roomyY
    ? Math.max(56, layout.cellW * .056)
    : Math.max(40, layout.cellW * PANEL_PAD_X));
  const right = cellLeft + layout.cellW - Math.max(16 + rightGutter, layout.cellW * .026 + rightGutter);
  const top = cellTop + Math.max(28, layout.cellH * PANEL_PAD_Y * .58);
  const bottom = cellTop + layout.cellH - (roomyY
    ? Math.max(42, layout.cellH * .062)
    : Math.max(30, layout.cellH * .048));
  return {
    left, right: Math.max(left + 2, right), top, bottom: Math.max(top + 2, bottom),
    width: Math.max(2, right - left), height: Math.max(2, bottom - top),
    size: Math.max(2, Math.min(right - left, bottom - top)),
    cellLeft, cellTop,
  };
}

export function equalScaleView(view, pane) {
  if (!view) return null;
  const cx = (view.xmin + view.xmax) / 2, cz = (view.zmin + view.zmax) / 2;
  let xr = Math.max(1e-9, view.xmax - view.xmin);
  let zr = Math.max(1e-9, view.zmax - view.zmin);
  const paneAspect = Math.max(1e-9, pane.width / pane.height);
  if (xr / zr < paneAspect) xr = zr * paneAspect;
  else zr = xr / paneAspect;
  return {xmin: cx - xr / 2, xmax: cx + xr / 2, zmin: cz - zr / 2, zmax: cz + zr / 2};
}

export function niceScaleDistance(span) {
  const raw = Math.max(1e-12, span * .18);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit >= 5 ? 5 : (unit >= 2 ? 2 : 1)) * power;
}

export function niceTickStep(span, target = 5) {
  const raw = Math.max(1e-12, Math.abs(span) / Math.max(2, target));
  const power = 10 ** Math.floor(Math.log10(raw));
  const scaled = raw / power;
  const unit = scaled <= 1 ? 1 : (scaled <= 2 ? 2 : (scaled <= 5 ? 5 : 10));
  return unit * power;
}

export function niceTicks(minimum, maximum, target = 5) {
  const step = niceTickStep(maximum - minimum, target);
  const first = Math.ceil((minimum - step * 1e-9) / step) * step;
  const values = [];
  for (let value = first; value <= maximum + step * 1e-9 && values.length < 12; value += step) {
    values.push(Math.abs(value) < step * 1e-9 ? 0 : value);
  }
  return {step, values};
}

export function formatTick(value, step) {
  if (!Number.isFinite(value)) return "—";
  const digits = step >= 1 ? 0 : Math.min(3, Math.max(1, Math.ceil(-Math.log10(step))));
  return value.toFixed(digits).replace(/\.0+$|(?<=\.[0-9])0+$/, "");
}

export function circleEntryFraction(x0, z0, x1, z1, ring) {
  const rx = x0 - ring.x, rz = z0 - ring.z;
  const radius2 = ring.r * ring.r;
  if (rx * rx + rz * rz <= radius2) return 0;
  const dx = x1 - x0, dz = z1 - z0;
  const a = dx * dx + dz * dz;
  if (!(a > 0)) return null;
  const b = 2 * (rx * dx + rz * dz);
  const c = rx * rx + rz * rz - radius2;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return null;
  const root = Math.sqrt(discriminant);
  const first = (-b - root) / (2 * a), second = (-b + root) / (2 * a);
  if (first >= 0 && first <= 1) return first;
  if (second >= 0 && second <= 1) return second;
  return null;
}

export function squareBounds(bounds) {
  if (!bounds) return {xmin: -1, xmax: 1, zmin: -1, zmax: 1};
  const cx = (bounds.xmin + bounds.xmax) / 2;
  const cz = (bounds.zmin + bounds.zmax) / 2;
  const half = Math.max(bounds.xmax - bounds.xmin, bounds.zmax - bounds.zmin, 1e-6) * .54;
  return {xmin: cx - half, xmax: cx + half, zmin: cz - half, zmax: cz + half};
}
