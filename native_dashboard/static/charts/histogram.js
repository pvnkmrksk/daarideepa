import {formatCount, formatNumber} from "../spatial/palette_units.js";
import {
  EChartRenderer, MUTED, TEAL, axisBase, tooltipBase, verticalSliderZoom,
} from "./base.js";

export class EChartsHistogramRenderer extends EChartRenderer {
  constructor(host, name = "distribution") {
    super(host);
    this.name = name;
    this.installPerGridWheelZoom();
  }
  draw(preserveZoom = false) {
    if (!preserveZoom) this._yZoomState = [];
    super.draw(preserveZoom);
  }
  option() {
    const data = this.data, bars = [];
    const zoomState = (this._yZoomState ||= []);
    let maxCount = 0;
    for (let i = 0; i < data.counts.length; i += 1) {
      const c = Number(data.counts[i]) || 0;
      if (c > maxCount) maxCount = c;
      bars.push({
        value: [(data.edges[i] + data.edges[i + 1]) / 2, c],
        lo: data.edges[i],
        hi: data.edges[i + 1],
      });
    }
    const unit = this.name.includes("displacement") ? "trials" : "samples";
    const displayed = data.displayedCount ?? data.counts.reduce((sum, count) => sum + count, 0);
    const percentile = Number.isFinite(data.upperPercentile) ? data.upperPercentile * 100 : null;
    const overflow = Number(data.overflow) || 0, underflow = Number(data.underflow) || 0;
    const note = [
      `${formatCount(displayed)} / ${formatCount(data.finiteCount ?? displayed)} ${unit}`,
      ...(overflow ? [`${formatCount(overflow)} above ${percentile ? `P${formatNumber(percentile, 0)}` : "range"}`] : []),
      ...(underflow ? [`${formatCount(underflow)} below range`] : []),
    ].join(" · ");
    const width = Math.max(320, this.host.clientWidth);
    const height = Math.max(260, this.host.clientHeight);
    const gridRect = {
      left: 60, top: 44,
      width: Math.max(120, width - 98),
      height: Math.max(100, height - 102),
    };
    const yMax = Math.max(1, maxCount * 1.08);
    const yRange = {lower: 0, upper: yMax, dataMin: 0, dataMax: yMax, clipped: 0};
    this._gridRects = [gridRect];
    this._defaultYRanges = [yRange];
    const activeY = zoomState[0] ? {lower: zoomState[0].lo, upper: zoomState[0].hi} : yRange;
    return {
      ...this.base(this.name),
      grid: [gridRect],
      graphic: [{
        type: "text", left: 60, top: 12, silent: true,
        style: {text: `${note} · wheel/slider zooms Y`, fill: MUTED, font: "500 11px Inter, system-ui, sans-serif"},
      }],
      tooltip: {
        ...tooltipBase(),
        formatter: params => `${formatNumber(params.data.lo, 2)} – ${formatNumber(params.data.hi, 2)}<br><b>${formatCount(params.data.value[1])}</b> ${unit}`,
      },
      xAxis: {type: "value", min: data.edges[0], max: data.edges[data.edges.length - 1], ...axisBase()},
      yAxis: {type: "value", scale: true, ...axisBase({suppressBoundaryMax: Boolean(zoomState[0])})},
      dataZoom: [
        {
          type: "slider", xAxisIndex: 0, filterMode: "none", left: 60, right: 38, bottom: 10, height: 18,
          borderColor: "rgba(184, 197, 192, .55)",
          fillerColor: "rgba(11, 118, 108, .16)",
          handleStyle: {color: "#fff", borderColor: TEAL},
        },
        verticalSliderZoom(activeY, 0, gridRect),
      ],
      series: [{
        type: "bar", data: bars, barWidth: "94%", clip: true,
        itemStyle: {color: "rgba(36, 107, 120, .78)", borderRadius: [3, 3, 0, 0]},
        emphasis: {itemStyle: {color: TEAL}},
      }],
    };
  }
}
