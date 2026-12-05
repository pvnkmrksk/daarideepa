#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const STATIC_DIR = path.join(ROOT, "native_dashboard", "static");
const ECHARTS_PATH = path.join(STATIC_DIR, "vendor", "echarts.min.js");
const realEcharts = require(ECHARTS_PATH);

async function loadEsmNamespace(relEntry, extraGlobals = {}) {
  const ctx = vm.createContext({
    Intl,
    echarts: realEcharts,
    CustomEvent: globalThis.CustomEvent,
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => setTimeout(fn, 0),
    innerHeight: 900,
    ...extraGlobals,
  });
  const cache = new Map();
  function getModule(relPath) {
    const clean = relPath.replace(/^\/static\//, "");
    if (cache.has(clean)) return cache.get(clean);
    const src = fs.readFileSync(path.join(STATIC_DIR, clean), "utf8");
    const mod = new vm.SourceTextModule(src, {context: ctx, identifier: clean});
    cache.set(clean, mod);
    return mod;
  }
  function linker(spec, referencingModule) {
    if (spec.startsWith("/static/")) return getModule(spec.slice("/static/".length));
    return getModule(
      path.posix.normalize(path.posix.join(path.posix.dirname(referencingModule.identifier), spec)),
    );
  }
  const rootMod = getModule(relEntry);
  await rootMod.link(linker);
  await rootMod.evaluate();
  return {ns: rootMod.namespace, getModule, linker, ctx};
}

function makeHost(width = 1024, height = 728, inCleanShell = false) {
  return {
    clientWidth: width,
    clientHeight: height,
    addEventListener() {},
    closest: sel => (sel === ".clean-mode" && inCleanShell ? {} : null),
    getBoundingClientRect: () => ({left: 0, top: 0, width, height, bottom: height}),
  };
}

function makeProto(Type, data, width = 1024, height = 728, extra = {}) {
  const inst = Object.create(Type.prototype);
  return Object.assign(inst, {
    data,
    host: makeHost(width, height),
    fraction: 1,
    animalVisibility: null,
    ...extra,
  });
}

function extractSvgTexts(svg) {
  return [...svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]);
}

async function main() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
  }

  // 1. V8 SourceTextModule linking + base spines, outward ticks, typography & isPublicationMode
  await test("charts/base.js exports isPublicationMode, #3d504b spines, 4.5px outward ticks, and 11.5/12.5px typography", async () => {
    let htmlClean = false;
    const mockDoc = {
      documentElement: {
        classList: {contains: cls => cls === "clean-mode" && htmlClean},
      },
    };
    const {ns: baseNs, getModule, linker} = await loadEsmNamespace("charts/base.js", {document: mockDoc});
    const facadeMod = getModule("echarts_renderers.js");
    await facadeMod.link(linker);
    await facadeMod.evaluate();
    const facade = facadeMod.namespace;

    assert.equal(typeof baseNs.isPublicationMode, "function");
    assert.equal(typeof facade.isPublicationMode, "function");
    assert.equal(baseNs.AXIS_LINE, "#3d504b");
    assert.equal(baseNs.GRID, "rgba(22, 36, 32, 0.065)");

    // Publication mode detection: exportMode, documentElement.clean-mode, host.closest('.clean-mode')
    assert.equal(baseNs.isPublicationMode({}), false);
    assert.equal(baseNs.isPublicationMode({exportMode: true}), true);
    htmlClean = true;
    assert.equal(baseNs.isPublicationMode({exportMode: false}), true);
    htmlClean = false;
    assert.equal(baseNs.isPublicationMode({host: makeHost(800, 600, true)}), true);

    // Axis spine, outward ticks, gridlines & label typography in live vs exportMode
    const liveAxis = baseNs.axisBase({exportMode: false});
    assert.equal(liveAxis.axisLine.lineStyle.color, "#3d504b");
    assert.equal(liveAxis.axisLine.lineStyle.width, 1.15);
    assert.equal(liveAxis.axisLine.onZero, false);
    assert.equal(liveAxis.axisTick.show, true);
    assert.equal(liveAxis.axisTick.inside, false);
    assert.equal(liveAxis.axisTick.length, 4.5);
    assert.equal(liveAxis.axisTick.lineStyle.color, "#3d504b");
    assert.equal(liveAxis.axisTick.lineStyle.width, 1.1);
    assert.equal(liveAxis.splitLine.lineStyle.color, "rgba(22, 36, 32, 0.065)");
    assert.deepEqual(Array.from(liveAxis.splitLine.lineStyle.type), [3, 3]);
    assert.equal(liveAxis.axisLabel.color, "#1f302b");
    assert.equal(liveAxis.axisLabel.fontSize, 11.5);
    assert.match(liveAxis.axisLabel.fontFamily, /^Inter, -apple-system, Helvetica Neue, sans-serif$/);

    const exportAxis = baseNs.axisBase({exportMode: true});
    assert.equal(exportAxis.axisLabel.fontSize, 12.5);

    // 49-point smooth KDE violin profile
    const kde = baseNs.densityProfile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(kde.points.length, 49);
  });

  // 2. Metrics: adaptive markers, 49-pt violins, 1.5px IQR boxes, 2.6px #111e1b medians, Clean/Export purity & a-d tags
  await test("EChartsMetricsRenderer scales adaptive white-rimmed markers, 49-pt violins, 2.6px medians, and strips chrome in Clean/Export mode", async () => {
    let htmlClean = false;
    const mockDoc = {
      documentElement: {classList: {contains: cls => cls === "clean-mode" && htmlClean}},
    };
    const {ns} = await loadEsmNamespace("echarts_renderers.js", {document: mockDoc});

    const buildMetricsPayload = groupN => {
      const total = groupN * 2;
      const vals = Array.from({length: total}, (_, i) => (i === total - 1 && groupN > 40 ? 9999 : 10 + (i % 25)));
      return {
        panelCount: 2,
        panelNames: ["Control", "Stimulus"],
        animalNames: ["Fly A", "Fly B"],
        panel: vals.map((_, i) => i % 2),
        animal: vals.map((_, i) => (i >> 1) % 2),
        distance: vals,
        displacement: vals.map(v => v * 0.7),
        speed: vals.map(v => v * 0.2),
        tortuosity: vals.map((_, i) => 1.05 + (i % 15) * 0.02),
        replicate: vals.map((_, i) => i + 1),
        trial: vals.map((_, i) => i + 1),
        step: vals.map(() => 1),
      };
    };

    // Adaptive marker symbolSize tiers: <=30 -> 5.6, <=120 -> 4.4, >120 -> 3.3
    for (const [groupN, expectedSize] of [[12, 5.6], [60, 4.4], [160, 3.3]]) {
      const m = makeProto(ns.EChartsMetricsRenderer, buildMetricsPayload(groupN));
      const opt = m.option();
      const dotSeries = opt.series.find(s => s.name === "Fly A" && s.xAxisIndex === 0);
      assert.equal(dotSeries.symbolSize, expectedSize, `Expected symbolSize ${expectedSize} for groupN=${groupN}`);
      assert.equal(dotSeries.itemStyle.borderColor, "rgba(255,255,255,0.88)");
      assert.equal(dotSeries.itemStyle.borderWidth, 0.85);
      assert.equal(dotSeries.itemStyle.opacity, 0.82);

      // Verify custom renderItem circle also draws white rim + exact radius
      const circleShape = dotSeries.renderItem(
        {coordSys: {x: 0, y: 0, width: 400, height: 300}},
        {coord: ([x, y]) => [50 + x * 80, 200 - y], value: idx => [0, 20, 3][idx]},
      );
      assert.equal(circleShape.shape.r, expectedSize * 0.5);
      assert.equal(circleShape.style.stroke, "rgba(255,255,255,0.88)");
      assert.equal(circleShape.style.lineWidth, 0.85);
      assert.equal(circleShape.style.opacity, 0.82);
    }

    // Violin (49-pt, 1.4px stroke, 0.16 fill), Boxplot (1.5px border), Median crossbar (2.6px #111e1b)
    const chart = makeProto(ns.EChartsMetricsRenderer, buildMetricsPayload(50));
    chart.statistics = {
      metrics: [{metric: "distance", omnibus: {p: 0.002}, pairwise: [{first: 0, second: 1, adjustedP: 0.004}]}],
    };
    const liveOpt = chart.option();
    assert.equal(liveOpt.toolbox.show, true);
    assert.ok(liveOpt.dataZoom.every(dz => dz.show === true));
    assert.equal(liveOpt.title[0].textStyle.fontSize, 13);
    assert.equal(liveOpt.title[0].textStyle.fontWeight, 650);
    assert.equal(liveOpt.title[0].textStyle.color, "#111e1b");

    const violinSeries = liveOpt.series.find(s => s.type === "custom" && s.z === 1 && s.xAxisIndex === 0);
    const poly = violinSeries.renderItem(
      {dataIndex: 0, coordSys: {x: 0, y: 0, width: 400, height: 300}},
      {coord: ([x, y]) => [80 + x * 100, 250 - y]},
    );
    assert.equal(poly.shape.points.length, 98, "49-point KDE violin must emit 98 left+right polygon vertices");
    assert.equal(poly.style.lineWidth, 1.4);
    assert.match(poly.style.fill, /0\.16/);

    const boxSeries = liveOpt.series.find(s => s.type === "boxplot" && s.xAxisIndex === 0);
    assert.equal(boxSeries.itemStyle.borderWidth, 1.5);

    const medSeries = liveOpt.series.find(s => s.type === "custom" && s.z === 6 && s.xAxisIndex === 0);
    const medGroup = medSeries.renderItem(
      {dataIndex: 0, coordSys: {x: 0, y: 0, width: 400, height: 300}},
      {coord: ([x, y]) => [80 + x * 100, 200 - y]},
    );
    const medBar = medGroup.type === "group" ? medGroup.children[0] : medGroup;
    assert.equal(medBar.style.stroke, "#111e1b");
    assert.equal(medBar.style.lineWidth, 2.6);

    // Clean mode hides toolbox & slider scrollbars, strips UI hints, adds a/b/c/d tags, and drops legend arrows
    htmlClean = true;
    const cleanOpt = chart.option();
    assert.equal(cleanOpt.toolbox.show, false);
    assert.ok(cleanOpt.dataZoom.every(dz => dz.show === false), "All slider dataZoom bars must hide in Clean mode");
    assert.equal(cleanOpt.legend.type, "plain", "Fitting legend items must switch to plain (no pagination arrows)");
    for (const t of cleanOpt.title) {
      assert.ok(!/scroll|drag|zoom|reset/i.test(t.subtext), `Clean subtitle must strip UI instructions: ${t.subtext}`);
    }
    assert.match(cleanOpt.title[0].subtext, /KW p = 0\.002 · cm · P99 display \(\+1 above\)/);
    const tagChars = Array.from((cleanOpt.graphic || []).filter(g => g.panelTag), g => g.style.text);
    assert.deepEqual(tagChars, ["a", "b", "c", "d"]);
    for (const g of cleanOpt.graphic.filter(item => item.panelTag)) {
      assert.equal(g.style.fill, "#111e1b");
      assert.match(g.style.font, /^700 13\.5px /);
    }
    htmlClean = false;

    // SVG export sets exportMode = true automatically and restores afterward
    const svg = ns.exportChartSvg(chart, {width: 1280, height: 910});
    assert.equal(Boolean(chart.exportMode), false, "exportChartSvg must restore exportMode");
    assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"));
    assert.ok(!/scroll or drag|zoom Y|Save PNG|Reset zoom/i.test(svg));
    const svgTexts = extractSvgTexts(svg);
    for (const letter of ["a", "b", "c", "d"]) {
      assert.ok(svgTexts.includes(letter), `Metrics SVG missing subplot tag '${letter}'`);
    }
  });

  // 3. Targets (ROI): 1.15px paired lines (0.36 opacity) + 5.8px white-rimmed dots, adaptive dots, 0° ref line & a-d tags
  await test("EChartsRoiRenderer renders crisp paired slopes, 5.8px white-rimmed dots, and clean export SVG", async () => {
    const {ns} = await loadEsmNamespace("echarts_renderers.js");
    const roiData = {
      panelCount: 2,
      panelNames: ["Amber", "Blue"],
      animalNames: ["Fly 1", "Fly 2", "Fly 3"],
      animalCode: [0, 1, 2, 0, 1, 2],
      animalPanel: [0, 0, 0, 1, 1, 1],
      animalTrials: [10, 10, 10, 10, 10, 10],
      leftReachedCount: [8, 7, 6, 2, 3, 2],
      rightReachedCount: [2, 3, 4, 8, 7, 8],
      leftFraction: [0.8, 0.7, 0.6, 0.2, 0.3, 0.2],
      rightFraction: [0.2, 0.3, 0.4, 0.8, 0.7, 0.8],
      leftResidence: [4.5, 4.1, 3.8, 1.0, 1.3, 1.1],
      rightResidence: [1.1, 1.2, 1.5, 4.4, 4.0, 4.2],
      timeValues: [2.5, 3.1, 4.0, 5.2, 6.8, 7.5, 2.9, 3.4],
      timeSides: [0, 0, 1, 1, 0, 0, 1, 1],
      timePanels: [0, 0, 0, 0, 1, 1, 1, 1],
      timeAnimals: [0, 1, 2, 0, 1, 2, 0, 1],
      timeTrials: [1, 2, 3, 4, 1, 2, 3, 4],
      errorValues: [-25, -10, 15, 30, 20, -18, -5, 8],
      errorSides: [0, 0, 1, 1, 0, 0, 1, 1],
      errorPanels: [0, 0, 0, 0, 1, 1, 1, 1],
      errorAnimals: [0, 1, 2, 0, 1, 2, 0, 1],
      errorTrials: [1, 2, 3, 4, 1, 2, 3, 4],
      choice: [
        {left: 21, right: 9, ambiguous: 0, neither: 0},
        {left: 7, right: 23, ambiguous: 0, neither: 0},
      ],
    };

    const roi = makeProto(ns.EChartsRoiRenderer, roiData);
    const opt = roi.option();
    const fracLines = opt.series.filter(s => s.type === "line" && s.xAxisIndex === 0);
    const resLines = opt.series.filter(s => s.type === "line" && s.xAxisIndex === 1);
    assert.equal(fracLines.length, 6);
    assert.equal(resLines.length, 6);
    for (const s of [...fracLines, ...resLines]) {
      assert.equal(s.lineStyle.width, 1.15);
      assert.equal(s.lineStyle.opacity, 0.36);
      assert.equal(s.symbolSize, 5.8);
      assert.equal(s.itemStyle.borderColor, "rgba(255,255,255,0.88)");
    }
    const errBox = opt.series.find(s => s.type === "boxplot" && s.xAxisIndex === 3);
    assert.equal(errBox.itemStyle.borderWidth, 1.5);
    assert.equal(errBox.markLine.lineStyle.width, 1.15);
    assert.equal(errBox.markLine.data[0].yAxis, 0);

    const svg = ns.exportChartSvg(roi, {width: 1280, height: 910});
    assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"));
    assert.ok(!/scroll or drag|double-click resets/i.test(svg));
    const texts = extractSvgTexts(svg);
    for (const letter of ["a", "b", "c", "d"]) {
      assert.ok(texts.includes(letter), `Targets SVG missing subplot tag '${letter}'`);
    }

    // Regression: rightmost median label on 1024px stage never appends "(n=...)" or overflows 1024px
    const roiExport = makeProto(ns.EChartsRoiRenderer, roiData, 1024, 728, {exportMode: true});
    const roiExportOpt = roiExport.option();
    const xLabelSample = roiExportOpt.xAxis[2].axisLabel.formatter("Blue · R", 3);
    assert.match(xLabelSample, /^Blue · R\nn=\d+$/, "X-axis category label must place n=... on second line");
    const medCustom = roiExportOpt.series.filter(s => s.type === "custom" && s.z === 6);
    assert.equal(medCustom.length, 4);
    const rightGrid = roiExportOpt.grid[3];
    const rightCatX = rightGrid.left + rightGrid.width * (3.5 / 4);
    const renderedRightMed = medCustom[3].renderItem(
      {dataIndex: 3, coordSys: {x: rightGrid.left, y: rightGrid.top, width: rightGrid.width, height: rightGrid.height}},
      {coord: () => [rightCatX, rightGrid.top + rightGrid.height * 0.5]},
    );
    const medTextNode = renderedRightMed.children[1];
    assert.ok(!medTextNode.style.text.includes("(n="), `Median label must be compact without (n=...): ${medTextNode.style.text}`);
    const estRightEdge = medTextNode.style.x + medTextNode.style.text.length * 6.4;
    assert.ok(estRightEdge <= 1020, `Rightmost median text must stay inside 1024px stage (got ${estRightEdge})`);
  });

  // 4. Polar: 45° ticks (0..180..-45), 4px outward ticks, 1.2px #3d504b outer ring, 1.35px rays, 5.4px tips, 3.0px mean & 8.5px median
  await test("EChartsPolarRenderer emits 45 deg outward ticks, 1.2px outer ring, 3.0px mean vector, and multi-panel tags", async () => {
    const {ns} = await loadEsmNamespace("echarts_renderers.js");
    const polarData = {
      panelCount: 2,
      panelNames: ["Left cue", "Right cue"],
      animalNames: ["Fly 1", "Fly 2"],
      angle: [-25, -15, 0, 35, 45, 60],
      r: [0.82, 0.91, 0.88, 0.76, 0.84, 0.79],
      weight: [10, 10, 10, 10, 10, 10],
      panel: [0, 0, 0, 1, 1, 1],
      animal: [0, 1, 0, 0, 1, 1],
      sample: [0.1, 0.2, 0.3, 0.1, 0.2, 0.3],
      color: [0, 1, 0, 0, 1, 1],
      replicate: [1, 2, 3, 1, 2, 3],
      trial: [1, 2, 3, 1, 2, 3],
      step: [1, 1, 1, 1, 1, 1],
      segmentIndex: [0, 1, 2, 3, 4, 5],
      mode: "vectors",
    };

    const polar = makeProto(ns.EChartsPolarRenderer, polarData, 1100, 620, {
      radialMax: 1,
      densityRadialZoom: 1,
    });
    const opt = polar.option();
    assert.equal(opt.angleAxis[0].interval, 45);
    assert.equal(opt.angleAxis[0].axisTick.show, true);
    assert.equal(opt.angleAxis[0].axisTick.inside, false);
    assert.equal(opt.angleAxis[0].axisTick.length, 4);
    assert.equal(opt.angleAxis[0].axisLine.lineStyle.color, "#3d504b");
    assert.equal(opt.angleAxis[0].axisLine.lineStyle.width, 1.2);
    assert.equal(opt.radiusAxis[0].interval, 0.25);

    const rayLines = opt.series.find(s => s.name === "Fly 1" && s.type === "lines");
    const rayTips = opt.series.find(s => s.name === "Fly 1" && s.type === "scatter");
    assert.equal(rayLines.lineStyle.width, 1.35);
    assert.equal(rayLines.lineStyle.opacity, 0.58);
    assert.equal(rayTips.symbolSize, 5.4);
    assert.equal(rayTips.itemStyle.borderColor, "rgba(255,255,255,0.88)");
    assert.equal(rayTips.itemStyle.borderWidth, 0.85);
    assert.equal(rayTips.itemStyle.opacity, 0.82);

    const popMean = opt.series.find(s => s.name === "Population mean" && s.type === "lines");
    const circMed = opt.series.find(s => s.name === "Circular median" && s.type === "scatter");
    assert.equal(popMean.lineStyle.color, "#111e1b");
    assert.equal(popMean.lineStyle.width, 3.0);
    assert.equal(circMed.symbol, "diamond");
    assert.equal(circMed.symbolSize, 8.5);

    // Exported SVG has all 8 compass labels and a/b tags on 2-panel Polar, and NO tag on 1-panel Polar
    const svg2 = ns.exportChartSvg(polar, {width: 1100, height: 620});
    const texts2 = extractSvgTexts(svg2);
    for (const deg of ["0°", "45°", "90°", "135°", "180°", "-135°", "-90°", "-45°"]) {
      assert.ok(texts2.includes(deg), `Polar SVG missing angular tick '${deg}'`);
    }
    assert.ok(texts2.includes("a") && texts2.includes("b"), "2-panel Polar export must include a/b tags");
    assert.ok(!/wheel to zoom|double-click resets/i.test(svg2));

    const polarSingle = makeProto(ns.EChartsPolarRenderer, {
      ...polarData,
      panelCount: 1,
      panelNames: ["Solo"],
      panel: [0, 0, 0, 0, 0, 0],
    }, 800, 620, {radialMax: 1, densityRadialZoom: 1, exportMode: true});
    const singleOpt = polarSingle.option();
    assert.equal((singleOpt.graphic || []).filter(g => g.panelTag).length, 0, "1-panel Polar must not emit subplot letter");

    // Regression: 8-animal cohort (10 legend items on 880px stage) uses plain wrapped legend (zero pagination arrows)
    const eightAnimals = Array.from({length: 8}, (_, i) => `demo-2-${i}@VR${(i % 4) + 1}`);
    const polar8 = makeProto(ns.EChartsPolarRenderer, {
      ...polarData,
      animalNames: eightAnimals,
      animal: [0, 1, 2, 3, 4, 5],
    }, 880, 496, {radialMax: 1, densityRadialZoom: 1, exportMode: true});
    const opt8 = polar8.option();
    assert.equal(opt8.legend.type, "plain", "8-animal Polar export must never emit scroll pagination arrows");
    assert.ok(opt8.title[0].top >= 80, `2-row wrapped legend must push subplot titles down cleanly (top=${opt8.title[0].top})`);
    const svg8 = ns.exportChartSvg(polar8, {width: 880, height: 496});
    assert.ok(!svg8.includes("1/2"), "Exported 8-animal Polar SVG must not contain 1/2 pagination text");

    // 25-animal cohort in exportMode caps Polar legend cleanly to summary items
    const manyAnimals = Array.from({length: 25}, (_, i) => `moth-session-${i + 1}@VR${(i % 4) + 1}`);
    const polar25 = makeProto(ns.EChartsPolarRenderer, {
      ...polarData,
      animalNames: manyAnimals,
    }, 880, 496, {radialMax: 1, densityRadialZoom: 1, exportMode: true});
    const opt25 = polar25.option();
    assert.equal(opt25.legend.type, "plain");
    assert.equal(opt25.legend.data.length, 2, "Huge cohort Polar export caps legend to Population mean + Circular median");
  });

  // 5. Heading & Histogram: 2.1px mean traces + 0.16 SD ribbon, -180..180 ticks + 1.15px 0° ref line, 1px-bordered [2,2,0,0] bars
  await test("EChartsHeadingRenderer and EChartsHistogramRenderer render 2.1px mean + 0.16 SD ribbon, 0 deg line, and 1px-bordered bars", async () => {
    const {ns} = await loadEsmNamespace("echarts_renderers.js");
    const headingMean = makeProto(ns.EChartsHeadingRenderer, {
      mode: "mean",
      panelCount: 2,
      panelNames: ["Trial block 1", "Trial block 2"],
      animalNames: ["Fly 1"],
      maxTime: 8,
      timeBin: 2,
      panels: [0, 0, 0, 0, 1, 1],
      animals: [0, 0, 0, 0, 0, 0],
      samples: [0, 0, 0, 0, 0, 0],
      colors: [0, 0, 0, 0, 0, 0],
      trials: [NaN, NaN, NaN, NaN, NaN, NaN],
      steps: [0.82, 0.82, 0.74, 0.74, 0.68, 0.68],
      // Panel 1 mean near +170° wraps upper SD across +180° -> -180°
      vertices: [1, -15, 3, 10, 3, 10, 5, 25, 1, 168, 3, 174],
    }, 1100, 620);

    const hOpt = headingMean.option();
    assert.equal(hOpt.yAxis[0].min, -180);
    assert.equal(hOpt.yAxis[0].max, 180);
    assert.equal(hOpt.yAxis[0].interval, 90);
    assert.equal(hOpt.yAxis[0].axisTick.length, 4.5);

    const meanLines = hOpt.series.filter(s => s.type === "lines");
    const ribbons = hOpt.series.filter(s => s.sdRibbon);
    assert.equal(meanLines.length, 2);
    assert.ok(meanLines.every(s => s.lineStyle.width === 2.1));
    assert.ok(meanLines.every(s => s.markLine?.lineStyle?.width === 1.15 && s.markLine?.lineStyle?.type === "dashed"));
    assert.equal(ribbons.length, 2, "Each panel mean trace with r < 1 must emit a smooth 0.16 SD ribbon");
    assert.ok(ribbons.every(s => s.itemStyle.opacity === 0.16));
    assert.ok(ribbons[1].data.length >= 2, "Near-seam +170° SD ribbon must split wrapped overflow cleanly");

    // Clean mode keeps 'inside' zoom for wheel interaction while hiding 'slider' scrollbar
    headingMean.exportMode = true;
    const hExportOpt = headingMean.option();
    const insideZoom = hExportOpt.dataZoom.find(dz => dz.type === "inside");
    const sliderZoom = hExportOpt.dataZoom.find(dz => dz.type === "slider");
    assert.ok(insideZoom && insideZoom.show !== false);
    assert.equal(sliderZoom.show, false);
    assert.equal(hExportOpt.xAxis[0].name, "Local time (s)", "Bottom-row Heading export must label X-axis Local time (s)");
    headingMean.exportMode = false;

    const hSvg = ns.exportChartSvg(headingMean, {width: 1100, height: 620});
    const hTexts = extractSvgTexts(hSvg);
    for (const tick of ["-180°", "-90°", "0°", "90°", "180°"]) {
      assert.ok(hTexts.includes(tick), `Heading SVG missing Y tick '${tick}'`);
    }
    assert.ok(hSvg.includes("fill-opacity=\"0.16\"") || hSvg.includes("opacity=\"0.16\"") || hSvg.includes("0.16"));

    // Histogram: 1px border, [2, 2, 0, 0] radius, outward 4.5px X/Y ticks, clean export caption
    const hist = makeProto(ns.EChartsHistogramRenderer, {
      edges: [0, 5, 10, 15, 20],
      counts: [40, 95, 62, 18],
      finiteCount: 220,
      displayedCount: 215,
      overflow: 5,
      upperPercentile: 0.99,
    }, 900, 360, {name: "velocity-distribution"});
    const histOpt = hist.option();
    const barStyle = histOpt.series[0].itemStyle;
    assert.equal(barStyle.borderWidth, 1);
    assert.deepEqual(Array.from(barStyle.borderRadius), [2, 2, 0, 0]);
    assert.equal(histOpt.xAxis.axisTick.show, true);
    assert.equal(histOpt.xAxis.axisTick.length, 4.5);
    assert.equal(histOpt.yAxis.axisTick.show, true);
    assert.equal(histOpt.yAxis.axisTick.length, 4.5);

    const histSvg = ns.exportChartSvg(hist, {width: 900, height: 360});
    assert.ok(histSvg.startsWith("<svg") && histSvg.endsWith("</svg>"));
    assert.ok(!/wheel\/slider zooms Y/i.test(histSvg));
    assert.match(histSvg, /215 \/ 220 samples · 5 above P99/);
  });

  console.log(`PASS: ${passed} publication chart test suites succeeded.`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
