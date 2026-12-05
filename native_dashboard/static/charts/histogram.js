import {formatCount, formatNumber} from "../spatial/palette_units.js";
import {
  EChartRenderer, FONT_SANS, MUTED, TEAL, axisBase, isPublicationMode,
  tooltipBase, verticalSliderZoom,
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
    const pub = isPublicationMode(this);
    const exportMode = Boolean(this.exportMode);
    const width = Math.max(320, this.host.clientWidth);
    const height = Math.max(260, this.host.clientHeight);
    const gridRect = {
      left: 62, top: 44,
      width: Math.max(120, width - (pub ? 84 : 100)),
      height: Math.max(100, height - (pub ? 82 : 102)),
    };
    const yMax = Math.max(1, maxCount * 1.08);
    const yRange = {lower: 0, upper: yMax, dataMin: 0, dataMax: yMax, clipped: 0};
    this._gridRects = [gridRect];
    this._defaultYRanges = [yRange];
    const activeY = zoomState[0] ? {lower: zoomState[0].lo, upper: zoomState[0].hi} : yRange;
    const captionText = pub ? note : `${note} · wheel/slider zooms Y`;
    return {
      ...this.base(this.name),
      grid: [gridRect],
      graphic: [{
        type: "text", left: 62, top: 13, silent: true,
        style: {
          text: captionText,
          fill: MUTED,
          font: `500 ${exportMode ? 11.5 : 11}px ${FONT_SANS}`,
        },
      }],
      tooltip: {
        ...tooltipBase(),
        formatter: params => `${formatNumber(params.data.lo, 2)} – ${formatNumber(params.data.hi, 2)}<br><b>${formatCount(params.data.value[1])}</b> ${unit}`,
      },
      xAxis: {type: "value", min: data.edges[0], max: data.edges[data.edges.length - 1], ...axisBase({exportMode})},
      yAxis: {type: "value", scale: true, ...axisBase({suppressBoundaryMax: Boolean(zoomState[0]), exportMode})},
      dataZoom: [
        {
          type: "inside", xAxisIndex: 0, filterMode: "none",
          zoomOnMouseWheel: false, moveOnMouseWheel: false, moveOnMouseMove: true,
        },
        {
          type: "slider", show: !pub, xAxisIndex: 0, filterMode: "none", left: 62, right: 38, bottom: 10, height: 18,
          borderColor: "rgba(184, 197, 192, .55)",
          fillerColor: "rgba(11, 118, 108, .16)",
          handleStyle: {color: "#fff", borderColor: TEAL},
        },
        verticalSliderZoom(activeY, 0, gridRect, {publication: pub}),
      ],
      series: [{
        type: "bar", data: bars, barWidth: "92%", clip: true,
        itemStyle: {
          color: "rgba(36, 107, 120, 0.78)",
          borderColor: "#1d5863",
          borderWidth: 1,
          borderRadius: [2, 2, 0, 0],
        },
        emphasis: {itemStyle: {color: TEAL, borderColor: "#085951", borderWidth: 1}},
      }],
    };
  }
}
