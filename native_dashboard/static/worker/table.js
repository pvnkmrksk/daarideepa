/* DDPK v1/v2/v2.1 binary table unpacking, lazy coordinate frames, flight state, and ROI target lookup. */

const NEUTRAL_INDEX = 20;
const SEQUENTIAL_OFFSET = 24;
const CATEGORY_COLORS = 16;
const FLIGHT_COLORS = [NEUTRAL_INDEX, 56, 57];
// The low six bits are the existing palette index. Keep this flag on each
// drawn link so changing flight emphasis needs no worker round trip.
const NON_FLYING_COLOR_BIT = 64;
const DEFAULT_MINIMUM_FLIGHT = 80;
const DEFAULT_TORTUOSITY_RANGE = [1, 2];

let currentFlight = null;
let baseFlight = null;
let overrideFlight = null;
const flightCache = new Map();
let flightRleCap = 0;
let flightRleStatus = null;
let flightRleStart = null;
let flightRleEnd = null;
let header = null;
let sourceBuffer = null;
let bodyOffset = 0;
let data = null;
let starts = null;
let ends = null;
let medianDt = .01;

// Native arena bounds & lazy coordinate/mirror caches
let spaceBoundsCache = new Map();
let activeBoundsKey = "";
let activeSegmentBounds = null;
let autoMirrorFrameCache = null;
let autoMirrorFrameKey = "";

let activeCoordinateSpace = "arena";
let arenaX = null;
let arenaZ = null;
let activeX = null;
let activeZ = null;
let activeOrientation = null;
let activeMovement = null;
let activeSegmentMovementR = null;
let mirrorFrameEnabled = false;

let configToMirrorConfig = null;
let customMirrorKey = "";
let customMirrorGroup = null;
let customMirrorLabels = null;
let customCategoryToMirrorGroup = null;
let customSegmentReflected = null;
let customSegmentAxis = null;
let customSegmentCoordinate = null;
let reflectedTargetCache = new Map();
let cachedAltitudeRange = null;
let cachedHasAltitude = null;
let sensorKinematicsCache = null;
let sensorMirrorMovementCache = null;
let sensorMirrorMovementKey = "";

let lastBaseAnalysis = null;
let lastAnalysis = null;
let lastAnalysisKey = "";
let lastCurtainKey = "";
let lastPanelKey = "";
let lastOccupancy = null;
let lastOccupancyKey = "";
let lastOccupancyPlan = null;
let lastOccupancyPlanKey = "";
let lastDirectionPlan = null;
let lastDirectionPlanKey = "";
let lastTransitionGeometry = null;
let lastPooledSource = null;
let lastPooledAnalysis = null;
let lastPooledPanelKey = "";
const analyticalProductCache = new Map();

function typedArray(dtype, buffer, offset, length) {
  const byteOffset = bodyOffset + offset;
  if (dtype === "<f4" || dtype === "=f4") return new Float32Array(buffer, byteOffset, length);
  if (dtype === "<f8" || dtype === "=f8") return new Float64Array(buffer, byteOffset, length);
  if (dtype === "<u4" || dtype === "=u4") return new Uint32Array(buffer, byteOffset, length);
  if (dtype === "<i4" || dtype === "=i4") return new Int32Array(buffer, byteOffset, length);
  if (dtype === "<u2" || dtype === "=u2") return new Uint16Array(buffer, byteOffset, length);
  if (dtype === "<i2" || dtype === "=i2") return new Int16Array(buffer, byteOffset, length);
  if (dtype === "|u1" || dtype === "|b1") return new Uint8Array(buffer, byteOffset, length);
  if (dtype === "|i1") return new Int8Array(buffer, byteOffset, length);
  throw new Error(`Unsupported native column dtype: ${dtype}`);
}

function unpack(headerValue, buffer) {
  const result = {};
  for (const [name, descriptor] of Object.entries(headerValue.arrays || {})) {
    result[name] = typedArray(descriptor.dtype, buffer, descriptor.offset, descriptor.length);
  }
  return result;
}

function wrapAngle(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function rowSeconds(row) {
  if (data?.rowDt) {
    const dt = data.rowDt[row];
    return Number.isFinite(dt) && dt >= 0 ? dt : 0;
  }
  return medianDt;
}

function computeSegmentBounds2D(colH, colV) {
  const ns = starts ? starts.length : 0;
  const minH = new Float32Array(ns);
  const maxH = new Float32Array(ns);
  const minV = new Float32Array(ns);
  const maxV = new Float32Array(ns);
  if (!colH || !colV || !starts || !ends) {
    minH.fill(Infinity); maxH.fill(-Infinity);
    minV.fill(Infinity); maxV.fill(-Infinity);
    return {minH, maxH, minV, maxV};
  }
  for (let seg = 0; seg < ns; seg += 1) {
    let loH = Infinity, hiH = -Infinity, loV = Infinity, hiV = -Infinity;
    const end = ends[seg];
    for (let row = starts[seg]; row < end; row += 1) {
      const h = colH[row], v = colV[row];
      if (h === h && h !== Infinity && h !== -Infinity) {
        if (h < loH) loH = h;
        if (h > hiH) hiH = h;
      }
      if (v === v && v !== Infinity && v !== -Infinity) {
        if (v < loV) loV = v;
        if (v > hiV) hiV = v;
      }
    }
    minH[seg] = loH; maxH[seg] = hiH;
    minV[seg] = loV; maxV[seg] = hiV;
  }
  return {minH, maxH, minV, maxV};
}

function getActiveSegmentBounds() {
  if (activeSegmentBounds && activeSegmentBounds.colH === activeX && activeSegmentBounds.colV === activeZ) {
    return activeSegmentBounds;
  }
  if (activeBoundsKey) {
    const cached = spaceBoundsCache.get(activeBoundsKey);
    if (cached && cached.colH === activeX && cached.colV === activeZ) {
      activeSegmentBounds = cached;
      return cached;
    }
    const built = {...computeSegmentBounds2D(activeX, activeZ), colH: activeX, colV: activeZ};
    spaceBoundsCache.set(activeBoundsKey, built);
    activeSegmentBounds = built;
    return built;
  }
  activeSegmentBounds = {...computeSegmentBounds2D(activeX, activeZ), colH: activeX, colV: activeZ};
  return activeSegmentBounds;
}

function initDataset(message) {
  analyticalProductCache.clear();
  spaceBoundsCache = new Map();
  activeBoundsKey = "arena:raw";
  activeSegmentBounds = null;
  reflectedTargetCache = new Map();
  autoMirrorFrameCache = null;
  autoMirrorFrameKey = "";
  cachedAltitudeRange = null;
  cachedHasAltitude = null;
  sensorKinematicsCache = null;
  sensorMirrorMovementCache = null;
  sensorMirrorMovementKey = "";
  currentFlight = null;
  baseFlight = null;
  overrideFlight = null;
  flightCache.clear();
  lastPooledSource = null; lastPooledAnalysis = null; lastPooledPanelKey = "";
  lastBaseAnalysis = null; lastAnalysis = null;
  lastAnalysisKey = ""; lastCurtainKey = ""; lastPanelKey = "";
  lastOccupancy = null; lastOccupancyKey = "";
  lastOccupancyPlan = null; lastOccupancyPlanKey = "";
  lastDirectionPlan = null; lastDirectionPlanKey = ""; lastTransitionGeometry = null;
  customMirrorKey = ""; customMirrorGroup = null; customMirrorLabels = null;
  customCategoryToMirrorGroup = null;
  customSegmentReflected = null; customSegmentAxis = null; customSegmentCoordinate = null;
  selectCoordinateFrame.custom = null;

  header = message.header;
  sourceBuffer = message.buffer;
  bodyOffset = message.bodyOffset || 0;
  data = message.columns || unpack(header, sourceBuffer);

  const segCol = data.segment;
  const n = segCol.length;
  let cap = Math.max(16, (header?.counts?.segments | 0) + 4);
  let startBuf = new Uint32Array(cap);
  let segCount = 0;
  if (n > 0) {
    startBuf[segCount++] = 0;
    let prevSeg = segCol[0];
    for (let i = 1; i < n; i += 1) {
      const s = segCol[i];
      if (s !== prevSeg) {
        if (segCount >= cap) {
          cap *= 2;
          const next = new Uint32Array(cap);
          next.set(startBuf);
          startBuf = next;
        }
        startBuf[segCount++] = i;
        prevSeg = s;
      }
    }
  }
  starts = startBuf.slice(0, segCount);
  ends = new Uint32Array(segCount);
  for (let i = 0; i + 1 < segCount; i += 1) ends[i] = starts[i + 1];
  if (segCount > 0) ends[segCount - 1] = n;

  activeCoordinateSpace = "arena";
  arenaX = data.x; arenaZ = data.z;
  activeX = data.x; activeZ = data.z;
  activeOrientation = data.orientation; activeMovement = data.movement;
  activeSegmentMovementR = data.segmentMovementR || null;
  mirrorFrameEnabled = false;

  // Map raw config code -> mirrorConfig code so unchecked treatments never produce n=0 ghost panels.
  const configCount = header?.categories?.config?.length || 0;
  if (configCount && data.segmentConfig && data.segmentMirrorConfig) {
    configToMirrorConfig = new Int32Array(configCount).fill(-1);
    for (let seg = 0; seg < segCount; seg += 1) {
      const rawCode = data.segmentConfig[seg];
      if (rawCode >= 0 && rawCode < configCount) configToMirrorConfig[rawCode] = data.segmentMirrorConfig[seg];
    }
  } else {
    configToMirrorConfig = null;
  }

  const maxSamples = 16384;
  const dtBuf = new Float64Array(maxSamples + 4);
  let dtCount = 0;
  const stride = Math.max(1, Math.floor(n / maxSamples));
  const timeCol = data.time, breakCol = data.breakBefore;
  for (let i = 1; i < n && dtCount < maxSamples; i += stride) {
    if (segCol[i] === segCol[i - 1] && !(breakCol && breakCol[i])) {
      const dt = timeCol[i] - timeCol[i - 1];
      if (dt > 0 && Number.isFinite(dt)) dtBuf[dtCount++] = dt;
    }
  }
  const dtSorted = dtBuf.subarray(0, dtCount);
  dtSorted.sort();
  medianDt = dtCount ? dtSorted[dtCount >> 1] : .01;
  const sourceRows = header.counts?.sourceRows ?? n;
  const retainedRows = header.counts?.retainedRows ?? n;
  postMessage({
    type: "ready",
    counts: header.counts,
    medianDt,
    hasExactRowDt: Boolean(data.rowDt),
    retentionRatio: sourceRows > 0 ? retainedRows / sourceRows : 1,
    telemetry: {
      hasAltitudeY: hasNontrivialAltitude(),
      hasSensorPos: Boolean(data.sensPosX && data.sensPosY),
      hasSteeringVar: Boolean(data.segmentSteeringVar),
      hasEmptyRigs: Boolean(data.segmentEmptyRig),
      ...(header.telemetry || {}),
      hasAltitudeY: hasNontrivialAltitude(),
    },
    suggestedUnits: header.suggestedUnits || null,
    live: Boolean(message.columns),
  });
}

function inRange(value, range) {
  if (!range) return true;
  return value >= range[0] && value <= range[1];
}

function setOrNull(values) {
  return Array.isArray(values) ? new Set(values.map(Number)) : null;
}

const CORE_CATEGORY_KEYS = ["config", "scene", "vr", "fly", "folder"];
const OPTIONAL_CATEGORY_SPECS = [
  ["sex", "segmentSex", "Sex"],
  ["comment", "segmentComment", "Session comments"],
  ["experimenter", "segmentExperimenter", "Experimenter"],
  ["stepName", "segmentStepName", "Step name"],
  ["loopIndex", "segmentLoopIndex", "Loop index"],
  ["swapSide", "segmentSwapSide", "Stimulus side"],
];

function categoryFieldsMap() {
  const map = {
    config: data?.segmentConfig,
    scene: data?.segmentScene,
    vr: data?.segmentVr,
    fly: data?.segmentFly,
    folder: data?.segmentFolder,
  };
  for (const [key, fieldName] of OPTIONAL_CATEGORY_SPECS) {
    if (data?.[fieldName] && header?.categories?.[key]?.length) {
      map[key] = data[fieldName];
    }
  }
  return map;
}

function hasNontrivialAltitude() {
  if (cachedHasAltitude !== null) return cachedHasAltitude;
  if (!data?.y || !data.y.length) {
    cachedHasAltitude = false;
    return false;
  }
  let lo = Infinity, hi = -Infinity;
  const yCol = data.y;
  for (let i = 0; i < yCol.length; i += 1) {
    const v = yCol[i];
    if (v === v && v !== Infinity && v !== -Infinity) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (hi - lo > 1e-4) {
        cachedHasAltitude = true;
        return true;
      }
    }
  }
  cachedHasAltitude = Number.isFinite(lo) && (hi - lo > 1e-4);
  return cachedHasAltitude;
}

function ensureSensorKinematics() {
  if (sensorKinematicsCache) return sensorKinematicsCache;
  const sx = data?.sensPosX, sy = data?.sensPosY;
  const n = sx ? sx.length : 0, ns = starts ? starts.length : 0;
  const movement = new Float32Array(n);
  movement.fill(NaN);
  const segmentMovementR = new Float32Array(ns);
  segmentMovementR.fill(NaN);
  if (!sx || !sy || !starts || !ends) {
    sensorKinematicsCache = {movement, segmentMovementR};
    return sensorKinematicsCache;
  }
  const breakCol = data.breakBefore;
  const radToDeg = 180 / Math.PI;
  for (let seg = 0; seg < ns; seg += 1) {
    const start = starts[seg], end = ends[seg];
    if (end - start < 2) continue;
    let sumSin = 0, sumCos = 0, valid = 0;
    for (let row = start + 1; row < end; row += 1) {
      if (breakCol && breakCol[row]) continue;
      const dx = sx[row] - sx[row - 1];
      const dy = sy[row] - sy[row - 1];
      if (!(dx === dx && dx !== Infinity && dx !== -Infinity
            && dy === dy && dy !== Infinity && dy !== -Infinity)) continue;
      const stepLen = Math.hypot(dx, dy);
      if (!(stepLen > 1e-9)) continue;
      const inv = 1 / stepLen;
      sumSin += dx * inv;
      sumCos += dy * inv;
      valid += 1;
      movement[row] = Math.atan2(dx, dy) * radToDeg;
    }
    if (valid > 0) {
      segmentMovementR[seg] = Math.min(1, Math.hypot(sumSin, sumCos) / valid);
    }
  }
  sensorKinematicsCache = {movement, segmentMovementR};
  return sensorKinematicsCache;
}

function resolveCoordinateSpace(state) {
  const requested = state?.coordinateSpace;
  if (requested === "sensor" && data?.sensPosX && data?.sensPosY) return "sensor";
  if (requested === "altitude" && data?.z && hasNontrivialAltitude()) return "altitude";
  return "arena";
}

function altitudeColorRange() {
  if (header?.ranges?.altitude) return header.ranges.altitude;
  if (header?.ranges?.y) return header.ranges.y;
  if (cachedAltitudeRange) return cachedAltitudeRange;
  if (!data?.y) {
    cachedAltitudeRange = [0, 1];
    return cachedAltitudeRange;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < data.y.length; i += 1) {
    const v = data.y[i];
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  cachedAltitudeRange = Number.isFinite(lo) ? (hi > lo ? [lo, hi] : [lo, lo + 1]) : [0, 1];
  return cachedAltitudeRange;
}

function tortuosityColorRange() {
  return header?.ranges?.tortuosity || DEFAULT_TORTUOSITY_RANGE;
}

function selectedMirrorCategories(state, labels) {
  const rawSelected = state.filters?.[state.groupBy];
  if (!Array.isArray(rawSelected)) return labels.map((_, index) => index);
  if (!rawSelected.length) return [];
  const mapped = [];
  const seen = new Set();
  for (const raw of rawSelected) {
    const code = Number(raw);
    if (!Number.isInteger(code) || code < 0) continue;
    let mirrorCode = -1;
    if (customCategoryToMirrorGroup && code < customCategoryToMirrorGroup.length) {
      mirrorCode = customCategoryToMirrorGroup[code];
    } else if (state.groupBy === "config" && configToMirrorConfig && code < configToMirrorConfig.length) {
      mirrorCode = configToMirrorConfig[code];
    }
    if (mirrorCode >= 0 && mirrorCode < labels.length && !seen.has(mirrorCode)) {
      seen.add(mirrorCode);
      mapped.push(mirrorCode);
    }
  }
  return mapped;
}

function stablePanelKeys(state, labels, visibleCategories) {
  let candidates;
  if (state.mirrorPool) {
    candidates = selectedMirrorCategories(state, labels);
  } else {
    const selected = state.filters?.[state.groupBy];
    candidates = Array.isArray(selected)
      ? (selected.length ? selected.map(Number) : [])
      : labels.map((_, index) => index);
  }
  let activeRigCategories = null;
  if (effectiveExcludeEmptyRigs(state) && data?.segmentEmptyRig) {
    const field = groupField(state, categoryFieldsMap());
    if (field) {
      activeRigCategories = new Set();
      for (let seg = 0; seg < starts.length; seg += 1) {
        if (!data.segmentEmptyRig[seg]) activeRigCategories.add(field[seg]);
      }
    }
  }
  const valid = candidates.filter(category => Number.isInteger(category)
    && category >= 0 && category < labels.length
    && (!activeRigCategories || activeRigCategories.has(category)));
  const orderKey = state.mirrorPool
    ? (state.groupBy === "config" ? "mirrorConfig" : `mirror:${state.groupBy}`)
    : state.groupBy;
  const requested = (state.panelOrders?.[orderKey] || []).map(Number);
  const ordered = requested.filter(category => valid.includes(category));
  for (const category of valid) if (!ordered.includes(category)) ordered.push(category);
  // Preserve a category that is actually visible in the filtered data even if
  // an older URL or recipe omitted a newly added code.
  for (const category of visibleCategories) if (!ordered.includes(category)) ordered.push(category);
  return ordered;
}

function flightThreshold(state) {
  const raw = state?.flightVarianceThreshold;
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
  const threshold = Number(raw);
  return Number.isFinite(threshold) && threshold >= 0 ? Math.fround(threshold) : null;
}

function flightGapFillMs(state) {
  const v = Number(state?.flightGapFillMs);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function flightMinBoutMs(state) {
  const v = Number(state?.flightMinBoutMs);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function flightSampleMode(state) {
  const mode = state?.flightSampleMode;
  return mode === "mask" || mode === "full" ? mode : "dim";
}

function nonNegativeIntOrNull(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
}

function minimumFlight(state) {
  const percent = state?.minimumFlightPercent;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : DEFAULT_MINIMUM_FLIGHT;
}

function effectiveExcludeEmptyRigs(state) {
  if (!data?.segmentEmptyRig) return false;
  return state?.excludeEmptyRigs !== false;
}

function ensureFlightRleScratch(length) {
  if (length > flightRleCap) {
    flightRleCap = Math.max(length, 4096);
    flightRleStatus = new Uint8Array(flightRleCap);
    flightRleStart = new Uint32Array(flightRleCap);
    flightRleEnd = new Uint32Array(flightRleCap);
  }
}

function fallbackTimeSampleDt(timeCol, row, start, end) {
  const len = end - start;
  if (len < 2) return 0;
  if (!timeCol) return medianDt;
  if (row === start) return Math.max(0, .5 * (timeCol[start + 1] - timeCol[start]));
  if (row === end - 1) return Math.max(0, .5 * (timeCol[end - 1] - timeCol[end - 2]));
  return Math.max(0, .5 * (timeCol[row + 1] - timeCol[row - 1]));
}

function scanSegmentRunsWords(status, statusWords, start, end, rleS, rleA, rleB) {
  let k = 0, row = start;
  while (row < end) {
    const s0 = status[row];
    const runStart = row;
    row += 1;
    if (end - row >= 4) {
      while (row < end && (row & 3) !== 0 && status[row] === s0) row += 1;
      if ((row & 3) === 0 && row + 4 <= end) {
        const wTarget = (s0 * 0x01010101) >>> 0;
        let w = row >>> 2;
        const wEnd = end >>> 2;
        while (w + 4 <= wEnd
            && statusWords[w] === wTarget
            && statusWords[w + 1] === wTarget
            && statusWords[w + 2] === wTarget
            && statusWords[w + 3] === wTarget) {
          w += 4;
        }
        while (w < wEnd && statusWords[w] === wTarget) w += 1;
        row = w << 2;
      }
    }
    while (row < end && status[row] === s0) row += 1;
    rleS[k] = s0; rleA[k] = runStart; rleB[k] = row; k += 1;
  }
  return k;
}

function spanDurationSeconds(dtCol, timeCol, from, to, segStart, segEnd) {
  let sum = 0;
  if (dtCol) {
    for (let r = from; r < to; r += 1) {
      const d = dtCol[r];
      if (d > 0) sum += d;
    }
    return sum;
  }
  for (let r = from; r < to; r += 1) {
    sum += fallbackTimeSampleDt(timeCol, r, segStart, segEnd);
  }
  return sum;
}

function cleanFlightMorphologyPass(
  ns, status, statusWords, useThreshold, threshold, varianceCol,
  hasExactRowDt, dtCol, timeCol, segDurCol, startsCol, endsCol,
  gapFillSec, minBoutSec, fractions, trialBouts, trialStops, trialNonFlyingBouts,
) {
  const mathMin = Math.min, mathMax = Math.max, mathAbs = Math.abs;
  const nanVal = 0 / 0, infVal = 1 / 0;
  const hasTime = timeCol !== null;
  const scanWordsFn = scanSegmentRunsWords;
  const spanDtFn = spanDurationSeconds;
  const ensureRleFn = ensureFlightRleScratch;
  ensureRleFn(4096);
  let cap = flightRleCap;
  let rleS = flightRleStatus, rleA = flightRleStart, rleB = flightRleEnd;

  for (let seg = 0; seg < ns; seg += 1) {
    const start = startsCol[seg], end = endsCol[seg], len = end - start;
    if (len <= 0) continue;
    if (len > cap) {
      ensureRleFn(len);
      cap = flightRleCap;
      rleS = flightRleStatus; rleA = flightRleStart; rleB = flightRleEnd;
    }

    let k = 0;
    if (useThreshold) {
      let curS = 0, curStart = start;
      const v0 = varianceCol[start];
      if (v0 === v0 && v0 !== infVal && v0 !== -infVal) {
        curS = v0 > threshold ? 2 : 1;
        status[start] = curS;
      }
      for (let row = start + 1; row < end; row += 1) {
        const v = varianceCol[row];
        let s = 0;
        if (v === v && v !== infVal && v !== -infVal) {
          s = v > threshold ? 2 : 1;
          status[row] = s;
        }
        if (s !== curS) {
          rleS[k] = curS; rleA[k] = curStart; rleB[k] = row; k += 1;
          curS = s; curStart = row;
        }
      }
      rleS[k] = curS; rleA[k] = curStart; rleB[k] = end; k += 1;
    } else if (statusWords) {
      k = scanWordsFn(status, statusWords, start, end, rleS, rleA, rleB);
    } else {
      let curS = status[start], curStart = start;
      for (let row = start + 1; row < end; row += 1) {
        const s = status[row];
        if (s !== curS) {
          rleS[k] = curS; rleA[k] = curStart; rleB[k] = row; k += 1;
          curS = s; curStart = row;
        }
      }
      rleS[k] = curS; rleA[k] = curStart; rleB[k] = end; k += 1;
    }

    // Step 1 — Morphological Closing (dilate -> erode): bridge internal status === 1 gaps < gapFillSec
    if (gapFillSec > 0 && k >= 3) {
      let closedAny = false;
      for (let idx = 1; idx < k - 1; idx += 1) {
        if (rleS[idx] === 1 && rleS[idx - 1] === 2 && rleS[idx + 1] === 2) {
          const gapDur = spanDtFn(dtCol, timeCol, rleA[idx], rleB[idx], start, end);
          if (gapDur < gapFillSec - 1e-7) {
            rleS[idx] = 2;
            const fillEnd = rleB[idx];
            for (let r = rleA[idx]; r < fillEnd; r += 1) status[r] = 2;
            closedAny = true;
          }
        }
      }
      if (closedAny) {
        let m = 0;
        for (let idx = 0; idx < k; idx += 1) {
          if (m > 0 && rleS[idx] === rleS[m - 1]) {
            rleB[m - 1] = rleB[idx];
          } else {
            rleS[m] = rleS[idx]; rleA[m] = rleA[idx]; rleB[m] = rleB[idx];
            m += 1;
          }
        }
        k = m;
      }
    }

    const rawDur = segDurCol ? segDurCol[seg] : nanVal;
    const hasTimeSpan = hasTime && len >= 2;
    const timeSpan = hasTimeSpan ? mathMax(0, timeCol[end - 1] - timeCol[start]) : nanVal;
    const segDur = (rawDur > 0 && rawDur !== infVal)
      ? rawDur
      : (hasTimeSpan && timeSpan === timeSpan ? timeSpan : spanDtFn(dtCol, timeCol, start, end, start, end));

    // Step 2 — Morphological Opening (erode -> dilate): remove ultra-short status === 2 bouts < minBoutSec
    // when segmentDuration >= minBoutSec, while keeping 100%-flying trials 100% intact.
    if (minBoutSec > 0 && k >= 2 && segDur >= minBoutSec - 1e-7) {
      let hasNonFlying = false;
      for (let idx = 0; idx < k; idx += 1) {
        if (rleS[idx] === 1) { hasNonFlying = true; break; }
      }
      if (hasNonFlying) {
        let openedAny = false;
        for (let idx = 0; idx < k; idx += 1) {
          if (rleS[idx] === 2) {
            const boutDur = spanDtFn(dtCol, timeCol, rleA[idx], rleB[idx], start, end);
            if (boutDur < minBoutSec - 1e-7) {
              rleS[idx] = 1;
              const fillEnd = rleB[idx];
              for (let r = rleA[idx]; r < fillEnd; r += 1) status[r] = 1;
              openedAny = true;
            }
          }
        }
        if (openedAny) {
          let m = 0;
          for (let idx = 0; idx < k; idx += 1) {
            if (m > 0 && rleS[idx] === rleS[m - 1]) {
              rleB[m - 1] = rleB[idx];
            } else {
              rleS[m] = rleS[idx]; rleA[m] = rleA[idx]; rleB[m] = rleB[idx];
              m += 1;
            }
          }
          k = m;
        }
      }
    }

    const rowDtMatchesSegDur = hasExactRowDt && hasTimeSpan && timeSpan === timeSpan
      && mathAbs(segDur - timeSpan) <= 1e-4 * mathMax(1, segDur);

    if (k === 1) {
      const s0 = rleS[0];
      if (s0 === 2) {
        trialBouts[seg] = 1;
        if (segDur > 0) {
          fractions[seg] = rowDtMatchesSegDur
            ? 1
            : mathMin(1, spanDtFn(dtCol, timeCol, start, end, start, end) / mathMax(1e-9, segDur));
        }
      } else if (s0 === 1) {
        trialNonFlyingBouts[seg] = 1;
        if (segDur > 0) fractions[seg] = 0;
      }
    } else {
      let bouts = 0, stops = 0, nonFlyingBouts = 0;
      let flyingRows = 0, measuredRows = 0;
      for (let idx = 0; idx < k; idx += 1) {
        const s = rleS[idx];
        const runLen = rleB[idx] - rleA[idx];
        if (s === 2) {
          bouts += 1;
          flyingRows += runLen;
          measuredRows += runLen;
        } else if (s === 1) {
          nonFlyingBouts += 1;
          measuredRows += runLen;
          if (idx > 0 && rleS[idx - 1] === 2) stops += 1;
        }
      }
      trialBouts[seg] = bouts > 65535 ? 65535 : bouts;
      trialStops[seg] = stops > 65535 ? 65535 : stops;
      trialNonFlyingBouts[seg] = nonFlyingBouts > 65535 ? 65535 : nonFlyingBouts;
      if (measuredRows > 0 && segDur > 0) {
        let flyingSec = 0;
        if (rowDtMatchesSegDur && flyingRows > (len - flyingRows)) {
          let nonFlyingSec = 0;
          for (let idx = 0; idx < k; idx += 1) {
            if (rleS[idx] !== 2) nonFlyingSec += spanDtFn(dtCol, timeCol, rleA[idx], rleB[idx], start, end);
          }
          flyingSec = mathMax(0, segDur - nonFlyingSec);
        } else {
          for (let idx = 0; idx < k; idx += 1) {
            if (rleS[idx] === 2) flyingSec += spanDtFn(dtCol, timeCol, rleA[idx], rleB[idx], start, end);
          }
        }
        fractions[seg] = mathMin(1, flyingSec / mathMax(1e-9, segDur));
      }
    }
  }
}

function resolveSegmentDurationSeconds(seg, start, end, dtSum) {
  const rawDur = data?.segmentDuration?.[seg];
  if (rawDur > 0 && Number.isFinite(rawDur)) return rawDur;
  if (data?.time && end - start >= 2) return Math.max(0, data.time[end - 1] - data.time[start]);
  return dtSum;
}

function buildRunMotivationArrays(trialBouts, trialStops) {
  const ns = trialBouts.length;
  const runStops = new Uint32Array(ns);
  const runTotalBouts = new Uint32Array(ns);
  const runStoppedTrials = new Uint16Array(ns);
  if (!ns) return {runStops, runTotalBouts, runStoppedTrials};

  const animalCol = data?.segmentAnimal;
  if (animalCol && animalCol.length === ns) {
    let maxCode = 0;
    for (let seg = 0; seg < ns; seg += 1) {
      if (animalCol[seg] > maxCode) maxCode = animalCol[seg];
    }
    const cap = maxCode + 1;
    const sumStops = new Uint32Array(cap);
    const sumBouts = new Uint32Array(cap);
    const sumStopped = new Uint32Array(cap);
    for (let seg = 0; seg < ns; seg += 1) {
      const a = animalCol[seg];
      const stops = trialStops[seg];
      const bouts = trialBouts[seg];
      sumStops[a] += stops;
      sumBouts[a] += bouts;
      if (stops > 0 || bouts === 0) sumStopped[a] += 1;
    }
    for (let seg = 0; seg < ns; seg += 1) {
      const a = animalCol[seg];
      runStops[seg] = sumStops[a];
      runTotalBouts[seg] = sumBouts[a];
      const st = sumStopped[a];
      runStoppedTrials[seg] = st > 65535 ? 65535 : st;
    }
    return {runStops, runTotalBouts, runStoppedTrials};
  }

  const byKey = new Map();
  const keys = new Array(ns);
  for (let seg = 0; seg < ns; seg += 1) {
    const key = data?.segmentFly && data?.segmentVr
      ? `${data.segmentFly[seg]}@${data.segmentVr[seg]}` : "0";
    keys[seg] = key;
    let agg = byKey.get(key);
    if (!agg) { agg = {stops: 0, bouts: 0, stopped: 0}; byKey.set(key, agg); }
    agg.stops += trialStops[seg];
    agg.bouts += trialBouts[seg];
    if (trialStops[seg] > 0 || trialBouts[seg] === 0) agg.stopped += 1;
  }
  for (let seg = 0; seg < ns; seg += 1) {
    const agg = byKey.get(keys[seg]);
    runStops[seg] = agg.stops;
    runTotalBouts[seg] = agg.bouts;
    runStoppedTrials[seg] = agg.stopped > 65535 ? 65535 : agg.stopped;
  }
  return {runStops, runTotalBouts, runStoppedTrials};
}

function selectFlight(state) {
  if (!data?.flightStatus || !starts || !ends) return null;
  const rawThreshold = flightThreshold(state);
  const threshold = rawThreshold !== null && data.flightVariance ? rawThreshold : null;
  const gapFillMs = flightGapFillMs(state);
  const minBoutMs = flightMinBoutMs(state);
  const cacheKey = `${threshold}|${gapFillMs}|${minBoutMs}`;
  const cached = flightCache.get(cacheKey);
  if (cached) return cached;

  const ns = starts.length;
  const n = data.flightStatus.length;
  const trialBouts = new Uint16Array(ns);
  const trialStops = new Uint16Array(ns);
  const trialNonFlyingBouts = new Uint16Array(ns);
  let status;
  let fractions;

  if (threshold === null && gapFillMs === 0 && minBoutMs === 0) {
    status = data.flightStatus;
    const hasSaved = Boolean(data.segmentFlightFraction && data.segmentFlightFraction.length === ns);
    fractions = hasSaved ? data.segmentFlightFraction : new Float64Array(ns).fill(NaN);
    const dtCol = hasSaved ? null : (data.rowDt || data.flightVarianceSeconds || null);
    const timeCol = data.time || null;
    for (let seg = 0; seg < ns; seg += 1) {
      const start = starts[seg], end = ends[seg];
      let bouts = 0, stops = 0, nonFlyingBouts = 0, prev = 0;
      if (hasSaved) {
        for (let row = start; row < end; row += 1) {
          const s = status[row];
          if (s === 2) {
            if (prev !== 2) bouts += 1;
          } else if (s === 1) {
            if (prev !== 1) nonFlyingBouts += 1;
            if (prev === 2) stops += 1;
          }
          prev = s;
        }
      } else {
        let flying = 0, measured = 0, dtSum = 0;
        for (let row = start; row < end; row += 1) {
          const s = status[row];
          const d = dtCol ? (dtCol[row] > 0 ? dtCol[row] : 0) : fallbackTimeSampleDt(timeCol, row, start, end);
          dtSum += d;
          if (s === 2) {
            if (prev !== 2) bouts += 1;
            flying += d;
            measured += d;
          } else if (s === 1) {
            if (prev !== 1) nonFlyingBouts += 1;
            if (prev === 2) stops += 1;
            measured += d;
          }
          prev = s;
        }
        const segDur = resolveSegmentDurationSeconds(seg, start, end, dtSum);
        if (measured > 0 && segDur > 0) {
          fractions[seg] = Math.min(1, flying / Math.max(1e-9, segDur));
        }
      }
      trialBouts[seg] = bouts > 65535 ? 65535 : bouts;
      trialStops[seg] = stops > 65535 ? 65535 : stops;
      trialNonFlyingBouts[seg] = nonFlyingBouts > 65535 ? 65535 : nonFlyingBouts;
    }
  } else if (gapFillMs === 0 && minBoutMs === 0) {
    status = new Uint8Array(n);
    fractions = new Float64Array(ns).fill(NaN);
    const varianceCol = data.flightVariance;
    const secCol = data.flightVarianceSeconds || data.rowDt || null;
    const timeCol = data.time || null;
    for (let seg = 0; seg < ns; seg += 1) {
      const start = starts[seg], end = ends[seg];
      let bouts = 0, stops = 0, nonFlyingBouts = 0, prev = 0;
      let measured = 0, flying = 0, dtSum = 0;
      for (let row = start; row < end; row += 1) {
        const v = varianceCol[row];
        let s = 0;
        if (v === v && v !== Infinity && v !== -Infinity) {
          const seconds = secCol
            ? (secCol[row] > 0 ? secCol[row] : 0)
            : fallbackTimeSampleDt(timeCol, row, start, end);
          measured += seconds;
          dtSum += seconds;
          if (v > threshold) {
            s = 2;
            flying += seconds;
            if (prev !== 2) bouts += 1;
          } else {
            s = 1;
            if (prev !== 1) nonFlyingBouts += 1;
            if (prev === 2) stops += 1;
          }
          status[row] = s;
        }
        prev = s;
      }
      trialBouts[seg] = bouts > 65535 ? 65535 : bouts;
      trialStops[seg] = stops > 65535 ? 65535 : stops;
      trialNonFlyingBouts[seg] = nonFlyingBouts > 65535 ? 65535 : nonFlyingBouts;
      const segDur = resolveSegmentDurationSeconds(seg, start, end, dtSum);
      if (measured > 0 && segDur > 0) {
        fractions[seg] = Math.min(1, flying / Math.max(1e-9, segDur));
      }
    }
  } else {
    const gapFillSec = gapFillMs / 1000;
    const minBoutSec = minBoutMs / 1000;
    const useThreshold = threshold !== null;
    status = useThreshold ? new Uint8Array(n) : data.flightStatus.slice();
    const statusWords = !useThreshold && (status.byteOffset & 3) === 0 && n >= 4
      ? new Uint32Array(status.buffer, status.byteOffset, n >>> 2)
      : null;
    fractions = new Float64Array(ns).fill(NaN);
    cleanFlightMorphologyPass(
      ns, status, statusWords, useThreshold, threshold, data.flightVariance,
      Boolean(data.rowDt), data.rowDt || data.flightVarianceSeconds || null,
      data.time || null, data.segmentDuration || null, starts, ends,
      gapFillSec, minBoutSec, fractions, trialBouts, trialStops, trialNonFlyingBouts,
    );
  }

  const {runStops, runTotalBouts, runStoppedTrials} = buildRunMotivationArrays(trialBouts, trialStops);
  const built = {
    threshold,
    gapFillMs,
    minBoutMs,
    status,
    fractions,
    trialBouts,
    trialStops,
    trialNonFlyingBouts,
    runStops,
    runTotalBouts,
    runStoppedTrials,
  };
  if (flightCache.size >= 16) {
    flightCache.delete(flightCache.keys().next().value);
  }
  flightCache.set(cacheKey, built);
  if (threshold === null && gapFillMs === 0 && minBoutMs === 0) baseFlight = built;
  else overrideFlight = built;
  return built;
}

function analysisKey(state) {
  const space = resolveCoordinateSpace(state);
  const minSteer = Number(state?.minSteeringVar) || 0;
  const solo = state?.soloSegment != null && state?.soloSegment !== "" && Number.isInteger(Number(state.soloSegment)) && Number(state.soloSegment) >= 0
    ? Number(state.soloSegment) : null;
  const excluded = Array.isArray(state?.excludedSegments) && state.excludedSegments.length
    ? state.excludedSegments.map(Number).filter(Number.isInteger).sort((a, b) => a - b) : null;
  const hasFlight = Boolean(data?.flightStatus);
  const gapFillMs = hasFlight ? flightGapFillMs(state) : 0;
  const minBoutMs = hasFlight ? flightMinBoutMs(state) : 0;
  if (hasFlight) currentFlight = selectFlight(state);
  return JSON.stringify({
    coordinateSpace: space,
    filters: state.filters, ranges: state.ranges,
    angleSource: state.angleSource,
    mirrorPool: !!state.mirrorPool,
    mirrorGroup: state.mirrorPool ? state.groupBy : null,
    mirrorAxis: state.mirrorPool ? (state.mirrorAxis === "z" ? "z" : "x") : null,
    mirrorCoordinate: state.mirrorPool ? (Number(state.mirrorCoordinate) || 0) : null,
    mirrorRules: state.mirrorPool ? state.mirrorRules : null,
    jumpThreshold: state.jumpThreshold, jumpBufferMs: state.jumpBufferMs,
    minDisplacement: state.minDisplacement, edgeTrim: state.edgeTrim,
    roiReach: state.roiReach, roiEntered: state.roiEntered, roiTrim: state.roiTrim,
    excludeEmptyRigs: effectiveExcludeEmptyRigs(state),
    minSteeringVar: data?.segmentSteeringVar && minSteer > 0 ? minSteer : 0,
    soloSegment: solo,
    excludedSegments: excluded,
    flight: hasFlight ? [
      Boolean(state.flightOnly),
      minimumFlight(state),
      flightThreshold(state),
      gapFillMs,
      minBoutMs,
      nonNegativeIntOrNull(state.maxTrialFlightStops),
      nonNegativeIntOrNull(state.maxRunFlightStops),
      nonNegativeIntOrNull(state.maxBoutStops),
      nonNegativeIntOrNull(state.maxRunStoppedTrials),
      flightSampleMode(state),
    ] : null,
  });
}

function curtainKey(state) {
  return JSON.stringify({enabled: state.ringEnabled, match: state.ringMatch, rings: state.rings});
}

function panelKey(state) {
  return JSON.stringify({
    groupBy: state.groupBy, mirrorPool: !!state.mirrorPool, mirrorRules: state.mirrorRules,
    labels: state.labels, panelOrders: state.panelOrders,
    excludeEmptyRigs: effectiveExcludeEmptyRigs(state),
    selected: state.mirrorPool ? (state.filters?.[state.groupBy] ?? null) : null,
  });
}

function reflectSingleTarget(target, axis, coordinate) {
  const tx = Number(target.x), tz = Number(target.z);
  if (axis === "z") {
    const nx = tx, nz = 2 * coordinate - tz;
    const nr = Math.hypot(nx, nz);
    const nangle = (Math.abs(nx) < 1e-12 && Math.abs(nz) < 1e-12)
      ? wrapAngle(180 - Number(target.angle || 0))
      : Math.atan2(nx, nz) * 180 / Math.PI;
    return {...target, x: nx, z: nz, r: nr, angle: nangle};
  }
  const nx = 2 * coordinate - tx, nz = tz;
  const nr = Math.hypot(nx, nz);
  const nangle = (Math.abs(nx) < 1e-12 && Math.abs(nz) < 1e-12)
    ? wrapAngle(-Number(target.angle || 0))
    : Math.atan2(nx, nz) * 180 / Math.PI;
  const side = target.side === "left" ? "right"
    : (target.side === "right" ? "left"
      : (nx < -1e-6 ? "left" : (nx > 1e-6 ? "right" : target.side)));
  return {...target, x: nx, z: nz, r: nr, angle: nangle, side};
}

function rawTargetsForSegment(seg) {
  const config = header?.categories?.config?.[data?.segmentConfig?.[seg]];
  if (config == null) return {lookupKey: "", targets: []};
  if (header?.roisByFolderConfig && data?.segmentFolder) {
    const folder = header.categories?.folder?.[data.segmentFolder[seg]];
    if (folder != null) {
      const compound = `${folder}::${config}`;
      if (Object.prototype.hasOwnProperty.call(header.roisByFolderConfig, compound)) {
        return {lookupKey: compound, targets: header.roisByFolderConfig[compound] || []};
      }
    }
  }
  return {lookupKey: config, targets: header?.rois?.[config] || []};
}

function targetsForSegment(seg) {
  const {lookupKey, targets} = rawTargetsForSegment(seg);
  if (!targets.length || !mirrorFrameEnabled) return targets;

  let axis = null, coordinate = 0;
  if (customSegmentReflected) {
    if (!customSegmentReflected[seg]) return targets;
    axis = customSegmentAxis[seg] === 1 ? "z" : "x";
    coordinate = customSegmentCoordinate[seg];
  } else if (data?.segmentMirrorSign?.[seg] < 0) {
    axis = selectCoordinateFrame.autoAxis || "x";
    coordinate = selectCoordinateFrame.autoCoordinate || 0;
  } else {
    return targets;
  }

  const cacheKey = `${lookupKey}|${axis}|${coordinate}`;
  let reflected = reflectedTargetCache.get(cacheKey);
  if (!reflected) {
    reflected = targets.map(target => reflectSingleTarget(target, axis, coordinate));
    reflectedTargetCache.set(cacheKey, reflected);
  }
  return reflected;
}

function ensureAutoMirrorArenaFrame(axis, coordinate) {
  const key = `${axis}|${coordinate}`;
  if (autoMirrorFrameCache && autoMirrorFrameKey === key) return autoMirrorFrameCache;
  const n = data.x.length;
  const x = axis === "x" ? new Float32Array(n) : data.x;
  const z = axis === "z" ? new Float32Array(n) : data.z;
  const orientation = new Float32Array(n);
  const movement = new Float32Array(n);
  const signs = data.segmentMirrorSign;
  const segCol = data.segment;
  for (let row = 0; row < n; row += 1) {
    const reflected = signs?.[segCol[row]] < 0;
    if (axis === "z") {
      z[row] = reflected ? 2 * coordinate - data.z[row] : data.z[row];
      orientation[row] = reflected ? wrapAngle(180 - data.orientation[row]) : data.orientation[row];
      movement[row] = reflected ? wrapAngle(180 - data.movement[row]) : data.movement[row];
    } else {
      x[row] = reflected ? 2 * coordinate - data.x[row] : data.x[row];
      orientation[row] = reflected ? wrapAngle(-data.orientation[row]) : data.orientation[row];
      movement[row] = reflected ? wrapAngle(-data.movement[row]) : data.movement[row];
    }
  }
  autoMirrorFrameCache = {x, z, orientation, movement};
  autoMirrorFrameKey = key;
  return autoMirrorFrameCache;
}

function applyActiveSpaceOverlay(baseMirrorTag) {
  if (activeCoordinateSpace === "sensor" && data?.sensPosX && data?.sensPosY) {
    activeX = data.sensPosX;
    activeZ = data.sensPosY;
    const sensorKin = ensureSensorKinematics();
    activeSegmentMovementR = sensorKin.segmentMovementR;
    if (!mirrorFrameEnabled) {
      activeMovement = sensorKin.movement;
    } else {
      const mKey = `sensor:${baseMirrorTag}`;
      if (!sensorMirrorMovementCache || sensorMirrorMovementKey !== mKey) {
        const rawM = sensorKin.movement;
        const n = rawM.length;
        const mirroredM = new Float32Array(n);
        const segCol = data.segment;
        if (customSegmentReflected) {
          for (let row = 0; row < n; row += 1) {
            const seg = segCol[row];
            if (customSegmentReflected[seg] === 1) {
              mirroredM[row] = wrapAngle(customSegmentAxis[seg] === 1 ? 180 - rawM[row] : -rawM[row]);
            } else {
              mirroredM[row] = rawM[row];
            }
          }
        } else {
          const signs = data.segmentMirrorSign;
          const zAxis = (selectCoordinateFrame.autoAxis || "x") === "z";
          for (let row = 0; row < n; row += 1) {
            const reflected = signs?.[segCol[row]] < 0;
            mirroredM[row] = reflected ? wrapAngle(zAxis ? 180 - rawM[row] : -rawM[row]) : rawM[row];
          }
        }
        sensorMirrorMovementCache = mirroredM;
        sensorMirrorMovementKey = mKey;
      }
      activeMovement = sensorMirrorMovementCache;
    }
    activeBoundsKey = "sensor:raw";
  } else if (activeCoordinateSpace === "altitude" && data?.y) {
    activeX = arenaZ;
    activeZ = data.y;
    activeSegmentMovementR = data?.segmentMovementR || null;
    activeBoundsKey = `altitude:${baseMirrorTag}`;
  } else {
    activeSegmentMovementR = data?.segmentMovementR || null;
    activeBoundsKey = `arena:${baseMirrorTag}`;
  }
  activeSegmentBounds = null;
}

function selectCoordinateFrame(state) {
  activeCoordinateSpace = resolveCoordinateSpace(state);
  const fields = categoryFieldsMap();
  const groupKey = state.groupBy || "config";
  const rules = state.mirrorPool && Array.isArray(state.mirrorRules)
    ? state.mirrorRules.filter(rule => Number.isInteger(Number(rule.reference))
      && Number.isInteger(Number(rule.reflected)) && Number(rule.reference) !== Number(rule.reflected)
      && (rule.groupBy || "config") === groupKey) : [];
  const automaticConfigFrame = groupKey === "config" && !!data?.segmentMirrorConfig;
  mirrorFrameEnabled = !!state.mirrorPool && (rules.length > 0 || automaticConfigFrame);

  if (rules.length) {
    const categoryField = fields[groupKey] || data.segmentConfig;
    const rawNames = header.categories[groupKey] || header.categories.config;
    const names = state.labels?.[groupKey]
      || header.displayCategories?.[groupKey] || rawNames;
    const key = JSON.stringify({groupBy: groupKey, rules, labels: names});
    if (key !== customMirrorKey || !customMirrorGroup) {
      const ns = starts.length, n = data.x.length;
      customMirrorGroup = new Int32Array(ns); customMirrorGroup.fill(-1);
      customSegmentReflected = new Uint8Array(ns);
      customSegmentAxis = new Uint8Array(ns);
      customSegmentCoordinate = new Float32Array(ns);
      customCategoryToMirrorGroup = new Int32Array(rawNames.length).fill(-1);
      const categoryGroup = new Map(), reflectedByCategory = new Map();
      customMirrorLabels = [];
      rules.forEach((rule, group) => {
        const reference = Number(rule.reference), reflected = Number(rule.reflected);
        const axis = (rule.axis || state.mirrorAxis) === "z" ? "z" : "x";
        const coordinate = Number(rule.coordinate ?? state.mirrorCoordinate) || 0;
        categoryGroup.set(reference, group); categoryGroup.set(reflected, group);
        reflectedByCategory.set(reflected, {axis, coordinate});
        customMirrorLabels[group] = rule.label || `${names[reference] ?? rawNames[reference]} ↔ ${names[reflected] ?? rawNames[reflected]}`;
      });
      let nextGroup = rules.length;
      for (let category = 0; category < rawNames.length; category += 1) {
        if (!categoryGroup.has(category)) {
          categoryGroup.set(category, nextGroup++);
          customMirrorLabels.push(names[category] ?? rawNames[category]);
        }
        customCategoryToMirrorGroup[category] = categoryGroup.get(category);
      }
      for (let seg = 0; seg < ns; seg += 1) {
        const category = categoryField[seg], transform = reflectedByCategory.get(category);
        customMirrorGroup[seg] = categoryGroup.get(category);
        if (transform) {
          customSegmentReflected[seg] = 1;
          customSegmentAxis[seg] = transform.axis === "z" ? 1 : 0;
          customSegmentCoordinate[seg] = transform.coordinate;
        }
      }
      const x = new Float32Array(n), z = new Float32Array(n);
      const orientation = new Float32Array(n), movement = new Float32Array(n);
      for (let row = 0; row < n; row += 1) {
        const seg = data.segment[row], reflected = customSegmentReflected[seg] === 1;
        const axis = customSegmentAxis[seg], coordinate = customSegmentCoordinate[seg];
        x[row] = reflected && axis === 0 ? 2 * coordinate - data.x[row] : data.x[row];
        z[row] = reflected && axis === 1 ? 2 * coordinate - data.z[row] : data.z[row];
        orientation[row] = reflected ? wrapAngle(axis === 1 ? 180 - data.orientation[row] : -data.orientation[row]) : data.orientation[row];
        movement[row] = reflected ? wrapAngle(axis === 1 ? 180 - data.movement[row] : -data.movement[row]) : data.movement[row];
      }
      selectCoordinateFrame.custom = {x, z, orientation, movement};
      customMirrorKey = key;
    }
    const custom = selectCoordinateFrame.custom;
    arenaX = custom.x; arenaZ = custom.z;
    activeX = custom.x; activeZ = custom.z;
    activeOrientation = custom.orientation; activeMovement = custom.movement;
    applyActiveSpaceOverlay(`custom:${customMirrorKey}`);
    return;
  }

  customMirrorGroup = null; customMirrorLabels = null;
  customCategoryToMirrorGroup = null; customSegmentReflected = null;
  if (mirrorFrameEnabled) {
    const autoAxis = state.mirrorAxis === "z" ? "z" : "x";
    const autoCoordinate = Number(state.mirrorCoordinate) || 0;
    selectCoordinateFrame.autoAxis = autoAxis;
    selectCoordinateFrame.autoCoordinate = autoCoordinate;
    const autoFrame = ensureAutoMirrorArenaFrame(autoAxis, autoCoordinate);
    arenaX = autoFrame.x; arenaZ = autoFrame.z;
    activeX = autoFrame.x; activeZ = autoFrame.z;
    activeOrientation = autoFrame.orientation; activeMovement = autoFrame.movement;
    applyActiveSpaceOverlay(`auto:${autoMirrorFrameKey}`);
  } else {
    arenaX = data.x; arenaZ = data.z;
    activeX = data.x; activeZ = data.z;
    activeOrientation = data.orientation; activeMovement = data.movement;
    applyActiveSpaceOverlay("raw");
  }
}

function groupField(state, fields) {
  if (state.mirrorPool && customMirrorGroup) return customMirrorGroup;
  if (state.groupBy === "config" && state.mirrorPool && data.segmentMirrorConfig) {
    return data.segmentMirrorConfig;
  }
  return fields[state.groupBy] || data.segmentConfig;
}

function groupLabels(state) {
  if (state.mirrorPool && customMirrorLabels) return customMirrorLabels;
  if (state.groupBy === "config" && state.mirrorPool) {
    return header.displayCategories?.mirrorConfig || header.categories.mirrorConfig;
  }
  return state.labels?.[state.groupBy]
    || header.displayCategories?.[state.groupBy]
    || header.categories[state.groupBy]
    || header.categories.config;
}
