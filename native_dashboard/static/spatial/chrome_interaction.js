import {
  CATEGORY_COLORS, NATIVE_PALETTE, compactPanelLabels, displayUnits,
  effectiveDevicePixelRatio, equalScaleView, formatNumber, formatPhysical,
  formatTick, niceScaleDistance, niceTicks, panelLayout, panelPane,
  sequentialColor, spatialAxisLabels, squareBounds, subplotTag,
} from "./palette_units.js";

function measureTextWidth(ctx, text, charPx = 6.2) {
  const measured = ctx.measureText?.(text)?.width;
  return Number.isFinite(measured) ? measured : String(text).length * charPx;
}

function nowClock() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function setupCanvas(canvas, width, height, scaleOverride = null) {
  const dpr = Number.isFinite(scaleOverride) && scaleOverride > 0
    ? Math.min(4, Math.max(1, scaleOverride))
    : effectiveDevicePixelRatio();
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  if (canvas.style) {
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  return dpr;
}

export function drawSequentialColorbar(ctx, pane, scale, options = {}) {
  if (!scale || !Number.isFinite(scale.lo) || !Number.isFinite(scale.hi)) return;
  const barW = 9, barH = Math.min(108, Math.max(54, pane.height * .26));
  const bx = options.x ?? (pane.right - (options.offsetX ?? 30));
  const by = options.y ?? (pane.top + (options.offsetY ?? 10));
  const mid = Number.isFinite(scale.mid) ? scale.mid : (scale.lo + scale.hi) * .5;
  const label = value => scale.integer
    ? String(Math.round(value))
    : formatNumber(value, Math.abs(scale.hi - scale.lo) >= 10 ? 0 : 1);
  const hiLabel = label(scale.hi);
  const midLabel = label(mid);
  const loLabel = label(scale.lo);
  ctx.save();
  ctx.font = "500 10px Inter, -apple-system, system-ui, sans-serif";
  ctx.fontVariantNumeric = "tabular-nums";
  if (options.backdrop) {
    const labelW = Math.max(
      measureTextWidth(ctx, hiLabel, 5.8),
      measureTextWidth(ctx, midLabel, 5.8),
      measureTextWidth(ctx, loLabel, 5.8),
    );
    const rightExtra = (options.density?.length ? (options.densityWidth ?? 12) + 4 : 0) + (scale.title ? 18 : 5);
    const cardLeft = bx - labelW - 11;
    const cardTop = by - 6;
    const cardWidth = labelW + 11 + barW + rightExtra;
    const cardHeight = barH + 12;
    ctx.fillStyle = "rgba(255, 255, 255, 0.90)";
    ctx.fillRect(cardLeft, cardTop, cardWidth, cardHeight);
    ctx.strokeStyle = "rgba(28, 42, 38, 0.14)";
    ctx.lineWidth = 1;
    ctx.strokeRect(cardLeft, cardTop, cardWidth, cardHeight);
  }
  const gradient = ctx.createLinearGradient(0, by + barH, 0, by);
  for (let step = 0; step <= 16; step += 1) {
    const stop = step / 16;
    gradient.addColorStop(stop, sequentialColor(stop));
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(bx, by, barW, barH);
  ctx.strokeStyle = "rgba(28, 42, 38, 0.34)";
  ctx.lineWidth = 1;
  ctx.strokeRect(bx, by, barW, barH);

  // Outward min / mid / max tick marks along left edge of colorbar
  ctx.strokeStyle = "#334742";
  ctx.lineWidth = 1;
  ctx.lineCap = "butt";
  for (const ty of [by, by + barH * .5, by + barH]) {
    ctx.beginPath();
    ctx.moveTo(bx, ty);
    ctx.lineTo(bx - 3.5, ty);
    ctx.stroke();
  }

  ctx.fillStyle = "#283934";
  ctx.font = "500 10px Inter, -apple-system, system-ui, sans-serif";
  ctx.fontVariantNumeric = "tabular-nums";
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(hiLabel, bx - 5.5, by - 1);
  ctx.textBaseline = "middle";
  ctx.fillText(midLabel, bx - 5.5, by + barH * .5);
  ctx.textBaseline = "bottom";
  ctx.fillText(loLabel, bx - 5.5, by + barH + 1);

  if (options.density?.length) {
    const profileX = bx + barW + 2.5, profileW = options.densityWidth ?? 12;
    ctx.beginPath();
    ctx.moveTo(profileX, by + barH);
    for (let index = 0; index < options.density.length; index += 1) {
      const y = by + barH * (1 - index / Math.max(1, options.density.length - 1));
      ctx.lineTo(profileX + profileW * options.density[index], y);
    }
    ctx.lineTo(profileX, by);
    ctx.closePath();
    ctx.fillStyle = "rgba(13, 116, 106, 0.18)";
    ctx.fill();
    ctx.strokeStyle = "rgba(13, 116, 106, 0.46)";
    ctx.lineWidth = .85;
    ctx.stroke();
  }
  if (scale.title) {
    const titleX = bx + barW + (options.density?.length ? (options.densityWidth ?? 12) + 11 : 12);
    ctx.save();
    ctx.translate(titleX, by + barH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 10.5px Inter, -apple-system, system-ui, sans-serif";
    ctx.fillStyle = "#283934";
    ctx.fillText(scale.title, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

export function panelHasBilateralTargets(data, panel) {
  if (!data?.rois?.length) return false;
  let hasLeft = false, hasRight = false;
  for (const roi of data.rois) {
    if (roi.panel !== panel) continue;
    const side = roi.side || (roi.x < -1e-6 ? "left" : (roi.x > 1e-6 ? "right" : "centre"));
    if (side === "left") hasLeft = true;
    else if (side === "right") hasRight = true;
    if (hasLeft && hasRight) return true;
  }
  return false;
}

export function drawPanelChrome(ctx, width, height, data, view, options = {}) {
  const count = Math.max(1, data?.panelCount || 1);
  const rightReserve = options.rightReserve || 0;
  const rightGutter = options.rightGutter || 0;
  const layout = panelLayout(width, height, count, data?.columns || 0, rightReserve);
  const isCleanMode = Boolean(
    options.cleanMode || options.hideTicks
    || (typeof document !== "undefined" && document.documentElement?.classList?.contains?.("clean-mode")),
  );
  const showSubplotTags = !options.suppressSubplotTags && Boolean(options.exportMode || isCleanMode) && count > 1;
  const rawPanelNames = Array.from({length: count}, (_, p) => String(data?.panelNames?.[p] || "All data"));
  const axisLabels = spatialAxisLabels(data);
  ctx.save();
  for (let panel = 0; panel < count; panel += 1) {
    ctx.save();
    ctx.font = "600 12px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const pane = panelPane(layout, panel, rightGutter);
    const {left, right, top, bottom} = pane;
    const shown = equalScaleView(view, pane);
    const xTicks = shown ? niceTicks(shown.xmin, shown.xmax, 5) : null;
    const zTicks = shown ? niceTicks(shown.zmin, shown.zmax, 5) : null;
    if (shown && options.showGrid) {
      ctx.save();
      for (const value of xTicks.values) {
        const x = left + (value - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        ctx.strokeStyle = value === 0 ? "rgba(28, 58, 52, 0.20)" : "rgba(34, 63, 57, 0.068)";
        ctx.lineWidth = value === 0 ? 1.15 : .9;
        ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      }
      for (const value of zTicks.values) {
        const y = bottom - (value - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
        ctx.strokeStyle = value === 0 ? "rgba(28, 58, 52, 0.20)" : "rgba(34, 63, 57, 0.068)";
        ctx.lineWidth = value === 0 ? 1.15 : .9;
        ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
      }
      ctx.restore();
    }
    ctx.strokeStyle = "rgba(28, 42, 38, 0.32)";
    ctx.lineWidth = 1.1;
    ctx.strokeRect(left, top, right - left, bottom - top);

    const titleY = Math.max(pane.cellTop + 5, top - 20);
    let titleX = left;
    if (showSubplotTags) {
      const tag = subplotTag(panel);
      ctx.save();
      ctx.fillStyle = "#111e1b";
      ctx.font = "700 13px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText(tag, left, titleY - .5);
      titleX = left + measureTextWidth(ctx, tag, 7.6) + 7;
      ctx.restore();
    }

    ctx.fillStyle = "#111e1b";
    ctx.font = "600 12px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const panelN = data?.panelCounts?.[panel];
    const nText = Number.isFinite(panelN) ? `n=${panelN.toLocaleString("en-US")}` : "";
    const nReserve = nText ? measureTextWidth(ctx, nText, 6.2) + 12 : 4;
    const maxTitleChars = Math.max(12, Math.floor((right - titleX - nReserve) / 6.7));
    const title = compactPanelLabels(rawPanelNames, maxTitleChars)[panel];
    ctx.fillText(title, titleX, titleY);
    if (nText) {
      const titleW = measureTextWidth(ctx, title, 6.6);
      ctx.save();
      ctx.font = "500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "#4c615b";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText(nText, titleX + titleW + 8, titleY + 1);
      ctx.restore();
    }
    if (shown && !options.hideTicks) {
      ctx.save();
      const scale = displayUnits.perData;
      // Outward 4.5px major tick marks along bottom X-axis and left Z-axis
      ctx.strokeStyle = "#334742";
      ctx.lineWidth = 1.1;
      ctx.lineCap = "butt";
      for (const value of xTicks.values) {
        const x = left + (value - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        if (x < left - .5 || x > right + .5) continue;
        ctx.beginPath(); ctx.moveTo(x, bottom); ctx.lineTo(x, bottom + 4.5); ctx.stroke();
      }
      for (const value of zTicks.values) {
        const y = bottom - (value - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
        if (y < top - .5 || y > bottom + .5) continue;
        ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left - 4.5, y); ctx.stroke();
      }

      ctx.font = "500 10.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fontVariantNumeric = "tabular-nums";
      ctx.fillStyle = "#283934";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (const value of xTicks.values) {
        const x = left + (value - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
        if (x < left - .5 || x > right + .5) continue;
        ctx.fillText(formatTick(value * scale, xTicks.step * scale), x, bottom + 10.5);
      }
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      let maxZTickWidth = 0;
      for (const value of zTicks.values) {
        const y = bottom - (value - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
        if (y < top - .5 || y > bottom + .5) continue;
        const formatted = formatTick(value * scale, zTicks.step * scale);
        maxZTickWidth = Math.max(maxZTickWidth, measureTextWidth(ctx, formatted, 6.1));
        ctx.fillText(formatted, left - 10.5, y);
      }
      if (pane.height >= 240) {
        ctx.font = "500 10.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillStyle = "#283934";
        if (pane.cellTop + layout.cellH - bottom >= 36) {
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(axisLabels.x, (left + right) * .5, bottom + 24.5);
        }
        if (left - pane.cellLeft - 10.5 - maxZTickWidth >= 13) {
          const zLabelX = Math.max(pane.cellLeft + 10, left - 10.5 - maxZTickWidth - 10);
          ctx.save();
          ctx.translate(zLabelX, (top + bottom) * .5);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(axisLabels.z, 0, 0);
          ctx.restore();
        }
      }
      ctx.restore();
    }
    if (shown && options.scaleBar) {
      ctx.save();
      const distance = niceScaleDistance(shown.xmax - shown.xmin);
      const pixels = distance / (shown.xmax - shown.xmin) * pane.width;
      const x = left + 12, y = bottom - 13;
      const scaleLabel = formatPhysical(distance, distance * displayUnits.perData >= 10 ? 0 : 1);
      ctx.lineCap = "butt";
      ctx.strokeStyle = "rgba(255, 255, 255, 0.84)";
      ctx.lineWidth = 4.2;
      ctx.beginPath(); ctx.moveTo(x - 1, y); ctx.lineTo(x + pixels + 1, y); ctx.stroke();
      ctx.strokeStyle = "#162420";
      ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + pixels, y); ctx.stroke();
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4);
      ctx.moveTo(x + pixels, y - 4); ctx.lineTo(x + pixels, y + 4);
      ctx.stroke();
      ctx.font = "600 10.5px Inter, -apple-system, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
      ctx.lineWidth = 3.2;
      ctx.strokeText?.(scaleLabel, x, y - 6);
      ctx.fillStyle = "#162420";
      ctx.fillText(scaleLabel, x, y - 6);
      ctx.restore();
    }
    ctx.restore();
  }
  ctx.restore();
  return layout;
}

/** Optional current-pose overlay. Unity yaw0 points along +Z; +90 points +X. */
export function drawCurrentPoses(ctx, width, height, data, view, options = {}) {
  if (!data?.currentPoses?.length || !view) return;
  const layout = panelLayout(width, height, data.panelCount, data.columns, options.rightReserve || 0);
  for (const pose of data.currentPoses) {
    if (![pose.x, pose.z, pose.yaw].every(Number.isFinite)) continue;
    const pane = panelPane(layout, pose.panel || 0, options.rightGutter || 0);
    const shown = equalScaleView(view, pane);
    const x = pane.left + (pose.x - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
    const y = pane.bottom - (pose.z - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
    ctx.save();
    ctx.beginPath(); ctx.rect(pane.left, pane.top, pane.width, pane.height); ctx.clip();
    ctx.translate(x, y); ctx.rotate(pose.yaw * Math.PI / 180);
    ctx.globalAlpha = pose.stale ? .35 : 1;
    ctx.fillStyle = NATIVE_PALETTE[(pose.color || 0) % CATEGORY_COLORS];
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(6, 7); ctx.lineTo(0, 3); ctx.lineTo(-6, 7); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }
}

export function drawPanelRois(ctx, width, height, data, view, visible = true, options = {}) {
  if (!visible || !data?.rois?.length || !view) return;
  const layout = panelLayout(width, height, data.panelCount, data.columns, options.rightReserve || 0);
  const rightGutter = options.rightGutter || 0;
  ctx.save();
  for (const roi of data.rois) {
    if (roi.panel < 0 || roi.panel >= data.panelCount) continue;
    const pane = panelPane(layout, roi.panel, rightGutter);
    const {left, right, top, bottom} = pane;
    const shown = equalScaleView(view, pane);
    const x = left + (roi.x - shown.xmin) / (shown.xmax - shown.xmin) * (right - left);
    const y = bottom - (roi.z - shown.zmin) / (shown.zmax - shown.zmin) * (bottom - top);
    const radius = Math.abs(roi.reach / (shown.xmax - shown.xmin) * (right - left));
    ctx.save();
    ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
    ctx.strokeStyle = roi.side === "left" ? "rgba(49,95,140,.68)" : (roi.side === "right" ? "rgba(201,91,63,.68)" : "rgba(14,124,115,.62)");
    ctx.fillStyle = roi.side === "left" ? "rgba(49,95,140,.05)" : (roi.side === "right" ? "rgba(201,91,63,.05)" : "rgba(14,124,115,.04)");
    ctx.setLineDash([4, 3]); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  ctx.setLineDash([]);
  if (data.roiCounts && !options.hideChoiceBadges) {
    ctx.save();
    ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, system-ui, sans-serif";
    ctx.textBaseline = "top";
    for (let panel = 0; panel < data.panelCount; panel += 1) {
      // Only show binary L-first / R-first choice badges when the panel has BOTH
      // a left and right target object and at least one decisive trial.
      if (!panelHasBilateralTargets(data, panel)) continue;
      const pane = panelPane(layout, panel, rightGutter);
      if (pane.width < 165) continue;
      const {left, right, top} = pane;
      const lCount = Number(data.roiCounts.left?.[panel]) || 0;
      const rCount = Number(data.roiCounts.right?.[panel]) || 0;
      const decisive = lCount + rCount;
      if (decisive <= 0) continue;
      const lPct = ` (${Math.round(lCount / decisive * 100)}%)`;
      const rPct = ` (${Math.round(rCount / decisive * 100)}%)`;
      const lText = `L-first ${lCount}${lPct}`;
      const rText = `R-first ${rCount}${rPct}`;
      const lw = ctx.measureText(lText).width + 10;
      const rw = ctx.measureText(rText).width + 10;
      ctx.fillStyle = "rgba(255, 255, 255, .90)";
      ctx.fillRect(left + 7, top + 7, lw, 17);
      ctx.fillRect(right - 7 - rw, top + 7, rw, 17);
      ctx.fillStyle = "#245582"; ctx.textAlign = "left";
      ctx.fillText(lText, left + 12, top + 10);
      ctx.fillStyle = "#a64530"; ctx.textAlign = "right";
      ctx.fillText(rText, right - 12, top + 10);
    }
    ctx.restore();
  }
  ctx.restore();
}

export function drawPanelRings(ctx, width, height, data, view, options = {}) {
  if (!data?.ringEnabled || !data?.rings?.length || !view) return;
  const layout = panelLayout(width, height, data.panelCount, data.columns, options.rightReserve || 0);
  const rightGutter = options.rightGutter || 0;
  ctx.save(); ctx.setLineDash([]); ctx.font = "700 9px Inter, system-ui, sans-serif";
  for (let panel = 0; panel < data.panelCount; panel += 1) {
    const pane = panelPane(layout, panel, rightGutter);
    const {left, right, top, bottom} = pane;
    const shown = equalScaleView(view, pane);
    ctx.save();
    ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
    for (let index = 0; index < data.rings.length; index += 1) {
      const ring = data.rings[index];
      const x = left + (ring.x - shown.xmin) / (shown.xmax - shown.xmin) * (right - left);
      const y = bottom - (ring.z - shown.zmin) / (shown.zmax - shown.zmin) * (bottom - top);
      const radius = Math.abs(ring.r / (shown.xmax - shown.xmin) * (right - left));
      ctx.strokeStyle = "rgba(24,34,31,.82)"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(24,34,31,.82)"; ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(String(index + 1), x + 5, y - 12);
    }
    ctx.restore();
  }
  ctx.restore();
}

export function drawPanelWindows(ctx, width, height, data, view, options = {}) {
  if (!data?.windows?.length || !view) return;
  const layout = panelLayout(width, height, data.panelCount, data.columns, options.rightReserve || 0);
  const rightGutter = options.rightGutter || 0;
  const colors = ["49,95,140", "201,91,63", "14,124,115", "197,139,47"];
  ctx.save(); ctx.font = "700 9px Inter, system-ui, sans-serif";
  for (let panel = 0; panel < data.panelCount; panel += 1) {
    const pane = panelPane(layout, panel, rightGutter), shown = equalScaleView(view, pane);
    ctx.save();
    ctx.beginPath(); ctx.rect(pane.left, pane.top, pane.width, pane.height); ctx.clip();
    for (let index = 0; index < data.windows.length; index += 1) {
      const window = data.windows[index], color = colors[index % colors.length];
      const left = pane.left + (window.xmin - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
      const right = pane.left + (window.xmax - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
      const top = pane.bottom - (window.zmax - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
      const bottom = pane.bottom - (window.zmin - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
      ctx.fillStyle = `rgba(${color},.035)`; ctx.strokeStyle = `rgba(${color},.58)`;
      ctx.setLineDash([5, 3]); ctx.lineWidth = 1;
      ctx.fillRect(left, top, right - left, bottom - top); ctx.strokeRect(left, top, right - left, bottom - top);
      ctx.setLineDash([]); ctx.fillStyle = `rgb(${color})`;
      ctx.textBaseline = "top"; ctx.textAlign = "left";
      ctx.fillText(String.fromCharCode(65 + index), left + 4, top + 4);
    }
    ctx.restore();
  }
  ctx.restore();
}

export function drawMirrorGuide(ctx, width, height, data, view, guide, options = {}) {
  if (!guide || !Number.isFinite(Number(guide.coordinate))) return;
  const layout = panelLayout(width, height, data?.panelCount || 1, data?.columns || 0, options.rightReserve || 0);
  const rightGutter = options.rightGutter || 0;
  ctx.save();
  ctx.strokeStyle = "rgba(191,91,60,.68)";
  ctx.fillStyle = "rgba(153,67,43,.82)";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([7, 5]);
  ctx.font = "700 8px Inter, system-ui";
  for (let panel = 0; panel < (data?.panelCount || 1); panel += 1) {
    const pane = panelPane(layout, panel, rightGutter);
    const shown = equalScaleView(view, pane);
    if (guide.axis === "z") {
      const y = pane.bottom - (guide.coordinate - shown.zmin) / (shown.zmax - shown.zmin) * pane.height;
      if (y < pane.top || y > pane.bottom) continue;
      ctx.beginPath(); ctx.moveTo(pane.left, y); ctx.lineTo(pane.right, y); ctx.stroke();
      ctx.fillText(`mirror Z ${formatNumber(guide.coordinate, 1)}`, pane.left + 5, y - 12);
    } else {
      const x = pane.left + (guide.coordinate - shown.xmin) / (shown.xmax - shown.xmin) * pane.width;
      if (x < pane.left || x > pane.right) continue;
      ctx.beginPath(); ctx.moveTo(x, pane.top); ctx.lineTo(x, pane.bottom); ctx.stroke();
      ctx.save(); ctx.translate(x + 10, pane.top + 5); ctx.rotate(Math.PI / 2);
      ctx.fillText(`mirror X ${formatNumber(guide.coordinate, 1)}`, 0, 0); ctx.restore();
    }
  }
  ctx.restore();
}

export function smoothDensity(values) {
  const radius = 4, sigma = 1.45;
  const weights = Array.from({length: radius * 2 + 1}, (_, index) =>
    Math.exp(-.5 * ((index - radius) / sigma) ** 2));
  const result = new Float64Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    let total = 0, weight = 0;
    for (let offset = -radius; offset <= radius; offset += 1) {
      const source = index + offset;
      if (source < 0 || source >= values.length) continue;
      const localWeight = weights[offset + radius];
      total += Number(values[source] || 0) * localWeight; weight += localWeight;
    }
    result[index] = weight ? total / weight : 0;
  }
  return result;
}

export function drawMarginalProfiles(ctx, pane, profile, shown) {
  const {xValues, zValues, x0, z0, xStep, zStep} = profile || {};
  if (!xValues?.length || !zValues?.length || !shown) return;
  const xMax = Math.max(1, ...xValues), zMax = Math.max(1, ...zValues);
  const topH = Math.min(38, Math.max(24, pane.height * .11));
  const rightW = Math.min(38, Math.max(24, pane.width * .075));
  const xPixel = index => pane.left + (x0 + index * xStep - shown.xmin)
    / (shown.xmax - shown.xmin) * pane.width;
  const zPixel = index => pane.bottom - (z0 + index * zStep - shown.zmin)
    / (shown.zmax - shown.zmin) * pane.height;
  ctx.save();
  ctx.beginPath(); ctx.rect(pane.left, pane.top, pane.width, pane.height); ctx.clip();
  ctx.fillStyle = "rgba(251,253,252,.90)";
  ctx.fillRect(pane.left, pane.top, pane.width, topH);
  ctx.fillRect(pane.right - rightW, pane.top, rightW, pane.height);
  ctx.strokeStyle = "rgba(26,91,80,.17)"; ctx.lineWidth = .75;
  ctx.beginPath(); ctx.moveTo(pane.left, pane.top + topH); ctx.lineTo(pane.right, pane.top + topH); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(pane.right - rightW, pane.top); ctx.lineTo(pane.right - rightW, pane.bottom); ctx.stroke();

  const topBase = pane.top + topH;
  ctx.beginPath(); ctx.moveTo(xPixel(0), topBase);
  for (let index = 0; index < xValues.length; index += 1) {
    ctx.lineTo(xPixel(index), topBase - (topH - 5) * xValues[index] / xMax);
  }
  ctx.lineTo(xPixel(xValues.length - 1), topBase); ctx.closePath();
  ctx.fillStyle = "rgba(8,124,114,.20)"; ctx.fill();
  ctx.strokeStyle = "rgba(8,105,96,.70)"; ctx.lineWidth = 1.1; ctx.stroke();

  const rightBase = pane.right - rightW;
  ctx.beginPath(); ctx.moveTo(rightBase, zPixel(0));
  for (let index = 0; index < zValues.length; index += 1) {
    ctx.lineTo(rightBase + (rightW - 5) * zValues[index] / zMax, zPixel(index));
  }
  ctx.lineTo(rightBase, zPixel(zValues.length - 1)); ctx.closePath();
  ctx.fillStyle = "rgba(8,124,114,.20)"; ctx.fill();
  ctx.strokeStyle = "rgba(8,105,96,.70)"; ctx.stroke();
  ctx.fillStyle = "rgba(38,61,55,.66)"; ctx.font = "700 7px Inter, system-ui";
  ctx.textBaseline = "top"; ctx.textAlign = "left";
  ctx.fillText("X density", pane.left + 4, pane.top + 3);
  ctx.save(); ctx.translate(pane.right - 3, pane.bottom - 4); ctx.rotate(-Math.PI / 2);
  ctx.fillText("Z density", 0, 0); ctx.restore();
  ctx.restore();
}

const GRID_MARGINAL_CACHE = new WeakMap();
export function gridMarginalProfiles(data, values) {
  const cached = GRID_MARGINAL_CACHE.get(data);
  if (cached?.values === values) return cached.profiles;
  const cells = data.nx * data.nz;
  const profiles = Array.from({length: data.panelCount}, (_, panel) => {
    const xSums = new Float64Array(data.nx), zSums = new Float64Array(data.nz);
    for (let iz = 0; iz < data.nz; iz += 1) for (let ix = 0; ix < data.nx; ix += 1) {
      const value = Number(values[panel * cells + iz * data.nx + ix]) || 0;
      xSums[ix] += value; zSums[iz] += value;
    }
    return {
      xValues: smoothDensity(xSums), zValues: smoothDensity(zSums),
      x0: data.x0 + data.bin * .5, z0: data.z0 + data.bin * .5,
      xStep: data.bin, zStep: data.bin,
    };
  });
  GRID_MARGINAL_CACHE.set(data, {values, profiles});
  return profiles;
}

export function drawGridMarginals(ctx, width, height, data, view, visible, options = {}) {
  if (!visible || !data?.nx || !data?.nz) return;
  const values = data.count || data.abundance || data.entered;
  if (!values) return;
  const layout = panelLayout(width, height, data.panelCount, data.columns, options.rightReserve || 0);
  const profiles = gridMarginalProfiles(data, values);
  for (let panel = 0; panel < data.panelCount; panel += 1) {
    const pane = panelPane(layout, panel, options.rightGutter || 0);
    const shown = equalScaleView(view, pane);
    drawMarginalProfiles(ctx, pane, profiles[panel], shown);
  }
}

export function installResize(renderer) {
  renderer._resizeObserver = new ResizeObserver(entries => {
    const rect = entries[0]?.contentRect;
    if (!rect) return;
    renderer.width = Math.max(1, rect.width);
    renderer.height = Math.max(1, rect.height);
    renderer.resize();
    renderer.draw();
  });
  renderer._resizeObserver.observe(renderer.host);
}

export function installSpatialInteraction(renderer, canvas) {
  let drag = null;
  const tooltip = document.createElement("div");
  tooltip.className = "plot-tooltip";
  tooltip.hidden = true;
  renderer.host.appendChild(tooltip);
  renderer.tooltip = tooltip;
  canvas.tabIndex = 0;
  const trash = document.createElement("div");
  trash.className = "ring-trash-target";
  trash.setAttribute("aria-hidden", "true");
  trash.textContent = "Release to delete";
  renderer.host.appendChild(trash);
  const overTrash = event => {
    const rect = trash.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };

  canvas.addEventListener("pointerdown", event => {
    if (!renderer.data || !renderer.view) return;
    renderer.cancelViewAnimation?.();
    const rect = canvas.getBoundingClientRect();
    if (renderer.isControlOverlay?.(event.clientX - rect.left, event.clientY - rect.top)) return;
    const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
    if (!point) {
      if (renderer.backgroundHandler) drag = {mode: "background", moved: false, x: event.clientX, y: event.clientY};
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    const ringHit = renderer.hitRing?.(point) || null;
    if (ringHit && renderer.ringMoveHandler) {
      const ring = renderer.data.rings[ringHit.index];
      drag = {
        mode: ringHit.mode, ringIndex: ringHit.index,
        offsetX: point.x - ring.x, offsetZ: point.z - ring.z,
        startRadius: ring.r, moved: false,
      };
      renderer.activeRing = ringHit.index;
      renderer.ringSelectHandler?.(ringHit.index);
      renderer.host.classList.add("ring-dragging");
      canvas.style.cursor = "grabbing";
    } else {
      drag = {
        mode: "pan", x: event.clientX, y: event.clientY,
        view: {...renderer.view}, panel: point.panel,
        moved: false,
      };
    }
  });
  canvas.addEventListener("pointerup", event => {
    const finished = drag;
    drag = null;
    canvas.style.cursor = "";
    renderer.host.classList.remove("ring-dragging", "ring-delete-ready");
    try { canvas.releasePointerCapture(event.pointerId); } catch (_) { /* no-op */ }
    if (finished?.mode === "ring-move" || finished?.mode === "ring-resize") {
      if (overTrash(event)) {
        renderer.ringDeleteHandler?.(finished.ringIndex);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
      if (point && finished.mode === "ring-resize") renderer.resizeRing(
        finished.ringIndex, Math.hypot(
          point.x - renderer.data.rings[finished.ringIndex].x,
          point.z - renderer.data.rings[finished.ringIndex].z,
        ), true,
      );
      else if (point) renderer.moveRing(finished.ringIndex, point.x - finished.offsetX, point.z - finished.offsetZ, true);
      return;
    }
    if (finished?.mode === "background" && !finished.moved) {
      renderer.backgroundHandler?.();
      return;
    }
    if (finished && !finished.moved && renderer.inspectHandler) {
      const rect = canvas.getBoundingClientRect();
      const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
      if (point) renderer.inspectHandler(point, renderer.view);
    }
  });
  canvas.addEventListener("pointercancel", () => {
    drag = null; canvas.style.cursor = "";
    renderer.host.classList.remove("ring-dragging", "ring-delete-ready");
  });
  canvas.addEventListener("pointermove", event => {
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      if (drag.mode === "ring-move" || drag.mode === "ring-resize") {
        renderer.host.classList.toggle("ring-delete-ready", overTrash(event));
        const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
        if (point && drag.mode === "ring-resize") renderer.resizeRing(
          drag.ringIndex,
          Math.hypot(point.x - renderer.data.rings[drag.ringIndex].x,
            point.z - renderer.data.rings[drag.ringIndex].z),
          false,
        );
        else if (point) renderer.moveRing(drag.ringIndex, point.x - drag.offsetX, point.z - drag.offsetZ, false);
        drag.moved = true;
        tooltip.hidden = true;
        return;
      }
      if (drag.mode === "background") {
        drag.moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 3;
        return;
      }
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 3) drag.moved = true;
      const pane = renderer.paneFor(drag.panel || 0);
      const shown = equalScaleView(drag.view, pane);
      const dx = (event.clientX - drag.x) / pane.width * (shown.xmax - shown.xmin);
      const dz = (event.clientY - drag.y) / pane.height * (shown.zmax - shown.zmin);
      renderer.setView({
        xmin: drag.view.xmin - dx, xmax: drag.view.xmax - dx,
        zmin: drag.view.zmin + dz, zmax: drag.view.zmax + dz,
      }, true);
      renderer.pauseAnimation?.(190);
      tooltip.hidden = true;
      return;
    }
    if (renderer.isControlOverlay?.(event.clientX - rect.left, event.clientY - rect.top)) {
      tooltip.hidden = true; canvas.style.cursor = "default"; return;
    }
    const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
    if (!point) { tooltip.hidden = true; return; }
    const hit = renderer.hitRing?.(point);
    canvas.style.cursor = hit?.mode === "ring-resize" ? "nwse-resize" : (hit ? "grab" : "");
    tooltip.hidden = false;
    tooltip.style.left = `${event.clientX - rect.left}px`;
    tooltip.style.top = `${event.clientY - rect.top}px`;
    tooltip.textContent = renderer.tooltipText?.(point)
      || `${renderer.data.panelNames?.[point.panel] || "All"} · X ${formatNumber(point.x, 1)} · Z ${formatNumber(point.z, 1)}`;
  });
  canvas.addEventListener("pointerleave", () => { if (!drag) tooltip.hidden = true; });
  canvas.addEventListener("wheel", event => {
    if (!renderer.data || !renderer.view) return;
    if (event.shiftKey) return;
    const rect = canvas.getBoundingClientRect();
    if (renderer.isControlOverlay?.(event.clientX - rect.left, event.clientY - rect.top)) return;
    const point = renderer.pixelToWorld(event.clientX - rect.left, event.clientY - rect.top);
    if (!point) return;
    event.preventDefault();
    renderer.cancelViewAnimation?.();
    const factor = Math.exp(Math.max(-700, Math.min(700, event.deltaY)) * .0011);
    const view = renderer.view;
    renderer.setView({
      xmin: point.x + (view.xmin - point.x) * factor,
      xmax: point.x + (view.xmax - point.x) * factor,
      zmin: point.z + (view.zmin - point.z) * factor,
      zmax: point.z + (view.zmax - point.z) * factor,
    }, true);
    renderer.pauseAnimation?.(190);
  }, {passive: false});
  canvas.addEventListener("dblclick", event => {
    event.preventDefault();
    renderer.resetView(true, true);
  });
  canvas.addEventListener("keydown", event => {
    if (!renderer.data?.ringEnabled || !renderer.data?.rings?.length) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      renderer.ringDeleteHandler?.(Math.max(0, renderer.activeRing || 0));
    }
  });
}

export class SpatialBase {
  constructor(host, onViewChange) {
    this.host = host;
    this.onViewChange = onViewChange;
    this.data = null;
    this.view = null;
    this.width = host.clientWidth || 800;
    this.height = host.clientHeight || 500;
    this.roisVisible = true;
    this.gridVisible = true;
    this.cleanMode = false;
    this.exportMode = false;
    this.suppressSubplotTags = false;
    this._dprOverride = null;
    this._viewAnimFrame = null;
    this._targetView = null;
    this.marginalsVisible = false;
    this.mirrorGuide = null;
  }
  rightReserve() { return 0; }
  rightGutter() { return 0; }
  layout() {
    return panelLayout(
      this.width, this.height,
      this.data?.panelCount || 1, this.data?.columns || 0,
      this.rightReserve(),
    );
  }
  paneFor(panel, layout = this.layout()) {
    return panelPane(layout, panel, this.rightGutter());
  }
  setRoisVisible(value) {
    const next = !!value;
    if (next === this.roisVisible) return;
    this.roisVisible = next;
    this.draw();
  }
  setGridVisible(value) {
    const next = !!value;
    if (next === this.gridVisible) return;
    this.gridVisible = next;
    this.draw();
  }
  setCleanMode(value) {
    const next = !!value;
    if (next === this.cleanMode) return;
    this.cleanMode = next;
    this.draw();
  }
  setMarginalsVisible(value) {
    const next = !!value;
    if (next === this.marginalsVisible) return;
    this.marginalsVisible = next;
    this.draw();
  }
  setMirrorGuide(guide) {
    this.mirrorGuide = guide && Number.isFinite(Number(guide.coordinate))
      ? {axis: guide.axis === "z" ? "z" : "x", coordinate: Number(guide.coordinate)} : null;
    if (typeof this.drawOverlay === "function") this.drawOverlay(); else this.draw();
  }
  setColumns(columns) {
    if (!this.data) return;
    this.data.columns = Number(columns) || 0;
    this.draw();
  }
  setInspectHandler(handler) { this.inspectHandler = handler; }
  setBackgroundHandler(handler) { this.backgroundHandler = handler; }
  setRingMoveHandler(handler) { this.ringMoveHandler = handler; }
  setRingDeleteHandler(handler) { this.ringDeleteHandler = handler; }
  setRingSelectHandler(handler) { this.ringSelectHandler = handler; }
  setRings(rings, enabled = true, match = "any", redraw = true) {
    if (!this.data) return;
    this.data.rings = (rings || []).map(ring => ({...ring}));
    this.data.ringEnabled = !!enabled && this.data.rings.length > 0;
    this.data.ringMatch = match;
    this.activeRing = Math.max(0, Math.min(this.data.rings.length - 1, this.activeRing || 0));
    if (redraw) this.draw();
  }
  hitRing(point) {
    if (!this.data?.ringEnabled || !this.data?.rings?.length || !this.view) return null;
    const pane = this.paneFor(point.panel);
    const shown = equalScaleView(this.view, pane);
    const tolerance = (shown.xmax - shown.xmin) / Math.max(1, pane.width) * 11;
    for (let index = this.data.rings.length - 1; index >= 0; index -= 1) {
      const ring = this.data.rings[index];
      const distance = Math.hypot(point.x - ring.x, point.z - ring.z);
      if (Math.abs(distance - ring.r) <= tolerance) return {index, mode: "ring-resize"};
      if (distance <= tolerance * 1.5) return {index, mode: "ring-move"};
    }
    return null;
  }
  moveRing(index, x, z, final = false) {
    if (!this.data?.rings?.[index] || !Number.isFinite(x) || !Number.isFinite(z)) return;
    this.data.rings[index] = {...this.data.rings[index], x, z};
    if (typeof this.drawOverlay === "function") this.drawOverlay();
    else this.draw();
    this.ringMoveHandler?.(index, x, z, final);
  }
  resizeRing(index, radius, final = false) {
    if (!this.data?.rings?.[index] || !Number.isFinite(radius)) return;
    const ring = this.data.rings[index];
    ring.r = Math.max(.01, radius);
    if (typeof this.drawOverlay === "function") this.drawOverlay();
    else this.draw();
    this.ringMoveHandler?.(index, ring.x, ring.z, final, ring.r);
  }
  _applyView(view, notify = false) {
    if (!view || !Object.values(view).every(Number.isFinite)) return;
    this.view = {...view};
    this.draw();
    if (notify && this.onViewChange) this.onViewChange({...view}, this);
  }
  cancelViewAnimation() {
    if (this._viewAnimFrame != null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(this._viewAnimFrame);
      else clearTimeout(this._viewAnimFrame);
      this._viewAnimFrame = null;
    }
    this._targetView = null;
  }
  setView(view, notify = false) {
    if (!view || !Object.values(view).every(Number.isFinite)) return;
    this.cancelViewAnimation();
    this._applyView(view, notify);
  }
  animateToView(targetView, durationMs = 140, notify = true) {
    if (!targetView || !Object.values(targetView).every(Number.isFinite)) return null;
    const goal = {
      xmin: targetView.xmin,
      xmax: targetView.xmax,
      zmin: targetView.zmin,
      zmax: targetView.zmax,
    };
    const reducedMotion = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
    const hasRaf = typeof requestAnimationFrame === "function";
    const duration = Number(durationMs);
    if (reducedMotion || !hasRaf || !this.view || !(duration > 0)) {
      this.cancelViewAnimation();
      this._applyView(goal, notify);
      return {...goal};
    }
    const start = {...this.view};
    const unchanged = Math.abs(goal.xmin - start.xmin) < 1e-9
      && Math.abs(goal.xmax - start.xmax) < 1e-9
      && Math.abs(goal.zmin - start.zmin) < 1e-9
      && Math.abs(goal.zmax - start.zmax) < 1e-9;
    if (unchanged) {
      this.cancelViewAnimation();
      this._applyView(goal, notify);
      return {...goal};
    }
    this.cancelViewAnimation();
    this._targetView = {...goal};
    const startAt = nowClock();
    this.pauseAnimation?.(duration + 60);
    const step = frameTime => {
      if (!this._targetView) return;
      const now = Number.isFinite(frameTime) && frameTime >= startAt ? frameTime : nowClock();
      const elapsed = Math.max(0, now - startAt);
      const t = Math.min(1, elapsed / duration);
      if (t >= 1) {
        this._viewAnimFrame = null;
        this._targetView = null;
        this._applyView(goal, notify);
        return;
      }
      const ease = 1 - (1 - t) ** 3;
      this._applyView({
        xmin: start.xmin + (goal.xmin - start.xmin) * ease,
        xmax: start.xmax + (goal.xmax - start.xmax) * ease,
        zmin: start.zmin + (goal.zmin - start.zmin) * ease,
        zmax: start.zmax + (goal.zmax - start.zmax) * ease,
      }, notify);
      this._viewAnimFrame = requestAnimationFrame(step);
    };
    this._viewAnimFrame = requestAnimationFrame(step);
    return {...goal};
  }
  zoomBy(factor, anchorX = 0.5, anchorZ = 0.5, animate = true) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0 || !this.view) return null;
    const base = this._targetView || this.view;
    const spanX = Math.max(1e-6, base.xmax - base.xmin);
    const spanZ = Math.max(1e-6, base.zmax - base.zmin);
    const scale = Math.min(1e7 / Math.max(spanX, spanZ), Math.max(1e-5 / Math.min(spanX, spanZ), 1 / f));
    const ax = Number.isFinite(anchorX) ? anchorX : 0.5;
    const az = Number.isFinite(anchorZ) ? anchorZ : 0.5;
    const wx = base.xmin + ax * spanX;
    const wz = base.zmin + az * spanZ;
    const target = {
      xmin: wx + (base.xmin - wx) * scale,
      xmax: wx + (base.xmax - wx) * scale,
      zmin: wz + (base.zmin - wz) * scale,
      zmax: wz + (base.zmax - wz) * scale,
    };
    if (animate) return this.animateToView(target, 140, true);
    this.setView(target, true);
    return {...target};
  }
  panByFraction(dxFrac, dzFrac, animate = true) {
    if (!this.view) return null;
    const base = this._targetView || this.view;
    const dx = (Number(dxFrac) || 0) * (base.xmax - base.xmin);
    const dz = (Number(dzFrac) || 0) * (base.zmax - base.zmin);
    const target = {
      xmin: base.xmin + dx,
      xmax: base.xmax + dx,
      zmin: base.zmin + dz,
      zmax: base.zmax + dz,
    };
    if (animate) return this.animateToView(target, 140, true);
    this.setView(target, true);
    return {...target};
  }
  resetView(notify = false, animate = true) {
    if (!this.data?.bounds) return;
    const target = squareBounds(this.data.bounds);
    if (animate) this.animateToView(target, 140, notify);
    else this.setView(target, notify);
  }
  pixelToWorld(px, py) {
    if (!this.data || !this.view) return null;
    const layout = this.layout();
    if (px >= layout.cols * layout.cellW) return null;
    const col = Math.max(0, Math.min(layout.cols - 1, Math.floor(px / layout.cellW)));
    const row = Math.max(0, Math.min(layout.rows - 1, Math.floor(py / layout.cellH)));
    const panel = row * layout.cols + col;
    if (panel >= this.data.panelCount) return null;
    const pane = this.paneFor(panel, layout);
    const shown = equalScaleView(this.view, pane);
    const u = (px - pane.left) / pane.width;
    const v = 1 - (py - pane.top) / pane.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    return {
      panel,
      x: shown.xmin + u * (shown.xmax - shown.xmin),
      z: shown.zmin + v * (shown.zmax - shown.zmin),
    };
  }
}

export class CanvasSpatialRenderer extends SpatialBase {
  constructor(host, onViewChange) {
    super(host, onViewChange);
    this.canvas = document.createElement("canvas");
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    installSpatialInteraction(this, this.canvas);
    installResize(this);
  }
  resize() { this.dpr = setupCanvas(this.canvas, this.width, this.height, this._dprOverride); }
  setData(data, preserveView = true) {
    this.data = data;
    if (!preserveView || !this.view) {
      this.cancelViewAnimation();
      this.view = squareBounds(data.bounds);
    }
    this.onDataChanged();
    this.draw();
  }
  onDataChanged() {}
  begin() {
    this.dpr = setupCanvas(this.canvas, this.width, this.height, this._dprOverride);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.fillStyle = "#ffffff";
    this.ctx.fillRect(0, 0, this.width, this.height);
    return this.data ? this.layout() : null;
  }
  pane(panel, layout) {
    return this.paneFor(panel, layout);
  }
  worldToPixel(x, z, pane) {
    const shown = equalScaleView(this.view, pane);
    return [
      pane.left + (x - shown.xmin) / (shown.xmax - shown.xmin) * pane.width,
      pane.bottom - (z - shown.zmin) / (shown.zmax - shown.zmin) * pane.height,
    ];
  }
  drawSharedOverlays() {
    const opts = {
      rightReserve: this.rightReserve(),
      rightGutter: this.rightGutter(),
    };
    drawPanelChrome(this.ctx, this.width, this.height, this.data, this.view, {
      ...opts,
      cleanMode: this.cleanMode,
      exportMode: Boolean(this.exportMode),
      suppressSubplotTags: Boolean(this.suppressSubplotTags),
      hideTicks: this.cleanMode,
      showGrid: this.gridVisible && !this.cleanMode,
      scaleBar: true,
    });
    drawPanelRois(this.ctx, this.width, this.height, this.data, this.view, this.roisVisible, opts);
    drawPanelRings(this.ctx, this.width, this.height, this.data, this.view, opts);
    drawPanelWindows(this.ctx, this.width, this.height, this.data, this.view, opts);
    drawGridMarginals(this.ctx, this.width, this.height, this.data, this.view, this.marginalsVisible, opts);
    drawMirrorGuide(this.ctx, this.width, this.height, this.data, this.view, this.mirrorGuide, opts);
  }
  snapshotDataUrl(
    exportWidth = 1200,
    exportHeight = 700,
    {exportScale = 2.5, exportMode = true, suppressSubplotTags = false} = {},
  ) {
    if (!this.data || !this.canvas) return null;
    const previousWidth = this.width, previousHeight = this.height;
    const previousDprOverride = this._dprOverride;
    const previousExportMode = this.exportMode;
    const previousSuppressTags = this.suppressSubplotTags;
    exportWidth = Math.max(320, Math.round(Number(exportWidth) || this.width || 1200));
    exportHeight = Math.max(240, Math.round(Number(exportHeight) || this.height || 700));
    const rawScale = Number.isFinite(Number(exportScale)) && Number(exportScale) > 0
      ? Number(exportScale)
      : effectiveDevicePixelRatio();
    const targetScale = Math.min(4, Math.max(1, Math.min(rawScale, 4800 / Math.max(exportWidth, exportHeight))));
    const staged = this.width !== exportWidth || this.height !== exportHeight
      || this._dprOverride !== targetScale || Boolean(this.exportMode) !== Boolean(exportMode)
      || Boolean(this.suppressSubplotTags) !== Boolean(suppressSubplotTags);
    try {
      this._dprOverride = targetScale;
      this.exportMode = Boolean(exportMode);
      this.suppressSubplotTags = Boolean(suppressSubplotTags);
      if (staged) {
        this.width = exportWidth;
        this.height = exportHeight;
        this.resize();
      }
      this.draw();
      if (!(this.canvas.width > 0 && this.canvas.height > 0)) return null;
      return this.canvas.toDataURL("image/png");
    } finally {
      this._dprOverride = previousDprOverride;
      this.exportMode = previousExportMode;
      this.suppressSubplotTags = previousSuppressTags;
      if (staged) {
        this.width = previousWidth;
        this.height = previousHeight;
        this.resize();
        this.draw();
      }
    }
  }
}
