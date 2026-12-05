import {
  NEUTRAL_INDEX, NON_FLYING_COLOR_BIT, NON_FLYING_OPACITY, autoColumns,
  desaturateNonFlying, escapeHtml, formatNumber,
} from "../spatial/palette_units.js";
import {
  AXIS_LINE, EChartRenderer, FONT_SANS, LABEL_INK, MUTED, TEAL, animalColor,
  axisBase, compactPanelLabels, estimateLegendRows, finalizeLegend,
  isPublicationMode, paletteColor, selectedMap, subplotTagGraphic,
  subplotTitleStyle, tooltipBase,
} from "./base.js";

function circularSdDeg(r, explicitSd) {
  if (Number.isFinite(explicitSd)) return Math.max(0, Math.min(90, explicitSd));
  if (!Number.isFinite(r) || r >= 0.99995 || r <= 0) return 0;
  const clamped = Math.max(1e-6, Math.min(1, r));
  return Math.min(90, Math.sqrt(Math.max(0, -2 * Math.log(clamped))) * 180 / Math.PI);
}

function buildWrappedSdBands(links) {
  if (!links.length) return [];
  const chains = [];
  let chain = null;
  for (const item of links) {
    const [[t0, a0], [t1, a1]] = item.coords;
    const sd = circularSdDeg(item.r, item.sd);
    if (
      chain
      && Math.abs(t0 - chain[chain.length - 1].t) < 1e-4
      && Math.abs(a0 - chain[chain.length - 1].mean) < 1e-2
    ) {
      const prev = chain[chain.length - 1];
      prev.sd = 0.5 * (prev.sd + sd);
      chain.push({t: t1, mean: a1, sd});
    } else {
      chain = [{t: t0, mean: a0, sd}, {t: t1, mean: a1, sd}];
      chains.push(chain);
    }
  }
  const bands = [];
  for (const pts of chains) {
    if (pts.length < 2 || !pts.some(p => p.sd > 0.1)) continue;
    const main = pts.map(p => [p.t, Math.max(-180, p.mean - p.sd), Math.min(180, p.mean + p.sd)]);
    bands.push(main);
    let hiWrap = [];
    for (const p of pts) {
      if (p.mean + p.sd > 180.05) {
        hiWrap.push([p.t, -180, Math.min(180, p.mean + p.sd - 360)]);
      } else {
        if (hiWrap.length >= 2) bands.push(hiWrap);
        hiWrap = [];
      }
    }
    if (hiWrap.length >= 2) bands.push(hiWrap);
    let loWrap = [];
    for (const p of pts) {
      if (p.mean - p.sd < -180.05) {
        loWrap.push([p.t, Math.max(-180, p.mean - p.sd + 360), 180]);
      } else {
        if (loWrap.length >= 2) bands.push(loWrap);
        loWrap = [];
      }
    }
    if (loWrap.length >= 2) bands.push(loWrap);
  }
  return bands;
}

function zeroReferenceMarkLine(color = AXIS_LINE, opacity = 0.55) {
  return {
    silent: true,
    symbol: ["none", "none"],
    animation: false,
    lineStyle: {color, width: 1.15, type: "dashed", opacity},
    label: {show: false},
    data: [{yAxis: 0}],
  };
}

export class EChartsHeadingRenderer extends EChartRenderer {
  option() {
    const data = this.data;
    const pub = isPublicationMode(this);
    const exportMode = Boolean(this.exportMode);
    const count = Math.max(1, data.panelCount);
    const cols = autoColumns(count, data.columns), rows = Math.ceil(count / cols);
    const width = Math.max(320, this.host.clientWidth), height = Math.max(360, this.host.clientHeight);
    const compact = width < 540 && data.mode !== "density";
    const rightLegendClear = pub ? 16 : 148;
    const legendAvailW = compact ? Math.max(120, width - 24) : Math.max(120, width - 16 - rightLegendClear);
    const hasLegend = data.mode !== "density";
    const pubLegendRows = (pub && hasLegend)
      ? ((data.animalNames?.length || 0) > 18
        ? 0
        : estimateLegendRows(data.animalNames, legendAvailW, {
          itemWidth: compact ? 14 : 16,
          itemGap: compact ? 10 : 12,
          fontSize: exportMode ? 11.5 : 10.5,
        }))
      : 1;
    const extraLegendH = pub && hasLegend && pubLegendRows > 1 ? (pubLegendRows - 1) * 19 : 0;
    const top = (pub && hasLegend && pubLegendRows === 0)
      ? 24
      : ((compact ? 38 : 56) + (compact ? 0 : extraLegendH));
    const bottom = pub
      ? ((compact ? 58 : 42) + (compact ? extraLegendH : 0))
      : (compact ? 68 : 46);
    const cellW = width / cols, cellH = (height - top - bottom) / rows;
    const grid = [], xAxis = [], yAxis = [], titles = [], graphic = [];
    const maxTitleChars = Math.max(16, Math.floor((cellW - 76) / 6.2));
    const shortTitles = compactPanelLabels(
      Array.from({length: count}, (_, p) => data.panelNames?.[p] || "All data"),
      maxTitleChars,
    );
    const baseAxis = axisBase({exportMode});

    for (let panel = 0; panel < count; panel += 1) {
      const col = panel % cols, row = Math.floor(panel / cols);
      if (pub && count > 1) {
        graphic.push(subplotTagGraphic(panel, col * cellW + 16, top + row * cellH + 3));
      }
      grid.push({
        left: col * cellW + 58,
        top: top + row * cellH + 28,
        width: Math.max(60, cellW - 78),
        height: Math.max(60, cellH - 48),
        containLabel: false,
      });
      const isBottomRow = (panel + cols) >= count;
      xAxis.push({
        gridIndex: panel, type: "value",
        min: Math.max(0, Number(data.minTime) || 0),
        max: Math.max(.001, data.maxTime),
        ...baseAxis,
        ...(pub && isBottomRow ? {
          name: "Local time (s)",
          nameLocation: "middle",
          nameGap: 24,
        } : {}),
      });
      yAxis.push({
        gridIndex: panel, type: "value", min: -180, max: 180, interval: 90,
        ...baseAxis,
        axisLabel: {
          ...baseAxis.axisLabel,
          showMinLabel: true,
          showMaxLabel: true,
          formatter: value => `${value}°`,
        },
      });
      titles.push({
        text: shortTitles[panel],
        left: col * cellW + 58, top: top + row * cellH + 4,
        textStyle: subplotTitleStyle(),
      });
    }

    const axisIndices = Array.from({length: count}, (_, i) => i);
    const sliderBottom = compact ? 34 : 10;
    const dataZoom = [
      {
        type: "inside", xAxisIndex: axisIndices, filterMode: "none", throttle: 40,
        zoomOnMouseWheel: true, moveOnMouseWheel: false, moveOnMouseMove: true,
      },
      {
        type: "slider", show: !pub, xAxisIndex: axisIndices, filterMode: "none",
        left: 60, right: 26, bottom: sliderBottom, height: 18,
        borderColor: "rgba(184, 197, 192, .55)",
        fillerColor: "rgba(11, 118, 108, .16)",
        handleStyle: {color: "#fff", borderColor: TEAL},
      },
    ];

    if (data.mode === "density") {
      const timeLabels = Array.from({length: data.nTime}, (_, tx) => Math.min(data.maxTime, (tx + .5) * data.timeBin));
      const angleLabels = data.angleCenters?.length === data.sectors
        ? Array.from(data.angleCenters, Number)
        : Array.from(
          {length: data.sectors},
          (_, ay) => -180 + (data.zeroCentered ? ay : ay + .5) * 360 / data.sectors,
        );
      const timeLabelEvery = Math.max(1, Math.ceil(data.nTime / 5));
      const angleLabelEvery = Math.max(1, Math.round(data.sectors / 4));
      const zeroSectorIdx = angleLabels.findIndex(v => Math.abs(v) < 1e-6);
      for (let panel = 0; panel < count; panel += 1) {
        const isBottomRow = (panel + cols) >= count;
        xAxis[panel] = {
          gridIndex: panel, type: "category", data: timeLabels, boundaryGap: true,
          axisLine: baseAxis.axisLine,
          nameTextStyle: baseAxis.nameTextStyle,
          ...(pub && isBottomRow ? {
            name: "Local time (s)",
            nameLocation: "middle",
            nameGap: 24,
          } : {}),
          axisTick: {
            ...baseAxis.axisTick,
            alignWithLabel: true,
            interval: index => index % timeLabelEvery === 0,
          },
          splitLine: {show: false},
          axisLabel: {
            ...baseAxis.axisLabel,
            interval: index => index % timeLabelEvery === 0,
            formatter: value => formatNumber(Number(value), 1),
          },
        };
        yAxis[panel] = {
          gridIndex: panel, type: "category", data: angleLabels, boundaryGap: true,
          axisLine: baseAxis.axisLine,
          axisTick: {
            ...baseAxis.axisTick,
            alignWithLabel: true,
            interval: index => index % angleLabelEvery === 0,
          },
          splitLine: {show: false},
          axisLabel: {
            ...baseAxis.axisLabel,
            interval: index => index % angleLabelEvery === 0,
            formatter: value => `${formatNumber(Number(value), 0)}°`,
          },
        };
      }
      const series = [];
      let maximum = 0;
      for (let panel = 0; panel < count; panel += 1) {
        const values = [];
        for (let tx = 0; tx < data.nTime; tx += 1) {
          for (let ay = 0; ay < data.sectors; ay += 1) {
            const value = data.density[(panel * data.nTime + tx) * data.sectors + ay];
            maximum = Math.max(maximum, value);
            if (value > 0) values.push([tx, ay, value]);
          }
        }
        series.push({
          name: data.panelNames?.[panel] || "All data",
          type: "heatmap", xAxisIndex: panel, yAxisIndex: panel,
          data: values, progressive: 4000,
          itemStyle: {borderWidth: 0},
          emphasis: {itemStyle: {borderColor: "#1b2a26", borderWidth: 1}},
          ...(zeroSectorIdx >= 0 ? {
            markLine: {
              silent: true,
              symbol: ["none", "none"],
              animation: false,
              lineStyle: {color: "rgba(255, 255, 255, 0.62)", width: 1.15, type: "dashed"},
              label: {show: false},
              data: [{yAxis: zeroSectorIdx}],
            },
          } : {}),
        });
      }
      return {
        ...this.base("heading-density"), title: titles,
        ...(graphic.length ? {graphic} : {}),
        tooltip: {
          ...tooltipBase(),
          formatter: params => {
            const value = params.data || [];
            return `<b>${escapeHtml(params.seriesName)}</b><br>${formatNumber(timeLabels[value[0]], 1)} s · ${formatNumber(angleLabels[value[1]], 1)}°<br><b>${formatNumber(value[2], 1)}%</b> of samples in this time bin`;
          },
        },
        visualMap: {
          min: 0, max: Math.max(1, maximum), calculable: !pub,
          orient: "horizontal", right: pub ? 18 : 144, top: 8, itemWidth: 12, itemHeight: 130,
          textStyle: {color: LABEL_INK, fontFamily: FONT_SANS, fontSize: exportMode ? 11 : 10},
          inRange: {color: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"]},
        },
        grid, xAxis, yAxis, dataZoom, series,
      };
    }

    const grouped = new Map();
    const colorByFlight = data.colorBy === "flight";
    const dimNonFlying = this.dimNonFlying && data.mode === "trial";
    for (let i = 0; i < data.panels.length; i += 2) {
      const animal = data.animals[i];
      if (data.samples[i] > this.fraction) continue;
      const panel = data.panels[i];
      const packedColor = data.colors?.[i] ?? NEUTRAL_INDEX;
      const flightColor = colorByFlight ? packedColor & (NON_FLYING_COLOR_BIT - 1) : NEUTRAL_INDEX;
      const dim = dimNonFlying && (packedColor & NON_FLYING_COLOR_BIT) !== 0;
      const key = `${panel}|${animal}|${flightColor}|${dim ? 1 : 0}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push({
        coords: [
          [data.vertices[i * 2], data.vertices[i * 2 + 1]],
          [data.vertices[(i + 1) * 2], data.vertices[(i + 1) * 2 + 1]],
        ],
        animal: data.animalNames?.[animal] || `Animal ${animal + 1}`,
        panel: data.panelNames?.[panel] || "All data",
        trial: data.trials[i],
        step: data.steps[i],
        r: data.mode === "mean" ? data.steps[i] : NaN,
        sd: data.sd?.[i],
      });
    }
    const series = [];
    const panelsWithZeroRef = new Set();
    for (const [key, values] of grouped) {
      const [panel, animal, flightColor, dim] = key.split("|").map(Number);
      const animalName = data.animalNames?.[animal] || `Animal ${animal + 1}`;
      const base = colorByFlight ? paletteColor(flightColor) : animalColor(data.animalColors?.[animal] ?? animal);
      const opacity = data.lineOpacity ?? (data.mode === "mean" ? .90 : .26);
      if (data.mode === "mean" && data.showVariability !== false) {
        const bands = buildWrappedSdBands(values);
        if (bands.length) {
          series.push({
            name: animalName,
            type: "custom",
            coordinateSystem: "cartesian2d",
            xAxisIndex: panel,
            yAxisIndex: panel,
            silent: true,
            clip: true,
            z: 1,
            sdRibbon: true,
            itemStyle: {color: base, opacity: 0.16},
            data: bands.map(seg => [seg[0][0], seg[0][1]]),
            renderItem: (params, api) => {
              const seg = bands[params.dataIndex];
              if (!seg || seg.length < 2 || !params.coordSys) return null;
              const upper = seg.map(pt => api.coord([pt[0], pt[2]]));
              const lower = [...seg].reverse().map(pt => api.coord([pt[0], pt[1]]));
              return {
                type: "polygon",
                shape: {points: [...upper, ...lower]},
                style: {fill: base, opacity: 0.16, stroke: "none"},
              };
            },
          });
        }
      }
      const needsZeroLine = !panelsWithZeroRef.has(panel);
      if (needsZeroLine) panelsWithZeroRef.add(panel);
      series.push({
        name: animalName,
        type: "lines", coordinateSystem: "cartesian2d", xAxisIndex: panel, yAxisIndex: panel,
        data: values, polyline: false, progressive: 5000, progressiveThreshold: 3000,
        z: 3,
        lineStyle: {
          color: dim ? desaturateNonFlying(base) : base,
          width: data.lineWidth ?? (data.mode === "mean" ? 2.1 : .8),
          opacity: dim ? opacity * NON_FLYING_OPACITY : opacity,
        },
        ...(needsZeroLine ? {markLine: zeroReferenceMarkLine()} : {}),
        emphasis: {disabled: values.length > 12000},
      });
    }
    for (let panel = 0; panel < count; panel += 1) {
      if (panelsWithZeroRef.has(panel)) continue;
      series.push({
        type: "line",
        xAxisIndex: panel,
        yAxisIndex: panel,
        data: [],
        silent: true,
        showSymbol: false,
        markLine: zeroReferenceMarkLine(),
      });
    }
    const rawLegend = compact
      ? {
        type: "scroll", left: 12, right: 12,
        width: legendAvailW,
        bottom: 4, height: 22,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11 : 10, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 14, itemHeight: 7, itemGap: 10,
      }
      : {
        type: "scroll", left: 16, right: rightLegendClear,
        width: legendAvailW,
        top: 8, height: 24,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: exportMode ? 11.5 : 10.5, fontFamily: FONT_SANS, color: MUTED},
        itemWidth: 16, itemHeight: 7, itemGap: 12,
      };
    const legend = finalizeLegend(rawLegend, data.animalNames, pub);

    return {
      ...this.base("heading-local-time"), title: titles,
      ...(graphic.length ? {graphic} : {}),
      aria: {
        enabled: true,
        label: {
          description: `Signed heading from -180 to +180 degrees. Time ${formatNumber(Math.max(0, Number(data.minTime) || 0), 1)} to ${formatNumber(data.maxTime, 1)} seconds. ${(data.animalNames || []).length} animal series. Circular wraps break the line.`,
        },
      },
      legend,
      tooltip: {
        ...tooltipBase(),
        formatter: params => {
          const item = params.data || {}, end = item.coords?.[1] || [];
          if (data.mode === "mean") {
            return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>${formatNumber(end[0], 1)} s · circular mean <b>${formatNumber(end[1], 1)}°</b><br>Across-trial R ${formatNumber(item.r, 2)}`;
          }
          return `<b>${escapeHtml(item.animal)}</b> · ${escapeHtml(item.panel)}<br>Trial ${formatNumber(item.trial, 0)} · step ${formatNumber(item.step, 0)}<br>${formatNumber(end[0], 1)} s · <b>${formatNumber(end[1], 1)}°</b>`;
        },
      },
      grid, xAxis, yAxis,
      dataZoom,
      series,
    };
  }
}
