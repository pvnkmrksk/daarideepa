import {
  compactLetters, displayUnits, escapeHtml, formatCount, formatNumber,
} from "../spatial/palette_units.js";
import {
  EChartRenderer, FONT_SANS, MARKER_OPACITY, MARKER_RIM, MARKER_RIM_WIDTH, MUTED,
  TEAL, TITLE_INK, adaptiveMarkerSize, animalColor, axisBase, boxStats,
  compactPanelLabels, densityProfile, deterministicJitter, distributionRange,
  estimateLegendRows, finalizeLegend, isPublicationMode, rangeNote, selectedMap,
  subplotSubtitleStyle, subplotTagGraphic, subplotTitleStyle, tooltipBase,
  verticalSliderZoom, visibilityKey,
} from "./base.js";

function metricScaleFor(key) {
  return key === "tortuosity" ? 1 : (displayUnits?.perData || 1);
}

function metricUnitFor(key) {
  if (key === "distance" || key === "displacement") return displayUnits?.name || "cm";
  if (key === "speed") return `${displayUnits?.name || "cm"}/s`;
  return "path / chord";
}

export function metricSummary(data, key, animalVisibility) {
  const scale = metricScaleFor(key);
  const groups = Array.from({length: data.panelCount}, () => []);
  const animalRows = Array.from({length: data.animalNames?.length || 0}, () => []);
  const allVisibleValues = [];
  for (let index = 0; index < data[key].length; index += 1) {
    const raw = data[key][index];
    if (!Number.isFinite(raw)) continue;
    const animal = data.animal[index];
    const scaled = raw * scale;
    animalRows[animal]?.push({index, value: scaled});
    if (animalVisibility?.[animal] === false) continue;
    groups[data.panel[index]]?.push(scaled);
    allVisibleValues.push(scaled);
  }
  const boxes = [], stats = [], profiles = [];
  for (let panel = 0; panel < groups.length; panel += 1) {
    const values = groups[panel].sort((a, b) => a - b);
    const summary = boxStats(values);
    stats.push(summary);
    boxes.push(summary ? summary.fullBox : [NaN, NaN, NaN, NaN, NaN]);
    const profile = densityProfile(values);
    if (profile) profiles.push({...profile, panel});
  }
  const range = key === "tortuosity"
    ? distributionRange(allVisibleValues, {zeroFloor: false, minFloor: 1})
    : distributionRange(allVisibleValues, {zeroFloor: true});
  return {boxes, stats, profiles, animalRows, range, unit: metricUnitFor(key)};
}

export class EChartsMetricsRenderer extends EChartRenderer {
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
    const visKey = `${visibilityKey(this.animalVisibility, data.animalNames?.length || 0)}|${displayUnits?.perData || 1}|${displayUnits?.name || "cm"}`;
    if (this.metricSource !== data || this.metricCacheKey !== visKey) {
      this.metricSource = data;
      this.metricCacheKey = visKey;
      this.metricCache = new Map();
    }
    const metrics = [
      ["distance", "Distance walked"],
      ["displacement", "Net displacement"],
      ["speed", "Median velocity"],
      ["tortuosity", "Local tortuosity"],
    ];
    const width = Math.max(480, this.host.clientWidth);
    const height = Math.max(540, this.host.clientHeight);
    const pub = isPublicationMode(this);
    const exportMode = Boolean(this.exportMode);
    const compact = width < 540;
    const rightLegendClear = pub ? 16 : 148;
    const legendAvailW = compact ? Math.max(120, width - 24) : Math.max(120, width - 16 - rightLegendClear);
    const pubLegendRows = pub
      ? ((data.animalNames?.length || 0) > 18
        ? 0
        : estimateLegendRows(data.animalNames, legendAvailW, {
          itemWidth: compact ? 10 : 11,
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
    const rotateLabels = data.panelCount > 3;
    const labelAngle = rotateLabels ? 22 : 0;
    const bottomClearance = rotateLabels ? (exportMode ? 72 : 68) : (exportMode ? 52 : 48);
    const topClearance = 46;
    const rightGutter = pub ? 88 : 102;
    const grid = [], xAxis = [], yAxis = [], titles = [], series = [], dataZoom = [], graphic = [];
    this._gridRects = [];
    this._defaultYRanges = [];

    metrics.forEach(([key, baseTitle], metricIndex) => {
      const col = metricIndex % 2, row = Math.floor(metricIndex / 2);
      const gridRect = {
        left: col * cellW + 64,
        top: topBand + row * cellH + topClearance,
        width: Math.max(100, cellW - rightGutter),
        height: Math.max(92, cellH - topClearance - bottomClearance),
      };
      grid.push(gridRect);
      this._gridRects.push(gridRect);
      if (pub) {
        graphic.push(subplotTagGraphic(metricIndex, col * cellW + 18, topBand + row * cellH + 5));
      }
      if (!this.metricCache.has(key)) {
        this.metricCache.set(key, metricSummary(data, key, this.animalVisibility));
      }
      const {boxes, stats, profiles, animalRows, range, unit} = this.metricCache.get(key);
      const metricStatistics = this.statistics?.metrics?.find(result => result.metric === key);
      const activeMask = stats.map(st => Boolean(st?.n));
      const letters = compactLetters(data.panelCount, metricStatistics?.pairwise || [], activeMask);
      const perCatPx = gridRect.width / Math.max(1, data.panelCount);
      const maxLabelChars = rotateLabels
        ? 26
        : Math.max(14, Math.min(28, Math.floor(perCatPx / 5.6)));
      const shortLabels = compactPanelLabels(data.panelNames || [], maxLabelChars);
      const baseX = axisBase({exportMode});

      xAxis.push({
        gridIndex: metricIndex, type: "category", data: data.panelNames, ...baseX,
        splitLine: {show: false},
        axisLabel: {
          ...baseX.axisLabel,
          rotate: labelAngle,
          margin: 8,
          lineHeight: exportMode ? 16 : 15,
          hideOverlap: true,
          formatter: (value, index) => {
            const shortName = shortLabels[index] ?? String(value ?? "");
            const count = stats[index]?.n;
            const letter = metricStatistics && letters[index] ? letters[index] : "";
            const meta = [letter, Number.isFinite(count) ? `n=${count}` : ""].filter(Boolean).join(" · ");
            return meta ? `${shortName}\n${meta}` : shortName;
          },
        },
      });
      const suppressBoundaryMax = Boolean(range.clipped || zoomState[metricIndex]);
      yAxis.push({
        gridIndex: metricIndex, type: "value", scale: true,
        ...axisBase({suppressBoundaryMax, exportMode}),
      });
      this._defaultYRanges.push(range);
      const activeRange = zoomState[metricIndex]
        ? {lower: zoomState[metricIndex].lo, upper: zoomState[metricIndex].hi}
        : range;
      dataZoom.push(verticalSliderZoom(activeRange, metricIndex, gridRect, {publication: pub}));

      const kwP = metricStatistics?.omnibus?.p;
      const kwText = Number.isFinite(kwP)
        ? (kwP < .001 ? "KW p < 0.001" : `KW p = ${kwP.toFixed(3)}`)
        : "";
      const subParts = [kwText, rangeNote(range, unit, pub)].filter(Boolean);
      titles.push({
        text: baseTitle,
        subtext: subParts.join(" · "),
        itemGap: 3,
        left: gridRect.left, top: topBand + row * cellH + 6,
        textStyle: subplotTitleStyle(),
        subtextStyle: subplotSubtitleStyle(exportMode),
      });
      const halfWidth = Math.max(12, Math.min(34, gridRect.width / Math.max(2, data.panelCount) * .28));
      const boxHalfW = Math.max(7, Math.min(20, halfWidth * .55));
      const maxGroupN = Math.max(0, ...stats.map(st => st?.n || 0));
      const obsSymbolSize = adaptiveMarkerSize(maxGroupN);
      const obsRadius = obsSymbolSize * 0.5;

      series.push({
        type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: profiles.map(profile => [profile.panel, profile.median]),
        silent: true, clip: true, z: 1,
        itemStyle: {color: TEAL, opacity: 0.16, borderColor: TEAL, borderWidth: 1.4},
        renderItem: (params, api) => {
          const profile = profiles[params.dataIndex];
          if (!profile || !params.coordSys) return null;
          const topY = params.coordSys.y;
          const bottomY = params.coordSys.y + params.coordSys.height;
          const clampY = py => Math.max(topY, Math.min(bottomY, py));
          const center = api.coord([profile.panel, profile.median])[0];
          const right = profile.points.map(([value, density]) => [
            center + density * halfWidth, clampY(api.coord([profile.panel, value])[1]),
          ]);
          const left = [...profile.points].reverse().map(([value, density]) => [
            center - density * halfWidth, clampY(api.coord([profile.panel, value])[1]),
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

      series.push({
        type: "boxplot", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: boxes, silent: false, clip: true, z: 3,
        boxWidth: [Math.max(12, boxHalfW * 1.8), Math.max(14, boxHalfW * 2)],
        itemStyle: {color: "rgba(255, 255, 255, 0.88)", borderColor: TEAL, borderWidth: 1.5},
      });

      const jitterSpan = Math.min(22, halfWidth * 1.1);
      for (let animal = 0; animal < (data.animalNames?.length || 0); animal += 1) {
        const color = animalColor(animal);
        const points = [];
        let anyClickable = false;
        for (const {index: i, value} of animalRows[animal]) {
          const seg = data.segmentIndex?.[i];
          const hasSeg = Number.isInteger(seg) && seg >= 0;
          if (hasSeg) anyClickable = true;
          points.push({
            value: [data.panel[i], value, deterministicJitter(i, data.trial[i], data.step[i], animal, jitterSpan)],
            animal: data.animalNames[animal],
            panel: data.panelNames[data.panel[i]],
            replicate: data.replicate[i],
            trial: data.trial[i],
            step: data.step[i],
            metric: baseTitle,
            unit,
            ...(hasSeg ? {seg} : {}),
          });
        }
        if (points.length) {
          series.push({
            name: data.animalNames[animal],
            type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
            data: points, encode: {x: 0, y: 1}, clip: true, z: 4,
            cursor: anyClickable ? "pointer" : "default",
            symbolSize: obsSymbolSize,
            itemStyle: {
              color,
              borderColor: MARKER_RIM,
              borderWidth: MARKER_RIM_WIDTH,
              opacity: MARKER_OPACITY,
            },
            renderItem: (params, api) => {
              const point = api.coord([api.value(0), api.value(1)]);
              if (params.coordSys && (point[1] < params.coordSys.y || point[1] > params.coordSys.y + params.coordSys.height)) {
                return null;
              }
              return {
                type: "circle",
                shape: {cx: point[0] + api.value(2), cy: point[1], r: obsRadius},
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

      const medianEntries = stats
        .map((st, panel) => (st ? {panel, ...st, panelName: data.panelNames?.[panel] || `Panel ${panel + 1}`} : null))
        .filter(Boolean);
      const medianDigits = key === "tortuosity" ? 3 : 1;
      const showMedianText = data.panelCount <= 6 && perCatPx >= 66;
      series.push({
        type: "custom", xAxisIndex: metricIndex, yAxisIndex: metricIndex,
        data: medianEntries.map(entry => ({value: [entry.panel, entry.median], ...entry, metric: baseTitle, unit})),
        silent: false, clip: false, z: 6,
        renderItem: (params, api) => {
          const entry = medianEntries[params.dataIndex];
          if (!entry || !params.coordSys) return null;
          const pt = api.coord([entry.panel, entry.median]);
          if (pt[1] < params.coordSys.y || pt[1] > params.coordSys.y + params.coordSys.height) return null;
          const bar = {
            type: "line",
            shape: {x1: pt[0] - boxHalfW - 2, y1: pt[1], x2: pt[0] + boxHalfW + 2, y2: pt[1]},
            style: {stroke: TITLE_INK, lineWidth: 2.6, lineCap: "round"},
          };
          if (!showMedianText) return bar;
          return {
            type: "group",
            children: [
              bar,
              {
                type: "text",
                style: {
                  text: formatNumber(entry.median, medianDigits),
                  x: pt[0] + boxHalfW + 6,
                  y: pt[1],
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
    });

    const rawLegend = compact
      ? {
        type: "scroll", orient: "horizontal", left: 12, right: 12,
        width: legendAvailW,
        bottom: 4, height: 22,
        pageButtonPosition: "end", pageIconSize: 10, pageTextStyle: {fontSize: 10, color: MUTED},
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11 : 10.5, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 10, itemHeight: 10, itemGap: 10,
        tooltip: {show: true},
      }
      : {
        type: "scroll", orient: "horizontal", left: 16, right: rightLegendClear,
        width: legendAvailW,
        top: 8, height: 26,
        pageButtonPosition: "end", pageIconSize: 10, pageTextStyle: {fontSize: 10, color: MUTED},
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11.5 : 11, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 11, itemHeight: 11, itemGap: 12,
        tooltip: {show: true},
      };
    const legend = finalizeLegend(rawLegend, data.animalNames, pub);

    return {
      ...this.base("trial-metrics", true, {yOnly: true}),
      title: titles,
      legend,
      ...(graphic.length ? {graphic} : {}),
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (params.seriesType === "boxplot" && Array.isArray(item)) {
            return `<b>${escapeHtml(params.name)}</b><br>Median: <b>${formatNumber(item[2], 2)}</b><br>IQR: ${formatNumber(item[1], 2)} – ${formatNumber(item[3], 2)}<br>Range: ${formatNumber(item[0], 2)} – ${formatNumber(item[4], 2)}`;
          }
          if (item.whiskerLo != null) {
            const u = item.unit ? ` ${escapeHtml(item.unit)}` : "";
            return `<b>${escapeHtml(item.panelName || params.name)}</b> (n = ${formatCount(item.n)})<br>Median: <b>${formatNumber(item.median, 2)}${u}</b><br>IQR: ${formatNumber(item.q1, 2)} – ${formatNumber(item.q3, 2)}${u}<br>Range: ${formatNumber(item.min, 2)} – ${formatNumber(item.max, 2)}${u}`;
          }
          const u = item.unit ? ` ${escapeHtml(item.unit)}` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>Replicate ${formatNumber(item.replicate, 0)} · trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}<br>${escapeHtml(item.metric)}: <b>${formatNumber(item.value?.[1], 2)}${u}</b>`;
        },
      },
      dataZoom,
      grid, xAxis, yAxis, series,
    };
  }
}
