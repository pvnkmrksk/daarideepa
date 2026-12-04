import {escapeHtml, formatCount} from "/static/ui/store.js";
import {downloadBlob} from "/static/ui/url_recipe.js";

export function talkGrid(product, numberValue, effectiveDevicePixelRatio, spatialCanvas = false) {
  const panelCount = Math.max(1, Number(product?.panelCount) || 1);
  const columns = Math.min(2, panelCount);
  const rows = Math.max(1, Math.ceil(panelCount / columns));
  const panelW = Math.max(640, numberValue("fig-panel-width", 1600));
  const panelH = Math.max(360, numberValue("fig-panel-height", 900));
  const dpr = spatialCanvas ? effectiveDevicePixelRatio() : 1;
  return {
    panelCount,
    columns,
    rows,
    width: (columns * panelW) / dpr,
    height: (rows * panelH) / dpr,
  };
}

export function snapshotSpatialRenderer(renderer, product, numberValue, effectiveDevicePixelRatio) {
  if (!renderer?.data || !product) return null;
  const layout = talkGrid(product, numberValue, effectiveDevicePixelRatio, true);
  const previousColumns = renderer.data.columns;
  const previousWidth = renderer.width;
  const previousHeight = renderer.height;
  renderer.data.columns = layout.columns;
  try {
    if (typeof renderer.snapshotDataUrl === "function") {
      return renderer.snapshotDataUrl(layout.width, layout.height);
    }
    renderer.width = layout.width;
    renderer.height = layout.height;
    renderer.resize();
    renderer.draw();
    const canvases = [...renderer.host.querySelectorAll("canvas")]
      .filter(canvas => canvas.width > 0 && canvas.height > 0);
    if (!canvases.length) return null;
    const output = document.createElement("canvas");
    output.width = canvases[0].width;
    output.height = canvases[0].height;
    const context = output.getContext("2d");
    context.imageSmoothingEnabled = false;
    for (const canvas of canvases) context.drawImage(canvas, 0, 0, output.width, output.height);
    return output.toDataURL("image/png");
  } finally {
    renderer.data.columns = previousColumns;
    if (typeof renderer.snapshotDataUrl === "function") renderer.draw();
    else {
      renderer.width = previousWidth;
      renderer.height = previousHeight;
      renderer.resize();
      renderer.draw();
    }
  }
}

export function snapshotChart(renderer, numberValue, effectiveDevicePixelRatio, height = 700, product = null, visualCells = null) {
  if (!renderer?.data || !globalThis.echarts) return null;
  const layout = visualCells
    ? talkGrid({panelCount: visualCells}, numberValue, effectiveDevicePixelRatio)
    : (product ? talkGrid(product, numberValue, effectiveDevicePixelRatio) : {width: 1200, height});
  const previousColumns = renderer.data.columns;
  const previousExportMode = renderer.exportMode;
  if (product) renderer.data.columns = layout.columns;
  renderer.exportMode = true;
  const pixelRatio = 2;
  const staging = document.createElement("div");
  staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${layout.width / pixelRatio}px;height:${layout.height / pixelRatio}px;background:white`;
  document.body.appendChild(staging);
  const originalHost = renderer.host;
  let chart = null;
  try {
    renderer.host = staging;
    const option = renderer.option();
    renderer.host = originalHost;
    chart = globalThis.echarts.init(staging, null, {renderer: "canvas"});
    option.animation = false;
    for (const series of option.series || []) {
      series.progressive = 0;
      series.progressiveThreshold = Infinity;
      series.animation = false;
    }
    chart.setOption(option, {notMerge: true, lazyUpdate: false});
    return chart.getDataURL({type: "png", pixelRatio, backgroundColor: "#ffffff"});
  } finally {
    renderer.host = originalHost;
    renderer.data.columns = previousColumns;
    renderer.exportMode = previousExportMode;
    chart?.dispose();
    staging.remove();
  }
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
 * Composite all 4 spatial Overview (`compare`) quadrants into a single high-DPI
 * 2×2 publication PNG sheet instead of silently exporting only `trajectory`.
 */
export async function snapshotOverviewComposite(ctx) {
  const {
    products, trajectoryRenderer, heatmapRenderer, directionRenderer, polarRenderer,
    numberValue, effectiveDevicePixelRatio,
  } = ctx;
  const urls = [
    ["Paths · Trajectory field", snapshotSpatialRenderer(trajectoryRenderer, products.trajectory, numberValue, effectiveDevicePixelRatio)],
    ["Occupancy · Spatial density", snapshotSpatialRenderer(heatmapRenderer, products.heatmap, numberValue, effectiveDevicePixelRatio)],
    ["Flow · Local direction field", snapshotSpatialRenderer(directionRenderer, products.direction, numberValue, effectiveDevicePixelRatio)],
    ["Polar · Trial resultants", snapshotChart(polarRenderer, numberValue, effectiveDevicePixelRatio, 700, products.polar)],
  ];
  const loaded = await Promise.all(urls.map(async ([label, url]) => [label, await loadImageElement(url)]));
  const valid = loaded.filter(([, img]) => Boolean(img));
  if (!valid.length) return null;

  const cellW = 1600;
  const cellH = 960;
  const headerH = 44;
  const pad = 28;
  const canvas = document.createElement("canvas");
  canvas.width = cellW * 2 + pad * 3;
  canvas.height = (cellH + headerH) * 2 + pad * 3;
  const g = canvas.getContext("2d");
  g.fillStyle = "#f8faf9";
  g.fillRect(0, 0, canvas.width, canvas.height);

  loaded.forEach(([label, img], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + headerH + pad);
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#d5dfd9";
    g.lineWidth = 2;
    g.fillRect(x, y, cellW, cellH + headerH);
    g.strokeRect(x, y, cellW, cellH + headerH);
    g.fillStyle = "#12201d";
    g.font = "700 22px system-ui, -apple-system, sans-serif";
    g.fillText(label, x + 18, y + 30);
    if (img) {
      const scale = Math.min(cellW / img.width, cellH / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      g.drawImage(img, x + (cellW - dw) / 2, y + headerH + (cellH - dh) / 2, dw, dh);
    }
  });

  return canvas.toDataURL("image/png");
}

function fallbackChartSvg(renderer, numberValue, effectiveDevicePixelRatio, height = 700, product = null, visualCells = null) {
  if (!renderer?.data || !globalThis.echarts) return null;
  if (typeof renderer.exportSvg === "function") return renderer.exportSvg();
  const layout = visualCells
    ? talkGrid({panelCount: visualCells}, numberValue, effectiveDevicePixelRatio)
    : (product ? talkGrid(product, numberValue, effectiveDevicePixelRatio) : {width: 1200, height});
  const previousColumns = renderer.data.columns;
  const previousExportMode = renderer.exportMode;
  if (product) renderer.data.columns = layout.columns;
  renderer.exportMode = true;
  const w = Math.round(layout.width / 2);
  const h = Math.round(layout.height / 2);
  const staging = document.createElement("div");
  staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px;background:white`;
  document.body.appendChild(staging);
  const originalHost = renderer.host;
  let chart = null;
  try {
    renderer.host = staging;
    const option = renderer.option();
    renderer.host = originalHost;
    chart = globalThis.echarts.init(staging, null, {renderer: "svg"});
    option.animation = false;
    option.backgroundColor = "#ffffff";
    for (const series of option.series || []) {
      series.progressive = 0;
      series.progressiveThreshold = Infinity;
      series.animation = false;
    }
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
    chart?.dispose();
    staging.remove();
  }
}

function fallbackTrajectorySvg(renderer, product, byId, formatNumber) {
  if (!renderer?.data || !product) return null;
  const panelCount = Math.max(1, Number(product.panelCount) || 1);
  const cols = Math.min(2, panelCount);
  const rows = Math.max(1, Math.ceil(panelCount / cols));
  const cellW = 720;
  const cellH = 440;
  const pad = 38;
  const totalW = cols * cellW;
  const totalH = rows * cellH;
  const view = renderer.view || product.bounds || {xmin: -15, xmax: 15, zmin: -15, zmax: 15};
  const spanX = Math.max(1e-6, view.xmax - view.xmin);
  const spanZ = Math.max(1e-6, view.zmax - view.zmin);
  const plotW = cellW - pad * 2;
  const plotH = cellH - pad * 2 - 14;
  const scale = Math.min(plotW / spanX, plotH / spanZ);
  const cx = (view.xmin + view.xmax) / 2;
  const cz = (view.zmin + view.zmax) / 2;

  const verts = product.vertices;
  const panels = product.panels;
  const colors = product.colors;
  const links = Math.min(Number(product.links) || 0, 35000);
  const lineWidth = Number(byId("trajectory-width")?.value) || 1.1;
  const opacity = Number(byId("trajectory-opacity")?.value) || 0.5;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" font-family="system-ui, -apple-system, sans-serif">`,
    `<rect width="${totalW}" height="${totalH}" fill="#ffffff"/>`,
  ];

  for (let p = 0; p < panelCount; p += 1) {
    const ox = (p % cols) * cellW + pad;
    const oy = Math.floor(p / cols) * cellH + pad + 10;
    const title = product.panelNames?.[p] || `Panel ${p + 1}`;
    parts.push(`<text x="${ox}" y="${oy - 10}" font-size="14" font-weight="700" fill="#12201d">${escapeHtml(title)}</text>`);
    parts.push(`<rect x="${ox}" y="${oy}" width="${plotW}" height="${plotH}" fill="#fbfcfb" stroke="#d5dfd9" stroke-width="1"/>`);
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

    // Target ROIs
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

  // Physical scale bar
  const rawBar = Math.pow(10, Math.floor(Math.log10(spanX * 0.22 || 1)));
  const barPx = rawBar * scale;
  const unitScale = Number(byId("unit-scale")?.value) || 1;
  const unitName = byId("unit-name")?.value || "cm";
  const barX = totalW - pad - barPx;
  const barY = totalH - 12;
  parts.push(`<line x1="${barX.toFixed(1)}" y1="${barY}" x2="${(barX + barPx).toFixed(1)}" y2="${barY}" stroke="#12201d" stroke-width="2.2"/>`);
  parts.push(`<text x="${(barX + barPx / 2).toFixed(1)}" y="${barY - 5}" text-anchor="middle" font-size="11" fill="#12201d">${escapeHtml(`${formatNumber(rawBar * unitScale, 2)} ${unitName}`)}</text>`);
  parts.push(`</svg>`);
  return parts.join("");
}

function wrapPngInVectorChromeSvg(dataUrl, title, width = 1600, height = 900) {
  if (!dataUrl) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="#ffffff"/>
    <image href="${dataUrl}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet"/>
  </svg>`;
}

/**
 * Compose four spatial Overview (`compare`) SVG strings (`Paths`, `Occupancy`,
 * `Flow`, `Polar`) into a single vector 2×2 `<svg>` sheet with collision-free
 * per-quadrant `id` / `url(#...)` prefixes.
 */
export function composeOverview2x2Svg(quadrants) {
  const valid = (quadrants || []).filter(([, svg]) => typeof svg === "string" && svg.includes("<svg"));
  if (!valid.length) return null;
  const cellW = 860;
  const cellH = 520;
  const headerH = 30;
  const pad = 20;
  const totalW = cellW * 2 + pad * 3;
  const totalH = (cellH + headerH) * 2 + pad * 3;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" font-family="system-ui, -apple-system, sans-serif">`,
    `<rect width="${totalW}" height="${totalH}" fill="#f8faf9"/>`,
  ];

  quadrants.forEach(([label, rawSvg], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + headerH + pad);
    parts.push(`<rect x="${x}" y="${y}" width="${cellW}" height="${cellH + headerH}" rx="6" fill="#ffffff" stroke="#d5dfd9" stroke-width="1.2"/>`);
    parts.push(`<text x="${x + 12}" y="${y + 20}" font-size="13" font-weight="700" fill="#12201d">${escapeHtml(label)}</text>`);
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

function singleSpatialSvg(view, renderer, product, ctx) {
  const {SpatialModule, byId, numberValue, formatNumber, effectiveDevicePixelRatio} = ctx;
  if (!product) return null;
  const grid = talkGrid(product, numberValue, effectiveDevicePixelRatio);
  if (typeof SpatialModule?.exportSpatialSvg === "function") {
    return SpatialModule.exportSpatialSvg(renderer, {
      columns: grid.columns,
      panelWidth: Math.round(numberValue("fig-panel-width", 1600) / 2),
      panelHeight: Math.round(numberValue("fig-panel-height", 900) / 2),
    });
  }
  if (typeof renderer?.exportSvg === "function") return renderer.exportSvg(product);
  if (view === "trajectory") return fallbackTrajectorySvg(renderer, product, byId, formatNumber);
  const png = snapshotSpatialRenderer(renderer, product, numberValue, effectiveDevicePixelRatio);
  return wrapPngInVectorChromeSvg(png, view, Math.round(grid.width), Math.round(grid.height));
}

function singleChartSvg(renderer, h, prod, cells, ctx) {
  const {ChartsModule, numberValue, effectiveDevicePixelRatio} = ctx;
  if (!renderer?.data) return null;
  const chartGrid = cells
    ? talkGrid({panelCount: cells}, numberValue, effectiveDevicePixelRatio)
    : (prod ? talkGrid(prod, numberValue, effectiveDevicePixelRatio) : {width: 2400, height: h * 2, columns: null});
  if (typeof ChartsModule?.exportChartSvg === "function") {
    return ChartsModule.exportChartSvg(renderer, {
      width: Math.round(chartGrid.width / 2),
      height: Math.round(chartGrid.height / 2),
      columns: prod ? chartGrid.columns : null,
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
    const svgText = composeOverview2x2Svg([
      ["Paths · Trajectory field", singleSpatialSvg("trajectory", trajectoryRenderer, products.trajectory, ctx)],
      ["Occupancy · Spatial density", singleSpatialSvg("occupancy", heatmapRenderer, products.heatmap, ctx)],
      ["Flow · Local direction field", singleSpatialSvg("direction", directionRenderer, products.direction, ctx)],
      ["Polar · Trial resultants", singleChartSvg(polarRenderer, 700, products.polar, null, ctx)],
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

export async function captureSelfContainedReport(ctx) {
  const {
    byId, shell, datasetHeader, products, lastSummary, currentRecipe,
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
    const sections = [
      ["Trajectory field", () => trajectoryImage],
      ["Occupancy", () => snapshotSpatialRenderer(heatmapRenderer, products.heatmap, numberValue, effectiveDevicePixelRatio)],
      ["Local direction", () => snapshotSpatialRenderer(directionRenderer, products.direction, numberValue, effectiveDevicePixelRatio)],
      ["Polar direction", () => snapshotChart(polarRenderer, numberValue, effectiveDevicePixelRatio, 700, products.polar)],
      ["ROI outcomes", () => snapshotChart(roiRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4)],
      ["Heading over time", () => snapshotChart(headingRenderer, numberValue, effectiveDevicePixelRatio, 700, products.heading)],
      ["Trial metrics", () => snapshotChart(metricsRenderer, numberValue, effectiveDevicePixelRatio, 700, null, 4)],
      ["Velocity", () => snapshotChart(velocityHistogram, numberValue, effectiveDevicePixelRatio, 430, null, 1)],
      ["Displacement", () => snapshotChart(displacementHistogram, numberValue, effectiveDevicePixelRatio, 430, null, 1)],
      ["Transition probability", () => products.transition ? snapshotSpatialRenderer(transitionRenderer, products.transition, numberValue, effectiveDevicePixelRatio) : null],
    ];
    const figures = [];
    for (const [title, capture] of sections) {
      setStatus("working", `Capturing ${title.toLowerCase()}`, "Preparing the self-contained report locally.");
      await new Promise(resolve => requestAnimationFrame(resolve));
      const image = capture();
      if (image) figures.push([title, image]);
    }
    const flowSnapshot = products.direction ? {
      nx: products.direction.nx, nz: products.direction.nz, x0: products.direction.x0,
      z0: products.direction.z0, bin: products.direction.bin,
      panelCount: products.direction.panelCount, panelNames: products.direction.panelNames,
      bounds: products.direction.bounds,
      angle: Array.from(products.direction.angle), strength: Array.from(products.direction.strength),
      abundance: Array.from(products.direction.abundance),
    } : null;
    const embeddedFlow = JSON.stringify(flowSnapshot).replaceAll("<", "\\u003c");
    const tableSections = [
      ["Target choices and exact binomial tests", byId("roi-choice-summary")?.innerHTML || ""],
      ["Observation windows", products.windows ? byId("windows-content")?.innerHTML || "" : ""],
      ["Inferential statistics", products.statistics ? byId("statistics-content")?.innerHTML || "" : ""],
      ["Retained summary table", byId("summary-table-host")?.querySelector(".summary-table-scroll")?.innerHTML || ""],
    ].filter(([, content]) => content);
    const counts = datasetHeader.counts;
    const embeddedRecipe = JSON.stringify(currentRecipe()).replaceAll("<", "\\u003c");
    const analyticalTables = JSON.stringify({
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
    const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>daarideepa native report</title>
    <style>body{margin:24px auto;max-width:1840px;padding:0 24px;color:#18221f;background:#f4f1ea;font:15px system-ui}h1,h2{font-family:Georgia,serif;font-weight:500}header{border-bottom:1px solid #ccc;padding-bottom:16px}.figure{margin:24px 0;padding:16px;background:#fffdf8;border:1px solid #d9d5ca;border-radius:12px;overflow:hidden}.figure h2{margin:0 0 6px}.figure-stage{position:relative;overflow:hidden;min-height:280px;border:1px solid #e5e1d8;background:#fff;cursor:grab;touch-action:none}.figure-stage:active{cursor:grabbing}.figure img{display:block;width:100%;height:auto;image-rendering:auto;transform-origin:0 0;will-change:transform;user-select:none}.figure-hint{display:block;margin:0 0 9px;color:#6b7672}#flow-live{display:block;width:100%;height:auto;background:#fff;border:1px solid #e5e1d8}small{color:#66716d}.statistics-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.statistics-card{padding:12px;border:1px solid #ddd;border-radius:8px}table{width:100%;border-collapse:collapse}th,td{padding:5px;border-top:1px solid #eee;text-align:left;font-size:12px}@media print{body{max-width:none;margin:0;padding:0;background:#fff}.figure{break-before:page;border:0;border-radius:0;margin:0;padding:12mm;overflow:visible}.figure-stage{min-height:0;overflow:visible;border:0}.figure img{max-width:100%;transform:none!important;page-break-inside:avoid}#flow-live{display:none}}</style>
    <header><h1><img src="${logoUrl}" alt="" width="48" height="48" style="vertical-align:middle;margin-right:10px">daarideepa analysis report</h1><p>${escapeHtml(datasetHeader.pattern)}</p><small>${formatCount(counts.retainedRows)} retained of ${formatCount(counts.sourceRows)} source rows · ${formatCount(counts.segments)} loaded segments · ${formatCount(lastSummary?.visibleSegments || 0)} visible segments · ${formatCount(counts.animals)} animals. Distribution displays use p99 upper limits; calculations retain outliers.</small></header>
    <script type="application/json" id="view-recipe">${embeddedRecipe}</script><script type="application/json" id="analysis-tables">${analyticalTables}</script>
    ${figures.map(([title, image]) => `<section class="figure"><h2>${escapeHtml(title)}</h2><small class="figure-hint">Drag to pan · wheel to zoom · double-click to reset</small><div class="figure-stage"><img draggable="false" src="${image}" alt="${escapeHtml(title)}"></div>${title === "Local direction" && flowSnapshot ? '<canvas id="flow-live" aria-label="Animated local direction field"></canvas>' : ""}</section>`).join("")}
    ${tableSections.map(([title, content]) => `<section class="figure"><h2>${escapeHtml(title)}</h2>${content}</section>`).join("")}
    <footer><small>Exported ${escapeHtml(new Date().toISOString())}. Images retain local pan and zoom; the flow field is animated from the exported binned vectors. No data leaves this file.</small></footer>
    <script>const FLOW=${embeddedFlow};document.querySelectorAll('.figure-stage').forEach(stage=>{const image=stage.querySelector('img');let scale=1,x=0,y=0,drag=null;const draw=()=>image.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';stage.addEventListener('wheel',event=>{event.preventDefault();const rect=stage.getBoundingClientRect(),next=Math.max(1,Math.min(8,scale*Math.exp(-event.deltaY*.001)));x=event.clientX-rect.left-(event.clientX-rect.left-x)*next/scale;y=event.clientY-rect.top-(event.clientY-rect.top-y)*next/scale;scale=next;draw()},{passive:false});stage.addEventListener('pointerdown',event=>{drag={x:event.clientX,y:event.clientY,ox:x,oy:y};stage.setPointerCapture(event.pointerId)});stage.addEventListener('pointermove',event=>{if(!drag)return;x=drag.ox+event.clientX-drag.x;y=drag.oy+event.clientY-drag.y;draw()});stage.addEventListener('pointerup',()=>drag=null);stage.addEventListener('dblclick',()=>{scale=1;x=0;y=0;draw()})});if(FLOW){const canvas=document.getElementById('flow-live'),cols=Math.min(2,FLOW.panelCount),rows=Math.ceil(FLOW.panelCount/cols),cellW=800,cellH=450;canvas.width=cols*cellW;canvas.height=rows*cellH;const ctx=canvas.getContext('2d'),cells=FLOW.nx*FLOW.nz,active=[];let max=1;for(const value of FLOW.abundance)max=Math.max(max,value||0);for(let i=0;i<FLOW.angle.length;i++){if(FLOW.angle[i]==null||!(FLOW.abundance[i]>0))continue;const copies=1+Math.floor(3*Math.sqrt(FLOW.abundance[i]/max));for(let n=0;n<copies;n++)active.push(i)}const particles=Array.from({length:Math.min(3500,active.length*2)},(_,i)=>({cell:active[i%active.length],phase:(i*.61803398875)%1,jitter:((i*16807)%997)/997-.5}));const bounds=FLOW.bounds,pad=34,plotW=cellW-pad*2,plotH=cellH-pad*2,centerX=(bounds.xmin+bounds.xmax)/2,centerZ=(bounds.zmin+bounds.zmax)/2,pixelsPerWorld=Math.min(plotW/Math.max(1e-9,bounds.xmax-bounds.xmin),plotH/Math.max(1e-9,bounds.zmax-bounds.zmin));function frame(time){ctx.fillStyle='rgba(255,255,255,.18)';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.lineCap='round';for(let panel=0;panel<FLOW.panelCount;panel++){const left=(panel%cols)*cellW+pad,top=Math.floor(panel/cols)*cellH+pad;ctx.fillStyle='#26332f';ctx.font='700 15px system-ui';ctx.fillText(FLOW.panelNames[panel]||'All data',left,top-10);ctx.strokeStyle='rgba(60,80,74,.12)';ctx.strokeRect(left,top,plotW,plotH)}for(const p of particles){const panel=Math.floor(p.cell/cells),local=p.cell%cells,ix=local%FLOW.nx,iz=Math.floor(local/FLOW.nx),angle=FLOW.angle[p.cell]*Math.PI/180,strength=FLOW.strength[p.cell]||0,age=(time*.00024+p.phase)%1,cx=FLOW.x0+(ix+.5)*FLOW.bin,cz=FLOW.z0+(iz+.5)*FLOW.bin,length=FLOW.bin*(.3+1.4*strength),dx=Math.sin(angle)*length,dz=Math.cos(angle)*length,left=(panel%cols)*cellW+pad,top=Math.floor(panel/cols)*cellH+pad,px=value=>left+plotW/2+(value-centerX)*pixelsPerWorld,py=value=>top+plotH/2-(value-centerZ)*pixelsPerWorld,x0=px(cx+dx*(age-.18)+p.jitter*FLOW.bin*.35),y0=py(cz+dz*(age-.18)+p.jitter*FLOW.bin*.35),x1=px(cx+dx*age+p.jitter*FLOW.bin*.35),y1=py(cz+dz*age+p.jitter*FLOW.bin*.35);ctx.strokeStyle='oklch(66% .135 '+(((FLOW.angle[p.cell]%360)+360)%360)+')';ctx.globalAlpha=.18+.55*strength;ctx.lineWidth=.7+1.2*Math.sqrt(FLOW.abundance[p.cell]/max);ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);ctx.stroke()}ctx.globalAlpha=1;requestAnimationFrame(frame)}if(active.length)requestAnimationFrame(frame)}</script>`;
    downloadBlob(new Blob([html], {type: "text/html"}), `daarideepa-report-${new Date().toISOString().slice(0, 10)}.html`);
    setStatus("ready", "Report exported", `${figures.length} figures embedded locally, including ${formatCount(trajectoryRenderer.lastSnapshotInk || 0)} sampled trajectory pixels.`);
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
