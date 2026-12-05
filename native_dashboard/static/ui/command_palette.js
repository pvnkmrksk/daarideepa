import {
  ALL_CATEGORY_KEYS, CATEGORY_LABELS, escapeHtml,
} from "/static/ui/store.js";
import {loadRecentSources} from "/static/ui/source_browser.js";
import {TOPICS, TOPIC_ORDER} from "/static/ui/inline_docs.js";

function fuzzyScore(query, candidate) {
  if (!query) return 1;
  const q = query.toLowerCase();
  const c = String(candidate || "").toLowerCase();
  if (!c) return 0;
  if (c === q) return 200;
  if (c.startsWith(q)) return 140 - Math.min(40, c.length - q.length);
  const wordIdx = c.indexOf(` ${q}`);
  if (wordIdx >= 0) return 115 - Math.min(30, wordIdx);
  const subIdx = c.indexOf(q);
  if (subIdx >= 0) return 90 - Math.min(35, subIdx);
  let qi = 0;
  let gaps = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
    if (c[ci] === q[qi]) qi += 1;
    else if (qi > 0) gaps += 1;
  }
  return qi === q.length ? Math.max(10, 60 - gaps) : 0;
}

/**
 * Mounts the Cmd+K / Ctrl+K / '/' fuzzy command palette and '?' shortcuts modal.
 */
export function mountCommandPalette(ctx) {
  const {
    byId, uiStore, getDatasetHeader, getDisplayNames, setDashboardView,
    loadDataset, toggleSidebar, setSidebarTab, resetView, toggleCleanMode,
    toggleCurtain, toggleMirrorPool, clearSubsetOverrides, soloAnimalByIndex,
    downloadActivePlot, downloadActiveSvg, copyActivePlot, exportNativeReport,
    openSourceBrowser, zoomSpatialBy, toggleGrid, toggleTargetRings,
    cycleFigurePreset, applyFigurePreset, toggleStatsUnit,
    openFieldGuide, closeOverlays,
  } = ctx;

  const cmdkModal = byId("cmdk-modal");
  const cmdkInput = byId("cmdk-input");
  const cmdkList = byId("cmdk-list");
  const shortcutsModal = byId("shortcuts-modal");

  let activeItems = [];
  let selectedIndex = 0;

  function buildCommands() {
    const items = [];
    const header = getDatasetHeader();
    const displayNames = getDisplayNames() || {};

    // 1. Workspaces
    const workspaces = [
      ["trajectory", "Explore · Spatial workspace", "1"],
      ["roi", "Targets · First choice & ROI outcomes", "2"],
      ["windows", "Windows · Paired spatial regions A & B", "3"],
      ["heading", "Heading · Signed angle over local time", "4"],
      ["metrics", "Metrics · Distance, displacement, speed, tortuosity", "5"],
      ["statistics", "Statistics · Kruskal–Wallis, Rayleigh & summary table", "6"],
      ["diagnostics", "Diagnostics · Load-time velocity & displacement", "7"],
    ];
    for (const [view, label, key] of workspaces) {
      items.push({group: "Workspaces", label, hint: key, run: () => setDashboardView(view)});
    }

    // 2. Spatial layers
    const layers = [
      ["trajectory", "Layer: Paths (WebGL2 trajectories)", "⌥1"],
      ["occupancy", "Layer: Occupancy heatmap", "⌥2"],
      ["direction", "Layer: Local flow & direction field", "⌥3"],
      ["polar", "Layer: Polar trial/animal resultants", "⌥4"],
      ["transitions", "Layer: Cell-entry transition probability", "⌥5"],
      ["compare", "Layer: 2×2 Linked spatial overview", "⌥6"],
    ];
    for (const [lens, label, hint] of layers) {
      items.push({group: "Spatial layers", label, hint, run: () => setDashboardView(lens)});
    }

    // 3. Coordinate space (when telemetry available)
    const coordSelect = byId("coordinate-space");
    if (coordSelect) {
      for (const opt of coordSelect.options) {
        if (opt.hidden || opt.disabled) continue;
        items.push({
          group: "Coordinate space",
          label: `Coordinates: ${opt.textContent}`,
          hint: coordSelect.value === opt.value ? "Active" : "",
          run: () => {
            coordSelect.value = opt.value;
            coordSelect.dispatchEvent(new Event("change", {bubbles: true}));
          },
        });
      }
    }

    // 4. Quick actions & Figure Style Presets
    items.push(
      {group: "Quick actions", label: "Load built-in sample dataset", hint: "Demo", run: () => loadDataset("daarideepa:demo")},
      {group: "Quick actions", label: "Browse experiment folders…", hint: "⇧B", run: () => openSourceBrowser()},
      {group: "Quick actions", label: "Toggle Controls sidebar", hint: "F", run: () => toggleSidebar()},
      {group: "Quick actions", label: "Sidebar: Subset & Split tab", hint: "Tab 1", run: () => setSidebarTab("subset", true)},
      {group: "Quick actions", label: "Sidebar: Filters & Gates tab", hint: "Tab 2", run: () => setSidebarTab("filters", true)},
      {group: "Quick actions", label: "Sidebar: Style & Recipe tab", hint: "Tab 3", run: () => setSidebarTab("style", true)},
      {group: "Quick actions", label: "Zoom in spatial arena (1.25×)", hint: "+", run: () => zoomSpatialBy?.(true)},
      {group: "Quick actions", label: "Zoom out spatial arena (0.8×)", hint: "−", run: () => zoomSpatialBy?.(false)},
      {group: "Quick actions", label: "Reset spatial viewport & chart zoom", hint: "0 / R", run: () => resetView()},
      {group: "Quick actions", label: "Toggle spatial grid", hint: "G", run: () => toggleGrid?.()},
      {group: "Quick actions", label: "Toggle target ROI rings", hint: "B", run: () => toggleTargetRings?.()},
      {group: "Quick actions", label: "Cycle figure style preset", hint: "L", run: () => cycleFigurePreset?.()},
      {group: "Figure style", label: "Style preset: Journal (Default)", hint: "1.35 px · 0.56", run: () => applyFigurePreset?.("journal")},
      {group: "Figure style", label: "Style preset: Talk / Poster (Bold)", hint: "2.15 px · 0.74", run: () => applyFigurePreset?.("talk")},
      {group: "Figure style", label: "Style preset: Dense Cloud (Fine)", hint: "0.85 px · 0.34", run: () => applyFigurePreset?.("dense")},
      {group: "Quick actions", label: "Toggle Trial vs Animal statistical unit", hint: "U", run: () => toggleStatsUnit?.()},
      {group: "Quick actions", label: "Toggle Clean publication screenshot mode", hint: "C", run: () => toggleCleanMode()},
      {group: "Quick actions", label: "Toggle Curtain ring observer", hint: "O", run: () => toggleCurtain()},
      {group: "Quick actions", label: "Toggle Mirror pair pooling", hint: "M", run: () => toggleMirrorPool()},
      {group: "Quick actions", label: "Export 300-DPI PNG figure", hint: "P", run: () => downloadActivePlot()},
      {group: "Quick actions", label: "Export vector SVG figure", hint: "S", run: () => downloadActiveSvg()},
      {group: "Quick actions", label: "Copy high-DPI PNG to clipboard", hint: "⇧C", run: () => copyActivePlot?.()},
      {group: "Quick actions", label: "Export self-contained journal HTML report", hint: "⇧E", run: () => exportNativeReport()},
      {group: "Quick actions", label: "Open interactive Field Guide", hint: "H", run: () => openFieldGuide?.()},
      {group: "Quick actions", label: "Show keyboard shortcuts cheat sheet", hint: "?", run: () => openShortcuts()},
    );

    if (uiStore.soloSegment != null || uiStore.excludedSegments.size > 0) {
      items.push({
        group: "Quick actions",
        label: "Clear solo / excluded trial overrides",
        hint: "Reset subset",
        run: () => clearSubsetOverrides(),
      });
    }

    // 4b. Flight & Motivation quick presets (shown when dataset has flight telemetry)
    const emitChange = el => {
      if (!el) return;
      const evt = typeof Event === "function"
        ? new Event("change", {bubbles: true})
        : {type: "change", bubbles: true, target: el};
      el.dispatchEvent(evt);
    };
    const hasFlight = Boolean(header?.flight?.recorded || header?.flight?.variance) && !byId("flight-only")?.disabled;
    if (hasFlight) {
      const sampleMode = byId("flight-sample-mode")?.value || "dim";
      items.push(
        {
          group: "Flight & motivation",
          label: "Filter: Continuous flight only (0 stops/trial)",
          hint: byId("max-trial-flight-stops")?.value === "0" ? "Active" : "Stops/trial ≤ 0",
          run: () => {
            const el = byId("max-trial-flight-stops");
            if (el) {
              el.value = "0";
              emitChange(el);
            }
          },
        },
        {
          group: "Flight & motivation",
          label: "Filter: Mask non-flying sections",
          hint: sampleMode === "mask" ? "Active" : "Remove stops",
          run: () => {
            const el = byId("flight-sample-mode");
            if (el) {
              el.value = "mask";
              emitChange(el);
            }
          },
        },
        {
          group: "Flight & motivation",
          label: "Filter: Dim non-flying sections",
          hint: sampleMode === "dim" ? "Active" : "Default",
          run: () => {
            const el = byId("flight-sample-mode");
            if (el) {
              el.value = "dim";
              emitChange(el);
            }
          },
        },
        {
          group: "Flight & motivation",
          label: "Filter: Strict unbroken trial flight (0 non-flying bouts)",
          hint: byId("max-bout-stops")?.value === "0" ? "Active" : "Non-flying bouts ≤ 0",
          run: () => {
            const el = byId("max-bout-stops");
            if (el) {
              el.value = "0";
              emitChange(el);
            }
          },
        },
        {
          group: "Flight & motivation",
          label: "Filter: Reset flight & motivation gates",
          hint: "Clear stops/mask",
          run: () => {
            if (byId("flight-only")) byId("flight-only").checked = false;
            for (const id of [
              "max-trial-flight-stops",
              "max-run-flight-stops",
              "max-bout-stops",
              "max-run-stopped-trials",
              "flight-variance-threshold",
            ]) {
              if (byId(id)) byId(id).value = "";
            }
            if (byId("flight-gap-fill-ms")) byId("flight-gap-fill-ms").value = "250";
            if (byId("flight-min-bout-ms")) byId("flight-min-bout-ms").value = "300";
            const modeEl = byId("flight-sample-mode");
            if (modeEl) {
              modeEl.value = "dim";
              emitChange(modeEl);
            }
          },
        },
      );
    }

    // 5. Split panels by axis
    if (header) {
      for (const key of ALL_CATEGORY_KEYS) {
        if (!Array.isArray(header.categories?.[key]) || !header.categories[key].length) continue;
        items.push({
          group: "Panel split",
          label: `Split panels by ${CATEGORY_LABELS[key] || key}`,
          hint: `${header.categories[key].length}`,
          run: () => {
            const sel = byId("group-by");
            if (sel) {
              sel.value = key;
              sel.dispatchEvent(new Event("change", {bubbles: true}));
            }
          },
        });
      }
      items.push({
        group: "Panel split",
        label: "Pool all data into 1 panel",
        hint: "Pooled",
        run: () => {
          const sel = byId("group-by");
          if (sel) {
            sel.value = "all";
            sel.dispatchEvent(new Event("change", {bubbles: true}));
          }
        },
      });
    }

    // 6. Sibling folders
    for (const sib of uiStore.siblings || []) {
      items.push({
        group: "Sibling sessions",
        label: `Load sibling: ${sib.name}`,
        hint: sib.csvCount ? `${sib.csvCount} CSVs` : "Folder",
        run: () => loadDataset(sib.path),
      });
    }

    // 7. Recent sources
    for (const rec of loadRecentSources()) {
      items.push({
        group: "Recent sources",
        label: `Load recent: ${rec}`,
        hint: "History",
        run: () => loadDataset(rec),
      });
    }

    // 8. Animals & Treatments quick solo/filter
    if (header?.categories?.animal) {
      header.categories.animal.slice(0, 48).forEach((name, idx) => {
        items.push({
          group: "Animals",
          label: `Solo animal: ${name}`,
          hint: "Visibility",
          run: () => soloAnimalByIndex(idx),
        });
      });
    }

    if (header?.categories?.config) {
      header.categories.config.slice(0, 40).forEach((raw, idx) => {
        const shown = displayNames.config?.[idx] || raw;
        items.push({
          group: "Treatments",
          label: `Isolate treatment: ${shown}`,
          hint: raw !== shown ? raw : "Filter",
          run: () => {
            const boxes = [...(byId("filter-config")?.querySelectorAll('input[type="checkbox"][data-code]') || [])];
            for (const box of boxes) box.checked = Number(box.value) === idx;
            byId("filter-config")?.dispatchEvent(new Event("change", {bubbles: true}));
          },
        });
      });
    }

    // 9. Inline Documentation & Field Guide topics
    for (const topicId of TOPIC_ORDER) {
      const topic = TOPICS[topicId];
      if (!topic) continue;
      items.push({
        group: "Field Guide",
        label: topic.cmdkLabel || `Docs: ${topic.title}`,
        hint: topic.kicker || "H",
        run: () => openFieldGuide?.(topic.id),
      });
    }

    return items;
  }

  function renderList() {
    if (!cmdkList) return;
    const query = (cmdkInput?.value || "").trim();
    const all = buildCommands();
    const scored = all
      .map(item => ({item, score: Math.max(fuzzyScore(query, item.label), fuzzyScore(query, `${item.group} ${item.hint}`))}))
      .filter(entry => entry.score > 0);
    if (query) scored.sort((a, b) => b.score - a.score);

    activeItems = scored.slice(0, 40).map(entry => entry.item);
    selectedIndex = Math.max(0, Math.min(activeItems.length - 1, selectedIndex));

    cmdkList.replaceChildren();
    if (!activeItems.length) {
      const empty = document.createElement("div");
      empty.className = "empty-control";
      empty.style.padding = "14px";
      empty.textContent = "No matching commands, folders, treatments, or animals.";
      cmdkList.appendChild(empty);
      return;
    }

    let lastGroup = "";
    activeItems.forEach((item, index) => {
      if (!query && item.group !== lastGroup) {
        lastGroup = item.group;
        const heading = document.createElement("div");
        heading.className = "cmdk-group-label";
        heading.textContent = item.group;
        cmdkList.appendChild(heading);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cmdk-item${index === selectedIndex ? " selected" : ""}`;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(index === selectedIndex));
      btn.innerHTML = `<span>${escapeHtml(item.label)}</span><small>${escapeHtml(item.hint || item.group)}</small>`;
      btn.addEventListener("mouseenter", () => {
        selectedIndex = index;
        for (const [i, node] of [...cmdkList.querySelectorAll(".cmdk-item")].entries()) {
          node.classList.toggle("selected", i === selectedIndex);
        }
      });
      btn.addEventListener("click", () => {
        closeCmdk();
        item.run();
      });
      cmdkList.appendChild(btn);
    });
  }

  function openCmdk() {
    if (!cmdkModal) return;
    closeShortcuts();
    closeOverlays?.();
    cmdkModal.hidden = false;
    if (cmdkInput) cmdkInput.value = "";
    selectedIndex = 0;
    renderList();
    requestAnimationFrame(() => cmdkInput?.focus());
  }

  function closeCmdk() {
    if (cmdkModal) cmdkModal.hidden = true;
  }

  function openShortcuts() {
    if (!shortcutsModal) return;
    closeCmdk();
    closeOverlays?.();
    shortcutsModal.hidden = false;
  }

  function closeShortcuts() {
    if (shortcutsModal) shortcutsModal.hidden = true;
  }

  cmdkInput?.addEventListener("input", () => {
    selectedIndex = 0;
    renderList();
  });

  cmdkInput?.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (activeItems.length) {
        selectedIndex = (selectedIndex + 1) % activeItems.length;
        renderList();
        cmdkList?.querySelector(".cmdk-item.selected")?.scrollIntoView({block: "nearest"});
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (activeItems.length) {
        selectedIndex = (selectedIndex - 1 + activeItems.length) % activeItems.length;
        renderList();
        cmdkList?.querySelector(".cmdk-item.selected")?.scrollIntoView({block: "nearest"});
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = activeItems[selectedIndex];
      if (chosen) {
        closeCmdk();
        chosen.run();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeCmdk();
    }
  });

  cmdkModal?.addEventListener("click", event => {
    if (event.target === cmdkModal) closeCmdk();
  });

  shortcutsModal?.addEventListener("click", event => {
    if (event.target === shortcutsModal) closeShortcuts();
  });

  byId("shortcuts-close")?.addEventListener("click", closeShortcuts);
  byId("cmdk-button")?.addEventListener("click", openCmdk);
  byId("welcome-cmdk-btn")?.addEventListener("click", openCmdk);
  byId("shortcut-help-button")?.addEventListener("click", () => {
    if (shortcutsModal?.hidden) openShortcuts();
    else closeShortcuts();
  });

  return {
    openCmdk,
    closeCmdk,
    isCmdkOpen: () => Boolean(cmdkModal && !cmdkModal.hidden),
    openShortcuts,
    closeShortcuts,
    isShortcutsOpen: () => Boolean(shortcutsModal && !shortcutsModal.hidden),
  };
}
