#!/usr/bin/env node
/**
 * Benchmark chart-option assembly, without a browser or third-party packages.
 * This measures JavaScript product preparation, not ECharts painting or UI FPS.
 *
 * Reproduce the pre-polish comparison:
 *   node scripts/benchmark_native_renderers.mjs --baseline 282230d
 * Optional: --repeats 12. The baseline is read from Git without changing files.
 */
import fs from "node:fs";
import vm from "node:vm";
import {execFileSync} from "node:child_process";
import {performance} from "node:perf_hooks";
import {fileURLToPath} from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const options = process.argv.slice(2);
function argument(name, fallback) {
  const index = options.indexOf(name);
  return index >= 0 ? options[index + 1] : fallback;
}
const baseline = argument("--baseline", "HEAD");
const repeats = Math.max(1, Math.min(100, Number(argument("--repeats", 6)) || 6));
const rendererPath = "native_dashboard/static/echarts_renderers.js";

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

function resolveModulePath(fromPath, specifier) {
  if (specifier.startsWith("/static/")) {
    return `native_dashboard${specifier}`;
  }
  if (specifier.startsWith(".")) {
    return path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), specifier));
  }
  throw new Error(`Unsupported import specifier: ${specifier}`);
}

function loadRenderers(readRelFile) {
  const context = vm.createContext({Intl});
  const cache = new Map();
  function requireRel(relPath) {
    if (cache.has(relPath)) return cache.get(relPath);
    const exportsObj = {};
    cache.set(relPath, exportsObj);
    const raw = readRelFile(relPath);
    const cjs = transpileEsmToCjs(raw);
    const fn = vm.runInContext(
      `(function(exports, __require) {\n${cjs}\n})`,
      context,
      {filename: relPath},
    );
    fn(exportsObj, spec => requireRel(resolveModulePath(relPath, spec)));
    return exportsObj;
  }
  return requireRel(rendererPath);
}

const observations = 6000, animalCount = 40, panelCount = 12, errorCount = 200000;
const values = Array.from({length: observations}, (_, index) => (index % 1000) * .1);
const times = Array.from({length: observations}, (_, index) => index % 50);
const errors = Array.from({length: errorCount}, (_, index) => (index % 360) - 180);
const animalNames = Array.from({length: animalCount}, (_, index) => `Animal ${index}`);
const panelNames = Array.from({length: panelCount}, (_, index) => `Panel ${index}`);
const metrics = {
  panelCount, panelNames, animalNames,
  distance: values, displacement: values, speed: values, tortuosity: values,
  panel: values.map((_, index) => index % panelCount),
  animal: values.map((_, index) => index % animalCount),
  replicate: values, trial: values, step: values,
};
const pairedCount = animalCount * panelCount;
const roi = {
  panelCount, panelNames, animalNames,
  animalCode: Array.from({length: pairedCount}, (_, index) => index % animalCount),
  animalPanel: Array.from({length: pairedCount}, (_, index) => Math.floor(index / animalCount)),
  leftFraction: Array(pairedCount).fill(.4), rightFraction: Array(pairedCount).fill(.6),
  leftResidence: Array(pairedCount).fill(2), rightResidence: Array(pairedCount).fill(3),
  timeValues: times, timeSides: times.map((_, index) => index % 2),
  timeAnimals: times.map((_, index) => index % animalCount),
  timePanels: times.map((_, index) => index % panelCount), timeTrials: times,
  errorValues: errors, errorSides: errors.map((_, index) => index % 2),
  errorAnimals: errors.map((_, index) => index % animalCount),
  errorPanels: errors.map((_, index) => index % panelCount), errorTrials: errors,
};

console.log(JSON.stringify({
  measurement: "chart option assembly only", baseline, repeats,
  observationsPerMetric: observations, metrics: 4, panels: panelCount,
  animals: animalCount, roiPairedSummaries: pairedCount,
  roiTimeValues: times.length, roiHeadingErrors: errors.length,
}));

const readers = [
  ["baseline", rel => execFileSync("git", ["show", `${baseline}:${rel}`], {cwd: root, encoding: "utf8"})],
  ["working-tree", rel => fs.readFileSync(path.join(root, rel), "utf8")],
];
for (const [version, readRelFile] of readers) {
  const types = loadRenderers(readRelFile);
  for (const [type, data] of [["EChartsMetricsRenderer", metrics], ["EChartsRoiRenderer", roi]]) {
    const renderer = Object.assign(Object.create(types[type].prototype), {
      data, host: {clientWidth: 1200, clientHeight: 800},
    });
    const coldStart = performance.now();
    renderer.option();
    const coldMs = performance.now() - coldStart;
    const samples = [];
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      const started = performance.now(); renderer.option();
      samples.push(performance.now() - started);
    }
    console.log(JSON.stringify({
      version, renderer: type, coldMs: +coldMs.toFixed(2),
      warmMeanMs: +(samples.reduce((total, value) => total + value, 0) / repeats).toFixed(2),
      warmMinMs: +Math.min(...samples).toFixed(2),
    }));
  }
}
