# daarideepa settings manual

Start the app using the [installation guide](install.md). Open **Source → Load sample** to try the controls with two synthetic treatments. Use the **☰** button to open the analysis sidebar, press **⌘K** / **Ctrl+K** (or **/**) for the fuzzy Command Palette, or press **?** for all keyboard shortcuts.

## Load and navigate

Choose **Source** to browse the computer running the dashboard, enter a CSV, folder or glob such as `/data/choice/**/*.csv.gz`, or drop a recording folder or single CSV. The dashboard reads a dropped filesystem path or `file://` URI in place. If the browser hides the path, it looks for a unique match using relative CSV names and sizes. Set `TRAJ_DATA_ROOT` to a mounted experiment directory to search there first. If the source cannot be identified, paste its mounted path or use the folder browser. The explicit upload pickers remain available for browser-only files.

The loading panel shows the size of eligible recordings on disk and progress by completed file. **Dataset** keeps the size visible after loading. The folder browser shows a quick estimate. Header inspection and duplicate removal can reduce the final total. The **◀ / ▶** stepper (**Shift+[** / **Shift+]**) switches between sibling sessions.

**Asynchronous Choice (Monty)** uses the same loader. MATREX records each animal's progress in its own rig CSV. Combined exports with interleaved `VR` labels are also separated by rig. Within an outer trial and step, a change in `cumulativeStep`, `stepIndex` or `loopIndex` starts a new path. When step counters are unavailable or constant, a change between known `stepName` values can also mark a boundary. Repeated steps stay separate even if their counters wrap. Use **Replicate order** to filter successive segments, or **Step name** and **Loop index** to compare conditions. The **Trial** and **Step** filters still refer to the outer sequence. Changes in position alone do not identify a reset.

**Animal CSVs** need `Current Time`, `GameObjectPosX`, `GameObjectPosZ` and `CurrentStep`. If an inner-sequence export has only `stepIndex` or `cumulativeStep` for step numbering, the outer step defaults to zero. Missing `CurrentTrial` also defaults to zero. Positive X is right and positive Z is forward. Optional columns include `GameObjectRotY` (body yaw in degrees), `GameObjectPosY` (flight altitude), `SensPosX` and `SensPosY` (sensor coordinates), `SensRotYRad` or `SensRotY` (wingbeat differential or ball yaw), `ConfigFile`, `AnimalID`, `FlyID` and `blackSideAtTrialStart`.

Keep scene JSON and animal metadata (`AnimalMetadata.json` or `FlyMetaData.json`, plus optional `StreamingAssets/` scene JSONs) beside the recording. The dashboard resolves differing target coordinates under one config name per folder. Raw JSONL, simulated agent and clone logs, AppleDouble files and known sensor sidecars are skipped. The loader deduplicates archive copies by size and content digest.

Select a workspace from the top rail (**1–7**), or switch spatial layers in **Explore** (**Alt+1–6** or **← / →**). Drag a spatial plot to pan (**Shift+Arrow** pans by 15%), scroll, pinch, or press **+ / −** to zoom smoothly (`1.25×`), and double-click (or press **0** / **R**) to reset spatial and chart zoom. Removable chips in the **Active filter bar** summarize every active subset or quality gate. **Clean** (**C**) hides toolbars, scrollbars, and chrome onto a pure white publication sheet so a direct OS screenshot looks like a finished journal plate.

## Sidebar settings

Controls are organized into three scoped tabs beneath the dataset provenance badge (showing retained segments, rows, animals, and effective `Δt`):

| Tab & group | Controls |
| --- | --- |
| **Subset & Split** · Dataset and animal visibility | Toggle animals individually (with colour swatches; double-click to solo) or use **Show all**, **Hide all**, or **Invert**. |
| **Subset & Split** · Subsets, coordinate space, and panels | Choose **Coordinate space**: **Arena (X/Z)**, **Sensor (SensPosX/Y)** for open-loop treadmill runs, or **Altitude (Z/Y)** for 3D flight trajectories. Split or colour by **Treatment**, **Scene**, **VR arena**, **Animal**, **Source folder**, dynamic MATREX metadata (**Sex**, **Session comment**, **Experimenter**, **Step name**, **Loop index**, **Initial swap side**), **ROI outcome**, **Trial**, **Replicate order**, **Time**, **Velocity**, **Tortuosity**, **Altitude**, or **Flight state**. Set **Point budget**, **Panel columns**, **Moving samples only** (**Walk threshold**), **Spatial grid** (**G**), and **Marginal profiles**. |
| **Subset & Split** · Mirror pairing | **Pool matched panel pairs** (**M**) combines matched left/right or control groups in one reference frame around a configurable X or Z mirror coordinate, persisted in URLs and JSON view recipes. |
| **Filters & Gates** · Data filters and rig gates | Filter categories with **All**, **None**, or **Invert**. Set ranges for trial, step, replicate order, local time, resultant `R` (`0.01` step), peak smoothed velocity, net displacement, and distance. Enable **Exclude empty / unmounted rigs** (auto-detected from `system_config.json` and motionless placeholder IDs) or **Min steering variance (rad²)** to gate tethered open-loop artifacts, plus **Jump threshold**, **Buffer (ms)**, **Min displacement**, and **Trim each edge**. |
| **Filters & Gates** · Flight, Motivation & Targets | **Flight & motivation** appears automatically whenever `flightDetected` or auto-derived Rekkefly `SensRotYRad` wingbeat variance is present: set **Flight threshold (rad²)** (`0.01` default with live dataset median/p90 WBA hints), **Non-flying intervals** (**Dim on paths**, **Remove non-flying sections** with clean polyline breaks across stops, or **Keep full colour**), **Require min trial flight** + **Min flight (%)**, trial/whole-run motivation gates (**Max stops / trial**, **Max stops / whole run**, **Max non-flying bouts / trial**, **Max stopped trials / run**; `0`-bout motionless trials/runs are automatically excluded when any stop/bout gate is active), and **Internal bout debounce (dilate / erode)** (**Bridge stop gaps (ms)** default `250 ms` Closing and **Min flight bout (ms)** default `300 ms` Opening). **Targets and ROI mask** controls target ring visibility (**B**), **Reach radius**, **Reached trials only**, **Trim after ROI exit**, and **Expected right fraction** (`0.50` default). |
| **Style & Recipe** · Style presets, statistical unit, units, and recipe | Choose one-click **Figure style presets** (**L** cycles **Journal (Default)** `1.35 / 0.56`, **Talk / Poster (Bold)** `2.15 / 0.74`, and **Dense Cloud (Fine)** `0.85 / 0.34`). Rename categories and drag panels to reorder linked views. Choose **Statistical unit** (**Trial** vs **Animal**, **U**), **Polar R min/max**, and **Valid points min**. Display units (**cm** or **m**) auto-detect from scene scale and arena extent with manual override; spatial export panel dimensions default to aspect-aware `1120 × 1040`. **Capture**, **Copy**, **Download**, or **Apply** a `daari-deepa-view/v1` JSON recipe (loadable in Python via `trajectory_dashboard.load_view_recipe()`). |

## Explore layers and trial inspection

| Layer | Controls and interpretation |
| --- | --- |
| Paths | **Displayed trials** and **New sample** control the visible subset. Click any trajectory (or any observation dot in **Metrics**, **Polar**, or **Targets**) to open the **Pinned Trial Inspector** with full segment telemetry and 1-click **Solo trial**, **Play trial**, **Solo animal**, **Jump to Paths**, and **Exclude trial**. **Play** (**Space**) and **Playback settings** drive simultaneous, single-segment, or sequential animation with `[` / `]` steppers and a full-width scrubber. |
| Occupancy | **Heatmap settings** selects time (`rowDt`-weighted seconds), samples, or percent per cell, linear or log scale, percentile or fixed colour limits, grid size, central percentage, and origin-centred cells. |
| Flow | **Direction source** switches between body orientation and movement heading (including sensor-space step headings in **Sensor** space). Configure abundance, direction hue, illustrative vs measured-velocity particles, density, trail persistence, speed, and angular spread. |
| Polar | View **Resultant vectors**, **Resultant histogram**, or **All-heading density** (`0°`-centred sectors) with two-decimal Rayleigh `R` summaries and click-to-inspect observations. |
| Transitions | Inspect paths that **Crossed opposite half** or **Ended opposite half** after entering each grid cell (continuous segment traversal across subsampled chords). |
| Overview | Compare **Paths**, **Occupancy**, **Flow**, and **Polar** side-by-side in a `2×2` layout (pooled or per-panel), with composite `2×2` **PNG** and vector **SVG** export. |

**Curtain** (shortcut **O**) defines shared spatial ring subsets (**Match paths**, **Any ring** or **All rings**, **Faint context**). Drag a ring's centre to move it or its edge to resize it across Cartesian spatial views.

## Recorded flight, 1-D temporal bout morphology, and path tortuosity

When MATREX saves `flightDetected` / `flightVarianceRadiansSquared`, a blank **Flight threshold (rad²)** uses the recorded or default detector state; on Rekkefly tethered-flight recordings without `flightDetected` (including unmotivated `0%`-flying sessions where `SensRotYRad == 0`), rolling 1-second angular variance of differential wingbeat `SensRotYRad` (`WBA_L − WBA_R`, default threshold `0.01 rad²`) is derived automatically before row retention and summarized with dataset median/p90 hints (`header.flightStats`).

Before counting bouts, stops, or flight percentages, **Internal bout debounce (dilate / erode)** cleans tracker micro-flicker in continuous sample time (`rowDt`):
1. **Closing (`Bridge stop gaps`, default `250 ms`, `dilate → erode`):** fills internal non-flying dropouts strictly flanked on both sides within the same segment by flying intervals without shifting outer bout timestamps.
2. **Opening (`Min flight bout`, default `300 ms`, `erode → dilate`):** demotes isolated start-stop wing twitches shorter than `minBoutMs` (when total segment duration `≥ minBoutMs`) while keeping `100%`-flying trials completely intact.

**Motivation gates** filter unmotivated trials or entire animal runs (`FlyID@VR`) immediately without requiring **Require min trial flight** to be checked: **Max stops / trial** (`2 → 1` flight cessations; `0` = unbroken flight), **Max stops / whole run** (sum of stops across an animal's run), **Max non-flying bouts / trial** (`0` rejects pre-takeoff hesitation plus mid-flight stops), and **Max stopped trials / run** (trials with stops or `0` flying bouts). All stop/bout gates require at least one flying bout (`trialBouts ≥ 1` or `runTotalBouts ≥ 1`) so motionless `0%`-flying trials/runs never pass `0 ≤ 0`. **Non-flying intervals** switches between **Dim on paths (default)**, **Remove non-flying sections** (`mask`, dropping non-flying samples and inserting polyline breaks so **Paths** never draws straight chords across stops), and **Keep full colour** (`full`), with one-click presets in **⌘K** and removable pills in the **Active filter bar**. When flight data is recorded, the **Pinned Trial Inspector** displays `Flight % · Bouts · Stops · Run stops` and **Statistics** adds sortable **Flight %** and **Stops** columns (plus CSV and offline HTML `Methods & Recipe` provenance).

Local path **Tortuosity** (`path / chord`) is computed over a frame-rate-independent `2.0 s` sliding time window (stationary or 1-sample segments remain `NaN`, never `1.0`). Circular resultants (`segmentOrientationR`, `segmentMovementR`) and steering variance (`segmentSteeringVar`) are computed on full pre-retention trajectories so subsampling never inflates `R`.

## Other workspaces and exports

- **Targets** disaggregates first-choice fractions, `rowDt`-weighted target residence, continuous-chord entry latency, and heading error by **Panel × Side** (`<Treatment> · L`, `<Treatment> · R`) with paired animal lines, violins, exact Clopper–Pearson intervals, binomial p-values, and **Export counts · CSV**.
- **Windows** compares residence, within-window distance, and heading across two editable rectangles **A** and **B** with paired Wilcoxon tests.
- **Heading** plots signed heading over local time as trial traces (seam-split at `±180°`), animal circular means, or a `0°`-centred time-by-heading heatmap.
- **Metrics** compares distance, displacement, speed, and tortuosity across treatments with Kruskal–Wallis omnibus p-values and Holm-adjusted Mann–Whitney compact letters.
- **Statistics** presents Rayleigh circular tests, Holm-adjusted pairwise tests, and a sortable, filterable **Trial / Animal Summary Table** with **CSV** export.
- **Diagnostics** reports discovered/duplicate/clone/sidecar/empty-rig counts alongside source distributions.
- Top-rail **PNG** (**P**), **Copy** (**Shift+C**), **SVG** (**S**), and **Export native report** (**Shift+E**) generate aspect-aware 300-DPI publication PNGs (`1240×1160` 1-panel, `2200×1140` 2-panel, `3000×1080` 3-panel, `2200×2120` 4-panel spatial; `2560×1820` `2×2` Targets/Metrics; `2200×1240` Polar/Heading; `1800×720` histograms at `2.5×` scale), copy high-DPI PNGs straight to the clipboard for Keynote/PowerPoint/BioRender/Illustrator, export vector `<svg>` figures (including `2×2` **Overview** composites with `a/b/c/d` tags), and build self-contained journal-style offline HTML figure supplements with sticky section navigation, auto-generated scientific captions, per-figure zoom/reset/download, high-DPI animated flow vectors, and interactive sortable/searchable summary tables.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| **⌘K** / **Ctrl+K** or **/** | Open fuzzy Command Palette |
| **?** | Open Keyboard Shortcuts modal |
| **1–7** | Switch workspace (**Explore**, **Targets**, **Windows**, **Heading**, **Metrics**, **Statistics**, **Diagnostics**) |
| **Alt+1–6** (or **← / →** in Explore) | Switch spatial layer (**Paths**, **Occupancy**, **Flow**, **Polar**, **Transitions**, **Overview 2×2**) |
| **+ / =** and **−** | Smooth animated zoom in / out (`1.25×`) on active spatial canvas |
| **Shift + ↑ / ↓ / ← / →** | Smooth `15%` pan on active spatial canvas |
| **0** or **R** | Reset spatial viewport and chart zoom |
| **G** / **B** / **Shift+B** | Toggle spatial grid / toggle target ROI rings / open Source folder browser |
| **L** | Cycle figure style preset (**Journal** → **Talk / Poster** → **Dense Cloud**) |
| **U** | Toggle **Trial** vs **Animal** statistical unit |
| **C** / **O** / **M** / **F** | Clean publication mode / Curtain ring observer / Mirror pooling / Controls sidebar (`ArrowLeft`/`ArrowRight` on focused sidebar tabs) |
| **Space**, **, / .**, **[ / ]**, **Shift+[ / Shift+]** | Play/pause, step playback `±2%`, previous/next segment, previous/next sibling folder |
| **P** / **S** / **Shift+C** / **Shift+E** | Export 300-DPI PNG / Export vector SVG / Copy PNG to clipboard / Export offline HTML report |
| **Esc** | Close modals & popovers, exit Clean mode, close pinned inspector, or clear solo trial |

## Live and recorded replay

Open **Live MATREX telemetry** from the sidebar (`/live/`), enter the ZeroMQ publisher (`tcp://127.0.0.1:9880`) and topic (`matrex.telemetry.v2`), and select **Connect**. Use **Pause view**, **Resume view**, and **Clear viewing window** without interrupting background reception; see [LIVE_TELEMETRY.md](../LIVE_TELEMETRY.md). Linked Unity **Recorded replay** (`/static/replay.html`) follows Unity's wall-clock timeline (`float64` sub-millisecond offsets); see [REPLAY_PROTOCOL.md](../native_dashboard/REPLAY_PROTOCOL.md).

## Command-line options

| Option | Effect |
| --- | --- |
| `--glob PATH` | Preload a recorded CSV, folder, or glob. |
| `--host ADDRESS` and `--port NUMBER` | Set the server bind address and port. Defaults are 127.0.0.1 and 8060. |
| `--telemetry ENDPOINT` and `--telemetry-topic TOPIC` | Choose the live publisher and topic at startup. |
| `--live-only` | Start in Live and disable recorded file loading and `/api/browse`. |
| `--open-browser` and `--no-browser` | Choose whether to open the browser at startup. |
| `--debug` and `--log-level LEVEL` | Enable development serving or set terminal logging detail. |
| `--replay-token TOKEN` | Enable the MATREX-owned loopback replay bridge. |

See the [legacy Dash guide](../LEGACY_DASH.md) if you launch `app.py`.
