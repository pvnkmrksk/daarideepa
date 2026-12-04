"""Headless contracts for analytical chart options and framebuffer exports."""

from pathlib import Path
import shutil
import subprocess

import pytest


ROOT = Path(__file__).resolve().parents[1]


def _run_node(assertions):
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is required for native renderer contracts")
    harness = r"""
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = process.argv[1];

function transpileEsmToCjs(source) {
  let modIdx = 0;
  let code = source.replace(/^\s*import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']\s*;?/gm, (_, list, spec) => {
    const bindings = list.split(',').map(s => s.trim()).filter(Boolean).map(item => {
      const parts = item.split(/\s+as\s+/);
      return parts.length === 2 ? `${parts[0].trim()}: ${parts[1].trim()}` : parts[0].trim();
    });
    return `const {${bindings.join(', ')}} = __require(${JSON.stringify(spec)});`;
  });
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["']\s*;?/gm, (_, list, spec) => {
    const ref = `__reexp_${modIdx++}`;
    const lines = [`const ${ref} = __require(${JSON.stringify(spec)});`];
    for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) {
      const parts = item.split(/\s+as\s+/);
      const src = parts[0].trim();
      const dst = (parts[1] || parts[0]).trim();
      lines.push(`Object.defineProperty(exports, ${JSON.stringify(dst)}, {enumerable: true, get: () => ${ref}[${JSON.stringify(src)}]});`);
    }
    return lines.join('\n');
  });
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*;?/gm, (_, list) => {
    const lines = [];
    for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) {
      const parts = item.split(/\s+as\s+/);
      const src = parts[0].trim();
      const dst = (parts[1] || parts[0]).trim();
      lines.push(`Object.defineProperty(exports, ${JSON.stringify(dst)}, {enumerable: true, get: () => ${src}});`);
    }
    return lines.join('\n');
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

const sharedContext = vm.createContext({Intl});
const moduleCache = new Map();

function requireStatic(relPath) {
  const cleanRel = relPath.replace(/^\/static\//, '');
  if (moduleCache.has(cleanRel)) return moduleCache.get(cleanRel);
  const exportsObj = {};
  moduleCache.set(cleanRel, exportsObj);
  const fullPath = path.join(root, 'native_dashboard', 'static', cleanRel);
  const cjs = transpileEsmToCjs(fs.readFileSync(fullPath, 'utf8'));
  const fn = vm.runInContext(`(function(exports, __require) {\n${cjs}\n})`, sharedContext, {filename: cleanRel});
  fn(exportsObj, spec => {
    if (spec.startsWith('/static/')) return requireStatic(spec.slice('/static/'.length));
    return requireStatic(path.posix.normalize(path.posix.join(path.posix.dirname(cleanRel), spec)));
  });
  return exportsObj;
}

function load(file, names) {
  const mod = requireStatic(file);
  const picked = {context: sharedContext};
  for (const name of names) {
    Object.defineProperty(picked, name, {enumerable: true, get: () => mod[name]});
  }
  return picked;
}

const native = load('renderers.js', ['TrajectoryRenderer', 'exportSpatialSvg', 'NATIVE_PALETTE', 'NEUTRAL_INDEX', 'SEQUENTIAL_OFFSET', 'NON_FLYING_COLOR_BIT', 'NON_FLYING_OPACITY', 'desaturateNonFlying', 'formatNumber', 'drawCurrentPoses', 'setDisplayUnits', 'displayUnits']);
const charts = load('echarts_renderers.js', ['EChartsMetricsRenderer', 'EChartsRoiRenderer', 'EChartsHistogramRenderer', 'EChartsPolarRenderer', 'EChartsHeadingRenderer', 'compactLetters']);
function renderer(Type, data) {
  const result = Object.create(Type.prototype);
  Object.assign(result, {data, host: {clientWidth: 1200, clientHeight: 750}, fraction: 1});
  return result;
}
"""
    result = subprocess.run(
        [node, "-e", harness + "\n" + assertions, str(ROOT)],
        text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_metric_p99_view_preserves_full_values_and_statistical_labels():
    _run_node(r"""
const values = Array.from({length: 101}, (_, i) => i === 100 ? 1e9 : i);
const data = {
  panelCount: 2, panelNames: ['A', 'B'], animalNames: ['Animal'],
  distance: values, displacement: values, speed: values, tortuosity: values,
  panel: values.map((_, i) => i % 2), animal: values.map(() => 0),
  replicate: values, trial: values, step: values.map(() => 0),
};
const chart = renderer(charts.EChartsMetricsRenderer, data);
chart.statistics = {metrics: [{metric: 'distance', pairwise: [{first: 0, second: 1, adjustedP: .001}]}]};
const option = chart.option();
assert.equal(option.dataZoom[0].endValue, 99);
assert.match(option.title[0].subtext, /1 above view/);
assert.match(option.xAxis[0].axisLabel.formatter('A', 0), /\n[A-Z]/);
const points = option.series.filter(series => series.name === 'Animal' && series.yAxisIndex === 0).flatMap(series => series.data);
assert.equal(points.length, values.length);
assert.equal(Math.max(...points.map(point => point.value[1])), 1e9);
const boxes = option.series.find(series => series.type === 'boxplot').data;
assert.equal(Math.max(...boxes.map(box => box[4])), 1e9);
const cache = chart.metricCache;
chart.option(); assert.equal(chart.metricCache, cache);
chart.data = {...data}; chart.option(); assert.notEqual(chart.metricCache, cache);
""")


def test_heading_flight_emphasis_reuses_animal_colour_and_only_mutes_flagged_links():
    _run_node(r"""
const baseColor = native.NATIVE_PALETTE[3];
const flag = native.NON_FLYING_COLOR_BIT;
const chart = renderer(charts.EChartsHeadingRenderer, {
  mode:'trial', colorBy:'fly', panelCount:1, panelNames:['Panel'], maxTime:2,
  animalNames:['Animal'], animalColors:[3], animals:[0,0,0,0], panels:[0,0,0,0],
  colors:[3,3,3|flag,3|flag], samples:[0,0,0,0], trials:[0,0,0,0], steps:[0,0,0,0],
  vertices:[0,10,1,20,1,20,2,30],
});
const off = chart.option().series;
assert.equal(off.length, 1);
assert.equal(off[0].lineStyle.color, baseColor);
assert.equal(off[0].data.length, 2);
chart.dimNonFlying = true;
const on = chart.option().series;
assert.deepEqual(Array.from(on, series => series.name), ['Animal', 'Animal']);
assert.equal(on[0].lineStyle.color, baseColor);
assert.equal(on[1].lineStyle.color, native.desaturateNonFlying(baseColor));
assert.ok(on[1].lineStyle.opacity < on[0].lineStyle.opacity);
assert.equal(on[1].data[0].coords[0][0], 1);
""")


def test_roi_fraction_tooltips_show_exact_counts_and_distinguish_first_reach():
    _run_node(r"""
const chart = renderer(charts.EChartsRoiRenderer, {
  panelNames: ['<panel>'], animalNames: ['<animal>'], animalCode: [0], animalPanel: [0],
  animalTrials: [10], leftReachedCount: [7], rightReachedCount: [5],
  leftFraction: [.7], rightFraction: [.5], leftResidence: [2], rightResidence: [3],
  timeValues: [], timeSides: [], timeAnimals: [], timeTrials: [], timePanels: [],
  errorValues: [], errorSides: [], errorAnimals: [], errorTrials: [], errorPanels: [],
  choice: [{left: 6, right: 3, ambiguous: 1, neither: 0}],
});
const option = chart.option();
assert.match(option.title[0].subtext, /6 left.*3 right.*1 tied.*0 neither/);
const item = option.series[0].data[0];
const tip = option.tooltip.formatter({data: item});
assert.match(tip, /70\.0%|70%/); assert.match(tip, /7 \/ 10 trials/);
assert.match(tip, /each side counted independently/);
assert.ok(tip.includes('&lt;animal&gt;')); assert.ok(!tip.includes('<animal>'));
assert.equal(option.yAxis[0].axisLabel.formatter(.5), '50%');
""")


def test_histogram_labels_excluded_tails_without_folding_counts():
    _run_node(r"""
const chart = renderer(charts.EChartsHistogramRenderer, {
  edges: [0, 1, 2], counts: [50, 49], finiteCount: 100, displayedCount: 99,
  overflow: 1, upperPercentile: .99,
});
chart.name = 'displacement-distribution';
const option = chart.option();
assert.equal(option.series[0].data.reduce((sum, item) => sum + item.value[1], 0), 99);
assert.match(option.graphic[0].style.text, /99 \/ 100 trials.*1 above P99/);
assert.match(option.tooltip.formatter({data: option.series[0].data[1]}), /49.*trials/);
assert.equal(option.xAxis.min, 0); assert.equal(option.xAxis.max, 2);
""")


def test_snapshot_flips_pixels_keeps_empty_overlays_and_restores_after_failure():
    _run_node(r"""
let captured;
const output = {
  getContext: () => ({putImageData: image => captured = Array.from(image.data), drawImage() {}}),
  toDataURL: () => 'data:image/png;base64,ok',
};
native.context.document = {createElement: () => output};
native.context.ImageData = class {constructor(data) {this.data = data;}};
const chart = renderer(native.TrajectoryRenderer, {panelCount: 1});
Object.assign(chart, {width: 640, height: 480, instanceCount: 0, resize() {}, draw() {}, overlay: {}});
chart.gl = {drawingBufferWidth: 2, drawingBufferHeight: 2, isContextLost: () => false,
  readPixels: (...args) => args.at(-1).set([1,2,3,255,4,5,6,255,7,8,9,255,10,11,12,255])};
assert.equal(chart.snapshotDataUrl(1200, 700), 'data:image/png;base64,ok');
assert.deepEqual(captured.slice(0, 8), [7,8,9,255,10,11,12,255]);
assert.equal(chart.width, 640); assert.equal(chart.height, 480);
chart.gl.readPixels = (...args) => args.at(-1).fill(255);
assert.ok(chart.snapshotDataUrl(1200, 700)); assert.equal(chart.lastSnapshotInk, 0);
chart.gl.readPixels = () => {throw new Error('capture failed');};
assert.throws(() => chart.snapshotDataUrl(1200, 700), /capture failed/);
assert.equal(chart.width, 640); assert.equal(chart.height, 480);
""")


def test_compact_letters_split_many_significant_pairs_without_duplicate_columns():
    _run_node(r"""
const pairs = [];
for (let first = 0; first < 32; first++) for (let second = first + 1; second < 32; second++) {
  pairs.push({first, second, adjustedP: .001});
}
const letters = charts.compactLetters(32, pairs);
assert.equal(new Set(letters).size, 32);
assert.equal(letters.length, 32);
assert.ok(letters.every(letter => letter.length > 0 && !/[\[\\\]^_`]/.test(letter)));
""")


def test_statistics_refresh_preserves_zoom_and_replaces_stale_series():
    _run_node(r"""
const chart = renderer(charts.EChartsMetricsRenderer, {animalNames: []});
chart.option = () => ({dataZoom: [{type: 'inside', yAxisIndex: 0, startValue: 0, endValue: 99}], series: []});
let captured;
chart.chart = {setOption: (option, settings) => captured = {option, settings}};
chart.setStatistics({metrics: []});
assert.equal(captured.settings.notMerge, false);
assert.ok(captured.settings.replaceMerge.includes('series'));
assert.equal(captured.option.dataZoom[0].endValue, undefined);
assert.equal(captured.option.dataZoom[0].startValue, undefined);
chart.setData({animalNames: []});
assert.equal(captured.settings.notMerge, true);
assert.equal(captured.option.dataZoom[0].endValue, 99);
""")


def test_polar_visibility_rebuilds_series_so_hidden_animals_can_be_restored():
    _run_node(r"""
const chart = renderer(charts.EChartsPolarRenderer, {animalNames: ['A', 'B']});
chart.animalVisibility = [true, true];
let redraws = 0;
chart.draw = () => redraws++;
chart.setAnimalVisibility([false, true]);
chart.setAnimalVisibility([true, true]);
chart.setAnimalVisibility([true, true]);
assert.equal(redraws, 2);
assert.equal(chart.animalVisibility[0], true);
""")


def test_zero_resultant_has_no_direction_histogram_or_ray_but_preserves_heading_density():
    _run_node(r"""
const rawDensity = new Uint32Array(72);
rawDensity[0] = 1; rawDensity[36] = 1;
const data = {panelCount: 1, panelNames: ['All'], animalNames: ['Animal'],
  angle: [NaN], r: [0], panel: [0], animal: [0], sample: [0], color: [0],
  replicate: [1], trial: [0], step: [0],
  headingDensity: rawDensity, densityBins: 72,
  populationAngle: [NaN], populationR: [0], mode: 'histogram',
};
const chart = renderer(charts.EChartsPolarRenderer, data);
chart.radialMax = 1;
chart.densityRadialZoom = 1;
for (const mode of ['histogram', 'vectors', 'density']) {
  data.mode = mode;
  const opt = chart.option();
  for (const s of opt.series) {
    for (const datum of s.data || []) {
      const coords = Array.isArray(datum) ? datum : (datum.value || []);
      assert.ok(coords.every(Number.isFinite), `Non-finite polar coordinate in ${mode}: ${JSON.stringify(coords)}`);
    }
  }
}
data.mode = 'histogram';
const histogram = chart.option();
assert.ok(histogram.series[0].data.every(point => point[0] === 0));
data.mode = 'vectors';
assert.equal(chart.option().series.length, 0);
data.mode = 'density';
assert.ok(chart.option().series[0].data.some(point => point[0] > 0));
assert.equal(rawDensity.reduce((total, count) => total + count, 0), 2);
""")


def test_live_heading_options_reuse_recorded_axes_and_colour_without_changing_defaults():
    _run_node(r"""
const data = {panelCount: 1, panelNames: ['Current block'], maxTime: 125,
  panels: [0, 0], animals: [0, 0], samples: [0, 0], vertices: [124, -90, 125, 0],
  trials: [1, 1], steps: [1, 1], animalNames: ['VR2'], mode: 'trial'};
const saved = renderer(charts.EChartsHeadingRenderer, data).option();
assert.equal(saved.xAxis[0].min, 0);assert.equal(saved.yAxis[0].min, -180);
assert.equal(saved.yAxis[0].max, 180);assert.equal(saved.series[0].lineStyle.width, .8);
const live = renderer(charts.EChartsHeadingRenderer, {...data,minTime: 65,
  lineWidth: 1.8,lineOpacity: .85,animalColors: [1]}).option();
assert.equal(live.xAxis[0].min, 65);assert.equal(live.xAxis[0].max, 125);
assert.equal(live.series[0].lineStyle.color, native.NATIVE_PALETTE[1]);
assert.equal(live.series[0].lineStyle.width, 1.8);
assert.equal(live.series[0].data[0].coords[0][1], -90);
assert.match(live.aria.label.description,/65 to 125 seconds/);
assert.ok(!live.aria.label.description.includes('NaN'));
""")


def test_live_current_heading_markers_follow_unity_xz_coordinates_and_honest_units():
    _run_node(r"""
const rotations = [], positions = [];
const ctx = new Proxy({}, {set: () => true, get: (_, key) => {
  if (key === 'rotate') return value => rotations.push(value);
  if (key === 'translate') return (x,y) => positions.push([x,y]);
  return () => {};
}});
native.drawCurrentPoses(ctx,800,500,{panelCount:1,currentPoses:[
  {x:0,z:0,yaw:0,color:0},{x:1,z:1,yaw:90,color:1},{x:0,z:0,yaw:NaN},
]}, {xmin:-2,xmax:2,zmin:-2,zmax:2});
assert.equal(rotations.length, 2);assert.equal(rotations[0], 0);
assert.ok(Math.abs(rotations[1] - Math.PI/2) < 1e-10);
assert.ok(positions[1][0] > positions[0][0]);
assert.ok(positions[1][1] < positions[0][1], '+Z must render upward as in recorded paths');
native.setDisplayUnits({perData:1,name:'world units'});
assert.equal(native.displayUnits.name, 'world units', 'Unknown scene scale cannot be labelled centimetres');
""")


def test_polar_live_mean_and_circular_median_recompute_on_visibility_and_wrap():
    _run_node(r"""
const data = {
  panelCount: 1, panelNames: ['Choice'], animalNames: ['A0', 'A1'],
  angle: [-175, 175, 179, -179, 20, 22, 24, 26],
  r: [.9, .9, .9, .9, .8, .8, .8, .8],
  weight: [10, 10, 10, 10, 10, 10, 10, 10],
  panel: [0, 0, 0, 0, 0, 0, 0, 0],
  animal: [0, 0, 0, 0, 1, 1, 1, 1],
  sample: [.1, .2, .3, .4, .1, .2, .3, .4],
  color: [0, 0, 0, 0, 1, 1, 1, 1],
  replicate: [1, 2, 3, 4, 5, 6, 7, 8],
  trial: [1, 2, 3, 4, 1, 2, 3, 4],
  step: [1, 1, 1, 1, 1, 1, 1, 1],
  populationAngle: [0], populationR: [0], mode: 'vectors',
};
const chart = renderer(charts.EChartsPolarRenderer, data);
chart.radialMax = 1;
// Only A0 visible: angles cluster around +/-180 seam, NOT 0°
chart.animalVisibility = [true, false];
const onlyA0 = chart.option();
const meanA0 = onlyA0.series.find(s => s.name === 'Population mean' && s.type === 'scatter').data[0].value[1];
const medA0 = onlyA0.series.find(s => s.name === 'Circular median' && s.type === 'scatter').data[0].value[1];
assert.ok(Math.abs(meanA0) > 175, `Expected seam mean near +/-180, got ${meanA0}`);
assert.ok(Math.abs(medA0) > 175, `Expected seam median near +/-180, got ${medA0}`);
// Only A1 visible: angles cluster around 23°
chart.animalVisibility = [false, true];
const onlyA1 = chart.option();
const meanA1 = onlyA1.series.find(s => s.name === 'Population mean' && s.type === 'scatter').data[0].value[1];
const medA1 = onlyA1.series.find(s => s.name === 'Circular median' && s.type === 'scatter').data[0].value[1];
assert.ok(Math.abs(meanA1 - 23) < 2, `Expected mean near 23, got ${meanA1}`);
assert.ok(Math.abs(medA1 - 23) < 2, `Expected median near 23, got ${medA1}`);
""")


def test_metrics_boxplot_median_updates_on_visibility_and_tortuosity_not_zero_locked():
    _run_node(r"""
const data = {
  panelCount: 1, panelNames: ['P0'], animalNames: ['A0', 'A1'],
  panel: [0, 0, 0, 0, 0, 0], animal: [0, 0, 0, 1, 1, 1],
  distance: [10, 20, 30, 100, 200, 300],
  displacement: [8, 16, 24, 80, 160, 240],
  speed: [1, 2, 3, 10, 20, 30],
  tortuosity: [1.01, 1.02, 1.03, 1.04, 1.05, 1.06],
  replicate: [1, 2, 3, 4, 5, 6], trial: [1, 2, 3, 1, 2, 3], step: [1, 1, 1, 1, 1, 1],
};
const chart = renderer(charts.EChartsMetricsRenderer, data);
chart.animalVisibility = [true, true];
const allOpt = chart.option();
assert.equal(allOpt.yAxis[0].min, undefined, 'Y axis must not hard-lock min: 0');
assert.ok(allOpt.dataZoom[3].startValue >= 1, `Tortuosity lower zoom must start >= 1, got ${allOpt.dataZoom[3].startValue}`);
assert.equal(allOpt.series.find(s => s.type === 'boxplot' && s.yAxisIndex === 0).data[0][2], 65);
chart.animalVisibility = [true, false];
const a0Opt = chart.option();
assert.equal(a0Opt.series.find(s => s.type === 'boxplot' && s.yAxisIndex === 0).data[0][2], 20);
""")
