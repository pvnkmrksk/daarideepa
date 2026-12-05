/* Incremental O(1)-audit filter engine, continuous ROI reach intersection, and curtain subsetting. */

function percentile(sorted, q) {
  if (!sorted.length) return 0;
  const at = Math.max(0, Math.min(sorted.length - 1, (sorted.length - 1) * q));
  const lo = Math.floor(at), hi = Math.ceil(at), f = at - lo;
  return sorted[lo] * (1 - f) + sorted[hi] * f;
}

function circleEntryFraction(x0, z0, x1, z1, targetX, targetZ, radius) {
  const rx = x0 - targetX, rz = z0 - targetZ;
  const r2 = radius * radius;
  if (rx * rx + rz * rz <= r2) return 0;
  const dx = x1 - x0, dz = z1 - z0;
  const a = dx * dx + dz * dz;
  if (!(a > 0)) return null;
  const b = 2 * (rx * dx + rz * dz);
  const c = rx * rx + rz * rz - r2;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const inv2a = 1 / (2 * a);
  const f0 = (-b - root) * inv2a, f1 = (-b + root) * inv2a;
  if (f0 >= 0 && f0 <= 1) return f0;
  if (f1 >= 0 && f1 <= 1) return f1;
  return null;
}

const roiChordOut = new Float64Array(2);
let roiSpanScratchL = new Float64Array(16);
let roiSpanScratchR = new Float64Array(16);

function writeCircleChordSpan(x0, z0, x1, z1, targetX, targetZ, radius, out) {
  const rx = x0 - targetX, rz = z0 - targetZ;
  const r2 = radius * radius;
  const dx = x1 - x0, dz = z1 - z0;
  const a = dx * dx + dz * dz;
  if (!(a > 0)) {
    if (rx * rx + rz * rz <= r2) { out[0] = 0; out[1] = 1; return true; }
    return false;
  }
  const b = 2 * (rx * dx + rz * dz);
  const c = rx * rx + rz * rz - r2;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return false;
  const root = Math.sqrt(disc);
  const inv2a = 1 / (2 * a);
  const lo = Math.max(0, (-b - root) * inv2a);
  const hi = Math.min(1, (-b + root) * inv2a);
  if (hi >= lo) { out[0] = lo; out[1] = hi; return true; }
  return false;
}

function unionIntervalSpan(spans, count) {
  if (count <= 0) return 0;
  if (count === 1) return Math.max(0, spans[1] - spans[0]);
  if (count === 2) {
    const a0 = spans[0], a1 = spans[1], b0 = spans[2], b1 = spans[3];
    if (b0 <= a1 && a0 <= b1) return Math.max(0, Math.max(a1, b1) - Math.min(a0, b0));
    return Math.max(0, a1 - a0) + Math.max(0, b1 - b0);
  }
  for (let i = 1; i < count; i += 1) {
    const lo = spans[i * 2], hi = spans[i * 2 + 1];
    let j = i - 1;
    while (j >= 0 && spans[j * 2] > lo) {
      spans[(j + 1) * 2] = spans[j * 2];
      spans[(j + 1) * 2 + 1] = spans[j * 2 + 1];
      j -= 1;
    }
    spans[(j + 1) * 2] = lo;
    spans[(j + 1) * 2 + 1] = hi;
  }
  let total = 0, curLo = spans[0], curHi = spans[1];
  for (let i = 1; i < count; i += 1) {
    const lo = spans[i * 2], hi = spans[i * 2 + 1];
    if (lo <= curHi) {
      if (hi > curHi) curHi = hi;
    } else {
      total += Math.max(0, curHi - curLo);
      curLo = lo;
      curHi = hi;
    }
  }
  return total + Math.max(0, curHi - curLo);
}

function circleChordSpan(x0, z0, x1, z1, targetX, targetZ, radius) {
  return writeCircleChordSpan(x0, z0, x1, z1, targetX, targetZ, radius, roiChordOut)
    ? [roiChordOut[0], roiChordOut[1]] : null;
}

function linkHitsRing(x0, z0, x1, z1, ring) {
  const dx = x1 - x0, dz = z1 - z0;
  const length2 = dx * dx + dz * dz;
  const fraction = length2 > 0
    ? Math.max(0, Math.min(1, ((ring.x - x0) * dx + (ring.z - z0) * dz) / length2))
    : 0;
  const px = x0 + dx * fraction, pz = z0 + dz * fraction;
  return (px - ring.x) ** 2 + (pz - ring.z) ** 2 <= ring.r ** 2;
}

function retainedTimeMaximum(seg, rowKeep) {
  for (let row = ends[seg] - 1; row >= starts[seg]; row -= 1) {
    if (rowKeep[row] && Number.isFinite(data.time[row])) return data.time[row];
  }
  return NaN;
}

// Sum continuous sub-run displacement VECTORS (dx, dz) across pose breaks so a
// closed loop returning to start with an intermediate jump break yields 0 net
// displacement while coordinate teleports across breaks are still discounted.
function retainedDisplacement(seg, rowKeep, breakBefore) {
  const coordX = activeCoordinateSpace === "sensor" ? activeX : (arenaX || activeX);
  const coordZ = activeCoordinateSpace === "sensor" ? activeZ : (arenaZ || activeZ);
  let first = -1, last = -1, sumDx = 0, sumDz = 0, foundRun = false;
  const end = ends[seg];
  for (let row = starts[seg]; row <= end; row += 1) {
    if (row === end || breakBefore?.[row]) {
      if (first >= 0) {
        sumDx += coordX[last] - coordX[first];
        sumDz += coordZ[last] - coordZ[first];
        foundRun = true;
        first = -1;
      }
    }
    if (row < end && rowKeep[row]) {
      if (first < 0) first = row;
      last = row;
    }
  }
  return foundRun ? Math.hypot(sumDx, sumDz) : NaN;
}

function buildPanelRoisForSpace(visibleSegments, segmentPanel, panelCount, roiReach) {
  const panelRois = [];
  if (activeCoordinateSpace !== "arena") return panelRois;
  const roiSeen = new Set();
  for (const seg of visibleSegments) {
    const panel = segmentPanel[seg];
    if (panel < 0 || panel >= panelCount) continue;
    for (const target of targetsForSegment(seg)) {
      const key = `${panel}|${Number(target.x).toFixed(4)}|${Number(target.z).toFixed(4)}|${target.side}`;
      if (roiSeen.has(key)) continue;
      roiSeen.add(key);
      panelRois.push({panel, x: Number(target.x), z: Number(target.z), side: target.side, reach: roiReach});
    }
  }
  return panelRois;
}

function buildAnalysis(state) {
  const started = performance.now();
  const ns = starts.length;
  const totalRows = data.segment.length;
  const filterAudit = [{label: "Loaded source", detail: "Unfiltered retained table", segments: ns, rows: totalRows}];

  // Maintain O(1) incremental segment & row counts to avoid 7x 2M-row rescans!
  const segmentKeep = new Uint8Array(ns);
  const segRows = new Int32Array(ns);
  let keptSegments = 0, keptRows = 0;
  for (let seg = 0; seg < ns; seg += 1) {
    const len = ends[seg] - starts[seg];
    if (len > 0) {
      segmentKeep[seg] = 1;
      segRows[seg] = len;
      keptSegments += 1;
      keptRows += len;
    }
  }
  const dropSegment = seg => {
    if (!segmentKeep[seg]) return;
    segmentKeep[seg] = 0;
    if (segRows[seg] > 0) {
      keptSegments -= 1;
      keptRows -= segRows[seg];
      segRows[seg] = 0;
    }
  };
  const recordAudit = (label, detail) => {
    filterAudit.push({label, detail, segments: keptSegments, rows: keptRows});
  };
  const rangeText = range => Array.isArray(range) && range.length >= 2
    ? `${Number(range[0]).toLocaleString()} to ${Number(range[1]).toLocaleString()}` : "Full range";

  if (effectiveExcludeEmptyRigs(state)) {
    const emptyFlags = data.segmentEmptyRig;
    for (let seg = 0; seg < ns; seg += 1) {
      if (segmentKeep[seg] && emptyFlags[seg]) dropSegment(seg);
    }
    recordAudit("Mounted rigs", "Empty / unmounted rigs excluded");
  } else if (data.segmentEmptyRig) {
    recordAudit("Mounted rigs", "All recorded rigs included");
  }

  const categoryFields = categoryFieldsMap();
  const coreCategoryLabels = {
    config: "Treatments", scene: "Scenes", vr: "VR arenas",
    fly: "Animals", folder: "Source folders",
  };
  for (const key of CORE_CATEGORY_KEYS) {
    const field = categoryFields[key];
    const selected = setOrNull(state.filters?.[key]);
    const total = header.categories[key]?.length || 0;
    const selectedValues = selected ? [...selected].filter(value => value >= 0 && value < total) : [];
    if (selected && field) {
      for (let seg = 0; seg < ns; seg += 1) if (segmentKeep[seg] && !selected.has(field[seg])) dropSegment(seg);
    }
    recordAudit(coreCategoryLabels[key], `${selected ? selectedValues.length : total} of ${total} values selected`);
  }
  for (const [key, , label] of OPTIONAL_CATEGORY_SPECS) {
    const field = categoryFields[key];
    if (!field) continue;
    const selected = setOrNull(state.filters?.[key]);
    if (!selected) continue;
    const total = header.categories[key]?.length || 0;
    const selectedValues = [...selected].filter(value => value >= 0 && value < total);
    for (let seg = 0; seg < ns; seg += 1) if (segmentKeep[seg] && !selected.has(field[seg])) dropSegment(seg);
    recordAudit(label, `${selectedValues.length} of ${total} values selected`);
  }

  if (Array.isArray(state.excludedSegments) && state.excludedSegments.length) {
    const excluded = new Set(state.excludedSegments.map(Number).filter(Number.isInteger));
    if (excluded.size) {
      for (const seg of excluded) if (seg >= 0 && seg < ns) dropSegment(seg);
      recordAudit("Excluded trials", `${excluded.size.toLocaleString()} excluded manually`);
    }
  }
  if (state.soloSegment != null && state.soloSegment !== "" && Number.isInteger(Number(state.soloSegment)) && Number(state.soloSegment) >= 0) {
    const solo = Number(state.soloSegment);
    for (let seg = 0; seg < ns; seg += 1) if (seg !== solo) dropSegment(seg);
    recordAudit("Solo trial", `Pinned segment #${solo}`);
  }

  const r = state.ranges || {};
  const segmentResultant = state.angleSource === "movement"
    ? (activeSegmentMovementR || data.segmentMovementR) : data.segmentOrientationR;
  // An untouched [0, 1] resultant range spans the full [0, 1] domain and must NOT
  // purge 1-row or stationary/open-loop NaN-resultant segments (matching grouping.py).
  const activeResultantRange = Array.isArray(r.resultant) && r.resultant.length >= 2
    && (Number(r.resultant[0]) > 0 || Number(r.resultant[1]) < 1)
    ? r.resultant : null;
  const segmentRanges = [
    ["Trial number", r.trial, data.segmentTrial],
    ["Step / segment", r.step, data.segmentStep],
    ["Replicate order", r.replicate, data.segmentReplicate],
    [`${state.angleSource === "movement" ? "Movement" : "Body"} resultant R`, activeResultantRange, segmentResultant],
    ["Peak smoothed velocity", r.peak, data.segmentPeakSpeed],
    ["Net displacement", r.displacement, data.segmentDisplacement],
    ["Distance walked", r.distance, data.segmentDistance],
  ];
  for (const [label, range, field] of segmentRanges) {
    if (range && field) {
      for (let seg = 0; seg < ns; seg += 1) {
        if (segmentKeep[seg] && !inRange(field[seg], range)) dropSegment(seg);
      }
    }
    recordAudit(label, rangeText(range));
  }

  const minSteeringVar = Number(state.minSteeringVar) || 0;
  if (minSteeringVar > 0 && data.segmentSteeringVar) {
    for (let seg = 0; seg < ns; seg += 1) {
      if (segmentKeep[seg] && !(data.segmentSteeringVar[seg] >= minSteeringVar)) dropSegment(seg);
    }
    recordAudit("Steering variance", `At least ${minSteeringVar.toLocaleString()}`);
  }

  const flight = data.flightStatus ? (currentFlight = selectFlight(state)) : null;
  if (flight) {
    if (state.flightOnly) {
      const minimum = minimumFlight(state);
      const fractions = flight.fractions;
      for (let seg = 0; seg < ns; seg += 1) {
        if (!segmentKeep[seg]) continue;
        if (!(fractions[seg] + 1e-7 >= minimum / 100)) dropSegment(seg);
      }
      const thresholdText = flightThreshold(state) === null
        ? "saved flight state" : `variance > ${state.flightVarianceThreshold} rad²`;
      const morphParts = [];
      if (flight.gapFillMs > 0) morphParts.push(`gap ${flight.gapFillMs} ms`);
      if (flight.minBoutMs > 0) morphParts.push(`min bout ${flight.minBoutMs} ms`);
      const morphText = morphParts.length ? ` · ${morphParts.join(" / ")}` : "";
      recordAudit("Flight percent", `At least ${minimum}% flying · ${thresholdText}${morphText}`);
    }

    const maxTrialStops = nonNegativeIntOrNull(state.maxTrialFlightStops);
    if (maxTrialStops !== null) {
      const {trialBouts, trialStops} = flight;
      for (let seg = 0; seg < ns; seg += 1) {
        if (!segmentKeep[seg]) continue;
        if (!(trialBouts[seg] >= 1 && trialStops[seg] <= maxTrialStops)) dropSegment(seg);
      }
      recordAudit("Max stops / trial", `At most ${maxTrialStops.toLocaleString()} stop${maxTrialStops === 1 ? "" : "s"} / trial`);
    }

    const maxBoutStops = nonNegativeIntOrNull(state.maxBoutStops);
    if (maxBoutStops !== null) {
      const {trialBouts, trialNonFlyingBouts} = flight;
      for (let seg = 0; seg < ns; seg += 1) {
        if (!segmentKeep[seg]) continue;
        if (!(trialBouts[seg] >= 1 && trialNonFlyingBouts[seg] <= maxBoutStops)) dropSegment(seg);
      }
      recordAudit("Max non-flying bouts", `At most ${maxBoutStops.toLocaleString()} non-flying bout${maxBoutStops === 1 ? "" : "s"} / trial`);
    }

    const maxRunStops = nonNegativeIntOrNull(state.maxRunFlightStops);
    if (maxRunStops !== null) {
      const {runTotalBouts, runStops} = flight;
      for (let seg = 0; seg < ns; seg += 1) {
        if (!segmentKeep[seg]) continue;
        if (!(runTotalBouts[seg] >= 1 && runStops[seg] <= maxRunStops)) dropSegment(seg);
      }
      recordAudit("Max stops / run", `At most ${maxRunStops.toLocaleString()} stop${maxRunStops === 1 ? "" : "s"} / run`);
    }

    const maxRunStopped = nonNegativeIntOrNull(state.maxRunStoppedTrials);
    if (maxRunStopped !== null) {
      const {runTotalBouts, runStoppedTrials} = flight;
      for (let seg = 0; seg < ns; seg += 1) {
        if (!segmentKeep[seg]) continue;
        if (!(runTotalBouts[seg] >= 1 && runStoppedTrials[seg] <= maxRunStopped)) dropSegment(seg);
      }
      recordAudit("Max stopped trials / run", `At most ${maxRunStopped.toLocaleString()} stopped trial${maxRunStopped === 1 ? "" : "s"} / run`);
    }
  }

  const rowKeep = new Uint8Array(totalRows);
  for (let seg = 0; seg < ns; seg += 1) {
    if (segmentKeep[seg]) rowKeep.fill(1, starts[seg], ends[seg]);
  }
  const dropRow = (row, seg) => {
    if (!rowKeep[row]) return;
    rowKeep[row] = 0;
    keptRows -= 1;
    segRows[seg] -= 1;
    if (segRows[seg] === 0 && segmentKeep[seg]) {
      segmentKeep[seg] = 0;
      keptSegments -= 1;
    }
  };
  const dropRowSpan = (seg, fromRow, toRow) => {
    let removed = 0;
    for (let row = fromRow; row < toRow; row += 1) {
      if (rowKeep[row]) { rowKeep[row] = 0; removed += 1; }
    }
    if (removed) {
      keptRows -= removed;
      segRows[seg] -= removed;
      if (segRows[seg] === 0 && segmentKeep[seg]) {
        segmentKeep[seg] = 0;
        keptSegments -= 1;
      }
    }
  };

  // A removed row and a broken edge are different. Keep the latter even
  // when its sample is masked so decimation cannot reconnect across it.
  let breakBefore = null, movement = activeMovement;
  const markBreak = row => {
    breakBefore ??= new Uint8Array(totalRows);
    breakBefore[row] = 1;
    if (movement && Number.isFinite(activeMovement?.[row])) {
      if (movement === activeMovement) movement = activeMovement.slice();
      movement[row] = NaN;
    }
  };

  let invalidRows = 0;
  const rawBreakCol = data.breakBefore;
  const xCol = activeX, zCol = activeZ, timeCol = data.time;
  const segMinH = new Float32Array(ns); segMinH.fill(Infinity);
  const segMaxH = new Float32Array(ns); segMaxH.fill(-Infinity);
  const segMinV = new Float32Array(ns); segMinV.fill(Infinity);
  const segMaxV = new Float32Array(ns); segMaxV.fill(-Infinity);
  for (let seg = 0; seg < ns; seg += 1) {
    if (!segmentKeep[seg]) continue;
    const start = starts[seg], end = ends[seg];
    let loH = Infinity, hiH = -Infinity, loV = Infinity, hiV = -Infinity;
    for (let row = start; row < end; row += 1) {
      if (rawBreakCol && rawBreakCol[row]) markBreak(row);
      const xv = xCol[row], zv = zCol[row], tv = timeCol[row];
      if (xv === xv && xv !== Infinity && xv !== -Infinity
          && zv === zv && zv !== Infinity && zv !== -Infinity
          && tv === tv && tv !== Infinity && tv !== -Infinity) {
        if (xv < loH) loH = xv;
        if (xv > hiH) hiH = xv;
        if (zv < loV) loV = zv;
        if (zv > hiV) hiV = zv;
      } else {
        dropRow(row, seg);
        invalidRows += 1;
        markBreak(row);
        if (row + 1 < end) markBreak(row + 1);
      }
    }
    segMinH[seg] = loH; segMaxH[seg] = hiH;
    segMinV[seg] = loV; segMaxV[seg] = hiV;
  }
  const segBounds = {minH: segMinH, maxH: segMaxH, minV: segMinV, maxV: segMaxV};
  if (invalidRows) recordAudit("Valid tracking samples", `${invalidRows.toLocaleString()} non-finite position/time samples excluded`);

  if (state?.flightSampleMode === "mask" && flight?.status) {
    const flightStatusCol = flight.status;
    let maskedRows = 0;
    for (let seg = 0; seg < ns; seg += 1) {
      if (!segmentKeep[seg]) continue;
      const start = starts[seg], end = ends[seg];
      let inMaskedStop = false, segMasked = 0;
      for (let row = start; row < end; row += 1) {
        if (flightStatusCol[row] === 1) {
          if (rowKeep[row]) {
            dropRow(row, seg);
            maskedRows += 1;
            segMasked += 1;
          }
          markBreak(row);
          inMaskedStop = true;
        } else if (rowKeep[row] && inMaskedStop) {
          markBreak(row);
          inMaskedStop = false;
        }
      }
      if (segMasked > 0) {
        if (!segmentKeep[seg]) {
          segMinH[seg] = Infinity; segMaxH[seg] = -Infinity;
          segMinV[seg] = Infinity; segMaxV[seg] = -Infinity;
        } else {
          let loH = Infinity, hiH = -Infinity, loV = Infinity, hiV = -Infinity;
          for (let row = start; row < end; row += 1) {
            if (!rowKeep[row]) continue;
            const xv = xCol[row], zv = zCol[row];
            if (xv < loH) loH = xv;
            if (xv > hiH) hiH = xv;
            if (zv < loV) loV = zv;
            if (zv > hiV) hiV = zv;
          }
          segMinH[seg] = loH; segMaxH[seg] = hiH;
          segMinV[seg] = loV; segMaxV[seg] = hiV;
        }
      }
    }
    recordAudit("Mask non-flying samples", `${maskedRows.toLocaleString()} non-flying sample${maskedRows === 1 ? "" : "s"} masked`);
  }

  const timeRange = r.time;
  if (timeRange) {
    for (let seg = 0; seg < ns; seg += 1) {
      if (!segmentKeep[seg]) continue;
      for (let row = starts[seg]; row < ends[seg]; row += 1) {
        if (rowKeep[row] && !inRange(data.time[row], timeRange)) dropRow(row, seg);
      }
    }
    recordAudit("Local trial time", `${rangeText(timeRange)} seconds`);
  } else {
    recordAudit("Local trial time", "Full duration");
  }

  const jump = Number(state.jumpThreshold) || 0;
  const buffer = Math.max(0, Number(state.jumpBufferMs) || 0) / 1000;
  if (jump > 0 && data.rawSpeed) {
    for (let seg = 0; seg < ns; seg += 1) {
      if (!segmentKeep[seg]) continue;
      let lastJump = -Infinity;
      for (let i = starts[seg]; i < ends[seg]; i += 1) {
        if (data.rawSpeed[i] > jump) {
          lastJump = data.time[i];
          markBreak(i);
        }
        if (rowKeep[i] && data.time[i] - lastJump <= buffer) dropRow(i, seg);
      }
      let nextJump = Infinity;
      for (let i = ends[seg] - 1; i >= starts[seg]; i -= 1) {
        if (data.rawSpeed[i] > jump) nextJump = data.time[i];
        if (rowKeep[i] && nextJump - data.time[i] <= buffer) dropRow(i, seg);
      }
    }
    recordAudit("Jump rejection", `Raw velocity > ${jump.toLocaleString()} · ±${(buffer * 1000).toLocaleString()} ms`);
  } else {
    recordAudit("Jump rejection", "Off");
  }

  const minDisplacement = Math.max(0, Number(state.minDisplacement) || 0);
  if (minDisplacement > 0) {
    for (let seg = 0; seg < ns; seg += 1) {
      if (!segmentKeep[seg]) continue;
      if (!(retainedDisplacement(seg, rowKeep, breakBefore) >= minDisplacement)) {
        dropRowSpan(seg, starts[seg], ends[seg]);
        dropSegment(seg);
      }
    }
    recordAudit("Minimum displacement", `At least ${minDisplacement.toLocaleString()}`);
  } else {
    recordAudit("Minimum displacement", "Off");
  }

  const trim = Math.max(0, Math.floor(Number(state.edgeTrim) || 0));
  if (trim > 0) {
    for (let seg = 0; seg < ns; seg += 1) {
      if (!segmentKeep[seg]) continue;
      let removed = 0;
      for (let i = starts[seg]; i < ends[seg] && removed < trim; i += 1) {
        if (rowKeep[i]) { dropRow(i, seg); removed += 1; }
      }
      removed = 0;
      for (let i = ends[seg] - 1; i >= starts[seg] && removed < trim; i -= 1) {
        if (rowKeep[i]) { dropRow(i, seg); removed += 1; }
      }
    }
    recordAudit("Edge trim", `${trim.toLocaleString()} retained samples from each end`);
  } else {
    recordAudit("Edge trim", "Off");
  }

  // ROI reach is always evaluated in arena (X, Z) space from the quality-filtered
  // table before entered-only/after-exit masking, using both vertex containment
  // and continuous segment-circle intersection so subsampled fast passes never miss.
  const roiReach = Math.max(.000001, Number(state.roiReach) || 3);
  const roiReach2 = roiReach * roiReach;
  const roiStats = new Array(ns);
  const roiBaseSegments = [];
  const segmentOutcome = new Uint8Array(ns);
  const roiRowKeep = state.roiEntered || state.roiTrim ? rowKeep.slice() : rowKeep;
  const rxCol = arenaX || activeX;
  const rzCol = arenaZ || activeZ;
  const hasRowDt = Boolean(data.rowDt);
  const rowDtCol = data.rowDt;

  for (let seg = 0; seg < ns; seg += 1) {
    if (!segmentKeep[seg]) continue;
    const targets = targetsForSegment(seg);
    const nTargets = targets.length;
    if (nTargets === 0) {
      const rows = segRows[seg];
      if (!rows) { dropSegment(seg); continue; }
      const stats = {
        firstLeft: NaN, firstRight: NaN,
        firstLeftRow: -1, firstRightRow: -1,
        leftRows: 0, rightRows: 0,
        leftSeconds: 0, rightSeconds: 0,
        rows, entered: false, hasTargets: false,
      };
      roiStats[seg] = stats;
      roiBaseSegments.push(seg);
      if (state.roiEntered) {
        dropRowSpan(seg, starts[seg], ends[seg]);
        dropSegment(seg);
      }
      continue;
    }

    let hasLeftRightTargets = false;
    const targetX = new Float64Array(nTargets);
    const targetZ = new Float64Array(nTargets);
    const targetSide = new Uint8Array(nTargets); // 1 = left, 2 = right, 0 = other
    for (let t = 0; t < nTargets; t += 1) {
      const target = targets[t];
      const tx = Number(target.x), tz = Number(target.z);
      targetX[t] = tx;
      targetZ[t] = tz;
      const sideCode = target.side === "left" ? 1 : (target.side === "right" ? 2 : 0);
      targetSide[t] = sideCode;
      if (sideCode && Number.isFinite(tx) && Number.isFinite(tz)) hasLeftRightTargets = true;
    }
    const stats = {
      firstLeft: Infinity, firstRight: Infinity,
      firstLeftRow: -1, firstRightRow: -1,
      leftRows: 0, rightRows: 0,
      leftSeconds: 0, rightSeconds: 0,
      rows: 0, entered: false,
      hasTargets: hasLeftRightTargets,
    };
    let wasInside = false, wasInsideLeft = false, wasInsideRight = false;
    let enteredAt = -1, exitAt = -1, prevRow = -1;
    const end = ends[seg], fallbackDt = medianDt;
    if (roiSpanScratchL.length < nTargets * 2) {
      roiSpanScratchL = new Float64Array(nTargets * 2);
      roiSpanScratchR = new Float64Array(nTargets * 2);
    }

    for (let row = starts[seg]; row < end; row += 1) {
      if (breakBefore && breakBefore[row]) prevRow = -1;
      if (!rowKeep[row]) { prevRow = -1; continue; }
      stats.rows += 1;
      const dt = hasRowDt ? (rowDtCol[row] > 0 ? rowDtCol[row] : 0) : fallbackDt;
      const x = rxCol[row], z = rzCol[row], tNow = timeCol[row];

      let insideAny = false, insideLeft = false, insideRight = false;
      let chordHitAny = false, leftSpanCount = 0, rightSpanCount = 0;
      let earliestLeft = Infinity, earliestRight = Infinity;

      const hasPrev = prevRow >= 0;
      const hasNext = (row + 1 < end) && !(breakBefore && breakBefore[row + 1]) && Boolean(rowKeep[row + 1]);
      const xPrev = hasPrev ? rxCol[prevRow] : 0;
      const zPrev = hasPrev ? rzCol[prevRow] : 0;
      const tPrev = hasPrev ? timeCol[prevRow] : 0;
      const linkDt = hasPrev ? Math.max(0, tNow - tPrev) : 0;
      const dxLink = x - xPrev, dzLink = z - zPrev;
      const linkLen2 = hasPrev ? dxLink * dxLink + dzLink * dzLink : 0;

      for (let ti = 0; ti < nTargets; ti += 1) {
        const tx = targetX[ti], tz = targetZ[ti], sideCode = targetSide[ti];
        const ux = x - tx, uz = z - tz;
        const d2 = ux * ux + uz * uz;
        if (d2 <= roiReach2) {
          insideAny = true;
          if (sideCode === 1) {
            insideLeft = true;
            if (!hasPrev && tNow < earliestLeft) earliestLeft = tNow;
          } else if (sideCode === 2) {
            insideRight = true;
            if (!hasPrev && tNow < earliestRight) earliestRight = tNow;
          }
        }
        if (hasPrev) {
          const rx = xPrev - tx, rz = zPrev - tz;
          const d2Prev = rx * rx + rz * rz;
          let mayIntersect = d2 <= roiReach2 || d2Prev <= roiReach2;
          if (!mayIntersect && linkLen2 > 0) {
            const proj = -(rx * dxLink + rz * dzLink);
            if (proj > 0 && proj < linkLen2 && d2Prev - (proj * proj) / linkLen2 <= roiReach2) {
              mayIntersect = true;
            }
          }
          if (mayIntersect && writeCircleChordSpan(xPrev, zPrev, x, z, tx, tz, roiReach, roiChordOut)) {
            const lo = roiChordOut[0], hi = roiChordOut[1];
            chordHitAny = true;
            const entryTime = d2Prev <= roiReach2 ? tPrev : tPrev + lo * linkDt;
            if (sideCode === 1) {
              if (d2Prev > roiReach2 && entryTime < earliestLeft) earliestLeft = entryTime;
              roiSpanScratchL[leftSpanCount * 2] = lo;
              roiSpanScratchL[leftSpanCount * 2 + 1] = hi;
              leftSpanCount += 1;
            } else if (sideCode === 2) {
              if (d2Prev > roiReach2 && entryTime < earliestRight) earliestRight = entryTime;
              roiSpanScratchR[rightSpanCount * 2] = lo;
              roiSpanScratchR[rightSpanCount * 2 + 1] = hi;
              rightSpanCount += 1;
            }
          }
        }
      }

      if (hasPrev) {
        const effLinkDt = linkDt > 0 ? linkDt : (!hasRowDt ? fallbackDt : 0);
        if (leftSpanCount > 0) {
          stats.leftSeconds += unionIntervalSpan(roiSpanScratchL, leftSpanCount) * effLinkDt;
        }
        if (rightSpanCount > 0) {
          stats.rightSeconds += unionIntervalSpan(roiSpanScratchR, rightSpanCount) * effLinkDt;
        }
      } else if (!hasNext) {
        if (insideLeft) stats.leftSeconds += dt;
        if (insideRight) stats.rightSeconds += dt;
      }

      if (insideLeft || (leftSpanCount > 0 && !wasInsideLeft)) stats.leftRows += 1;
      if (earliestLeft < stats.firstLeft) { stats.firstLeft = earliestLeft; stats.firstLeftRow = row; }

      if (insideRight || (rightSpanCount > 0 && !wasInsideRight)) stats.rightRows += 1;
      if (earliestRight < stats.firstRight) { stats.firstRight = earliestRight; stats.firstRightRow = row; }

      if ((insideAny || chordHitAny) && enteredAt < 0) enteredAt = row;
      if (!insideAny && (wasInside || chordHitAny) && exitAt < 0) {
        exitAt = hasPrev ? Math.min(end, row + 1) : row;
      }
      wasInside = insideAny;
      wasInsideLeft = insideLeft;
      wasInsideRight = insideRight;
      prevRow = row;
    }

    if (!stats.rows) { dropSegment(seg); continue; }
    stats.entered = enteredAt >= 0;
    stats.firstLeft = Number.isFinite(stats.firstLeft) ? stats.firstLeft : NaN;
    stats.firstRight = Number.isFinite(stats.firstRight) ? stats.firstRight : NaN;
    roiStats[seg] = stats;
    roiBaseSegments.push(seg);
    if (Number.isFinite(stats.firstLeft) || Number.isFinite(stats.firstRight)) {
      segmentOutcome[seg] = !Number.isFinite(stats.firstRight) || stats.firstLeft < stats.firstRight - 1e-9
        ? 1 : (!Number.isFinite(stats.firstLeft) || stats.firstRight < stats.firstLeft - 1e-9 ? 2 : 3);
    }
    if (state.roiEntered && !stats.entered) {
      dropRowSpan(seg, starts[seg], ends[seg]);
      dropSegment(seg);
    } else if (state.roiTrim && exitAt >= 0 && exitAt < ends[seg]) {
      dropRowSpan(seg, exitAt, ends[seg]);
    }
  }
  if (state.roiEntered || state.roiTrim) {
    recordAudit(
      "ROI mask",
      `${state.roiEntered ? "Reached trials only" : "All trials"}${state.roiTrim ? " · trim after exit" : ""} · radius ${roiReach.toLocaleString()}`,
    );
  } else {
    recordAudit("ROI mask", `Off · reach radius ${roiReach.toLocaleString()}`);
  }

  const visibleSegments = [];
  for (let seg = 0; seg < ns; seg += 1) {
    if (segmentKeep[seg] && segRows[seg] > 0) visibleSegments.push(seg);
    else if (segmentKeep[seg]) segmentKeep[seg] = 0;
  }
  const visibleRows = keptRows;

  let panelNames = ["All data"], panelKeys = [0];
  const segmentPanel = new Int32Array(ns); segmentPanel.fill(-1);
  if (state.groupBy === "all") {
    for (const seg of roiBaseSegments) segmentPanel[seg] = 0;
  } else {
    const field = groupField(state, categoryFields);
    const labels = groupLabels(state);
    const visibleCategories = [];
    const seenCategories = new Set();
    for (const seg of roiBaseSegments) {
      const category = field[seg];
      if (!seenCategories.has(category)) { seenCategories.add(category); visibleCategories.push(category); }
    }
    panelKeys = stablePanelKeys(state, labels, visibleCategories);
    const panelByCategory = new Map(panelKeys.map((category, index) => [category, index]));
    panelNames = panelKeys.map(category => labels[category] ?? "unknown");
    for (const seg of roiBaseSegments) {
      segmentPanel[seg] = panelByCategory.get(field[seg]) ?? -1;
    }
    if (!panelNames.length) { panelNames = ["No matching data"]; panelKeys = []; }
  }

  const animals = new Set();
  for (const seg of visibleSegments) animals.add(`${data.segmentFly[seg]}@${data.segmentVr[seg]}`);
  const durations = visibleSegments
    .map(seg => retainedTimeMaximum(seg, rowKeep))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const durationSummary = {
    median: percentile(durations, .50),
    p95: percentile(durations, .95),
    p99: percentile(durations, .99),
    max: durations.length ? durations[durations.length - 1] : 0,
  };
  const roiLeft = new Uint32Array(panelNames.length), roiRight = new Uint32Array(panelNames.length);
  for (const seg of visibleSegments) {
    const panel = segmentPanel[seg];
    if (panel < 0 || panel >= panelNames.length) continue;
    if (segmentOutcome[seg] === 1) roiLeft[panel] += 1;
    else if (segmentOutcome[seg] === 2) roiRight[panel] += 1;
  }
  const panelRois = buildPanelRoisForSpace(visibleSegments, segmentPanel, panelNames.length, roiReach);
  const result = {
    rowKeep, breakBefore, movement, segmentKeep, visibleSegments, segmentPanel, panelNames, panelKeys,
    panelCount: panelNames.length, visibleRows, animals: animals.size,
    roiStats, roiBaseSegments, roiRowKeep, segmentOutcome, panelRois,
    roiCounts: {left: roiLeft, right: roiRight}, roiReach,
    coordinateSpace: activeCoordinateSpace,
    segBounds,
    durationSummary,
    filterAudit,
    filterMs: performance.now() - started,
  };
  result.boundsSource = result;
  return result;
}

function applyCurtain(state, base) {
  const activeRings = state.ringEnabled && Array.isArray(state.rings)
    ? state.rings.map(ring => ({
      x: Number(ring.x) || 0, z: Number(ring.z) || 0,
      r: Math.max(.000001, Number(ring.r) || .000001),
    })) : [];
  if (!activeRings.length) return base;
  const started = performance.now(), requireAll = state.ringMatch === "all";
  const rowKeep = base.rowKeep.slice(), segmentKeep = base.segmentKeep.slice();
  const visibleSegments = [], roiBaseSegments = [], curtainPass = new Uint8Array(starts.length);
  let visibleRows = 0;
  const qualityRows = base.roiRowKeep || base.rowKeep;
  const segBounds = base.segBounds || getActiveSegmentBounds();
  for (const seg of base.roiBaseSegments) {
    const hits = new Uint8Array(activeRings.length);
    let hitCount = 0, previous = -1;
    const minX = segBounds.minH[seg];
    const maxX = segBounds.maxH[seg];
    const minZ = segBounds.minV[seg];
    const maxZ = segBounds.maxV[seg];
    for (let index = 0; index < activeRings.length; index += 1) {
      const ring = activeRings[index];
      if (maxX < ring.x - ring.r || minX > ring.x + ring.r
          || maxZ < ring.z - ring.r || minZ > ring.z + ring.r) hits[index] = 2;
    }
    for (let row = starts[seg]; row < ends[seg]; row += 1) {
      if (base.breakBefore?.[row]) previous = -1;
      if (!qualityRows[row]) { previous = -1; continue; }
      for (let index = 0; index < activeRings.length; index += 1) {
        if (hits[index]) continue;
        const ring = activeRings[index];
        const inside = (activeX[row] - ring.x) ** 2 + (activeZ[row] - ring.z) ** 2 <= ring.r ** 2;
        if (inside || (previous >= 0 && linkHitsRing(
          activeX[previous], activeZ[previous], activeX[row], activeZ[row], ring,
        ))) { hits[index] = 1; hitCount += 1; }
      }
      previous = row;
      if ((requireAll && hitCount === activeRings.length) || (!requireAll && hitCount > 0)) break;
    }
    const qualifies = requireAll ? hitCount === activeRings.length : hitCount > 0;
    if (qualifies) { curtainPass[seg] = 1; roiBaseSegments.push(seg); }
  }
  for (const seg of base.visibleSegments) {
    if (!curtainPass[seg]) {
      segmentKeep[seg] = 0; rowKeep.fill(0, starts[seg], ends[seg]);
      continue;
    }
    visibleSegments.push(seg);
    for (let row = starts[seg]; row < ends[seg]; row += 1) visibleRows += rowKeep[row];
  }
  const animals = new Set();
  for (const seg of visibleSegments) animals.add(`${data.segmentFly[seg]}@${data.segmentVr[seg]}`);
  const durations = visibleSegments.map(seg => retainedTimeMaximum(seg, rowKeep)).filter(Number.isFinite).sort((a, b) => a - b);
  const left = new Uint32Array(base.panelCount), right = new Uint32Array(base.panelCount);
  for (const seg of visibleSegments) {
    const panel = base.segmentPanel[seg];
    if (panel < 0 || panel >= base.panelCount) continue;
    if (base.segmentOutcome[seg] === 1) left[panel] += 1;
    else if (base.segmentOutcome[seg] === 2) right[panel] += 1;
  }
  return {
    ...base, rowKeep, segmentKeep, visibleSegments, roiBaseSegments, visibleRows, animals: animals.size,
    roiCounts: {left, right},
    durationSummary: {
      median: percentile(durations, .5), p95: percentile(durations, .95),
      p99: percentile(durations, .99), max: durations.length ? durations[durations.length - 1] : 0,
    },
    boundsSource: base,
    filterAudit: [...(base.filterAudit || []), {
      label: "Curtain observer",
      detail: `${activeRings.length} ring${activeRings.length === 1 ? "" : "s"} · ${requireAll ? "all rings" : "any ring"}`,
      segments: visibleSegments.length, rows: visibleRows,
    }],
    filterMs: base.filterMs + performance.now() - started,
  };
}

function pooledAnalysis(analysis) {
  if (lastPooledSource === analysis && lastPooledPanelKey === lastPanelKey) return lastPooledAnalysis;
  const sourceBase = analysis.boundsSource || analysis;
  const pool = (source, pooledBounds = null) => {
    const segmentPanel = new Int32Array(starts.length); segmentPanel.fill(-1);
    for (const segment of source.roiBaseSegments) segmentPanel[segment] = 0;
    const panelRois = [], seen = new Set();
    for (const roi of source.panelRois || []) {
      const key = `${Number(roi.x).toFixed(4)}|${Number(roi.z).toFixed(4)}|${roi.side}`;
      if (seen.has(key)) continue;
      seen.add(key); panelRois.push({...roi, panel: 0});
    }
    const left = Array.from(source.roiCounts?.left || []).reduce((sum, value) => sum + value, 0);
    const right = Array.from(source.roiCounts?.right || []).reduce((sum, value) => sum + value, 0);
    const result = {
      ...source, segmentPanel, panelNames: ["All visible panels"], panelKeys: [0],
      panelCount: 1, panelRois, roiCounts: {left: Uint32Array.of(left), right: Uint32Array.of(right)},
      overviewPooled: true,
    };
    result.boundsSource = pooledBounds || result;
    return result;
  };
  const pooledBase = pool(sourceBase);
  lastPooledSource = analysis; lastPooledPanelKey = lastPanelKey;
  lastPooledAnalysis = analysis === sourceBase ? pooledBase : pool(analysis, pooledBase);
  return lastPooledAnalysis;
}

function applyPanelMapping(state, analysis) {
  const ns = starts.length;
  const fields = categoryFieldsMap();
  let panelNames = ["All data"], panelKeys = [0];
  const segmentPanel = new Int32Array(ns); segmentPanel.fill(-1);
  if (state.groupBy === "all") {
    for (const seg of analysis.roiBaseSegments) segmentPanel[seg] = 0;
  } else {
    const field = groupField(state, fields);
    const labels = groupLabels(state);
    const visibleCategories = [], seenCategories = new Set();
    for (const seg of analysis.roiBaseSegments) {
      const category = field[seg];
      if (!seenCategories.has(category)) { seenCategories.add(category); visibleCategories.push(category); }
    }
    panelKeys = stablePanelKeys(state, labels, visibleCategories);
    const indices = new Map(panelKeys.map((category, index) => [category, index]));
    panelNames = panelKeys.map(category => labels[category] ?? "unknown");
    for (const seg of analysis.roiBaseSegments) segmentPanel[seg] = indices.get(field[seg]) ?? -1;
    if (!panelNames.length) { panelNames = ["No matching data"]; panelKeys = []; }
  }
  const left = new Uint32Array(panelNames.length), right = new Uint32Array(panelNames.length);
  for (const seg of analysis.visibleSegments) {
    const panel = segmentPanel[seg];
    if (panel < 0 || panel >= panelNames.length) continue;
    if (analysis.segmentOutcome[seg] === 1) left[panel] += 1;
    else if (analysis.segmentOutcome[seg] === 2) right[panel] += 1;
  }
  const panelRois = buildPanelRoisForSpace(analysis.visibleSegments, segmentPanel, panelNames.length, analysis.roiReach);
  Object.assign(analysis, {
    segmentPanel, panelNames, panelKeys, panelCount: panelNames.length,
    panelRois, roiCounts: {left, right},
  });
}
