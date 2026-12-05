/* Exact and asymptotic statistical inference plus summary tables for worker products. */

const MAX_PAIRWISE_PANELS = 20;

function wrapInferenceAngle(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

// Lanczos plus convergent series/continued fractions keep inference local to the
// worker while retaining accurate tail probabilities (no 1 - rounded CDF).
function logGamma(value) {
  const coefficients = [676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.6150291621406, 12.507343278686905, -.13857109526572012,
    9.984369578019572e-6, 1.5056327351493116e-7];
  if (value < .5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * value)) - logGamma(1 - value);
  const z = value - 1;
  let sum = .99999999999980993;
  for (let i = 0; i < coefficients.length; i += 1) sum += coefficients[i] / (z + i + 1);
  const t = z + 7.5;
  return .5 * Math.log(2 * Math.PI) + (z + .5) * Math.log(t) - t + Math.log(sum);
}

function gammaSurvival(shape, x) {
  if (!(shape > 0) || x < 0 || Number.isNaN(x)) return NaN;
  if (x === 0) return 1;
  if (!Number.isFinite(x)) return 0;
  const scale = Math.exp(shape * Math.log(x) - x - logGamma(shape));
  if (x < shape + 1) {
    let term = 1 / shape, sum = term;
    for (let i = 1; i < 10000; i += 1) {
      term *= x / (shape + i); sum += term;
      if (Math.abs(term) <= Math.abs(sum) * 1e-14) break;
    }
    return Math.max(0, Math.min(1, 1 - sum * scale));
  }
  const tiny = 1e-300;
  let b = x + 1 - shape, c = 1 / tiny, d = 1 / b, fraction = d;
  for (let i = 1; i < 10000; i += 1) {
    const a = -i * (i - shape); b += 2;
    d = a * d + b; if (Math.abs(d) < tiny) d = tiny;
    c = b + a / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; const change = d * c; fraction *= change;
    if (Math.abs(change - 1) < 1e-14) break;
  }
  return Math.max(0, Math.min(1, scale * fraction));
}

function normalTwoSided(z) { return gammaSurvival(.5, z * z / 2); }

function betaFraction(a, b, x) {
  const tiny = 1e-300;
  let c = 1, d = 1 - (a + b) * x / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d; let result = d;
  for (let m = 1; m <= 1000; m += 1) {
    let term = m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 + term * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + term / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; result *= d * c;
    term = -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 + term * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + term / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; const change = d * c; result *= change;
    if (Math.abs(change - 1) < 1e-14) break;
  }
  return result;
}

function regularizedBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const scale = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b)
    + a * Math.log(x) + b * Math.log1p(-x));
  return x < (a + 1) / (a + b + 2)
    ? scale * betaFraction(a, b, x) / a
    : 1 - scale * betaFraction(b, a, 1 - x) / b;
}

function betaQuantile(probability, a, b) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2;
    if (regularizedBeta(mid, a, b) < probability) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function exactBinomial(successes, trials, nullProbability = .5) {
  const k = Number(successes), n = Number(trials), p = Number(nullProbability);
  if (!Number.isInteger(k) || !Number.isInteger(n) || n <= 0 || k < 0 || k > n
      || !(p >= 0 && p <= 1)) return {pValue: NaN, ciLow: NaN, ciHigh: NaN};
  let pValue;
  if (p === 0 || p === 1) pValue = k === n * p ? 1 : 0;
  else {
    const logOdds = Math.log(p) - Math.log1p(-p);
    const mode = Math.min(n, Math.floor((n + 1) * p));
    const logCoefficient = value => logGamma(n + 1) - logGamma(value + 1) - logGamma(n - value + 1);
    const modeLog = logCoefficient(mode) + mode * Math.log(p) + (n - mode) * Math.log1p(-p);
    const observedLog = logCoefficient(k) + k * Math.log(p) + (n - k) * Math.log1p(-p);
    let logP = n * Math.log1p(-p), total = 0, extreme = 0;
    for (let value = 0; value <= n; value += 1) {
      const weight = Math.exp(logP - modeLog); total += weight;
      if (logP <= observedLog + Math.log1p(1e-7)) extreme += weight;
      if (value < n) logP += Math.log(n - value) - Math.log(value + 1) + logOdds;
    }
    pValue = Math.max(0, Math.min(1, extreme / total));
  }
  return {
    pValue,
    ciLow: k === 0 ? 0 : betaQuantile(.025, k, n - k + 1),
    ciHigh: k === n ? 1 : betaQuantile(.975, k + 1, n - k),
  };
}

function rankCombined(groups) {
  const combined = [];
  groups.forEach((values, group) => values.forEach(value => {
    if (Number.isFinite(value)) combined.push({value, group, rank: 0});
  }));
  combined.sort((a, b) => a.value - b.value);
  let tieCorrection = 0;
  for (let start = 0; start < combined.length;) {
    let end = start + 1;
    while (end < combined.length && combined[end].value === combined[start].value) end += 1;
    const rank = (start + 1 + end) / 2;
    for (let index = start; index < end; index += 1) combined[index].rank = rank;
    const tie = end - start; tieCorrection += tie * tie * tie - tie; start = end;
  }
  return {combined, tieCorrection};
}

function mannWhitney(first, second) {
  const groups = [first.filter(Number.isFinite), second.filter(Number.isFinite)];
  const n1 = groups[0].length, n2 = groups[1].length, n = n1 + n2;
  if (!n1 || !n2) return {u: NaN, z: NaN, p: NaN};
  const ranked = rankCombined(groups); let r1 = 0;
  for (const item of ranked.combined) if (item.group === 0) r1 += item.rank;
  const u1 = r1 - n1 * (n1 + 1) / 2, u2 = n1 * n2 - u1, u = Math.min(u1, u2);
  const tieFactor = n > 1 ? ranked.tieCorrection / (n * (n - 1)) : 0;
  const variance = n1 * n2 / 12 * ((n + 1) - tieFactor);
  const z = variance > 0 ? Math.max(0, Math.abs(u1 - n1 * n2 / 2) - .5) / Math.sqrt(variance) : 0;
  return {u, u1, z, p: normalTwoSided(z), method: "asymptotic, tie and continuity corrected"};
}

function kruskalWallis(groups) {
  const usable = groups.map(values => values.filter(Number.isFinite));
  const ranked = rankCombined(usable), n = ranked.combined.length;
  if (n < 2 || usable.filter(values => values.length).length < 2) return {h: NaN, df: 0, p: NaN};
  const sums = new Float64Array(usable.length);
  for (const item of ranked.combined) sums[item.group] += item.rank;
  let h = 0;
  for (let group = 0; group < usable.length; group += 1) if (usable[group].length) h += sums[group] * sums[group] / usable[group].length;
  h = 12 * h / (n * (n + 1)) - 3 * (n + 1);
  const correction = 1 - ranked.tieCorrection / Math.max(1, n * n * n - n);
  h = correction > 0 ? Math.max(0, h / correction) : 0;
  const df = usable.filter(values => values.length).length - 1;
  return {h, df, p: gammaSurvival(df / 2, h / 2)};
}

function holmAdjust(tests, field = "p") {
  for (const test of tests) test.adjustedP = NaN;
  const ordered = tests.map((test, index) => ({index, p: test[field]}))
    .filter(item => Number.isFinite(item.p))
    .sort((a, b) => a.p - b.p);
  let previous = 0;
  for (let rank = 0; rank < ordered.length; rank += 1) {
    const adjusted = Math.min(1, Math.max(previous, ordered[rank].p * (ordered.length - rank)));
    tests[ordered[rank].index].adjustedP = adjusted; previous = adjusted;
  }
  return tests;
}

function rayleigh(values) {
  const finite = [];
  for (let i = 0; i < values.length; i += 1) {
    if (Number.isFinite(values[i])) finite.push(values[i]);
  }
  const n = finite.length;
  if (!n) return {n: 0, angle: NaN, r: NaN, z: NaN, p: NaN};
  let sine = 0, cosine = 0;
  const degToRad = Math.PI / 180;
  for (let i = 0; i < n; i += 1) {
    const radians = finite[i] * degToRad;
    sine += Math.sin(radians); cosine += Math.cos(radians);
  }
  const r = Math.min(1, Math.hypot(sine, cosine) / n), z = n * r * r;
  // Zar's approximation as used by CircStat circ_rtest.
  // Rationalize sqrt(A-B)-sqrt(A) to avoid cancellation near uniformity.
  const resultantSquared = n * n * r * r, base = 2 * n + 1;
  const p = Math.exp(-4 * resultantSquared / (Math.sqrt(Math.max(0, base * base - 4 * resultantSquared)) + base));
  return {
    n, angle: Math.atan2(sine, cosine) * 180 / Math.PI, r, z,
    p: n >= 5 ? Math.max(0, Math.min(1, p)) : NaN, approximate: true,
  };
}

function circularMean(values) {
  let sine = 0, cosine = 0;
  const degToRad = Math.PI / 180;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    const radians = value * degToRad;
    sine += Math.sin(radians); cosine += Math.cos(radians);
  }
  return Math.atan2(sine, cosine) * 180 / Math.PI;
}

function circularDistance(first, second) {
  return Math.abs(wrapInferenceAngle(first - second));
}

function circularMeanPermutation(firstValues, secondValues, seed = 1, permutations = 4999) {
  const first = [], second = [];
  for (let i = 0; i < firstValues.length; i += 1) if (Number.isFinite(firstValues[i])) first.push(firstValues[i]);
  for (let i = 0; i < secondValues.length; i += 1) if (Number.isFinite(secondValues[i])) second.push(secondValues[i]);
  if (first.length < 3 || second.length < 3) return {difference: NaN, p: NaN, permutations: 0};
  const rayFirst = rayleigh(first), raySecond = rayleigh(second);
  const difference = circularDistance(rayFirst.angle, raySecond.angle);
  if (!(rayFirst.p < .05) || !(raySecond.p < .05)) {
    return {difference, p: NaN, permutations: 0, comparable: false};
  }
  const nA = first.length, totalN = nA + second.length;
  const sine = new Float64Array(totalN);
  const cosine = new Float64Array(totalN);
  const degToRad = Math.PI / 180;
  let totalSin = 0, totalCos = 0;
  for (let i = 0; i < nA; i += 1) {
    const rad = first[i] * degToRad;
    const s = Math.sin(rad), c = Math.cos(rad);
    sine[i] = s; cosine[i] = c; totalSin += s; totalCos += c;
  }
  for (let j = 0; j < second.length; j += 1) {
    const idx = nA + j, rad = second[j] * degToRad;
    const s = Math.sin(rad), c = Math.cos(rad);
    sine[idx] = s; cosine[idx] = c; totalSin += s; totalCos += c;
  }
  const indices = new Uint32Array(totalN);
  for (let i = 0; i < totalN; i += 1) indices[i] = i;
  let random = (seed ^ 0x9e3779b9) >>> 0, extreme = 0;
  const radToDeg = 180 / Math.PI;
  const inv2p32 = 1 / 4294967296;
  const threshold = difference - 1e-9;
  for (let iteration = 0; iteration < permutations; iteration += 1) {
    // Partial Fisher–Yates: only the first nA positions are needed to form group 1!
    for (let i = 0; i < nA; i += 1) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const other = i + ((random * (totalN - i) * inv2p32) | 0);
      const tmp = indices[i]; indices[i] = indices[other]; indices[other] = tmp;
    }
    let firstSin = 0, firstCos = 0;
    for (let i = 0; i < nA; i += 1) {
      const k = indices[i];
      firstSin += sine[k]; firstCos += cosine[k];
    }
    const firstAngle = Math.atan2(firstSin, firstCos) * radToDeg;
    const secondAngle = Math.atan2(totalSin - firstSin, totalCos - firstCos) * radToDeg;
    let diff = firstAngle - secondAngle;
    diff = ((diff + 180) % 360 + 360) % 360 - 180;
    if (Math.abs(diff) >= threshold) extreme += 1;
  }
  return {difference, p: (extreme + 1) / (permutations + 1), permutations, comparable: true};
}

function wilcoxonPaired(first, second) {
  const differences = []; let pairs = 0, tieCorrection = 0;
  for (let index = 0; index < Math.min(first.length, second.length); index += 1) {
    const difference = Number(first[index]) - Number(second[index]);
    if (!Number.isFinite(difference)) continue;
    pairs += 1;
    if (difference !== 0) differences.push({difference, magnitude: Math.abs(difference), rank: 0});
  }
  differences.sort((a, b) => a.magnitude - b.magnitude);
  for (let start = 0; start < differences.length;) {
    let end = start + 1;
    while (end < differences.length && differences[end].magnitude === differences[start].magnitude) end += 1;
    const rank = (start + 1 + end) / 2;
    for (let index = start; index < end; index += 1) differences[index].rank = rank;
    const tie = end - start; tieCorrection += tie ** 3 - tie;
    start = end;
  }
  let positive = 0, negative = 0;
  for (const item of differences) if (item.difference > 0) positive += item.rank; else negative += item.rank;
  const n = differences.length, mean = n * (n + 1) / 4;
  const variance = n * (n + 1) * (2 * n + 1) / 24 - tieCorrection / 48;
  if (!n) return {n, pairs, w: 0, p: pairs ? 1 : NaN, method: "all paired differences zero"};
  if (n <= 50) {
    const total = n * (n + 1), probabilities = new Float64Array(total + 1);
    probabilities[0] = 1; let limit = 0;
    for (const item of differences) {
      const rank = Math.round(item.rank * 2);
      for (let sum = limit + rank; sum >= 0; sum -= 1) {
        probabilities[sum] = .5 * (probabilities[sum] + (sum >= rank ? probabilities[sum - rank] : 0));
      }
      limit += rank;
    }
    const observed = Math.round(2 * Math.min(positive, negative));
    let tail = 0;
    for (let sum = 0; sum <= observed; sum += 1) tail += probabilities[sum];
    return {n, pairs, w: Math.min(positive, negative), p: Math.min(1, 2 * tail), method: "exact conditional sign permutation"};
  }
  const z = variance > 0 ? Math.max(0, Math.abs(positive - mean) - .5) / Math.sqrt(variance) : 0;
  return {n, pairs, w: Math.min(positive, negative), p: normalTwoSided(z), method: "asymptotic, tie and continuity corrected"};
}

function buildSummaryTables(analysis, state, roiProduct = null) {
  if (!analysis?.visibleSegments || typeof data !== "object" || !data || typeof header !== "object" || !header) {
    return {segmentTable: [], animalTable: []};
  }
  const heading = state?.angleSource === "movement" ? (analysis.movement || activeMovement) : activeOrientation;
  const walkThreshold = Number(state?.walkThreshold) || 0;
  const movingOnly = Boolean(state?.movingOnly);
  const hasRowDt = Boolean(data.rowDt);
  const degToRad = Math.PI / 180;
  const radToDeg = 180 / Math.PI;
  const metricBySeg = typeof computeSegmentMetricsMap === "function"
    ? computeSegmentMetricsMap(analysis) : null;

  const roiAnimalLookup = new Map();
  if (roiProduct?.animalPanel && roiProduct?.animalCode) {
    for (let i = 0; i < roiProduct.animalCode.length; i += 1) {
      roiAnimalLookup.set(`${roiProduct.animalPanel[i]}|${roiProduct.animalCode[i]}`, {
        leftFraction: roiProduct.leftFraction?.[i] ?? NaN,
        rightFraction: roiProduct.rightFraction?.[i] ?? NaN,
        leftResidence: roiProduct.leftResidence?.[i] ?? NaN,
        rightResidence: roiProduct.rightResidence?.[i] ?? NaN,
      });
    }
  }

  const segmentTable = [];
  const animalAgg = new Map();
  const outcomes = ["neither", "left", "right", "ambiguous"];

  const polarCacheKey = `${state?.angleSource || "orientation"}|${movingOnly}|${walkThreshold}`;
  const polarSegCache = analysis._polarSegCache?.key === polarCacheKey ? analysis._polarSegCache : null;
  const flight = (typeof currentFlight === "object" && currentFlight?.trialBouts)
    ? currentFlight
    : (typeof selectFlight === "function" && data?.flightStatus
      ? selectFlight(state)
      : (typeof currentFlight === "object" ? currentFlight : null));

  for (let s = 0; s < analysis.visibleSegments.length; s += 1) {
    const seg = analysis.visibleSegments[s];
    const panel = analysis.segmentPanel?.[seg] ?? 0;
    const panelName = analysis.panelNames?.[panel] ?? "All data";
    const animalCode = data.segmentAnimal?.[seg] ?? 0;
    const fly = header.categories?.fly?.[data.segmentFly?.[seg]] ?? "unknown";
    const vr = header.categories?.vr?.[data.segmentVr?.[seg]] ?? "unknown";
    const animal = header.categories?.animal?.[animalCode] ?? `${fly}@${vr}`;
    const sex = header.categories?.sex?.[data.segmentSex?.[seg]] ?? null;
    const comment = header.categories?.comment?.[data.segmentComment?.[seg]] ?? null;
    const experimenter = header.categories?.experimenter?.[data.segmentExperimenter?.[seg]] ?? null;
    const stepName = header.categories?.stepName?.[data.segmentStepName?.[seg]] ?? null;
    const loopIndex = header.categories?.loopIndex?.[data.segmentLoopIndex?.[seg]] ?? null;
    const swapSide = header.categories?.swapSide?.[data.segmentSwapSide?.[seg]] ?? null;
    const config = header.categories?.config?.[data.segmentConfig?.[seg]] ?? "unknown";
    const displayConfig = header.displayCategories?.config?.[data.segmentConfig?.[seg]] ?? config;
    const scene = header.categories?.scene?.[data.segmentScene?.[seg]] ?? "unknown";
    const folder = header.categories?.folder?.[data.segmentFolder?.[seg]] ?? "unknown";
    const file = header.categories?.file?.[data.segmentFile?.[seg]] ?? "unknown";

    const start = starts ? starts[seg] : 0;
    const end = ends ? ends[seg] : 0;
    let keptRows = 0, wSin = 0, wCos = 0, wSum = 0, uSin = 0, uCos = 0, uCount = 0;
    let duration = 0;
    if (polarSegCache) {
      keptRows = polarSegCache.available[seg];
      duration = polarSegCache.rowDuration[seg];
      wSin = polarSegCache.sumSin[seg];
      wCos = polarSegCache.sumCos[seg];
      wSum = polarSegCache.weightSum[seg];
      uSin = polarSegCache.uSin[seg];
      uCos = polarSegCache.uCos[seg];
      uCount = polarSegCache.valid[seg];
    } else {
      for (let row = start; row < end; row += 1) {
        if (!analysis.rowKeep[row]) continue;
        keptRows += 1;
        const dt = hasRowDt ? (data.rowDt[row] > 0 ? data.rowDt[row] : 0) : (typeof medianDt === "number" ? medianDt : .01);
        duration += dt;
        const a = heading?.[row];
        if (!Number.isFinite(a)) continue;
        if (movingOnly && (!(Number.isFinite(data.speed?.[row])) || data.speed[row] < walkThreshold)) continue;
        const rad = a * degToRad;
        const sin = Math.sin(rad), cos = Math.cos(rad);
        uSin += sin; uCos += cos; uCount += 1;
        if (dt > 0) { wSin += sin * dt; wCos += cos * dt; wSum += dt; }
      }
    }
    const useWeighted = wSum > 0;
    const sinSum = useWeighted ? wSin : uSin;
    const cosSum = useWeighted ? wCos : uCos;
    const denom = useWeighted ? wSum : uCount;
    const mag = denom > 0 ? Math.hypot(sinSum, cosSum) : 0;
    const segR = denom > 0 ? Math.min(1, mag / denom) : NaN;
    const segAngle = denom > 0 && segR > 1e-12 ? Math.atan2(sinSum, cosSum) * radToDeg : NaN;
    const retainedMax = typeof retainedTimeMaximum === "function" ? retainedTimeMaximum(seg, analysis.rowKeep) : NaN;
    const segDuration = hasRowDt ? duration : (Number.isFinite(retainedMax) ? retainedMax : (data.segmentDuration?.[seg] ?? duration));
    const m = metricBySeg?.get(seg) || {
      distance: data.segmentDistance?.[seg] ?? NaN,
      displacement: data.segmentDisplacement?.[seg] ?? NaN,
      speed: data.segmentMedianSpeed?.[seg] ?? NaN,
      tortuosity: data.segmentTortuosity?.[seg] ?? NaN,
    };
    const flightFraction = flight?.fractions
      ? flight.fractions[seg] : (data.segmentFlightFraction?.[seg] ?? NaN);
    const flightBouts = flight?.trialBouts ? flight.trialBouts[seg] : NaN;
    const flightStops = flight?.trialStops ? flight.trialStops[seg] : NaN;
    const nonFlyingBouts = flight?.trialNonFlyingBouts ? flight.trialNonFlyingBouts[seg] : NaN;
    const runFlightStops = flight?.runStops ? flight.runStops[seg] : NaN;
    const runStoppedTrials = flight?.runStoppedTrials ? flight.runStoppedTrials[seg] : NaN;

    segmentTable.push({
      seg,
      segId: header.segmentIds?.[seg] ?? `${file}_T${data.segmentTrial?.[seg] ?? 0}_S${data.segmentStep?.[seg] ?? 0}`,
      panel,
      panelName,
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
      replicate: data.segmentReplicate?.[seg] ?? 1,
      trial: data.segmentTrial?.[seg] ?? 0,
      step: data.segmentStep?.[seg] ?? 0,
      duration: segDuration,
      points: keptRows,
      sourcePoints: data.segmentPoints?.[seg] ?? (end - start),
      distance: m.distance,
      displacement: m.displacement,
      medianSpeed: m.speed,
      peakSpeed: data.segmentPeakSpeed?.[seg] ?? NaN,
      tortuosity: m.tortuosity,
      angle: segAngle,
      r: Number.isFinite(segR) ? (segR > 1e-12 ? segR : 0) : NaN,
      orientationR: data.segmentOrientationR?.[seg] ?? NaN,
      movementR: ((typeof activeSegmentMovementR === "object" && activeSegmentMovementR) || data.segmentMovementR)?.[seg] ?? NaN,
      flightFraction,
      flightBouts,
      flightStops,
      nonFlyingBouts,
      runFlightStops,
      runStoppedTrials,
      steeringVar: data.segmentSteeringVar?.[seg] ?? NaN,
      roiOutcome: outcomes[analysis.segmentOutcome?.[seg] || 0],
    });

    const aKey = `${panel}|${animalCode}`;
    let agg = animalAgg.get(aKey);
    if (!agg) {
      agg = {
        panel, panelName, animalCode, animal, fly, vr, sex,
        trials: 0, duration: 0,
        distanceSum: 0, distanceN: 0,
        displacementSum: 0, displacementN: 0,
        speedSum: 0, speedN: 0,
        tortuositySum: 0, tortuosityN: 0,
        flightSum: 0, flightN: 0,
        flightStopsSum: 0, stoppedTrialsCount: 0, hasFlightStops: false,
        sin: 0, cos: 0, dirWeight: 0,
      };
      animalAgg.set(aKey, agg);
    }
    agg.trials += 1;
    if (Number.isFinite(segDuration)) agg.duration += segDuration;
    if (Number.isFinite(m.distance)) { agg.distanceSum += m.distance; agg.distanceN += 1; }
    if (Number.isFinite(m.displacement)) { agg.displacementSum += m.displacement; agg.displacementN += 1; }
    if (Number.isFinite(m.speed)) { agg.speedSum += m.speed; agg.speedN += 1; }
    if (Number.isFinite(m.tortuosity)) { agg.tortuositySum += m.tortuosity; agg.tortuosityN += 1; }
    if (Number.isFinite(flightFraction)) { agg.flightSum += flightFraction; agg.flightN += 1; }
    if (Number.isFinite(flightStops) && Number.isFinite(flightBouts)) {
      agg.flightStopsSum += flightStops;
      if (flightStops > 0 || flightBouts === 0) agg.stoppedTrialsCount += 1;
      agg.hasFlightStops = true;
    }
    if (denom > 0) {
      agg.sin += sinSum; agg.cos += cosSum; agg.dirWeight += denom;
    }
  }

  const animalTable = [];
  for (const agg of animalAgg.values()) {
    const r = agg.dirWeight > 0 ? Math.min(1, Math.hypot(agg.sin, agg.cos) / agg.dirWeight) : NaN;
    const cleanR = Number.isFinite(r) ? (r > 1e-12 ? r : 0) : NaN;
    const angle = agg.dirWeight > 0 && r > 1e-12 ? Math.atan2(agg.sin, agg.cos) * radToDeg : NaN;
    const meanFlightFraction = agg.flightN ? agg.flightSum / agg.flightN : NaN;
    const roiInfo = roiAnimalLookup.get(`${agg.panel}|${agg.animalCode}`);
    animalTable.push({
      panel: agg.panel,
      panelName: agg.panelName,
      config: agg.panelName,
      animalCode: agg.animalCode,
      animal: agg.animal,
      fly: agg.fly,
      vr: agg.vr,
      sex: agg.sex,
      trials: agg.trials,
      duration: agg.duration,
      meanDuration: agg.trials ? agg.duration / agg.trials : NaN,
      distance: agg.distanceN ? agg.distanceSum / agg.distanceN : NaN,
      displacement: agg.displacementN ? agg.displacementSum / agg.displacementN : NaN,
      medianSpeed: agg.speedN ? agg.speedSum / agg.speedN : NaN,
      tortuosity: agg.tortuosityN ? agg.tortuositySum / agg.tortuosityN : NaN,
      angle,
      r: cleanR,
      orientationR: cleanR,
      flightFraction: meanFlightFraction,
      meanFlightFraction,
      totalFlightStops: agg.hasFlightStops ? agg.flightStopsSum : NaN,
      stoppedTrials: agg.hasFlightStops ? agg.stoppedTrialsCount : NaN,
      leftFraction: roiInfo ? roiInfo.leftFraction : NaN,
      rightFraction: roiInfo ? roiInfo.rightFraction : NaN,
      leftResidence: roiInfo ? roiInfo.leftResidence : NaN,
      rightResidence: roiInfo ? roiInfo.rightResidence : NaN,
    });
  }
  return {segmentTable, animalTable};
}

function buildStatistics(metrics, polar, analysis = null, state = null, roiProduct = null) {
  const metricNames = ["distance", "displacement", "speed", "tortuosity"];
  const panelTotal = Math.max(metrics.panelCount || 0, polar.panelCount || 0);
  const panelHasData = new Uint8Array(panelTotal);

  const metricGroupsByKey = {};
  for (const metric of metricNames) {
    const groups = Array.from({length: metrics.panelCount}, () => []);
    const values = metrics[metric];
    for (let index = 0; index < values.length; index += 1) {
      if (Number.isFinite(values[index])) {
        const p = metrics.panel[index];
        if (groups[p]) {
          groups[p].push(values[index]);
          panelHasData[p] = 1;
        }
      }
    }
    metricGroupsByKey[metric] = groups;
  }

  const polarGroups = Array.from({length: polar.panelCount}, () => []);
  for (let index = 0; index < polar.angle.length; index += 1) {
    const p = polar.panel[index];
    if (polarGroups[p]) {
      polarGroups[p].push(polar.angle[index]);
      if (Number.isFinite(polar.angle[index])) panelHasData[p] = 1;
    }
  }

  const populatedPanelList = [];
  for (let p = 0; p < panelTotal; p += 1) {
    if (panelHasData[p]) populatedPanelList.push(p);
  }
  const populatedPanels = populatedPanelList.length;
  const pairwiseSkipped = populatedPanels > MAX_PAIRWISE_PANELS;
  const iterateSubset = panelTotal > MAX_PAIRWISE_PANELS;

  const metricResults = metricNames.map(metric => {
    const groups = metricGroupsByKey[metric];
    const omnibus = kruskalWallis(groups), pairwise = [];
    if (!pairwiseSkipped) {
      if (iterateSubset) {
        for (let i = 0; i < populatedPanelList.length; i += 1) {
          const first = populatedPanelList[i];
          if (first >= groups.length) continue;
          for (let j = i + 1; j < populatedPanelList.length; j += 1) {
            const second = populatedPanelList[j];
            if (second >= groups.length) continue;
            pairwise.push({first, second, ...mannWhitney(groups[first], groups[second])});
          }
        }
      } else {
        for (let first = 0; first < groups.length; first += 1) {
          for (let second = first + 1; second < groups.length; second += 1) {
            pairwise.push({first, second, ...mannWhitney(groups[first], groups[second])});
          }
        }
      }
      holmAdjust(pairwise);
    }
    return {metric, omnibus, counts: groups.map(group => group.length), pairwise, pairwiseSkipped};
  });

  const circularPairwise = [];
  if (!pairwiseSkipped) {
    if (iterateSubset) {
      for (let i = 0; i < populatedPanelList.length; i += 1) {
        const first = populatedPanelList[i];
        if (first >= polarGroups.length) continue;
        for (let j = i + 1; j < populatedPanelList.length; j += 1) {
          const second = populatedPanelList[j];
          if (second >= polarGroups.length) continue;
          circularPairwise.push({
            first, second,
            ...circularMeanPermutation(
              polarGroups[first], polarGroups[second],
              (first + 1) * 8191 + (second + 1) * 131071, 4999,
            ),
          });
        }
      }
    } else {
      for (let first = 0; first < polarGroups.length; first += 1) {
        for (let second = first + 1; second < polarGroups.length; second += 1) {
          circularPairwise.push({
            first, second,
            ...circularMeanPermutation(
              polarGroups[first], polarGroups[second],
              (first + 1) * 8191 + (second + 1) * 131071, 4999,
            ),
          });
        }
      }
    }
    holmAdjust(circularPairwise);
  }

  const tables = analysis ? buildSummaryTables(analysis, state, roiProduct) : {segmentTable: [], animalTable: []};
  const baseMethod = "Kruskal–Wallis uses the tie-corrected chi-square survival function. Two-sided Mann–Whitney comparisons use tie/continuity-corrected normal inference and Holm correction within each metric. Rayleigh uniformity p-values use Zar's approximation (CircStat) and are withheld below five independent units. Mean-angle comparisons use all units and 4,999 deterministic label permutations only when both groups have a non-uniform direction, then apply Holm correction. Trial units from the same animal can be dependent; choose animal units for between-animal inference.";
  const skippedNote = pairwiseSkipped
    ? ` All-pairs post-hoc comparisons (${populatedPanels} populated panels > ${MAX_PAIRWISE_PANELS} limit) are skipped because quadratic Holm multiplicity reduces pairwise power to zero; omnibus Kruskal–Wallis and per-panel Rayleigh tests remain exact.`
    : "";
  return {
    panels: metrics.panelNames,
    metrics: metricResults,
    rayleigh: polarGroups.map((values, panel) => ({panel, ...rayleigh(values)})),
    circularPairwise,
    pairwiseSkipped,
    populatedPanels,
    maxPairwisePanels: MAX_PAIRWISE_PANELS,
    segmentTable: tables.segmentTable,
    animalTable: tables.animalTable,
    method: baseMethod + skippedNote,
  };
}

if (typeof module === "object" && module && module.exports) {
  module.exports = {
    MAX_PAIRWISE_PANELS,
    logGamma, gammaSurvival, normalTwoSided, regularizedBeta, betaQuantile,
    exactBinomial, rankCombined, mannWhitney, kruskalWallis, wilcoxonPaired,
    holmAdjust, rayleigh, circularMean, circularDistance, circularMeanPermutation,
    buildStatistics,
  };
}
