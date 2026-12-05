/* Trajectory buffers, flat/CSR occupancy & direction grids, Amanatides–Woo transitions, and segment inspectors. */

let transitionScratchCap = 0;
let transitionLaterMin = null;
let transitionLaterMax = null;
let transitionRunEnd = null;
let sparseStampScratch = null;
let sparseSlotScratch = null;

function ensureSparseCellScratch(cellCount) {
  if (!sparseStampScratch || sparseStampScratch.length < cellCount) {
    sparseStampScratch = new Int32Array(cellCount);
    sparseSlotScratch = new Int32Array(cellCount);
  } else {
    sparseStampScratch.fill(0, 0, cellCount);
  }
  return {stampTable: sparseStampScratch, slotTable: sparseSlotScratch};
}

function ensureTransitionScratch(length) {
  if (length > transitionScratchCap) {
    transitionScratchCap = Math.max(length, 4096);
    transitionLaterMin = new Float32Array(transitionScratchCap);
    transitionLaterMax = new Float32Array(transitionScratchCap);
    transitionRunEnd = new Float32Array(transitionScratchCap);
  }
}

function spatialBounds(analysis, pct = 98) {
  const source = analysis?.boundsSource || analysis;
  const total = activeX.length;
  const stride = Math.max(1, Math.floor(Math.max(1, source.visibleRows) / 60000));
  const cap = Math.min(total, Math.ceil(Math.max(1, source.visibleRows) / stride) + 64);
  let bufX = new Float64Array(cap), bufZ = new Float64Array(cap);
  let count = 0, seen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!source.rowKeep[i]) continue;
    if ((seen++ % stride) !== 0) continue;
    const x = activeX[i], z = activeZ[i];
    if (Number.isFinite(x) && Number.isFinite(z)) {
      if (count >= bufX.length) {
        const nextX = new Float64Array(bufX.length * 2), nextZ = new Float64Array(bufZ.length * 2);
        nextX.set(bufX); nextZ.set(bufZ);
        bufX = nextX; bufZ = nextZ;
      }
      bufX[count] = x; bufZ[count] = z; count += 1;
    }
  }
  if (!count) return {xmin: -1, xmax: 1, zmin: -1, zmax: 1};
  const sampleX = bufX.subarray(0, count); sampleX.sort();
  const sampleZ = bufZ.subarray(0, count); sampleZ.sort();
  const tail = Math.max(0, (100 - Math.max(50, Math.min(100, pct))) / 200);
  return {
    xmin: percentile(sampleX, tail), xmax: percentile(sampleX, 1 - tail),
    zmin: percentile(sampleZ, tail), zmax: percentile(sampleZ, 1 - tail),
  };
}

function hashSample(value, seed) {
  let x = ((value + 1) * 0x9e3779b1) ^ ((seed + 1) * 0x85ebca6b);
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return (x >>> 0) / 4294967295;
}

function sequentialIndex(value, range) {
  const span = Math.max(1e-12, range[1] - range[0]);
  const t = Math.max(0, Math.min(1, (value - range[0]) / span));
  return SEQUENTIAL_OFFSET + Math.min(31, Math.floor(t * 31.999));
}

function naturalCompare(a, b) {
  const left = String(a ?? ""), right = String(b ?? "");
  return left.localeCompare(right, undefined, {numeric: true, sensitivity: "base"});
}

function experimentOrderedSegments(segments) {
  return segments.slice().sort((a, b) => {
    const vr = naturalCompare(
      header.categories.vr[data.segmentVr[a]],
      header.categories.vr[data.segmentVr[b]],
    );
    if (vr) return vr;
    const fly = naturalCompare(
      header.categories.fly[data.segmentFly[a]],
      header.categories.fly[data.segmentFly[b]],
    );
    if (fly) return fly;
    const replicate = (data.segmentReplicate[a] || 0) - (data.segmentReplicate[b] || 0);
    if (replicate) return replicate;
    const trial = (data.segmentTrial[a] || 0) - (data.segmentTrial[b] || 0);
    if (trial) return trial;
    const step = (data.segmentStep[a] || 0) - (data.segmentStep[b] || 0);
    if (step) return step;
    const file = naturalCompare(
      header.categories.file[data.segmentFile[a]],
      header.categories.file[data.segmentFile[b]],
    );
    if (file) return file;
    return a - b;
  });
}

function colorScaleFor(state) {
  switch (state.colorBy) {
    case "replicate": {
      const range = header.ranges?.replicate || [1, 1];
      return {mode: "replicate", lo: Number(range[0]) || 0, hi: Number(range[1]) || 0,
        title: "Replicate", integer: true};
    }
    case "time": {
      const range = header.ranges?.time || [0, 1];
      return {mode: "time", lo: Number(range[0]) || 0, hi: Number(range[1]) || 0,
        title: "Local time (s)", integer: false};
    }
    case "speed": {
      const speed = header.ranges?.speed || [0, 1];
      return {mode: "speed", lo: Number(speed[0]) || 0, hi: Number(speed[1]) || 0,
        title: "Speed", integer: false};
    }
    case "altitude": {
      const alt = altitudeColorRange();
      return {mode: "altitude", lo: Number(alt[0]) || 0, hi: Number(alt[1]) || 0,
        title: "Altitude", integer: false};
    }
    case "tortuosity":
      return {mode: "tortuosity", lo: tortuosityColorRange()[0],
        hi: tortuosityColorRange()[1], title: "Tortuosity", integer: false};
    default:
      return null;
  }
}

function rowColor(row, seg, state, analysis) {
  switch (state.colorBy) {
    case "none": return NEUTRAL_INDEX;
    case "fly": return data.segmentFly[seg] % CATEGORY_COLORS;
    case "config": return (state.mirrorPool && customMirrorGroup
      ? customMirrorGroup[seg] : (state.mirrorPool && data.segmentMirrorConfig
        ? data.segmentMirrorConfig[seg] : data.segmentConfig[seg])) % CATEGORY_COLORS;
    case "scene": return data.segmentScene[seg] % CATEGORY_COLORS;
    case "vr": return data.segmentVr[seg] % CATEGORY_COLORS;
    case "folder": return data.segmentFolder[seg] % CATEGORY_COLORS;
    case "sex": return data.segmentSex ? data.segmentSex[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "comment": return data.segmentComment ? data.segmentComment[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "experimenter": return data.segmentExperimenter ? data.segmentExperimenter[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "stepName": return data.segmentStepName ? data.segmentStepName[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "loopIndex": return data.segmentLoopIndex ? data.segmentLoopIndex[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "swapSide": return data.segmentSwapSide ? data.segmentSwapSide[seg] % CATEGORY_COLORS : NEUTRAL_INDEX;
    case "roi": return analysis.segmentOutcome[seg] === 1 ? 0 : (analysis.segmentOutcome[seg] === 2 ? 1 : 17);
    case "trial": return sequentialIndex(data.segmentTrial[seg], header.ranges.trial);
    case "replicate": return sequentialIndex(data.segmentReplicate[seg], header.ranges.replicate);
    case "time": return sequentialIndex(data.time[row], header.ranges.time);
    case "speed": return sequentialIndex(data.speed[row], header.ranges.speed);
    case "altitude": return data.y && Number.isFinite(data.y[row])
      ? sequentialIndex(data.y[row], altitudeColorRange()) : NEUTRAL_INDEX;
    case "flight": return FLIGHT_COLORS[currentFlight?.status[row] || 0];
    case "tortuosity": return Number.isFinite(data.tortuosity[row])
      ? sequentialIndex(data.tortuosity[row], tortuosityColorRange()) : NEUTRAL_INDEX;
    default: return Math.max(0, analysis.segmentPanel[seg]) % CATEGORY_COLORS;
  }
}

function eligibleForDrawing(row, state) {
  return !state.movingOnly || (Number.isFinite(data.speed[row]) && data.speed[row] >= (Number(state.walkThreshold) || 0));
}

function playbackLimit(state, analysis) {
  const key = state.playbackPercentile === "99" ? "p99"
    : (state.playbackPercentile === "max" ? "max" : "p95");
  return Math.max(0, Number(analysis.durationSummary?.[key]) || 0);
}

function buildTrajectory(state, analysis) {
  const started = performance.now();
  const runs = [];
  const segmentLabels = new Array(starts.length);
  let totalLinks = 0;
  for (const seg of analysis.visibleSegments) {
    segmentLabels[seg] = `${header.categories.file[data.segmentFile[seg]]} · replicate ${data.segmentReplicate[seg]} · trial ${data.segmentTrial[seg]} / step ${data.segmentStep[seg]}`;
    let from = starts[seg], count = 0;
    const end = ends[seg];
    for (let row = from; row <= end; row += 1) {
      if (row === end || analysis.breakBefore?.[row]) {
        if (count > 1) {
          runs.push({seg, from, to: row, count});
          totalLinks += count - 1;
        }
        from = row; count = 0;
      }
      if (row < end && analysis.rowKeep[row] && eligibleForDrawing(row, state)) count += 1;
    }
  }
  const budget = Math.max(1000, Math.floor(Number(state.pointBudget) || 150000));
  const stride = Math.max(1, Math.ceil(totalLinks / budget));
  let selectedLinks = 0;
  for (const {count} of runs) selectedLinks += Math.ceil((count - 1) / stride);
  const vertices = new Float32Array(selectedLinks * 4);
  const panels = new Uint16Array(selectedLinks * 2);
  const colors = new Uint8Array(selectedLinks * 2);
  const animals = new Uint16Array(selectedLinks * 2);
  const segments = new Uint32Array(selectedLinks * 2);
  const times = new Float32Array(selectedLinks * 2);
  const samples = new Float32Array(selectedLinks * 2);
  const flightStatus = currentFlight?.status;
  const dimNonFlying = Boolean(flightStatus) && state?.flightSampleMode !== "full";
  let link = 0;
  for (const {seg, from, to, count} of runs) {
    let position = 0, previous = -1;
    let nonFlying = dimNonFlying;
    const sample = hashSample(seg, state.sampleSeed || 0);
    for (let i = from; i < to; i += 1) {
      if (nonFlying && i > from && flightStatus[i - 1] !== 1) nonFlying = false;
      if (!analysis.rowKeep[i] || !eligibleForDrawing(i, state)) continue;
      const select = position === 0 || position === count - 1 || position % stride === 0;
      if (select) {
        if (previous >= 0) {
          const v = link * 4, a = link * 2;
          vertices[v] = activeX[previous]; vertices[v + 1] = activeZ[previous];
          vertices[v + 2] = activeX[i]; vertices[v + 3] = activeZ[i];
          panels[a] = analysis.segmentPanel[seg]; panels[a + 1] = analysis.segmentPanel[seg];
          const dim = nonFlying ? NON_FLYING_COLOR_BIT : 0;
          colors[a] = rowColor(previous, seg, state, analysis) | dim;
          colors[a + 1] = state.colorBy === "flight" ? colors[a] : rowColor(i, seg, state, analysis) | dim;
          animals[a] = data.segmentAnimal[seg]; animals[a + 1] = data.segmentAnimal[seg];
          segments[a] = seg; segments[a + 1] = seg;
          times[a] = data.time[previous]; times[a + 1] = data.time[i];
          samples[a] = sample; samples[a + 1] = sample;
          link += 1;
        }
        previous = i;
        nonFlying = dimNonFlying;
      }
      position += 1;
    }
  }
  const panelCounts = new Uint32Array(analysis.panelCount);
  for (const seg of analysis.visibleSegments) {
    const p = analysis.segmentPanel[seg];
    if (p >= 0 && p < analysis.panelCount) panelCounts[p] += 1;
  }
  return {
    vertices: vertices.subarray(0, link * 4), panels: panels.subarray(0, link * 2),
    colors: colors.subarray(0, link * 2), times: times.subarray(0, link * 2),
    animals: animals.subarray(0, link * 2),
    segments: segments.subarray(0, link * 2),
    samples: samples.subarray(0, link * 2), panelCount: analysis.panelCount,
    panelNames: analysis.panelNames, panelCounts: Array.from(panelCounts),
    bounds: spatialBounds(analysis, 98),
    animalNames: header.categories.animal,
    columns: Number(state.panelColumns) || 0, links: link,
    maxTime: playbackLimit(state, analysis),
    rois: analysis.panelRois,
    roiCounts: {left: Array.from(analysis.roiCounts.left), right: Array.from(analysis.roiCounts.right)},
    reach: analysis.roiReach,
    rings: state.rings || [],
    ringEnabled: !!state.ringEnabled,
    ringMatch: state.ringMatch || "any",
    ringMatches: analysis.visibleSegments.length,
    visibleSegments: analysis.visibleSegments.length,
    segmentCount: starts.length,
    segmentLabels,
    coordinateSpace: activeCoordinateSpace,
    colorBy: state.colorBy || "categorical",
    colorScale: colorScaleFor(state),
    buildMs: performance.now() - started,
  };
}

function gridGeometry(state, analysis) {
  const bounds = spatialBounds(analysis, Number(state.boundPercent) || 98);
  const extent = Math.max(Math.abs(bounds.xmin), Math.abs(bounds.xmax), Math.abs(bounds.zmin), Math.abs(bounds.zmax), 1e-6) * 1.02;
  let bin = Number(state.binSize);
  if (!(bin > 0)) bin = extent * 2 / 41;
  let half = Math.max(1, Math.ceil(extent / bin));
  const maxAxis = Math.max(11, Math.floor(Math.sqrt(250000 / Math.max(1, analysis.panelCount))));
  const centreOrigin = state.gridOrigin !== "edge";
  const axisCells = () => centreOrigin ? half * 2 + 1 : half * 2;
  if (axisCells() > maxAxis) {
    half = Math.max(5, Math.floor((maxAxis - (centreOrigin ? 1 : 0)) / 2));
    bin = extent / half;
  }
  const nx = axisCells(), nz = nx;
  const x0 = centreOrigin ? -(half + .5) * bin : -half * bin;
  return {bin, nx, nz, x0, z0: x0, gridOrigin: centreOrigin ? "center" : "edge", bounds};
}

function spatialCommon(state, analysis, grid) {
  const panelCounts = new Uint32Array(analysis.panelCount);
  for (const seg of analysis.visibleSegments) {
    const p = analysis.segmentPanel[seg];
    if (p >= 0 && p < analysis.panelCount) panelCounts[p] += 1;
  }
  return {
    ...grid, panelCount: analysis.panelCount, panelNames: analysis.panelNames,
    panelCounts: Array.from(panelCounts),
    columns: Number(state.panelColumns) || 0,
    coordinateSpace: activeCoordinateSpace,
    rois: analysis.panelRois,
    roiCounts: {left: Array.from(analysis.roiCounts.left), right: Array.from(analysis.roiCounts.right)},
    reach: analysis.roiReach,
    rings: state.rings || [], ringEnabled: !!state.ringEnabled,
    ringMatch: state.ringMatch || "any",
  };
}

// Zero-object CSR sparse contribution cache used ONLY when curtain rings are active.
function occupancyPlanFor(state, analysis) {
  const base = analysis.boundsSource || analysis;
  const key = `${lastAnalysisKey}|${lastPanelKey}|${state.binSize}|${state.boundPercent}|${state.gridOrigin}|${base.overviewPooled ? "pooled" : "panels"}`;
  if (lastOccupancyPlan && lastOccupancyPlanKey === key) return lastOccupancyPlan;
  const grid = gridGeometry(state, base), cells = grid.nx * grid.nz;
  const ns = starts.length;
  const totalCells = Math.max(1, base.panelCount * cells);
  const {stampTable, slotTable} = ensureSparseCellScratch(cells);
  const offsets = new Uint32Array(ns + 1);
  const hasRowDt = Boolean(data?.rowDt);
  const rowDtCol = data?.rowDt;
  const invBin = 1 / grid.bin;

  let capacity = Math.min(data.segment.length, Math.max(4096, base.visibleSegments.length * 32));
  let indices = new Uint32Array(capacity);
  let counts = new Uint32Array(capacity);
  let times = new Float32Array(capacity);
  let cursor = 0;

  for (let s = 0; s < base.visibleSegments.length; s += 1) {
    const segment = base.visibleSegments[s];
    const panel = base.segmentPanel[segment];
    if (panel < 0) continue;
    const panelOffset = panel * cells;
    const stamp = s + 1;
    const startCursor = cursor;
    const end = ends[segment];
    for (let row = starts[segment]; row < end; row += 1) {
      if (!base.rowKeep[row]) continue;
      const ix = Math.floor((activeX[row] - grid.x0) * invBin);
      const iz = Math.floor((activeZ[row] - grid.z0) * invBin);
      if (ix < 0 || ix >= grid.nx || iz < 0 || iz >= grid.nz) continue;
      const local = iz * grid.nx + ix;
      const dt = hasRowDt ? (rowDtCol[row] > 0 ? rowDtCol[row] : 0) : medianDt;
      if (stampTable[local] === stamp) {
        const slot = slotTable[local];
        counts[slot] += 1;
        times[slot] += dt;
      } else {
        if (cursor >= capacity) {
          capacity *= 2;
          const nextIndices = new Uint32Array(capacity); nextIndices.set(indices); indices = nextIndices;
          const nextCounts = new Uint32Array(capacity); nextCounts.set(counts); counts = nextCounts;
          const nextTimes = new Float32Array(capacity); nextTimes.set(times); times = nextTimes;
        }
        stampTable[local] = stamp;
        slotTable[local] = cursor;
        indices[cursor] = panelOffset + local;
        counts[cursor] = 1;
        times[cursor] = dt;
        cursor += 1;
      }
    }
    offsets[segment * 2] = startCursor;
    offsets[segment * 2 + 1] = cursor;
  }
  const segRanges = new Uint32Array(ns * 2);
  // Store exact [from, to) per segment so arbitrary visibleSegments subsets lookup in O(1)
  lastOccupancyPlan = {
    key, grid, cells, totalCells,
    segRanges,
    indices: indices.subarray(0, cursor),
    counts: counts.subarray(0, cursor),
    times: times.subarray(0, cursor),
  };
  for (let s = 0; s < base.visibleSegments.length; s += 1) {
    const seg = base.visibleSegments[s];
    segRanges[seg * 2] = offsets[seg * 2];
    segRanges[seg * 2 + 1] = offsets[seg * 2 + 1];
  }
  lastOccupancyPlanKey = key;
  return lastOccupancyPlan;
}

function buildOccupancy(state, analysis) {
  const started = performance.now();
  const occKey = `${lastAnalysisKey}|${lastCurtainKey}|${lastPanelKey}|${state.binSize}|${state.boundPercent}|${state.gridOrigin}|${analysis.overviewPooled ? "pooled" : "panels"}`;
  if (lastOccupancy && lastOccupancyKey === occKey) {
    return {
      ...lastOccupancy.common,
      count: lastOccupancy.count.slice(),
      time: lastOccupancy.time.slice(),
      buildMs: performance.now() - started,
    };
  }
  const curtainActive = Boolean(state.ringEnabled && Array.isArray(state.rings) && state.rings.length);

  if (!curtainActive) {
    const base = analysis.boundsSource || analysis;
    const grid = gridGeometry(state, base), cells = grid.nx * grid.nz;
    const total = analysis.panelCount * cells;
    const count = new Float32Array(total);
    const time = new Float32Array(total);
    const hasRowDt = Boolean(data?.rowDt);
    const rowDtCol = data?.rowDt;
    const xCol = activeX, zCol = activeZ, keepCol = analysis.rowKeep;
    const x0 = grid.x0, z0 = grid.z0, nx = grid.nx, nz = grid.nz;
    const invBin = 1 / grid.bin, fallbackDt = medianDt;
    for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
      const seg = analysis.visibleSegments[s];
      const panel = analysis.segmentPanel[seg];
      if (panel < 0) continue;
      const panelOffset = panel * cells;
      const end = ends[seg];
      for (let row = starts[seg]; row < end; row += 1) {
        if (!keepCol[row]) continue;
        const ix = Math.floor((xCol[row] - x0) * invBin);
        const iz = Math.floor((zCol[row] - z0) * invBin);
        if (ix < 0 || ix >= nx || iz < 0 || iz >= nz) continue;
        const idx = panelOffset + iz * nx + ix;
        count[idx] += 1;
        time[idx] += hasRowDt ? (rowDtCol[row] > 0 ? rowDtCol[row] : 0) : fallbackDt;
      }
    }
    const common = spatialCommon(state, analysis, grid);
    lastOccupancy = {common, count, time};
    lastOccupancyKey = occKey;
    return {...common, count: count.slice(), time: time.slice(), buildMs: performance.now() - started};
  }

  const plan = occupancyPlanFor(state, analysis);
  const {grid, cells, segRanges, indices, counts, times} = plan;
  const count = new Float32Array(analysis.panelCount * cells);
  const time = new Float32Array(count.length);
  for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
    const seg = analysis.visibleSegments[s];
    const from = segRanges[seg * 2], to = segRanges[seg * 2 + 1];
    for (let k = from; k < to; k += 1) {
      const idx = indices[k];
      count[idx] += counts[k];
      time[idx] += times[k];
    }
  }
  const common = spatialCommon(state, analysis, grid);
  lastOccupancy = {common, count, time};
  lastOccupancyKey = `${lastAnalysisKey}|${lastCurtainKey}|${lastPanelKey}|${state.binSize}|${state.boundPercent}|${state.gridOrigin}|${analysis.overviewPooled ? "pooled" : "panels"}`;
  return {...common, count: count.slice(), time: time.slice(), buildMs: performance.now() - started};
}

function occupancyFor(state, analysis) {
  const key = `${lastAnalysisKey}|${lastCurtainKey}|${lastPanelKey}|${state.binSize}|${state.boundPercent}|${state.gridOrigin}|${analysis.overviewPooled ? "pooled" : "panels"}`;
  if (lastOccupancy && lastOccupancyKey === key) return lastOccupancy;
  buildOccupancy(state, analysis);
  return lastOccupancy;
}

function directionPlanFor(state, analysis, common) {
  const base = analysis.boundsSource || analysis;
  const planKey = `${lastAnalysisKey}|${lastPanelKey}|${common.nx}|${common.x0}|${common.bin}|${base.overviewPooled ? "pooled" : "panels"}|${state.angleSource}|${!!state.movingOnly}|${Number(state.walkThreshold) || 0}`;
  if (lastDirectionPlan && lastDirectionPlanKey === planKey) return lastDirectionPlan;

  const cells = common.nx * common.nz;
  const ns = starts.length;
  const {stampTable, slotTable} = ensureSparseCellScratch(cells);
  const heading = state.angleSource === "movement" ? base.movement : activeOrientation;
  const segRanges = new Uint32Array(ns * 2);
  const invBin = 1 / common.bin;
  const degToRad = Math.PI / 180;

  let capacity = Math.min(data.segment.length, Math.max(4096, base.visibleSegments.length * 32));
  let indices = new Uint32Array(capacity);
  let sinArr = new Float32Array(capacity);
  let cosArr = new Float32Array(capacity);
  let nArr = new Uint32Array(capacity);
  let speedArr = new Float32Array(capacity);
  let speedNArr = new Uint32Array(capacity);
  let cursor = 0;

  for (let s = 0; s < base.visibleSegments.length; s += 1) {
    const segment = base.visibleSegments[s];
    const panel = base.segmentPanel[segment];
    if (panel < 0) continue;
    const panelOffset = panel * cells;
    const stamp = s + 1;
    const startCursor = cursor;
    const end = ends[segment];
    for (let row = starts[segment]; row < end; row += 1) {
      if (!base.rowKeep[row]) continue;
      const angle = heading[row];
      if (!Number.isFinite(angle) || !eligibleForDrawing(row, state)) continue;
      const ix = Math.floor((activeX[row] - common.x0) * invBin);
      const iz = Math.floor((activeZ[row] - common.z0) * invBin);
      if (ix < 0 || ix >= common.nx || iz < 0 || iz >= common.nz) continue;
      const local = iz * common.nx + ix;
      const rad = angle * degToRad;
      const sv = Math.sin(rad), cv = Math.cos(rad);
      const sp = data.speed[row];
      const hasSp = Number.isFinite(sp) && sp >= 0;
      if (stampTable[local] === stamp) {
        const slot = slotTable[local];
        sinArr[slot] += sv; cosArr[slot] += cv; nArr[slot] += 1;
        if (hasSp) { speedArr[slot] += sp; speedNArr[slot] += 1; }
      } else {
        if (cursor >= capacity) {
          capacity *= 2;
          const ni = new Uint32Array(capacity); ni.set(indices); indices = ni;
          const ns1 = new Float32Array(capacity); ns1.set(sinArr); sinArr = ns1;
          const nc1 = new Float32Array(capacity); nc1.set(cosArr); cosArr = nc1;
          const nn = new Uint32Array(capacity); nn.set(nArr); nArr = nn;
          const nsp = new Float32Array(capacity); nsp.set(speedArr); speedArr = nsp;
          const nsn = new Uint32Array(capacity); nsn.set(speedNArr); speedNArr = nsn;
        }
        stampTable[local] = stamp;
        slotTable[local] = cursor;
        indices[cursor] = panelOffset + local;
        sinArr[cursor] = sv; cosArr[cursor] = cv; nArr[cursor] = 1;
        speedArr[cursor] = hasSp ? sp : 0; speedNArr[cursor] = hasSp ? 1 : 0;
        cursor += 1;
      }
    }
    segRanges[segment * 2] = startCursor;
    segRanges[segment * 2 + 1] = cursor;
  }

  lastDirectionPlan = {
    segRanges,
    indices: indices.subarray(0, cursor),
    sinArr: sinArr.subarray(0, cursor),
    cosArr: cosArr.subarray(0, cursor),
    nArr: nArr.subarray(0, cursor),
    speedArr: speedArr.subarray(0, cursor),
    speedNArr: speedNArr.subarray(0, cursor),
  };
  lastDirectionPlanKey = planKey;
  return lastDirectionPlan;
}

function buildDirection(state, analysis) {
  const started = performance.now();
  const occupancy = occupancyFor(state, analysis);
  const {common, count, time} = occupancy;
  const cells = common.nx * common.nz;
  const total = count.length;
  const sumSin = new Float64Array(total), sumCos = new Float64Array(total);
  const sumSpeed = new Float64Array(total), validSpeed = new Uint32Array(total);
  const validDirection = new Uint32Array(total);
  const curtainActive = Boolean(state.ringEnabled && Array.isArray(state.rings) && state.rings.length);

  if (!curtainActive) {
    const heading = state.angleSource === "movement" ? analysis.movement : activeOrientation;
    const xCol = activeX, zCol = activeZ, speedCol = data.speed, keepCol = analysis.rowKeep;
    const movingOnly = Boolean(state.movingOnly), walkThreshold = Number(state.walkThreshold) || 0;
    const x0 = common.x0, z0 = common.z0, nx = common.nx, nz = common.nz;
    const invBin = 1 / common.bin;
    const degToRad = Math.PI / 180;
    for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
      const seg = analysis.visibleSegments[s];
      const panel = analysis.segmentPanel[seg];
      if (panel < 0) continue;
      const panelOffset = panel * cells;
      const end = ends[seg];
      for (let row = starts[seg]; row < end; row += 1) {
        if (!keepCol[row]) continue;
        const angleValue = heading[row];
        if (!(angleValue === angleValue && angleValue !== Infinity && angleValue !== -Infinity)) continue;
        const sp = speedCol[row];
        if (movingOnly && (!(sp === sp && sp !== Infinity && sp !== -Infinity) || sp < walkThreshold)) continue;
        const ix = Math.floor((xCol[row] - x0) * invBin);
        const iz = Math.floor((zCol[row] - z0) * invBin);
        if (ix < 0 || ix >= nx || iz < 0 || iz >= nz) continue;
        const idx = panelOffset + iz * nx + ix;
        const radians = angleValue * degToRad;
        sumSin[idx] += Math.sin(radians);
        sumCos[idx] += Math.cos(radians);
        validDirection[idx] += 1;
        if (sp === sp && sp !== Infinity && sp !== -Infinity && sp >= 0) {
          sumSpeed[idx] += sp; validSpeed[idx] += 1;
        }
      }
    }
  } else {
    const plan = directionPlanFor(state, analysis, common);
    const {segRanges, indices, sinArr, cosArr, nArr, speedArr, speedNArr} = plan;
    for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
      const seg = analysis.visibleSegments[s];
      const from = segRanges[seg * 2], to = segRanges[seg * 2 + 1];
      for (let k = from; k < to; k += 1) {
        const idx = indices[k];
        sumSin[idx] += sinArr[k]; sumCos[idx] += cosArr[k];
        validDirection[idx] += nArr[k];
        sumSpeed[idx] += speedArr[k]; validSpeed[idx] += speedNArr[k];
      }
    }
  }

  const angle = new Float32Array(total), strength = new Float32Array(total);
  const meanSpeed = new Float32Array(total);
  angle.fill(NaN);
  const radToDeg = 180 / Math.PI;
  for (let i = 0; i < total; i += 1) {
    if (validDirection[i]) {
      angle[i] = Math.atan2(sumSin[i], sumCos[i]) * radToDeg;
      strength[i] = Math.hypot(sumSin[i], sumCos[i]) / validDirection[i];
      meanSpeed[i] = validSpeed[i] ? sumSpeed[i] / validSpeed[i] : 0;
    }
  }
  return {
    ...common, angle, strength, meanSpeed, abundance: count.slice(), time: time.slice(),
    buildMs: performance.now() - started,
  };
}

// Liang–Barsky clipped 2D Amanatides–Woo grid traversal across [0..nx-1] x [0..nz-1].
// Bounded strictly by |ix1 - ix0| + |iz1 - iz0| + 1 iterations (cannot infinite-loop).
function forEachGridCellAlongSegment(x0, z0, x1, z1, grid, callback) {
  if (!(Number.isFinite(x0) && Number.isFinite(z0) && Number.isFinite(x1) && Number.isFinite(z1))) return;
  const {x0: gx0, z0: gz0, nx, nz, bin} = grid;
  const gx1 = gx0 + nx * bin, gz1 = gz0 + nz * bin;
  const dx = x1 - x0, dz = z1 - z0;

  let tMin = 0, tMax = 1;
  const clipEdge = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > tMax) return false; if (r > tMin) tMin = r; }
    else { if (r < tMin) return false; if (r < tMax) tMax = r; }
    return true;
  };
  if (!clipEdge(-dx, x0 - gx0) || !clipEdge(dx, gx1 - x0)
      || !clipEdge(-dz, z0 - gz0) || !clipEdge(dz, gz1 - z0)) return;
  if (tMin > tMax) return;

  const invBin = 1 / bin;
  const eps = (tMax - tMin) * 1e-7;
  const sx = x0 + (tMin + eps) * dx, sz = z0 + (tMin + eps) * dz;
  const ex = x0 + (tMax - eps) * dx, ez = z0 + (tMax - eps) * dz;
  let ix = Math.max(0, Math.min(nx - 1, Math.floor((sx - gx0) * invBin)));
  let iz = Math.max(0, Math.min(nz - 1, Math.floor((sz - gz0) * invBin)));
  const ixEnd = Math.max(0, Math.min(nx - 1, Math.floor((ex - gx0) * invBin)));
  const izEnd = Math.max(0, Math.min(nz - 1, Math.floor((ez - gz0) * invBin)));

  const stepX = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
  const stepZ = dz > 0 ? 1 : (dz < 0 ? -1 : 0);
  const tDeltaX = stepX !== 0 ? bin / Math.abs(dx) : Infinity;
  const tDeltaZ = stepZ !== 0 ? bin / Math.abs(dz) : Infinity;
  let tMaxX = stepX > 0 ? (gx0 + (ix + 1) * bin - x0) / dx
    : (stepX < 0 ? (gx0 + ix * bin - x0) / dx : Infinity);
  let tMaxZ = stepZ > 0 ? (gz0 + (iz + 1) * bin - z0) / dz
    : (stepZ < 0 ? (gz0 + iz * bin - z0) / dz : Infinity);

  const maxSteps = Math.abs(ixEnd - ix) + Math.abs(izEnd - iz) + 1;
  let tEnter = tMin;
  for (let step = 0; step <= maxSteps; step += 1) {
    if (callback(ix, iz, tEnter) === true) return;
    if (ix === ixEnd && iz === izEnd) break;
    if (tMaxX < tMaxZ) {
      tEnter = Math.max(tEnter, Math.min(1, tMaxX));
      tMaxX += tDeltaX;
      ix += stepX;
      if (ix < 0 || ix >= nx) break;
    } else {
      tEnter = Math.max(tEnter, Math.min(1, tMaxZ));
      tMaxZ += tDeltaZ;
      iz += stepZ;
      if (iz < 0 || iz >= nz) break;
    }
  }
}

function buildTransition(state, analysis) {
  const started = performance.now();
  const grid = gridGeometry(state, analysis), cells = grid.nx * grid.nz;
  const axis = state.transitionAxis === "x" ? "x" : "z";
  const coordinate = axis === "x" ? activeX : activeZ;
  const entered = new Uint32Array(analysis.panelCount * cells);
  const crossed = new Uint32Array(entered.length), ended = new Uint32Array(entered.length);

  const startsByBin = new Map();
  for (const seg of analysis.visibleSegments) {
    let first = -1;
    for (let row = starts[seg]; row < ends[seg]; row += 1) if (analysis.rowKeep[row]) { first = row; break; }
    if (first < 0) continue;
    const bin = Math.round(coordinate[first] / Math.max(grid.bin, 1e-9));
    startsByBin.set(bin, (startsByBin.get(bin) || 0) + 1);
  }
  let modalBin = 0, modalCount = -1;
  for (const [bin, count] of startsByBin) {
    if (count > modalCount || (count === modalCount && Math.abs(bin) < Math.abs(modalBin))) {
      modalBin = bin; modalCount = count;
    }
  }
  const split = state.transitionSplit != null && Number.isFinite(Number(state.transitionSplit))
    ? Number(state.transitionSplit) : modalBin * grid.bin;

  const {stampTable} = ensureSparseCellScratch(cells);
  const invBin = 1 / grid.bin;
  const halfBin2 = (.5 * grid.bin) ** 2;

  for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
    const seg = analysis.visibleSegments[s];
    const panel = analysis.segmentPanel[seg];
    if (panel < 0) continue;
    const panelOffset = panel * cells;
    const start = starts[seg], end = ends[seg], length = end - start;
    ensureTransitionScratch(length);
    const laterMin = transitionLaterMin, laterMax = transitionLaterMax, runEnd = transitionRunEnd;

    let minimum = Infinity, maximum = -Infinity, finalCoordinate = NaN;
    for (let offset = length - 1; offset >= 0; offset -= 1) {
      const row = start + offset;
      if (row + 1 < end && analysis.breakBefore?.[row + 1]) {
        minimum = Infinity; maximum = -Infinity; finalCoordinate = NaN;
      }
      laterMin[offset] = minimum; laterMax[offset] = maximum;
      if (analysis.rowKeep[row] && Number.isFinite(coordinate[row])) {
        const c = coordinate[row];
        if (c < minimum) minimum = c;
        if (c > maximum) maximum = c;
        if (!Number.isFinite(finalCoordinate)) finalCoordinate = c;
      }
      runEnd[offset] = finalCoordinate;
    }

    const stamp = s + 1;
    let prevOffset = -1;
    for (let offset = 0; offset < length; offset += 1) {
      const row = start + offset;
      if (analysis.breakBefore?.[row]) prevOffset = -1;
      if (!analysis.rowKeep[row]) { prevOffset = -1; continue; }
      const x1 = activeX[row], z1 = activeZ[row];

      if (prevOffset >= 0) {
        const prevRow = start + prevOffset;
        const x0 = activeX[prevRow], z0 = activeZ[prevRow];
        const step2 = (x1 - x0) * (x1 - x0) + (z1 - z0) * (z1 - z0);
        if (step2 > halfBin2) {
          const c0 = coordinate[prevRow], c1 = coordinate[row];
          const futMinInc = Math.min(c1, laterMin[offset]);
          const futMaxInc = Math.max(c1, laterMax[offset]);
          const endVal = runEnd[offset];
          forEachGridCellAlongSegment(x0, z0, x1, z1, grid, (ix, iz, tEnter) => {
            const local = iz * grid.nx + ix;
            if (stampTable[local] === stamp) return false;
            stampTable[local] = stamp;
            const entryCoord = c0 + tEnter * (c1 - c0);
            const upper = entryCoord >= split;
            const futMin = tEnter < 1 - 1e-6 ? futMinInc : laterMin[offset];
            const futMax = tEnter < 1 - 1e-6 ? futMaxInc : laterMax[offset];
            const index = panelOffset + local;
            entered[index] += 1;
            if (upper ? futMin < split : futMax > split) crossed[index] += 1;
            if (upper ? endVal < split : endVal > split) ended[index] += 1;
            return false;
          });
        }
      }

      const ix = Math.floor((x1 - grid.x0) * invBin);
      const iz = Math.floor((z1 - grid.z0) * invBin);
      if (ix >= 0 && ix < grid.nx && iz >= 0 && iz < grid.nz) {
        const local = iz * grid.nx + ix;
        if (stampTable[local] !== stamp) {
          stampTable[local] = stamp;
          const index = panelOffset + local, upper = coordinate[row] >= split;
          entered[index] += 1;
          if (upper ? laterMin[offset] < split : laterMax[offset] > split) crossed[index] += 1;
          if (upper ? runEnd[offset] < split : runEnd[offset] > split) ended[index] += 1;
        }
      }
      prevOffset = offset;
    }
  }
  return {
    ...spatialCommon(state, analysis, grid), entered, crossed, ended, split, axis,
    buildMs: performance.now() - started,
  };
}

function buildSegmentDetail(seg, extra = {}) {
  let altitudeMin = NaN, altitudeMax = NaN;
  if (data?.y && starts && ends) {
    let lo = Infinity, hi = -Infinity;
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      const yVal = data.y[row];
      if (Number.isFinite(yVal)) {
        if (yVal < lo) lo = yVal;
        if (yVal > hi) hi = yVal;
      }
    }
    if (Number.isFinite(lo)) { altitudeMin = lo; altitudeMax = hi; }
  }
  const config = header?.categories?.config?.[data?.segmentConfig?.[seg]] ?? "unknown";
  const displayConfig = header?.displayCategories?.config?.[data?.segmentConfig?.[seg]] ?? config;
  const scene = header?.categories?.scene?.[data?.segmentScene?.[seg]] ?? "unknown";
  const vr = header?.categories?.vr?.[data?.segmentVr?.[seg]] ?? "unknown";
  const fly = header?.categories?.fly?.[data?.segmentFly?.[seg]] ?? "unknown";
  const animal = header?.categories?.animal?.[data?.segmentAnimal?.[seg]] ?? `${fly}@${vr}`;
  const folder = header?.categories?.folder?.[data?.segmentFolder?.[seg]] ?? "unknown";
  const file = header?.categories?.file?.[data?.segmentFile?.[seg]] ?? "unknown";
  const sex = header?.categories?.sex?.[data?.segmentSex?.[seg]] ?? null;
  const comment = header?.categories?.comment?.[data?.segmentComment?.[seg]] ?? null;
  const experimenter = header?.categories?.experimenter?.[data?.segmentExperimenter?.[seg]] ?? null;
  const stepName = header?.categories?.stepName?.[data?.segmentStepName?.[seg]] ?? null;
  const loopIndex = header?.categories?.loopIndex?.[data?.segmentLoopIndex?.[seg]] ?? null;
  const swapSide = header?.categories?.swapSide?.[data?.segmentSwapSide?.[seg]] ?? null;

  const retainedDuration = lastAnalysis ? retainedTimeMaximum(seg, lastAnalysis.rowKeep) : NaN;
  const duration = Number.isFinite(retainedDuration) ? retainedDuration : (data?.segmentDuration?.[seg] ?? NaN);
  const segId = header?.segmentIds?.[seg] ?? `${file}_T${data?.segmentTrial?.[seg] ?? 0}_S${data?.segmentStep?.[seg] ?? 0}`;
  const replicate = data?.segmentReplicate?.[seg] ?? 1;
  const trial = data?.segmentTrial?.[seg] ?? 0;
  const step = data?.segmentStep?.[seg] ?? 0;
  const points = data?.segmentPoints?.[seg] ?? (ends ? ends[seg] - starts[seg] : 0);
  const distance = data?.segmentDistance?.[seg] ?? NaN;
  const displacement = data?.segmentDisplacement?.[seg] ?? NaN;
  const peakSpeed = data?.segmentPeakSpeed?.[seg] ?? NaN;
  const medianSpeed = data?.segmentMedianSpeed?.[seg] ?? NaN;
  const tortuosity = data?.segmentTortuosity?.[seg] ?? NaN;
  const orientationR = data?.segmentOrientationR?.[seg] ?? NaN;
  const movementR = (activeSegmentMovementR || data?.segmentMovementR)?.[seg] ?? NaN;
  const flight = currentFlight?.trialBouts
    ? currentFlight
    : (typeof selectFlight === "function" && data?.flightStatus ? (currentFlight = selectFlight({})) : currentFlight);
  const flightFraction = flight ? flight.fractions[seg] : (data?.segmentFlightFraction?.[seg] ?? NaN);
  const flightBouts = flight?.trialBouts ? flight.trialBouts[seg] : NaN;
  const flightStops = flight?.trialStops ? flight.trialStops[seg] : NaN;
  const nonFlyingBouts = flight?.trialNonFlyingBouts ? flight.trialNonFlyingBouts[seg] : NaN;
  const runFlightStops = flight?.runStops ? flight.runStops[seg] : NaN;
  const runStoppedTrials = flight?.runStoppedTrials ? flight.runStoppedTrials[seg] : NaN;
  const steeringVar = data?.segmentSteeringVar?.[seg] ?? NaN;
  const emptyRig = Boolean(data?.segmentEmptyRig?.[seg]);
  const panel = lastAnalysis?.segmentPanel?.[seg] ?? -1;
  const panelName = lastAnalysis?.panelNames?.[panel] ?? null;
  const roiOutcome = lastAnalysis ? ["neither", "left", "right", "ambiguous"][lastAnalysis.segmentOutcome?.[seg] || 0] : null;

  const detail = {
    seg,
    segId,
    segmentId: segId,
    animal,
    fly,
    vr,
    sex,
    comment,
    experimenter,
    stepName,
    loopIndex,
    swapSide,
    config,
    displayConfig,
    scene,
    folder,
    file,
    sourceFile: file,
    trial,
    step,
    replicate,
    duration,
    points,
    distance,
    displacement,
    medianSpeed,
    peakSpeed,
    tortuosity,
    orientationR,
    movementR,
    flightFraction,
    flightBouts,
    flightStops,
    nonFlyingBouts,
    runFlightStops,
    runStoppedTrials,
    steeringVar,
    altitudeMin,
    altitudeMax,
    emptyRig,
    panel,
    panelName,
    roiOutcome,
    ...extra,
  };
  const summary = `${file} · replicate ${replicate} · trial ${trial} / step ${step} · ${displayConfig} · ${animal}`;
  return {detail, summary};
}

function inspectPoint(message) {
  if (!lastAnalysis) return;
  const tolerance = Math.max(1e-9, Number(message.tolerance) || 0);
  const targetPanel = message.panel;
  const mx = message.x, mz = message.z;
  let bestRow = -1, bestDistance = tolerance * tolerance;

  const segBounds = lastAnalysis.segBounds || getActiveSegmentBounds();
  const minH = segBounds.minH, maxH = segBounds.maxH, minV = segBounds.minV, maxV = segBounds.maxV;
  for (let s = 0; s < lastAnalysis.visibleSegments.length; s += 1) {
    const seg = lastAnalysis.visibleSegments[s];
    if (lastAnalysis.segmentPanel[seg] !== targetPanel) continue;
    if (mx < minH[seg] - tolerance || mx > maxH[seg] + tolerance
        || mz < minV[seg] - tolerance || mz > maxV[seg] + tolerance) {
      continue;
    }
    const end = ends[seg];
    for (let row = starts[seg]; row < end; row += 1) {
      if (!lastAnalysis.rowKeep[row]) continue;
      const dx = activeX[row] - mx, dz = activeZ[row] - mz;
      const distance = dx * dx + dz * dz;
      if (distance <= bestDistance) { bestDistance = distance; bestRow = row; }
    }
  }
  if (bestRow < 0) {
    postMessage({type: "inspect-result", requestId: message.requestId, match: null, detail: null, summary: ""});
    return;
  }
  const seg = data.segment[bestRow];
  const {detail, summary} = buildSegmentDetail(seg, {
    x: activeX[bestRow],
    z: activeZ[bestRow],
    time: data.time[bestRow],
    flightStatus: currentFlight?.status[bestRow],
  });
  postMessage({
    type: "inspect-result",
    requestId: message.requestId,
    seg,
    detail,
    summary,
    match: {
      ...detail,
      segmentId: detail.segId,
      sourceFile: detail.file,
      flightStatus: currentFlight?.status[bestRow],
    },
  });
}

function inspectSegment(message) {
  const seg = Number(message.seg ?? message.segment);
  if (!starts || !Number.isInteger(seg) || seg < 0 || seg >= starts.length) {
    postMessage({type: "inspect-result", kind: "inspectSegment", requestId: message.requestId, seg, match: null, detail: null, summary: ""});
    return;
  }
  let sampleRow = starts[seg];
  if (lastAnalysis?.rowKeep) {
    for (let r = starts[seg]; r < ends[seg]; r += 1) {
      if (lastAnalysis.rowKeep[r]) { sampleRow = r; break; }
    }
  }
  if (!currentFlight && typeof selectFlight === "function" && data?.flightStatus) {
    currentFlight = selectFlight({});
  }
  const {detail, summary} = buildSegmentDetail(seg, {
    x: activeX?.[sampleRow] ?? data?.x?.[sampleRow] ?? NaN,
    z: activeZ?.[sampleRow] ?? data?.z?.[sampleRow] ?? NaN,
    time: data?.time?.[sampleRow] ?? 0,
    flightStatus: currentFlight?.status[sampleRow],
  });
  postMessage({
    type: "inspect-result",
    kind: "inspectSegment",
    requestId: message.requestId,
    preserveMinimized: Boolean(message.preserveMinimized),
    seg,
    detail,
    summary,
    match: {
      ...detail,
      segmentId: detail.segId,
      sourceFile: detail.file,
      flightStatus: currentFlight?.status[sampleRow],
    },
  });
}

function inspectTransition(message) {
  if (!lastAnalysis || !lastTransitionGeometry) return;
  const panel = Number(message.panel), wantedX = Number(message.ix), wantedZ = Number(message.iz);
  const grid = lastTransitionGeometry;
  const invBin = 1 / grid.bin;
  const halfBin2 = (.5 * grid.bin) ** 2;
  const matches = [];

  for (const seg of lastAnalysis.visibleSegments) {
    if (lastAnalysis.segmentPanel[seg] !== panel) continue;
    let matched = false, prevRow = -1;
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (lastAnalysis.breakBefore?.[row]) prevRow = -1;
      if (!lastAnalysis.rowKeep[row]) { prevRow = -1; continue; }
      const x1 = activeX[row], z1 = activeZ[row];
      const ix = Math.floor((x1 - grid.x0) * invBin);
      const iz = Math.floor((z1 - grid.z0) * invBin);
      if (ix === wantedX && iz === wantedZ) { matched = true; break; }
      if (prevRow >= 0) {
        const x0 = activeX[prevRow], z0 = activeZ[prevRow];
        if ((x1 - x0) * (x1 - x0) + (z1 - z0) * (z1 - z0) > halfBin2) {
          forEachGridCellAlongSegment(x0, z0, x1, z1, grid, (cx, cz) => {
            if (cx === wantedX && cz === wantedZ) { matched = true; return true; }
            return false;
          });
          if (matched) break;
        }
      }
      prevRow = row;
    }
    if (matched) matches.push(seg);
  }
  postMessage({
    type: "transition-inspect-result", requestId: message.requestId, segments: matches,
    panel, ix: wantedX, iz: wantedZ, x: message.x, z: message.z,
  });
}
