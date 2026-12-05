import {
  NATIVE_PALETTE, SEQUENTIAL_BAR, autoColumns, circularMedianAngle,
  compactLetters, escapeHtml, formatCount, formatNumber, formatResultant,
  quantile, significanceStars,
} from "../spatial/palette_units.js";
import {
  AXIS_LINE, CORAL, EChartRenderer, FONT_SANS, GRID, LABEL_INK, MARKER_OPACITY,
  MARKER_RIM, MARKER_RIM_WIDTH, MUTED, SUBTLE, TITLE_INK, animalColor,
  compactPanelLabels, estimateLegendRows, finalizeLegend, isPublicationMode,
  paletteColor, selectedMap, subplotSubtitleStyle, subplotTagGraphic,
  subplotTitleStyle, tooltipBase, truncateLabel,
} from "./base.js";

function zeroCenteredSectorIndex(angleDeg, bins) {
  const halfBin = 180 / bins;
  const shifted = (((angleDeg + 180 + halfBin) % 360) + 360) % 360;
  return Math.max(0, Math.min(bins - 1, Math.floor(shifted / 360 * bins)));
}

function zeroCenteredSectorAngle(bin, bins) {
  return -180 + bin * 360 / bins;
}

export class EChartsPolarRenderer extends EChartRenderer {
  constructor(host) {
    super(host);
    this.radialMax = 1;
    this.densityRadialZoom = 1;
    this.radialZoomEnabled = true;
    host.addEventListener("wheel", event => {
      if (event.shiftKey || !this.radialZoomEnabled || !this.data) return;
      const count = Math.max(1, this.data.panelCount);
      const cols = autoColumns(count, this.data.columns), rows = Math.ceil(count / cols);
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      const compact = Math.max(300, host.clientWidth) < 540;
      const top = compact ? 38 : 56;
      const bottom = compact ? 32 : 0;
      const cellW = Math.max(300, host.clientWidth) / cols;
      const cellH = (Math.max(300, host.clientHeight) - top - bottom) / rows;
      let inside = false;
      for (let panel = 0; panel < count; panel += 1) {
        const col = panel % cols, row = Math.floor(panel / cols);
        const cx = col * cellW + cellW / 2, cy = top + row * cellH + cellH * .54;
        const radius = Math.max(36, Math.min(cellW, cellH) * .38) + 12;
        if (Math.hypot(x - cx, y - cy) <= radius) { inside = true; break; }
      }
      if (!inside) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? .82 : 1 / .82;
      if ((this.data.mode || "vectors") === "vectors") {
        this.radialMax = Math.max(.1, Math.min(1, this.radialMax * factor));
      } else {
        this.densityRadialZoom = Math.max(.15, Math.min(2, this.densityRadialZoom * factor));
      }
      this.draw();
    }, {passive: false});
    host.addEventListener("dblclick", () => {
      if (!this.radialZoomEnabled) return;
      this.radialMax = 1;
      this.densityRadialZoom = 1;
      this.draw();
    });
  }
  setRadialZoomEnabled(value) { this.radialZoomEnabled = !!value; }
  resetZoom() {
    this.radialMax = 1;
    this.densityRadialZoom = 1;
    if (this.data) this.draw();
  }
  onVisibilityMutated() { this.draw(); }
  setAnimalVisibility(value) {
    const next = value ? [...value] : null;
    if (JSON.stringify(next) === JSON.stringify(this.animalVisibility)) return;
    this.animalVisibility = next;
    this.draw();
  }
  _visibleStats(data) {
    const count = Math.max(1, data.panelCount);
    const popSin = new Float64Array(count);
    const popCos = new Float64Array(count);
    const popWeight = new Float64Array(count);
    const anglesByPanel = Array.from({length: count}, () => []);
    const rsByPanel = Array.from({length: count}, () => []);
    for (let i = 0; i < data.angle.length; i += 1) {
      const a = data.angle[i], rr = data.r[i];
      if (!Number.isFinite(a) || !Number.isFinite(rr)) continue;
      if (data.sample[i] > this.fraction) continue;
      if (this.animalVisibility?.[data.animal[i]] === false) continue;
      const p = data.panel[i];
      const w = data.weight ? Math.max(1e-6, data.weight[i]) : 1;
      const rad = a * Math.PI / 180;
      popSin[p] += w * rr * Math.sin(rad);
      popCos[p] += w * rr * Math.cos(rad);
      popWeight[p] += w;
      anglesByPanel[p].push(a);
      rsByPanel[p].push(rr);
    }
    const stats = [];
    for (let p = 0; p < count; p += 1) {
      const n = anglesByPanel[p].length;
      const meanR = popWeight[p] > 0 ? Math.hypot(popSin[p], popCos[p]) / popWeight[p] : NaN;
      const meanAngle = Number.isFinite(meanR) && meanR > 1e-12
        ? Math.atan2(popSin[p], popCos[p]) * 180 / Math.PI : NaN;
      const medianAngle = n ? circularMedianAngle(anglesByPanel[p], meanAngle) : NaN;
      const sortedR = rsByPanel[p].slice().sort((a, b) => a - b);
      const medianR = n ? quantile(sortedR, .5) : NaN;
      stats.push({meanAngle, meanR: Number.isFinite(meanR) ? meanR : NaN, medianAngle, medianR, n});
    }
    return stats;
  }
  option() {
    const data = this.data;
    const pub = isPublicationMode(this);
    const exportMode = Boolean(this.exportMode);
    const count = Math.max(1, data.panelCount);
    const cols = autoColumns(count, data.columns), rows = Math.ceil(count / cols);
    const scale = data.colorScale;
    const rightReserve = scale ? 68 : 0;
    const rawHostW = Math.max(320, this.host.clientWidth);
    const compact = rawHostW < 540;
    const width = Math.max(260, rawHostW - rightReserve);
    const height = Math.max(320, this.host.clientHeight);
    const mode = data.mode || "vectors";
    const rightClear = pub ? (scale ? 74 : 14) : (scale ? 156 : 140);
    const legendAvailW = compact
      ? Math.max(120, rawHostW - 10 - (scale ? 74 : 10))
      : Math.max(120, rawHostW - 14 - rightClear);
    const estLegendItems = mode === "vectors" ? ((data.animalNames?.length || 0) + 2) : 0;
    const pubLegendRows = (pub && mode === "vectors")
      ? (estLegendItems > 18
        ? 1
        : estimateLegendRows(
          [...(data.animalNames || []), "Population mean", "Circular median"],
          legendAvailW,
          {itemWidth: compact ? 9 : 10, itemGap: compact ? 10 : 12, fontSize: exportMode ? 11.5 : 10.5},
        ))
      : 1;
    const extraLegendH = (pub && mode === "vectors") ? Math.max(0, pubLegendRows - 1) * 19 : 0;
    const top = (pub ? (compact ? 42 : 66) : (compact && mode === "vectors" ? 38 : 56)) + (compact ? 0 : extraLegendH);
    const bottom = (pub ? (compact ? 36 : 22) : (compact && mode === "vectors" ? 32 : 0)) + (compact ? extraLegendH : 0);
    const cellW = width / cols, cellH = (height - top - bottom) / rows;
    const polar = [], angleAxis = [], radiusAxis = [], titles = [], panelTags = [];
    const visibleStats = this._visibleStats(data);
    const activeDirectionalMask = Array.from({length: count}, (_, p) => {
      const ray = this.statistics?.rayleigh?.find(result => result.panel === p);
      return ray ? (ray.n > 0 && ray.p < .05) : (visibleStats[p]?.n > 0);
    });
    const circularLetters = compactLetters(count, this.statistics?.circularPairwise || [], activeDirectionalMask);
    const radialMax = Number.isFinite(this.radialMax) ? this.radialMax : 1;
    const densityZoom = Number.isFinite(this.densityRadialZoom) ? this.densityRadialZoom : 1;
    const rStep = radialMax / 4;
    const rDigits = rStep >= 0.2 ? 2 : 3;
    const showTags = pub && !this.suppressSubplotTags && count > 1;
    const maxTitleChars = Math.max(16, Math.floor((cellW - (showTags ? 38 : 24)) / 6.2));
    const shortTitles = compactPanelLabels(
      Array.from({length: count}, (_, p) => data.panelNames?.[p] || "All data"),
      maxTitleChars,
    );

    for (let panel = 0; panel < count; panel += 1) {
      const col = panel % cols, row = Math.floor(panel / cols);
      const panelRadius = exportMode
        ? Math.max(38, Math.min(cellW * .35, (cellH - 50) * .39))
        : Math.max(36, Math.min(cellW * .38, (cellH - 36) * .41));
      polar.push({
        center: [col * cellW + cellW / 2, top + row * cellH + cellH * (pub ? .56 : .54)],
        radius: panelRadius,
      });
      if (showTags) {
        panelTags.push(subplotTagGraphic(panel, col * cellW + 12, top + row * cellH + 2));
      }
      angleAxis.push({
        polarIndex: panel, type: "value", min: -180, max: 180, interval: 45,
        startAngle: -90, clockwise: true,
        axisTick: {
          show: true,
          inside: false,
          length: 4,
          lineStyle: {color: AXIS_LINE, width: 1.1},
        },
        axisLabel: {
          color: LABEL_INK,
          fontFamily: FONT_SANS,
          fontSize: exportMode ? 12 : (compact ? 10 : 11),
          margin: 7,
          hideOverlap: true,
          formatter: value => (value === 180 ? "" : (value === -180 ? "180°" : `${value}°`)),
        },
        axisLine: {show: true, lineStyle: {color: AXIS_LINE, width: 1.2}},
        splitLine: {show: true, lineStyle: {color: GRID, width: 0.9, type: [3, 3]}},
      });
      radiusAxis.push({
        polarIndex: panel, type: "value", min: 0, max: radialMax, interval: rStep,
        splitNumber: 4,
        axisLabel: {
          color: SUBTLE,
          fontFamily: FONT_SANS,
          fontSize: exportMode ? 10.5 : 9.5,
          showMinLabel: false,
          showMaxLabel: false,
          margin: 5,
          align: "left",
          formatter: value => formatResultant(value, rDigits),
        },
        axisLine: {show: false},
        axisTick: {show: false},
        splitLine: {show: true, lineStyle: {color: "rgba(22, 36, 32, 0.08)", width: 0.95, type: [3, 3]}},
      });
      const rayleigh = this.statistics?.rayleigh?.find(result => result.panel === panel);
      const annotation = rayleigh?.n > 0 && rayleigh?.p < .05
        ? `  ${circularLetters[panel] || ""}${significanceStars(rayleigh.p)}` : "";
      const st = visibleStats[panel];
      const subParts = [];
      if (st?.n) {
        subParts.push(`n=${st.n}`);
        if (Number.isFinite(st.meanAngle)) subParts.push(`mean ${formatNumber(st.meanAngle, 1)}° (R=${formatResultant(st.meanR, 2)})`);
        if (Number.isFinite(st.medianAngle)) subParts.push(`med ${formatNumber(st.medianAngle, 1)}°`);
      }
      const panelTitle = shortTitles[panel];
      titles.push({
        text: `${panelTitle}${annotation}`,
        subtext: subParts.join(" · "),
        itemGap: 2,
        left: col * cellW + (showTags ? 28 : 14),
        top: top + row * cellH + 2,
        textStyle: subplotTitleStyle(),
        subtextStyle: subplotSubtitleStyle(exportMode),
      });
    }

    if (mode !== "vectors") {
      const bins = mode === "histogram" ? 36 : data.densityBins;
      const counts = Array.from({length: count}, () => new Float64Array(bins));
      if (mode === "histogram") {
        for (let index = 0; index < data.angle.length; index += 1) {
          if (!Number.isFinite(data.angle[index])) continue;
          if (data.sample[index] > this.fraction || this.animalVisibility?.[data.animal[index]] === false) continue;
          const bin = zeroCenteredSectorIndex(data.angle[index], bins);
          counts[data.panel[index]][bin] += 1;
        }
      } else {
        const animalCount = Math.max(1, data.animalNames?.length || 1);
        for (let panel = 0; panel < count; panel += 1) for (let animal = 0; animal < animalCount; animal += 1) {
          if (this.animalVisibility?.[animal] === false) continue;
          const offset = (panel * animalCount + animal) * bins;
          for (let bin = 0; bin < bins; bin += 1) counts[panel][bin] += data.headingDensity[offset + bin] || 0;
        }
      }
      let maximum = 0;
      for (let panel = 0; panel < count; panel += 1) {
        if (mode === "density") {
          const source = counts[panel], smoothed = new Float64Array(bins);
          const kernel = [1, 4, 7, 10, 7, 4, 1], kernelTotal = 34;
          for (let bin = 0; bin < bins; bin += 1) for (let shift = -3; shift <= 3; shift += 1) {
            smoothed[bin] += source[(bin + shift + bins) % bins] * kernel[shift + 3] / kernelTotal;
          }
          counts[panel] = smoothed;
        }
        const total = counts[panel].reduce((sum, value) => sum + value, 0);
        if (total > 0) for (let bin = 0; bin < bins; bin += 1) {
          counts[panel][bin] = counts[panel][bin] / total * 100;
          maximum = Math.max(maximum, counts[panel][bin]);
        }
      }
      const scaledMax = Math.max(1, maximum * 1.12 * densityZoom);
      for (const axis of radiusAxis) Object.assign(axis, {
        min: 0, max: scaledMax, interval: scaledMax / 4,
        axisLabel: {
          color: SUBTLE, fontFamily: FONT_SANS, fontSize: exportMode ? 10.5 : 9.5,
          showMinLabel: false, showMaxLabel: false,
          margin: 5, align: "left",
          formatter: value => `${formatNumber(value, 1)}%`,
        },
      });
      const series = [];
      for (let panel = 0; panel < count; panel += 1) {
        const panelColor = NATIVE_PALETTE[panel % 16];
        const values = Array.from({length: bins}, (_, bin) => [
          Math.min(scaledMax, counts[panel][bin]), zeroCenteredSectorAngle(bin, bins),
        ]);
        series.push({
          name: data.panelNames?.[panel] || "All data", type: "line",
          coordinateSystem: "polar", polarIndex: panel,
          data: [...values, [values[0][0], 180]], encode: {radius: 0, angle: 1},
          showSymbol: false, smooth: mode === "density" ? .42 : false,
          step: mode === "histogram" ? "middle" : false,
          lineStyle: {color: panelColor, width: mode === "histogram" ? 1.7 : 2.1},
          areaStyle: {color: panelColor, opacity: mode === "histogram" ? .28 : .20},
        });
        const st = visibleStats[panel];
        if (st && Number.isFinite(st.meanAngle)) {
          const tipR = scaledMax * 0.94;
          series.push({
            name: "Population mean", type: "lines", coordinateSystem: "polar", polarIndex: panel,
            data: [{
              coords: [[0, st.meanAngle], [tipR, st.meanAngle]],
              value: [st.meanR, st.meanAngle], population: true,
              medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
              panel: data.panelNames?.[panel] || "All data",
            }],
            lineStyle: {color: TITLE_INK, width: 3.0, opacity: .96}, z: 10,
          });
        }
        if (st && Number.isFinite(st.medianAngle)) {
          series.push({
            name: "Circular median", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
            symbol: "diamond", symbolSize: 8.5,
            data: [{
              value: [scaledMax * 0.97, st.medianAngle], medianMarker: true,
              medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
              panel: data.panelNames?.[panel] || "All data",
            }],
            itemStyle: {color: CORAL, borderColor: "#ffffff", borderWidth: 1.4}, z: 12,
          });
        }
      }
      const modeCaption = mode === "histogram"
        ? `0°-centred direction histogram · outer ring ${formatNumber(scaledMax, 1)}% · black = mean · coral ◆ = median`
        : `Circularly smoothed heading density · outer ring ${formatNumber(scaledMax, 1)}% · black = mean · coral ◆ = median`;
      return {
        ...this.base(mode === "histogram" ? "polar-resultant-histogram" : "polar-heading-density", false),
        title: titles, legend: {show: false},
        tooltip: {
          ...tooltipBase(),
          formatter: params => {
            const item = params.data || {};
            if (item.population) {
              return `<b>${escapeHtml(item.panel)}</b><br>Population mean: <b>${formatNumber(item.value?.[1], 1)}°</b> · R ${formatResultant(item.value?.[0], 2)}<br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · n = ${formatCount(item.n)}`;
            }
            if (item.medianMarker) {
              return `<b>${escapeHtml(item.panel)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · n = ${formatCount(item.n)}`;
            }
            const value = Array.isArray(item) ? item : [];
            return `<b>${escapeHtml(params.seriesName)}</b><br>${formatNumber(value[1], 1)}° · <b>${formatNumber(value[0], 1)}%</b>`;
          },
        },
        polar, angleAxis, radiusAxis, series,
        graphic: [
          {
            type: "text", left: 14, top: 12, silent: true,
            style: {text: compact ? truncateLabel(modeCaption, 54) : modeCaption, fill: MUTED, font: `500 ${exportMode ? 11 : 10.5}px ${FONT_SANS}`},
          },
          ...panelTags,
        ],
      };
    }

    const grouped = new Map();
    const hasSegmentIndex = Boolean(data.segmentIndex?.length);
    for (let i = 0; i < data.angle.length; i += 1) {
      if (!Number.isFinite(data.angle[i]) || !Number.isFinite(data.r[i])) continue;
      if (data.sample[i] > this.fraction) continue;
      if (this.animalVisibility?.[data.animal[i]] === false) continue;
      const colorIndex = data.color?.[i] ?? (data.animal[i] % 16);
      const key = `${data.panel[i]}|${data.animal[i]}|${colorIndex}`;
      if (!grouped.has(key)) grouped.set(key, []);
      const animal = data.animalNames?.[data.animal[i]] || `Animal ${data.animal[i] + 1}`;
      const displayR = Math.min(radialMax, data.r[i]);
      const rawSeg = hasSegmentIndex ? Number(data.segmentIndex[i]) : -1;
      const seg = Number.isInteger(rawSeg) && rawSeg >= 0 ? rawSeg : undefined;
      grouped.get(key).push({
        coords: [[0, data.angle[i]], [displayR, data.angle[i]]],
        value: [displayR, data.angle[i]],
        trueR: data.r[i],
        clipped: data.r[i] > radialMax,
        animal,
        panel: data.panelNames?.[data.panel[i]] || "All data",
        replicate: data.replicate[i], trial: data.trial[i], step: data.step[i],
        ...(seg !== undefined ? {seg} : {}),
      });
    }
    const series = [];
    for (const [key, values] of grouped) {
      const [panel, animal, colorIndex] = key.split("|").map(Number);
      const name = data.animalNames?.[animal] || `Animal ${animal + 1}`;
      const color = paletteColor(colorIndex);
      const clickable = values.some(item => item.seg !== undefined);
      series.push({
        name,
        type: "lines", coordinateSystem: "polar", polarIndex: panel,
        data: values, polyline: false, silent: !clickable, large: values.length > 2000,
        cursor: clickable ? "pointer" : "default",
        lineStyle: {color, width: 1.35, opacity: 0.58},
        emphasis: {disabled: true}, select: {disabled: true},
      });
      series.push({
        name, type: "scatter", coordinateSystem: "polar", polarIndex: panel,
        data: values.map(item => ({...item, value: item.value})),
        symbolSize: 5.4,
        cursor: clickable ? "pointer" : "default",
        itemStyle: {
          color,
          borderColor: MARKER_RIM,
          borderWidth: MARKER_RIM_WIDTH,
          opacity: MARKER_OPACITY,
        },
        emphasis: {scale: 1.6, itemStyle: {opacity: 1}},
      });
    }
    for (let animal = 0; animal < (data.animalNames?.length || 0); animal += 1) {
      if (this.animalVisibility?.[animal] !== false) continue;
      series.push({
        name: data.animalNames[animal], type: "scatter",
        coordinateSystem: "polar", polarIndex: 0, data: [],
        itemStyle: {color: animalColor(animal)},
      });
    }
    for (let panel = 0; panel < count; panel += 1) {
      const st = visibleStats[panel];
      if (!st || !st.n) continue;
      if (Number.isFinite(st.medianAngle) && Number.isFinite(st.medianR)) {
        const medR = Math.min(radialMax, st.medianR);
        series.push({
          name: "Circular median", type: "lines", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            coords: [[0, st.medianAngle], [medR, st.medianAngle]],
            value: [st.medianR, st.medianAngle], medianMarker: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          lineStyle: {color: CORAL, width: 2.0, type: "dashed", opacity: .90},
          silent: false, z: 11,
        });
        series.push({
          name: "Circular median", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
          symbol: "diamond", symbolSize: 8.5,
          data: [{
            value: [medR, st.medianAngle], medianMarker: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          itemStyle: {color: CORAL, borderColor: "#ffffff", borderWidth: 1.4},
          z: 12,
        });
      }
      if (Number.isFinite(st.meanAngle) && Number.isFinite(st.meanR)) {
        const meanR = Math.min(radialMax, st.meanR);
        series.push({
          name: "Population mean", type: "lines", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            coords: [[0, st.meanAngle], [meanR, st.meanAngle]],
            value: [st.meanR, st.meanAngle], population: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          lineStyle: {color: TITLE_INK, width: 3.0, opacity: 0.96},
          silent: false, z: 13,
        });
        series.push({
          name: "Population mean", type: "scatter", coordinateSystem: "polar", polarIndex: panel,
          data: [{
            value: [meanR, st.meanAngle], trueR: st.meanR, population: true,
            medianAngle: st.medianAngle, medianR: st.medianR, n: st.n,
            panel: data.panelNames?.[panel] || "All data",
          }],
          symbolSize: 8.2,
          itemStyle: {color: TITLE_INK, borderColor: "#ffffff", borderWidth: 1.5},
          z: 14,
        });
      }
    }
    const scaleHi = scale && scale.hi === scale.lo ? scale.lo + 1 : scale?.hi;
    const visualMap = scale ? [{
      show: true,
      type: "continuous",
      min: scale.lo,
      max: scaleHi,
      calculable: false,
      realtime: false,
      orient: "vertical",
      right: 10,
      top: 62,
      itemWidth: 9,
      itemHeight: 96,
      seriesIndex: [],
      inRange: {color: SEQUENTIAL_BAR},
      text: [
        scale.integer ? String(Math.round(scale.hi)) : formatNumber(scale.hi, 1),
        scale.integer ? String(Math.round(scale.lo)) : formatNumber(scale.lo, 1),
      ],
      textStyle: {color: LABEL_INK, fontFamily: FONT_SANS, fontSize: exportMode ? 11 : 10},
      formatter: value => (scale.integer ? String(Math.round(value)) : formatNumber(value, 1)),
    }] : undefined;

    const summaryLegendItems = [
      {name: "Population mean", icon: "roundRect", itemStyle: {color: TITLE_INK}},
      {name: "Circular median", icon: "diamond", itemStyle: {color: CORAL}},
    ];
    const legendData = [
      ...(data.animalNames || []).map((name, idx) => (scale
        ? {
          name,
          icon: "emptyCircle",
          itemStyle: {color: "transparent", borderColor: "#6c7d77", borderWidth: 1.5},
        }
        : {
          name,
          icon: "circle",
          itemStyle: {
            color: data.colorBy === "fly" || data.colorBy === "categorical"
              ? animalColor(idx) : MUTED,
          },
        })),
      ...summaryLegendItems,
    ];

    const zoomText = radialMax < .999
      ? (pub
        ? `Radial range 0–${formatResultant(radialMax, 2)} · black = mean · coral ◆ = median`
        : `Radial zoom 0–${formatResultant(radialMax, 2)} · double-click resets`)
      : (compact
        ? `R = 1.0 · black = mean · ◆ = median`
        : (pub
          ? `Outer ring R = 1.00 · black = mean · coral ◆ = median`
          : `Outer ring R = 1.00 · wheel to zoom radius · black = mean · coral ◆ = median`));

    // Dock scrollable legend at the bottom in narrow/Overview panes so pagination
    // never collides with top-right toolbox icons; otherwise pass explicit pixel width
    // so ECharts ScrollableLegendModel never resets right:null over the toolbox.
    const rawLegend = compact
      ? {
        type: "scroll", left: 10, right: scale ? 74 : 10,
        width: legendAvailW,
        bottom: 4, height: 22,
        pageButtonItemGap: 4, pageIconSize: 10,
        data: legendData,
        selected: {...selectedMap(data, this.animalVisibility), "Population mean": true, "Circular median": true},
        textStyle: {fontSize: exportMode ? 11 : 10, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 9, itemHeight: 9, itemGap: 10,
      }
      : {
        type: "scroll", left: 14, right: rightClear,
        width: legendAvailW,
        top: 8, height: 24,
        pageButtonPosition: "end", pageIconSize: 10,
        data: legendData,
        selected: {...selectedMap(data, this.animalVisibility), "Population mean": true, "Circular median": true},
        textStyle: {fontSize: exportMode ? 11.5 : 10.5, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 10, itemHeight: 10, itemGap: 12,
      };
    const legendConfig = finalizeLegend(rawLegend, legendData, pub, {
      maxPlainItems: 18,
      summaryData: summaryLegendItems,
    });

    return {
      ...this.base("polar-direction", false), title: titles,
      legend: legendConfig,
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {};
          if (item.population) {
            return `<b>${escapeHtml(item.panel)}</b><br>Population mean: <b>${formatNumber(item.value?.[1], 1)}°</b> · R = <b>${formatResultant(item.trueR ?? item.value?.[0], 2)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · median R = ${formatResultant(item.medianR, 2)}<br>Visible units: ${formatCount(item.n)}`;
          }
          if (item.medianMarker) {
            return `<b>${escapeHtml(item.panel)}</b><br>Circular median: <b>${formatNumber(item.medianAngle, 1)}°</b> · median R = <b>${formatResultant(item.medianR, 2)}</b><br>Visible units: ${formatCount(item.n)}`;
          }
          const trial = Number.isFinite(item.trial)
            ? `<br>Replicate ${formatNumber(item.replicate, 0)} · trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}` : "";
          const inspectHint = (!pub && item.seg !== undefined) ? `<br><span style="opacity:.75">Click to inspect trial</span>` : "";
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}${trial}<br>Angle <b>${formatNumber(item.value?.[1], 1)}°</b> · R = <b>${formatResultant(item.trueR ?? item.value?.[0], 2)}</b>${item.clipped ? " (clipped at zoom)" : ""}${inspectHint}`;
        },
      },
      polar, angleAxis, radiusAxis, series, visualMap,
      graphic: [
        {
          type: "text", left: 14, top: compact ? 10 : (34 + extraLegendH), silent: true,
          style: {text: zoomText, fill: SUBTLE, font: `500 ${exportMode ? 11 : 10.5}px ${FONT_SANS}`},
        },
        ...panelTags,
        ...(scale?.title ? [{
          type: "text", right: 20, top: 164, silent: true, rotation: Math.PI / 2,
          style: {text: scale.title, fill: LABEL_INK, font: `600 ${exportMode ? 11 : 10}px ${FONT_SANS}`},
        }] : []),
      ],
    };
  }
}
