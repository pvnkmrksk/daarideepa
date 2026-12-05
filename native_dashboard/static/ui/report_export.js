import {GROUP_SINGULAR_LABELS, escapeHtml, formatCount, formatResultantR} from "/static/ui/store.js";
import {downloadBlob} from "/static/ui/url_recipe.js";
import {compactPanelLabels} from "/static/spatial/palette_units.js";

export const DEFAULT_SPATIAL_PANEL_WIDTH = 1120;
export const DEFAULT_SPATIAL_PANEL_HEIGHT = 1040;
export const EXPORT_PIXEL_RATIO = 2.5;

export const FIGURE_STYLE_PRESETS = {
  journal: {
    key: "journal",
    label: "Journal (Default)",
    shortLabel: "Journal",
    width: 1.35,
    opacity: 0.56,
  },
  talk: {
    key: "talk",
    label: "Talk / Poster (Bold)",
    shortLabel: "Talk / Poster",
    width: 2.15,
    opacity: 0.74,
  },
  dense: {
    key: "dense",
    label: "Dense Cloud (Fine)",
    shortLabel: "Dense Cloud",
    width: 0.85,
    opacity: 0.34,
  },
};

export const FIGURE_PRESET_ORDER = ["journal", "talk", "dense"];

export function resolveFigurePresetKey(width, opacity) {
  const w = Number(width);
  const o = Number(opacity);
  if (!Number.isFinite(w) || !Number.isFinite(o)) return "journal";
  for (const key of FIGURE_PRESET_ORDER) {
    const preset = FIGURE_STYLE_PRESETS[key];
    if (Math.abs(w - preset.width) <= 0.04 && Math.abs(o - preset.opacity) <= 0.04) {
      return key;
    }
  }
  return "custom";
}

function readNum(numberValue, id, fallback) {
  if (typeof numberValue !== "function") return fallback;
  const val = Number(numberValue(id, fallback));
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Compute aspect-aware spatial export dimensions so square 1:1 arenas never
 * suffer 16:9 side-margin waste while honoring custom #fig-panel-width/height.
 */
export function talkGrid(product, numberValue, effectiveDevicePixelRatio, spatialCanvas = false) {
  const panelCount = Math.max(1, Number(product?.panelCount) || 1);
  const columns = panelCount <= 3
    ? panelCount
    : (panelCount === 4 ? 2 : (panelCount <= 9 ? 3 : 4));
  const rows = Math.max(1, Math.ceil(panelCount / columns));
  const panelW = Math.max(640, readNum(numberValue, "fig-panel-width", DEFAULT_SPATIAL_PANEL_WIDTH));
  const panelH = Math.max(360, readNum(numberValue, "fig-panel-height", DEFAULT_SPATIAL_PANEL_HEIGHT));
  const isSmartDefault = (
    Math.abs(panelW - DEFAULT_SPATIAL_PANEL_WIDTH) < 1
    && Math.abs(panelH - DEFAULT_SPATIAL_PANEL_HEIGHT) < 1
  );

  let pixelWidth;
  let pixelHeight;
  if (isSmartDefault) {
    if (panelCount === 1) {
      pixelWidth = 1240;
      pixelHeight = 1160;
    } else if (panelCount === 2) {
      pixelWidth = 2200;
      pixelHeight = 1140;
    } else if (panelCount === 3) {
      pixelWidth = 3000;
      pixelHeight = 1080;
    } else if (panelCount === 4) {
      pixelWidth = 2200;
      pixelHeight = 2120;
    } else if (columns === 3) {
      pixelWidth = 3000;
      pixelHeight = rows * 980;
    } else {
      pixelWidth = 3600;
      pixelHeight = Math.min(4600, rows * 900);
    }
  } else {
    pixelWidth = columns * panelW;
    pixelHeight = rows * panelH;
  }

  const dpr = spatialCanvas
    ? Math.max(1, typeof effectiveDevicePixelRatio === "function" ? effectiveDevicePixelRatio() : 1)
    : 1;

  return {
    panelCount,
    columns,
    rows,
    pixelWidth,
    pixelHeight,
    exportScale: EXPORT_PIXEL_RATIO,
    width: pixelWidth / dpr,
    height: pixelHeight / dpr,
  };
}

/**
 * Compute 300-DPI ECharts export geometry at pixelRatio = 2.5:
 * - 2×2 Targets & Metrics -> 2560 × 1820 (1024 × 728 CSS stage × 2.5)
 * - Single-row histograms -> 1800 × 720 (720 × 288 CSS stage × 2.5)
 * - Polar / Heading -> 2200 × 1240 (880 × 496 CSS stage × 2.5; scales taller for multi-row)
 */
export function chartExportLayout(numberValue, height = 700, product = null, visualCells = null) {
  const pixelRatio = EXPORT_PIXEL_RATIO;
  let pixelWidth;
  let pixelHeight;
  let columns = null;
  let panelCount = 1;

  if (visualCells === 4) {
    panelCount = 4;
    columns = 2;
    pixelWidth = 2560;
    pixelHeight = 1820;
  } else if (visualCells === 1) {
    panelCount = 1;
    columns = 1;
    pixelWidth = 1800;
    pixelHeight = 720;
  } else if (product) {
    panelCount = Math.max(1, Number(product.panelCount) || 1);
    columns = panelCount <= 3
      ? panelCount
      : (panelCount === 4 ? 2 : (panelCount <= 9 ? 3 : 4));
    const rows = Math.max(1, Math.ceil(panelCount / columns));
    pixelWidth = columns === 3 ? 2850 : (columns === 4 ? 3400 : 2200);
    pixelHeight = rows === 1 ? 1240 : Math.min(4600, rows * 980);
  } else {
    pixelWidth = 2200;
    pixelHeight = Math.max(720, Math.round((Number(height) || 620) * 2));
  }

  const stageWidth = Math.max(320, Math.round(pixelWidth / pixelRatio));
  const stageHeight = Math.max(240, Math.round(pixelHeight / pixelRatio));
  return {
    panelCount,
    columns,
    pixelRatio,
    pixelWidth: Math.round(stageWidth * pixelRatio),
    pixelHeight: Math.round(stageHeight * pixelRatio),
    stageWidth,
    stageHeight,
  };
}

export function snapshotSpatialRenderer(
  renderer,
  product,
  numberValue,
  effectiveDevicePixelRatio,
  {suppressSubplotTags = false} = {},
) {
  if (!renderer?.data || !product) return null;
  const layout = talkGrid(product, numberValue, effectiveDevicePixelRatio, false);
  const previousColumns = renderer.data.columns;
  const previousWidth = renderer.width;
  const previousHeight = renderer.height;
  const previousExportMode = renderer.exportMode;
  const previousSuppressTags = renderer.suppressSubplotTags;
  renderer.data.columns = layout.columns;
  renderer.exportMode = true;
  renderer.suppressSubplotTags = Boolean(suppressSubplotTags);
  try {
    if (typeof renderer.snapshotDataUrl === "function") {
      const fnSource = Function.prototype.toString.call(renderer.snapshotDataUrl);
      const honorsExportScale = Boolean(
        renderer.supportsExportScale
        || fnSource.includes("exportScale")
        || !fnSource.includes("this.gl")
      );
      const scale = honorsExportScale
        ? EXPORT_PIXEL_RATIO
        : Math.max(1, typeof effectiveDevicePixelRatio === "function" ? effectiveDevicePixelRatio() : 1);
      const stageW = Math.max(320, Math.round(layout.pixelWidth / scale));
      const stageH = Math.max(240, Math.round(layout.pixelHeight / scale));
      return renderer.snapshotDataUrl(stageW, stageH, {
        exportScale: EXPORT_PIXEL_RATIO,
        exportMode: true,
        ...(suppressSubplotTags ? {suppressSubplotTags: true} : {}),
      });
    }
    const dpr = Math.max(1, typeof effectiveDevicePixelRatio === "function" ? effectiveDevicePixelRatio() : 1);
    renderer.width = Math.max(320, Math.round(layout.pixelWidth / dpr));
    renderer.height = Math.max(240, Math.round(layout.pixelHeight / dpr));
    renderer.resize();
    renderer.draw();
    const canvases = [...renderer.host.querySelectorAll("canvas")]
      .filter(canvas => canvas.width > 0 && canvas.height > 0);
    if (!canvases.length) return null;
    const output = document.createElement("canvas");
    output.width = canvases[0].width;
    output.height = canvases[0].height;
    const context = output.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, output.width, output.height);
    context.imageSmoothingEnabled = true;
    for (const canvas of canvases) context.drawImage(canvas, 0, 0, output.width, output.height);
    return output.toDataURL("image/png");
  } finally {
    renderer.data.columns = previousColumns;
    renderer.exportMode = previousExportMode;
    renderer.suppressSubplotTags = previousSuppressTags;
    if (typeof renderer.snapshotDataUrl === "function") renderer.draw();
    else {
      renderer.width = previousWidth;
      renderer.height = previousHeight;
      renderer.resize();
      renderer.draw();
    }
  }
}

function sanitizePublicationChartOption(option) {
  if (!option || typeof option !== "object") return option;
  option.animation = false;
  option.backgroundColor = "#ffffff";
  option.toolbox = {show: false};
  if (Array.isArray(option.dataZoom)) {
    option.dataZoom = option.dataZoom.filter(dz => dz?.type !== "slider");
  }
  for (const series of option.series || []) {
    series.progressive = 0;
    series.progressiveThreshold = Infinity;
    series.animation = false;
  }
  return option;
}

export function snapshotChart(
  renderer,
  numberValue,
  effectiveDevicePixelRatio,
  height = 700,
  product = null,
  visualCells = null,
  {suppressSubplotTags = false} = {},
) {
  if (!renderer?.data || !globalThis.echarts) return null;
  const layout = chartExportLayout(numberValue, height, product, visualCells);
  const previousColumns = renderer.data.columns;
  const previousExportMode = renderer.exportMode;
  const previousCleanMode = renderer.cleanMode;
  const previousSuppressTags = renderer.suppressSubplotTags;
  if (product && layout.columns) renderer.data.columns = layout.columns;
  renderer.exportMode = true;
  renderer.cleanMode = true;
  renderer.suppressSubplotTags = Boolean(suppressSubplotTags);
  const staging = document.createElement("div");
  staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${layout.stageWidth}px;height:${layout.stageHeight}px;background:#ffffff`;
  document.body.appendChild(staging);
  const originalHost = renderer.host;
  let chart = null;
  try {
    renderer.host = staging;
    const option = sanitizePublicationChartOption(renderer.option());
    renderer.host = originalHost;
    chart = globalThis.echarts.init(staging, null, {renderer: "canvas"});
    chart.setOption(option, {notMerge: true, lazyUpdate: false});
    return chart.getDataURL({
      type: "png",
      pixelRatio: layout.pixelRatio,
      backgroundColor: "#ffffff",
    });
  } finally {
    renderer.host = originalHost;
    renderer.data.columns = previousColumns;
    renderer.exportMode = previousExportMode;
    renderer.cleanMode = previousCleanMode;
    renderer.suppressSubplotTags = previousSuppressTags;
    chart?.dispose();
    staging.remove();
  }
}

export function dataUrlToPngBlob(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) return null;
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return null;
  const meta = dataUrl.slice(5, commaIdx);
  const mime = meta.split(";")[0] || "image/png";
  const payload = dataUrl.slice(commaIdx + 1);
  let bytes;
  if (meta.includes("base64")) {
    if (typeof globalThis.atob === "function") {
      const bin = globalThis.atob(payload);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    } else if (typeof globalThis.Buffer === "function") {
      bytes = new Uint8Array(globalThis.Buffer.from(payload, "base64"));
    } else {
      return null;
    }
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  return new Blob([bytes], {type: mime});
}

/**
 * Copy a high-DPI PNG data URL directly to the system clipboard so users can
 * paste straight into Keynote, PowerPoint, BioRender, or Illustrator, falling
 * back cleanly to file download if ClipboardItem permission is unavailable.
 */
export async function writePngDataUrlToClipboard(dataUrl, fallbackFilename, env = {}) {
  const blob = dataUrlToPngBlob(dataUrl);
  if (!blob) throw new Error("Could not encode PNG figure for clipboard.");
  const nav = env.navigatorObj ?? globalThis.navigator;
  const ItemCtor = env.ClipboardItemCtor ?? globalThis.ClipboardItem;
  const downloadFn = env.downloadFn ?? downloadBlob;

  if (nav?.clipboard?.write && typeof ItemCtor === "function") {
    try {
      await nav.clipboard.write([new ItemCtor({"image/png": blob})]);
      return {mode: "clipboard", blob};
    } catch (error) {
      downloadFn(blob, fallbackFilename);
      return {mode: "download-fallback", blob, reason: error?.message || "Clipboard permission denied"};
    }
  }
  downloadFn(blob, fallbackFilename);
  return {mode: "download-fallback", blob, reason: "Clipboard image API unavailable"};
}

function loadImageElement(dataUrl) {
  return new Promise((resolve, reject) => {
    if (!dataUrl) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode quadrant snapshot"));
    img.src = dataUrl;
  });
}

/**
 * Composite all 4 spatial Overview (`compare`) quadrants into a single aspect-aware
 * 300-DPI 2×2 publication PNG plate with Nature/eLife `a`/`b`/`c`/`d` panel tags.
 */
export async function snapshotOverviewComposite(ctx) {
  const {
    products, trajectoryRenderer, heatmapRenderer, directionRenderer, polarRenderer,
    numberValue, effectiveDevicePixelRatio,
  } = ctx;
  const quadOpts = {suppressSubplotTags: true};
  const urls = [
    ["a", "Paths · Trajectory field", snapshotSpatialRenderer(trajectoryRenderer, products.trajectory, numberValue, effectiveDevicePixelRatio, quadOpts)],
    ["b", "Occupancy · Spatial density", snapshotSpatialRenderer(heatmapRenderer, products.heatmap, numberValue, effectiveDevicePixelRatio, quadOpts)],
    ["c", "Flow · Local direction field", snapshotSpatialRenderer(directionRenderer, products.direction, numberValue, effectiveDevicePixelRatio, quadOpts)],
    ["d", "Polar · Trial resultants", snapshotChart(polarRenderer, numberValue, effectiveDevicePixelRatio, 700, products.polar, null, quadOpts)],
  ];
  const loaded = await Promise.all(urls.map(async ([tag, label, url]) => [tag, label, await loadImageElement(url)]));
  const valid = loaded.filter(([, , img]) => Boolean(img));
  if (!valid.length) return null;

  const refImg = valid[0][2];
  const refAspect = Math.max(0.75, Math.min(2.8, refImg.width / Math.max(1, refImg.height)));
  const cellW = refAspect <= 1.25 ? 1400 : 1720;
  const cellH = Math.round(cellW / refAspect);
  const headerH = 52;
  const pad = 28;
  const canvas = document.createElement("canvas");
  canvas.width = cellW * 2 + pad * 3;
  canvas.height = (cellH + headerH) * 2 + pad * 3;
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);

  loaded.forEach(([tag, label, img], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + headerH + pad);
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#dce5e1";
    g.lineWidth = 2;
    g.fillRect(x, y, cellW, cellH + headerH);
    g.strokeRect(x, y, cellW, cellH + headerH);
    g.textBaseline = "middle";
    g.fillStyle = "#12201d";
    g.font = "800 28px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText(tag, x + 18, y + headerH / 2);
    g.fillStyle = "#243631";
    g.font = "650 22px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText(label, x + 46, y + headerH / 2 + 1);
    if (img) {
      const innerPad = 10;
      const availW = cellW - innerPad * 2;
      const availH = cellH - innerPad * 2;
      const scale = Math.min(availW / img.width, availH / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(img, x + (cellW - dw) / 2, y + headerH + (cellH - dh) / 2, dw, dh);
    }
  });

  return canvas.toDataURL("image/png");
}

/**
 * Composite both Diagnostics histograms (`Smoothed velocity` + `Net displacement`)
 * into one unified 2-panel `a`/`b` 300-DPI PNG plate.
 */
export async function snapshotDiagnosticsComposite(velocityHistogram, displacementHistogram, numberValue, effectiveDevicePixelRatio) {
  const velUrl = snapshotChart(velocityHistogram, numberValue, effectiveDevicePixelRatio, 430, null, 1);
  const dispUrl = snapshotChart(displacementHistogram, numberValue, effectiveDevicePixelRatio, 430, null, 1);
  if (!velUrl && !dispUrl) return null;
  if (velUrl && !dispUrl) return velUrl;
  if (!velUrl && dispUrl) return dispUrl;

  const [velImg, dispImg] = await Promise.all([loadImageElement(velUrl), loadImageElement(dispUrl)]);
  if (!velImg || !dispImg) return velUrl || dispUrl;

  const pad = 28;
  const headerH = 48;
  const cellW = Math.max(velImg.width, dispImg.width, 1800);
  const cellH = Math.max(velImg.height, dispImg.height, 720);
  const canvas = document.createElement("canvas");
  canvas.width = cellW + pad * 2;
  canvas.height = (cellH + headerH) * 2 + pad * 3;
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);

  [
    ["a", "Smoothed velocity distribution", velImg],
    ["b", "Net segment displacement distribution", dispImg],
  ].forEach(([tag, label, img], idx) => {
    const x = pad;
    const y = pad + idx * (cellH + headerH + pad);
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#dce5e1";
    g.lineWidth = 2;
    g.fillRect(x, y, cellW, cellH + headerH);
    g.strokeRect(x, y, cellW, cellH + headerH);
    g.textBaseline = "middle";
    g.fillStyle = "#12201d";
    g.font = "800 26px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText(tag, x + 18, y + headerH / 2);
    g.fillStyle = "#243631";
    g.font = "650 21px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText(label, x + 44, y + headerH / 2 + 1);
    g.drawImage(img, x + (cellW - img.width) / 2, y + headerH + (cellH - img.height) / 2);
  });

  return canvas.toDataURL("image/png");
}

function fallbackChartSvg(renderer, numberValue, effectiveDevicePixelRatio, height = 700, product = null, visualCells = null) {
  if (!renderer?.data || !globalThis.echarts) return null;
  const layout = chartExportLayout(numberValue, height, product, visualCells);
  if (typeof renderer.exportSvg === "function") {
    return renderer.exportSvg({
      width: layout.stageWidth,
      height: layout.stageHeight,
      columns: product ? layout.columns : null,
    });
  }
  const previousColumns = renderer.data.columns;
  const previousExportMode = renderer.exportMode;
  const previousCleanMode = renderer.cleanMode;
  const previousSuppressTags = renderer.suppressSubplotTags;
  if (product && layout.columns) renderer.data.columns = layout.columns;
  renderer.exportMode = true;
  renderer.cleanMode = true;
  const staging = document.createElement("div");
  staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${layout.stageWidth}px;height:${layout.stageHeight}px;background:#ffffff`;
  document.body.appendChild(staging);
  const originalHost = renderer.host;
  let chart = null;
  try {
    renderer.host = staging;
    const option = sanitizePublicationChartOption(renderer.option());
    renderer.host = originalHost;
    chart = globalThis.echarts.init(staging, null, {renderer: "svg"});
    chart.setOption(option, {notMerge: true, lazyUpdate: false});
    if (typeof chart.renderToSVGString === "function") {
      return chart.renderToSVGString();
    }
    const svgNode = staging.querySelector("svg");
    return svgNode ? new XMLSerializer().serializeToString(svgNode) : null;
  } finally {
    renderer.host = originalHost;
    renderer.data.columns = previousColumns;
    renderer.exportMode = previousExportMode;
    renderer.cleanMode = previousCleanMode;
    renderer.suppressSubplotTags = previousSuppressTags;
    chart?.dispose();
    staging.remove();
  }
}

function fallbackTrajectorySvg(renderer, product, byId, formatNumber) {
  if (!renderer?.data || !product) return null;
  const panelCount = Math.max(1, Number(product.panelCount) || 1);
  const cols = panelCount <= 3 ? panelCount : 2;
  const rows = Math.max(1, Math.ceil(panelCount / cols));
  const cellW = 560;
  const cellH = 530;
  const padL = 48;
  const padR = 24;
  const padT = 38;
  const padB = 42;
  const totalW = cols * cellW;
  const totalH = rows * cellH;
  const view = renderer.view || product.bounds || {xmin: -15, xmax: 15, zmin: -15, zmax: 15};
  const spanX = Math.max(1e-6, view.xmax - view.xmin);
  const spanZ = Math.max(1e-6, view.zmax - view.zmin);
  const plotW = cellW - padL - padR;
  const plotH = cellH - padT - padB;
  const scale = Math.min(plotW / spanX, plotH / spanZ);
  const cx = (view.xmin + view.xmax) / 2;
  const cz = (view.zmin + view.zmax) / 2;

  const verts = product.vertices;
  const panels = product.panels;
  const colors = product.colors;
  const links = Math.min(Number(product.links) || 0, 45000);
  const lineWidth = Number(byId("trajectory-width")?.value) || 1.35;
  const opacity = Number(byId("trajectory-opacity")?.value) || 0.56;
  const unitScale = Number(byId("unit-scale")?.value) || 1;
  const unitName = byId("unit-name")?.value || "cm";

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">`,
    `<rect width="${totalW}" height="${totalH}" fill="#ffffff"/>`,
  ];

  const rawPanelNames = Array.from({length: panelCount}, (_, p) => String(product.panelNames?.[p] || `Panel ${p + 1}`));
  const shortTitles = compactPanelLabels(rawPanelNames, Math.max(16, Math.floor((plotW - 56) / 6.8)));
  for (let p = 0; p < panelCount; p += 1) {
    const ox = (p % cols) * cellW + padL;
    const oy = Math.floor(p / cols) * cellH + padT;
    const tag = panelCount > 1 ? String.fromCharCode(97 + p) : "";
    const title = shortTitles[p];
    const nVal = product.panelCounts?.[p];
    if (tag) {
      parts.push(`<text x="${ox - 18}" y="${oy - 10}" font-size="14" font-weight="800" fill="#12201d">${escapeHtml(tag)}</text>`);
    }
    parts.push(`<text x="${ox}" y="${oy - 10}" font-size="13" font-weight="700" fill="#162420">${escapeHtml(title)}${Number.isFinite(nVal) ? `  (n=${nVal})` : ""}</text>`);
    parts.push(`<rect x="${ox}" y="${oy}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#8ea19b" stroke-width="1"/>`);

    // Outward 4.5px axis ticks
    for (let ti = 0; ti <= 4; ti += 1) {
      const frac = ti / 4;
      const tx = ox + frac * plotW;
      const worldX = cx + ((tx - (ox + plotW / 2)) / scale);
      parts.push(`<line x1="${tx.toFixed(1)}" y1="${oy + plotH}" x2="${tx.toFixed(1)}" y2="${(oy + plotH + 4.5).toFixed(1)}" stroke="#5c6f69" stroke-width="1"/>`);
      parts.push(`<text x="${tx.toFixed(1)}" y="${oy + plotH + 16}" text-anchor="middle" font-size="9.5" fill="#50635c">${escapeHtml(formatNumber(worldX * unitScale, 1))}</text>`);
      const ty = oy + (1 - frac) * plotH;
      const worldZ = cz + (((oy + plotH / 2) - ty) / scale);
      parts.push(`<line x1="${(ox - 4.5).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${ox}" y2="${ty.toFixed(1)}" stroke="#5c6f69" stroke-width="1"/>`);
      parts.push(`<text x="${ox - 7}" y="${(ty + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#50635c">${escapeHtml(formatNumber(worldZ * unitScale, 1))}</text>`);
    }

    const clipId = `panel-clip-${p}`;
    parts.push(`<defs><clipPath id="${clipId}"><rect x="${ox}" y="${oy}" width="${plotW}" height="${plotH}"/></clipPath></defs>`);
    parts.push(`<g clip-path="url(#${clipId})" stroke-linecap="round" stroke-width="${lineWidth.toFixed(2)}" stroke-opacity="${opacity.toFixed(2)}">`);

    if (verts && panels) {
      for (let i = 0; i < links; i += 1) {
        if (panels[i * 2] !== p) continue;
        const x0 = ox + plotW / 2 + (verts[i * 4] - cx) * scale;
        const y0 = oy + plotH / 2 - (verts[i * 4 + 1] - cz) * scale;
        const x1 = ox + plotW / 2 + (verts[i * 4 + 2] - cx) * scale;
        const y1 = oy + plotH / 2 - (verts[i * 4 + 3] - cz) * scale;
        let stroke = "#087c72";
        if (colors && colors.length >= (i * 2 + 1) * 4) {
          const r = colors[i * 8];
          const g = colors[i * 8 + 1];
          const b = colors[i * 8 + 2];
          stroke = `rgb(${r},${g},${b})`;
        }
        parts.push(`<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${stroke}"/>`);
      }
    }

    const rois = product.panelRois?.[p] || [];
    if (byId("roi-show")?.checked && Array.isArray(rois)) {
      for (const roi of rois) {
        const rx = ox + plotW / 2 + (roi.x - cx) * scale;
        const ry = oy + plotH / 2 - (roi.z - cz) * scale;
        const rr = Math.max(3, (Number(roi.r) || Number(byId("roi-reach")?.value) || 3) * scale);
        parts.push(`<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="${rr.toFixed(1)}" fill="none" stroke="#c85a32" stroke-width="1.4" stroke-dasharray="4 3"/>`);
      }
    }
    parts.push(`</g>`);
  }

  const rawBar = Math.pow(10, Math.floor(Math.log10(spanX * 0.22 || 1)));
  const barPx = rawBar * scale;
  const barX = totalW - padR - barPx;
  const barY = totalH - 10;
  parts.push(`<line x1="${barX.toFixed(1)}" y1="${barY}" x2="${(barX + barPx).toFixed(1)}" y2="${barY}" stroke="#12201d" stroke-width="2.2"/>`);
  parts.push(`<text x="${(barX + barPx / 2).toFixed(1)}" y="${barY - 5}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#12201d">${escapeHtml(`${formatNumber(rawBar * unitScale, 2)} ${unitName}`)}</text>`);
  parts.push(`</svg>`);
  return parts.join("");
}

function wrapPngInVectorChromeSvg(dataUrl, title, width = 1240, height = 1160) {
  if (!dataUrl) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="#ffffff"/>
    <image href="${dataUrl}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet"/>
  </svg>`;
}

function parseSvgAspect(rawSvg) {
  if (typeof rawSvg !== "string") return null;
  const openMatch = rawSvg.match(/<svg\b([^>]*)>/i);
  if (!openMatch) return null;
  const attrs = openMatch[1] || "";
  const vbMatch = attrs.match(/\bviewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([0-9.]+)\s+([0-9.]+)/i);
  if (vbMatch) {
    const w = Number(vbMatch[1]);
    const h = Number(vbMatch[2]);
    if (w > 0 && h > 0) return w / h;
  }
  const wMatch = attrs.match(/\bwidth=["']([0-9.]+)/i);
  const hMatch = attrs.match(/\bheight=["']([0-9.]+)/i);
  if (wMatch && hMatch && Number(hMatch[1]) > 0) return Number(wMatch[1]) / Number(hMatch[1]);
  return null;
}

/**
 * Compose four spatial Overview (`compare`) SVG strings (`Paths`, `Occupancy`,
 * `Flow`, `Polar`) into a single aspect-aware vector 2×2 `<svg>` sheet with
 * `a`/`b`/`c`/`d` panel tags and collision-free per-quadrant `id` / `url(#...)` prefixes.
 */
export function composeOverview2x2Svg(quadrants) {
  const valid = (quadrants || []).filter(([, svg]) => typeof svg === "string" && svg.includes("<svg"));
  if (!valid.length) return null;
  const rawAspect = parseSvgAspect(valid[0][1]) || 1.65;
  const clampedAspect = Math.max(0.75, Math.min(2.8, rawAspect));
  const cellW = clampedAspect <= 1.25 ? 760 : 900;
  const cellH = Math.round(cellW / clampedAspect);
  const headerH = 32;
  const pad = 20;
  const totalW = cellW * 2 + pad * 3;
  const totalH = (cellH + headerH) * 2 + pad * 3;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">`,
    `<rect width="${totalW}" height="${totalH}" fill="#ffffff"/>`,
  ];

  quadrants.forEach(([label, rawSvg], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + headerH + pad);
    const tag = String.fromCharCode(97 + idx);
    parts.push(`<rect x="${x}" y="${y}" width="${cellW}" height="${cellH + headerH}" rx="6" fill="#ffffff" stroke="#d5dfd9" stroke-width="1.2"/>`);
    parts.push(`<text x="${x + 12}" y="${y + 21}" font-size="14" font-weight="800" fill="#12201d">${escapeHtml(tag)}</text>`);
    parts.push(`<text x="${x + 28}" y="${y + 21}" font-size="13" font-weight="650" fill="#243631">${escapeHtml(label)}</text>`);
    if (!rawSvg || !rawSvg.includes("<svg")) return;
    const openMatch = rawSvg.match(/<svg\b([^>]*)>/i);
    const closeIdx = rawSvg.lastIndexOf("</svg>");
    if (!openMatch || closeIdx < 0) return;
    const attrs = openMatch[1] || "";
    const vbMatch = attrs.match(/\bviewBox=["']([^"']+)["']/i);
    const wMatch = attrs.match(/\bwidth=["']([0-9.]+)/i);
    const hMatch = attrs.match(/\bheight=["']([0-9.]+)/i);
    const vb = vbMatch ? vbMatch[1] : `0 0 ${wMatch ? wMatch[1] : cellW} ${hMatch ? hMatch[1] : cellH}`;
    let inner = rawSvg.slice(openMatch.index + openMatch[0].length, closeIdx);
    const prefix = `q${idx}-`;
    inner = inner
      .replace(/\bid=(["'])([^"']+)\1/g, (_, q, id) => `id=${q}${prefix}${id}${q}`)
      .replace(/url\((["']?)#([^)"']+)\1\)/g, (_, q, id) => `url(${q}#${prefix}${id}${q})`)
      .replace(/\b(xlink:href|href)=(["'])#([^"']+)\2/g, (_, attr, q, id) => `${attr}=${q}#${prefix}${id}${q}`);
    parts.push(`<svg x="${x + 4}" y="${y + headerH}" width="${cellW - 8}" height="${cellH - 4}" viewBox="${escapeHtml(vb)}" preserveAspectRatio="xMidYMid meet">${inner}</svg>`);
  });

  parts.push(`</svg>`);
  return parts.join("");
}

function singleSpatialSvg(view, renderer, product, ctx, {suppressSubplotTags = false} = {}) {
  const {SpatialModule, byId, numberValue, formatNumber, effectiveDevicePixelRatio} = ctx;
  if (!product) return null;
  const grid = talkGrid(product, numberValue, effectiveDevicePixelRatio, false);
  const stagePanelW = Math.max(360, Math.round(grid.pixelWidth / (grid.columns * 2)));
  const stagePanelH = Math.max(340, Math.round(grid.pixelHeight / (grid.rows * 2)));
  if (typeof SpatialModule?.exportSpatialSvg === "function") {
    return SpatialModule.exportSpatialSvg(renderer, {
      columns: grid.columns,
      panelWidth: stagePanelW,
      panelHeight: stagePanelH,
      ...(suppressSubplotTags ? {suppressSubplotTags: true} : {}),
    });
  }
  if (typeof renderer?.exportSvg === "function") return renderer.exportSvg(product);
  if (view === "trajectory") return fallbackTrajectorySvg(renderer, product, byId, formatNumber);
  const png = snapshotSpatialRenderer(renderer, product, numberValue, effectiveDevicePixelRatio, {suppressSubplotTags});
  return wrapPngInVectorChromeSvg(png, view, Math.round(grid.pixelWidth / 2), Math.round(grid.pixelHeight / 2));
}

function singleChartSvg(renderer, h, prod, cells, ctx, {suppressSubplotTags = false} = {}) {
  const {ChartsModule, numberValue, effectiveDevicePixelRatio} = ctx;
  if (!renderer?.data) return null;
  const layout = chartExportLayout(numberValue, h, prod, cells);
  if (typeof ChartsModule?.exportChartSvg === "function") {
    return ChartsModule.exportChartSvg(renderer, {
      width: layout.stageWidth,
      height: layout.stageHeight,
      columns: prod ? layout.columns : null,
      ...(suppressSubplotTags ? {suppressSubplotTags: true} : {}),
    });
  }
  return fallbackChartSvg(renderer, numberValue, effectiveDevicePixelRatio, h, prod, cells);
}

/**
 * Export crisp vector SVG of the active figure, including a 4-quadrant `2×2`
 * composite `<svg>` when `currentView === "compare"`.
 */
export function exportActiveFigureSvg(ctx) {
  const {
    currentView, products,
    trajectoryRenderer, heatmapRenderer, directionRenderer, transitionRenderer,
    polarRenderer, headingRenderer, roiRenderer, metricsRenderer, velocityHistogram,
    setStatus,
  } = ctx;

  if (currentView === "compare") {
    const quadOpts = {suppressSubplotTags: true};
    const svgText = composeOverview2x2Svg([
      ["Paths · Trajectory field", singleSpatialSvg("trajectory", trajectoryRenderer, products.trajectory, ctx, quadOpts)],
      ["Occupancy · Spatial density", singleSpatialSvg("occupancy", heatmapRenderer, products.heatmap, ctx, quadOpts)],
      ["Flow · Local direction field", singleSpatialSvg("direction", directionRenderer, products.direction, ctx, quadOpts)],
      ["Polar · Trial resultants", singleChartSvg(polarRenderer, 700, products.polar, null, ctx, quadOpts)],
    ]);
    if (!svgText) {
      setStatus("error", "SVG export failed", "Open a rendered overview before exporting SVG.");
      return;
    }
    downloadBlob(
      new Blob([svgText], {type: "image/svg+xml;charset=utf-8"}),
      `daarideepa-overview-2x2-${new Date().toISOString().slice(0, 10)}.svg`,
    );
    setStatus("ready", "2×2 Overview SVG exported", "All four linked spatial views were composited as vector SVG.");
    return;
  }

  const view = currentView;
  let svgText = null;

  if (["trajectory", "occupancy", "direction", "transitions"].includes(view)) {
    const map = {
      trajectory: [trajectoryRenderer, products.trajectory],
      occupancy: [heatmapRenderer, products.heatmap],
      direction: [directionRenderer, products.direction],
      transitions: [transitionRenderer, products.transition],
    };
    const [renderer, product] = map[view];
    if (!product) {
      setStatus("error", "SVG export unavailable", "Open a rendered plot first.");
      return;
    }
    svgText = singleSpatialSvg(view, renderer, product, ctx);
  } else {
    const chartMap = {
      polar: [polarRenderer, 700, products.polar, null],
      heading: [headingRenderer, 700, products.heading, null],
      roi: [roiRenderer, 700, null, 4],
      metrics: [metricsRenderer, 700, null, 4],
      diagnostics: [velocityHistogram, 430, null, 1],
    };
    const entry = chartMap[view];
    if (!entry) {
      setStatus("error", "SVG export unavailable", "Switch to a spatial or chart view to export an SVG figure.");
      return;
    }
    const [renderer, h, prod, cells] = entry;
    svgText = singleChartSvg(renderer, h, prod, cells, ctx);
  }

  if (!svgText) {
    setStatus("error", "SVG export failed", "Open a rendered plot before exporting SVG.");
    return;
  }
  downloadBlob(
    new Blob([svgText], {type: "image/svg+xml;charset=utf-8"}),
    `daarideepa-${view}-${new Date().toISOString().slice(0, 10)}.svg`,
  );
  setStatus("ready", "Vector SVG exported", `Downloaded crisp ${view} SVG figure for publication layout.`);
}

/**
 * Generate a publication-ready scientific caption summarizing panel split,
 * sample sizes (n trials, N animals), physical units, coordinate space, and
 * statistical inference / display conventions.
 */
export function buildScientificCaption(spec, meta) {
  const {
    splitLabel, panelSummary, visibleSegments, visibleAnimals, visibleRows,
    coordLabel, unitText, statsUnitLabel, lineWidth, lineOpacity, trialFractionPct,
    heatMetric, heatScale, angleSourceLabel, roiNullPct,
  } = meta;

  const sampleClause = `n = ${formatCount(visibleSegments)} quality-filtered trial${visibleSegments === 1 ? "" : "s"} across N = ${formatCount(visibleAnimals)} animal${visibleAnimals === 1 ? "" : "s"} (${formatCount(visibleRows)} retained samples)`;
  const frameClause = `${coordLabel} (${unitText}); panels split by ${splitLabel}${panelSummary ? ` (${panelSummary})` : ""}`;

  const detailByKind = {
    overview: `Linked 2×2 spatial synthesis (a, Paths; b, Occupancy; c, Local flow; d, Polar resultants) rendered in one synchronized coordinate frame; inferential summaries use ${statsUnitLabel} as the independent unit.`,
    paths: `Continuous trajectories rendered at line width ${lineWidth} px, opacity ${lineOpacity}${trialFractionPct < 100 ? ` (${trialFractionPct}% whole-trial visual sample; analytical denominators retain 100% of filtered segments)` : ""}.`,
    occupancy: `Origin-aligned spatial residence density (${heatMetric}, ${heatScale} scale) accumulated from row-duration-weighted positions.`,
    flow: `Cell-wise circular mean ${angleSourceLabel} and resultant vector length R; live vector streamlines below are driven directly by the exported spatial lattice.`,
    polar: `Circular resultant vectors per ${statsUnitLabel} (${angleSourceLabel}); directional non-uniformity tested via Rayleigh test with Holm-adjusted pairwise mean-angle comparisons.`,
    targets: `Bilateral first-reach binomial fractions (two-sided exact Clopper–Pearson 95% CI against H₀ = ${roiNullPct}% right), target residence, entry latency, and heading error; continuous axes cap display at p99 while inferential tests retain all observations.`,
    heading: `Signed ${angleSourceLabel} (−180° to +180°, seam-split across ±180°) over local trial time.`,
    metrics: `Exact pre-retention segment path distance, net displacement, median smoothed velocity, and 2.0 s sliding-window tortuosity per ${statsUnitLabel}; Kruskal–Wallis omnibus tests and Holm-adjusted Mann–Whitney compact letters (α = 0.05; p99 display limits, outliers retained in calculations).`,
    diagnostics: `Load-time reference distributions of smoothed velocity (a) and net segment displacement (b) across the retained source frame (p99 upper display limit; all finite segments retained in analysis).`,
    transitions: `Empirical cell-entry transition probability across the spatial split line (unique segment first entries per grid cell).`,
  };

  return `${frameClause}; ${sampleClause}. ${detailByKind[spec.kind] || ""}`.trim();
}

/**
 * Summarize active flight threshold, 1-D morphological dilate/erode debounce
 * (`gapFillMs` / `minBoutMs`), non-flying interval mode, and trial/whole-run
 * motivation stop & bout gates for the Offline HTML Report's Methods & Recipe section.
 */
export function buildFlightMethodsSummary(recipe = null, datasetHeader = null) {
  const state = recipe?.state || {};
  const hasFlightHeader = Boolean(datasetHeader?.flight?.recorded || datasetHeader?.flight?.variance);
  const hasActiveFlightCriteria = Boolean(
    state.flightOnly
    || state.flightVarianceThreshold != null
    || state.maxTrialFlightStops != null
    || state.maxRunFlightStops != null
    || state.maxBoutStops != null
    || state.maxRunStoppedTrials != null
    || state.flightSampleMode === "mask"
    || state.flightSampleMode === "full"
    || (state.flightGapFillMs != null && Number(state.flightGapFillMs) !== 250)
    || (state.flightMinBoutMs != null && Number(state.flightMinBoutMs) !== 300)
  );
  if (!hasFlightHeader && !hasActiveFlightCriteria) return "";

  const fStats = datasetHeader?.flightStats || datasetHeader?.flight || {};
  const defaultThr = Number.isFinite(Number(fStats.defaultThreshold)) && Number(fStats.defaultThreshold) > 0
    ? Number(fStats.defaultThreshold)
    : 0.01;
  const thrText = state.flightVarianceThreshold != null && Number.isFinite(Number(state.flightVarianceThreshold))
    ? `variance override > ${Number(state.flightVarianceThreshold)} rad²`
    : `auto/recorded detector (default > ${defaultThr} rad² rolling 1 s differential WBA variance)`;

  const gapFillMs = state.flightGapFillMs != null && Number.isFinite(Number(state.flightGapFillMs))
    ? Math.max(0, Number(state.flightGapFillMs))
    : 250;
  const minBoutMs = state.flightMinBoutMs != null && Number.isFinite(Number(state.flightMinBoutMs))
    ? Math.max(0, Number(state.flightMinBoutMs))
    : 300;
  const morphText = `1-D continuous-time binary morphology applies Closing (dilate → erode, gapFillMs = ${gapFillMs} ms) to bridge internal micro-dropouts, followed by Opening (erode → dilate, minBoutMs = ${minBoutMs} ms) to remove sub-bout wing twitches while preserving boundary-clamped continuous flight`;

  const sampleMode = state.flightSampleMode || "dim";
  const modeText = sampleMode === "mask"
    ? "non-flying intervals masked from retained rows with polyline breaks across stops"
    : (sampleMode === "full" ? "non-flying intervals rendered in full colour" : "non-flying intervals dimmed on trajectories");

  const gates = [];
  if (state.flightOnly) {
    gates.push(`trial flight ≥ ${state.minimumFlightPercent ?? 80}%`);
  }
  if (state.maxTrialFlightStops != null && Number.isFinite(Number(state.maxTrialFlightStops))) {
    gates.push(`stops/trial ≤ ${Math.trunc(Number(state.maxTrialFlightStops))} (requiring ≥ 1 flying bout)`);
  }
  if (state.maxRunFlightStops != null && Number.isFinite(Number(state.maxRunFlightStops))) {
    gates.push(`stops/whole run ≤ ${Math.trunc(Number(state.maxRunFlightStops))} (requiring ≥ 1 run bout)`);
  }
  if (state.maxBoutStops != null && Number.isFinite(Number(state.maxBoutStops))) {
    gates.push(`non-flying bouts/trial ≤ ${Math.trunc(Number(state.maxBoutStops))}`);
  }
  if (state.maxRunStoppedTrials != null && Number.isFinite(Number(state.maxRunStoppedTrials))) {
    gates.push(`stopped trials/run ≤ ${Math.trunc(Number(state.maxRunStoppedTrials))}`);
  }
  const gateText = gates.length ? gates.join("; ") : "none (all recorded trials retained)";

  return `Flight & motivation pipeline: ${thrText}; ${morphText}; ${modeText}. Active motivation gates: ${gateText}.`;
}

/**
 * Pure HTML builder for the self-contained Nature / eLife interactive figure
 * supplement so offline exports and automated Node tests share one verified template.
 */
export function buildOfflineReportHtml(reportData) {
  const {
    titlePattern, exportedIso, logoUrl, meta, overviewPlate, figures,
    flowSnapshot, unitScale, unitName, choiceHtml, windowsHtml, statisticsHtml,
    trialRows, animalRows, embeddedRecipeJson, analyticalTablesJson,
    hasFlight = false, flightMethodsSummary = "",
  } = reportData;

  let parsedRecipe = null;
  try {
    parsedRecipe = embeddedRecipeJson ? JSON.parse(embeddedRecipeJson) : null;
  } catch (_) {
    parsedRecipe = null;
  }
  const resolvedFlightMethods = flightMethodsSummary
    || buildFlightMethodsSummary(parsedRecipe, hasFlight ? {flight: {recorded: true}} : null);
  const tableHasFlight = Boolean(
    hasFlight
    || (Array.isArray(trialRows) && trialRows.some(r => r?.flightFraction != null && Number.isFinite(Number(r.flightFraction))))
  );

  const tocLinks = [{href: "#sec-summary", label: "Summary"}];
  if (overviewPlate) tocLinks.push({href: "#sec-overview", label: "Overview 2×2"});
  for (const fig of figures) {
    tocLinks.push({href: `#${fig.id}`, label: fig.tocLabel});
  }
  if (choiceHtml || windowsHtml || statisticsHtml) {
    tocLinks.push({href: "#sec-statistics", label: "Statistics"});
  }
  tocLinks.push({href: "#sec-trial-table", label: "Trial Table"});
  tocLinks.push({href: "#sec-methods", label: "Methods & Recipe"});

  const embeddedFlow = JSON.stringify(flowSnapshot || null).replaceAll("<", "\\u003c");
  const embeddedTableData = JSON.stringify({
    trials: trialRows || [],
    animals: animalRows || [],
    unitScale: Number(unitScale) || 1,
    unitName: unitName || "cm",
    hasFlight: tableHasFlight,
  }).replaceAll("<", "\\u003c");

  const renderFigureSection = (fig, isOverview = false) => {
    const badge = isOverview ? "Overview Plate" : `Figure ${fig.number}`;
    const captionLead = isOverview ? `Overview 2×2 | ${fig.title}.` : `Figure ${fig.number} | ${fig.title}.`;
    const flowCanvasHtml = fig.kind === "flow" && flowSnapshot
      ? `<div class="flow-live-wrap">
          <div class="flow-live-bar">
            <span><b>Interactive vector field</b> · live particle streamlines from binned circular means</span>
            <button type="button" class="report-btn" id="flow-toggle-btn">Pause animation</button>
          </div>
          <canvas id="flow-live" aria-label="Animated local direction field"></canvas>
        </div>`
      : "";
    return `<section class="figure-plate figure" id="${escapeHtml(fig.id)}">
      <div class="figure-head">
        <div class="figure-title-group">
          <span class="figure-badge">${escapeHtml(badge)}</span>
          <h2>${escapeHtml(fig.title)}</h2>
        </div>
        <div class="figure-toolbar">
          <span class="zoom-readout" data-zoom-readout>100%</span>
          <button type="button" class="report-btn" data-zoom-step="1.25" title="Zoom in">＋</button>
          <button type="button" class="report-btn" data-zoom-step="0.8" title="Zoom out">−</button>
          <button type="button" class="report-btn" data-zoom-reset>Reset Zoom</button>
          <button type="button" class="report-btn primary-outline" data-download-png data-filename="${escapeHtml(fig.filename)}">Download PNG</button>
        </div>
      </div>
      <div class="figure-stage" tabindex="0" aria-label="${escapeHtml(fig.title)} interactive stage">
        <img draggable="false" src="${fig.image}" alt="${escapeHtml(fig.title)}">
      </div>
      ${flowCanvasHtml}
      <figcaption class="figure-caption"><b>${escapeHtml(captionLead)}</b> ${escapeHtml(fig.caption)} <span class="figure-hint-inline">Drag to pan · wheel or ＋/− to zoom · double-click or Reset Zoom to fit.</span></figcaption>
    </section>`;
  };

  const statsBlocks = [
    choiceHtml ? `<div class="report-subblock"><h3>Target first-choice &amp; exact binomial inference</h3>${choiceHtml}</div>` : "",
    windowsHtml ? `<div class="report-subblock"><h3>Paired spatial observation windows</h3>${windowsHtml}</div>` : "",
    statisticsHtml ? `<div class="report-subblock"><h3>Omnibus, pairwise &amp; circular inference</h3>${statisticsHtml}</div>` : "",
  ].filter(Boolean).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>daarideepa · ${escapeHtml(titlePattern)} · Figure Supplement</title>
<style>
:root {
  color-scheme: light;
  --ink: #14231f;
  --ink-soft: #263833;
  --muted: #50635c;
  --subtle: #6d8079;
  --paper: #f8faf9;
  --panel: #ffffff;
  --surface: #f2f6f5;
  --line: #d6e1dd;
  --line-strong: #b7ccc5;
  --teal: #0a746a;
  --teal-dark: #075850;
  --teal-soft: #e6f4f1;
  --teal-border: #9dc8bf;
  --blue: #2e6794;
  --accent: #d45b3e;
  --font-sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", ui-sans-serif, sans-serif;
  --font-serif: Charter, Georgia, "Iowan Old Style", "Times New Roman", serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.report-nav {
  position: sticky;
  top: 0;
  z-index: 40;
  background: rgba(248, 250, 249, 0.94);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--line);
}
.report-nav-inner {
  max-width: 1520px;
  margin: 0 auto;
  padding: 8px 24px;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.report-nav-inner::-webkit-scrollbar { display: none; }
.report-nav a {
  flex: 0 0 auto;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid transparent;
  color: var(--muted);
  text-decoration: none;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.report-nav a:hover {
  color: var(--ink);
  background: #eaf1ef;
}
.report-nav a.is-active {
  color: var(--teal-dark);
  background: var(--teal-soft);
  border-color: var(--teal-border);
}
.report-main {
  max-width: 1520px;
  margin: 0 auto;
  padding: 24px 24px 56px;
}
.report-masthead {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 26px 28px;
  box-shadow: 0 4px 18px rgba(16, 38, 33, 0.045);
}
.masthead-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}
.masthead-brand {
  display: flex;
  align-items: center;
  gap: 14px;
}
.masthead-brand img {
  width: 46px;
  height: 46px;
  border-radius: 10px;
  object-fit: contain;
}
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.11em;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--teal);
}
h1, h2, h3 {
  font-family: var(--font-serif);
  color: var(--ink);
  letter-spacing: -0.015em;
}
.masthead-brand h1 {
  margin: 2px 0 0;
  font-size: 26px;
  font-weight: 600;
  line-height: 1.2;
}
.masthead-source {
  margin: 10px 0 0;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--muted);
  word-break: break-all;
}
.kpi-strip {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid #e6eeec;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: 10px;
}
.kpi-cell {
  padding: 10px 13px;
  border: 1px solid #e2ebe8;
  border-radius: 10px;
  background: var(--surface);
}
.kpi-cell span {
  display: block;
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 700;
  color: var(--subtle);
}
.kpi-cell b {
  display: block;
  margin-top: 2px;
  font-size: 17px;
  font-weight: 700;
  color: var(--ink);
}
.kpi-cell small {
  display: block;
  margin-top: 1px;
  font-size: 11px;
  color: var(--muted);
}
.figure-plate {
  margin: 24px 0;
  padding: 20px 22px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 15px;
  box-shadow: 0 4px 18px rgba(16, 38, 33, 0.045);
  scroll-margin-top: 62px;
}
.figure-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 12px;
}
.figure-title-group {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}
.figure-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--teal-soft);
  border: 1px solid var(--teal-border);
  color: var(--teal-dark);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.figure-head h2 {
  margin: 0;
  font-size: 21px;
  font-weight: 600;
}
.figure-toolbar {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.zoom-readout {
  min-width: 44px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--subtle);
  margin-right: 2px;
}
.report-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 29px;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  color: var(--ink-soft);
  font-family: var(--font-sans);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.report-btn:hover {
  border-color: var(--line-strong);
  background: var(--surface);
  color: var(--ink);
}
.report-btn.active,
.report-btn.primary-outline {
  color: var(--teal-dark);
  background: var(--teal-soft);
  border-color: var(--teal-border);
}
.report-btn.primary-outline:hover {
  background: #dcefeb;
}
.figure-stage {
  position: relative;
  overflow: hidden;
  min-height: 240px;
  border: 1px solid #e1eae7;
  border-radius: 10px;
  background: #ffffff;
  cursor: grab;
  touch-action: none;
}
.figure-stage:active { cursor: grabbing; }
.figure-stage img {
  display: block;
  width: 100%;
  height: auto;
  transform-origin: 0 0;
  will-change: transform;
  user-select: none;
}
.figure-caption {
  margin: 12px 2px 0;
  padding-top: 10px;
  border-top: 1px solid #edf2f0;
  color: var(--ink-soft);
  font-size: 12.5px;
  line-height: 1.6;
}
.figure-caption b {
  color: var(--ink);
  font-weight: 700;
}
.figure-hint-inline {
  color: var(--subtle);
  font-size: 11.5px;
}
.flow-live-wrap {
  margin-top: 12px;
  border: 1px solid #e1eae7;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
}
.flow-live-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  background: var(--surface);
  border-bottom: 1px solid #e1eae7;
  font-size: 11.5px;
  color: var(--muted);
}
#flow-live {
  display: block;
  width: 100%;
  height: auto;
  background: #ffffff;
}
.report-subblock {
  margin-top: 16px;
}
.report-subblock:first-of-type { margin-top: 6px; }
.report-subblock > h3 {
  margin: 0 0 10px;
  font-size: 16.5px;
  font-weight: 600;
}
.choice-summary-grid,
.choice-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  gap: 12px;
}
.choice-counts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 10px 0;
}
.choice-count {
  padding: 10px 12px;
  border: 1px solid #dfe9e5;
  border-radius: 9px;
  background: var(--surface);
}
.choice-count b {
  display: block;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.15;
}
.choice-count span {
  display: block;
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}
.choice-count[data-side="left"] { border-top: 3px solid var(--blue); }
.choice-count[data-side="right"] { border-top: 3px solid var(--accent); }
.choice-summary-note {
  margin: 8px 2px 0;
  color: var(--subtle);
  font-size: 11.5px;
}
.statistics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}
@media (max-width: 860px) {
  .statistics-grid { grid-template-columns: 1fr; }
}
.statistics-card,
.choice-card {
  min-width: 0;
  padding: 15px 16px;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: var(--panel);
}
.statistics-card h3,
.choice-card h3 {
  margin: 0 0 4px;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 700;
}
.statistics-card > small,
.control-note {
  display: block;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
}
.filter-statistics-card { grid-column: 1 / -1; }
.statistics-audit-details > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  font-weight: 700;
  font-size: 13.5px;
}
.stat-pill {
  display: inline-flex;
  min-width: 46px;
  justify-content: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: #ecf2f0;
  color: var(--muted);
  font-weight: 600;
  font-size: 11px;
}
.stat-pill.significant {
  background: var(--teal-soft);
  color: var(--teal-dark);
}
table {
  width: 100%;
  margin-top: 9px;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
th, td {
  padding: 7px 9px;
  border-top: 1px solid #e9efed;
  text-align: left;
  vertical-align: top;
}
th {
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  font-weight: 700;
}
.report-table-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;
}
.report-table-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.report-search {
  min-height: 30px;
  width: 240px;
  padding: 4px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  background: var(--panel);
  color: var(--ink);
  font: inherit;
  font-size: 12px;
}
.report-table-scroll {
  max-height: 460px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 9px;
}
.report-table-scroll table { margin-top: 0; }
.report-table-scroll thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.report-table-scroll thead th:hover {
  background: #e6f2ef;
  color: var(--teal-dark);
}
.report-table-scroll tbody tr:hover { background: #f4faf8; }
.recipe-pre {
  margin: 10px 0 0;
  padding: 12px 14px;
  max-height: 340px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  font: 11.5px/1.5 var(--font-mono);
  color: var(--ink-soft);
}
.report-footer {
  margin-top: 28px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
  color: var(--subtle);
  font-size: 12px;
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
@media print {
  body { background: #ffffff; font-size: 11pt; }
  .report-nav, .figure-toolbar, .figure-hint-inline, .flow-live-wrap, .report-table-right { display: none !important; }
  .report-main { max-width: none; padding: 0; margin: 0; }
  .report-masthead { box-shadow: none; border: 0; border-bottom: 1px solid #ccc; border-radius: 0; padding: 0 0 12pt; }
  .figure-plate {
    break-inside: avoid;
    page-break-inside: avoid;
    break-before: page;
    box-shadow: none;
    border: 0;
    border-radius: 0;
    margin: 0;
    padding: 8mm 0;
  }
  .figure-stage { border: 0; min-height: 0; overflow: visible; }
  .figure-stage img { max-width: 100%; max-height: 210mm; width: auto; margin: 0 auto; transform: none !important; }
  .report-table-scroll { max-height: none; overflow: visible; }
}
</style>
</head>
<body>
<nav class="report-nav" aria-label="Figure supplement sections">
  <div class="report-nav-inner">
    ${tocLinks.map((item, idx) => `<a href="${escapeHtml(item.href)}"${idx === 0 ? ' class="is-active"' : ""}>${escapeHtml(item.label)}</a>`).join("")}
  </div>
</nav>
<main class="report-main">
  <header class="report-masthead" id="sec-summary">
    <div class="masthead-top">
      <div class="masthead-brand">
        <img src="${logoUrl}" alt="">
        <div>
          <div class="eyebrow">Interactive Figure Supplement · daarideepa</div>
          <h1>Trajectory &amp; Behavioral Inference Report</h1>
        </div>
      </div>
      <small style="color:var(--subtle)">Exported ${escapeHtml(exportedIso)}</small>
    </div>
    <p class="masthead-source">Source: ${escapeHtml(titlePattern)}</p>
    <div class="kpi-strip">
      <div class="kpi-cell"><span>Visible trials</span><b>n = ${formatCount(meta.visibleSegments)}</b><small>of ${formatCount(meta.totalSegments)} loaded segments</small></div>
      <div class="kpi-cell"><span>Animals</span><b>N = ${formatCount(meta.visibleAnimals)}</b><small>independent biological replicates</small></div>
      <div class="kpi-cell"><span>Retained samples</span><b>${formatCount(meta.visibleRows)}</b><small>of ${formatCount(meta.sourceRows)} source rows</small></div>
      <div class="kpi-cell"><span>Coordinate &amp; scale</span><b>${escapeHtml(meta.coordShort)}</b><small>${escapeHtml(meta.unitText)}</small></div>
      <div class="kpi-cell"><span>Panel split &amp; unit</span><b>${escapeHtml(meta.splitLabel)}</b><small>Unit: ${escapeHtml(meta.statsUnitLabel)}</small></div>
    </div>
  </header>

  <script type="application/json" id="view-recipe">${embeddedRecipeJson}</script>
  <script type="application/json" id="analysis-tables">${analyticalTablesJson}</script>
  <script type="application/json" id="report-table-dataset">${embeddedTableData}</script>

  ${overviewPlate ? renderFigureSection(overviewPlate, true) : ""}
  ${figures.map(fig => renderFigureSection(fig, false)).join("")}

  ${statsBlocks ? `<section class="figure-plate" id="sec-statistics">
    <div class="figure-head">
      <div class="figure-title-group">
        <span class="figure-badge">Statistical Summary</span>
        <h2>Non-parametric, binomial &amp; circular inference</h2>
      </div>
    </div>
    ${statsBlocks}
  </section>` : ""}

  <section class="figure-plate" id="sec-trial-table">
    <div class="figure-head">
      <div class="figure-title-group">
        <span class="figure-badge">Summary Table</span>
        <h2>Retained trial &amp; animal measurements</h2>
      </div>
    </div>
    <div class="report-table-controls">
      <small id="offline-table-count" style="color:var(--muted)"></small>
      <div class="report-table-right">
        <button type="button" class="report-btn active" data-table-mode="trials">Trials</button>
        <button type="button" class="report-btn" data-table-mode="animals">Animals</button>
        <input type="search" class="report-search" id="offline-table-search" placeholder="Filter animal, treatment, scene, sex…" aria-label="Filter summary table">
        <button type="button" class="report-btn primary-outline" id="offline-table-csv">Download CSV</button>
      </div>
    </div>
    <div class="report-table-scroll">
      <table id="offline-summary-table">
        <thead><tr id="offline-thead-row"></tr></thead>
        <tbody id="offline-tbody"></tbody>
      </table>
    </div>
  </section>

  <section class="figure-plate" id="sec-methods">
    <div class="figure-head">
      <div class="figure-title-group">
        <span class="figure-badge">Methods &amp; Provenance</span>
        <h2>Analysis parameters &amp; reproducible view recipe</h2>
      </div>
      <div class="figure-toolbar">
        <button type="button" class="report-btn primary-outline" id="copy-offline-recipe">Copy Recipe JSON</button>
      </div>
    </div>
    <p class="control-note">Segments are keyed strictly by <code>SourceFile + CurrentTrial + CurrentStep</code> after integer coercion. Velocity uses 10-frame within-segment prefix-sum smoothing after physical/MAD reset-spike gating; local path tortuosity uses a frame-rate-independent 2.0 s sliding window. Distribution panels use p99 upper display bounds while retaining all finite observations in statistical tests. Paste the JSON recipe below into <b>Style &amp; Recipe → View recipe</b> or load via <code>trajectory_dashboard.load_view_recipe()</code> in Python to reproduce this exact state.</p>
    ${resolvedFlightMethods ? `<p class="control-note flight-methods-note">${escapeHtml(resolvedFlightMethods)}</p>` : ""}
    <pre class="recipe-pre" id="offline-recipe-pre"></pre>
  </section>

  <footer class="report-footer">
    <span>Generated locally by daarideepa · Self-contained offline HTML5 supplement (zero external network requests).</span>
    <span>Print → Save as PDF formats clean page-broken publication plates.</span>
  </footer>
</main>
<script>
(() => {
  // 1. Populate formatted recipe JSON & copy button
  const recipeEl = document.getElementById("view-recipe");
  const recipePre = document.getElementById("offline-recipe-pre");
  if (recipeEl && recipePre) {
    try {
      recipePre.textContent = JSON.stringify(JSON.parse(recipeEl.textContent), null, 2);
    } catch (_) {
      recipePre.textContent = recipeEl.textContent || "";
    }
  }
  const copyBtn = document.getElementById("copy-offline-recipe");
  if (copyBtn && recipePre) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(recipePre.textContent);
        copyBtn.textContent = "Copied!";
        setTimeout(() => { copyBtn.textContent = "Copy Recipe JSON"; }, 1600);
      } catch (_) {}
    });
  }

  // 2. Interactive Pan / Zoom / Reset / Download PNG on every figure plate
  document.querySelectorAll(".figure-plate").forEach(plate => {
    const stage = plate.querySelector(".figure-stage");
    const image = stage ? stage.querySelector("img") : null;
    if (!stage || !image) return;
    const readout = plate.querySelector("[data-zoom-readout]");
    let scale = 1, x = 0, y = 0, drag = null;
    const draw = () => {
      if (scale <= 1.001) { scale = 1; x = 0; y = 0; }
      image.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px) scale(" + scale.toFixed(4) + ")";
      if (readout) readout.textContent = Math.round(scale * 100) + "%";
    };
    const zoomAround = (factor, cx, cy) => {
      const next = Math.max(1, Math.min(8, scale * factor));
      x = cx - (cx - x) * (next / scale);
      y = cy - (cy - y) * (next / scale);
      scale = next;
      draw();
    };
    stage.addEventListener("wheel", event => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      zoomAround(Math.exp(-event.deltaY * 0.0012), event.clientX - rect.left, event.clientY - rect.top);
    }, {passive: false});
    stage.addEventListener("pointerdown", event => {
      drag = {x: event.clientX, y: event.clientY, ox: x, oy: y};
      try { stage.setPointerCapture(event.pointerId); } catch (_) {}
    });
    stage.addEventListener("pointermove", event => {
      if (!drag) return;
      x = drag.ox + event.clientX - drag.x;
      y = drag.oy + event.clientY - drag.y;
      draw();
    });
    stage.addEventListener("pointerup", () => { drag = null; });
    stage.addEventListener("dblclick", () => { scale = 1; x = 0; y = 0; draw(); });

    plate.querySelectorAll("[data-zoom-step]").forEach(btn => {
      btn.addEventListener("click", () => {
        const rect = stage.getBoundingClientRect();
        zoomAround(Number(btn.dataset.zoomStep) || 1, rect.width / 2, rect.height / 2);
      });
    });
    const resetBtn = plate.querySelector("[data-zoom-reset]");
    if (resetBtn) resetBtn.addEventListener("click", () => { scale = 1; x = 0; y = 0; draw(); });

    const dlBtn = plate.querySelector("[data-download-png]");
    if (dlBtn) {
      dlBtn.addEventListener("click", () => {
        const a = document.createElement("a");
        a.href = image.src;
        a.download = dlBtn.dataset.filename || "daarideepa-figure.png";
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
    }
  });

  // 3. Sticky TOC scroll-spy
  const navLinks = [...document.querySelectorAll(".report-nav a")];
  if ("IntersectionObserver" in window && navLinks.length) {
    const byHash = new Map(navLinks.map(a => [a.getAttribute("href"), a]));
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const link = byHash.get("#" + entry.target.id);
        if (link) {
          navLinks.forEach(a => a.classList.toggle("is-active", a === link));
        }
      }
    }, {rootMargin: "-15% 0px -72% 0px"});
    document.querySelectorAll("header[id], section[id]").forEach(sec => io.observe(sec));
  }

  // 4. Interactive Sortable & Searchable Summary Table
  const dsNode = document.getElementById("report-table-dataset");
  const theadRow = document.getElementById("offline-thead-row");
  const tbody = document.getElementById("offline-tbody");
  const searchInput = document.getElementById("offline-table-search");
  const countLabel = document.getElementById("offline-table-count");
  const csvBtn = document.getElementById("offline-table-csv");
  if (dsNode && theadRow && tbody) {
    let ds = {trials: [], animals: [], unitScale: 1, unitName: "cm"};
    try { ds = JSON.parse(dsNode.textContent || "{}"); } catch (_) {}
    const uScale = Number(ds.unitScale) > 0 ? Number(ds.unitScale) : 1;
    const uName = ds.unitName || "cm";
    const spdName = uName === "world units" ? "u/s" : uName + "/s";
    let mode = "trials", query = "", sortKey = "replicate", sortDir = "asc";
    const esc = v => String(v ?? "").replace(/[&<>"]/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[ch]));
    const fmtN = (v, d) => Number.isFinite(Number(v)) ? Number(v).toFixed(d) : "—";
    const fmtInt = v => Number.isFinite(Number(v)) ? Math.trunc(Number(v)).toLocaleString("en-US") : "—";

    const showFlightCols = Boolean(ds.hasFlight);
    const optNum = v => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
    const getCols = () => {
      if (mode === "animals") {
        const cols = [
          {key: "animal", label: "Animal (fly@VR)", num: false},
          {key: "config", label: "Treatments", num: false, read: r => r.panelName || r.config || "—"},
          {key: "sex", label: "Sex", num: false},
          {key: "trials", label: "Trials", num: true, fmt: fmtInt},
          {key: "duration", label: "Mean dur (s)", num: true, read: r => Number.isFinite(Number(r.meanDuration)) ? Number(r.meanDuration) : Number(r.duration), fmt: v => fmtN(v, 1)},
          {key: "distance", label: "Mean path (" + uName + ")", num: true, read: r => Number(r.distance) * uScale, fmt: v => fmtN(v, 1)},
          {key: "displacement", label: "Mean disp (" + uName + ")", num: true, read: r => Number(r.displacement) * uScale, fmt: v => fmtN(v, 1)},
          {key: "medianSpeed", label: "Mean speed (" + spdName + ")", num: true, read: r => Number(r.medianSpeed) * uScale, fmt: v => fmtN(v, 2)},
          {key: "tortuosity", label: "Mean tort.", num: true, fmt: v => fmtN(v, 2)},
          {key: "orientationR", label: "Mean R", num: true, read: r => Number.isFinite(Number(r.r)) ? Number(r.r) : Number(r.orientationR), fmt: v => fmtN(v, 2)},
        ];
        if (showFlightCols) {
          cols.push(
            {key: "meanFlightFraction", label: "Flight %", num: true, read: r => Number.isFinite(optNum(r.meanFlightFraction)) ? optNum(r.meanFlightFraction) * 100 : NaN, fmt: v => Number.isFinite(v) ? fmtN(v, 1) + "%" : "—"},
            {key: "totalFlightStops", label: "Stops", num: true, read: r => optNum(r.totalFlightStops), fmt: fmtInt},
          );
        }
        return cols;
      }
      const cols = [
        {key: "animal", label: "Animal (fly@VR)", num: false},
        {key: "config", label: "Treatment", num: false, read: r => r.displayConfig || r.config || "—"},
        {key: "sex", label: "Meta", num: false, read: r => [r.sex, r.stepName, r.comment].filter(Boolean).join(" · ") || "—"},
        {key: "replicate", label: "Rep (T/S)", num: true, fmt: (_, r) => (r.replicate ?? 1) + " (T" + (r.trial ?? 0) + "/S" + (r.step ?? 0) + ")"},
        {key: "duration", label: "Dur (s)", num: true, fmt: v => fmtN(v, 1)},
        {key: "distance", label: "Path (" + uName + ")", num: true, read: r => Number(r.distance) * uScale, fmt: v => fmtN(v, 1)},
        {key: "displacement", label: "Disp (" + uName + ")", num: true, read: r => Number(r.displacement) * uScale, fmt: v => fmtN(v, 1)},
        {key: "medianSpeed", label: "Med speed (" + spdName + ")", num: true, read: r => Number(r.medianSpeed) * uScale, fmt: v => fmtN(v, 2)},
        {key: "tortuosity", label: "Tort.", num: true, fmt: v => fmtN(v, 2)},
        {key: "orientationR", label: "Body R", num: true, fmt: v => fmtN(v, 2)},
      ];
      if (showFlightCols) {
        cols.push(
          {key: "flightFraction", label: "Flight %", num: true, read: r => Number.isFinite(optNum(r.flightFraction)) ? optNum(r.flightFraction) * 100 : NaN, fmt: v => Number.isFinite(v) ? fmtN(v, 1) + "%" : "—"},
          {key: "flightStops", label: "Stops", num: true, read: r => optNum(r.flightStops), fmt: fmtInt},
        );
      }
      return cols;
    };

    const getSortedRows = () => {
      const base = mode === "animals" ? (ds.animals || []) : (ds.trials || []);
      const q = query.trim().toLowerCase();
      const filtered = q ? base.filter(r => (
        String(r.animal || "") + " " + String(r.panelName || r.displayConfig || r.config || "") + " " +
        String(r.scene || "") + " " + String(r.sex || "") + " " + String(r.comment || "") + " " + String(r.file || "")
      ).toLowerCase().includes(q)) : base;
      const cols = getCols();
      const col = cols.find(c => c.key === sortKey) || cols[0];
      const dir = sortDir === "asc" ? 1 : -1;
      return [...filtered].sort((a, b) => {
        const av = col.read ? col.read(a) : a[col.key];
        const bv = col.read ? col.read(b) : b[col.key];
        if (col.num) {
          const na = Number(av), nb = Number(bv);
          if (!Number.isFinite(na) && !Number.isFinite(nb)) return 0;
          if (!Number.isFinite(na)) return 1;
          if (!Number.isFinite(nb)) return -1;
          return (na - nb) * dir;
        }
        return String(av ?? "").localeCompare(String(bv ?? ""), undefined, {numeric: true}) * dir;
      });
    };

    const renderTable = () => {
      const cols = getCols();
      const rows = getSortedRows();
      const shown = rows.slice(0, 400);
      if (countLabel) {
        countLabel.textContent = fmtInt(rows.length) + " " + (mode === "animals" ? "animals" : "trial segments") +
          (rows.length > shown.length ? " (showing top " + fmtInt(shown.length) + ")" : "") + " · click any column header to sort";
      }
      theadRow.replaceChildren();
      cols.forEach(col => {
        const th = document.createElement("th");
        th.dataset.sortKey = col.key;
        th.textContent = col.label + (sortKey === col.key ? (sortDir === "asc" ? " ▲" : " ▼") : "");
        th.addEventListener("click", () => {
          if (sortKey === col.key) sortDir = sortDir === "asc" ? "desc" : "asc";
          else { sortKey = col.key; sortDir = col.num ? "desc" : "asc"; }
          renderTable();
        });
        theadRow.appendChild(th);
      });
      tbody.replaceChildren();
      if (!shown.length) {
        const tr = document.createElement("tr");
        tr.innerHTML = '<td colspan="' + cols.length + '" style="color:var(--subtle);padding:12px">No matching rows in subset.</td>';
        tbody.appendChild(tr);
        return;
      }
      shown.forEach(r => {
        const tr = document.createElement("tr");
        tr.innerHTML = cols.map(c => {
          const raw = c.read ? c.read(r) : r[c.key];
          const text = c.fmt ? c.fmt(raw, r) : (raw || "—");
          return "<td>" + esc(text) + "</td>";
        }).join("");
        tbody.appendChild(tr);
      });
    };

    document.querySelectorAll("[data-table-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        mode = btn.dataset.tableMode;
        sortKey = mode === "animals" ? "trials" : "replicate";
        sortDir = mode === "animals" ? "desc" : "asc";
        document.querySelectorAll("[data-table-mode]").forEach(b => b.classList.toggle("active", b === btn));
        renderTable();
      });
    });
    if (searchInput) {
      searchInput.addEventListener("input", () => { query = searchInput.value || ""; renderTable(); });
    }
    if (csvBtn) {
      csvBtn.addEventListener("click", () => {
        const cols = getCols(), rows = getSortedRows();
        if (!rows.length) return;
        const q = v => '"' + String(v ?? "").replaceAll('"', '""') + '"';
        const lines = [cols.map(c => q(c.label)).join(",")];
        rows.forEach(r => lines.push(cols.map(c => {
          const raw = c.read ? c.read(r) : r[c.key];
          return q(typeof raw === "number" ? (Number.isFinite(raw) ? raw : "") : (raw ?? ""));
        }).join(",")));
        const blob = new Blob([lines.join("\\r\\n")], {type: "text/csv;charset=utf-8"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "daarideepa-report-" + mode + ".csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 15000);
      });
    }
    renderTable();
  }

  // 5. High-DPI Animated Flow Vector Canvas (#flow-live) with outward ticks & n= counts
  const FLOW = ${embeddedFlow};
  const canvas = document.getElementById("flow-live");
  if (FLOW && canvas) {
    const cols = FLOW.panelCount <= 3 ? FLOW.panelCount : 2;
    const rows = Math.max(1, Math.ceil(FLOW.panelCount / cols));
    const cellW = cols === 1 ? 680 : (cols === 3 ? 460 : 620);
    const cellH = 540;
    const logicalW = cols * cellW;
    const logicalH = rows * cellH;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, logicalW, logicalH);

    const cells = FLOW.nx * FLOW.nz, active = [];
    let maxAbund = 1;
    for (const v of FLOW.abundance) maxAbund = Math.max(maxAbund, v || 0);
    for (let i = 0; i < FLOW.angle.length; i += 1) {
      if (FLOW.angle[i] == null || !(FLOW.abundance[i] > 0)) continue;
      const copies = 1 + Math.floor(3 * Math.sqrt(FLOW.abundance[i] / maxAbund));
      for (let n = 0; n < copies; n += 1) active.push(i);
    }
    const particles = Array.from({length: Math.min(3600, active.length * 2)}, (_, i) => ({
      cell: active[i % Math.max(1, active.length)],
      phase: (i * 0.61803398875) % 1,
      jitter: ((i * 16807) % 997) / 997 - 0.5,
    }));
    const bounds = FLOW.bounds || {xmin: -15, xmax: 15, zmin: -15, zmax: 15};
    const padL = 48, padR = 22, padT = 36, padB = 38;
    const plotW = cellW - padL - padR, plotH = cellH - padT - padB;
    const spanX = Math.max(1e-9, bounds.xmax - bounds.xmin);
    const spanZ = Math.max(1e-9, bounds.zmax - bounds.zmin);
    const centerX = (bounds.xmin + bounds.xmax) / 2, centerZ = (bounds.zmin + bounds.zmax) / 2;
    const pixelsPerWorld = Math.min(plotW / spanX, plotH / spanZ);
    const uScale = Number(${JSON.stringify(Number(unitScale) || 1)}) || 1;

    let playing = !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const toggleBtn = document.getElementById("flow-toggle-btn");
    if (toggleBtn) {
      toggleBtn.textContent = playing ? "Pause animation" : "Play animation";
      toggleBtn.addEventListener("click", () => {
        playing = !playing;
        toggleBtn.textContent = playing ? "Pause animation" : "Play animation";
        if (playing) requestAnimationFrame(frame);
      });
    }

    const drawChrome = () => {
      for (let panel = 0; panel < FLOW.panelCount; panel += 1) {
        const left = (panel % cols) * cellW + padL;
        const top = Math.floor(panel / cols) * cellH + padT;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect((panel % cols) * cellW, Math.floor(panel / cols) * cellH, cellW, padT - 1);
        ctx.fillRect((panel % cols) * cellW, top + plotH + 1, cellW, padB);
        ctx.fillRect((panel % cols) * cellW, top, padL - 1, plotH + 2);
        ctx.fillRect(left + plotW + 1, top, padR, plotH + 2);

        const title = (FLOW.panelNames && FLOW.panelNames[panel]) || "All data";
        const nVal = FLOW.panelCounts && FLOW.panelCounts[panel];
        ctx.fillStyle = "#162420";
        ctx.font = "700 13px Inter, -apple-system, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(title, left, top - 8);
        if (Number.isFinite(nVal)) {
          const tw = ctx.measureText(title).width;
          ctx.fillStyle = "#5f746d";
          ctx.font = "600 11px ui-monospace, SFMono-Regular, monospace";
          ctx.fillText("n=" + nVal.toLocaleString("en-US"), left + tw + 8, top - 8);
        }
        ctx.strokeStyle = "#8ea19b";
        ctx.lineWidth = 1;
        ctx.strokeRect(left + 0.5, top + 0.5, plotW - 1, plotH - 1);

        // Outward 4.5px ticks
        ctx.font = "10px ui-monospace, SFMono-Regular, monospace";
        ctx.fillStyle = "#50635c";
        for (let ti = 0; ti <= 4; ti += 1) {
          const f = ti / 4;
          const tx = left + f * plotW;
          const wx = (centerX + (tx - (left + plotW / 2)) / pixelsPerWorld) * uScale;
          ctx.beginPath(); ctx.moveTo(tx, top + plotH); ctx.lineTo(tx, top + plotH + 4.5); ctx.stroke();
          ctx.textAlign = "center"; ctx.textBaseline = "top";
          ctx.fillText(wx.toFixed(Math.abs(wx) >= 10 ? 0 : 1), tx, top + plotH + 7);
          const ty = top + (1 - f) * plotH;
          const wz = (centerZ + ((top + plotH / 2) - ty) / pixelsPerWorld) * uScale;
          ctx.beginPath(); ctx.moveTo(left - 4.5, ty); ctx.lineTo(left, ty); ctx.stroke();
          ctx.textAlign = "right"; ctx.textBaseline = "middle";
          ctx.fillText(wz.toFixed(Math.abs(wz) >= 10 ? 0 : 1), left - 7, ty);
        }
      }
    };

    function frame(time) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.20)";
      ctx.fillRect(0, 0, logicalW, logicalH);
      ctx.lineCap = "round";
      for (const p of particles) {
        const panel = Math.floor(p.cell / cells), local = p.cell % cells;
        const ix = local % FLOW.nx, iz = Math.floor(local / FLOW.nx);
        const angle = FLOW.angle[p.cell] * Math.PI / 180;
        const strength = FLOW.strength[p.cell] || 0;
        const age = (time * 0.00024 + p.phase) % 1;
        const cx = FLOW.x0 + (ix + 0.5) * FLOW.bin, cz = FLOW.z0 + (iz + 0.5) * FLOW.bin;
        const length = FLOW.bin * (0.3 + 1.4 * strength);
        const dx = Math.sin(angle) * length, dz = Math.cos(angle) * length;
        const left = (panel % cols) * cellW + padL, top = Math.floor(panel / cols) * cellH + padT;
        const px = v => left + plotW / 2 + (v - centerX) * pixelsPerWorld;
        const py = v => top + plotH / 2 - (v - centerZ) * pixelsPerWorld;
        const x0 = px(cx + dx * (age - 0.18) + p.jitter * FLOW.bin * 0.35);
        const y0 = py(cz + dz * (age - 0.18) + p.jitter * FLOW.bin * 0.35);
        const x1 = px(cx + dx * age + p.jitter * FLOW.bin * 0.35);
        const y1 = py(cz + dz * age + p.jitter * FLOW.bin * 0.35);
        if (x0 < left || x0 > left + plotW || x1 < left || x1 > left + plotW || y0 < top || y0 > top + plotH || y1 < top || y1 > top + plotH) continue;
        ctx.strokeStyle = "oklch(62% 0.145 " + (((FLOW.angle[p.cell] % 360) + 360) % 360) + ")";
        ctx.globalAlpha = 0.22 + 0.58 * strength;
        ctx.lineWidth = 0.85 + 1.3 * Math.sqrt(FLOW.abundance[p.cell] / maxAbund);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      drawChrome();
      if (playing) requestAnimationFrame(frame);
    }
    if (active.length) {
      frame(1200);
      if (playing) requestAnimationFrame(frame);
    } else {
      drawChrome();
    }
  }
})();
</script>
</body>
</html>`;
}

export async function captureSelfContainedReport(ctx) {
  const {
    byId, shell, datasetHeader, products, lastSummary, currentRecipe, uiStore,
    trajectoryRenderer, heatmapRenderer, directionRenderer, transitionRenderer,
    polarRenderer, roiRenderer, headingRenderer, metricsRenderer,
    velocityHistogram, displacementHistogram,
    numberValue, effectiveDevicePixelRatio, setStatus,
  } = ctx;

  const exportButton = byId("export-button");
  const previousInert = shell.inert;
  shell.inert = true;
  await new Promise(resolve => requestAnimationFrame(() => resolve()));
  try {
    const trajectoryImage = snapshotSpatialRenderer(trajectoryRenderer, products.trajectory, numberValue, effectiveDevicePixelRatio);
    if (!trajectoryImage) throw new Error("The trajectory framebuffer was empty; the report was not downloaded.");

    // Capture Overview 2×2 plate when multiple spatial/polar products exist
    const spatialAvailableCount = [products.trajectory, products.heatmap, products.direction, products.polar].filter(Boolean).length;
    let overviewImage = null;
    if (spatialAvailableCount >= 2) {
      setStatus("working", "Capturing 2×2 spatial overview", "Compositing linked spatial plate at 300-DPI resolution.");
      await new Promise(resolve => requestAnimationFrame(resolve));
      overviewImage = await snapshotOverviewComposite({
        products, trajectoryRenderer, heatmapRenderer, directionRenderer, polarRenderer,
        numberValue, effectiveDevicePixelRatio,
      });
    }

    const rawCaptures = [
      {
        kind: "paths", shortToc: "Paths", title: "Trajectory field", slug: "paths",
        capture: async () => trajectoryImage,
      },
      {
        kind: "occupancy", shortToc: "Occupancy", title: "Spatial occupancy", slug: "occupancy",
        capture: async () => snapshotSpatialRenderer(heatmapRenderer, products.heatmap, numberValue, effectiveDevicePixelRatio),
      },
      {
        kind: "flow", shortToc: "Flow", title: "Local direction field", slug: "flow",
        capture: async () => snapshotSpatialRenderer(directionRenderer, products.direction, numberValue, effectiveDevicePixelRatio),
      },
      {
        kind: "polar", shortToc: "Polar", title: "Polar direction", slug: "polar",
        capture: async () => snapshotChart(polarRenderer, numberValue, effectiveDevicePixelRatio, 700, products.polar),
      },
      {
        kind: "targets", shortToc: "Targets", title: "Target outcomes", slug: "targets",
        capture: async () => snapshotChart(roiRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4),
      },
      {
        kind: "heading", shortToc: "Heading", title: "Heading over local time", slug: "heading",
        capture: async () => snapshotChart(headingRenderer, numberValue, effectiveDevicePixelRatio, 700, products.heading),
      },
      {
        kind: "metrics", shortToc: "Metrics", title: "Trial metrics", slug: "metrics",
        capture: async () => snapshotChart(metricsRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4),
      },
      {
        kind: "diagnostics", shortToc: "Diagnostics", title: "Load-time diagnostics", slug: "diagnostics",
        capture: async () => snapshotDiagnosticsComposite(velocityHistogram, displacementHistogram, numberValue, effectiveDevicePixelRatio),
      },
      {
        kind: "transitions", shortToc: "Transitions", title: "Transition probability", slug: "transitions",
        capture: async () => (products.transition ? snapshotSpatialRenderer(transitionRenderer, products.transition, numberValue, effectiveDevicePixelRatio) : null),
      },
    ];

    const counts = datasetHeader.counts || {};
    const groupKey = byId("group-by")?.value || "config";
    const splitLabel = groupKey === "all" ? "All pooled" : (GROUP_SINGULAR_LABELS[groupKey] || groupKey);
    const panelNames = products.trajectory?.panelNames || lastSummary?.panelNames || [];
    const panelSummary = panelNames.length > 1 ? panelNames.slice(0, 6).join(", ") : "";
    const coordVal = byId("coordinate-space")?.value || "arena";
    const coordLabel = coordVal === "sensor"
      ? "Unwrapped sensor X/Y"
      : (coordVal === "altitude" ? "Altitude profile Z/Y" : "Arena ground plane X/Z");
    const coordShort = coordVal === "sensor" ? "Sensor X/Y" : (coordVal === "altitude" ? "Altitude Z/Y" : "Arena X/Z");
    const unitScale = numberValue("unit-scale", 1);
    const unitName = byId("unit-name")?.value || "cm";
    const unitText = unitScale === 1 ? `1 data unit = 1 ${unitName}` : `1 data unit = ${unitScale} ${unitName}`;
    const statsUnit = byId("stats-unit")?.value === "animal" ? "animal (mean per fly@VR)" : "trial segment";
    const angleSourceLabel = byId("angle-source")?.value === "movement" ? "movement heading" : "body orientation";

    const captionMeta = {
      splitLabel,
      panelSummary,
      visibleSegments: lastSummary?.visibleSegments ?? counts.segments ?? 0,
      totalSegments: counts.segments ?? 0,
      visibleAnimals: lastSummary?.animals ?? counts.animals ?? 0,
      visibleRows: lastSummary?.visibleRows ?? counts.retainedRows ?? 0,
      sourceRows: counts.sourceRows ?? counts.retainedRows ?? 0,
      coordLabel,
      coordShort,
      unitText,
      statsUnitLabel: statsUnit,
      lineWidth: numberValue("trajectory-width", 1.35),
      lineOpacity: numberValue("trajectory-opacity", 0.56),
      trialFractionPct: numberValue("trial-fraction", 100),
      heatMetric: byId("heat-metric")?.selectedOptions?.[0]?.textContent || "Seconds",
      heatScale: (byId("heat-scale")?.value || "linear"),
      angleSourceLabel,
      roiNullPct: Math.round(numberValue("roi-null-probability", 0.5) * 100),
    };

    const overviewPlate = overviewImage ? {
      id: "sec-overview",
      kind: "overview",
      title: "Linked 2×2 spatial overview",
      image: overviewImage,
      filename: `daarideepa-overview-2x2-${new Date().toISOString().slice(0, 10)}.png`,
      caption: buildScientificCaption({kind: "overview"}, captionMeta),
    } : null;

    const figures = [];
    for (const item of rawCaptures) {
      setStatus("working", `Capturing ${item.title.toLowerCase()}`, "Rendering 300-DPI plate for self-contained report.");
      await new Promise(resolve => requestAnimationFrame(resolve));
      const image = await item.capture();
      if (!image) continue;
      const num = figures.length + 1;
      figures.push({
        id: `sec-fig-${num}`,
        number: num,
        kind: item.kind,
        tocLabel: `Fig ${num} · ${item.shortToc}`,
        title: item.title,
        image,
        filename: `daarideepa-fig${num}-${item.slug}-${new Date().toISOString().slice(0, 10)}.png`,
        caption: buildScientificCaption(item, captionMeta),
      });
    }

    const flowCols = products.direction ? (products.direction.panelCount <= 3 ? products.direction.panelCount : 2) : 1;
    const flowCellW = flowCols === 1 ? 680 : (flowCols === 3 ? 460 : 620);
    const flowMaxChars = Math.max(16, Math.floor((flowCellW - 128) / 6.9));
    const flowSnapshot = products.direction ? {
      nx: products.direction.nx,
      nz: products.direction.nz,
      x0: products.direction.x0,
      z0: products.direction.z0,
      bin: products.direction.bin,
      panelCount: products.direction.panelCount,
      panelNames: compactPanelLabels(products.direction.panelNames || [], flowMaxChars),
      panelCounts: products.direction.panelCounts || products.trajectory?.panelCounts || [],
      bounds: products.direction.bounds,
      angle: Array.from(products.direction.angle),
      strength: Array.from(products.direction.strength),
      abundance: Array.from(products.direction.abundance),
    } : null;

    // Extract trial & animal rows for interactive sorting/filtering inside offline HTML
    const trialRows = Array.isArray(products.statistics?.segmentTable) && products.statistics.segmentTable.length
      ? products.statistics.segmentTable
      : (uiStore?.segmentCatalog || []).filter(item => {
        if (uiStore?.excludedSegments?.has?.(item.seg)) return false;
        if (uiStore?.soloSegment != null && item.seg !== uiStore.soloSegment) return false;
        return true;
      });
    let animalRows = Array.isArray(products.statistics?.animalTable) ? products.statistics.animalTable : [];
    if (!animalRows.length && trialRows.length) {
      const byAnimal = new Map();
      for (const r of trialRows) {
        const key = r.animal || "Unknown";
        let acc = byAnimal.get(key);
        if (!acc) {
          acc = {animal: key, sex: r.sex || "", configs: new Set(), trials: 0, dur: 0, dist: 0, disp: 0, spd: 0, tort: 0, rSum: 0, nR: 0};
          byAnimal.set(key, acc);
        }
        if (r.displayConfig || r.config) acc.configs.add(r.displayConfig || r.config);
        acc.trials += 1;
        if (Number.isFinite(Number(r.duration))) acc.dur += Number(r.duration);
        if (Number.isFinite(Number(r.distance))) acc.dist += Number(r.distance);
        if (Number.isFinite(Number(r.displacement))) acc.disp += Number(r.displacement);
        if (Number.isFinite(Number(r.medianSpeed))) acc.spd += Number(r.medianSpeed);
        if (Number.isFinite(Number(r.tortuosity))) acc.tort += Number(r.tortuosity);
        if (Number.isFinite(Number(r.orientationR))) { acc.rSum += Number(r.orientationR); acc.nR += 1; }
      }
      animalRows = [...byAnimal.values()].map(a => ({
        animal: a.animal,
        panelName: [...a.configs].join(", "),
        sex: a.sex,
        trials: a.trials,
        meanDuration: a.trials ? a.dur / a.trials : NaN,
        distance: a.trials ? a.dist / a.trials : NaN,
        displacement: a.trials ? a.disp / a.trials : NaN,
        medianSpeed: a.trials ? a.spd / a.trials : NaN,
        tortuosity: a.trials ? a.tort / a.trials : NaN,
        r: a.nR ? a.rSum / a.nR : NaN,
      }));
    }

    const recipeSnapshot = currentRecipe();
    const embeddedRecipeJson = JSON.stringify(recipeSnapshot).replaceAll("<", "\\u003c");
    const flightMethodsSummary = buildFlightMethodsSummary(recipeSnapshot, datasetHeader);
    const hasFlight = Boolean(datasetHeader?.flight?.recorded || datasetHeader?.flight?.variance);
    const analyticalTablesJson = JSON.stringify({
      choice: products.roi?.choice || [],
      statistics: products.statistics,
      windows: products.windows,
      summary: lastSummary,
    }).replaceAll("<", "\\u003c");

    const mark = document.querySelector(".rail-brand-logo");
    const logo = document.createElement("canvas");
    logo.width = logo.height = 96;
    const logoContext = logo.getContext("2d");
    if (mark?.complete && mark.naturalWidth && logoContext) logoContext.drawImage(mark, 0, 0, 96, 96);
    const logoUrl = logo.toDataURL("image/png");

    const choiceDom = byId("roi-choice-summary");
    const choiceHtml = products.roi?.choice?.length && choiceDom && !choiceDom.querySelector(".analysis-empty")
      ? choiceDom.innerHTML
      : "";
    const winDom = byId("windows-content");
    const windowsHtml = products.windows && winDom && !winDom.querySelector(".analysis-empty")
      ? winDom.innerHTML
      : "";
    const statsDom = byId("statistics-content");
    const statisticsHtml = products.statistics && statsDom && !statsDom.querySelector(".analysis-empty")
      ? statsDom.innerHTML
      : "";

    const html = buildOfflineReportHtml({
      titlePattern: datasetHeader.pattern || "Experiment dataset",
      exportedIso: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC",
      logoUrl,
      meta: captionMeta,
      overviewPlate,
      figures,
      flowSnapshot,
      unitScale,
      unitName,
      choiceHtml,
      windowsHtml,
      statisticsHtml,
      trialRows,
      animalRows,
      embeddedRecipeJson,
      analyticalTablesJson,
      hasFlight,
      flightMethodsSummary,
    });

    const totalPlates = figures.length + (overviewPlate ? 1 : 0);
    downloadBlob(new Blob([html], {type: "text/html;charset=utf-8"}), `daarideepa-report-${new Date().toISOString().slice(0, 10)}.html`);
    setStatus("ready", "Journal report exported", `${totalPlates} high-DPI figure plates, interactive tables, and view recipe saved offline.`);
  } catch (error) {
    setStatus("error", "Report export failed", error.message || String(error));
  } finally {
    shell.inert = previousInert;
    if (exportButton) {
      exportButton.disabled = false;
      exportButton.textContent = "Export native report";
    }
  }
}
