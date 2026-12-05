import {
  angleColor, equalScaleView, formatNumber, formatPhysical, formatResultant,
  hexRgb, quantile, sequentialColor,
} from "./palette_units.js";
import {CanvasSpatialRenderer, drawSequentialColorbar, setupCanvas} from "./chrome_interaction.js";

export class HeatmapRenderer extends CanvasSpatialRenderer {
  constructor(host, onViewChange) {
    super(host, onViewChange);
    this.metric = "time";
    this.scale = "linear";
    this.clipMode = "percentile";
    this.clipMin = 0;
    this.clipMax = 99;
    this.textures = [];
    this.valueDensity = [];
  }
  rightReserve() {
    // Dock one shared colorbar + KDE profile in a dedicated right gutter so it
    // never overlaps right-side target rings inside spatial panes.
    return this.cleanMode ? 0 : 68;
  }
  setMetricScale(metric, scale, clipMode = this.clipMode,
                 clipMin = this.clipMin, clipMax = this.clipMax) {
    this.metric = metric;
    this.scale = scale;
    this.clipMode = clipMode || "percentile";
    this.clipMin = clipMin;
    this.clipMax = clipMax;
    this.buildTextures();
    this.draw();
  }
  onDataChanged() { this.buildTextures(); }
  tooltipText(point) {
    const ix = Math.floor((point.x - this.data.x0) / this.data.bin);
    const iz = Math.floor((point.z - this.data.z0) / this.data.bin);
    if (ix < 0 || ix >= this.data.nx || iz < 0 || iz >= this.data.nz) return null;
    const cells = this.data.nx * this.data.nz;
    const index = point.panel * cells + iz * this.data.nx + ix;
    let value = this.metric === "count" ? this.data.count[index] : this.data.time[index];
    let unit = this.metric === "count" ? "samples" : "s";
    if (this.metric === "percent") {
      let total = 0;
      for (let i = 0; i < cells; i += 1) total += this.data.time[point.panel * cells + i];
      value = total > 0 ? this.data.time[index] / total * 100 : 0;
      unit = "%";
    }
    return `${this.data.panelNames?.[point.panel] || "All"} · ${formatNumber(value, 1)} ${unit} · X ${formatNumber(point.x, 1)} · Z ${formatNumber(point.z, 1)}`;
  }
  buildTextures() {
    this.textures = [];
    if (!this.data) return;
    const {nx, nz, panelCount, count, time} = this.data;
    const cells = nx * nz;
    const panelValues = [];
    const positive = [];
    for (let panel = 0; panel < panelCount; panel += 1) {
      let total = 0;
      for (let i = 0; i < cells; i += 1) total += time[panel * cells + i];
      const values = new Float32Array(cells);
      for (let i = 0; i < cells; i += 1) {
        const index = panel * cells + i;
        const value = this.metric === "count" ? count[index]
          : (this.metric === "percent" ? (total > 0 ? time[index] / total * 100 : 0) : time[index]);
        values[i] = value;
        if (value > 0 && Number.isFinite(value)) positive.push(value);
      }
      panelValues.push(values);
    }
    positive.sort((a, b) => a - b);
    const autoLo = positive[0] || 0, autoHi = positive[positive.length - 1] || 1;
    let lo, hi;
    if (this.clipMode === "percentile") {
      lo = quantile(positive, Math.max(0, Math.min(100, Number(this.clipMin) || 0)) / 100);
      hi = quantile(positive, Math.max(0, Math.min(100, Number(this.clipMax) || 99)) / 100);
    } else {
      lo = this.clipMin != null && Number.isFinite(Number(this.clipMin)) ? Number(this.clipMin) : autoLo;
      hi = this.clipMax != null && Number.isFinite(Number(this.clipMax)) ? Number(this.clipMax) : autoHi;
    }
    if (!Number.isFinite(lo)) lo = autoLo;
    if (!Number.isFinite(hi) || hi <= lo) hi = Math.max(autoHi, lo + 1e-9);
    this.valueRange = {lo, hi};
    const transform = value => this.scale === "log" ? Math.log1p(Math.max(0, value)) : value;
    const scaledLo = transform(lo), scaledHi = transform(hi);
    const density = new Float32Array(28);
    for (const value of positive) {
      const norm = (transform(value) - scaledLo) / Math.max(1e-12, scaledHi - scaledLo);
      const bin = Math.max(0, Math.min(density.length - 1, Math.floor(norm * density.length)));
      density[bin] += 1;
    }
    const smooth = new Float32Array(density.length);
    for (let index = 0; index < density.length; index += 1) {
      for (let offset = -2; offset <= 2; offset += 1) {
        const source = index + offset;
        if (source >= 0 && source < density.length) smooth[index] += density[source] * (3 - Math.abs(offset));
      }
    }
    const densityMax = Math.max(1, ...smooth);
    this.valueDensity = Array.from(smooth, value => value / densityMax);
    for (let panel = 0; panel < panelCount; panel += 1) {
      const values = panelValues[panel];
      const canvas = document.createElement("canvas");
      canvas.width = nx; canvas.height = nz;
      const context = canvas.getContext("2d");
      const image = context.createImageData(nx, nz);
      for (let iz = 0; iz < nz; iz += 1) {
        for (let ix = 0; ix < nx; ix += 1) {
          const value = values[iz * nx + ix];
          const norm = value > 0
            ? Math.max(0, Math.min(1, (transform(value) - scaledLo) / Math.max(1e-12, scaledHi - scaledLo)))
            : 0;
          const rgb = hexRgb(sequentialColor(norm));
          const target = ((nz - 1 - iz) * nx + ix) * 4;
          image.data[target] = rgb[0]; image.data[target + 1] = rgb[1]; image.data[target + 2] = rgb[2];
          image.data[target + 3] = value > 0 ? 255 : 0;
        }
      }
      context.putImageData(image, 0, 0);
      this.textures.push(canvas);
    }
  }
  colorbarTitle() {
    if (this.metric === "count") return "samples";
    if (this.metric === "percent") return "% time";
    return "seconds";
  }
  isControlOverlay(px, py) {
    if (!this.data || !this.valueRange || this.cleanMode) return false;
    const layout = this.layout();
    return px >= layout.cols * layout.cellW && py >= 0 && py <= this.height;
  }
  drawDockedColorbar(layout) {
    if (this.cleanMode || !this.valueRange) return;
    const pane = this.pane(0, layout);
    const gutterLeft = layout.cols * layout.cellW;
    const {lo, hi} = this.valueRange;
    const mid = this.scale === "log"
      ? Math.expm1((Math.log1p(Math.max(0, lo)) + Math.log1p(Math.max(0, hi))) * .5)
      : (lo + hi) * .5;
    drawSequentialColorbar(this.ctx, pane, {
      lo,
      mid,
      hi,
      integer: false,
      title: this.colorbarTitle(),
    }, {
      x: gutterLeft + 26,
      y: pane.top + 8,
      density: this.valueDensity,
      densityWidth: 12,
    });
  }
  draw() {
    const layout = this.begin();
    if (!layout || !this.view) return;
    const gridX0 = this.data.x0;
    const gridX1 = gridX0 + this.data.nx * this.data.bin;
    const gridZ0 = this.data.z0;
    const gridZ1 = gridZ0 + this.data.nz * this.data.bin;
    const shown = equalScaleView(this.view, this.pane(0, layout));
    const ix0 = Math.max(0, (shown.xmin - gridX0) / (gridX1 - gridX0) * this.data.nx);
    const ix1 = Math.min(this.data.nx, (shown.xmax - gridX0) / (gridX1 - gridX0) * this.data.nx);
    const iz0 = Math.max(0, (gridZ1 - shown.zmax) / (gridZ1 - gridZ0) * this.data.nz);
    const iz1 = Math.min(this.data.nz, (gridZ1 - shown.zmin) / (gridZ1 - gridZ0) * this.data.nz);
    for (let panel = 0; panel < this.data.panelCount; panel += 1) {
      const pane = this.pane(panel, layout);
      const [dx0, dy1] = this.worldToPixel(Math.max(shown.xmin, gridX0), Math.max(shown.zmin, gridZ0), pane);
      const [dx1, dy0] = this.worldToPixel(Math.min(shown.xmax, gridX1), Math.min(shown.zmax, gridZ1), pane);
      this.ctx.save();
      this.ctx.beginPath(); this.ctx.rect(pane.left, pane.top, pane.right - pane.left, pane.bottom - pane.top); this.ctx.clip();
      if (ix1 > ix0 && iz1 > iz0 && this.textures[panel]) {
        this.ctx.imageSmoothingEnabled = false;
        this.ctx.drawImage(this.textures[panel], ix0, iz0, ix1 - ix0, iz1 - iz0, dx0, dy0, dx1 - dx0, dy1 - dy0);
      }
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.restore();
    }
    this.drawDockedColorbar(layout);
    this.drawSharedOverlays();
  }
}

export class TransitionRenderer extends HeatmapRenderer {
  constructor(host, onViewChange) {
    super(host, onViewChange);
    this.visualOptions = {
      outcome: "crossed", display: "fraction", minimumSupport: 5,
      pathWidth: 1.4, pathOpacity: .42,
    };
    this.trajectoryOverlay = null;
    this.overlaySegments = new Set();
    this.selectedCell = null;
    this.valueDensity = null;
  }
  colorbarTitle() {
    return this.visualOptions.display === "count" ? "trials" : "prob.";
  }
  setVisualOptions(options = {}) {
    Object.assign(this.visualOptions, options);
    this.buildTextures();
    this.draw();
  }
  setTrajectoryOverlay(trajectory, segmentCodes = [], cell = null) {
    this.trajectoryOverlay = trajectory || null;
    this.overlaySegments = new Set((segmentCodes || []).map(Number));
    this.selectedCell = cell && Number.isInteger(Number(cell.ix)) && Number.isInteger(Number(cell.iz))
      ? {panel: Number(cell.panel), ix: Number(cell.ix), iz: Number(cell.iz)} : null;
    this.draw();
  }
  setOverlayStyle(width, opacity) {
    this.visualOptions.pathWidth = Math.max(.4, Math.min(4, Number(width) || 1.4));
    this.visualOptions.pathOpacity = Math.max(.05, Math.min(1, Number(opacity) || .42));
    if (this.overlaySegments.size) this.draw();
  }
  clearTrajectoryOverlay() {
    if (!this.overlaySegments.size && !this.selectedCell) return;
    this.overlaySegments.clear(); this.selectedCell = null; this.draw();
  }
  cellAt(point) {
    if (!this.data) return null;
    const ix = Math.floor((point.x - this.data.x0) / this.data.bin);
    const iz = Math.floor((point.z - this.data.z0) / this.data.bin);
    if (ix < 0 || ix >= this.data.nx || iz < 0 || iz >= this.data.nz) return null;
    const index = point.panel * this.data.nx * this.data.nz + iz * this.data.nx + ix;
    const entered = Number(this.data.entered[index]) || 0;
    const support = Math.max(1, Number(this.visualOptions.minimumSupport) || 1);
    if (entered < support) return null;
    const outcome = this.visualOptions.outcome === "ended" ? this.data.ended : this.data.crossed;
    const numerator = Number(outcome[index]) || 0;
    return {panel: point.panel, ix, iz, x: point.x, z: point.z, entered, numerator,
      value: this.visualOptions.display === "count" ? numerator : numerator / entered};
  }
  tooltipText(point) {
    const cell = this.cellAt(point);
    if (!cell) return `${this.data?.panelNames?.[point.panel] || "All"} · no supported transition cell`;
    const shown = this.visualOptions.display === "count"
      ? `${formatNumber(cell.value, 0)} paths`
      : `${formatNumber(cell.value * 100, 1)}%`;
    return `${this.data.panelNames?.[point.panel] || "All"} · ${shown} · ${formatNumber(cell.entered, 0)} entered · click for raw paths`;
  }
  draw() {
    super.draw();
    if (!this.data || !this.view) return;
    const layout = this.layout();
    const overlayActive = this.overlaySegments.size && this.trajectoryOverlay?.vertices;
    if (overlayActive) {
      this.ctx.save();
      this.ctx.fillStyle = "#ffffff";
      this.ctx.fillRect(0, 0, this.width, this.height);
      this.ctx.restore();
      const trajectory = this.trajectoryOverlay;
      this.ctx.save();
      this.ctx.lineWidth = this.visualOptions.pathWidth;
      this.ctx.lineCap = "round";
      this.ctx.lineJoin = "round";
      this.ctx.strokeStyle = `rgba(20,42,37,${this.visualOptions.pathOpacity})`;
      for (let link = 0; link < trajectory.links; link += 1) {
        const segment = trajectory.segments[link * 2];
        if (!this.overlaySegments.has(segment)) continue;
        const panel = trajectory.panels[link * 2];
        if (panel >= this.data.panelCount) continue;
        const pane = this.pane(panel, layout), vertex = link * 4;
        const [x0, y0] = this.worldToPixel(trajectory.vertices[vertex], trajectory.vertices[vertex + 1], pane);
        const [x1, y1] = this.worldToPixel(trajectory.vertices[vertex + 2], trajectory.vertices[vertex + 3], pane);
        this.ctx.save();
        this.ctx.beginPath(); this.ctx.rect(pane.left, pane.top, pane.width, pane.height); this.ctx.clip();
        this.ctx.beginPath(); this.ctx.moveTo(x0, y0); this.ctx.lineTo(x1, y1); this.ctx.stroke();
        this.ctx.restore();
      }
      this.ctx.restore();
      this.drawDockedColorbar(layout);
    }
    if (this.selectedCell) {
      const worldX0 = this.data.x0 + this.selectedCell.ix * this.data.bin;
      const worldX1 = worldX0 + this.data.bin;
      const worldZ0 = this.data.z0 + this.selectedCell.iz * this.data.bin;
      const worldZ1 = worldZ0 + this.data.bin;
      this.ctx.save();
      for (let panel = 0; panel < this.data.panelCount; panel += 1) {
        const pane = this.pane(panel, layout);
        const [px0, py0] = this.worldToPixel(worldX0, worldZ0, pane);
        const [px1, py1] = this.worldToPixel(worldX1, worldZ1, pane);
        const left = Math.min(px0, px1), top = Math.min(py0, py1);
        const width = Math.abs(px1 - px0), height = Math.abs(py1 - py0);
        this.ctx.save();
        this.ctx.beginPath(); this.ctx.rect(pane.left, pane.top, pane.width, pane.height); this.ctx.clip();
        this.ctx.fillStyle = panel === this.selectedCell.panel
          ? "rgba(210,91,58,.16)" : "rgba(8,124,114,.10)";
        this.ctx.strokeStyle = panel === this.selectedCell.panel
          ? "rgba(174,65,38,.94)" : "rgba(8,105,96,.88)";
        this.ctx.lineWidth = panel === this.selectedCell.panel ? 2 : 1.35;
        this.ctx.setLineDash(panel === this.selectedCell.panel ? [] : [4, 3]);
        this.ctx.fillRect(left, top, width, height); this.ctx.strokeRect(left, top, width, height);
        this.ctx.restore();
      }
      this.ctx.restore();
    }
    if (Number.isFinite(this.data.split)) {
      this.ctx.save(); this.ctx.strokeStyle = "rgba(31,49,44,.72)";
      this.ctx.lineWidth = 1.25; this.ctx.setLineDash([5, 4]);
      this.ctx.font = "700 8px Inter, system-ui"; this.ctx.fillStyle = "rgba(31,49,44,.76)";
      for (let panel = 0; panel < this.data.panelCount; panel += 1) {
        const pane = this.pane(panel, layout);
        if (this.data.axis === "x") {
          const [x] = this.worldToPixel(this.data.split, (this.view.zmin + this.view.zmax) / 2, pane);
          if (x < pane.left || x > pane.right) continue;
          this.ctx.beginPath(); this.ctx.moveTo(x, pane.top); this.ctx.lineTo(x, pane.bottom); this.ctx.stroke();
          this.ctx.save(); this.ctx.translate(x + 9, pane.top + 5); this.ctx.rotate(Math.PI / 2);
          this.ctx.fillText(`split X ${formatNumber(this.data.split, 1)}`, 0, 0); this.ctx.restore();
        } else {
          const [, y] = this.worldToPixel((this.view.xmin + this.view.xmax) / 2, this.data.split, pane);
          if (y < pane.top || y > pane.bottom) continue;
          this.ctx.beginPath(); this.ctx.moveTo(pane.left, y); this.ctx.lineTo(pane.right, y); this.ctx.stroke();
          this.ctx.fillText(`split Z ${formatNumber(this.data.split, 1)}`, pane.left + 5, y - 5);
        }
      }
      this.ctx.restore();
    }
    if (overlayActive) {
      const marginalsVisible = this.marginalsVisible;
      this.marginalsVisible = false;
      this.drawSharedOverlays();
      this.marginalsVisible = marginalsVisible;
    }
  }
  buildTextures() {
    this.textures = [];
    this.valueDensity = null;
    if (!this.data) return;
    const {nx, nz, panelCount, entered} = this.data;
    const outcome = this.visualOptions.outcome === "ended" ? this.data.ended : this.data.crossed;
    const cells = nx * nz, support = Math.max(1, Number(this.visualOptions.minimumSupport) || 1);
    const panelValues = [], positive = [];
    for (let panel = 0; panel < panelCount; panel += 1) {
      const values = new Float32Array(cells);
      for (let cell = 0; cell < cells; cell += 1) {
        const index = panel * cells + cell;
        if (entered[index] < support) continue;
        const value = this.visualOptions.display === "count"
          ? outcome[index] : outcome[index] / Math.max(1, entered[index]);
        values[cell] = value;
        if (value > 0 && Number.isFinite(value)) positive.push(value);
      }
      panelValues.push(values);
    }
    positive.sort((a, b) => a - b);
    const lo = 0, hi = this.visualOptions.display === "fraction" ? 1 : Math.max(1, positive[positive.length - 1] || 1);
    this.valueRange = {lo, hi};
    for (let panel = 0; panel < panelCount; panel += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = nx; canvas.height = nz;
      const context = canvas.getContext("2d");
      const image = context.createImageData(nx, nz);
      for (let iz = 0; iz < nz; iz += 1) for (let ix = 0; ix < nx; ix += 1) {
        const value = panelValues[panel][iz * nx + ix];
        const norm = Math.max(0, Math.min(1, value / Math.max(1e-12, hi)));
        const rgb = hexRgb(sequentialColor(norm));
        const target = ((nz - 1 - iz) * nx + ix) * 4;
        image.data[target] = rgb[0]; image.data[target + 1] = rgb[1]; image.data[target + 2] = rgb[2];
        image.data[target + 3] = value > 0 ? 255 : 0;
      }
      context.putImageData(image, 0, 0);
      this.textures.push(canvas);
    }
  }
}

function drawDirectionFrame(ctx, pane, mode) {
  if (mode !== "direction") return;
  const {left, right, top, bottom} = pane;
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  const points = [];
  const segments = 96;
  const perimeter = 2 * ((right - left) + (bottom - top));
  for (let index = 0; index <= segments; index += 1) {
    let d = perimeter * index / segments;
    let x, y;
    if (d <= right - left) { x = left + d; y = top; }
    else if ((d -= right - left) <= bottom - top) { x = right; y = top + d; }
    else if ((d -= bottom - top) <= right - left) { x = right - d; y = bottom; }
    else { d -= right - left; x = left; y = bottom - d; }
    points.push({x, y, angle: Math.atan2(x - cx, cy - y) * 180 / Math.PI});
  }
  ctx.save(); ctx.lineWidth = 2.2; ctx.lineCap = "butt";
  for (let index = 1; index < points.length; index += 1) {
    ctx.strokeStyle = angleColor((points[index - 1].angle + points[index].angle) / 2, .82);
    ctx.beginPath(); ctx.moveTo(points[index - 1].x, points[index - 1].y);
    ctx.lineTo(points[index].x, points[index].y); ctx.stroke();
  }
  ctx.fillStyle = "rgba(56,69,65,.62)";
  ctx.font = "700 7px ui-monospace, SFMono-Regular, monospace";
  ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillText("0°", cx, top + 4);
  ctx.textBaseline = "bottom"; ctx.fillText("180°", cx, bottom - 4);
  ctx.textAlign = "right"; ctx.textBaseline = "middle"; ctx.fillText("90°", right - 4, cy);
  ctx.textAlign = "left"; ctx.fillText("−90°", left + 4, cy);
  ctx.restore();
}

export class DirectionRenderer extends CanvasSpatialRenderer {
  constructor(host, onViewChange) {
    super(host, onViewChange);
    this.particleCanvas = document.createElement("canvas");
    this.particleCanvas.style.pointerEvents = "none";
    this.host.appendChild(this.particleCanvas);
    this.particleCtx = this.particleCanvas.getContext("2d");
    this.particles = [];
    this.spawnTables = [];
    this.visualOptions = {
      particleRate: 1, trailLength: 1, speed: 1, variability: 1,
      metric: "time", clipMode: "percentile", clipMin: 0, clipMax: 99,
      colorMode: "direction", velocityMode: "illustrative",
    };
    this._rng = 0x6d2b79f5;
    this._pausedUntil = 0;
    this._visible = false;
    this.resize();
    this._lastFrame = 0;
    this._animate = now => {
      if (this.data && this._visible && document.visibilityState === "visible"
          && now >= this._pausedUntil && now - this._lastFrame > 25) {
        this.drawParticles(now);
        this._lastFrame = now;
      }
      this._animationFrame = requestAnimationFrame(this._animate);
    };
    this._visibilityObserver = new IntersectionObserver(entries => {
      this._visible = entries.some(entry => entry.isIntersecting);
    }, {rootMargin: "120px"});
    this._visibilityObserver.observe(host);
    this._animationFrame = requestAnimationFrame(this._animate);
  }
  setVisualOptions(options = {}) {
    Object.assign(this.visualOptions, options);
    this._updateAbundanceReference();
    this._buildSpawnTables();
    this._resetParticles();
    this.draw();
  }
  _applyView(view, notify = false) {
    this.pauseAnimation(190);
    super._applyView(view, notify);
  }
  pauseAnimation(delay = 190) {
    const now = typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
    this._pausedUntil = now + delay;
    this._particleTime = 0;
    clearTimeout(this._resumeTimer);
    if (this.particleCtx) this.particleCtx.clearRect(0, 0, this.width, this.height);
    this._resumeTimer = setTimeout(() => {
      this._resetParticles();
      this._pausedUntil = 0;
    }, delay);
  }
  onDataChanged() {
    this._updateAbundanceReference();
    this._buildSpawnTables();
    this._resetParticles();
  }
  _updateAbundanceReference() {
    if (!this.data) return;
    const cells = this.data.nx * this.data.nz;
    this.abundanceValues = new Float32Array(this.data.abundance.length);
    for (let panel = 0; panel < this.data.panelCount; panel += 1) {
      let total = 0;
      for (let cell = 0; cell < cells; cell += 1) total += this.data.time[panel * cells + cell];
      for (let cell = 0; cell < cells; cell += 1) {
        const index = panel * cells + cell;
        this.abundanceValues[index] = this.visualOptions.metric === "count"
          ? this.data.abundance[index]
          : (this.visualOptions.metric === "percent"
            ? (total > 0 ? this.data.time[index] / total * 100 : 0)
            : this.data.time[index]);
      }
    }
    const positive = [];
    for (const value of this.abundanceValues) if (value > 0) positive.push(value);
    positive.sort((a, b) => a - b);
    if (!positive.length) { this.abundanceReference = 1; return; }
    if (this.visualOptions.clipMode === "absolute") {
      this.abundanceFloor = Math.max(0, Number(this.visualOptions.clipMin) || 0);
      this.abundanceReference = Math.max(1e-9,
        Number(this.visualOptions.clipMax) || positive[positive.length - 1]);
    } else {
      const floorQ = Math.max(0, Math.min(100,
        Number(this.visualOptions.clipMin) || 0)) / 100;
      const q = Math.max(0, Math.min(100,
        Number(this.visualOptions.clipMax) || 99)) / 100;
      this.abundanceFloor = Math.max(0, quantile(positive, floorQ) || 0);
      this.abundanceReference = Math.max(1e-9, quantile(positive, q));
    }
  }
  _abundanceScale(value) {
    const floor = Math.max(0, this.abundanceFloor || 0);
    return Math.max(0, Math.min(1,
      (value - floor) / Math.max(1e-9, (this.abundanceReference || 1) - floor)
    ));
  }
  resize() {
    super.resize();
    if (this.particleCanvas) {
      this.particleDpr = setupCanvas(this.particleCanvas, this.width, this.height, this._dprOverride);
      this.particleCtx.setTransform(this.particleDpr, 0, 0, this.particleDpr, 0, 0);
      this.particleCtx.clearRect(0, 0, this.width, this.height);
      this._resetParticles();
    }
  }
  _random() {
    this._rng = (Math.imul(this._rng, 1664525) + 1013904223) >>> 0;
    return this._rng / 4294967296;
  }
  _normalRandom() {
    return Math.sqrt(-2 * Math.log(Math.max(1e-9, this._random())))
      * Math.cos(2 * Math.PI * this._random());
  }
  _buildSpawnTables() {
    this.spawnTables = [];
    if (!this.data) return;
    const {nx, nz, panelCount, angle} = this.data;
    const abundance = this.abundanceValues;
    const cells = nx * nz;
    for (let panel = 0; panel < panelCount; panel += 1) {
      const entries = [];
      let total = 0;
      for (let cell = 0; cell < cells; cell += 1) {
        const index = panel * cells + cell;
        const scaled = this._abundanceScale(abundance[index]);
        if (!(scaled > 0) || !Number.isFinite(angle[index])) continue;
        total += Math.pow(scaled, .68);
        entries.push({cell, cumulative: total});
      }
      this.spawnTables.push({entries, total});
    }
  }
  _respawn(particle, panel = particle.panel) {
    const table = this.spawnTables[panel];
    if (!table?.entries.length) { particle.age = -1; return; }
    const target = this._random() * table.total;
    let lo = 0, hi = table.entries.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (table.entries[mid].cumulative < target) lo = mid + 1; else hi = mid;
    }
    const cell = table.entries[lo].cell;
    const ix = cell % this.data.nx, iz = Math.floor(cell / this.data.nx);
    const index = panel * this.data.nx * this.data.nz + cell;
    const strength = Math.max(.001, Math.min(.999999, this.data.strength[index] || 0));
    const abundanceScale = Math.sqrt(this._abundanceScale(this.abundanceValues[index] || 0));
    const circularSigma = Math.sqrt(Math.max(0, -2 * Math.log(strength)));
    particle.panel = panel;
    particle.x = this.data.x0 + (ix + .08 + this._random() * .84) * this.data.bin;
    particle.z = this.data.z0 + (iz + .08 + this._random() * .84) * this.data.bin;
    particle.originX = particle.x; particle.originZ = particle.z; particle.travel = 0;
    particle.maxTravel = this.data.bin * Math.min(4.2,
      .9 + 1.15 * Math.max(.25, this.visualOptions.trailLength));
    particle.age = 0;
    particle.bias = this._normalRandom() * circularSigma * this.visualOptions.variability;
    particle.emptySteps = 0;
    particle.lastVector = {
      angle: this.data.angle[index], strength,
      abundance: this.abundanceValues[index] || 0,
      meanSpeed: this.data.meanSpeed?.[index] || 0,
    };
    const directedMass = abundanceScale * strength;
    particle.maxAge = Math.max(8, Math.round(
      (22 + 96 * directedMass) * this.visualOptions.trailLength
      * (.82 + this._random() * .36)
    ));
  }
  _resetParticles() {
    if (!this.data?.panelCount || !this.spawnTables.length) return;
    const maximumTable = Math.max(1, ...this.spawnTables.map(table => table.total || 0));
    this.particles = [];
    for (let panel = 0; panel < this.data.panelCount; panel += 1) {
      const relativeMass = Math.sqrt((this.spawnTables[panel]?.total || 0) / maximumTable);
      const perPanel = Math.max(12, Math.min(420, Math.floor(
        900 / this.data.panelCount * this.visualOptions.particleRate * (.35 + .65 * relativeMass)
      )));
      for (let i = 0; i < perPanel; i += 1) {
        const particle = {
          panel, x: 0, z: 0, originX: 0, originZ: 0, travel: 0,
          maxTravel: 1, age: -1, maxAge: 1, bias: 0,
          emptySteps: 0, lastVector: null,
        };
        this._respawn(particle, panel);
        particle.age = Math.floor(this._random() * particle.maxAge);
        this.particles.push(particle);
      }
    }
    if (this.particleCtx) {
      this.particleCtx.setTransform(this.particleDpr || 1, 0, 0, this.particleDpr || 1, 0, 0);
      this.particleCtx.clearRect(0, 0, this.width, this.height);
    }
  }
  _sampleVector(panel, x, z) {
    const gx = (x - this.data.x0) / this.data.bin - .5;
    const gz = (z - this.data.z0) / this.data.bin - .5;
    const ix0 = Math.floor(gx), iz0 = Math.floor(gz);
    const fx = gx - ix0, fz = gz - iz0;
    let vx = 0, vz = 0, abundance = 0, meanSpeed = 0, weight = 0;
    let strongestWeight = -1, fallbackAngle = NaN, fallbackStrength = 0;
    const cells = this.data.nx * this.data.nz;
    for (let dz = 0; dz <= 1; dz += 1) for (let dx = 0; dx <= 1; dx += 1) {
      const ix = ix0 + dx, iz = iz0 + dz;
      if (ix < 0 || ix >= this.data.nx || iz < 0 || iz >= this.data.nz) continue;
      const index = panel * cells + iz * this.data.nx + ix;
      const angle = this.data.angle[index], strength = this.data.strength[index];
      if (!Number.isFinite(angle) || !(strength > 0)) continue;
      const w = (dx ? fx : 1 - fx) * (dz ? fz : 1 - fz);
      const radians = angle * Math.PI / 180;
      vx += Math.sin(radians) * strength * w;
      vz += Math.cos(radians) * strength * w;
      abundance += this.abundanceValues[index] * w;
      meanSpeed += (this.data.meanSpeed?.[index] || 0) * w;
      weight += w;
      const candidate = this.abundanceValues[index] * w;
      if (candidate > strongestWeight) {
        strongestWeight = candidate; fallbackAngle = angle; fallbackStrength = strength;
      }
    }
    if (!(weight > .08)) return null;
    vx /= weight; vz /= weight; abundance /= weight; meanSpeed /= weight;
    const vectorStrength = Math.hypot(vx, vz);
    const angle = vectorStrength > .005
      ? Math.atan2(vx, vz) * 180 / Math.PI
      : fallbackAngle;
    if (!Number.isFinite(angle)) return null;
    return {
      strength: Math.max(.001, Math.min(1, vectorStrength > .005 ? vectorStrength : fallbackStrength)),
      abundance, angle, meanSpeed,
    };
  }
  tooltipText(point) {
    const ix = Math.floor((point.x - this.data.x0) / this.data.bin);
    const iz = Math.floor((point.z - this.data.z0) / this.data.bin);
    if (ix < 0 || ix >= this.data.nx || iz < 0 || iz >= this.data.nz) return null;
    const index = point.panel * this.data.nx * this.data.nz + iz * this.data.nx + ix;
    if (!Number.isFinite(this.data.angle[index])) return null;
    const unit = this.visualOptions.metric === "count" ? "samples"
      : (this.visualOptions.metric === "percent" ? "%" : "s");
    return `${this.data.panelNames?.[point.panel] || "All"} · ${formatNumber(this.data.angle[index], 1)}° · R ${formatResultant(this.data.strength[index], 2)} · ${formatPhysical(this.data.meanSpeed?.[index], 1)}/s · ${formatNumber(this.abundanceValues[index], 1)} ${unit}`;
  }
  draw() {
    const layout = this.begin();
    if (!layout || !this.view) return;
    const {nx, nz, panelCount, angle, strength} = this.data;
    const abundance = this.abundanceValues;
    const cells = nx * nz;
    for (let panel = 0; panel < panelCount; panel += 1) {
      const pane = this.pane(panel, layout);
      const shown = equalScaleView(this.view, pane);
      this.ctx.save();
      this.ctx.beginPath(); this.ctx.rect(pane.left, pane.top, pane.right - pane.left, pane.bottom - pane.top); this.ctx.clip();
      this.ctx.fillStyle = "#f7faf9";
      this.ctx.fillRect(pane.left, pane.top, pane.width, pane.height);
      for (let iz = 0; iz < nz; iz += 1) {
        const z = this.data.z0 + (iz + .5) * this.data.bin;
        if (z < shown.zmin - this.data.bin || z > shown.zmax + this.data.bin) continue;
        for (let ix = 0; ix < nx; ix += 1) {
          const x = this.data.x0 + (ix + .5) * this.data.bin;
          if (x < shown.xmin - this.data.bin || x > shown.xmax + this.data.bin) continue;
          const index = panel * cells + iz * nx + ix;
          const count = abundance[index];
          if (!(count > 0) || !Number.isFinite(angle[index])) continue;
          const [cx, cy] = this.worldToPixel(x, z, pane);
          const [x0] = this.worldToPixel(x - this.data.bin / 2, z, pane);
          const [x1] = this.worldToPixel(x + this.data.bin / 2, z, pane);
          const cellPx = Math.abs(x1 - x0);
          const abundanceScale = Math.sqrt(this._abundanceScale(count));
          const len = cellPx * (.72 + .44 * abundanceScale) * (.35 + .65 * strength[index]);
          const sigma = Math.sqrt(Math.max(0, -2 * Math.log(Math.max(.001, Math.min(.999999, strength[index])))));
          const strands = 1 + Math.floor(abundanceScale * 2.1);
          this.ctx.lineCap = "round";
          for (let strand = 0; strand < strands; strand += 1) {
            const seed = Math.sin((index + 1) * 12.9898 + (strand + 1) * 78.233);
            const localAngle = angle[index] + seed * sigma * 18 * this.visualOptions.variability;
            const radians = localAngle * Math.PI / 180;
            const offset = (strand - (strands - 1) / 2) * Math.min(2.4, cellPx * .13);
            const dx = Math.sin(radians) * len * .5;
            const dy = -Math.cos(radians) * len * .5;
            const ox = Math.cos(radians) * offset, oy = Math.sin(radians) * offset;
            this.ctx.strokeStyle = angleColor(localAngle, .09 + .24 * abundanceScale, this.visualOptions.colorMode);
            this.ctx.lineWidth = .5 + .95 * abundanceScale;
            this.ctx.beginPath();
            this.ctx.moveTo(cx - dx + ox, cy - dy + oy);
            this.ctx.quadraticCurveTo(cx + ox, cy + oy, cx + dx + ox, cy + dy + oy);
            this.ctx.stroke();
          }
        }
      }
      this.ctx.restore();
    }
    for (let panel = 0; panel < panelCount; panel += 1) drawDirectionFrame(this.ctx, this.pane(panel, layout), this.visualOptions.colorMode);
    this.drawSharedOverlays();
  }
  drawParticles(now) {
    if (!this.data || !this.view || !this.particleCtx || !this.particles.length) return;
    const ctx = this.particleCtx;
    const layout = this.layout();
    const dt = this._particleTime ? Math.min(.08, (now - this._particleTime) / 1000) : .045;
    this._particleTime = now;
    ctx.setTransform(this.particleDpr || 1, 0, 0, this.particleDpr || 1, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    const fade = Math.max(.018, Math.min(.16, .065 / Math.max(.25, this.visualOptions.trailLength)));
    ctx.fillStyle = `rgba(0,0,0,${fade})`;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = "source-over";
    ctx.lineCap = "round";
    for (const particle of this.particles) {
      if (particle.age < 0 || particle.age >= particle.maxAge) {
        this._respawn(particle);
        continue;
      }
      let vector = this._sampleVector(particle.panel, particle.x, particle.z);
      if (vector) {
        particle.lastVector = vector;
        particle.emptySteps = 0;
      } else if (particle.lastVector && particle.emptySteps < Math.max(3, Math.round(8 * this.visualOptions.trailLength))) {
        particle.emptySteps += 1;
        vector = {...particle.lastVector, abundance: particle.lastVector.abundance * .92 ** particle.emptySteps};
      } else {
        this._respawn(particle); continue;
      }
      const abundanceScale = Math.sqrt(this._abundanceScale(vector.abundance));
      const sigma = Math.sqrt(Math.max(0, -2 * Math.log(Math.max(.001, Math.min(.999999, vector.strength)))))
        * this.visualOptions.variability;
      particle.bias += (this._normalRandom() * sigma - particle.bias) * .035;
      const radians = (vector.angle + particle.bias * 180 / Math.PI) * Math.PI / 180;
      const illustrativeSpeed = this.data.bin * (.45 + 3.9 * Math.min(1, vector.strength))
        * (.72 + .55 * abundanceScale);
      const measuredSpeed = Math.max(this.data.bin * .04, Math.min(this.data.bin * 12, vector.meanSpeed || 0));
      const speed = (this.visualOptions.velocityMode === "measured" ? measuredSpeed : illustrativeSpeed)
        * this.visualOptions.speed;
      const nx = particle.x + Math.sin(radians) * speed * dt;
      const nz = particle.z + Math.cos(radians) * speed * dt;
      const pane = this.pane(particle.panel, layout);
      const shown = equalScaleView(this.view, pane);
      const travel = particle.travel + Math.hypot(nx - particle.x, nz - particle.z);
      if (nx < shown.xmin || nx > shown.xmax || nz < shown.zmin || nz > shown.zmax
          || travel > particle.maxTravel) {
        this._respawn(particle);
        continue;
      }
      const [x0, y0] = this.worldToPixel(particle.x, particle.z, pane);
      const [x1, y1] = this.worldToPixel(nx, nz, pane);
      const life = Math.sin(Math.PI * particle.age / Math.max(1, particle.maxAge));
      ctx.strokeStyle = angleColor(vector.angle, (.24 + .68 * abundanceScale) * (.28 + .72 * life), this.visualOptions.colorMode);
      ctx.lineWidth = .65 + 1.8 * abundanceScale;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      particle.x = nx; particle.z = nz; particle.travel = travel; particle.age += 1;
    }
  }
}
