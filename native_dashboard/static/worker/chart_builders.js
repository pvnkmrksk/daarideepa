/* Polar, seam-splitting heading, metrics, panel-aware ROI, observation windows, and histograms. */

function segmentMeanMetric(seg, analysis, getter, movingOnly, walkThreshold) {
  let sum = 0, n = 0;
  for (let row = starts[seg]; row < ends[seg]; row += 1) {
    if (!analysis.rowKeep[row]) continue;
    if (movingOnly && (!(Number.isFinite(data.speed[row])) || data.speed[row] < walkThreshold)) continue;
    const value = getter(row);
    if (!Number.isFinite(value)) continue;
    sum += value;
    n += 1;
  }
  return n ? sum / n : NaN;
}

function unitColor(seg, state, analysis, metricMean = NaN) {
  const walkThreshold = Number(state.walkThreshold) || 0;
  switch (state.colorBy) {
    case "flight": return Math.max(0, analysis.segmentPanel[seg]) % CATEGORY_COLORS;
    case "speed": {
      const mean = Number.isFinite(metricMean)
        ? metricMean
        : segmentMeanMetric(seg, analysis, row => data.speed[row], state.movingOnly, walkThreshold);
      return Number.isFinite(mean) ? sequentialIndex(mean, header.ranges.speed) : NEUTRAL_INDEX;
    }
    case "altitude": {
      const mean = Number.isFinite(metricMean)
        ? metricMean
        : (data.y ? segmentMeanMetric(seg, analysis, row => data.y[row], state.movingOnly, walkThreshold) : NaN);
      return Number.isFinite(mean) ? sequentialIndex(mean, altitudeColorRange()) : NEUTRAL_INDEX;
    }
    case "tortuosity": {
      const mean = Number.isFinite(metricMean)
        ? metricMean
        : segmentMeanMetric(seg, analysis, row => data.tortuosity[row], state.movingOnly, walkThreshold);
      return Number.isFinite(mean)
        ? sequentialIndex(mean, tortuosityColorRange())
        : NEUTRAL_INDEX;
    }
    case "time": {
      const mean = Number.isFinite(metricMean)
        ? metricMean
        : segmentMeanMetric(seg, analysis, row => data.time[row], false, 0);
      return Number.isFinite(mean) ? sequentialIndex(mean, header.ranges.time) : NEUTRAL_INDEX;
    }
    default:
      return rowColor(starts[seg], seg, state, analysis);
  }
}

// 0°-centered angular sector binning: for 36 sectors (10°), bin 0 is [-185°, -175°)
// centered at -180°/180°, and bin 18 is [-5°, +5°) centered at cardinal 0° (+Z).
function sectorBinIndex(angle, bins) {
  const width = 360 / bins;
  const shifted = (((angle + 180 + width * .5) % 360) + 360) % 360;
  return Math.max(0, Math.min(bins - 1, Math.floor(shifted / width)));
}

function buildPolar(state, analysis) {
  const started = performance.now();
  const ns = starts.length, heading = state.angleSource === "movement" ? analysis.movement : activeOrientation;
  const densityBins = 72;
  const animalCount = Math.max(1, header.categories.animal.length);
  const headingDensity = new Uint32Array(analysis.panelCount * animalCount * densityBins);
  const sumSin = new Float64Array(ns), sumCos = new Float64Array(ns);
  const weightSum = new Float64Array(ns);
  const uSin = new Float64Array(ns), uCos = new Float64Array(ns);
  const valid = new Uint32Array(ns), available = new Uint32Array(ns);
  const rowDuration = new Float64Array(ns);
  const metricSum = new Float64Array(ns), metricWeight = new Float64Array(ns);
  const sequentialMetric = state.colorBy === "speed" || state.colorBy === "tortuosity"
    || state.colorBy === "time" || state.colorBy === "altitude";
  const movingOnly = Boolean(state.movingOnly);
  const walkThreshold = Number(state.walkThreshold) || 0;
  const hasRowDt = Boolean(data?.rowDt);
  const rowDtCol = data?.rowDt;
  const speedCol = data?.speed, keepCol = analysis.rowKeep;
  const fallbackDt = medianDt;
  const degToRad = Math.PI / 180;

  for (const seg of analysis.visibleSegments) {
    const panel = analysis.segmentPanel[seg];
    const densityBase = (panel * animalCount + data.segmentAnimal[seg]) * densityBins;
    const end = ends[seg];
    for (let row = starts[seg]; row < end; row += 1) {
      if (!keepCol[row]) continue;
      available[seg] += 1;
      const dtSample = hasRowDt ? (rowDtCol[row] > 0 ? rowDtCol[row] : 0) : fallbackDt;
      rowDuration[seg] += dtSample;
      const angle = heading[row];
      if (!(angle === angle && angle !== Infinity && angle !== -Infinity)) continue;
      if (movingOnly) {
        const sp = speedCol[row];
        if (!(sp === sp && sp !== Infinity && sp !== -Infinity) || sp < walkThreshold) continue;
      }
      const densityBin = sectorBinIndex(angle, densityBins);
      if (panel >= 0) headingDensity[densityBase + densityBin] += 1;
      const radians = angle * degToRad;
      const s = Math.sin(radians), c = Math.cos(radians);
      uSin[seg] += s; uCos[seg] += c; valid[seg] += 1;
      const w = hasRowDt ? dtSample : 1;
      if (w > 0) { sumSin[seg] += s * w; sumCos[seg] += c * w; weightSum[seg] += w; }
      if (sequentialMetric) {
        const value = state.colorBy === "speed" ? speedCol[row]
          : (state.colorBy === "tortuosity" ? data.tortuosity[row]
            : (state.colorBy === "altitude" ? data.y?.[row] : data.time[row]));
        if (Number.isFinite(value)
          && (state.colorBy === "time" || !movingOnly || speedCol[row] >= walkThreshold)) {
          metricSum[seg] += value;
          metricWeight[seg] += 1;
        }
      }
    }
  }
  analysis._polarSegCache = {
    key: `${state.angleSource || "orientation"}|${movingOnly}|${walkThreshold}`,
    sumSin, sumCos, weightSum, uSin, uCos, valid, available, rowDuration,
  };
  const rMin = Number(state.polarR?.[0]) || 0, rMax = Number(state.polarR?.[1]) ?? 1;
  const validMin = Number(state.polarValidMin) || 0;
  const units = [];
  if (state.statsUnit === "animal") {
    const map = new Map();
    for (const seg of analysis.visibleSegments) {
      if (!valid[seg]) continue;
      const useW = weightSum[seg] > 0;
      const segSin = useW ? sumSin[seg] : uSin[seg];
      const segCos = useW ? sumCos[seg] : uCos[seg];
      const segDenom = useW ? weightSum[seg] : valid[seg];
      const rr = Math.hypot(segSin, segCos) / segDenom;
      if (rr < rMin || rr > rMax || valid[seg] / Math.max(1, available[seg]) < validMin) continue;
      const key = `${analysis.segmentPanel[seg]}|${data.segmentFly[seg]}|${data.segmentVr[seg]}`;
      const unit = map.get(key) || {
        panel: analysis.segmentPanel[seg], animal: data.segmentAnimal[seg],
        replicate: NaN, trial: NaN, step: NaN, sin: 0, cos: 0, count: 0,
        metricSum: 0, metricWeight: 0, seed: seg, segIndex: -1,
      };
      unit.sin += segSin; unit.cos += segCos; unit.count += segDenom;
      if (metricWeight[seg]) {
        unit.metricSum += metricSum[seg];
        unit.metricWeight += metricWeight[seg];
      }
      map.set(key, unit);
    }
    for (const unit of map.values()) {
      const mean = unit.metricWeight ? unit.metricSum / unit.metricWeight : NaN;
      unit.color = unitColor(unit.seed, state, analysis, mean);
      units.push(unit);
    }
  } else {
    for (const seg of analysis.visibleSegments) {
      if (!valid[seg]) continue;
      const useW = weightSum[seg] > 0;
      const segSin = useW ? sumSin[seg] : uSin[seg];
      const segCos = useW ? sumCos[seg] : uCos[seg];
      const segDenom = useW ? weightSum[seg] : valid[seg];
      const rr = Math.hypot(segSin, segCos) / segDenom;
      if (rr < rMin || rr > rMax || valid[seg] / Math.max(1, available[seg]) < validMin) continue;
      const mean = metricWeight[seg] ? metricSum[seg] / metricWeight[seg] : NaN;
      units.push({
        panel: analysis.segmentPanel[seg], animal: data.segmentAnimal[seg],
        replicate: data.segmentReplicate[seg],
        trial: data.segmentTrial[seg], step: data.segmentStep[seg],
        sin: segSin, cos: segCos, count: segDenom,
        color: unitColor(seg, state, analysis, mean), seed: seg, segIndex: seg,
      });
    }
  }
  const angle = new Float32Array(units.length), r = new Float32Array(units.length), panel = new Uint16Array(units.length), color = new Uint8Array(units.length), sample = new Float32Array(units.length);
  const animal = new Uint16Array(units.length), replicate = new Float32Array(units.length), trial = new Float32Array(units.length), step = new Float32Array(units.length);
  const weight = new Float32Array(units.length);
  const segmentIndex = new Int32Array(units.length);
  const popSin = new Float64Array(analysis.panelCount), popCos = new Float64Array(analysis.panelCount), popWeight = new Float64Array(analysis.panelCount);
  const equalUnits = state.statsUnit === "animal";
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i], magnitude = Math.hypot(unit.sin, unit.cos);
    const denom = unit.count > 0 ? unit.count : 1;
    r[i] = Math.min(1, magnitude / denom);
    angle[i] = r[i] > 1e-12 ? Math.atan2(unit.sin, unit.cos) * 180 / Math.PI : NaN;
    if (!(r[i] > 1e-12)) r[i] = 0;
    panel[i] = unit.panel; color[i] = unit.color; sample[i] = hashSample(unit.seed, state.sampleSeed || 0);
    animal[i] = unit.animal; replicate[i] = unit.replicate; trial[i] = unit.trial; step[i] = unit.step;
    segmentIndex[i] = unit.segIndex;
    weight[i] = equalUnits ? 1 : denom;
    if (equalUnits) {
      const inv = 1 / denom;
      popSin[unit.panel] += unit.sin * inv;
      popCos[unit.panel] += unit.cos * inv;
      popWeight[unit.panel] += 1;
    } else {
      popSin[unit.panel] += unit.sin;
      popCos[unit.panel] += unit.cos;
      popWeight[unit.panel] += denom;
    }
  }
  const populationAngle = new Float32Array(analysis.panelCount), populationR = new Float32Array(analysis.panelCount);
  populationAngle.fill(NaN); populationR.fill(NaN);
  for (let p = 0; p < analysis.panelCount; p += 1) if (popWeight[p]) {
    populationR[p] = Math.min(1, Math.hypot(popSin[p], popCos[p]) / popWeight[p]);
    if (populationR[p] > 1e-12) populationAngle[p] = Math.atan2(popSin[p], popCos[p]) * 180 / Math.PI;
    else populationR[p] = 0;
  }
  const sectorCenters = Float32Array.from({length: densityBins}, (_, b) => -180 + b * (360 / densityBins));
  return {
    mode: state.polarMode || "vectors",
    angle, r, weight, equalUnits, panel, color, sample, animal, replicate, trial, step,
    segmentIndex,
    headingDensity, densityBins, sectorCenters,
    populationAngle, populationR, panelCount: analysis.panelCount,
    panelNames: analysis.panelNames, animalNames: header.categories.animal,
    columns: Number(state.panelColumns) || 0, units: units.length,
    colorBy: state.colorBy || "categorical",
    colorScale: colorScaleFor(state),
    buildMs: performance.now() - started,
  };
}

// Emit either a direct heading link or two seam-clamped sub-links when crossing
// ±180°, so backward-flying tracks (+179° <-> -179°) remain visible without
// drawing vertical wrap lines across the chart.
function pushHeadingLink(out, t0, a0, t1, a1, panel, color, sample, animal, trial, step) {
  if (Math.abs(a1 - a0) <= 180) {
    out.vertices.push(t0, a0, t1, a1);
    out.panels.push(panel, panel);
    out.colors.push(color, color);
    out.samples.push(sample, sample);
    out.animals.push(animal, animal);
    out.trials.push(trial, trial);
    out.steps.push(step, step);
    return;
  }
  if (a0 >= 0) {
    // Crossing +180° -> -180° clockwise
    const d0 = 180 - a0, d1 = a1 + 180;
    const total = d0 + d1;
    const frac = total > 1e-9 ? d0 / total : .5;
    const tCross = t0 + frac * (t1 - t0);
    out.vertices.push(t0, a0, tCross, 180, tCross, -180, t1, a1);
  } else {
    // Crossing -180° -> +180° counter-clockwise
    const d0 = a0 + 180, d1 = 180 - a1;
    const total = d0 + d1;
    const frac = total > 1e-9 ? d0 / total : .5;
    const tCross = t0 + frac * (t1 - t0);
    out.vertices.push(t0, a0, tCross, -180, tCross, 180, t1, a1);
  }
  out.panels.push(panel, panel, panel, panel);
  out.colors.push(color, color, color, color);
  out.samples.push(sample, sample, sample, sample);
  out.animals.push(animal, animal, animal, animal);
  out.trials.push(trial, trial, trial, trial);
  out.steps.push(step, step, step, step);
}

function buildHeading(state, analysis) {
  const heading = state.angleSource === "movement" ? analysis.movement : activeOrientation;
  const maxTime = Math.max(.001, playbackLimit(state, analysis));
  const mode = state.headingMode || "trial";
  let timeBin = Math.max(.05, Number(state.headingBin) || 2);
  const sectors = Math.max(12, Math.min(72, Math.round(Number(state.headingSectors) || 36)));

  if (mode === "density") {
    const requestedTimeBin = timeBin;
    const nTime = Math.max(1, Math.min(2048, Math.ceil(maxTime / timeBin)));
    timeBin = Math.max(timeBin, maxTime / nTime);
    const density = new Float32Array(analysis.panelCount * nTime * sectors);
    for (const seg of analysis.visibleSegments) {
      const panel = analysis.segmentPanel[seg];
      if (panel < 0) continue;
      for (let row = starts[seg]; row < ends[seg]; row += 1) {
        const angle = heading[row], time = data.time[row];
        if (!analysis.rowKeep[row] || !Number.isFinite(angle) || time < 0 || time > maxTime
          || !eligibleForDrawing(row, state)) continue;
        const tx = Math.min(nTime - 1, Math.floor(time / timeBin));
        const ay = sectorBinIndex(angle, sectors);
        density[(panel * nTime + tx) * sectors + ay] += 1;
      }
    }
    for (let panel = 0; panel < analysis.panelCount; panel += 1) {
      for (let tx = 0; tx < nTime; tx += 1) {
        const base = (panel * nTime + tx) * sectors;
        let total = 0;
        for (let ay = 0; ay < sectors; ay += 1) total += density[base + ay];
        if (total > 0) for (let ay = 0; ay < sectors; ay += 1) density[base + ay] = density[base + ay] / total * 100;
      }
    }
    const angleCenters = Float32Array.from({length: sectors}, (_, b) => -180 + b * (360 / sectors));
    return {
      mode, density, nTime, sectors, angleCenters, zeroCentered: true,
      timeBin, requestedTimeBin, maxTime,
      panelCount: analysis.panelCount, panelNames: analysis.panelNames,
      animalNames: header.categories.animal,
      columns: Number(state.panelColumns) || 0,
    };
  }

  if (mode === "mean") {
    const grouped = new Map();
    for (const seg of analysis.visibleSegments) {
      const perTrial = new Map();
      for (let row = starts[seg]; row < ends[seg]; row += 1) {
        const angle = heading[row], time = data.time[row];
        if (!analysis.rowKeep[row] || !Number.isFinite(angle) || time < 0 || time > maxTime
          || !eligibleForDrawing(row, state)) continue;
        const bin = Math.floor(time / timeBin);
        const item = perTrial.get(bin) || {sin: 0, cos: 0};
        const radians = angle * Math.PI / 180;
        item.sin += Math.sin(radians); item.cos += Math.cos(radians);
        perTrial.set(bin, item);
      }
      for (const [bin, item] of perTrial) {
        const magnitude = Math.hypot(item.sin, item.cos);
        if (!(magnitude > 0)) continue;
        const key = `${analysis.segmentPanel[seg]}|${data.segmentAnimal[seg]}|${bin}`;
        const aggregate = grouped.get(key) || {
          panel: analysis.segmentPanel[seg], animal: data.segmentAnimal[seg],
          bin, sin: 0, cos: 0, trials: 0,
        };
        aggregate.sin += item.sin / magnitude; aggregate.cos += item.cos / magnitude;
        aggregate.trials += 1; grouped.set(key, aggregate);
      }
    }
    const bySeries = new Map();
    for (const item of grouped.values()) {
      const key = `${item.panel}|${item.animal}`;
      if (!bySeries.has(key)) bySeries.set(key, []);
      bySeries.get(key).push({
        ...item,
        time: Math.min(maxTime, (item.bin + .5) * timeBin),
        angle: wrapAngle(Math.atan2(item.sin, item.cos) * 180 / Math.PI),
        r: Math.hypot(item.sin, item.cos) / Math.max(1, item.trials),
      });
    }
    const out = {vertices: [], panels: [], colors: [], samples: [], animals: [], trials: [], steps: []};
    for (const values of bySeries.values()) {
      values.sort((a, b) => a.bin - b.bin);
      for (let i = 1; i < values.length; i += 1) {
        const previous = values[i - 1], current = values[i];
        if (current.bin !== previous.bin + 1) continue;
        pushHeadingLink(
          out, previous.time, previous.angle, current.time, current.angle,
          current.panel, current.animal % CATEGORY_COLORS, 0, current.animal, NaN, current.r,
        );
      }
    }
    return {
      mode, zeroCentered: true,
      vertices: Float32Array.from(out.vertices), panels: Uint16Array.from(out.panels),
      colors: Uint8Array.from(out.colors), samples: Float32Array.from(out.samples),
      animals: Uint16Array.from(out.animals), trials: Float32Array.from(out.trials),
      steps: Float32Array.from(out.steps), maxTime, timeBin,
      panelCount: analysis.panelCount, panelNames: analysis.panelNames,
      animalNames: header.categories.animal,
      columns: Number(state.panelColumns) || 0,
    };
  }

  let totalLinks = 0;
  const eligibleCount = new Uint32Array(starts.length);
  for (const seg of analysis.visibleSegments) {
    let count = 0, prev = NaN;
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (analysis.breakBefore?.[row]) prev = NaN;
      const a = heading[row];
      if (!analysis.rowKeep[row] || !Number.isFinite(a) || data.time[row] > maxTime
        || !eligibleForDrawing(row, state)) { prev = NaN; continue; }
      if (Number.isFinite(prev)) totalLinks += Math.abs(wrapAngle(a) - prev) > 180 ? 2 : 1;
      prev = wrapAngle(a); count += 1;
    }
    eligibleCount[seg] = count;
  }
  const stride = Math.max(1, Math.ceil(totalLinks / 80000));
  const out = {vertices: [], panels: [], colors: [], samples: [], animals: [], trials: [], steps: []};
  const flightStatus = currentFlight?.status;
  const dimNonFlying = Boolean(flightStatus) && state?.flightSampleMode !== "full";
  for (const seg of analysis.visibleSegments) {
    let position = 0, previous = -1, previousAngle = NaN;
    let nonFlying = dimNonFlying;
    const sample = hashSample(seg, state.sampleSeed || 0);
    const color = unitColor(seg, state, analysis);
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (nonFlying && row > starts[seg] && flightStatus[row - 1] !== 1) nonFlying = false;
      if (analysis.breakBefore?.[row]) { previous = -1; previousAngle = NaN; }
      const rawA = heading[row];
      if (!analysis.rowKeep[row] || !Number.isFinite(rawA) || data.time[row] > maxTime
        || !eligibleForDrawing(row, state)) { previous = -1; previousAngle = NaN; continue; }
      const a = wrapAngle(rawA);
      const select = position === 0 || position === eligibleCount[seg] - 1 || position % stride === 0;
      if (select) {
        if (previous >= 0) {
          const linkColor = state.colorBy === "flight" ? rowColor(previous, seg, state, analysis) : color;
          const shadedColor = linkColor | (nonFlying ? NON_FLYING_COLOR_BIT : 0);
          pushHeadingLink(
            out, data.time[previous], previousAngle, data.time[row], a,
            analysis.segmentPanel[seg], shadedColor, sample,
            data.segmentAnimal[seg], data.segmentTrial[seg], data.segmentStep[seg],
          );
        }
        previous = row; previousAngle = a;
        nonFlying = dimNonFlying;
      }
      position += 1;
    }
  }
  return {
    mode,
    zeroCentered: true,
    colorBy: state.colorBy,
    vertices: Float32Array.from(out.vertices), panels: Uint16Array.from(out.panels),
    colors: Uint8Array.from(out.colors), samples: Float32Array.from(out.samples),
    animals: Uint16Array.from(out.animals), trials: Float32Array.from(out.trials),
    steps: Float32Array.from(out.steps), maxTime,
    panelCount: analysis.panelCount, panelNames: analysis.panelNames,
    animalNames: header.categories.animal,
    columns: Number(state.panelColumns) || 0,
  };
}

let metricSortScratchA = null;
let metricSortScratchB = null;

function computeSegmentMetricsMap(analysis) {
  if (analysis._segmentMetricsMap) return analysis._segmentMetricsMap;
  const rxCol = arenaX || activeX;
  const rzCol = arenaZ || activeZ;
  const segmentValues = new Map();
  for (const seg of analysis.visibleSegments) {
    const start = starts[seg], end = ends[seg], len = end - start;
    let complete = true;
    for (let row = start; row < end; row += 1) {
      if (!analysis.rowKeep[row] || (row > start && analysis.breakBefore?.[row])) { complete = false; break; }
    }
    if (complete) {
      segmentValues.set(seg, {
        distance: data.segmentDistance[seg],
        displacement: data.segmentDisplacement[seg],
        speed: data.segmentMedianSpeed[seg],
        tortuosity: data.segmentTortuosity[seg],
      });
      continue;
    }
    if (!metricSortScratchA || metricSortScratchA.length < len) {
      const cap = Math.max(len, 4096);
      metricSortScratchA = new Float64Array(cap);
      metricSortScratchB = new Float64Array(cap);
    }
    let previous = -1, distance = 0, nSpeed = 0, nTort = 0;
    for (let row = start; row < end; row += 1) {
      if (analysis.breakBefore?.[row]) previous = -1;
      if (!analysis.rowKeep[row]) { previous = -1; continue; }
      if (previous >= 0) {
        distance += Math.hypot(rxCol[row] - rxCol[previous], rzCol[row] - rzCol[previous]);
      }
      previous = row;
      const sp = data.speed?.[row];
      if (Number.isFinite(sp)) metricSortScratchA[nSpeed++] = sp;
      const tr = data.tortuosity?.[row];
      if (Number.isFinite(tr)) metricSortScratchB[nTort++] = tr;
    }
    const speeds = metricSortScratchA.subarray(0, nSpeed); speeds.sort();
    const tortuosities = metricSortScratchB.subarray(0, nTort); tortuosities.sort();
    segmentValues.set(seg, {
      distance,
      displacement: retainedDisplacement(seg, analysis.rowKeep, analysis.breakBefore),
      speed: nSpeed ? percentile(speeds, .5) : NaN,
      tortuosity: nTort ? percentile(tortuosities, .5) : NaN,
    });
  }
  analysis._segmentMetricsMap = segmentValues;
  return segmentValues;
}

function buildMetrics(state, analysis) {
  const segmentValues = computeSegmentMetricsMap(analysis);
  const units = [];
  if (state.statsUnit === "animal") {
    const map = new Map();
    for (const seg of analysis.visibleSegments) {
      const metric = segmentValues.get(seg);
      const key = `${analysis.segmentPanel[seg]}|${data.segmentFly[seg]}|${data.segmentVr[seg]}`;
      const unit = map.get(key) || {
        panel: analysis.segmentPanel[seg], animal: data.segmentAnimal[seg],
        replicate: NaN, trial: NaN, step: NaN, distance: 0, displacement: 0,
        speed: 0, tortuosity: 0, n: 0, metricCounts: {}, segIndex: -1,
      };
      for (const field of ["distance", "displacement", "speed", "tortuosity"]) {
        if (!Number.isFinite(metric[field])) continue;
        unit[field] += metric[field]; unit.metricCounts[field] = (unit.metricCounts[field] || 0) + 1;
      }
      unit.n += 1; map.set(key, unit);
    }
    for (const unit of map.values()) {
      for (const field of ["distance", "displacement", "speed", "tortuosity"]) {
        unit[field] = unit.metricCounts[field] ? unit[field] / unit.metricCounts[field] : NaN;
      }
      units.push(unit);
    }
  } else {
    for (const seg of analysis.visibleSegments) {
      const metric = segmentValues.get(seg);
      units.push({
        panel: analysis.segmentPanel[seg], animal: data.segmentAnimal[seg],
        replicate: data.segmentReplicate[seg],
        trial: data.segmentTrial[seg], step: data.segmentStep[seg],
        distance: metric.distance, displacement: metric.displacement,
        speed: metric.speed, tortuosity: metric.tortuosity,
        segIndex: seg,
      });
    }
  }
  return {
    panel: Uint16Array.from(units, u => u.panel),
    animal: Uint16Array.from(units, u => u.animal),
    replicate: Float32Array.from(units, u => u.replicate),
    trial: Float32Array.from(units, u => u.trial),
    step: Float32Array.from(units, u => u.step),
    segmentIndex: Int32Array.from(units, u => u.segIndex),
    distance: Float32Array.from(units, u => u.distance),
    displacement: Float32Array.from(units, u => u.displacement),
    speed: Float32Array.from(units, u => u.speed),
    tortuosity: Float32Array.from(units, u => u.tortuosity),
    panelCount: analysis.panelCount, panelNames: analysis.panelNames,
    animalNames: header.categories.animal, units: units.length,
  };
}

function buildWindows(state, analysis) {
  const requested = Array.isArray(state.windows) && state.windows.length >= 2 ? state.windows.slice(0, 2) : [
    {name: "Window A", xmin: -10, xmax: 0, zmin: -5, zmax: 5},
    {name: "Window B", xmin: 0, xmax: 10, zmin: -5, zmax: 5},
  ];
  const windows = requested.map((window, index) => ({
    name: String(window.name || `Window ${index + 1}`),
    xmin: Math.min(Number(window.xmin), Number(window.xmax)), xmax: Math.max(Number(window.xmin), Number(window.xmax)),
    zmin: Math.min(Number(window.zmin), Number(window.zmax)), zmax: Math.max(Number(window.zmin), Number(window.zmax)),
  }));
  const heading = state.angleSource === "movement" ? analysis.movement : activeOrientation;
  const summaries = Array.from({length: analysis.panelCount * 2}, (_, index) => ({
    panel: Math.floor(index / 2), window: index % 2, rows: 0, seconds: 0, segments: 0, distance: 0, sine: 0, cosine: 0, valid: 0,
  }));
  const paired = Array.from({length: analysis.panelCount}, () => ({residence: [[], []], distance: [[], []]}));
  const hasRowDt = Boolean(data?.rowDt);
  const rowDtCol = data?.rowDt;
  const degToRad = Math.PI / 180;

  for (const seg of analysis.visibleSegments) {
    const panel = analysis.segmentPanel[seg];
    if (panel < 0) continue;
    const segmentValues = [
      {rows: 0, seconds: 0, distance: 0, previous: -1},
      {rows: 0, seconds: 0, distance: 0, previous: -1},
    ];
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (!analysis.rowKeep[row]) {
        segmentValues[0].previous = -1; segmentValues[1].previous = -1;
        continue;
      }
      const dt = hasRowDt ? (rowDtCol[row] > 0 ? rowDtCol[row] : 0) : medianDt;
      const x = activeX[row], z = activeZ[row];
      for (let index = 0; index < 2; index += 1) {
        const window = windows[index];
        if (x < window.xmin || x > window.xmax || z < window.zmin || z > window.zmax) {
          segmentValues[index].previous = -1; continue;
        }
        const local = segmentValues[index], summary = summaries[panel * 2 + index];
        local.rows += 1; local.seconds += dt;
        summary.rows += 1; summary.seconds += dt;
        if (local.previous >= 0 && !analysis.breakBefore?.[row]) {
          const distance = Math.hypot(x - activeX[local.previous], z - activeZ[local.previous]);
          if (Number.isFinite(distance)) { local.distance += distance; summary.distance += distance; }
        }
        local.previous = row;
        if (heading && Number.isFinite(heading[row])) {
          const radians = heading[row] * degToRad;
          summary.sine += Math.sin(radians); summary.cosine += Math.cos(radians); summary.valid += 1;
        }
      }
    }
    for (let index = 0; index < 2; index += 1) {
      if (segmentValues[index].rows) summaries[panel * 2 + index].segments += 1;
      paired[panel].residence[index].push(segmentValues[index].seconds);
      paired[panel].distance[index].push(segmentValues[index].distance);
    }
  }
  const pairedTests = paired.map((values, panel) => ({
    panel, residence: wilcoxonPaired(values.residence[0], values.residence[1]),
    distance: wilcoxonPaired(values.distance[0], values.distance[1]),
  }));
  holmAdjust(pairedTests.flatMap(result => [result.residence, result.distance]));
  return {
    windows, panels: analysis.panelNames,
    summaries: summaries.map(summary => ({
      panel: summary.panel, window: summary.window, rows: summary.rows, segments: summary.segments,
      seconds: summary.seconds, distance: summary.distance,
      angle: summary.valid ? Math.atan2(summary.sine, summary.cosine) * 180 / Math.PI : NaN,
      r: summary.valid ? Math.hypot(summary.sine, summary.cosine) / summary.valid : NaN,
    })),
    paired: pairedTests,
    method: "Within-segment Wilcoxon signed-rank comparisons between the two rectangles; zero differences are removed, up to 50 nonzero pairs use exact conditional sign permutations (including tied ranks), larger samples use tie/continuity-corrected normal inference. Holm correction spans residence and distance tests over all panels. Residence integrates exact per-sample elapsed durations (or samples × median interval on v1 payloads); path length joins only consecutive retained samples inside the same rectangle.",
  };
}

function buildRoi(state, analysis) {
  const animals = new Map();
  const requestedP = state.roiNullProbability === "" || state.roiNullProbability == null
    ? .5 : Number(state.roiNullProbability);
  const nullProbability = requestedP >= 0 && requestedP <= 1 ? requestedP : .5;
  const choice = Array.from({length: analysis.panelCount}, (_, panel) => ({
    panel, total: 0, left: 0, right: 0, ambiguous: 0, neither: 0,
    informative: 0, leftReached: 0, rightReached: 0, bothReached: 0, noTargets: 0,
    nullProbability,
  }));
  for (const seg of analysis.roiBaseSegments) {
    const stats = analysis.roiStats[seg];
    if (!stats) continue;
    const panel = analysis.segmentPanel[seg];
    if (!(panel >= 0 && panel < analysis.panelCount)) continue;
    const counts = choice[panel], outcome = analysis.segmentOutcome[seg];
    counts.total += 1;
    if (outcome === 1) counts.left += 1;
    else if (outcome === 2) counts.right += 1;
    else if (outcome === 3) counts.ambiguous += 1;
    else counts.neither += 1;
    if (Number.isFinite(stats.firstLeft)) counts.leftReached += 1;
    if (Number.isFinite(stats.firstRight)) counts.rightReached += 1;
    if (Number.isFinite(stats.firstLeft) && Number.isFinite(stats.firstRight)) counts.bothReached += 1;
    if (!stats.hasTargets) counts.noTargets += 1;
    const key = `${panel}|${data.segmentFly[seg]}|${data.segmentVr[seg]}`;
    const unit = animals.get(key) || {
      panel, animal: data.segmentAnimal[seg], trials: 0,
      left: 0, right: 0, leftRows: 0, rightRows: 0,
      leftSeconds: 0, rightSeconds: 0,
    };
    unit.trials += 1;
    if (Number.isFinite(stats.firstLeft)) unit.left += 1;
    if (Number.isFinite(stats.firstRight)) unit.right += 1;
    unit.leftRows += stats.leftRows; unit.rightRows += stats.rightRows;
    unit.leftSeconds += stats.leftSeconds ?? (stats.leftRows * medianDt);
    unit.rightSeconds += stats.rightSeconds ?? (stats.rightRows * medianDt);
    animals.set(key, unit);
  }
  const animalUnits = [...animals.values()];
  const animalPanel = new Uint16Array(animalUnits.length);
  const animalCode = new Uint16Array(animalUnits.length);
  const animalTrials = new Uint32Array(animalUnits.length);
  const leftReachedCount = new Uint32Array(animalUnits.length), rightReachedCount = new Uint32Array(animalUnits.length);
  const leftFraction = new Float32Array(animalUnits.length), rightFraction = new Float32Array(animalUnits.length);
  const leftResidence = new Float32Array(animalUnits.length), rightResidence = new Float32Array(animalUnits.length);
  for (let i = 0; i < animalUnits.length; i += 1) {
    const unit = animalUnits[i]; animalPanel[i] = unit.panel; animalCode[i] = unit.animal;
    animalTrials[i] = unit.trials; leftReachedCount[i] = unit.left; rightReachedCount[i] = unit.right;
    leftFraction[i] = unit.left / Math.max(1, unit.trials); rightFraction[i] = unit.right / Math.max(1, unit.trials);
    leftResidence[i] = unit.leftSeconds / Math.max(1, unit.trials);
    rightResidence[i] = unit.rightSeconds / Math.max(1, unit.trials);
  }

  const timeValuesList = [], timeSidesList = [], timePanelsList = [], timeAnimalsList = [], timeTrialsList = [], timeSegsList = [];
  for (const seg of analysis.visibleSegments) {
    const stats = analysis.roiStats[seg]; if (!stats) continue;
    const panel = analysis.segmentPanel[seg];
    if (panel < 0) continue;
    if (Number.isFinite(stats.firstLeft) && analysis.rowKeep[stats.firstLeftRow]) {
      timeValuesList.push(stats.firstLeft); timeSidesList.push(0); timePanelsList.push(panel);
      timeAnimalsList.push(data.segmentAnimal[seg]); timeTrialsList.push(data.segmentTrial[seg]);
      timeSegsList.push(seg);
    }
    if (Number.isFinite(stats.firstRight) && analysis.rowKeep[stats.firstRightRow]) {
      timeValuesList.push(stats.firstRight); timeSidesList.push(1); timePanelsList.push(panel);
      timeAnimalsList.push(data.segmentAnimal[seg]); timeTrialsList.push(data.segmentTrial[seg]);
      timeSegsList.push(seg);
    }
  }

  const errorValuesList = [], errorSidesList = [], errorPanelsList = [], errorAnimalsList = [], errorTrialsList = [], errorSegsList = [];
  const heading = state.angleSource === "movement" ? analysis.movement : activeOrientation;
  const rxCol = arenaX || activeX;
  const rzCol = arenaZ || activeZ;
  const stride = Math.max(1, Math.ceil(analysis.visibleRows / 100000));
  let seen = 0;
  for (const seg of analysis.visibleSegments) {
    const panel = analysis.segmentPanel[seg];
    if (panel < 0) continue;
    const targets = targetsForSegment(seg);
    const sideTargets = [targets.filter(target => target.side === "left"), targets.filter(target => target.side === "right")];
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (!analysis.rowKeep[row] || !Number.isFinite(heading[row]) || (seen++ % stride) !== 0) continue;
      const x = rxCol[row], z = rzCol[row];
      for (let side = 0; side < 2; side += 1) {
        let target = null, nearest = Infinity;
        for (const candidate of sideTargets[side]) {
          const distance = (candidate.x - x) ** 2 + (candidate.z - z) ** 2;
          if (distance < nearest) { nearest = distance; target = candidate; }
        }
        if (!target) continue;
        const bearing = Math.atan2(target.x - x, target.z - z) * 180 / Math.PI;
        errorValuesList.push(wrapAngle(heading[row] - bearing));
        errorSidesList.push(side); errorPanelsList.push(panel);
        errorAnimalsList.push(data.segmentAnimal[seg]); errorTrialsList.push(data.segmentTrial[seg]);
        errorSegsList.push(seg);
      }
    }
  }
  for (const counts of choice) {
    counts.informative = counts.left + counts.right;
    counts.leftFraction = counts.informative ? counts.left / counts.informative : NaN;
    counts.rightFraction = counts.informative ? counts.right / counts.informative : NaN;
    Object.assign(counts, exactBinomial(counts.right, counts.informative, nullProbability));
  }
  holmAdjust(choice, "pValue");

  const timeValues = Float32Array.from(timeValuesList);
  const timeSides = Uint8Array.from(timeSidesList);
  const timePanels = Uint16Array.from(timePanelsList);
  const timeAnimals = Uint16Array.from(timeAnimalsList);
  const timeTrials = Float32Array.from(timeTrialsList);
  const timeSegments = Int32Array.from(timeSegsList);
  const errorValues = Float32Array.from(errorValuesList);
  const errorSides = Uint8Array.from(errorSidesList);
  const errorPanels = Uint16Array.from(errorPanelsList);
  const errorAnimals = Uint16Array.from(errorAnimalsList);
  const errorTrials = Float32Array.from(errorTrialsList);
  const errorSegments = Int32Array.from(errorSegsList);

  const makeAnimalBundle = () => ({
    panel: animalPanel.slice(),
    animal: animalCode.slice(),
    leftFraction: leftFraction.slice(),
    rightFraction: rightFraction.slice(),
    leftReached: leftReachedCount.slice(),
    rightReached: rightReachedCount.slice(),
    trials: animalTrials.slice(),
    leftResidence: leftResidence.slice(),
    rightResidence: rightResidence.slice(),
  });

  return {
    animalPanel, animalCode, animalTrials, leftReachedCount, rightReachedCount,
    leftFraction, rightFraction, leftResidence, rightResidence,
    animals: makeAnimalBundle(),
    panelAnimals: makeAnimalBundle(),
    choice,
    cards: choice,
    confidenceLevel: .95,
    choiceMethod: "Each trial is a unique source file + normalized trial + step segment. Counts use quality/time-filtered samples before reached-only or tail-trim masks, restricted to the curtain subset. Left/right are mutually exclusive first entries (with continuous segment-circle intersection across subsampled intervals); equal first-entry times are ambiguous. Neither includes trials with no target geometry. The two-sided exact binomial test compares right / (left + right) to the expected right fraction; neither and ambiguous trials are excluded from that test. Confidence intervals are exact 95% Clopper–Pearson intervals for the right fraction. Holm-adjusted p-values span the populated panels. Repeated trials within animals can be dependent. Residence integrates exact per-sample elapsed seconds.",
    timeValues, timeSides, timePanels, timeAnimals, timeTrials, timeSegments,
    times: {
      value: timeValues.slice(),
      values: timeValues.slice(),
      side: timeSides.slice(),
      sides: timeSides.slice(),
      panel: timePanels.slice(),
      animal: timeAnimals.slice(),
      animals: timeAnimals.slice(),
      trial: timeTrials.slice(),
      trials: timeTrials.slice(),
      segmentIndex: timeSegments.slice(),
    },
    errorValues, errorSides, errorPanels, errorAnimals, errorTrials, errorSegments,
    errors: {
      value: errorValues.slice(),
      values: errorValues.slice(),
      side: errorSides.slice(),
      sides: errorSides.slice(),
      panel: errorPanels.slice(),
      animal: errorAnimals.slice(),
      animals: errorAnimals.slice(),
      trial: errorTrials.slice(),
      trials: errorTrials.slice(),
      segmentIndex: errorSegments.slice(),
    },
    panelCount: analysis.panelCount, panelNames: analysis.panelNames,
    animalNames: header.categories.animal,
    baseSegments: analysis.roiBaseSegments.length,
  };
}

function histogram(values, bins = 64, upperPercentile = .99) {
  const storage = new Float64Array(values.length);
  let finiteCount = 0;
  for (let i = 0; i < values.length; i += 1) if (Number.isFinite(values[i])) storage[finiteCount++] = values[i];
  const sample = storage.subarray(0, finiteCount);
  sample.sort();
  const lo = Math.min(0, sample[0] || 0), hi = Math.max(lo + 1e-9, percentile(sample, upperPercentile));
  const counts = new Uint32Array(bins), edges = new Float64Array(bins + 1);
  for (let i = 0; i <= bins; i += 1) edges[i] = lo + (hi - lo) * i / bins;
  let overflow = 0, underflow = 0, displayedCount = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i]; if (!Number.isFinite(value)) continue;
    if (value < lo) { underflow += 1; continue; }
    if (value > hi) { overflow += 1; continue; }
    counts[Math.min(bins - 1, Math.floor((value - lo) / (hi - lo) * bins))] += 1;
    displayedCount += 1;
  }
  return {
    counts, edges, overflow, underflow, finiteCount, invalidCount: values.length - finiteCount,
    displayedCount, upperPercentile, exactMaximum: finiteCount ? sample[finiteCount - 1] : NaN,
  };
}

function buildDiagnostics() {
  return {velocity: histogram(data.speed), displacement: histogram(data.segmentDisplacement)};
}

function buildFilterHistograms(analysis, state) {
  const segmentResultant = state.angleSource === "movement"
    ? (activeSegmentMovementR || data.segmentMovementR) : data.segmentOrientationR;
  const fields = {
    trial: data.segmentTrial, step: data.segmentStep,
    replicate: data.segmentReplicate, resultant: segmentResultant,
    peak: data.segmentPeakSpeed,
    displacement: data.segmentDisplacement, distance: data.segmentDistance,
  };
  const result = {};
  for (const [key, field] of Object.entries(fields)) {
    const descriptor = header.filterHistograms?.[key];
    if (!descriptor?.edges?.length || !field) continue;
    const edges = descriptor.edges.map(Number), counts = new Uint32Array(edges.length - 1);
    const lo = edges[0], hi = edges[edges.length - 1], span = Math.max(1e-12, hi - lo);
    let overflow = 0;
    for (const segment of analysis.visibleSegments) {
      const value = field[segment];
      if (!Number.isFinite(value) || value < lo) continue;
      if (value > hi) { overflow += 1; continue; }
      const index = Math.max(0, Math.min(counts.length - 1,
        Math.floor((value - lo) / span * counts.length)));
      counts[index] += 1;
    }
    result[key] = {edges, counts, overflow, visible: analysis.visibleSegments.length};
  }
  const timeDescriptor = header.filterHistograms?.time;
  if (timeDescriptor?.edges?.length) {
    const edges = timeDescriptor.edges.map(Number), counts = new Uint32Array(edges.length - 1);
    const lo = edges[0], hi = edges[edges.length - 1], span = Math.max(1e-12, hi - lo);
    let overflow = 0;
    for (const segment of analysis.visibleSegments) {
      for (let row = starts[segment]; row < ends[segment]; row += 1) {
        if (!analysis.rowKeep[row]) continue;
        const value = data.time[row];
        if (!Number.isFinite(value) || value < lo) continue;
        if (value > hi) { overflow += 1; continue; }
        const index = Math.max(0, Math.min(counts.length - 1,
          Math.floor((value - lo) / span * counts.length)));
        counts[index] += 1;
      }
    }
    result.time = {edges, counts, overflow, visible: analysis.visibleRows};
  }
  return result;
}
