#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const STATIC_DIR = path.join(ROOT, "native_dashboard", "static");

function transpileEsmToCjs(source) {
  let modIdx = 0;
  let code = source.replace(/^\s*import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']\s*;?/gm, (_, list, spec) => {
    const bindings = list.split(",").map(s => s.trim()).filter(Boolean).map(item => {
      const parts = item.split(/\s+as\s+/);
      return parts.length === 2 ? `${parts[0].trim()}: ${parts[1].trim()}` : parts[0].trim();
    });
    return `const {${bindings.join(", ")}} = __require(${JSON.stringify(spec)});`;
  });
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']\s*;?/gm, (_, list, spec) => {
    const ref = `__reexp_${modIdx++}`;
    const lines = [`const ${ref} = __require(${JSON.stringify(spec)});`];
    for (const item of list.split(",").map(s => s.trim()).filter(Boolean)) {
      const parts = item.split(/\s+as\s+/);
      const src = parts[0].trim();
      const dst = (parts[1] || parts[0]).trim();
      lines.push(`Object.defineProperty(exports, ${JSON.stringify(dst)}, {enumerable: true, get: () => ${ref}[${JSON.stringify(src)}]});`);
    }
    return lines.join("\n");
  });
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*;?/gm, (_, list) => {
    const lines = [];
    for (const item of list.split(",").map(s => s.trim()).filter(Boolean)) {
      const parts = item.split(/\s+as\s+/);
      const src = parts[0].trim();
      const dst = (parts[1] || parts[0]).trim();
      lines.push(`Object.defineProperty(exports, ${JSON.stringify(dst)}, {enumerable: true, get: () => ${src}});`);
    }
    return lines.join("\n");
  });
  const exportedNames = [];
  code = code.replace(/^\s*export\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kw, name) => {
    exportedNames.push(name);
    return `${kw} ${name}`;
  });
  code = code.replace(/^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (_, kw, name) => {
    exportedNames.push(name);
    return `${kw} ${name}`;
  });
  for (const name of exportedNames) {
    code += `\nObject.defineProperty(exports, ${JSON.stringify(name)}, {enumerable: true, get: () => ${name}});`;
  }
  return code;
}

function createStaticEnv(globals = {}) {
  const context = vm.createContext({
    Intl,
    CustomEvent: globalThis.CustomEvent,
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => setTimeout(fn, 0),
    innerHeight: 900,
    ...globals,
  });
  const cache = new Map();
  function requireStatic(relPath) {
    const cleanRel = relPath.replace(/^\/static\//, "");
    if (cache.has(cleanRel)) return cache.get(cleanRel);
    const exportsObj = {};
    cache.set(cleanRel, exportsObj);
    const fullPath = path.join(STATIC_DIR, cleanRel);
    const raw = fs.readFileSync(fullPath, "utf8");
    const cjs = transpileEsmToCjs(raw);
    const fn = vm.runInContext(
      `(function(exports, __require) {\n${cjs}\n})`,
      context,
      {filename: cleanRel},
    );
    fn(exportsObj, spec => {
      if (spec.startsWith("/static/")) return requireStatic(spec.slice("/static/".length));
      return requireStatic(path.posix.normalize(path.posix.join(path.posix.dirname(cleanRel), spec)));
    });
    return exportsObj;
  }
  return {context, requireStatic};
}

function makeChartProto(Type, data, width = 1200, height = 760) {
  const instance = Object.create(Type.prototype);
  Object.assign(instance, {
    data,
    host: {clientWidth: width, clientHeight: height},
    fraction: 1,
    animalVisibility: null,
  });
  return instance;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
}

// 1. Zero-build module facades & removal of dead legacy classes
test("facades export full public contract and drop dead pre-ECharts renderers", () => {
  const renderersBytes = fs.statSync(path.join(STATIC_DIR, "renderers.js")).size;
  const echartsBytes = fs.statSync(path.join(STATIC_DIR, "echarts_renderers.js")).size;
  assert.ok(renderersBytes > 100, "renderers.js must exceed 100B for smoke_native.py");
  assert.ok(echartsBytes > 100, "echarts_renderers.js must exceed 100B for smoke_native.py");

  const {requireStatic} = createStaticEnv();
  const spatial = requireStatic("renderers.js");
  const charts = requireStatic("echarts_renderers.js");

  for (const sym of [
    "TrajectoryRenderer", "HeatmapRenderer", "DirectionRenderer", "TransitionRenderer",
    "NATIVE_PALETTE", "formatNumber", "setDisplayUnits", "effectiveDevicePixelRatio",
    "exportSpatialSvg", "drawPanelChrome", "drawPanelRois", "panelHasBilateralTargets",
  ]) {
    assert.ok(spatial[sym] !== undefined, `Missing spatial export: ${sym}`);
  }
  for (const dead of [
    "PolarRenderer", "HeadingRenderer", "MetricsRenderer",
    "RoiRenderer", "HistogramRenderer", "RawRenderer",
  ]) {
    assert.equal(spatial[dead], undefined, `Dead legacy class should be removed: ${dead}`);
  }
  for (const sym of [
    "EChartsPolarRenderer", "EChartsHeadingRenderer", "EChartsMetricsRenderer",
    "EChartsRoiRenderer", "EChartsHistogramRenderer", "compactLetters", "exportChartSvg",
  ]) {
    assert.ok(charts[sym] !== undefined, `Missing chart export: ${sym}`);
  }
});

// 2. P0 ROI Panel × Side fix (both flat v1 and nested #10 schemas + single-panel fallback)
test("EChartsRoiRenderer separates Panel x Side instead of pooling opposing treatments", () => {
  const {requireStatic} = createStaticEnv();
  const {EChartsRoiRenderer} = requireStatic("echarts_renderers.js");

  // Amber: 75% L / 25% R; Blue: 25% L / 75% R (4 animals per panel)
  const flatData = {
    panelCount: 2,
    panelNames: ["Amber choice", "Blue choice"],
    animalNames: ["Fly 1", "Fly 2", "Fly 3", "Fly 4"],
    animalCode: [0, 1, 2, 3, 0, 1, 2, 3],
    animalPanel: [0, 0, 0, 0, 1, 1, 1, 1],
    animalTrials: [8, 8, 8, 8, 8, 8, 8, 8],
    leftReachedCount: [6, 6, 6, 6, 2, 2, 2, 2],
    rightReachedCount: [2, 2, 2, 2, 6, 6, 6, 6],
    leftFraction: [0.75, 0.75, 0.75, 0.75, 0.25, 0.25, 0.25, 0.25],
    rightFraction: [0.25, 0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75],
    leftResidence: [4.2, 4.0, 4.4, 4.2, 1.1, 1.3, 1.2, 1.2],
    rightResidence: [1.2, 1.0, 1.4, 1.2, 4.1, 4.3, 4.2, 4.2],
    timeValues: [3.5, 9.0, 8.5, 3.2],
    timeSides: [0, 1, 0, 1],
    timePanels: [0, 0, 1, 1],
    timeAnimals: [0, 1, 2, 3],
    timeTrials: [1, 2, 1, 2],
    errorValues: [12, -35, 40, -10],
    errorSides: [0, 1, 0, 1],
    errorPanels: [0, 0, 1, 1],
    errorAnimals: [0, 1, 2, 3],
    errorTrials: [1, 2, 1, 2],
    choice: [
      {left: 24, right: 8, ambiguous: 0, neither: 0},
      {left: 8, right: 24, ambiguous: 0, neither: 0},
    ],
  };

  const chartFlat = makeChartProto(EChartsRoiRenderer, flatData);
  const optFlat = chartFlat.option();
  assert.deepEqual(
    Array.from(optFlat.xAxis[0].data),
    ["Amber choice · L", "Amber choice · R", "Blue choice · L", "Blue choice · R"],
  );
  const fracBox = optFlat.series.find(s => s.type === "boxplot" && s.yAxisIndex === 0);
  const medians = Array.from(fracBox.data, d => d.value[2]);
  assert.deepEqual(medians, [0.75, 0.25, 0.25, 0.75], "Opposing treatment preferences must NOT cancel to 0.50");
  assert.match(optFlat.title[0].subtext, /Amber choice: 24L\/8R.*Blue choice: 8L\/24R/);

  // Paired lines connect [0 -> 1] in Panel 0 and [2 -> 3] in Panel 1
  const pairedLines = optFlat.series.filter(s => s.type === "line" && s.yAxisIndex === 0);
  assert.equal(pairedLines.length, 8);
  assert.deepEqual(
    Array.from(pairedLines.slice(0, 2), s => [s.data[0].value[0], s.data[1].value[0]]),
    [[0, 1], [2, 3]],
  );

  // Nested #10 schema produces identical Panel × Side medians
  const nestedData = {
    panelCount: 2,
    panelNames: ["Amber choice", "Blue choice"],
    animalNames: ["Fly 1", "Fly 2", "Fly 3", "Fly 4"],
    panelAnimals: {
      panel: flatData.animalPanel,
      animal: flatData.animalCode,
      trials: flatData.animalTrials,
      leftReached: flatData.leftReachedCount,
      rightReached: flatData.rightReachedCount,
      leftFraction: flatData.leftFraction,
      rightFraction: flatData.rightFraction,
      leftResidence: flatData.leftResidence,
      rightResidence: flatData.rightResidence,
    },
    times: {
      values: flatData.timeValues,
      sides: flatData.timeSides,
      panel: flatData.timePanels,
      animal: flatData.timeAnimals,
      trial: flatData.timeTrials,
    },
    errors: {
      values: flatData.errorValues,
      sides: flatData.errorSides,
      panel: flatData.errorPanels,
      animal: flatData.errorAnimals,
      trial: flatData.errorTrials,
    },
  };
  const optNested = makeChartProto(EChartsRoiRenderer, nestedData).option();
  const nestedBox = optNested.series.find(s => s.type === "boxplot" && s.yAxisIndex === 0);
  assert.deepEqual(Array.from(nestedBox.data, d => d.value[2]), [0.75, 0.25, 0.25, 0.75]);

  // Single-panel fallback keeps ["Left", "Right"]
  const singleOpt = makeChartProto(EChartsRoiRenderer, {
    panelCount: 1,
    panelNames: ["Solo"],
    animalNames: ["Fly 1"],
    animalCode: [0],
    animalPanel: [0],
    leftFraction: [0.8],
    rightFraction: [0.2],
    leftResidence: [3],
    rightResidence: [1],
    timeValues: [], timeSides: [], timePanels: [], timeAnimals: [], timeTrials: [],
    errorValues: [], errorSides: [], errorPanels: [], errorAnimals: [], errorTrials: [],
  }).option();
  assert.deepEqual(Array.from(singleOpt.xAxis[0].data), ["Left", "Right"]);
});

// 3. Bug #9: Canvas ctx.textBaseline isolation across panels with scaleBar: true
test("drawPanelChrome isolates ctx.textBaseline so scaleBar never shifts Panel 1..N titles", () => {
  const {requireStatic} = createStaticEnv();
  const {drawPanelChrome} = requireStatic("renderers.js");

  const stateStack = [];
  const state = {textBaseline: "alphabetic", textAlign: "start", font: "", fillStyle: "", strokeStyle: ""};
  const texts = [];
  const ctx = new Proxy({}, {
    set(_, prop, val) { state[prop] = val; return true; },
    get(_, prop) {
      if (prop in state) return state[prop];
      if (prop === "save") return () => stateStack.push({...state});
      if (prop === "restore") return () => Object.assign(state, stateStack.pop() || {});
      if (prop === "fillText") return (text, x, y) => texts.push({text, x, y, baseline: state.textBaseline});
      return () => {};
    },
  });

  drawPanelChrome(
    ctx,
    900,
    600,
    {panelCount: 3, panelNames: ["Panel Zero", "Panel One", "Panel Two"]},
    {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    {scaleBar: true},
  );

  const p0 = texts.find(t => t.text === "Panel Zero");
  const p1 = texts.find(t => t.text === "Panel One");
  const p2 = texts.find(t => t.text === "Panel Two");
  assert.ok(p0 && p1 && p2, "Expected all three panel titles to be drawn");
  assert.equal(p0.baseline, "top");
  assert.equal(p1.baseline, "top", "Panel 1 title baseline must not inherit 'bottom' from Panel 0 scaleBar");
  assert.equal(p2.baseline, "top", "Panel 2 title baseline must not inherit 'bottom' from Panel 1 scaleBar");
  assert.equal(p0.y, p1.y, "Top-row panel titles must align at identical Y");
  assert.equal(stateStack.length, 0, "Every ctx.save() must have a matching ctx.restore()");
});

// 4. Bug #6: Spurious L-first / R-first choice badges omitted on single-landmark scenes
test("drawPanelRois only draws L-first / R-first badges when panel has bilateral targets", () => {
  const {requireStatic} = createStaticEnv();
  const {drawPanelRois, panelHasBilateralTargets} = requireStatic("renderers.js");

  const runRoiDraw = data => {
    const texts = [];
    let arcs = 0;
    const ctx = new Proxy({}, {
      set: () => true,
      get(_, prop) {
        if (prop === "fillText") return text => texts.push(text);
        if (prop === "arc") return () => { arcs += 1; };
        if (prop === "measureText") return text => ({width: String(text).length * 6});
        return () => {};
      },
    });
    drawPanelRois(ctx, 800, 500, data, {xmin: -50, xmax: 50, zmin: -50, zmax: 50});
    return {texts, arcs};
  };

  // Single-landmark Homing scene (x = 12, no left counterpart)
  const singleTargetData = {
    panelCount: 1,
    rois: [{panel: 0, x: 12, z: 25, reach: 8, side: "right"}],
    roiCounts: {left: [0], right: [18]},
  };
  assert.equal(panelHasBilateralTargets(singleTargetData, 0), false);
  const singleRes = runRoiDraw(singleTargetData);
  assert.equal(singleRes.arcs, 1, "Single landmark circle must still render");
  assert.ok(
    !singleRes.texts.some(t => /L-first|R-first/.test(t)),
    `Single-landmark scene must not emit L-first/R-first badge, got ${JSON.stringify(singleRes.texts)}`,
  );

  // Bilateral two-choice scene
  const bilateralData = {
    panelCount: 1,
    rois: [
      {panel: 0, x: -20, z: 25, reach: 8, side: "left"},
      {panel: 0, x: 20, z: 25, reach: 8, side: "right"},
    ],
    roiCounts: {left: [15], right: [5]},
  };
  assert.equal(panelHasBilateralTargets(bilateralData, 0), true);
  const biRes = runRoiDraw(bilateralData);
  assert.equal(biRes.arcs, 2);
  assert.ok(biRes.texts.some(t => t.includes("L-first 15 (75%)")));
  assert.ok(biRes.texts.some(t => t.includes("R-first 5 (25%)")));
});

// 5. Bug #13: Heatmap / Transition right-gutter colorbar stays outside spatial panes
test("HeatmapRenderer docks shared colorbar in dedicated right gutter clear of right ROI rings", () => {
  const {requireStatic} = createStaticEnv();
  const {HeatmapRenderer, panelLayout, panelPane} = requireStatic("renderers.js");

  const hm = Object.create(HeatmapRenderer.prototype);
  hm.width = 440;
  hm.height = 320;
  hm.view = {xmin: -50, xmax: 50, zmin: -50, zmax: 50};
  hm.data = {
    panelCount: 2,
    panelNames: ["P0", "P1"],
    nx: 4, nz: 4, x0: -50, z0: -50, bin: 25,
    time: new Float32Array(32).fill(5),
    count: new Uint32Array(32).fill(5),
    rois: [
      {panel: 1, x: -35, z: 0, reach: 12, side: "left"},
      {panel: 1, x: 35, z: 0, reach: 12, side: "right"},
    ],
  };

  const reserve = hm.rightReserve();
  assert.ok(reserve >= 50, `Expected positive right gutter reserve, got ${reserve}`);
  const layout = panelLayout(hm.width, hm.height, 2, 0, reserve);
  const rightPane = panelPane(layout, 1);
  assert.ok(
    rightPane.right <= hm.width - reserve + 1e-6,
    "Right spatial pane must end strictly left of reserved colorbar gutter",
  );
});

// 6. Bug #8: Metrics label truncation, row clearance, boundary Y-tick clash suppression & activeMask
test("EChartsMetricsRenderer truncates long labels, suppresses clipped max tick, and skips n=0 letters", () => {
  const {requireStatic} = createStaticEnv();
  const {EChartsMetricsRenderer} = requireStatic("echarts_renderers.js");

  const longNames = Array.from(
    {length: 5},
    (_, i) => `RunData_2026_11_ExperimentCondition_LongVariantName_${i}`,
  );
  // Panel 4 has 0 observations; Panel 0 has an extreme P99 outlier so clipped > 0
  const values = Array.from({length: 100}, (_, i) => (i === 99 ? 5000 : 10 + (i % 20)));
  const data = {
    panelCount: 5,
    panelNames: longNames,
    animalNames: ["Fly A"],
    distance: values,
    displacement: values,
    speed: values,
    tortuosity: values.map(v => 1 + v * 0.01),
    panel: values.map((_, i) => i % 4), // panels 0..3 populated; panel 4 empty (n=0)
    animal: values.map(() => 0),
    replicate: values,
    trial: values,
    step: values.map(() => 1),
  };

  const chart = makeChartProto(EChartsMetricsRenderer, data, 1100, 720);
  chart.statistics = {
    metrics: [{
      metric: "distance",
      pairwise: [{first: 0, second: 1, adjustedP: 0.001}],
    }],
  };
  const opt = chart.option();

  assert.equal(opt.xAxis[0].axisLabel.rotate, 22, "5-panel metrics should rotate X labels");
  const formatted0 = opt.xAxis[0].axisLabel.formatter(longNames[0], 0);
  const firstLine = formatted0.split("\n")[0];
  assert.ok(firstLine.length <= 23 && firstLine.endsWith("…"), `Expected truncated label, got ${firstLine}`);
  assert.equal(opt.xAxis[0].data[0], longNames[0], "Raw full panel name must remain in xAxis.data for tooltips");

  const formattedEmpty = opt.xAxis[0].axisLabel.formatter(longNames[4], 4);
  assert.ok(!/\n[A-Z]/.test(formattedEmpty), `Empty n=0 panel must not get compact letter: ${formattedEmpty}`);

  assert.equal(opt.yAxis[0].axisLabel.showMaxLabel, false, "Clipped P99 axis must suppress duplicate max boundary tick");
  assert.equal(opt.yAxis[0].min, undefined, "Metrics Y axis must not lock min: 0");

  // Row 0 bottom clearance vs Row 1 title top
  const row0Bottom = opt.grid[0].top + opt.grid[0].height;
  const row1TitleTop = opt.title[2].top;
  assert.ok(row1TitleTop - row0Bottom >= 60, `Expected >=60px clearance for rotated labels, got ${row1TitleTop - row0Bottom}`);
});

// 7. Bugs #13 & #14: Polar 0°-centered sectors, 2-decimal R, and compact legend clearance
test("EChartsPolarRenderer centers sectors on 0 deg, formats R to 2 decimals, and avoids toolbox overlap", () => {
  const {requireStatic} = createStaticEnv();
  const {EChartsPolarRenderer} = requireStatic("echarts_renderers.js");

  const data = {
    panelCount: 2,
    panelNames: ["Directed", "Empty"],
    animalNames: ["Fly 1"],
    angle: [-4, 0, 4],
    r: [0.95, 0.95, 0.95],
    weight: [10, 10, 10],
    panel: [0, 0, 0],
    animal: [0, 0, 0],
    sample: [0.2, 0.4, 0.6],
    color: [0, 0, 0],
    replicate: [1, 2, 3],
    trial: [1, 2, 3],
    step: [1, 1, 1],
    populationAngle: [0, NaN],
    populationR: [0.996, 0],
    mode: "histogram",
  };

  const chartWide = makeChartProto(EChartsPolarRenderer, data, 1200, 760);
  chartWide.radialMax = 1;
  chartWide.statistics = {polar: {pairwise: [{first: 0, second: 1, adjustedP: 0.01}]}};
  const optWide = chartWide.option();

  const histPoints = optWide.series[0].data;
  const atZero = histPoints.find(pt => pt[1] === 0);
  const atPlusTen = histPoints.find(pt => pt[1] === 10);
  const atMinusTen = histPoints.find(pt => pt[1] === -10);
  assert.ok(atZero && atZero[0] > 0, "Angles [-4, 0, +4] must accumulate into the 0° sector");
  assert.equal(atPlusTen[0], 0);
  assert.equal(atMinusTen[0], 0);
  assert.equal(histPoints[0][0], histPoints[histPoints.length - 1][0], "Closed polar loop endpoints must match");

  // Vectors mode checks R formatting (2 decimals: 0.95 and 1.00, never integer 1) and compact vs wide legend
  assert.match(optWide.title[0].subtext, /R=0\.95/);
  data.mode = "vectors";
  const vecWide = chartWide.option();
  assert.ok(vecWide.legend.right >= 136, "Wide polar legend must reserve >=136px right clearance for toolbox");
  assert.match(vecWide.title[0].subtext, /R=0\.95/);
  const nearOneOpt = makeChartProto(EChartsPolarRenderer, {
    ...data,
    angle: [0, 0],
    r: [0.996, 0.996],
    weight: [10, 10],
    panel: [0, 0],
    animal: [0, 0],
    sample: [0.2, 0.4],
  }, 1200, 760).option();
  assert.match(nearOneOpt.title[0].subtext, /R=1\.00/, "R near 1 must keep 2 decimals (1.00, never integer 1)");
  assert.ok(!vecWide.title[1].text.includes(" · A") && !vecWide.title[1].text.includes(" · B"),
    `Empty polar panel must not receive compact letter: ${vecWide.title[1].text}`);

  const rayTip = vecWide.tooltip.formatter({
    seriesName: "Fly 1",
    data: vecWide.series.find(s => s.name === "Fly 1" && s.type === "scatter").data[0],
  });
  assert.match(rayTip, /0\.95/);

  const chartCompact = makeChartProto(EChartsPolarRenderer, data, 440, 340);
  chartCompact.radialMax = 1;
  const vecCompact = chartCompact.option();
  assert.equal(vecCompact.legend.bottom, 4, "Compact Overview polar pane must dock legend at bottom");
});

// 8. Click-to-inspect segment bridge & Vector SVG export helpers
test("click-to-inspect dispatches daarideepa:select-segment and SVG exporters emit crisp vector markup", () => {
  let clickHandler = null;
  let lastSvgOption = null;
  const mockEcharts = {
    init(_el, _theme, opts) {
      return {
        on(evt, fn) { if (evt === "click") clickHandler = fn; },
        setOption(opt) { if (opts?.renderer === "svg") lastSvgOption = opt; },
        getOption: () => ({}),
        getWidth: () => 800,
        getHeight: () => 500,
        resize() {},
        dispatchAction() {},
        renderToSVGString: () => '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><g id="chart"/></svg>',
        dispose() {},
      };
    },
  };

  const {requireStatic} = createStaticEnv({echarts: mockEcharts});
  const {TrajectoryRenderer, HeatmapRenderer, DirectionRenderer, exportSpatialSvg} = requireStatic("renderers.js");
  const {EChartsMetricsRenderer, EChartsPolarRenderer, exportChartSvg} = requireStatic("echarts_renderers.js");

  const events = [];
  const host = {
    clientWidth: 800,
    clientHeight: 500,
    addEventListener() {},
    getBoundingClientRect: () => ({left: 0, top: 0, bottom: 500}),
    dispatchEvent(evt) { events.push(evt); return true; },
  };

  const metricsChart = new EChartsMetricsRenderer(host);
  metricsChart.setData({
    panelCount: 1,
    panelNames: ["P0"],
    animalNames: ["Fly 1"],
    panel: [0], animal: [0],
    distance: [42], displacement: [30], speed: [5], tortuosity: [1.4],
    replicate: [1], trial: [3], step: [1],
    segmentIndex: [17],
  });
  const obsSeries = metricsChart.option().series.find(s => s.name === "Fly 1");
  assert.equal(obsSeries.cursor, "pointer");
  assert.equal(obsSeries.data[0].seg, 17);
  clickHandler({data: obsSeries.data[0]});
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "daarideepa:select-segment");
  assert.equal(events[0].detail.seg, 17);

  // Polar ray segmentIndex
  const polarProto = makeChartProto(EChartsPolarRenderer, {
    panelCount: 1, panelNames: ["P0"], animalNames: ["Fly 1"],
    angle: [30], r: [0.85], weight: [12], panel: [0], animal: [0],
    sample: [0.5], color: [0], replicate: [1], trial: [2], step: [1],
    segmentIndex: [29],
    populationAngle: [30], populationR: [0.85], mode: "vectors",
  });
  polarProto.radialMax = 1;
  const polarScatter = polarProto.option().series.find(s => s.name === "Fly 1" && s.type === "scatter");
  assert.equal(polarScatter.cursor, "pointer");
  assert.equal(polarScatter.data[0].seg, 29);

  // Chart SVG export
  const chartSvg = exportChartSvg(metricsChart, {width: 960, height: 600});
  assert.ok(chartSvg.startsWith("<svg") && chartSvg.endsWith("</svg>"));
  assert.equal(lastSvgOption.toolbox.show, false, "Exported SVG must hide interactive toolbox");

  // Spatial SVG export (Trajectory, Heatmap, Direction)
  const traj = Object.assign(Object.create(TrajectoryRenderer.prototype), {
    width: 640, height: 480, fraction: 1, timeLimit: Infinity,
    ringEnabled: false, dimNonFlying: false,
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1,
      panelNames: ["Choice Arena"],
      links: 2,
      vertices: new Float32Array([-10, -10, 0, 10, 0, 10, 15, 25]),
      colors: new Uint8Array([0, 0, 1, 1]),
      panels: new Uint16Array([0, 0, 0, 0]),
      samples: new Float32Array([0.2, 0.2, 0.6, 0.6]),
      times: new Float32Array([0.0, 1.0, 1.0, 2.5]),
      segments: new Int32Array([0, 0, 0, 0]),
      rois: [
        {panel: 0, x: -20, z: 25, reach: 8, side: "left"},
        {panel: 0, x: 20, z: 25, reach: 8, side: "right"},
      ],
      roiCounts: {left: [6], right: [2]},
    },
  });
  const trajSvg = exportSpatialSvg(traj, {width: 1000, height: 700});
  assert.ok(trajSvg.startsWith("<?xml") && trajSvg.includes("<path clip-path=\"url(#pane-clip-0)\" d=\"M"));
  assert.ok(trajSvg.includes("L-first 6 (75%)"));
  assert.equal(traj.width, 640, "exportSpatialSvg must not mutate live renderer dimensions");

  const heat = Object.assign(Object.create(HeatmapRenderer.prototype), {
    width: 640, height: 480, metric: "time", scale: "linear",
    valueRange: {lo: 0, hi: 8},
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1, panelNames: ["Occupancy"],
      nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
      time: new Float32Array([0, 2, 4, 8]),
      count: new Uint32Array([0, 2, 4, 8]),
    },
  });
  const heatSvg = exportSpatialSvg(heat);
  assert.ok(heatSvg.includes("shape-rendering=\"crispEdges\"") && heatSvg.includes("<linearGradient"));

  const dir = Object.assign(Object.create(DirectionRenderer.prototype), {
    width: 640, height: 480, abundanceHi: 10,
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1, panelNames: ["Flow"],
      nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
      abundance: new Uint32Array([5, 0, 0, 8]),
      angle: new Float32Array([0, 0, 0, 45]),
      strength: new Float32Array([0.8, 0, 0, 0.9]),
    },
  });
  const dirSvg = exportSpatialSvg(dir);
  assert.ok(dirSvg.includes("<path d=\"M") && dirSvg.includes("Flow"));
});

console.log(`PASS: ${passed} renderer & chart test suites succeeded.`);
