import {
  NATIVE_PALETTE, NEUTRAL_INDEX, NON_FLYING_COLOR_BIT, NON_FLYING_OPACITY,
  NON_FLYING_SATURATION, PALETTE_FLOATS, circleEntryFraction, effectiveDevicePixelRatio,
  equalScaleView, formatNumber, panelLayout, panelPane, squareBounds,
} from "./palette_units.js";
import {
  SpatialBase, drawCurrentPoses, drawMarginalProfiles, drawMirrorGuide,
  drawPanelChrome, drawPanelRings, drawPanelRois, drawPanelWindows,
  drawSequentialColorbar, installResize, installSpatialInteraction,
  panelHasBilateralTargets, setupCanvas, smoothDensity,
} from "./chrome_interaction.js";

function shader(gl, type, source) {
  const result = gl.createShader(type);
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result));
  return result;
}

function program(gl, vertex, fragment) {
  const result = gl.createProgram();
  gl.attachShader(result, shader(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(result, shader(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(result);
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
  return result;
}

export class TrajectoryRenderer extends SpatialBase {
  constructor(host, onViewChange) {
    super(host, onViewChange);
    this.canvas = document.createElement("canvas");
    this.overlay = document.createElement("canvas");
    host.append(this.canvas, this.overlay);
    this.gl = this.canvas.getContext("webgl2", {antialias: true, alpha: false});
    if (!this.gl) throw new Error("This dashboard requires WebGL2 for dense trajectories.");
    this.ctx = this.overlay.getContext("2d");
    this.fraction = 1;
    this.timeLimit = 1e30;
    this.futureContext = false;
    this.selectedSegment = -1;
    this.sequentialCodes = null;
    this.sequentialThrough = -1;
    this.lineWidth = 1.35;
    this.lineOpacity = .56;
    this.dimNonFlying = false;
    this.dpr = effectiveDevicePixelRatio();
    this._dprOverride = null;
    this.exportMode = false;
    this._marginalProfiles = null;
    this._initGl();
    installSpatialInteraction(this, this.overlay);
    installResize(this);
  }
  _initGl() {
    const gl = this.gl;
    this.program = program(gl, `#version 300 es
      precision highp float;
      layout(location=0) in vec4 a_segment;
      layout(location=1) in float a_panel;
      layout(location=2) in float a_color;
      layout(location=3) in vec2 a_time;
      layout(location=4) in float a_sample;
      layout(location=5) in float a_visible;
      layout(location=6) in float a_segment_id;
      uniform vec4 u_view;
      uniform vec2 u_grid;
      uniform vec2 u_canvas;
      uniform vec4 u_pane;
      uniform float u_fraction;
      uniform float u_time;
      uniform float u_selected_segment;
      uniform float u_line_width;
      uniform float u_aa_feather;
      uniform float u_opacity;
      uniform bool u_dim_non_flying;
      uniform sampler2D u_ring_entries;
      uniform float u_ring_enabled;
      uniform float u_ring_context;
      uniform float u_ring_texture_width;
      uniform vec4 u_palette[64];
      out vec4 v_color;
      out float v_inside;
      out vec2 v_pane_uv;
      out vec2 v_local;
      out vec3 v_capsule;

      vec2 worldToPixel(vec2 world, vec2 paneOrigin, vec2 paneSize) {
        float ux = (world.x - u_view.x) / (u_view.y - u_view.x);
        float uz = (world.y - u_view.z) / (u_view.w - u_view.z);
        return paneOrigin + vec2(ux * paneSize.x, (1.0 - uz) * paneSize.y);
      }

      void main() {
        vec2 world0 = a_segment.xy;
        vec2 world1 = a_segment.zw;
        float fraction = clamp(
          (u_time - a_time.x) / max(0.000001, a_time.y - a_time.x), 0.0, 1.0
        );
        world1 = mix(world0, world1, fraction);
        float col = mod(a_panel, u_grid.x);
        float row = floor(a_panel / u_grid.x);
        vec2 cell = u_canvas / u_grid;
        vec2 paneOrigin = vec2(col * cell.x + u_pane.x, row * cell.y + u_pane.y);
        vec2 paneSize = max(vec2(1.0), u_pane.zw);

        vec2 p0Px = worldToPixel(world0, paneOrigin, paneSize);
        vec2 p1Px = worldToPixel(world1, paneOrigin, paneSize);
        vec2 directionPx = p1Px - p0Px;
        float segLen = length(directionPx);
        vec2 dirUnit = segLen > 0.0001 ? (directionPx / segLen) : vec2(1.0, 0.0);
        vec2 normalUnit = vec2(-dirUnit.y, dirUnit.x);

        float halfWidth = max(0.35, u_line_width * 0.5);
        float feather = max(1.0, u_aa_feather);
        float halfExtent = halfWidth + feather;

        int vertex = gl_VertexID % 6;
        bool atEnd = vertex == 2 || vertex == 3 || vertex == 5;
        bool positive = vertex == 1 || vertex == 4 || vertex == 5;
        float side = positive ? 1.0 : -1.0;
        float capSign = atEnd ? 1.0 : -1.0;

        vec2 basePx = atEnd ? p1Px : p0Px;
        vec2 vertexPx = basePx + dirUnit * (capSign * halfExtent) + normalUnit * (side * halfExtent);
        gl_Position = vec4(
          vertexPx.x / u_canvas.x * 2.0 - 1.0,
          1.0 - vertexPx.y / u_canvas.y * 2.0,
          0.0,
          1.0
        );
        v_pane_uv = (vertexPx - paneOrigin) / paneSize;
        float alongPx = (atEnd ? segLen : 0.0) + capSign * halfExtent;
        float acrossPx = side * halfExtent;
        v_local = vec2(alongPx / halfWidth, acrossPx / halfWidth);
        v_capsule = vec3(segLen / halfWidth, halfWidth, feather);

        int segmentId = max(0, int(a_segment_id + .5));
        int textureWidth = max(1, int(u_ring_texture_width + .5));
        float ringEntry = texelFetch(
          u_ring_entries, ivec2(segmentId % textureWidth, segmentId / textureWidth), 0
        ).r;
        bool ringMatch = ringEntry >= 0.0;
        bool contextPath = u_ring_enabled > .5 && !ringMatch && u_ring_context > .5;
        bool ringVisible = u_ring_enabled < .5 || ringMatch || contextPath;
        float vertexTime = atEnd ? a_time.y : a_time.x;
        bool beforeRing = u_ring_enabled > .5 && ringMatch && vertexTime < ringEntry;
        int packedColor = int(a_color + .5);
        int colorIndex = (beforeRing || contextPath) ? 20 : (packedColor & 63);
        v_color = u_palette[colorIndex];
        v_color.a = u_opacity * (contextPath ? .10 : (colorIndex == 20 ? .72 : 1.0));
        if (u_dim_non_flying && (packedColor & ${NON_FLYING_COLOR_BIT}) != 0 && !beforeRing && !contextPath) {
          float gray = dot(v_color.rgb, vec3(.2126, .7152, .0722));
          v_color.rgb = mix(vec3(gray), v_color.rgb, ${NON_FLYING_SATURATION});
          v_color.a *= ${NON_FLYING_OPACITY};
        }
        bool selected = u_selected_segment < 0.0 || abs(a_segment_id - u_selected_segment) < .5;
        v_inside = (a_sample <= u_fraction && a_time.x <= u_time && a_visible > .5
          && selected && ringVisible) ? 1.0 : 0.0;
      }`, `#version 300 es
      precision highp float;
      in vec4 v_color;
      in float v_inside;
      in vec2 v_pane_uv;
      in vec2 v_local;
      in vec3 v_capsule;
      out vec4 outColor;
      void main() {
        if (v_inside < .5 || v_pane_uv.x < 0.0 || v_pane_uv.x > 1.0
          || v_pane_uv.y < 0.0 || v_pane_uv.y > 1.0) discard;
        float segLenNorm = v_capsule.x;
        float halfWidth = v_capsule.y;
        float feather = v_capsule.z;
        float clampedAlong = clamp(v_local.x, 0.0, segLenNorm);
        float normDist = length(vec2(v_local.x - clampedAlong, v_local.y));
        float aaPx = clamp(0.62 + 0.14 * feather, 0.65, 1.2);
        float aaNorm = aaPx / max(0.35, halfWidth);
        float coverage = 1.0 - smoothstep(max(0.0, 1.0 - aaNorm), 1.0 + aaNorm, normDist);
        if (coverage <= 0.004) discard;
        outColor = vec4(v_color.rgb, v_color.a * coverage);
      }
    `);
    this.uniforms = Object.fromEntries([
      "u_view", "u_grid", "u_canvas", "u_pane", "u_fraction", "u_time",
      "u_selected_segment", "u_line_width", "u_aa_feather", "u_opacity", "u_dim_non_flying",
      "u_ring_entries", "u_ring_enabled", "u_ring_context", "u_ring_texture_width", "u_palette[0]",
    ].map(name => [name, gl.getUniformLocation(this.program, name)]));
    gl.useProgram(this.program);
    gl.uniform4fv(this.uniforms["u_palette[0]"], PALETTE_FLOATS);
    this.vao = gl.createVertexArray();
    this.buffers = Array.from({length: 7}, () => gl.createBuffer());
    this.ringTexture = gl.createTexture();
    this.ringEntries = new Float32Array([-1]);
    this.ringTextureWidth = 1;
    this.ringEnabled = false;
    this.ringContext = true;
    this._uploadRingEntries();
  }
  _attribute(index, data, size, type, normalized = false, stride = 0) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[index]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, type, normalized, stride, 0);
    gl.vertexAttribDivisor(index, 1);
  }
  setData(data, preserveView = true) {
    this.data = data;
    this._marginalProfiles = null;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    this._attribute(0, data.vertices, 4, gl.FLOAT);
    this._attribute(1, data.panels, 1, gl.UNSIGNED_SHORT, false, 4);
    this._attribute(2, data.colors, 1, gl.UNSIGNED_BYTE, false, 2);
    this._attribute(3, data.times, 2, gl.FLOAT);
    this._attribute(4, data.samples, 1, gl.FLOAT, false, 8);
    this.visibility = new Uint8Array(data.links);
    this.visibility.fill(255);
    this._attribute(5, this.visibility, 1, gl.UNSIGNED_BYTE, true);
    this._attribute(6, data.segments, 1, gl.UNSIGNED_INT, false, 8);
    this._refreshVisibility();
    gl.bindVertexArray(null);
    this.instanceCount = data.links;
    this.ringEntries = new Float32Array(Math.max(1, data.segmentCount || 1));
    this.ringEntries.fill(-1);
    this.segmentLinkStart = new Int32Array(this.ringEntries.length); this.segmentLinkStart.fill(-1);
    this.segmentLinkEnd = new Int32Array(this.ringEntries.length); this.segmentLinkEnd.fill(-1);
    this.segmentMinX = new Float32Array(this.ringEntries.length); this.segmentMinX.fill(Infinity);
    this.segmentMaxX = new Float32Array(this.ringEntries.length); this.segmentMaxX.fill(-Infinity);
    this.segmentMinZ = new Float32Array(this.ringEntries.length); this.segmentMinZ.fill(Infinity);
    this.segmentMaxZ = new Float32Array(this.ringEntries.length); this.segmentMaxZ.fill(-Infinity);
    for (let link = 0; link < data.links; link += 1) {
      const segment = data.segments[link * 2], vertex = link * 4;
      if (this.segmentLinkStart[segment] < 0) this.segmentLinkStart[segment] = link;
      this.segmentLinkEnd[segment] = link + 1;
      const x0 = data.vertices[vertex], z0 = data.vertices[vertex + 1];
      const x1 = data.vertices[vertex + 2], z1 = data.vertices[vertex + 3];
      this.segmentMinX[segment] = Math.min(this.segmentMinX[segment], x0, x1);
      this.segmentMaxX[segment] = Math.max(this.segmentMaxX[segment], x0, x1);
      this.segmentMinZ[segment] = Math.min(this.segmentMinZ[segment], z0, z1);
      this.segmentMaxZ[segment] = Math.max(this.segmentMaxZ[segment], z0, z1);
    }
    this.hoverBins = 64; this.hoverBuckets = new Map(); this.hoverBounds = squareBounds(data.bounds);
    const xSpan = Math.max(1e-9, this.hoverBounds.xmax - this.hoverBounds.xmin);
    const zSpan = Math.max(1e-9, this.hoverBounds.zmax - this.hoverBounds.zmin);
    for (let link = 0; link < data.links; link += 1) {
      const vertex = link * 4, panel = data.panels[link * 2];
      const x = (data.vertices[vertex] + data.vertices[vertex + 2]) / 2;
      const z = (data.vertices[vertex + 1] + data.vertices[vertex + 3]) / 2;
      const ix = Math.max(0, Math.min(this.hoverBins - 1, Math.floor((x - this.hoverBounds.xmin) / xSpan * this.hoverBins)));
      const iz = Math.max(0, Math.min(this.hoverBins - 1, Math.floor((z - this.hoverBounds.zmin) / zSpan * this.hoverBins)));
      const key = `${panel}|${ix}|${iz}`, bucket = this.hoverBuckets.get(key) || [];
      if (bucket.length < 180) bucket.push(link);
      this.hoverBuckets.set(key, bucket);
    }
    this.ringEnabled = false;
    this._uploadRingEntries();
    if (!preserveView || !this.view) this.view = squareBounds(data.bounds);
    this.draw();
  }
  marginalProfiles() {
    if (this._marginalProfiles || !this.data?.vertices?.length) return this._marginalProfiles;
    const bins = 72, bounds = squareBounds(this.data.bounds);
    const xStep = (bounds.xmax - bounds.xmin) / bins;
    const zStep = (bounds.zmax - bounds.zmin) / bins;
    const xCounts = Array.from({length: this.data.panelCount}, () => new Float64Array(bins));
    const zCounts = Array.from({length: this.data.panelCount}, () => new Float64Array(bins));
    const stride = Math.max(1, Math.ceil(this.data.links / 120000));
    for (let link = 0; link < this.data.links; link += stride) {
      const panel = this.data.panels[link * 2], vertex = link * 4;
      const segment = this.data.segments?.[link * 2];
      if (panel < 0 || panel >= this.data.panelCount) continue;
      if (this.ringEnabled && Number.isFinite(segment) && this.ringEntries[segment] < 0) continue;
      if (this.data.samples?.[link * 2] > this.fraction || this.visibility?.[link] === 0) continue;
      const x = this.data.vertices[vertex + 2], z = this.data.vertices[vertex + 3];
      const ix = Math.floor((x - bounds.xmin) / Math.max(1e-12, bounds.xmax - bounds.xmin) * bins);
      const iz = Math.floor((z - bounds.zmin) / Math.max(1e-12, bounds.zmax - bounds.zmin) * bins);
      if (ix >= 0 && ix < bins) xCounts[panel][ix] += 1;
      if (iz >= 0 && iz < bins) zCounts[panel][iz] += 1;
    }
    this._marginalProfiles = xCounts.map((xValues, panel) => ({
      xValues: smoothDensity(xValues), zValues: smoothDensity(zCounts[panel]),
      x0: bounds.xmin + xStep * .5, z0: bounds.zmin + zStep * .5,
      xStep, zStep,
    }));
    return this._marginalProfiles;
  }
  tooltipText(point) {
    if (!this.data?.segmentLabels || !this.hoverBuckets || !this.view) return null;
    const xSpan = Math.max(1e-9, this.hoverBounds.xmax - this.hoverBounds.xmin);
    const zSpan = Math.max(1e-9, this.hoverBounds.zmax - this.hoverBounds.zmin);
    const ix = Math.floor((point.x - this.hoverBounds.xmin) / xSpan * this.hoverBins);
    const iz = Math.floor((point.z - this.hoverBounds.zmin) / zSpan * this.hoverBins);
    let best = -1, bestDistance = ((this.view.xmax - this.view.xmin) * .014) ** 2;
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      for (const link of this.hoverBuckets.get(`${point.panel}|${ix + dx}|${iz + dz}`) || []) {
        const vertex = link * 4;
        const x0 = this.data.vertices[vertex], z0 = this.data.vertices[vertex + 1];
        const x1 = this.data.vertices[vertex + 2], z1 = this.data.vertices[vertex + 3];
        const vx = x1 - x0, vz = z1 - z0, length2 = vx * vx + vz * vz;
        const t = length2 > 0 ? Math.max(0, Math.min(1, ((point.x - x0) * vx + (point.z - z0) * vz) / length2)) : 0;
        const distance = (point.x - x0 - vx * t) ** 2 + (point.z - z0 - vz * t) ** 2;
        if (distance < bestDistance) { bestDistance = distance; best = link; }
      }
    }
    if (best < 0) return `${this.data.panelNames?.[point.panel] || "All"} · X ${formatNumber(point.x, 1)} · Z ${formatNumber(point.z, 1)}`;
    const segment = this.data.segments[best * 2];
    return `${this.data.segmentLabels[segment]} · X ${formatNumber(point.x, 1)} · Z ${formatNumber(point.z, 1)}`;
  }
  _uploadRingEntries() {
    const gl = this.gl;
    const maxWidth = Math.max(1, Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE)));
    this.ringTextureWidth = Math.min(maxWidth, Math.max(1, this.ringEntries.length));
    const height = Math.max(1, Math.ceil(this.ringEntries.length / this.ringTextureWidth));
    const packed = new Float32Array(this.ringTextureWidth * height);
    packed.fill(-1); packed.set(this.ringEntries);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, this.ringTextureWidth, height, 0, gl.RED, gl.FLOAT, packed);
  }
  setRingObserver(enabled, rings, match = "any", showContext = true) {
    if (!this.data) return {matches: 0, buildMs: 0};
    const started = performance.now();
    const active = (rings || []).filter(ring => Number(ring.r) > 0).map(ring => ({
      x: Number(ring.x) || 0, z: Number(ring.z) || 0, r: Math.max(.01, Number(ring.r) || .01),
    }));
    this.data.rings = active; this.data.ringEnabled = !!enabled; this.data.ringMatch = match;
    this.ringEnabled = !!enabled && active.length > 0;
    this.ringContext = !!showContext;
    this.ringEntries.fill(-1);
    let matches = this.ringEnabled ? 0 : (this.data.visibleSegments || 0);
    if (this.ringEnabled) {
      for (let segment = 0; segment < this.ringEntries.length; segment += 1) {
        const first = this.segmentLinkStart[segment], end = this.segmentLinkEnd[segment];
        if (first < 0 || end <= first) continue;
        let entry = match === "all" ? -Infinity : Infinity, reached = 0;
        for (let index = 0; index < active.length; index += 1) {
          const ring = active[index];
          if (this.segmentMaxX[segment] < ring.x - ring.r || this.segmentMinX[segment] > ring.x + ring.r
              || this.segmentMaxZ[segment] < ring.z - ring.r || this.segmentMinZ[segment] > ring.z + ring.r) continue;
          let ringEntry = -1;
          for (let link = first; link < end; link += 1) {
            const vertex = link * 4, time = link * 2;
            const fraction = circleEntryFraction(
              this.data.vertices[vertex], this.data.vertices[vertex + 1],
              this.data.vertices[vertex + 2], this.data.vertices[vertex + 3], ring,
            );
            if (fraction == null) continue;
            ringEntry = this.data.times[time]
              + fraction * (this.data.times[time + 1] - this.data.times[time]);
            break;
          }
          if (ringEntry >= 0) {
            reached += 1;
            entry = match === "all" ? Math.max(entry, ringEntry) : Math.min(entry, ringEntry);
          }
          if (match !== "all" && reached) break;
        }
        const qualifies = match === "all" ? reached === active.length : reached > 0;
        if (qualifies) { this.ringEntries[segment] = entry; matches += 1; }
      }
    }
    this.data.ringMatches = matches;
    this._marginalProfiles = null;
    this._uploadRingEntries();
    this.drawGl(); this.drawOverlay();
    return {matches, buildMs: performance.now() - started};
  }
  _refreshVisibility() {
    if (!this.data?.animals || !this.visibility) return;
    const allowed = this.sequentialThrough < 0 || !this.sequentialCodes
      ? null
      : new Set(this.sequentialCodes.slice(0, this.sequentialThrough + 1));
    for (let i = 0; i < this.visibility.length; i += 1) {
      const animalOk = this.animalVisibility?.[this.data.animals[i * 2]] !== false;
      const seqOk = !allowed || allowed.has(this.data.segments[i * 2]);
      this.visibility[i] = animalOk && seqOk ? 255 : 0;
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[5]);
    gl.bufferData(gl.ARRAY_BUFFER, this.visibility, gl.DYNAMIC_DRAW);
    this._marginalProfiles = null;
  }
  setAnimalVisibility(visible) {
    this.animalVisibility = visible ? [...visible] : null;
    this._refreshVisibility();
    this.drawGl(); if (this.marginalsVisible) this.drawOverlay();
  }
  setFraction(value) {
    this.fraction = Math.max(.01, Math.min(1, value)); this._marginalProfiles = null;
    this.drawGl(); if (this.marginalsVisible) this.drawOverlay();
  }
  setTime(value) { this.timeLimit = Number.isFinite(value) ? value : 1e30; this.drawGl(); }
  setFutureContext(enabled) { this.futureContext = !!enabled; }
  setPlaybackSegment(value) {
    this.selectedSegment = Number.isFinite(Number(value)) ? Number(value) : -1;
    this.drawGl();
  }
  setSequentialAccumulate(orderedCodes, throughIndex = -1) {
    this.sequentialCodes = Array.isArray(orderedCodes) ? orderedCodes : null;
    this.sequentialThrough = Number.isFinite(throughIndex) ? throughIndex : -1;
    this.selectedSegment = -1;
    this._refreshVisibility();
    this.drawGl();
  }
  setLineStyle(width, opacity) {
    this.lineWidth = Math.max(.5, Math.min(8, Number(width) || 1.35));
    this.lineOpacity = Math.max(.03, Math.min(1, Number(opacity) || .56));
    this.drawGl();
  }
  setDimNonFlying(enabled, redraw = true) {
    if (this.dimNonFlying === enabled) return;
    this.dimNonFlying = enabled;
    if (redraw && this.data) this.draw();
  }
  setObservationWindows(windows) {
    if (!this.data) return;
    this.data.windows = (windows || []).map(window => ({...window}));
    this.drawOverlay();
  }
  setSegmentObserver(segmentCodes, showContext = true) {
    if (!this.data) return;
    this.ringEntries.fill(-1);
    for (const code of segmentCodes || []) if (code >= 0 && code < this.ringEntries.length) this.ringEntries[code] = 0;
    this.ringEnabled = !!segmentCodes?.length;
    this.ringContext = !!showContext;
    this.data.ringEnabled = false;
    this._marginalProfiles = null;
    this._uploadRingEntries(); this.draw();
  }
  _effectiveDpr() {
    if (Number.isFinite(this._dprOverride) && this._dprOverride > 0) return this._dprOverride;
    if (Number.isFinite(this.dpr) && this.dpr > 0) return this.dpr;
    return effectiveDevicePixelRatio();
  }
  resize() {
    const dpr = setupCanvas(this.canvas, this.width, this.height, this._dprOverride);
    this.dpr = dpr;
    setupCanvas(this.overlay, this.width, this.height, this._dprOverride);
    this.gl.viewport(
      0,
      0,
      this.gl.drawingBufferWidth || Math.max(1, Math.round(this.width * dpr)),
      this.gl.drawingBufferHeight || Math.max(1, Math.round(this.height * dpr)),
    );
  }
  drawGl() {
    const gl = this.gl;
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.data || !this.view || !this.instanceCount) return;
    const dpr = this._effectiveDpr();
    const physW = gl.drawingBufferWidth || Math.max(1, Math.round(this.width * dpr));
    const physH = gl.drawingBufferHeight || Math.max(1, Math.round(this.height * dpr));
    const scaleX = physW / Math.max(1, this.width);
    const scaleY = physH / Math.max(1, this.height);
    const pixelScale = Math.max(1, (scaleX + scaleY) * .5);
    const layout = panelLayout(this.width, this.height, this.data.panelCount, this.data.columns);
    const pane = panelPane(layout, 0);
    const shown = equalScaleView(this.view, pane);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform4f(this.uniforms.u_view, shown.xmin, shown.xmax, shown.zmin, shown.zmax);
    gl.uniform2f(this.uniforms.u_grid, layout.cols, layout.rows);
    gl.uniform2f(this.uniforms.u_canvas, physW, physH);
    gl.uniform4f(
      this.uniforms.u_pane,
      (pane.left - pane.cellLeft) * scaleX,
      (pane.top - pane.cellTop) * scaleY,
      pane.width * scaleX,
      pane.height * scaleY,
    );
    gl.uniform1f(this.uniforms.u_fraction, this.fraction);
    gl.uniform1f(this.uniforms.u_time, this.timeLimit);
    gl.uniform1f(this.uniforms.u_selected_segment, this.selectedSegment);
    gl.uniform1f(this.uniforms.u_line_width, (this.lineWidth ?? 1.35) * pixelScale);
    gl.uniform1f(this.uniforms.u_aa_feather, 1.0 * pixelScale);
    gl.uniform1f(this.uniforms.u_opacity, this.lineOpacity ?? .56);
    gl.uniform1i(this.uniforms.u_dim_non_flying, this.dimNonFlying ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTexture);
    gl.uniform1i(this.uniforms.u_ring_entries, 0);
    gl.uniform1f(this.uniforms.u_ring_enabled, this.ringEnabled ? 1 : 0);
    gl.uniform1f(this.uniforms.u_ring_context, this.ringContext ? 1 : 0);
    gl.uniform1f(this.uniforms.u_ring_texture_width, this.ringTextureWidth);
    gl.bindVertexArray(this.vao);
    if (this.futureContext && this.timeLimit < 1e29) {
      gl.uniform1f(this.uniforms.u_time, 1e30);
      gl.uniform1f(this.uniforms.u_opacity, Math.min(.10, (this.lineOpacity ?? .56) * .16));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.instanceCount);
      gl.uniform1f(this.uniforms.u_time, this.timeLimit);
      gl.uniform1f(this.uniforms.u_opacity, this.lineOpacity ?? .56);
    }
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.instanceCount);
    gl.bindVertexArray(null);
  }
  draw() {
    this.drawGl();
    this.drawOverlay();
  }
  drawOverlay() {
    const dpr = setupCanvas(this.overlay, this.width, this.height, this._dprOverride);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.width, this.height);
    if (this.data) {
      drawPanelChrome(this.ctx, this.width, this.height, this.data, this.view, {
        cleanMode: this.cleanMode,
        exportMode: Boolean(this.exportMode),
        suppressSubplotTags: Boolean(this.suppressSubplotTags),
        hideTicks: this.cleanMode,
        showGrid: this.gridVisible && !this.cleanMode,
        scaleBar: true,
      });
      drawPanelRois(this.ctx, this.width, this.height, this.data, this.view, this.roisVisible);
      drawCurrentPoses(this.ctx, this.width, this.height, this.data, this.view);
      drawPanelRings(this.ctx, this.width, this.height, this.data, this.view);
      drawPanelWindows(this.ctx, this.width, this.height, this.data, this.view);
      if (this.marginalsVisible && this.data.vertices?.length) {
        const layout = panelLayout(this.width, this.height, this.data.panelCount, this.data.columns);
        const profiles = this.marginalProfiles();
        for (let panel = 0; panel < this.data.panelCount; panel += 1) {
          const pane = panelPane(layout, panel);
          drawMarginalProfiles(this.ctx, pane, profiles[panel], equalScaleView(this.view, pane));
        }
      }
      drawMirrorGuide(this.ctx, this.width, this.height, this.data, this.view, this.mirrorGuide);
      if (!this.cleanMode && this.data.colorScale) {
        const layout = panelLayout(this.width, this.height, this.data.panelCount, this.data.columns);
        // Draw one clean colorbar on the top-rightmost panel only, below any choice badge.
        const refPanel = Math.min(this.data.panelCount - 1, layout.cols - 1);
        const pane = panelPane(layout, refPanel);
        const offsetY = panelHasBilateralTargets(this.data, refPanel) ? 30 : 10;
        drawSequentialColorbar(this.ctx, pane, this.data.colorScale, {offsetY, backdrop: true});
      }
      if (!this.cleanMode && this.data.colorBy === "flight") {
        const layout = panelLayout(this.width, this.height, this.data.panelCount, this.data.columns);
        const pane = panelPane(layout, 0);
        this.ctx.save();
        this.ctx.font = "11px Inter, -apple-system, system-ui, sans-serif";
        const entries = [[57, "Flying"], [56, "Not flying"], [NEUTRAL_INDEX, "Unmeasured"]];
        const widths = entries.map(([, label]) => (this.ctx.measureText?.(label)?.width || label.length * 6.5) + 23);
        const width = widths.reduce((a, b) => a + b, 0) + 8;
        const stacked = width > pane.width;
        const left = stacked ? pane.left : Math.max(pane.left, pane.right - width);
        const top = pane.top + (panelHasBilateralTargets(this.data, 0) ? 26 : 6);
        this.ctx.fillStyle = "rgba(255,255,255,.92)";
        this.ctx.fillRect(left, top, stacked ? Math.max(...widths) + 8 : width, stacked ? 56 : 22);
        let x = left + 6, y = top + 11;
        this.ctx.textBaseline = "middle";
        for (const [index, [color, label]] of entries.entries()) {
          this.ctx.fillStyle = NATIVE_PALETTE[color];
          this.ctx.fillRect(x, y - 2, 10, 4);
          this.ctx.fillStyle = "#26332f";
          this.ctx.fillText(label, x + 14, y);
          if (stacked) y += 17;
          else x += widths[index];
        }
        this.ctx.restore();
      }
      if (!this.cleanMode && this.dimNonFlying) {
        const layout = panelLayout(this.width, this.height, this.data.panelCount, this.data.columns);
        const pane = panelPane(layout, 0), label = "Muted · not flying";
        const right = pane.right - 6, bottom = pane.bottom - 6;
        this.ctx.save();
        this.ctx.font = "11px Inter, -apple-system, system-ui, sans-serif";
        this.ctx.textAlign = "right";
        this.ctx.textBaseline = "bottom";
        const width = this.ctx.measureText?.(label)?.width || label.length * 6.5;
        this.ctx.fillStyle = "rgba(255,255,255,.92)";
        this.ctx.fillRect(right - width - 8, bottom - 16, width + 12, 19);
        this.ctx.fillStyle = "#52645e";
        this.ctx.fillText(label, right, bottom);
        this.ctx.restore();
      }
    }
  }
  snapshotDataUrl(
    exportWidth = 1200,
    exportHeight = 700,
    {exportScale = 2.5, exportMode = true, suppressSubplotTags = false} = {},
  ) {
    if (!this.data) return null;
    const previousWidth = this.width, previousHeight = this.height;
    const previousDprOverride = this._dprOverride;
    const previousExportMode = this.exportMode;
    const previousSuppressTags = this.suppressSubplotTags;
    exportWidth = Math.max(320, Math.round(Number(exportWidth) || 1200));
    exportHeight = Math.max(240, Math.round(Number(exportHeight) || 700));
    const rawScale = Number.isFinite(Number(exportScale)) && Number(exportScale) > 0
      ? Number(exportScale)
      : effectiveDevicePixelRatio();
    const maxBufferDim = typeof this.gl?.getParameter === "function" && this.gl.MAX_RENDERBUFFER_SIZE
      ? Math.min(4800, Number(this.gl.getParameter(this.gl.MAX_RENDERBUFFER_SIZE)) || 4800)
      : 4800;
    const targetScale = Math.min(4, Math.max(1, Math.min(rawScale, maxBufferDim / Math.max(exportWidth, exportHeight))));
    const staged = this.width !== exportWidth || this.height !== exportHeight
      || this._dprOverride !== targetScale || Boolean(this.exportMode) !== Boolean(exportMode)
      || Boolean(this.suppressSubplotTags) !== Boolean(suppressSubplotTags);
    try {
      this._dprOverride = targetScale;
      this.exportMode = Boolean(exportMode);
      this.suppressSubplotTags = Boolean(suppressSubplotTags);
      if (staged) {
        this.width = exportWidth; this.height = exportHeight;
        this.resize();
      }
      this.draw();
      const gl = this.gl;
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      if (!(width > 0 && height > 0) || gl.isContextLost?.()) return null;
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let ink = 0;
      for (let index = 0; index < pixels.length; index += 64) {
        if (pixels[index] < 248 || pixels[index + 1] < 248 || pixels[index + 2] < 248) ink += 1;
      }
      this.lastSnapshotInk = ink;
      const stride = width * 4, scratch = new Uint8Array(stride);
      for (let row = 0; row < Math.floor(height / 2); row += 1) {
        const top = row * stride, bottom = (height - row - 1) * stride;
        scratch.set(pixels.subarray(top, top + stride));
        pixels.copyWithin(top, bottom, bottom + stride);
        pixels.set(scratch, bottom);
      }
      const output = document.createElement("canvas");
      output.width = width; output.height = height;
      const context = output.getContext("2d");
      context.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), width, height), 0, 0);
      context.drawImage(this.overlay, 0, 0, width, height);
      return output.toDataURL("image/png");
    } finally {
      this._dprOverride = previousDprOverride;
      this.exportMode = previousExportMode;
      this.suppressSubplotTags = previousSuppressTags;
      if (staged) {
        this.width = previousWidth; this.height = previousHeight;
        this.resize(); this.draw();
      }
    }
  }
}
