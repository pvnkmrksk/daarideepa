import {
  NATIVE_PALETTE, NON_FLYING_COLOR_BIT, NON_FLYING_OPACITY, angleColor,
  desaturateNonFlying, displayUnits, equalScaleView, escapeHtml, formatNumber,
  formatPhysical, formatTick, niceScaleDistance, niceTicks, panelLayout,
  panelPane, sequentialColor, squareBounds,
} from "./palette_units.js";
import {panelHasBilateralTargets} from "./chrome_interaction.js";

function num(value, digits = 2) {
  return Number.isFinite(value) ? Number(value).toFixed(digits).replace(/\.0+$|(?<=\.[0-9])0+$/, "") : "0";
}

function buildPanelChromeSvg(parts, layout, panel, pane, shown, data, options) {
  const {left, right, top, bottom, width, height} = pane;
  const clipId = `pane-clip-${panel}`;
  const xTicks = niceTicks(shown.xmin, shown.xmax, 5);
  const zTicks = niceTicks(shown.zmin, shown.zmax, 5);

  if (options.showGrid && !options.cleanMode) {
    parts.push(`<g clip-path="url(#${clipId})">`);
    for (const value of xTicks.values) {
      const x = left + (value - shown.xmin) / (shown.xmax - shown.xmin) * width;
      const stroke = value === 0 ? "rgba(28,58,52,0.22)" : "rgba(34,63,57,0.08)";
      const sw = value === 0 ? 1.25 : 1;
      parts.push(`<line x1="${num(x)}" y1="${num(top)}" x2="${num(x)}" y2="${num(bottom)}" stroke="${stroke}" stroke-width="${sw}"/>`);
    }
    for (const value of zTicks.values) {
      const y = bottom - (value - shown.zmin) / (shown.zmax - shown.zmin) * height;
      const stroke = value === 0 ? "rgba(28,58,52,0.22)" : "rgba(34,63,57,0.08)";
      const sw = value === 0 ? 1.25 : 1;
      parts.push(`<line x1="${num(left)}" y1="${num(y)}" x2="${num(right)}" y2="${num(y)}" stroke="${stroke}" stroke-width="${sw}"/>`);
    }
    parts.push(`</g>`);
  }

  parts.push(`<rect x="${num(left)}" y="${num(top)}" width="${num(width)}" height="${num(height)}" fill="none" stroke="rgba(24,34,31,0.16)" stroke-width="1"/>`);

  const rawTitle = String(data?.panelNames?.[panel] || "All data");
  const panelN = data?.panelCounts?.[panel];
  const titleY = Math.max(pane.cellTop + 13, top - 8);
  const nSuffix = Number.isFinite(panelN) ? `  (n=${panelN.toLocaleString("en-US")})` : "";
  parts.push(`<text x="${num(left + 3)}" y="${num(titleY)}" fill="#162420" font-family="Inter, -apple-system, system-ui, sans-serif" font-size="11.5" font-weight="600">${escapeHtml(rawTitle)}<tspan fill="#5f746d" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10">${escapeHtml(nSuffix)}</tspan></text>`);

  if (!options.cleanMode) {
    const scale = displayUnits.perData;
    for (const value of xTicks.values) {
      const x = left + (value - shown.xmin) / (shown.xmax - shown.xmin) * width;
      parts.push(`<text x="${num(x)}" y="${num(bottom + 13)}" text-anchor="middle" fill="#7a827e" font-family="ui-monospace, SFMono-Regular, monospace" font-size="9">${escapeHtml(formatTick(value * scale, xTicks.step * scale))}</text>`);
    }
    for (const value of zTicks.values) {
      const y = bottom - (value - shown.zmin) / (shown.zmax - shown.zmin) * height;
      parts.push(`<text x="${num(left - 5)}" y="${num(y + 3)}" text-anchor="end" fill="#7a827e" font-family="ui-monospace, SFMono-Regular, monospace" font-size="9">${escapeHtml(formatTick(value * scale, zTicks.step * scale))}</text>`);
    }
  }

  // Physical scalebar
  const distance = niceScaleDistance(shown.xmax - shown.xmin);
  const pixels = distance / (shown.xmax - shown.xmin) * width;
  const sx = left + 12, sy = bottom - 14;
  parts.push(`<g stroke="rgba(28,47,43,0.85)" stroke-width="2.2"><line x1="${num(sx)}" y1="${num(sy)}" x2="${num(sx + pixels)}" y2="${num(sy)}"/><line x1="${num(sx)}" y1="${num(sy - 4)}" x2="${num(sx)}" y2="${num(sy + 4)}"/><line x1="${num(sx + pixels)}" y1="${num(sy - 4)}" x2="${num(sx + pixels)}" y2="${num(sy + 4)}"/></g>`);
  parts.push(`<text x="${num(sx)}" y="${num(sy - 6)}" fill="rgba(28,47,43,0.9)" font-family="Inter, system-ui, sans-serif" font-size="9" font-weight="700">${escapeHtml(formatPhysical(distance, distance * displayUnits.perData >= 10 ? 0 : 1))}</text>`);

  // Target rings + bilateral choice badges
  if (options.roisVisible && data?.rois?.length) {
    parts.push(`<g clip-path="url(#${clipId})">`);
    for (const roi of data.rois) {
      if (roi.panel !== panel) continue;
      const rx = left + (roi.x - shown.xmin) / (shown.xmax - shown.xmin) * width;
      const ry = bottom - (roi.z - shown.zmin) / (shown.zmax - shown.zmin) * height;
      const rr = Math.abs(roi.reach / (shown.xmax - shown.xmin) * width);
      const stroke = roi.side === "left" ? "rgba(49,95,140,0.68)" : (roi.side === "right" ? "rgba(201,91,63,0.68)" : "rgba(14,124,115,0.62)");
      const fill = roi.side === "left" ? "rgba(49,95,140,0.05)" : (roi.side === "right" ? "rgba(201,91,63,0.05)" : "rgba(14,124,115,0.04)");
      parts.push(`<circle cx="${num(rx)}" cy="${num(ry)}" r="${num(rr)}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" stroke-dasharray="4 3"/>`);
    }
    parts.push(`</g>`);
    if (data.roiCounts && panelHasBilateralTargets(data, panel) && width >= 165) {
      const lCount = Number(data.roiCounts.left?.[panel]) || 0;
      const rCount = Number(data.roiCounts.right?.[panel]) || 0;
      const decisive = lCount + rCount;
      if (decisive > 0) {
        const lText = `L-first ${lCount} (${Math.round(lCount / decisive * 100)}%)`;
        const rText = `R-first ${rCount} (${Math.round(rCount / decisive * 100)}%)`;
        parts.push(`<text x="${num(left + 10)}" y="${num(top + 18)}" fill="#245582" font-family="Inter, system-ui, sans-serif" font-size="10" font-weight="600">${escapeHtml(lText)}</text>`);
        parts.push(`<text x="${num(right - 10)}" y="${num(top + 18)}" text-anchor="end" fill="#a64530" font-family="Inter, system-ui, sans-serif" font-size="10" font-weight="600">${escapeHtml(rText)}</text>`);
      }
    }
  }

  // Curtain rings
  if (data?.ringEnabled && data?.rings?.length) {
    parts.push(`<g clip-path="url(#${clipId})">`);
    data.rings.forEach((ring, idx) => {
      const rx = left + (ring.x - shown.xmin) / (shown.xmax - shown.xmin) * width;
      const ry = bottom - (ring.z - shown.zmin) / (shown.zmax - shown.zmin) * height;
      const rr = Math.abs(ring.r / (shown.xmax - shown.xmin) * width);
      parts.push(`<circle cx="${num(rx)}" cy="${num(ry)}" r="${num(rr)}" fill="none" stroke="rgba(24,34,31,0.82)" stroke-width="1.5"/>`);
      parts.push(`<circle cx="${num(rx)}" cy="${num(ry)}" r="2.5" fill="rgba(24,34,31,0.82)"/>`);
      parts.push(`<text x="${num(rx + 5)}" y="${num(ry - 5)}" fill="rgba(24,34,31,0.82)" font-family="Inter, system-ui, sans-serif" font-size="9" font-weight="700">${idx + 1}</text>`);
    });
    parts.push(`</g>`);
  }

  // Observation windows
  if (data?.windows?.length) {
    const colors = ["49,95,140", "201,91,63", "14,124,115", "197,139,47"];
    parts.push(`<g clip-path="url(#${clipId})">`);
    data.windows.forEach((win, idx) => {
      const c = colors[idx % colors.length];
      const wx0 = left + (win.xmin - shown.xmin) / (shown.xmax - shown.xmin) * width;
      const wx1 = left + (win.xmax - shown.xmin) / (shown.xmax - shown.xmin) * width;
      const wy0 = bottom - (win.zmax - shown.zmin) / (shown.zmax - shown.zmin) * height;
      const wy1 = bottom - (win.zmin - shown.zmin) / (shown.zmax - shown.zmin) * height;
      parts.push(`<rect x="${num(Math.min(wx0, wx1))}" y="${num(Math.min(wy0, wy1))}" width="${num(Math.abs(wx1 - wx0))}" height="${num(Math.abs(wy1 - wy0))}" fill="rgba(${c},0.035)" stroke="rgba(${c},0.58)" stroke-width="1" stroke-dasharray="5 3"/>`);
    });
    parts.push(`</g>`);
  }
}

function buildTrajectoryBodySvg(parts, renderer, layout) {
  const data = renderer.data;
  if (!data?.vertices?.length || !data.links) return;
  const view = renderer.view || squareBounds(data.bounds);
  const pathsByKey = new Map();
  const timeLimit = Number.isFinite(renderer.timeLimit) ? renderer.timeLimit : 1e30;
  const fractionLimit = renderer.fraction ?? 1;
  const selectedSeg = renderer.selectedSegment ?? -1;

  for (let link = 0; link < data.links; link += 1) {
    const a = link * 2, v = link * 4;
    if ((data.samples?.[a] ?? 0) > fractionLimit) continue;
    const t0 = data.times?.[a] ?? 0, t1 = data.times?.[a + 1] ?? 0;
    if (t0 > timeLimit) continue;
    if (renderer.visibility && renderer.visibility[link] === 0) continue;
    const seg = data.segments?.[a] ?? 0;
    if (selectedSeg >= 0 && seg !== selectedSeg) continue;

    let contextPath = false, beforeRing = false;
    if (renderer.ringEnabled && renderer.ringEntries) {
      const entry = renderer.ringEntries[seg] ?? -1;
      const ringMatch = entry >= 0;
      contextPath = !ringMatch && renderer.ringContext;
      if (!ringMatch && !contextPath) continue;
      beforeRing = ringMatch && t1 < entry;
    }

    const panel = data.panels?.[a] ?? 0;
    if (panel < 0 || panel >= data.panelCount) continue;
    const pane = panelPane(layout, panel);
    const shown = equalScaleView(view, pane);

    const interp = Math.max(0, Math.min(1, (timeLimit - t0) / Math.max(1e-6, t1 - t0)));
    const wx0 = data.vertices[v], wz0 = data.vertices[v + 1];
    const wx1 = wx0 + (data.vertices[v + 2] - wx0) * interp;
    const wz1 = wz0 + (data.vertices[v + 3] - wz0) * interp;
    if ((wx0 < shown.xmin && wx1 < shown.xmin) || (wx0 > shown.xmax && wx1 > shown.xmax)
        || (wz0 < shown.zmin && wz1 < shown.zmin) || (wz0 > shown.zmax && wz1 > shown.zmax)) continue;

    const px0 = pane.left + (wx0 - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
    const py0 = pane.bottom - (wz0 - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
    const px1 = pane.left + (wx1 - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
    const py1 = pane.bottom - (wz1 - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;

    const packed = data.colors?.[a] ?? 20;
    const colorIdx = (beforeRing || contextPath) ? 20 : (packed & 63);
    const dim = renderer.dimNonFlying && (packed & NON_FLYING_COLOR_BIT) !== 0 && !beforeRing && !contextPath;
    const baseColor = NATIVE_PALETTE[colorIdx] || "#7f8985";
    const stroke = dim ? desaturateNonFlying(baseColor) : baseColor;
    const baseOpacity = (renderer.lineOpacity ?? .5) * (contextPath ? .10 : (colorIdx === 20 ? .72 : 1.0));
    const opacity = dim ? baseOpacity * NON_FLYING_OPACITY : baseOpacity;
    const key = `${panel}|${stroke}|${opacity.toFixed(3)}`;
    let bucket = pathsByKey.get(key);
    if (!bucket) { bucket = []; pathsByKey.set(key, bucket); }
    bucket.push(`M${num(px0, 1)} ${num(py0, 1)}L${num(px1, 1)} ${num(py1, 1)}`);
  }

  const lw = num(renderer.lineWidth ?? 1.1, 2);
  for (const [key, segs] of pathsByKey) {
    const [panelStr, stroke, opacity] = key.split("|");
    parts.push(`<path clip-path="url(#pane-clip-${panelStr})" d="${segs.join("")}" fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${lw}" stroke-linecap="round"/>`);
  }
}

function buildRasterBodySvg(parts, renderer, layout, rightReserve) {
  const data = renderer.data;
  if (!data?.nx || !data?.nz) return;
  const view = renderer.view || squareBounds(data.bounds);
  const {nx, nz, panelCount, x0, z0, bin} = data;
  const cells = nx * nz;
  const isTransition = Boolean(data.entered);
  const support = Math.max(1, Number(renderer.visualOptions?.minimumSupport) || 1);
  const outcome = renderer.visualOptions?.outcome === "ended" ? data.ended : data.crossed;
  const lo = renderer.valueRange?.lo ?? 0;
  const hi = renderer.valueRange?.hi ?? 1;
  const transform = value => (!isTransition && renderer.scale === "log") ? Math.log1p(Math.max(0, value)) : value;
  const scaledLo = transform(lo), scaledHi = transform(hi);

  for (let panel = 0; panel < panelCount; panel += 1) {
    const pane = panelPane(layout, panel);
    const shown = equalScaleView(view, pane);
    let totalTime = 0;
    if (!isTransition && renderer.metric === "percent") {
      for (let i = 0; i < cells; i += 1) totalTime += data.time[panel * cells + i];
    }
    parts.push(`<g clip-path="url(#pane-clip-${panel})" shape-rendering="crispEdges">`);
    for (let iz = 0; iz < nz; iz += 1) {
      const wz0 = z0 + iz * bin, wz1 = wz0 + bin;
      if (wz1 < shown.zmin || wz0 > shown.zmax) continue;
      const py0 = pane.bottom - (wz1 - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
      const py1 = pane.bottom - (wz0 - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
      for (let ix = 0; ix < nx; ix += 1) {
        const wx0 = x0 + ix * bin, wx1 = wx0 + bin;
        if (wx1 < shown.xmin || wx0 > shown.xmax) continue;
        const index = panel * cells + iz * nx + ix;
        let value = 0;
        if (isTransition) {
          if ((data.entered[index] || 0) < support) continue;
          value = renderer.visualOptions?.display === "count"
            ? outcome[index] : outcome[index] / Math.max(1, data.entered[index]);
        } else {
          value = renderer.metric === "count" ? data.count[index]
            : (renderer.metric === "percent" ? (totalTime > 0 ? data.time[index] / totalTime * 100 : 0) : data.time[index]);
        }
        if (!(value > 0)) continue;
        const norm = Math.max(0, Math.min(1, (transform(value) - scaledLo) / Math.max(1e-12, scaledHi - scaledLo)));
        const px0 = pane.left + (wx0 - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        const px1 = pane.left + (wx1 - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        parts.push(`<rect x="${num(px0)}" y="${num(py0)}" width="${num(Math.max(0.5, px1 - px0))}" height="${num(Math.max(0.5, py1 - py0))}" fill="${sequentialColor(norm)}"/>`);
      }
    }
    parts.push(`</g>`);
  }

  if (rightReserve > 0 && renderer.valueRange) {
    const pane0 = panelPane(layout, 0);
    const bx = layout.cols * layout.cellW + 18;
    const by = pane0.top + 8;
    const barW = 7, barH = Math.min(90, Math.max(48, pane0.height * .2));
    parts.push(`<defs><linearGradient id="viridis-bar" x1="0" y1="1" x2="0" y2="0">`);
    for (let s = 0; s <= 5; s += 1) {
      const stop = s / 5;
      parts.push(`<stop offset="${stop * 100}%" stop-color="${sequentialColor(stop)}"/>`);
    }
    parts.push(`</linearGradient></defs>`);
    parts.push(`<rect x="${num(bx)}" y="${num(by)}" width="${barW}" height="${num(barH)}" fill="url(#viridis-bar)" stroke="rgba(25,45,40,0.25)" stroke-width="1"/>`);
    parts.push(`<text x="${num(bx - 3)}" y="${num(by + 7)}" text-anchor="end" fill="#44514d" font-family="Inter, system-ui" font-size="8" font-weight="700">${escapeHtml(formatNumber(renderer.valueRange.hi, 1))}</text>`);
    parts.push(`<text x="${num(bx - 3)}" y="${num(by + barH)}" text-anchor="end" fill="#44514d" font-family="Inter, system-ui" font-size="8" font-weight="700">${escapeHtml(formatNumber(renderer.valueRange.lo, 1))}</text>`);
  }
}

function buildDirectionBodySvg(parts, renderer, layout) {
  const data = renderer.data;
  const abundanceValues = renderer.abundanceValues || data?.abundance;
  if (!data?.nx || !data?.nz || !abundanceValues) return;
  const view = renderer.view || squareBounds(data.bounds);
  const {nx, nz, panelCount, angle, strength, x0, z0, bin} = data;
  const cells = nx * nz;
  const colorMode = renderer.visualOptions?.colorMode || "direction";
  const variability = renderer.visualOptions?.variability ?? 1;

  for (let panel = 0; panel < panelCount; panel += 1) {
    const pane = panelPane(layout, panel);
    const shown = equalScaleView(view, pane);
    parts.push(`<g clip-path="url(#pane-clip-${panel})">`);
    parts.push(`<rect x="${num(pane.left)}" y="${num(pane.top)}" width="${num(pane.width)}" height="${num(pane.height)}" fill="#f7faf9"/>`);
    const cellPx = Math.abs(bin / (shown.xmax - shown.xmin) * pane.width);
    for (let iz = 0; iz < nz; iz += 1) {
      const z = z0 + (iz + .5) * bin;
      if (z < shown.zmin - bin || z > shown.zmax + bin) continue;
      for (let ix = 0; ix < nx; ix += 1) {
        const x = x0 + (ix + .5) * bin;
        if (x < shown.xmin - bin || x > shown.xmax + bin) continue;
        const index = panel * cells + iz * nx + ix;
        const count = abundanceValues[index];
        if (!(count > 0) || !Number.isFinite(angle[index])) continue;
        const cx = pane.left + (x - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        const cy = pane.bottom - (z - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
        const rawScale = typeof renderer._abundanceScale === "function"
          ? renderer._abundanceScale(count)
          : Math.min(1, count / Math.max(1, renderer.abundanceHi || 10));
        const abundanceScale = Math.sqrt(Math.max(0, rawScale));
        const len = cellPx * (.72 + .44 * abundanceScale) * (.35 + .65 * strength[index]);
        const sigma = Math.sqrt(Math.max(0, -2 * Math.log(Math.max(.001, Math.min(.999999, strength[index])))));
        const strands = 1 + Math.floor(abundanceScale * 2.1);
        for (let strand = 0; strand < strands; strand += 1) {
          const seed = Math.sin((index + 1) * 12.9898 + (strand + 1) * 78.233);
          const localAngle = angle[index] + seed * sigma * 18 * variability;
          const radians = localAngle * Math.PI / 180;
          const offset = (strand - (strands - 1) / 2) * Math.min(2.4, cellPx * .13);
          const dx = Math.sin(radians) * len * .5;
          const dy = -Math.cos(radians) * len * .5;
          const ox = Math.cos(radians) * offset, oy = Math.sin(radians) * offset;
          const stroke = angleColor(localAngle, .18 + .42 * abundanceScale, colorMode);
          const sw = num(.55 + .95 * abundanceScale, 2);
          parts.push(`<path d="M${num(cx - dx + ox, 1)} ${num(cy - dy + oy, 1)}Q${num(cx + ox, 1)} ${num(cy + oy, 1)} ${num(cx + dx + ox, 1)} ${num(cy + dy + oy, 1)}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`);
        }
      }
    }
    parts.push(`</g>`);
  }
}

/**
 * Export any mounted spatial renderer (`TrajectoryRenderer`, `HeatmapRenderer`,
 * `TransitionRenderer`, or `DirectionRenderer`) as a crisp standalone SVG string.
 */
export function exportSpatialSvg(renderer, state = {}) {
  const data = renderer?.data;
  if (!data) return null;
  const panelCount = Math.max(1, Number(data.panelCount) || 1);
  const columns = Number(state.columns ?? data.columns) || 0;
  const panelW = Math.max(400, Number(state.panelWidth) || 800);
  const panelH = Math.max(260, Number(state.panelHeight) || 450);
  const rightReserve = typeof renderer.rightReserve === "function" ? renderer.rightReserve() : 0;
  const layoutCols = panelLayout(panelW, panelH, panelCount, columns).cols;
  const layoutRows = Math.max(1, Math.ceil(panelCount / layoutCols));
  const width = Math.round(Number(state.width) || (layoutCols * panelW + rightReserve));
  const height = Math.round(Number(state.height) || (layoutRows * panelH));
  const layout = panelLayout(width, height, panelCount, columns, rightReserve);
  const view = renderer.view || squareBounds(data.bounds);

  const parts = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
  ];

  // Register clip paths and panel chrome first or body between background & chrome:
  for (let panel = 0; panel < panelCount; panel += 1) {
    const pane = panelPane(layout, panel);
    parts.push(`<defs><clipPath id="pane-clip-${panel}"><rect x="${num(pane.left)}" y="${num(pane.top)}" width="${num(pane.width)}" height="${num(pane.height)}"/></clipPath></defs>`);
  }

  if (data.vertices && data.links != null) {
    buildTrajectoryBodySvg(parts, renderer, layout);
  } else if (data.angle && data.strength && data.abundance) {
    buildDirectionBodySvg(parts, renderer, layout);
  } else if (data.nx && data.nz) {
    buildRasterBodySvg(parts, renderer, layout, rightReserve);
  }

  for (let panel = 0; panel < panelCount; panel += 1) {
    const pane = panelPane(layout, panel);
    const shown = equalScaleView(view, pane);
    buildPanelChromeSvg(parts, layout, panel, pane, shown, data, {
      cleanMode: Boolean(state.cleanMode ?? renderer.cleanMode),
      showGrid: Boolean(state.showGrid ?? renderer.gridVisible ?? true),
      roisVisible: Boolean(state.roisVisible ?? renderer.roisVisible ?? true),
    });
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}
