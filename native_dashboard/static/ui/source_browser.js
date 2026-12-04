import {escapeHtml, formatBytes, formatCount} from "/static/ui/store.js";

const RECENT_STORAGE_KEY = "daari-deepa-recent-sources/v1";
const MAX_RECENTS = 8;

export function loadRecentSources() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === "string" && item.trim()) : [];
  } catch (_) {
    return [];
  }
}

export function recordRecentSource(source) {
  const clean = String(source || "").trim();
  if (!clean || clean.startsWith("drop://")) return;
  try {
    const next = [clean, ...loadRecentSources().filter(item => item !== clean)].slice(0, MAX_RECENTS);
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch (_) {
    /* device-local persistence is optional */
  }
}

function sourceLeafName(raw) {
  const text = String(raw || "").trim().replace(/\/+$/, "");
  if (text === "daarideepa:demo") return "Built-in sample";
  const parts = text.split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : (parts[0] || text);
}

function splitBreadcrumbs(dirPath) {
  const clean = String(dirPath || "").trim();
  if (!clean) return [];
  const normalized = clean.replace(/\\/g, "/");
  const isAbs = normalized.startsWith("/");
  const parts = normalized.split("/").filter(Boolean);
  const crumbs = [];
  let accum = isAbs ? "" : "";
  for (const part of parts) {
    accum = accum ? `${accum}/${part}` : (isAbs ? `/${part}` : part);
    crumbs.push({label: part, path: accum});
  }
  return crumbs;
}

/**
 * Mounts the in-app server folder browser, recent history chips, inline error
 * banner, and top-rail prev/next sibling session stepper.
 */
export function mountSourceBrowser({byId, uiStore, loadDataset, liveMode}) {
  let browseData = null;
  let filterQuery = "";
  let browseSupported = true;

  const popover = byId("source-popover");
  const errorBanner = byId("source-error-banner");
  const errorText = byId("source-error-text");
  const rootsHost = byId("source-roots");
  const upBtn = byId("source-up-button");
  const crumbsHost = byId("source-breadcrumbs");
  const filterInput = byId("source-filter-input");
  const entriesHost = byId("source-entries");
  const recentsHost = byId("source-recents");
  const stepper = byId("sibling-stepper");
  const prevBtn = byId("sibling-prev");
  const nextBtn = byId("sibling-next");
  const siblingLabel = byId("sibling-label");

  function showSourceError(message) {
    if (!errorBanner || !errorText) return;
    if (!message) {
      errorBanner.hidden = true;
      errorText.textContent = "";
      return;
    }
    errorText.textContent = message;
    errorBanner.hidden = false;
    if (popover && !popover.hidden && !popover.open) {
      popover.open = true;
    }
  }

  byId("source-error-dismiss")?.addEventListener("click", () => showSourceError(""));

  function renderRecents() {
    if (!recentsHost) return;
    const recents = loadRecentSources();
    if (!recents.length) {
      recentsHost.hidden = true;
      recentsHost.replaceChildren();
      return;
    }
    recentsHost.hidden = false;
    recentsHost.innerHTML = `<span>Recent:</span>`;
    for (const item of recents) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quiet recent-chip";
      btn.textContent = sourceLeafName(item);
      btn.title = item;
      btn.addEventListener("click", () => loadDataset(item));
      recentsHost.appendChild(btn);
    }
  }

  function renderSiblings(activeSource = "") {
    if (!stepper || liveMode) return;
    const siblings = uiStore.siblings || [];
    if (siblings.length < 2) {
      stepper.hidden = true;
      return;
    }
    const cleanActive = String(activeSource || "").replace(/\/+$/, "");
    const idx = siblings.findIndex(item => String(item.path || "").replace(/\/+$/, "") === cleanActive);
    if (idx < 0) {
      stepper.hidden = true;
      return;
    }
    stepper.hidden = false;
    const current = siblings[idx];
    siblingLabel.textContent = current.name || sourceLeafName(current.path);
    siblingLabel.title = `${current.name} (${idx + 1} of ${siblings.length} in parent folder) · Shift+[ / Shift+]`;
    prevBtn.disabled = false;
    nextBtn.disabled = false;
    prevBtn.title = `Previous: ${siblings[(idx - 1 + siblings.length) % siblings.length].name} (Shift+[)`;
    nextBtn.title = `Next: ${siblings[(idx + 1) % siblings.length].name} (Shift+])`;
  }

  function stepSibling(delta, currentSource) {
    const siblings = uiStore.siblings || [];
    if (siblings.length < 2) return false;
    const cleanActive = String(currentSource || "").replace(/\/+$/, "");
    const idx = siblings.findIndex(item => String(item.path || "").replace(/\/+$/, "") === cleanActive);
    if (idx < 0) return false;
    const target = siblings[(idx + delta + siblings.length) % siblings.length];
    if (target?.path) {
      loadDataset(target.path);
      return true;
    }
    return false;
  }

  function renderEntries() {
    if (!entriesHost) return;
    if (!browseSupported) {
      entriesHost.innerHTML = `<span class="empty-control">Paste a folder path or glob above, or drop any folder directly onto the window.</span>`;
      return;
    }
    if (!browseData) {
      entriesHost.innerHTML = `<span class="empty-control">Loading directory entries…</span>`;
      return;
    }
    const entries = Array.isArray(browseData.entries) ? browseData.entries : [];
    const q = filterQuery.trim().toLowerCase();
    const filtered = q ? entries.filter(item => String(item.name || "").toLowerCase().includes(q)) : entries;

    if (!filtered.length) {
      entriesHost.innerHTML = `<span class="empty-control">${q ? "No matching folders or CSVs in this directory." : "No subdirectories or trajectory CSVs in this folder."}</span>`;
      return;
    }

    entriesHost.replaceChildren();

    // Offer "Load current directory" when current directory itself has CSVs
    const currentCsvs = entries.filter(e => !e.isDir && /\.csv(\.gz)?$/i.test(e.name || "")).length;
    if (!q && browseData.path && (currentCsvs > 0 || entries.some(e => e.isDir && e.csvCount > 0))) {
      const loadHere = document.createElement("div");
      loadHere.className = "source-entry";
      loadHere.innerHTML = `
        <span style="font-weight:650;color:var(--teal-dark)">📂 ${escapeHtml(sourceLeafName(browseData.path))} <small style="color:var(--subtle);font-weight:500">(this folder)</small></span>
        <span></span>`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "compact primary-outline";
      btn.textContent = "Load all here";
      btn.addEventListener("click", () => loadDataset(browseData.path));
      loadHere.appendChild(btn);
      entriesHost.appendChild(loadHere);
    }

    for (const entry of filtered) {
      const row = document.createElement("div");
      row.className = "source-entry";
      row.setAttribute("role", "listitem");

      const nameBtn = document.createElement("button");
      nameBtn.type = "button";
      nameBtn.className = "source-entry-name";
      const icon = entry.isDir ? "📁" : "📄";
      nameBtn.innerHTML = `<span aria-hidden="true">${icon}</span><span>${escapeHtml(entry.name)}</span>`;
      nameBtn.title = entry.isDir ? `Browse inside ${entry.path}` : `Load ${entry.path}`;
      nameBtn.addEventListener("click", () => {
        if (entry.isDir) browseDirectory(entry.path);
        else loadDataset(entry.path);
      });

      const badges = document.createElement("span");
      badges.className = "source-entry-badges";
      const metaParts = [];
      if (Number(entry.csvCount) > 0) metaParts.push(`${formatCount(entry.csvCount)} CSV${entry.csvCount === 1 ? "" : "s"}`);
      if (Number(entry.sizeBytes) > 0) metaParts.push(formatBytes(entry.sizeBytes));
      if (metaParts.length) {
        const meta = document.createElement("span");
        meta.textContent = metaParts.join(" · ");
        badges.appendChild(meta);
      }
      if (entry.rigHint) {
        const rig = document.createElement("span");
        rig.className = "rig-badge";
        rig.textContent = entry.rigHint;
        badges.appendChild(rig);
      }

      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "compact quiet";
      actionBtn.textContent = "Load";
      actionBtn.title = `Load ${entry.path}`;
      actionBtn.addEventListener("click", () => loadDataset(entry.path));

      row.append(nameBtn, badges, actionBtn);
      entriesHost.appendChild(row);
    }
  }

  function renderHeaderChrome() {
    if (!browseData) return;
    if (rootsHost) {
      rootsHost.replaceChildren();
      for (const root of browseData.roots || []) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "quiet source-root-pill";
        if (browseData.path && String(browseData.path).startsWith(root.path)) pill.classList.add("active");
        pill.textContent = root.label || sourceLeafName(root.path);
        pill.title = root.path;
        pill.addEventListener("click", () => browseDirectory(root.path));
        rootsHost.appendChild(pill);
      }
    }
    if (upBtn) {
      upBtn.disabled = !browseData.parent || browseData.parent === browseData.path;
    }
    if (crumbsHost) {
      crumbsHost.replaceChildren();
      const crumbs = splitBreadcrumbs(browseData.path || "");
      const shown = crumbs.slice(-5);
      shown.forEach((crumb, idx) => {
        if (idx > 0) {
          const sep = document.createElement("span");
          sep.textContent = "/";
          sep.style.color = "var(--subtle)";
          crumbsHost.appendChild(sep);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = crumb.label;
        btn.title = crumb.path;
        btn.addEventListener("click", () => browseDirectory(crumb.path));
        crumbsHost.appendChild(btn);
      });
    }
  }

  async function browseDirectory(dirPath = "", {updateSiblingsFor = null} = {}) {
    if (liveMode) return null;
    try {
      const query = dirPath ? `?path=${encodeURIComponent(dirPath)}` : "";
      const response = await fetch(`/api/browse${query}`, {cache: "no-store"});
      if (response.status === 404) {
        browseSupported = false;
        const browserSection = byId("source-browser");
        if (browserSection) {
          rootsHost?.replaceChildren();
          if (upBtn) upBtn.hidden = true;
          if (crumbsHost) crumbsHost.hidden = true;
          if (filterInput) filterInput.hidden = true;
        }
        renderEntries();
        return null;
      }
      if (!response.ok) return null;
      const data = await response.json();
      if (!data?.ok) return null;
      browseSupported = true;
      if (updateSiblingsFor != null) {
        uiStore.siblings = Array.isArray(data.siblings) ? data.siblings : [];
        renderSiblings(updateSiblingsFor);
      } else {
        browseData = data;
        uiStore.currentBrowsePath = data.path || "";
        renderHeaderChrome();
        renderEntries();
      }
      return data;
    } catch (_) {
      return null;
    }
  }

  async function syncLoadedSource(sourcePath) {
    showSourceError("");
    const clean = String(sourcePath || "").trim();
    if (!clean || clean === "daarideepa:demo" || clean.startsWith("drop://") || clean.includes("*")) {
      uiStore.siblings = [];
      renderSiblings("");
      if (clean === "daarideepa:demo") recordRecentSource(clean);
      renderRecents();
      return;
    }
    recordRecentSource(clean);
    renderRecents();
    const data = await browseDirectory(clean, {updateSiblingsFor: clean});
    if (data) {
      browseData = data;
      uiStore.currentBrowsePath = data.path || clean;
      renderHeaderChrome();
      renderEntries();
    }
  }

  upBtn?.addEventListener("click", () => {
    if (browseData?.parent) browseDirectory(browseData.parent);
  });

  filterInput?.addEventListener("input", () => {
    filterQuery = filterInput.value || "";
    renderEntries();
  });

  popover?.addEventListener("toggle", () => {
    if (popover.open) {
      renderRecents();
      if (!browseData && browseSupported) {
        browseDirectory(uiStore.currentBrowsePath || "");
      }
    }
  });

  prevBtn?.addEventListener("click", () => stepSibling(-1, byId("source-input")?.value));
  nextBtn?.addEventListener("click", () => stepSibling(1, byId("source-input")?.value));

  renderRecents();

  return {
    showSourceError,
    syncLoadedSource,
    browseDirectory,
    stepSibling: delta => stepSibling(delta, byId("source-input")?.value),
    openSourceBrowser: () => {
      if (popover) {
        popover.open = true;
        byId("source-input")?.focus();
      }
    },
  };
}
