import {
  escapeHtml, formatCount, formatNumber,
} from "../spatial/palette_units.js";
import {
  AXIS_LINE, EChartRenderer, FONT_SANS, MARKER_OPACITY, MARKER_RIM, MARKER_RIM_WIDTH,
  MUTED, TEAL, TITLE_INK, adaptiveMarkerSize, animalColor, axisBase, boxStats,
  compactPanelLabels, densityProfile, deterministicJitter, distributionRange,
  estimateLegendRows, finalizeLegend, isPublicationMode, rangeNote, selectedMap,
  subplotSubtitleStyle, subplotTagGraphic, subplotTitleStyle, tooltipBase,
  truncateLabel, verticalSliderZoom, visibilityKey,
} from "./base.js";

function normalizeRoiPayload(data) {
  const pa = data.panelAnimals || {};
  const tm = data.times || {};
  const er = data.errors || {};
  const panelNames = Array.isArray(data.panelNames) && data.panelNames.length
    ? data.panelNames
    : ["All data"];
  const panelCount = Math.max(1, Number(data.panelCount) || panelNames.length || 1);
  const paPanel = pa.panel ?? data.animalPanel ?? null;
  const tmPanel = tm.panel ?? data.timePanels ?? null;
  const erPanel = er.panel ?? data.errorPanels ?? null;
  const hasPanelIds = Boolean(
    (paPanel && paPanel.length)
    || (tmPanel && tmPanel.length)
    || (erPanel && erPanel.length),
  );
  return {
    panelCount,
    panelNames,
    animalNames: data.animalNames || [],
    multiPanel: panelCount > 1 && hasPanelIds,
    pa: {
      panel: paPanel || [],
      animal: pa.animal ?? data.animalCode ?? [],
      trials: pa.trials ?? data.animalTrials ?? [],
      leftReached: pa.leftReached ?? data.leftReachedCount ?? [],
      rightReached: pa.rightReached ?? data.rightReachedCount ?? [],
      leftFraction: pa.leftFraction ?? data.leftFraction ?? [],
      rightFraction: pa.rightFraction ?? data.rightFraction ?? [],
      leftResidence: pa.leftResidence ?? data.leftResidence ?? [],
      rightResidence: pa.rightResidence ?? data.rightResidence ?? [],
    },
    tm: {
      values: tm.values ?? data.timeValues ?? [],
      sides: tm.sides ?? data.timeSides ?? [],
      panel: tmPanel || [],
      animal: tm.animal ?? data.timeAnimals ?? [],
      trial: tm.trial ?? data.timeTrials ?? [],
      seg: tm.segmentIndex ?? data.timeSegments ?? null,
    },
    er: {
      values: er.values ?? data.errorValues ?? [],
      sides: er.sides ?? data.errorSides ?? [],
      panel: erPanel || [],
      animal: er.animal ?? data.errorAnimals ?? [],
      trial: er.trial ?? data.errorTrials ?? [],
      seg: er.segmentIndex ?? data.errorSegments ?? null,
    },
  };
}

function clampPanel(rawPanel, panelCount) {
  const p = Number(rawPanel) || 0;
  return Math.max(0, Math.min(panelCount - 1, p | 0));
}

export function roiSummary(data, animalVisibility) {
  const norm = normalizeRoiPayload(data);
  const {panelCount, panelNames, animalNames, multiPanel, pa, tm, er} = norm;
  const animalCount = animalNames.length;
  const catCount = multiPanel ? panelCount * 2 : 2;
  const animals = Array.from({length: animalCount}, () => ({
    pairs: [], time: [], error: [], timeClickable: false, errorClickable: false,
  }));

  const fracGroups = Array.from({length: catCount}, () => []);
  const resGroups = Array.from({length: catCount}, () => []);
  const timeGroups = Array.from({length: catCount}, () => []);
  const errGroups = Array.from({length: catCount}, () => []);
  const allRes = [], allTime = [];

  for (let index = 0; index < pa.animal.length; index += 1) {
    const animal = pa.animal[index];
    const panel = multiPanel ? clampPanel(pa.panel[index], panelCount) : 0;
    const leftCat = multiPanel ? panel * 2 : 0;
    const rightCat = multiPanel ? panel * 2 + 1 : 1;
    animals[animal]?.pairs.push({
      index,
      panel,
      panelName: panelNames[panel] || `Panel ${panel + 1}`,
      leftCat: multiPanel ? leftCat : "Left",
      rightCat: multiPanel ? rightCat : "Right",
      leftFraction: pa.leftFraction[index],
      rightFraction: pa.rightFraction[index],
      leftReached: pa.leftReached?.[index],
      rightReached: pa.rightReached?.[index],
      trials: pa.trials?.[index],
      leftResidence: pa.leftResidence[index],
      rightResidence: pa.rightResidence[index],
    });
    if (animalVisibility?.[animal] === false) continue;
    if (Number.isFinite(pa.leftFraction[index])) fracGroups[leftCat].push(pa.leftFraction[index]);
    if (Number.isFinite(pa.rightFraction[index])) fracGroups[rightCat].push(pa.rightFraction[index]);
    if (Number.isFinite(pa.leftResidence[index])) {
      resGroups[leftCat].push(pa.leftResidence[index]);
      allRes.push(pa.leftResidence[index]);
    }
    if (Number.isFinite(pa.rightResidence[index])) {
      resGroups[rightCat].push(pa.rightResidence[index]);
      allRes.push(pa.rightResidence[index]);
    }
  }

  const jitterWidth = multiPanel ? Math.max(6, Math.min(18, 44 / panelCount)) : 26;
  for (const [kind, src, target, collector] of [
    ["time", tm, timeGroups, allTime],
    ["error", er, errGroups, null],
  ]) {
    for (let index = 0; index < src.values.length; index += 1) {
      const animal = src.animal[index];
      const val = src.values[index];
      if (!Number.isFinite(val)) continue;
      const side = src.sides[index] ? 1 : 0;
      const rawPanel = clampPanel(src.panel[index], panelCount);
      const catIndex = multiPanel ? rawPanel * 2 + side : side;
      const jitter = deterministicJitter(index, src.trial[index], side, animal, jitterWidth);
      const seg = src.seg?.[index];
      const hasSeg = Number.isInteger(seg) && seg >= 0;
      const bucket = animals[animal];
      if (bucket) {
        if (hasSeg) bucket[`${kind}Clickable`] = true;
        bucket[kind].push({
          value: [catIndex, val, jitter],
          sideLabel: side ? "Right" : "Left",
          animal: animalNames[animal] || `Animal ${animal + 1}`,
          panel: panelNames[rawPanel] || `Panel ${rawPanel + 1}`,
          trial: src.trial[index],
          metric: kind === "time" ? "Time to first reach" : "Heading error",
          ...(hasSeg ? {seg} : {}),
        });
      }
      if (animalVisibility?.[animal] !== false) {
        target[catIndex].push(val);
        if (collector) collector.push(val);
      }
    }
  }

  const makeStats = groups => groups.map((arr, catIndex) => {
    const side = catIndex % 2;
    const panel = multiPanel ? Math.floor(catIndex / 2) : 0;
    const fullPanel = panelNames[panel] || `Panel ${panel + 1}`;
    const label = multiPanel
      ? `${fullPanel} · ${side ? "Right" : "Left"}`
      : (side ? "Right" : "Left");
    const sorted = arr.slice().sort((a, b) => a - b);
    const summary = boxStats(sorted);
    const profile = sorted.length >= 4 ? densityProfile(sorted) : null;
    return summary
      ? {catIndex, side, panel, label, profile, ...summary}
      : {catIndex, side, panel, label, profile: null, n: 0};
  });

  return {
    norm,
    catCount,
    animals,
    groupStats: [
      makeStats(fracGroups),
      makeStats(resGroups),
      makeStats(timeGroups),
      makeStats(errGroups),
    ],
    ranges: [
      {lower: 0, upper: 1.04, dataMin: 0, dataMax: 1.04, clipped: 0},
      distributionRange(allRes, {zeroFloor: true}),
      distributionRange(allTime, {zeroFloor: true}),
      {lower: -180, upper: 180, dataMin: -180, dataMax: 180, clipped: 0},
    ],
  };
}

function buildFirstReachNote(data, norm) {
  if (!data.choice?.length) {
    return "Per animal · reaching trials / all trials";
  }
  if (norm.multiPanel && data.choice.length > 1) {
    const parts = [];
    const limit = Math.min(data.choice.length, 4);
    for (let p = 0; p < limit; p += 1) {
      const c = data.choice[p] || {};
      const name = truncateLabel(norm.panelNames[p] || `P${p + 1}`, 14);
      parts.push(`${name}: ${Number(c.left) || 0}L/${Number(c.right) || 0}R`);
    }
    if (data.choice.length > limit) parts.push(`+${data.choice.length - limit} more`);
    return `First reach · ${parts.join(" · ")}`;
  }
  const choice = (data.choice || []).reduce((total, result) => {
    for (const field of ["left", "right", "ambiguous", "neither"]) total[field] += Number(result[field]) || 0;
    return total;
  }, {left: 0, right: 0, ambiguous: 0, neither: 0});
  return `First: ${choice.left} left · ${choice.right} right · ${choice.ambiguous} tied · ${choice.neither} neither`;
}

export class EChartsRoiRenderer extends EChartRenderer {
  constructor(host) {
    super(host);
    this.installPerGridWheelZoom();
  }
  onVisibilityMutated() { this.draw(true); }
  draw(preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.draw(preserveZoom);
  }
  setData(data, preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.setData(data, preserveZoom);
  }
  option() {
    const data = this.data;
    const zoomState = (this._yZoomState ||= []);
    const visKey = visibilityKey(this.animalVisibility, data.animalNames?.length || 0);
    const labelKey = JSON.stringify([data.panelCount, data.panelNames, data.animalNames, visKey]);
    if (this.roiSource !== data || this.roiLabelKey !== labelKey) {
      this.roiSource = data;
      this.roiLabelKey = labelKey;
      this.roiCache = roiSummary(data, this.animalVisibility);
    }
    const {norm, catCount, animals, groupStats, ranges} = this.roiCache;
    const {multiPanel, panelCount, panelNames} = norm;
    const width = Math.max(480, this.host.clientWidth);
    const height = Math.max(520, this.host.clientHeight);
    const pub = isPublicationMode(this);
    const exportMode = Boolean(this.exportMode);
    const compact = width < 540;
    const rightLegendClear = pub ? 16 : 148;
    const legendAvailW = compact ? Math.max(120, width - 24) : Math.max(120, width - 16 - rightLegendClear);
    const pubLegendRows = pub
      ? ((norm.animalNames.length || 0) > 18
        ? 0
        : estimateLegendRows(norm.animalNames, legendAvailW, {
          itemWidth: compact ? 12 : 14,
          itemGap: compact ? 10 : 12,
          fontSize: exportMode ? 11.5 : 11,
        }))
      : 1;
    const extraLegendH = pub && pubLegendRows > 1 ? (pubLegendRows - 1) * 19 : 0;
    const topBand = (pub && pubLegendRows === 0)
      ? 14
      : ((compact ? 34 : 44) + (compact ? 0 : extraLegendH));
    const legendReserve = compact ? ((pub && pubLegendRows === 0) ? 4 : (28 + extraLegendH)) : 0;
    const cellW = width / 2;
    const cellH = (height - topBand - legendReserve) / 2;
    const rotateLabels = multiPanel && catCount > 4;
    const labelAngle = rotateLabels ? 22 : 0;
    const bottomClearance = rotateLabels ? (exportMode ? 70 : 66) : (exportMode ? 56 : 52);
    const topClearance = 46;
    const rightGutter = pub ? 108 : 114;
    const gridWidth = Math.max(100, cellW - rightGutter);
    const perCatPx = gridWidth / Math.max(2, catCount);
    const maxPanelChars = rotateLabels
      ? 20
      : (catCount <= 4
        ? Math.max(16, Math.min(26, Math.floor((perCatPx - 18) / 5.0)))
        : Math.max(10, Math.min(20, Math.floor((perCatPx - 20) / 5.5))));
    const shortPanels = compactPanelLabels(
      Array.from({length: panelCount}, (_, p) => panelNames[p] || `Panel ${p + 1}`),
      maxPanelChars,
    );

    const categories = multiPanel
      ? Array.from({length: catCount}, (_, catIdx) => {
        const p = Math.floor(catIdx / 2);
        return `${shortPanels[p]} · ${catIdx % 2 ? "R" : "L"}`;
      })
      : ["Left", "Right"];

    const titlesText = [
      "Fraction ever reaching",
      "Residence seconds / trial",
      "Time to first reach (s)",
      "Heading error (°)",
    ];
    const firstReachNote = buildFirstReachNote(data, norm);
    const visibleAnimalCount = norm.animalNames.filter((_, idx) => this.animalVisibility?.[idx] !== false).length;
    const totalTimeN = groupStats[2].reduce((sum, st) => sum + (st?.n || 0), 0);
    const totalErrN = groupStats[3].reduce((sum, st) => sum + (st?.n || 0), 0);
    const pubSubtitles = [
      firstReachNote,
      [visibleAnimalCount ? `n = ${formatCount(visibleAnimalCount)} animals` : "", rangeNote(ranges[1], "s", true)].filter(Boolean).join(" · "),
      [totalTimeN ? `n = ${formatCount(totalTimeN)}` : "", rangeNote(ranges[2], "s", true)].filter(Boolean).join(" · "),
      [totalErrN ? `n = ${formatCount(totalErrN)}` : "", "−180° to +180°"].filter(Boolean).join(" · "),
    ];
    const grid = [], xAxis = [], yAxis = [], titles = [], series = [], dataZoom = [], graphic = [];
    this._gridRects = [];
    this._defaultYRanges = [];

    for (let index = 0; index < 4; index += 1) {
      const col = index % 2, row = Math.floor(index / 2);
      const gridRect = {
        left: col * cellW + 64,
        top: topBand + row * cellH + topClearance,
        width: gridWidth,
        height: Math.max(92, cellH - topClearance - bottomClearance),
      };
      grid.push(gridRect);
      this._gridRects.push(gridRect);
      if (pub) {
        graphic.push(subplotTagGraphic(index, col * cellW + 18, topBand + row * cellH + 5));
      }
      this._defaultYRanges.push(ranges[index]);
      const activeRange = zoomState[index]
        ? {lower: zoomState[index].lo, upper: zoomState[index].hi}
        : ranges[index];
      dataZoom.push(verticalSliderZoom(activeRange, index, gridRect, {publication: pub}));

      const baseX = axisBase({exportMode});
      xAxis.push({
        gridIndex: index, type: "category", data: categories, ...baseX,
        splitLine: {show: false},
        axisLabel: {
          ...baseX.axisLabel,
          rotate: labelAngle,
          interval: 0,
          hideOverlap: catCount > 8,
          margin: 8,
          lineHeight: exportMode ? 15.5 : 14.5,
          formatter: (value, catIdx) => {
            const count = groupStats[index]?.[catIdx]?.n;
            if (!rotateLabels && Number.isFinite(count) && count > 0) {
              return `${value}\nn=${count}`;
            }
            return value;
          },
        },
      });
      const suppressBoundaryMax = Boolean(ranges[index].clipped || zoomState[index]);
      const baseY = axisBase({suppressBoundaryMax, exportMode});
      yAxis.push({
        gridIndex: index, type: "value", scale: true, ...baseY,
        ...(index === 0 ? {axisLabel: {...baseY.axisLabel, formatter: value => `${formatNumber(value * 100, 0)}%`}} : {}),
        ...(index === 3 ? {
          min: -180, max: 180,
          ...(zoomState[3] ? {} : {interval: 90}),
          axisLabel: {...baseY.axisLabel, showMinLabel: true, showMaxLabel: true, formatter: value => `${formatNumber(value, 0)}°`},
        } : {}),
      });
      titles.push({
        text: titlesText[index],
        subtext: pub ? pubSubtitles[index] : (index === 0 ? firstReachNote : rangeNote(ranges[index], "", false)),
        itemGap: 3,
        left: gridRect.left, top: topBand + row * cellH + 6,
        textStyle: subplotTitleStyle(),
        subtextStyle: subplotSubtitleStyle(exportMode),
      });

      if (multiPanel && panelCount > 1) {
        const boundaries = Array.from({length: panelCount - 1}, (_, b) => b + 1);
        series.push({
          type: "custom", xAxisIndex: index, yAxisIndex: index,
          silent: true, clip: true, z: 1,
          data: boundaries.map(p => [2 * p, 0]),
          renderItem: (params, api) => {
            if (!params.coordSys) return null;
            const p = boundaries[params.dataIndex];
            const xPrev = api.coord([2 * p - 1, 0])[0];
            const xCurr = api.coord([2 * p, 0])[0];
            const midX = (xPrev + xCurr) * 0.5;
            return {
              type: "line",
              shape: {
                x1: midX, y1: params.coordSys.y,
                x2: midX, y2: params.coordSys.y + params.coordSys.height,
              },
              style: {stroke: "rgba(22, 36, 32, 0.14)", lineWidth: 1, lineDash: [4, 4]},
            };
          },
        });
      }
    }

    const maxTimeGroupN = Math.max(0, ...groupStats[2].map(st => st?.n || 0));
    const maxErrGroupN = Math.max(0, ...groupStats[3].map(st => st?.n || 0));
    const timeSymbolSize = adaptiveMarkerSize(maxTimeGroupN);
    const errSymbolSize = adaptiveMarkerSize(maxErrGroupN);
    const timeRadius = timeSymbolSize * 0.5;
    const errRadius = errSymbolSize * 0.5;
    const pairedDotStyle = color => ({
      color,
      borderColor: MARKER_RIM,
      borderWidth: 0.9,
      opacity: 0.88,
    });

    for (let animal = 0; animal < (norm.animalNames.length || 0); animal += 1) {
      const name = norm.animalNames[animal], color = animalColor(animal);
      const {pairs, time, error, timeClickable, errorClickable} = animals[animal];
      for (const pair of pairs) {
        series.push({
          name, type: "line", xAxisIndex: 0, yAxisIndex: 0, clip: true, z: 4,
          data: [
            {
              value: [pair.leftCat, pair.leftFraction],
              sideLabel: "Left", animal: name, panel: pair.panelName,
              metric: "Fraction ever reaching",
              reached: pair.leftReached, trials: pair.trials, fraction: true,
            },
            {
              value: [pair.rightCat, pair.rightFraction],
              sideLabel: "Right", animal: name, panel: pair.panelName,
              metric: "Fraction ever reaching",
              reached: pair.rightReached, trials: pair.trials, fraction: true,
            },
          ],
          symbol: "circle",
          symbolSize: 5.8,
          itemStyle: pairedDotStyle(color),
          lineStyle: {color, opacity: 0.36, width: 1.15},
        });
        series.push({
          name, type: "line", xAxisIndex: 1, yAxisIndex: 1, clip: true, z: 4,
          data: [
            {
              value: [pair.leftCat, pair.leftResidence],
              sideLabel: "Left", animal: name, panel: pair.panelName,
              metric: "Residence seconds / trial",
            },
            {
              value: [pair.rightCat, pair.rightResidence],
              sideLabel: "Right", animal: name, panel: pair.panelName,
              metric: "Residence seconds / trial",
            },
          ],
          symbol: "circle",
          symbolSize: 5.8,
          itemStyle: pairedDotStyle(color),
          lineStyle: {color, opacity: 0.36, width: 1.15},
        });
      }
      if (time.length) {
        series.push({
          name, type: "custom", xAxisIndex: 2, yAxisIndex: 2, data: time, encode: {x: 0, y: 1},
          clip: true, z: 4, cursor: timeClickable ? "pointer" : "default",
          symbolSize: timeSymbolSize,
          itemStyle: {
            color,
            borderColor: MARKER_RIM,
            borderWidth: MARKER_RIM_WIDTH,
            opacity: MARKER_OPACITY,
          },
          renderItem: (params, api) => {
            const pt = api.coord([api.value(0), api.value(1)]);
            if (params.coordSys && (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height)) return null;
            return {
              type: "circle",
              shape: {cx: pt[0] + api.value(2), cy: pt[1], r: timeRadius},
              style: {
                fill: color,
                stroke: MARKER_RIM,
                lineWidth: MARKER_RIM_WIDTH,
                opacity: MARKER_OPACITY,
              },
            };
          },
        });
      }
      if (error.length) {
        series.push({
          name, type: "custom", xAxisIndex: 3, yAxisIndex: 3, data: error, encode: {x: 0, y: 1},
          clip: true, z: 4, cursor: errorClickable ? "pointer" : "default",
          symbolSize: errSymbolSize,
          itemStyle: {
            color,
            borderColor: MARKER_RIM,
            borderWidth: MARKER_RIM_WIDTH,
            opacity: MARKER_OPACITY,
          },
          renderItem: (params, api) => {
            const pt = api.coord([api.value(0), api.value(1)]);
            if (params.coordSys && (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height)) return null;
            return {
              type: "circle",
              shape: {cx: pt[0] + api.value(2), cy: pt[1], r: errRadius},
              style: {
                fill: color,
                stroke: MARKER_RIM,
                lineWidth: MARKER_RIM_WIDTH,
                opacity: MARKER_OPACITY,
              },
            };
          },
        });
      }
    }

    for (let index = 0; index < 4; index += 1) {
      const panelStats = groupStats[index];
      const violinHalfW = Math.max(8, Math.min(28, perCatPx * 0.28));
      const boxHalfW = Math.max(6, Math.min(24, perCatPx * 0.16));
      const violinStats = panelStats.filter(st => st.profile);
      if (violinStats.length) {
        series.push({
          type: "custom", xAxisIndex: index, yAxisIndex: index,
          silent: true, clip: true, z: 1,
          itemStyle: {color: TEAL, opacity: 0.16, borderColor: TEAL, borderWidth: 1.4},
          data: violinStats.map(st => [st.catIndex, st.median]),
          renderItem: (params, api) => {
            const st = violinStats[params.dataIndex];
            if (!st?.profile || !params.coordSys) return null;
            const topY = params.coordSys.y;
            const bottomY = params.coordSys.y + params.coordSys.height;
            const clampY = py => Math.max(topY, Math.min(bottomY, py));
            const center = api.coord([st.catIndex, st.median])[0];
            const right = st.profile.points.map(([val, dens]) => [
              center + dens * violinHalfW, clampY(api.coord([st.catIndex, val])[1]),
            ]);
            const left = [...st.profile.points].reverse().map(([val, dens]) => [
              center - dens * violinHalfW, clampY(api.coord([st.catIndex, val])[1]),
            ]);
            return {
              type: "polygon",
              shape: {points: [...right, ...left]},
              style: {
                fill: "rgba(11, 118, 108, 0.16)",
                stroke: "rgba(11, 118, 108, 0.68)",
                lineWidth: 1.4,
                lineJoin: "round",
              },
            };
          },
        });
      }

      series.push({
        type: "boxplot", xAxisIndex: index, yAxisIndex: index, silent: false, clip: true, z: 2,
        boxWidth: [Math.max(9, boxHalfW * 1.6), Math.max(11, boxHalfW * 2)],
        itemStyle: {color: "rgba(255, 255, 255, 0.86)", borderColor: TEAL, borderWidth: 1.5},
        ...(index === 3 ? {
          markLine: {
            silent: true,
            symbol: ["none", "none"],
            animation: false,
            lineStyle: {color: AXIS_LINE, width: 1.15, type: "dashed", opacity: 0.5},
            label: {show: false},
            data: [{yAxis: 0}],
          },
        } : {}),
        data: panelStats.map(st => st.n
          ? {value: st.tukeyBox, ...st, panelName: st.label, isPercent: index === 0}
          : {value: [NaN, NaN, NaN, NaN, NaN], n: 0, panelName: st.label}),
      });

      const validStats = panelStats.filter(st => st.n > 0);
      const showInlineMedian = perCatPx >= 68;
      const formatRoiMed = val => (index === 0 ? `${formatNumber(val * 100, 1)}%`
        : (index === 3 ? `${formatNumber(val, 1)}°` : `${formatNumber(val, 2)}s`));
      series.push({
        type: "custom", xAxisIndex: index, yAxisIndex: index, silent: showInlineMedian, clip: false, z: 6,
        data: validStats.map(st => ({
          value: [st.catIndex, st.median],
          ...st,
          panelName: st.label,
          isPercent: index === 0,
        })),
        renderItem: (params, api) => {
          const st = validStats[params.dataIndex];
          if (!st || !params.coordSys) return null;
          const pt = api.coord([st.catIndex, st.median]);
          if (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height) return null;
          const bar = {
            type: "line",
            shape: {x1: pt[0] - boxHalfW - 2, y1: pt[1], x2: pt[0] + boxHalfW + 2, y2: pt[1]},
            style: {stroke: TITLE_INK, lineWidth: 2.6, lineCap: "round"},
          };
          if (!showInlineMedian) return bar;
          const labelY = Math.max(
            params.coordSys.y + 8,
            Math.min(pt[1], params.coordSys.y + params.coordSys.height - 9),
          );
          const labelText = formatRoiMed(st.median);
          const rawX = pt[0] + boxHalfW + 5;
          const maxRight = params.coordSys.x + params.coordSys.width + (pub ? 40 : 28);
          const textW = labelText.length * (exportMode ? 6.4 : 6.0);
          const textX = Math.min(rawX, Math.max(pt[0] + 4, maxRight - textW));
          return {
            type: "group",
            children: [
              bar,
              {
                type: "text",
                style: {
                  text: labelText,
                  x: textX,
                  y: labelY,
                  fill: TITLE_INK,
                  font: `600 ${exportMode ? 10.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`,
                  textAlign: "left",
                  textVerticalAlign: "middle",
                  stroke: "rgba(255,255,255,0.92)",
                  lineWidth: 3,
                },
              },
            ],
          };
        },
      });
    }

    const rawLegend = compact
      ? {
        type: "scroll", left: 12, right: 12,
        width: legendAvailW,
        bottom: 4, height: 22,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11 : 10.5, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 12, itemHeight: 7, itemGap: 10,
      }
      : {
        type: "scroll", left: 16, right: rightLegendClear,
        width: legendAvailW,
        top: 8, height: 24,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11.5 : 11, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 14, itemHeight: 8, itemGap: 12,
      };
    const legend = finalizeLegend(rawLegend, norm.animalNames, pub);

    return {
      ...this.base("roi-outcomes", true, {yOnly: true}),
      title: titles,
      legend,
      ...(graphic.length ? {graphic} : {}),
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (params.seriesType === "boxplot" || item.whiskerLo != null) {
            const fmt = v => item.isPercent ? `${formatNumber(v * 100, 1)}%` : formatNumber(v, 2);
            return `<b>${escapeHtml(item.panelName || params.name)}</b> (n = ${formatCount(item.n)})<br>Median: <b>${fmt(item.median)}</b><br>IQR: ${fmt(item.q1)} – ${fmt(item.q3)}<br>Range: ${fmt(item.min)} – ${fmt(item.max)}`;
          }
          const trial = Number.isFinite(item.trial) ? `<br>Trial ${formatNumber(item.trial, 0)}` : "";
          const sideLabel = item.sideLabel || item.value?.[0];
          const value = item.fraction ? `${formatNumber(item.value?.[1] * 100, 1)}%` : formatNumber(item.value?.[1], 2);
          const count = item.fraction && Number.isFinite(item.reached) && Number.isFinite(item.trials)
            ? `<br>${formatCount(item.reached)} / ${formatCount(item.trials)} trials · each side counted independently` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}${trial}<br>${escapeHtml(item.metric)} · ${escapeHtml(sideLabel)}: <b>${value}</b>${count}`;
        },
      },
      dataZoom,
      grid, xAxis, yAxis, series,
    };
  }
}
