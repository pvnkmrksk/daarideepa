/**
 * Encapsulates trajectory time-scrubber, single-segment, and sequential-accumulate
 * playback controls (`ui/playback.js`).
 */
export function createPlaybackController(ctx) {
  const {byId, getDatasetHeader, trajectoryRenderer, formatNumber, numberValue, persistState, scheduleCompute} = ctx;

  let playbackFrame = null;
  let playbackLast = 0;
  let sequentialAccum = 0;
  let playbackPlaying = false;
  let playbackActive = false;
  let visibleSegmentOptions = [];
  let currentDurationSummary = null;

  function playbackMode() {
    return byId("playback-scope")?.value || "all";
  }

  function selectedSegmentOption() {
    const code = Number(byId("playback-trial")?.value);
    return visibleSegmentOptions.find(item => item.code === code) || null;
  }

  function sequentialSegmentIndex() {
    if (!visibleSegmentOptions.length) return 0;
    return Math.max(
      0,
      Math.min(visibleSegmentOptions.length - 1, Math.round(numberValue("time-scrubber", 0))),
    );
  }

  function updatePlaybackLimit(summary = currentDurationSummary) {
    if (summary) currentDurationSummary = summary;
    const datasetHeader = getDatasetHeader();
    if (!datasetHeader) return;
    const mode = playbackMode();
    const scrubber = byId("time-scrubber");
    if (!scrubber) return;

    if (mode === "sequential") {
      const count = Math.max(1, visibleSegmentOptions.length);
      scrubber.min = 0;
      scrubber.max = count - 1;
      scrubber.step = 1;
      if (Number(scrubber.value) > count - 1) scrubber.value = count - 1;
      byId("time-output").title = "Accumulate in experiment order: each VR in turn, then replicate → trial → step";
      byId("playback-cap").disabled = true;
      return;
    }

    byId("playback-cap").disabled = false;
    scrubber.min = 0;
    scrubber.step = 0.001;
    const single = mode === "single";
    const selected = selectedSegmentOption();
    const key = byId("playback-cap").value === "99"
      ? "p99"
      : (byId("playback-cap").value === "max" ? "max" : "p95");
    const maximum = Math.max(
      0.001,
      single && selected
        ? Number(selected.duration) || 0.001
        : Number(currentDurationSummary?.[key] ?? datasetHeader.playbackQuantiles?.[key] ?? datasetHeader.playbackMax) || 0.001,
    );
    scrubber.max = maximum;
    if (Number(scrubber.value) > maximum) scrubber.value = maximum;
    byId("time-output").title = single && selected
      ? `Exact duration of ${selected.label}`
      : `${key.toUpperCase()} of visible segment durations`;
  }

  function updatePlaybackTime() {
    if (!trajectoryRenderer) return;
    const mode = playbackMode();
    if (mode === "sequential") {
      const ordered = visibleSegmentOptions.map(item => item.code);
      if (!ordered.length) {
        trajectoryRenderer.setSequentialAccumulate(null, -1);
        trajectoryRenderer.setTime(Number.POSITIVE_INFINITY);
        byId("time-output").textContent = "no segments";
        return;
      }
      if (!playbackActive) {
        trajectoryRenderer.setSequentialAccumulate(null, -1);
        trajectoryRenderer.setTime(Number.POSITIVE_INFINITY);
        byId("time-output").textContent = "all segments";
        return;
      }
      const index = sequentialSegmentIndex();
      const option = visibleSegmentOptions[index];
      trajectoryRenderer.setSequentialAccumulate(ordered, index);
      trajectoryRenderer.setTime(Number.POSITIVE_INFINITY);
      if (option) byId("playback-trial").value = String(option.code);
      byId("time-output").textContent = option
        ? `${index + 1} / ${visibleSegmentOptions.length} · + ${option.label}`
        : "no segments";
      return;
    }

    trajectoryRenderer.setSequentialAccumulate(null, -1);
    const value = numberValue("time-scrubber", 0);
    const single = mode === "single";
    trajectoryRenderer.setPlaybackSegment(single ? Number(byId("playback-trial").value) : -1);
    trajectoryRenderer.setTime(playbackActive ? value : Number.POSITIVE_INFINITY);
    byId("time-output").textContent = playbackActive
      ? `${formatNumber(value, 1)} / ${formatNumber(Number(byId("time-scrubber").max), 1)} s`
      : (single ? "full segment" : "all time");
  }

  function updatePlaybackScope() {
    const mode = playbackMode();
    const single = mode === "single";
    const sequential = mode === "sequential";
    const select = byId("playback-trial");
    if (!select) return;
    select.disabled = !(single || sequential) || !visibleSegmentOptions.length;
    byId("trial-prev").disabled = !(single || sequential) || visibleSegmentOptions.length < 2;
    byId("trial-next").disabled = !(single || sequential) || visibleSegmentOptions.length < 2;
    if (sequential && visibleSegmentOptions.length) {
      const index = sequentialSegmentIndex();
      const option = visibleSegmentOptions[index];
      if (option) select.value = String(option.code);
    }
    updatePlaybackLimit();
    updatePlaybackTime();
  }

  function populatePlaybackSegments(options = visibleSegmentOptions) {
    visibleSegmentOptions = Array.isArray(options) ? options : [];
    const select = byId("playback-trial");
    if (!select) return;
    const previous = Number(select.value);
    select.replaceChildren();
    for (const item of visibleSegmentOptions) {
      select.add(new Option(`${item.label} · ${formatNumber(item.duration, 1)} s`, String(item.code)));
    }
    const next = visibleSegmentOptions.some(item => item.code === previous)
      ? previous
      : visibleSegmentOptions[0]?.code;
    if (next != null) select.value = String(next);
    updatePlaybackScope();
  }

  function stepPlaybackSegment(delta) {
    if (!visibleSegmentOptions.length) return;
    if (playbackMode() === "sequential") {
      const count = visibleSegmentOptions.length;
      const next = (sequentialSegmentIndex() + delta + count) % count;
      byId("time-scrubber").value = next;
      byId("playback-trial").value = String(visibleSegmentOptions[next].code);
      playbackActive = true;
      updatePlaybackScope();
      return;
    }
    if (playbackMode() === "all") {
      byId("playback-scope").value = "single";
    }
    const current = visibleSegmentOptions.findIndex(item => item.code === Number(byId("playback-trial").value));
    const next = (Math.max(0, current) + delta + visibleSegmentOptions.length) % visibleSegmentOptions.length;
    byId("playback-trial").value = String(visibleSegmentOptions[next].code);
    byId("time-scrubber").value = 0;
    playbackActive = false;
    updatePlaybackScope();
  }

  function stepPlaybackByFraction(deltaFraction = 0.02) {
    const datasetHeader = getDatasetHeader();
    const scrubber = byId("time-scrubber");
    if (!datasetHeader || !scrubber || scrubber.disabled) return false;
    if (playbackPlaying) stopPlayback(false);
    const mode = playbackMode();
    if (mode === "sequential") {
      if (!visibleSegmentOptions.length) return false;
      const count = visibleSegmentOptions.length;
      const stepCount = Math.max(1, Math.round(count * Math.abs(deltaFraction))) * Math.sign(deltaFraction || 1);
      const baseIndex = playbackActive ? sequentialSegmentIndex() : count - 1;
      const next = Math.max(0, Math.min(count - 1, baseIndex + stepCount));
      scrubber.value = next;
      byId("playback-trial").value = String(visibleSegmentOptions[next].code);
      playbackActive = true;
      updatePlaybackScope();
      return true;
    }
    const maxTime = Math.max(0.001, Number(scrubber.max) || 1);
    const baseTime = playbackActive ? numberValue("time-scrubber", maxTime) : maxTime;
    const nextTime = Math.max(0, Math.min(maxTime, baseTime + deltaFraction * maxTime));
    scrubber.value = nextTime;
    playbackActive = true;
    updatePlaybackTime();
    return true;
  }

  function playbackTick(now) {
    if (!playbackPlaying) {
      playbackFrame = null;
      return;
    }
    const elapsed = playbackLast ? (now - playbackLast) / 1000 : 0;
    playbackLast = now;
    const speed = Math.max(0.05, numberValue("playback-speed", 1));
    if (playbackMode() === "sequential") {
      const count = Math.max(1, visibleSegmentOptions.length);
      sequentialAccum += elapsed * speed;
      let index = sequentialSegmentIndex();
      while (sequentialAccum >= 1) {
        sequentialAccum -= 1;
        index = (index + 1) % count;
      }
      byId("time-scrubber").value = index;
      updatePlaybackTime();
      playbackFrame = requestAnimationFrame(playbackTick);
      return;
    }
    const maxTime = Number(byId("time-scrubber").max) || 1;
    let value = numberValue("time-scrubber") + elapsed * speed;
    if (value >= maxTime) value = 0;
    byId("time-scrubber").value = value;
    updatePlaybackTime();
    playbackFrame = requestAnimationFrame(playbackTick);
  }

  function stopPlayback(reset = false) {
    if (playbackFrame) cancelAnimationFrame(playbackFrame);
    playbackFrame = null;
    playbackLast = 0;
    sequentialAccum = 0;
    playbackPlaying = false;
    if (reset) playbackActive = false;
    if (byId("play-button")) {
      byId("play-button").textContent = "▶ Play";
      byId("play-button").setAttribute("aria-pressed", "false");
    }
    updatePlaybackTime();
  }

  function togglePlayback() {
    if (!getDatasetHeader() || byId("play-button")?.disabled) return;
    if (playbackPlaying) {
      stopPlayback();
      return;
    }
    if (playbackMode() === "sequential") {
      if (!visibleSegmentOptions.length) return;
      if (!playbackActive) byId("time-scrubber").value = 0;
      sequentialAccum = 0;
    } else {
      const maximum = Number(byId("time-scrubber").max) || 1;
      if (!playbackActive || numberValue("time-scrubber") >= maximum) byId("time-scrubber").value = 0;
    }
    playbackActive = true;
    playbackPlaying = true;
    byId("play-button").textContent = "❚❚ Pause";
    byId("play-button").setAttribute("aria-pressed", "true");
    playbackLast = 0;
    updatePlaybackTime();
    playbackFrame = requestAnimationFrame(playbackTick);
  }

  function playSingleSegment(segCode) {
    if (!visibleSegmentOptions.some(opt => opt.code === segCode)) {
      visibleSegmentOptions = [{code: segCode, label: `Segment ${segCode + 1}`, duration: getDatasetHeader()?.playbackMax || 10}, ...visibleSegmentOptions];
      populatePlaybackSegments(visibleSegmentOptions);
    }
    stopPlayback(true);
    byId("playback-scope").value = "single";
    byId("playback-trial").value = String(segCode);
    byId("time-scrubber").value = 0;
    updatePlaybackScope();
    togglePlayback();
  }

  function resetForNewDataset(durationSummary) {
    visibleSegmentOptions = [];
    currentDurationSummary = durationSummary || null;
  }

  function bindEvents() {
    byId("time-scrubber")?.addEventListener("input", () => {
      playbackActive = true;
      updatePlaybackTime();
    });
    byId("playback-scope")?.addEventListener("change", () => {
      sequentialAccum = 0;
      byId("time-scrubber").value = 0;
      playbackActive = playbackMode() === "sequential";
      updatePlaybackScope();
      persistState();
    });
    byId("playback-trial")?.addEventListener("change", () => {
      if (playbackMode() === "sequential") {
        const index = visibleSegmentOptions.findIndex(
          item => item.code === Number(byId("playback-trial").value),
        );
        if (index >= 0) byId("time-scrubber").value = index;
        playbackActive = true;
        updatePlaybackScope();
        return;
      }
      byId("time-scrubber").value = 0;
      updatePlaybackScope();
    });
    byId("trial-prev")?.addEventListener("click", () => stepPlaybackSegment(-1));
    byId("trial-next")?.addEventListener("click", () => stepPlaybackSegment(1));
    byId("playback-cap")?.addEventListener("change", () => {
      updatePlaybackLimit();
      scheduleCompute("playback", 20);
    });
    byId("play-button")?.addEventListener("click", togglePlayback);
  }

  return {
    bindEvents,
    populatePlaybackSegments,
    updatePlaybackLimit,
    updatePlaybackScope,
    updatePlaybackTime,
    stepPlaybackSegment,
    stepPlaybackByFraction,
    stopPlayback,
    togglePlayback,
    playSingleSegment,
    resetForNewDataset,
    getVisibleSegmentSet: () => new Set(visibleSegmentOptions.map(opt => opt.code)),
  };
}
