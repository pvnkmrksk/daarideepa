import {
  NEUTRAL_INDEX, NON_FLYING_COLOR_BIT, NON_FLYING_OPACITY, autoColumns,
  desaturateNonFlying, escapeHtml, formatNumber,
} from "../spatial/palette_units.js";
import {
  EChartRenderer, INK, MUTED, TEAL, animalColor, axisBase, compactPanelLabels,
  paletteColor, selectedMap, tooltipBase,
} from "./base.js";

export class EChartsHeadingRenderer extends EChartRenderer {
  option() {
    const data = this.data;
    const count = Math.max(1, data.panelCount);
    const cols = autoColumns(count, data.columns), rows = Math.ceil(count / cols);
    const width = Math.max(320, this.host.clientWidth), height = Math.max(360, this.host.clientHeight);
    const compact = width < 540 && data.mode !== "density";
    const top = compact ? 38 : 56;
    const bottom = compact ? 68 : 46;
    const cellW = width / cols, cellH = (height - top - bottom) / rows;
    const grid = [], xAxis = [], yAxis = [], titles = [];
    const maxTitleChars = Math.max(16, Math.floor((cellW - 76) / 6.2));
    const shortTitles = compactPanelLabels(
      Array.from({length: count}, (_, p) => data.panelNames?.[p] || "All data"),
      maxTitleChars,
    );

    for (let panel = 0; panel < count; panel += 1) {
      const col = panel % cols, row = Math.floor(panel / cols);
      grid.push({
        left: col * cellW + 56,
        top: top + row * cellH + 28,
        width: Math.max(60, cellW - 76),
        height: Math.max(60, cellH - 48),
        containLabel: false,
      });
      xAxis.push({
        gridIndex: panel, type: "value",
        min: Math.max(0, Number(data.minTime) || 0),
        max: Math.max(.001, data.maxTime),
        ...axisBase(),
      });
      yAxis.push({
        gridIndex: panel, type: "value", min: -180, max: 180, interval: 90,
        ...axisBase(),
        axisLabel: {...axisBase().axisLabel, formatter: value => `${value}°`},
      });
      titles.push({
        text: shortTitles[panel],
        left: col * cellW + 56, top: top + row * cellH + 4,
        textStyle: {fontSize: 12.5, fontWeight: 680, color: INK},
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
        type: "slider", xAxisIndex: axisIndices, filterMode: "none",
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
      for (let panel = 0; panel < count; panel += 1) {
        xAxis[panel] = {
          gridIndex: panel, type: "category", data: timeLabels, boundaryGap: true,
          axisTick: {show: false}, axisLine: axisBase().axisLine, splitLine: {show: false},
          axisLabel: {
            ...axisBase().axisLabel,
            interval: index => index % timeLabelEvery === 0,
            formatter: value => formatNumber(Number(value), 1),
          },
        };
        yAxis[panel] = {
          gridIndex: panel, type: "category", data: angleLabels, boundaryGap: true,
          axisTick: {show: false}, axisLine: axisBase().axisLine, splitLine: {show: false},
          axisLabel: {
            ...axisBase().axisLabel,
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
        });
      }
      return {
        ...this.base("heading-density"), title: titles,
        tooltip: {
          ...tooltipBase(),
          formatter: params => {
            const value = params.data || [];
            return `<b>${escapeHtml(params.seriesName)}</b><br>${formatNumber(timeLabels[value[0]], 1)} s · ${formatNumber(angleLabels[value[1]], 1)}°<br><b>${formatNumber(value[2], 1)}%</b> of samples in this time bin`;
          },
        },
        visualMap: {
          min: 0, max: Math.max(1, maximum), calculable: true,
          orient: "horizontal", right: 144, top: 8, itemWidth: 12, itemHeight: 130,
          textStyle: {color: MUTED, fontSize: 10},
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
      });
    }
    const series = [];
    for (const [key, values] of grouped) {
      const [panel, animal, flightColor, dim] = key.split("|").map(Number);
      const base = colorByFlight ? paletteColor(flightColor) : animalColor(data.animalColors?.[animal] ?? animal);
      const opacity = data.lineOpacity ?? (data.mode === "mean" ? .82 : .26);
      series.push({
        name: data.animalNames?.[animal] || `Animal ${animal + 1}`,
        type: "lines", coordinateSystem: "cartesian2d", xAxisIndex: panel, yAxisIndex: panel,
        data: values, polyline: false, progressive: 5000, progressiveThreshold: 3000,
        lineStyle: {
          color: dim ? desaturateNonFlying(base) : base,
          width: data.lineWidth ?? (data.mode === "mean" ? 1.8 : .8),
          opacity: dim ? opacity * NON_FLYING_OPACITY : opacity,
        },
        emphasis: {disabled: values.length > 12000},
      });
    }
    const legend = compact
      ? {
        type: "scroll", left: 12, right: 12,
        width: Math.max(120, width - 24),
        bottom: 4, height: 22,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: 10, color: MUTED}, itemWidth: 14, itemHeight: 7, itemGap: 10,
      }
      : {
        type: "scroll", left: 16, right: 148,
        width: Math.max(120, width - 16 - 148),
        top: 8, height: 24,
        selected: selectedMap(data, this.animalVisibility),
        textStyle: {fontSize: 10.5, color: MUTED}, itemWidth: 16, itemHeight: 7, itemGap: 12,
      };

    return {
      ...this.base("heading-local-time"), title: titles,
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
