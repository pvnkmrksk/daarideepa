#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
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
    ImageData: class { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } },
    performance: {now: () => 1000},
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

function createRecording2dContext() {
  const stateStack = [];
  const state = {
    font: "",
    fontVariantNumeric: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    textAlign: "start",
    textBaseline: "alphabetic",
    tx: 0,
    ty: 0,
    rot: 0,
  };
  const ops = {
    texts: [],
    strokes: [],
    strokeTexts: [],
    rects: [],
    fillRects: [],
    gradientStops: [],
  };
  let currentPath = [];
  const ctx = new Proxy({}, {
    set(_, prop, val) {
      state[prop] = val;
      return true;
    },
    get(_, prop) {
      if (prop in state) return state[prop];
      switch (prop) {
        case "save":
          return () => stateStack.push({...state});
        case "restore":
          return () => Object.assign(state, stateStack.pop() || {});
        case "translate":
          return (dx, dy) => { state.tx += dx; state.ty += dy; };
        case "rotate":
          return rad => { state.rot += rad; };
        case "beginPath":
          return () => { currentPath = []; };
        case "moveTo":
          return (x, y) => { currentPath.push({cmd: "M", x, y}); };
        case "lineTo":
          return (x, y) => { currentPath.push({cmd: "L", x, y}); };
        case "stroke":
          return () => {
            ops.strokes.push({
              path: [...currentPath],
              strokeStyle: state.strokeStyle,
              lineWidth: state.lineWidth,
              lineCap: state.lineCap,
            });
          };
        case "strokeRect":
          return (x, y, w, h) => {
            ops.rects.push({x, y, w, h, strokeStyle: state.strokeStyle, lineWidth: state.lineWidth});
          };
        case "fillRect":
          return (x, y, w, h) => {
            ops.fillRects.push({x, y, w, h, fillStyle: state.fillStyle});
          };
        case "fillText":
          return (text, x, y) => {
            ops.texts.push({
              text: String(text),
              x,
              y,
              tx: state.tx,
              ty: state.ty,
              rot: state.rot,
              font: state.font,
              fontVariantNumeric: state.fontVariantNumeric,
              fillStyle: state.fillStyle,
              textAlign: state.textAlign,
              textBaseline: state.textBaseline,
            });
          };
        case "strokeText":
          return (text, x, y) => {
            ops.strokeTexts.push({
              text: String(text),
              x,
              y,
              strokeStyle: state.strokeStyle,
              lineWidth: state.lineWidth,
              lineJoin: state.lineJoin,
            });
          };
        case "measureText":
          return text => ({width: String(text).length * 6.2});
        case "createLinearGradient":
          return () => ({
            addColorStop: (stop, color) => ops.gradientStops.push([stop, color]),
          });
        case "createImageData":
          return (w, h) => ({width: w, height: h, data: new Uint8ClampedArray(w * h * 4)});
        default:
          return () => {};
      }
    },
  });
  return {ctx, ops, stateStack};
}

function createMockGl(canvas) {
  const shaders = [];
  const uniformValues = new Map();
  let viewportArgs = [0, 0, 0, 0];
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x0004,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    R32F: 0x822e,
    RED: 0x1903,
    RGBA: 0x1908,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_RENDERBUFFER_SIZE: 0x84e8,
    get drawingBufferWidth() { return canvas.width; },
    get drawingBufferHeight() { return canvas.height; },
    isContextLost: () => false,
    getParameter(param) {
      if (param === this.MAX_TEXTURE_SIZE) return 4096;
      if (param === this.MAX_RENDERBUFFER_SIZE) return 4800;
      return 4096;
    },
    createShader: type => ({type, source: ""}),
    shaderSource: (sh, src) => { sh.source = src; shaders.push(sh); },
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    getUniformLocation: (_prog, name) => name,
    useProgram: () => {},
    uniform1f: (loc, v) => uniformValues.set(loc, v),
    uniform1i: (loc, v) => uniformValues.set(loc, v),
    uniform2f: (loc, x, y) => uniformValues.set(loc, [x, y]),
    uniform4f: (loc, x, y, z, w) => uniformValues.set(loc, [x, y, z, w]),
    uniform4fv: (loc, arr) => uniformValues.set(loc, arr),
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    createTexture: () => ({}),
    activeTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    clearColor: () => {},
    clear: () => {},
    enable: () => {},
    blendFunc: () => {},
    drawArraysInstanced: () => {},
    viewport: (x, y, w, h) => { viewportArgs = [x, y, w, h]; },
    readPixels: (_x, _y, w, h, _fmt, _type, dst) => {
      dst.fill(255);
      if (dst.length >= 16) {
        dst[0] = 36; dst[1] = 107; dst[2] = 120; dst[3] = 255;
      }
    },
    get _shaders() { return shaders; },
    get _uniforms() { return uniformValues; },
    get _viewport() { return viewportArgs; },
  };
  return gl;
}

function makeMockDom(devicePixelRatio = 2, reducedMotion = false) {
  const createdElements = [];
  function makeElement(tag) {
    const listeners = new Map();
    const rec = createRecording2dContext();
    let glCtx = null;
    const el = {
      tagName: tag.toUpperCase(),
      width: 300,
      height: 150,
      style: {},
      hidden: false,
      tabIndex: -1,
      className: "",
      children: [],
      classList: {
        _set: new Set(),
        add(...names) { names.forEach(n => this._set.add(n)); },
        remove(...names) { names.forEach(n => this._set.delete(n)); },
        toggle(name, force) {
          const next = force === undefined ? !this._set.has(name) : Boolean(force);
          if (next) this._set.add(name); else this._set.delete(name);
          return next;
        },
        contains(name) { return this._set.has(name); },
      },
      setAttribute() {},
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      querySelectorAll(sel) {
        return sel === "canvas" ? this.children.filter(c => c.tagName === "CANVAS") : [];
      },
      getBoundingClientRect() {
        return {left: 0, top: 0, right: this.clientWidth || this.width, bottom: this.clientHeight || this.height};
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) || []) {
          fn({preventDefault() {}, pointerId: 1, clientX: 200, clientY: 200, deltaY: -80, ...event});
        }
      },
      setPointerCapture() {},
      releasePointerCapture() {},
      getContext(kind) {
        if (kind === "webgl2") {
          if (!glCtx) glCtx = createMockGl(el);
          return glCtx;
        }
        return rec.ctx;
      },
      toDataURL: () => `data:image/png;base64,w${el.width}x${el.height}`,
      _rec: rec,
      get _gl() { return glCtx; },
    };
    createdElements.push(el);
    return el;
  }
  const documentElement = makeElement("html");
  const document = {
    visibilityState: "visible",
    documentElement,
    createElement: tag => makeElement(tag),
  };
  const window = {
    devicePixelRatio,
    matchMedia: query => ({
      matches: reducedMotion && query.includes("prefers-reduced-motion"),
    }),
  };
  return {document, window, makeElement, createdElements};
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
}

// 1. V8 SourceTextModule static linking + complete backwards-compatible export surface
test("spatial ES modules pass V8 SourceTextModule.link() and export publication helpers", () => {
  const esmScript = `
    import fs from "node:fs";
    import path from "node:path";
    import vm from "node:vm";
    const staticDir = process.argv[1];
    const ctx = vm.createContext({
      Intl,
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} disconnect() {} },
      requestAnimationFrame: fn => setTimeout(fn, 0),
    });
    const cache = new Map();
    function getModule(relPath) {
      const clean = relPath.replace(/^\\/static\\//, "");
      if (cache.has(clean)) return cache.get(clean);
      const src = fs.readFileSync(path.join(staticDir, clean), "utf8");
      const mod = new vm.SourceTextModule(src, {context: ctx, identifier: clean});
      cache.set(clean, mod);
      return mod;
    }
    function linker(spec, ref) {
      if (spec.startsWith("/static/")) return getModule(spec.slice("/static/".length));
      return getModule(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), spec)));
    }
    for (const entry of [
      "renderers.js",
      "spatial/palette_units.js",
      "spatial/chrome_interaction.js",
      "spatial/trajectory_gl.js",
      "spatial/raster_flow.js",
      "spatial/svg_export.js",
    ]) {
      const m = getModule(entry);
      if (m.status === "unlinked") {
        await m.link(linker);
        await m.evaluate();
      }
    }
    console.log("SPATIAL_LINK_OK:" + cache.size);
  `;
  const out = execFileSync(
    process.execPath,
    ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", esmScript, STATIC_DIR],
    {encoding: "utf8"},
  ).trim();
  assert.equal(out, "SPATIAL_LINK_OK:6");

  const {requireStatic} = createStaticEnv();
  const spatial = requireStatic("renderers.js");
  for (const fnName of ["spatialAxisLabels", "subplotTag", "exportSpatialSvg", "drawSequentialColorbar", "drawPanelChrome"]) {
    assert.equal(typeof spatial[fnName], "function", `Expected ${fnName} exported on renderers.js`);
  }
});

// 2. Sub-pixel anti-aliased WebGL2 shader, Retina 2x DPI scaling, and 2.5x print-DPI snapshotDataUrl
test("TrajectoryRenderer scales u_line_width & u_aa_feather by physical DPI and renders smoothstep capsule AA", () => {
  const dom = makeMockDom(2, false);
  const {requireStatic} = createStaticEnv({
    document: dom.document,
    window: dom.window,
    requestAnimationFrame: fn => setTimeout(fn, 0),
  });
  const {TrajectoryRenderer, HeatmapRenderer} = requireStatic("renderers.js");

  const host = dom.makeElement("div");
  host.clientWidth = 800;
  host.clientHeight = 600;
  const traj = new TrajectoryRenderer(host, () => {});

  // Upgraded publication defaults
  assert.equal(traj.lineWidth, 1.35, "Default lineWidth should be 1.35 CSS px");
  assert.equal(traj.lineOpacity, 0.56, "Default lineOpacity should be 0.56");

  // Verify GLSL 300 es vertex & fragment shader anti-aliasing math
  const [vertShader, fragShader] = traj.gl._shaders;
  assert.match(vertShader.source, /uniform float u_aa_feather;/, "Vertex shader must accept u_aa_feather");
  assert.match(vertShader.source, /float halfExtent = halfWidth \+ feather;/, "Quad must expand by halfWidth + feather");
  assert.match(vertShader.source, /dirUnit \* \(capSign \* halfExtent\)/, "Quad must extend along direction for rounded endcaps");
  assert.match(fragShader.source, /smoothstep\(/, "Fragment shader must compute smoothstep edge coverage");
  assert.match(fragShader.source, /v_color\.a \* coverage/, "Fragment shader must modulate alpha by sub-pixel coverage");

  traj.resize();
  traj.setData({
    panelCount: 2,
    panelNames: ["Control", "Stimulus"],
    panelCounts: [18, 22],
    bounds: {xmin: -30, xmax: 30, zmin: -30, zmax: 30},
    links: 2,
    segmentCount: 1,
    vertices: new Float32Array([-10, -10, 0, 5, 0, 5, 12, 20]),
    panels: new Uint16Array([0, 0, 1, 1]),
    colors: new Uint8Array([0, 0, 1, 1]),
    times: new Float32Array([0, 1, 1, 2]),
    samples: new Float32Array([0.1, 0.1, 0.2, 0.2]),
    segments: new Uint32Array([0, 0, 0, 0]),
    animals: new Uint16Array([0, 0, 0, 0]),
  }, false);

  // Live Retina 2x check: physical u_canvas = 1600x1200, u_line_width = 1.35 * 2 = 2.70, u_aa_feather = 2.0
  assert.deepEqual(traj.gl._uniforms.get("u_canvas"), [1600, 1200]);
  assert.ok(Math.abs(traj.gl._uniforms.get("u_line_width") - 2.7) < 1e-6, "Retina 2x u_line_width must be 2.70 physical px");
  assert.ok(Math.abs(traj.gl._uniforms.get("u_aa_feather") - 2.0) < 1e-6, "Retina 2x u_aa_feather must be 2.0 physical px");

  // High-DPI 2.5x snapshotDataUrl check + clean restoration
  let exportUniformWidth = 0;
  let exportCanvasSize = null;
  const origDrawOverlay = traj.drawOverlay.bind(traj);
  traj.drawOverlay = function () {
    if (this.exportMode) {
      exportUniformWidth = this.gl._uniforms.get("u_line_width");
      exportCanvasSize = [this.canvas.width, this.canvas.height];
    }
    origDrawOverlay();
  };

  const url = traj.snapshotDataUrl(1000, 800, {exportScale: 2.5, exportMode: true});
  assert.equal(url, "data:image/png;base64,w2500x2000", "2.5x snapshot must produce 2500x2000 physical PNG");
  assert.deepEqual(exportCanvasSize, [2500, 2000]);
  assert.ok(Math.abs(exportUniformWidth - 1.35 * 2.5) < 1e-6, "2.5x export must pass 3.375 physical line width");
  assert.equal(traj.width, 800, "Live width must be restored after snapshotDataUrl");
  assert.equal(traj.height, 600, "Live height must be restored after snapshotDataUrl");
  assert.equal(traj.canvas.width, 1600, "Live Retina backing width must be restored after snapshotDataUrl");
  assert.equal(traj.exportMode, false, "exportMode must be restored to false after snapshotDataUrl");

  // CanvasSpatialRenderer (HeatmapRenderer) 3x snapshotDataUrl check + clean restoration
  const hmHost = dom.makeElement("div");
  hmHost.clientWidth = 700;
  hmHost.clientHeight = 500;
  const hm = new HeatmapRenderer(hmHost, () => {});
  hm.setData({
    panelCount: 2,
    panelNames: ["Control", "Odor"],
    panelCounts: [12, 14],
    bounds: {xmin: -20, xmax: 20, zmin: -20, zmax: 20},
    nx: 2, nz: 2, x0: -20, z0: -20, bin: 20,
    time: new Float32Array([1, 2, 3, 4, 2, 4, 6, 8]),
    count: new Uint32Array([1, 2, 3, 4, 2, 4, 6, 8]),
  }, false);
  const hmUrl = hm.snapshotDataUrl(900, 700, {exportScale: 3, exportMode: true});
  assert.equal(hmUrl, "data:image/png;base64,w2700x2100", "CanvasSpatialRenderer 3x snapshot must produce 2700x2100 PNG");
  assert.equal(hm.width, 700);
  assert.equal(hm.height, 500);
  assert.equal(hm.canvas.width, 1400, "Live 2x canvas width must be restored after 3x snapshot");
  assert.equal(hm.exportMode, false);
});

// 3. Smooth 60fps cubic-out viewport zoom, pan, double-click reset, cancellation & reduced-motion
test("SpatialBase animates zoomBy, panByFraction, and dblclick reset smoothly and cancels on pointer/wheel", () => {
  let now = 1000;
  const rafQueue = new Map();
  let nextRafId = 1;
  const dom = makeMockDom(2, false);
  const {requireStatic} = createStaticEnv({
    document: dom.document,
    window: dom.window,
    performance: {now: () => now},
    requestAnimationFrame(cb) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
  });
  const {HeatmapRenderer} = requireStatic("renderers.js");

  function flushFrame(dtMs) {
    now += dtMs;
    const batch = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, fn] of batch) fn(now);
  }

  const host = dom.makeElement("div");
  host.clientWidth = 800;
  host.clientHeight = 600;
  const notifiedViews = [];
  const hm = new HeatmapRenderer(host, v => notifiedViews.push(v));
  hm.setData({
    panelCount: 1,
    panelNames: ["Arena"],
    bounds: {xmin: -50, xmax: 50, zmin: -50, zmax: 50},
    nx: 2, nz: 2, x0: -50, z0: -50, bin: 50,
    time: new Float32Array([1, 2, 3, 4]),
    count: new Uint32Array([1, 2, 3, 4]),
  }, false);

  const initialSpan = hm.view.xmax - hm.view.xmin;
  const targetZoom = hm.zoomBy(1.25, 0.5, 0.5, true);
  assert.ok(Math.abs((targetZoom.xmax - targetZoom.xmin) - initialSpan * 0.8) < 1e-6);
  assert.ok(rafQueue.size === 1, "zoomBy(..., animate=true) must schedule RAF");

  // Halfway through 140ms (70ms -> t=0.5 -> cubic-out ease = 0.875)
  flushFrame(70);
  const midSpan = hm.view.xmax - hm.view.xmin;
  const expectedMidSpan = initialSpan + (initialSpan * 0.8 - initialSpan) * 0.875;
  assert.ok(Math.abs(midSpan - expectedMidSpan) < 1e-6, `Expected cubic-out mid span ${expectedMidSpan}, got ${midSpan}`);

  // Finish animation at 140ms
  flushFrame(70);
  assert.equal(rafQueue.size, 0, "Animation must stop cleanly at t >= 1");
  assert.ok(Math.abs((hm.view.xmax - hm.view.xmin) - initialSpan * 0.8) < 1e-9);
  assert.ok(notifiedViews.length >= 2, "Animated frames must notify synced peer renderers");

  // Smooth panByFraction (+15% X, -15% Z) and mid-flight cancellation on pointerdown
  const spanBeforePan = hm.view.xmax - hm.view.xmin;
  hm.panByFraction(0.15, -0.15, true);
  flushFrame(35);
  assert.ok(hm.view.xmin > -spanBeforePan * 0.5, "Viewport must begin panning right");
  assert.ok(rafQueue.size === 1);
  hm.canvas.dispatch("pointerdown", {clientX: 300, clientY: 300});
  assert.equal(rafQueue.size, 0, "pointerdown must cancel in-flight viewport animation immediately");
  assert.equal(hm._targetView, null);
  hm.canvas.dispatch("pointerup", {clientX: 300, clientY: 300});

  // Double-click reset uses smooth animateToView and cancels cleanly on wheel
  hm.canvas.dispatch("dblclick", {});
  assert.equal(rafQueue.size, 1, "Double-click reset must animate smoothly via animateToView");
  flushFrame(70);
  assert.equal(rafQueue.size, 1);
  hm.canvas.dispatch("wheel", {clientX: 300, clientY: 300, deltaY: -60});
  assert.equal(rafQueue.size, 0, "Wheel gesture must cancel active reset animation immediately");

  // Headless synchronous fallback when requestAnimationFrame is absent & prefers-reduced-motion
  const headlessDom = makeMockDom(1, true);
  const headlessEnv = createStaticEnv({document: headlessDom.document, window: headlessDom.window});
  const HeadlessHeatmap = headlessEnv.requireStatic("renderers.js").HeatmapRenderer;
  const hHost = headlessDom.makeElement("div");
  hHost.clientWidth = 600;
  hHost.clientHeight = 500;
  const syncHm = new HeadlessHeatmap(hHost, () => {});
  syncHm.setData({
    panelCount: 1,
    bounds: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
    time: new Float32Array([1, 1, 1, 1]),
    count: new Uint32Array([1, 1, 1, 1]),
  }, false);
  const baseSpan = syncHm.view.xmax - syncHm.view.xmin;
  syncHm.zoomBy(2, 0.5, 0.5, true);
  assert.ok(Math.abs((syncHm.view.xmax - syncHm.view.xmin) - baseSpan * 0.5) < 1e-9,
    "Reduced-motion / non-RAF environment must apply zoomBy synchronously");
});

// 4. Publication axes, outward 4.5px ticks, axis unit labels, a/b/c/d tags, scalebar halo & barW=9 colorbar
test("drawPanelChrome & drawSequentialColorbar render outward ticks, unit labels, subplot tags, and halos", () => {
  const {requireStatic} = createStaticEnv();
  const {
    drawPanelChrome, drawSequentialColorbar, panelLayout, panelPane, setDisplayUnits,
  } = requireStatic("renderers.js");

  const {ctx, ops, stateStack} = createRecording2dContext();
  const data = {
    panelCount: 2,
    panelNames: ["Amber choice", "Blue choice"],
    panelCounts: [24, 26],
  };
  const view = {xmin: -50, xmax: 50, zmin: -50, zmax: 50};
  drawPanelChrome(ctx, 1100, 560, data, view, {
    scaleBar: true,
    showGrid: true,
    exportMode: true,
  });
  assert.equal(stateStack.length, 0, "Context save/restore stack must balance");

  // Crisp 1.1px frame borders
  const frameRects = ops.rects.filter(r => r.strokeStyle === "rgba(28, 42, 38, 0.32)" && Math.abs(r.lineWidth - 1.1) < 1e-6);
  assert.equal(frameRects.length, 2, "Each subplot must have crisp 1.1px rgba(28, 42, 38, 0.32) spine");

  // Outward 4.5px major tick marks on bottom X-axis and left Z-axis
  const layout = panelLayout(1100, 560, 2, 0, 0);
  const pane0 = panelPane(layout, 0);
  const tickStrokes = ops.strokes.filter(s => s.strokeStyle === "#334742" && Math.abs(s.lineWidth - 1.1) < 1e-6);
  const bottomTicks = tickStrokes.filter(s =>
    s.path.length === 2
    && Math.abs(s.path[0].y - pane0.bottom) < 1e-6
    && Math.abs(s.path[1].y - (pane0.bottom + 4.5)) < 1e-6);
  const leftTicks = tickStrokes.filter(s =>
    s.path.length === 2
    && Math.abs(s.path[0].x - pane0.left) < 1e-6
    && Math.abs(s.path[1].x - (pane0.left - 4.5)) < 1e-6);
  assert.ok(bottomTicks.length >= 3, `Expected >=3 outward 4.5px bottom X ticks, got ${bottomTicks.length}`);
  assert.ok(leftTicks.length >= 3, `Expected >=3 outward 4.5px left Z ticks, got ${leftTicks.length}`);

  // Tick numbers 6px clear of 4.5px tick tips (bottom + 10.5 and left - 10.5) in tabular-nums 10.5px #283934
  const xTickLabels = ops.texts.filter(t => Math.abs(t.y - (pane0.bottom + 10.5)) < 1e-6 && t.fillStyle === "#283934");
  const zTickLabels = ops.texts.filter(t => Math.abs(t.x - (pane0.left - 10.5)) < 1e-6 && t.fillStyle === "#283934");
  assert.ok(xTickLabels.length >= 3 && xTickLabels.every(t => t.fontVariantNumeric === "tabular-nums"));
  assert.ok(zTickLabels.length >= 3 && zTickLabels.every(t => t.fontVariantNumeric === "tabular-nums"));

  // Axis unit labels ("X (cm)" and rotated "Z (cm)")
  assert.ok(ops.texts.some(t => t.text === "X (cm)"), "Expected centered X (cm) axis label");
  assert.ok(ops.texts.some(t => t.text === "Z (cm)" && Math.abs(t.rot + Math.PI / 2) < 1e-6), "Expected rotated Z (cm) axis label");

  // Nature-style bold subplot letters ("a", "b") in exportMode when count > 1
  const tagA = ops.texts.find(t => t.text === "a" && t.font.includes("700 13px"));
  const tagB = ops.texts.find(t => t.text === "b" && t.font.includes("700 13px"));
  assert.ok(tagA && tagB, "Multi-panel exportMode must render bold 'a' and 'b' subplot tags");

  // Scalebar white text halo behind 10.5px label
  assert.ok(
    ops.strokeTexts.some(st => st.strokeStyle === "rgba(255, 255, 255, 0.88)" && st.text.includes("cm")),
    "Scalebar label must draw white strokeText halo before fillText",
  );

  // Altitude coordinate space + metre units -> "Z (m)" and "Y (m)"
  setDisplayUnits({perData: 0.01, name: "m"});
  const altRec = createRecording2dContext();
  drawPanelChrome(altRec.ctx, 800, 600, {panelCount: 1, coordinateSpace: "altitude"}, view, {exportMode: true});
  assert.ok(altRec.ops.texts.some(t => t.text === "Z (m)"), "Altitude mode must label horizontal axis Z (m)");
  assert.ok(altRec.ops.texts.some(t => t.text === "Y (m)"), "Altitude mode must label vertical axis Y (m)");
  assert.ok(!altRec.ops.texts.some(t => t.text === "a"), "Single-panel export must not emit 'a' subplot tag");
  setDisplayUnits({perData: 1, name: "cm"});

  // Upgraded drawSequentialColorbar: barW = 9, 3 outward ticks (min/mid/max), 10px #283934 labels, 10.5px title
  const cbRec = createRecording2dContext();
  drawSequentialColorbar(cbRec.ctx, pane0, {lo: 0, mid: 25, hi: 100, title: "seconds"}, {x: 1050, y: 40});
  const barRect = cbRec.ops.rects.find(r => r.w === 9);
  assert.ok(barRect, "Colorbar width must be upgraded to barW = 9");
  const cbTicks = cbRec.ops.strokes.filter(s => s.strokeStyle === "#334742" && s.path.length === 2 && Math.abs(s.path[0].x - 1050) < 1e-6 && Math.abs(s.path[1].x - 1046.5) < 1e-6);
  assert.equal(cbTicks.length, 3, "Colorbar must draw outward min, mid, and max tick marks");
  for (const expected of ["100", "25", "0", "seconds"]) {
    assert.ok(cbRec.ops.texts.some(t => t.text === expected), `Expected colorbar text '${expected}'`);
  }
});

// 5. Vector exportSpatialSvg parity across Paths, Occupancy, Flow & Transitions
test("exportSpatialSvg mirrors outward 4.5px ticks, axis labels, a/b tags, round joins, halo & barW=9 colorbar", () => {
  const {requireStatic} = createStaticEnv();
  const {
    TrajectoryRenderer, HeatmapRenderer, DirectionRenderer, TransitionRenderer,
    drawPanelChrome, exportSpatialSvg, setDisplayUnits,
  } = requireStatic("renderers.js");
  setDisplayUnits({perData: 1, name: "cm"});

  const traj = Object.assign(Object.create(TrajectoryRenderer.prototype), {
    width: 900, height: 540, fraction: 1, timeLimit: Infinity,
    lineWidth: 1.35, lineOpacity: 0.56,
    ringEnabled: false, dimNonFlying: false, cleanMode: false,
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 2,
      panelNames: ["Amber choice", "Blue choice"],
      panelCounts: [20, 20],
      links: 3,
      vertices: new Float32Array([-15, -10, 0, 5, 0, 5, 12, 22, -10, -5, 8, 18]),
      colors: new Uint8Array([24, 24, 24, 24, 30, 30]),
      panels: new Uint16Array([0, 0, 0, 0, 1, 1]),
      samples: new Float32Array([0.2, 0.2, 0.2, 0.2, 0.4, 0.4]),
      times: new Float32Array([0, 1, 1, 2, 0, 1.5]),
      segments: new Uint32Array([0, 0, 0, 0, 1, 1]),
      colorScale: {lo: 0, hi: 30, title: "cm/s"},
    },
  });

  const trajSvg = exportSpatialSvg(traj);
  assert.ok(trajSvg.startsWith("<?xml version=\"1.0\"") && trajSvg.trim().endsWith("</svg>"));
  assert.match(trajSvg, /stroke="rgba\(28,42,38,0\.32\)" stroke-width="1\.1"/, "SVG must use crisp 1.1px spine");
  assert.match(trajSvg, /stroke="#334742" stroke-width="1\.1"/, "SVG must render outward 4.5px ticks");
  assert.match(trajSvg, />a<\/text>/, "Multi-panel SVG must include bold 'a' tag");
  assert.match(trajSvg, />b<\/text>/, "Multi-panel SVG must include bold 'b' tag");
  assert.match(trajSvg, />X \(cm\)<\/text>/, "SVG must include X (cm) axis unit label");
  assert.match(trajSvg, />Z \(cm\)<\/text>/, "SVG must include Z (cm) axis unit label");
  assert.match(trajSvg, /stroke-linecap="round" stroke-linejoin="round"/, "Trajectory SVG must have round caps and joins");
  assert.match(trajSvg, /M[0-9.-]+ [0-9.-]+L[0-9.-]+ [0-9.-]+L[0-9.-]+ [0-9.-]+/, "Contiguous links in same segment/style must join into continuous polyline");
  assert.match(trajSvg, /paint-order="stroke"/, "SVG scalebar label must have white stroke halo");
  assert.match(trajSvg, /width="9".*fill="url\(#viridis-traj-bar\)"/, "Sequential trajectory SVG must include barW=9 colorbar");

  // Log-scale Occupancy Heatmap SVG
  const heat = Object.assign(Object.create(HeatmapRenderer.prototype), {
    width: 720, height: 540, metric: "time", scale: "log", cleanMode: false,
    valueRange: {lo: 0, hi: 99},
    valueDensity: [0.1, 0.5, 1.0, 0.4],
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1,
      panelNames: ["Log Occupancy"],
      panelCounts: [40],
      nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
      time: new Float32Array([0, 3, 9, 99]),
      count: new Uint32Array([0, 3, 9, 99]),
    },
  });
  const heatSvg = exportSpatialSvg(heat);
  // Log midpoint of [0, 99]: expm1((log1p(0) + log1p(99)) / 2) = sqrt(100) - 1 = 9
  assert.match(heatSvg, />9<\/text>/, "Log-scale heatmap SVG colorbar must place scientifically exact log1p midpoint (9)");
  assert.match(heatSvg, />seconds<\/text>/, "Heatmap SVG colorbar must include rotated metric title");

  // Transition & Direction SVGs
  const trans = Object.assign(Object.create(TransitionRenderer.prototype), {
    width: 720, height: 540, cleanMode: false,
    visualOptions: {outcome: "crossed", display: "fraction", minimumSupport: 2},
    valueRange: {lo: 0, hi: 1},
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1, panelNames: ["Transitions"], nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
      axis: "z", split: 0,
      entered: new Uint32Array([5, 5, 5, 5]),
      crossed: new Uint32Array([1, 3, 4, 5]),
      ended: new Uint32Array([1, 2, 3, 4]),
    },
  });
  const transSvg = exportSpatialSvg(trans);
  assert.match(transSvg, /stroke-dasharray="5 4"/, "Transition SVG must include dashed split guide");
  assert.match(transSvg, />prob\.<\/text>/, "Transition SVG must include prob. colorbar title");

  const dir = Object.assign(Object.create(DirectionRenderer.prototype), {
    width: 720, height: 540, cleanMode: false, abundanceHi: 10,
    visualOptions: {colorMode: "direction", variability: 1},
    view: {xmin: -40, xmax: 40, zmin: -40, zmax: 40},
    data: {
      panelCount: 1, panelNames: ["Local Flow"], nx: 2, nz: 2, x0: -40, z0: -40, bin: 40,
      abundance: new Uint32Array([4, 6, 0, 9]),
      angle: new Float32Array([0, 90, 0, -45]),
      strength: new Float32Array([0.85, 0.7, 0, 0.92]),
    },
  });
  const dirSvg = exportSpatialSvg(dir);
  assert.match(dirSvg, />0°<\/text>/, "Direction SVG must include angular color frame markers");
  assert.match(dirSvg, />−90°<\/text>/);

  // 9-panel StripeFixationConfig family-aware middle-ellipsis parity across Canvas & SVG
  const nineNames = [
    "GratingConfig · static · 0",
    "GratingConfig · cw · 30",
    "GratingConfig · ccw · -30",
    "StripeFixationConfig · white · cylinder · down · 30",
    "StripeFixationConfig · white · cylinder · down · -30",
    "StripeFixationConfig · white · cylinder · up · 30",
    "StripeFixationConfig · white · cylinder · up · -30",
    "StripeFixationConfig · black · cylinder · up · 30",
    "StripeFixationConfig · black · cylinder · up · -30",
  ];
  const nineData = {
    panelCount: 9,
    columns: 3,
    panelNames: nineNames,
    panelCounts: Array(9).fill(32),
    nx: 2, nz: 2, x0: -20, z0: -20, bin: 20,
    time: new Float32Array(36).fill(1),
    count: new Uint32Array(36).fill(1),
    bounds: {xmin: -20, xmax: 20, zmin: -20, zmax: 20},
  };
  const nineCtxCalls = [];
  const nineCtx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    strokeRect() {}, fillRect() {}, translate() {}, rotate() {}, strokeText() {},
    measureText: s => ({width: String(s).length * 6.5}),
    fillText(text) { nineCtxCalls.push(String(text)); },
  };
  drawPanelChrome(nineCtx, 960, 900, nineData, {xmin: -20, xmax: 20, zmin: -20, zmax: 20}, {
    exportMode: true,
    scaleBar: true,
  });
  const stripeCanvasTitles = nineCtxCalls.filter(t => t.startsWith("StripeFix"));
  assert.equal(stripeCanvasTitles.length, 6);
  assert.equal(new Set(stripeCanvasTitles).size, 6, `All 6 StripeFixation panels must keep unique Canvas titles: ${JSON.stringify(stripeCanvasTitles)}`);
  assert.ok(stripeCanvasTitles.some(t => t.includes("white") && t.endsWith(" 30")));
  assert.ok(stripeCanvasTitles.some(t => t.includes("white") && t.endsWith(" -30")));
  assert.ok(stripeCanvasTitles.some(t => t.includes("black") && t.endsWith(" -30")));

  const nineHeat = Object.assign(Object.create(HeatmapRenderer.prototype), {
    width: 960, height: 900, metric: "time", scale: "linear", cleanMode: false,
    valueRange: {lo: 0, hi: 1},
    view: {xmin: -20, xmax: 20, zmin: -20, zmax: 20},
    data: nineData,
  });
  const nineSvg = exportSpatialSvg(nineHeat, {columns: 3, width: 960, height: 900});
  const stripeSvgTitles = [...nineSvg.matchAll(/<text[^>]*>(StripeFix[^<]+)<tspan/g)].map(m => m[1]);
  assert.equal(stripeSvgTitles.length, 6);
  assert.equal(new Set(stripeSvgTitles).size, 6, `All 6 StripeFixation panels must keep unique SVG titles: ${JSON.stringify(stripeSvgTitles)}`);
});

console.log(`PASS: ${passed} publication spatial test suites succeeded.`);
