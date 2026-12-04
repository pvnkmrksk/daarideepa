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
let overrideFlight = null;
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
  overrideFlight = null;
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
  const threshold = state?.flightVarianceThreshold;
  return Number.isFinite(threshold) && threshold >= 0 ? Math.fround(threshold) : null;
}

function minimumFlight(state) {
  const percent = state?.minimumFlightPercent;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : DEFAULT_MINIMUM_FLIGHT;
}

function effectiveExcludeEmptyRigs(state) {
  if (!data?.segmentEmptyRig) return false;
  return state?.excludeEmptyRigs !== false;
}

function selectFlight(state) {
  if (!data?.flightStatus) return null;
  const threshold = flightThreshold(state);
  if (threshold === null) return {status: data.flightStatus, fractions: data.segmentFlightFraction};
  if (overrideFlight?.threshold === threshold) return overrideFlight;
  const status = new Uint8Array(data.segment.length);
  const fractions = new Float64Array(starts.length).fill(NaN);
  const {flightVariance, flightVarianceSeconds, segmentDuration} = data;
  if (flightVariance) {
    for (let seg = 0; seg < starts.length; seg += 1) {
      let measured = 0, flying = 0;
      for (let row = starts[seg]; row < ends[seg]; row += 1) {
        const variance = flightVariance[row];
        if (!Number.isFinite(variance)) continue;
        const seconds = flightVarianceSeconds[row];
        measured += seconds;
        if (variance > threshold) { status[row] = 2; flying += seconds; }
        else status[row] = 1;
      }
      if (measured > 0) fractions[seg] = Math.min(1, flying / Math.max(1e-9, segmentDuration[seg]));
    }
  }
  overrideFlight = {threshold, status, fractions};
  return overrideFlight;
}

function analysisKey(state) {
  const space = resolveCoordinateSpace(state);
  const minSteer = Number(state?.minSteeringVar) || 0;
  const solo = state?.soloSegment != null && state?.soloSegment !== "" && Number.isInteger(Number(state.soloSegment)) && Number(state.soloSegment) >= 0
    ? Number(state.soloSegment) : null;
  const excluded = Array.isArray(state?.excludedSegments) && state.excludedSegments.length
    ? state.excludedSegments.map(Number).filter(Number.isInteger).sort((a, b) => a - b) : null;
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
    flight: state.flightOnly && data?.flightStatus
      ? [minimumFlight(state), flightThreshold(state)] : null,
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
