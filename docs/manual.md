# daarideepa settings manual

Start the app using the [installation guide](install.md). Open **Source → Load sample** to try the controls with two synthetic treatments. Use the **☰** button to open the analysis sidebar, press **⌘K** / **Ctrl+K** (or **/**) for the fuzzy Command Palette, or press **?** for all keyboard shortcuts.

## Load and navigate

**Source** accepts a CSV, a directory searched recursively, or a glob such as `/data/choice/**/*.csv.gz`, and provides a built-in read-only **Folder browser** (`/api/browse`) with root pills, breadcrumbs, CSV/byte/rig hints, and recent paths. You can also drag and drop a folder from Finder/Explorer: mounted `/Volumes/*` roots, `TRAJ_DATA_ROOT`, and the workspace tree are matched locally without uploading files. When a session folder sits alongside sibling runs, use the top-rail **◀ / ▶** stepper (**Shift+[** / **Shift+]**) to step across sessions in one click.

MATREX trajectory CSVs require **Current Time**, **CurrentStep**, **GameObjectPosX**, and **GameObjectPosZ** (**CurrentTrial** is optional and defaults to `0` on older 2023 schemas). Optional columns unlock additional coordinate spaces and metadata: **GameObjectRotY** (body yaw in degrees), **GameObjectPosY** (3D flight altitude), **SensPosX** / **SensPosY** (unwrapped spherical-treadmill or wingbeat coordinates), **SensRotYRad** / **SensRotY** (Rekkefly wingbeat differential or ball yaw), **ConfigFile**, **AnimalID** / **FlyID**, and protocol columns (**stepName**, **loopIndex**, **blackSideAtTrialStart**). Preflight automatically skips macOS `._*` AppleDouble files, non-trajectory sidecars (`*SimulatedData*`, `*BandData*`, `DL220THP_Thermo*`), and virtual stimulus CSVs (`*Clone*`, `Grating Generator`), and deduplicates archive/backup copies by size and content digest. Keep scene JSON and animal metadata (`AnimalMetadata.json` or `FlyMetaData.json`, plus optional `StreamingAssets/` scene JSONs) with the recording; multi-session parameter sweeps with differing target coordinates under one config name are resolved automatically per folder. A segment is scoped to `SourceFile + CurrentTrial + CurrentStep`. Positive X is right and positive Z is forward.

Select a workspace from the top rail (**1–7**), or switch spatial layers in **Explore** (**← / →**). Drag a spatial plot to pan, scroll or pinch to zoom, and double-click (or **F**) to fit. Removable chips in the **Active filter bar** summarize every active subset or quality gate. **Clean** (**C**) hides chrome and collapses the sidebar for presentation. **Reset view** fits the plots.

## Sidebar settings

Controls are organized into three scoped tabs beneath the dataset provenance badge (showing retained segments, rows, animals, and effective `Δt`):

| Tab & group | Controls |
| --- | --- |
| **Subset & Split** · Dataset and animal visibility | Toggle animals individually (with colour swatches; double-click to solo) or use **Show all**, **Hide all**, or **Invert**. |
| **Subset & Split** · Subsets, coordinate space, and panels | Choose **Coordinate space**: **Arena (X/Z)**, **Sensor (SensPosX/Y)** for open-loop treadmill runs, or **Altitude (Z/Y)** for 3D flight trajectories. Split or colour by **Treatment**, **Scene**, **VR arena**, **Animal**, **Source folder**, dynamic MATREX metadata (**Sex**, **Session comment**, **Experimenter**, **Step name**, **Loop index**, **Initial swap side**), **ROI outcome**, **Trial**, **Replicate order**, **Time**, **Velocity**, **Tortuosity**, **Altitude**, or **Flight state**. Set **Point budget**, **Panel columns**, **Moving samples only** (**Walk threshold**), **Spatial grid**, and **Marginal distributions** (**M**). |
| **Subset & Split** · Mirror pairing | **Pool matched panel pairs** (**R**) combines matched left/right or control groups in one reference frame around a configurable X or Z mirror coordinate, persisted in URLs and JSON view recipes. |
| **Filters & Gates** · Data filters and rig gates | Filter categories with **All**, **None**, or **Invert**. Set ranges for trial, step, replicate order, local time, resultant `R` (`0.01` step), peak smoothed velocity, net displacement, and distance. Enable **Exclude empty / unmounted rigs** (auto-detected from `system_config.json` and motionless placeholder IDs) or **Min steering variance (rad²)** to gate tethered open-loop artifacts, plus **Jump threshold**, **Buffer (ms)**, **Min displacement**, and **Trim each edge**. |
| **Filters & Gates** · Flight & Targets | **Flight** appears for explicit `flightDetected` columns or auto-derived Rekkefly `SensRotYRad` wingbeat variance (**Dim non-flying intervals**, **Filter by trial flight time**, **Minimum flying (%)**, **Variance override**). **Targets and ROI mask** controls target ring visibility, **Reach radius**, **Reached trials only**, **Trim after ROI exit**, and **Expected right fraction** (`0.50` default). |
| **Style & Recipe** · Labels, statistical unit, units, and recipe | Rename categories and drag panels to reorder linked views. Choose **Statistical unit** (**Trial** vs **Animal**), **Polar R min/max**, and **Valid points min**. Display units (**cm** or **m**) auto-detect from scene scale and arena extent with manual override. **Capture**, **Copy**, **Download**, or **Apply** a `daari-deepa-view/v1` JSON recipe (loadable in Python via `trajectory_dashboard.load_view_recipe()`). |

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

## Recorded flight and path tortuosity

When MATREX saves `flightDetected` / `flightVarianceRadiansSquared`, a blank override uses the recorded detector state; on Rekkefly tethered-flight recordings without `flightDetected`, rolling 1-second angular variance of differential wingbeat `SensRotYRad` (`WBA_L − WBA_R`, default threshold `0.01 rad²`) is derived automatically before row retention. **Flight → Dim non-flying intervals** desaturates non-flying intervals, while **Filter by trial flight time** keeps segments meeting **Minimum flying (%)** across all workspaces.

Local path **Tortuosity** (`path / chord`) is computed over a frame-rate-independent `2.0 s` sliding time window (stationary or 1-sample segments remain `NaN`, never `1.0`). Circular resultants (`segmentOrientationR`, `segmentMovementR`) and steering variance (`segmentSteeringVar`) are computed on full pre-retention trajectories so subsampling never inflates `R`.

## Other workspaces and exports

- **Targets** disaggregates first-choice fractions, `rowDt`-weighted target residence, continuous-chord entry latency, and heading error by **Panel × Side** (`<Treatment> · L`, `<Treatment> · R`) with paired animal lines, violins, exact Clopper–Pearson intervals, binomial p-values, and **Export counts · CSV**.
- **Windows** compares residence, within-window distance, and heading across two editable rectangles **A** and **B** with paired Wilcoxon tests.
- **Heading** plots signed heading over local time as trial traces (seam-split at `±180°`), animal circular means, or a `0°`-centred time-by-heading heatmap.
- **Metrics** compares distance, displacement, speed, and tortuosity across treatments with Kruskal–Wallis omnibus p-values and Holm-adjusted Mann–Whitney compact letters.
- **Statistics** presents Rayleigh circular tests, Holm-adjusted pairwise tests, and a sortable, filterable **Trial / Animal Summary Table** with **CSV** export.
- **Diagnostics** reports discovered/duplicate/clone/sidecar/empty-rig counts alongside source distributions.
- Top-rail **PNG**, **SVG**, and **Export native report** generate high-DPI rasters, publication vector `<svg>` figures (including `2×2` **Overview** composites), and self-contained offline HTML reports with interactive zoom, animated flow, summary tables, and embedded view recipes.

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
