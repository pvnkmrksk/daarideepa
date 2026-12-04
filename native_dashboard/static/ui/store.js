export const CORE_CATEGORY_KEYS = ["config", "scene", "vr", "fly", "folder"];
export const EXTRA_CATEGORY_KEYS = ["sex", "comment", "experimenter", "stepName", "loopIndex", "swapSide"];
export const ALL_CATEGORY_KEYS = [...CORE_CATEGORY_KEYS, ...EXTRA_CATEGORY_KEYS];

export const CATEGORY_LABELS = {
  config: "Treatments",
  scene: "Scenes",
  vr: "VR arenas",
  fly: "Animals",
  folder: "Source folders",
  sex: "Sex",
  comment: "Session comments",
  experimenter: "Experimenters",
  stepName: "Step names",
  loopIndex: "Loop indices",
  swapSide: "Initial swap side",
};

export const GROUP_SINGULAR_LABELS = {
  config: "Treatment",
  scene: "Scene",
  vr: "VR arena",
  fly: "Animal",
  folder: "Source folder",
  sex: "Sex",
  comment: "Session comment",
  experimenter: "Experimenter",
  stepName: "Step name",
  loopIndex: "Loop index",
  swapSide: "Swap side",
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
  }[ch]));
}

export function formatCount(value) {
  const num = Number(value);
  return Number.isFinite(num) ? new Intl.NumberFormat("en-US").format(Math.trunc(num)) : "—";
}

/**
 * Format resultant vector length R in [0, 1] with guaranteed 2-3 decimals
 * so values like 0.953 never round to "1" (Bug #14 fix).
 */
export function formatResultantR(value, digits = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return num.toFixed(Math.max(2, digits));
}

export function formatP(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  if (num < 0.001) return "<.001";
  return num.toFixed(3).replace(/^0/, "");
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

/**
 * Adaptive slider and numeric input steps so [0, 1] resultant R and sub-unit
 * filters get smooth 0.01 resolution instead of coarse 0.1 jumps.
 */
export function adaptiveRangeSteps(displayRange, integer = false, key = "") {
  if (integer) return {sliderStep: 1, inputStep: 1, digits: 0};
  const span = Math.max(0, Number(displayRange?.[1]) - Number(displayRange?.[0]));
  if (key === "resultant" || (span > 0 && span <= 2)) {
    return {sliderStep: Math.max(1e-4, span / 200 || 0.01), inputStep: 0.01, digits: 2};
  }
  if (span > 0 && span <= 15) {
    return {sliderStep: Math.max(1e-4, span / 400), inputStep: 0.05, digits: 2};
  }
  return {sliderStep: Math.max(1e-6, (span || 1) / 500), inputStep: 0.1, digits: 1};
}

export function displayRangeBound(value, integer = false, upper = false, digits = null) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  if (integer) return Math.round(number);
  const d = digits != null ? digits : (Math.abs(number) > 0 && Math.abs(number) < 2 ? 2 : 1);
  const factor = 10 ** d;
  const scaled = number * factor;
  return (upper ? Math.ceil(scaled - 1e-9) : Math.floor(scaled + 1e-9)) / factor;
}

export function parseBinaryPayload(buffer) {
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  const headerText = new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength));
  const parsed = JSON.parse(headerText);
  return {header: parsed, bodyOffset: 4 + headerLength + (parsed.bodyPadding || 0)};
}

function readTypedSlice(buffer, bodyOffset, descriptor) {
  if (!descriptor || !Number.isFinite(descriptor.offset) || !Number.isFinite(descriptor.length)) return null;
  const start = bodyOffset + descriptor.offset;
  const len = descriptor.length;
  const ctors = {
    "<f4": Float32Array, "=f4": Float32Array, float32: Float32Array,
    "<f8": Float64Array, "=f8": Float64Array, float64: Float64Array,
    "<i4": Int32Array, "=i4": Int32Array, int32: Int32Array,
    "<u4": Uint32Array, "=u4": Uint32Array, uint32: Uint32Array,
    "<i2": Int16Array, "=i2": Int16Array, int16: Int16Array,
    "<u2": Uint16Array, "=u2": Uint16Array, uint16: Uint16Array,
    "|i1": Int8Array, int8: Int8Array,
    "|u1": Uint8Array, uint8: Uint8Array,
  };
  const Ctor = ctors[String(descriptor.dtype || "").toLowerCase()];
  if (!Ctor || start + len * Ctor.BYTES_PER_ELEMENT > buffer.byteLength) return null;
  // Slice a compact copy of segment-level arrays (<250 KB) before transferring buffer to Worker
  return new Ctor(buffer.slice(start, start + len * Ctor.BYTES_PER_ELEMENT));
}

/**
 * Extract a compact main-thread segment lookup catalog before transferring the
 * large row buffer to the Web Worker. Enables <0.1 ms trial inspection, Cmd+K
 * trial search, and guaranteed summary tables on both v1 and v2.1 payloads.
 */
export function extractSegmentCatalog(header, buffer, bodyOffset) {
  if (!header?.arrays || !buffer) return [];
  const count = Number(header.counts?.segments) || header.segmentIds?.length || 0;
  if (!count) return [];
  const arr = name => readTypedSlice(buffer, bodyOffset, header.arrays[name]);
  const sTrial = arr("segmentTrial");
  const sStep = arr("segmentStep");
  const sRep = arr("segmentReplicate");
  const sDur = arr("segmentDuration");
  const sPts = arr("segmentPoints");
  const sDist = arr("segmentDistance");
  const sDisp = arr("segmentDisplacement");
  const sMedSpd = arr("segmentMedianSpeed");
  const sPeakSpd = arr("segmentPeakSpeed");
  const sTort = arr("segmentTortuosity");
  const sOriR = arr("segmentOrientationR");
  const sMovR = arr("segmentMovementR");
  const sSteer = arr("segmentSteeringVar");
  const sEmpty = arr("segmentEmptyRig");
  const sFlightFrac = arr("segmentFlightFraction");
  const sConfig = arr("segmentConfig");
  const sScene = arr("segmentScene");
  const sVr = arr("segmentVr");
  const sFly = arr("segmentFly");
  const sAnimal = arr("segmentAnimal");
  const sFolder = arr("segmentFolder");
  const sFile = arr("segmentFile");
  const sSex = arr("segmentSex");
  const sComment = arr("segmentComment");
  const sExp = arr("segmentExperimenter");
  const sStepName = arr("segmentStepName");
  const sLoop = arr("segmentLoopIndex");
  const sSwap = arr("segmentSwapSide");

  const cats = header.categories || {};
  const disp = header.displayCategories || {};
  const pick = (key, codeArr, idx) => {
    if (!codeArr) return "";
    const code = codeArr[idx];
    return cats[key]?.[code] ?? "";
  };
  const pickDisplay = (key, codeArr, idx) => {
    if (!codeArr) return "";
    const code = codeArr[idx];
    return disp[key]?.[code] ?? cats[key]?.[code] ?? "";
  };

  const catalog = new Array(count);
  for (let seg = 0; seg < count; seg += 1) {
    const fly = pick("fly", sFly, seg);
    const vr = pick("vr", sVr, seg);
    const animal = pick("animal", sAnimal, seg) || (fly && vr ? `${fly}@${vr}` : fly || vr || `seg-${seg + 1}`);
    catalog[seg] = {
      seg,
      segId: header.segmentIds?.[seg] || `seg-${seg}`,
      file: pick("file", sFile, seg),
      folder: pick("folder", sFolder, seg),
      config: pick("config", sConfig, seg),
      displayConfig: pickDisplay("config", sConfig, seg),
      configCode: sConfig ? sConfig[seg] : 0,
      scene: pick("scene", sScene, seg),
      vr,
      fly,
      animal,
      animalCode: sAnimal ? sAnimal[seg] : 0,
      sex: pick("sex", sSex, seg),
      comment: pick("comment", sComment, seg),
      experimenter: pick("experimenter", sExp, seg),
      stepName: pick("stepName", sStepName, seg),
      loopIndex: pick("loopIndex", sLoop, seg),
      swapSide: pick("swapSide", sSwap, seg),
      trial: sTrial ? sTrial[seg] : 0,
      step: sStep ? sStep[seg] : 0,
      replicate: sRep ? sRep[seg] : seg + 1,
      duration: sDur ? sDur[seg] : NaN,
      points: sPts ? sPts[seg] : 0,
      distance: sDist ? sDist[seg] : NaN,
      displacement: sDisp ? sDisp[seg] : NaN,
      medianSpeed: sMedSpd ? sMedSpd[seg] : NaN,
      peakSpeed: sPeakSpd ? sPeakSpd[seg] : NaN,
      tortuosity: sTort ? sTort[seg] : NaN,
      orientationR: sOriR ? sOriR[seg] : NaN,
      movementR: sMovR ? sMovR[seg] : NaN,
      steeringVar: sSteer ? sSteer[seg] : NaN,
      flightFraction: sFlightFrac ? sFlightFrac[seg] : NaN,
      emptyRig: sEmpty ? Boolean(sEmpty[seg]) : false,
    };
  }
  return catalog;
}

export function activeCategoryKeys(datasetHeader) {
  if (!datasetHeader?.categories) return CORE_CATEGORY_KEYS;
  const active = [...CORE_CATEGORY_KEYS];
  for (const key of EXTRA_CATEGORY_KEYS) {
    const values = datasetHeader.categories[key];
    if (Array.isArray(values) && values.length > 0) active.push(key);
  }
  return active;
}

export function createUiStore() {
  return {
    soloSegment: null,
    excludedSegments: new Set(),
    pinnedSegment: null,
    pinnedDetail: null,
    segmentCatalog: [],
    userModifiedUnits: false,
    autoUnitsApplied: false,
    siblings: [],
    currentBrowsePath: "",
  };
}
