/**
 * Contextual Inline Documentation Popovers (`ⓘ`), Crisp SVG Concept Diagrams,
 * and Interactive Searchable In-App Field Guide (`#guide-modal`, shortcut `H`).
 *
 * Zero-dependency ES module wired from `app.js` and `command_palette.js`.
 */

function escapeDocHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const PYTHON_RECIPE_SNIPPET = [
  "from trajectory_dashboard import load_view_recipe",
  'res = load_view_recipe("daarideepa-view.json")',
  "df = res.filter_result.filtered",
  "print(res.groups.keys(), len(df))",
].join("\n");

export const SVG_COORDINATE_SPACE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 118" role="img" aria-label="Arena X/Z ground frame, unwrapped Sensor/Treadmill space, and 3D Altitude Z/Y profile">
  <rect x="2" y="3" width="110" height="112" rx="7" fill="#ffffff" stroke="#d5e2de"/>
  <text x="57" y="15.5" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075850" letter-spacing="0.05em">ARENA X / Z</text>
  <line x1="18" y1="68" x2="80" y2="68" stroke="#9db2ac" stroke-width="1" stroke-dasharray="2.5 2"/>
  <line x1="57" y1="95" x2="57" y2="34" stroke="#0a746a" stroke-width="1.5"/>
  <polygon points="57,29 53.8,35.5 60.2,35.5" fill="#0a746a"/>
  <polygon points="84,68 77.5,65 77.5,71" fill="#50635c"/>
  <text x="57" y="26" text-anchor="middle" font-size="7.5" font-weight="700" fill="#0a746a">0° (+Z)</text>
  <text x="86" y="70.5" text-anchor="start" font-size="7" font-weight="600" fill="#50635c">+90°</text>
  <text x="31" y="82" text-anchor="middle" font-size="7.5" font-weight="700" fill="#2e6794">L &lt; 0</text>
  <text x="80" y="82" text-anchor="middle" font-size="7.5" font-weight="700" fill="#d45b3e">R &gt; 0</text>
  <path d="M57,88 C58,73 64,58 76,42" fill="none" stroke="#d45b3e" stroke-width="1.8" stroke-linecap="round"/>
  <circle cx="76" cy="42" r="2.4" fill="#d45b3e"/>
  <path d="M57,54 A14,14 0 0,1 68,58" fill="none" stroke="#0a746a" stroke-width="1.1"/>
  <text x="67" y="51.5" font-size="7.5" font-weight="700" fill="#0a746a">+θ</text>
  <text x="57" y="108" text-anchor="middle" font-size="7.5" fill="#50635c">Unity ground</text>

  <rect x="117" y="3" width="110" height="112" rx="7" fill="#ffffff" stroke="#d5e2de"/>
  <text x="172" y="16" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075850" letter-spacing="0.05em">SENSOR X / Y</text>
  <g stroke="#e4eeeb" stroke-width="0.9">
    <line x1="127" y1="42" x2="217" y2="42"/><line x1="127" y1="64" x2="217" y2="64"/><line x1="127" y1="86" x2="217" y2="86"/>
    <line x1="148" y1="26" x2="148" y2="94"/><line x1="172" y1="26" x2="172" y2="94"/><line x1="196" y1="26" x2="196" y2="94"/>
  </g>
  <circle cx="143" cy="79" r="11" fill="#eef6f4" stroke="#2e6794" stroke-width="1.2"/>
  <ellipse cx="143" cy="79" rx="11" ry="4" fill="none" stroke="#2e6794" stroke-width="0.9" stroke-dasharray="2 1.5"/>
  <path d="M143,79 C155,74 162,53 178,49 S199,38 209,31" fill="none" stroke="#2e6794" stroke-width="1.9" stroke-linecap="round"/>
  <polygon points="212,29 204.8,30.5 208.5,35.8" fill="#2e6794"/>
  <text x="172" y="108" text-anchor="middle" font-size="7.5" fill="#50635c">Unwrapped ball</text>

  <rect x="232" y="3" width="110" height="112" rx="7" fill="#ffffff" stroke="#d5e2de"/>
  <text x="287" y="16" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075850" letter-spacing="0.05em">ALTITUDE Z / Y</text>
  <path d="M248,88 L248,30 M248,88 L328,88" fill="none" stroke="#6d8079" stroke-width="1.2"/>
  <polygon points="248,26 245,32 251,32" fill="#6d8079"/>
  <polygon points="332,88 326,85 326,91" fill="#6d8079"/>
  <path d="M250,84 C266,80 276,46 294,50 S314,36 326,38 L326,88 L250,88 Z" fill="rgba(10,116,106,0.12)"/>
  <path d="M250,84 C266,80 276,46 294,50 S314,36 326,38" fill="none" stroke="#0a746a" stroke-width="1.9" stroke-linecap="round"/>
  <text x="256" y="33" font-size="7.5" font-weight="700" fill="#0a746a">+Y</text>
  <text x="323" y="98" text-anchor="end" font-size="7" font-weight="600" fill="#50635c">+Z</text>
  <text x="287" y="108" text-anchor="middle" font-size="7.5" fill="#50635c">3D flight height</text>
</svg>`;

export const SVG_FLIGHT_MORPHOLOGY = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 148" role="img" aria-label="1-D continuous-time flight bout morphology: raw wingbeat variance, morphological Closing bridging 120 ms dip, and Opening removing 150 ms twitch">
  <rect x="2" y="2" width="340" height="144" rx="8" fill="#ffffff" stroke="#d5e2de"/>

  <!-- Row 1: Raw WBA variance V(t) > theta -->
  <text x="10" y="24" font-size="8.5" font-weight="700" fill="#14231f">1. Raw V(t) &gt; θ</text>
  <text x="10" y="35" font-size="7.5" fill="#6d8079">WBA var (rad²)</text>
  <rect x="176" y="14" width="22" height="29" rx="2" fill="#fff1f0"/>
  <rect x="278" y="14" width="22" height="29" rx="2" fill="#fff8eb"/>
  <line x1="112" y1="31" x2="332" y2="31" stroke="#9db2ac" stroke-width="0.9" stroke-dasharray="2.5 2"/>
  <text x="334" y="33" text-anchor="end" font-size="7" font-weight="700" fill="#6d8079">θ</text>
  <path d="M114,41 L130,41 L130,19 L176,19 L176,41 L198,41 L198,19 L248,19 L248,41 L278,41 L278,19 L300,19 L300,41 L326,41" fill="none" stroke="#263833" stroke-width="1.6" stroke-linejoin="round"/>
  <text x="187" y="12" text-anchor="middle" font-size="7" font-weight="700" fill="#b42d32">120 ms dip</text>
  <text x="289" y="12" text-anchor="middle" font-size="7" font-weight="700" fill="#b86e14">150 ms twitch</text>

  <line x1="10" y1="50" x2="334" y2="50" stroke="#edf3f1" stroke-width="1"/>

  <!-- Row 2: Closing (dilate -> erode, 250 ms) -->
  <text x="10" y="69" font-size="8.5" font-weight="700" fill="#075850">2. Closing</text>
  <text x="10" y="80" font-size="7.5" fill="#50635c">dilate → erode (250 ms)</text>
  <rect x="130" y="63" width="118" height="22" fill="rgba(10,116,106,0.12)"/>
  <rect x="176" y="63" width="22" height="22" fill="rgba(10,116,106,0.28)"/>
  <path d="M114,85 L130,85 L130,63 L248,63 L248,85 L278,85 L278,63 L300,63 L300,85 L326,85" fill="none" stroke="#0a746a" stroke-width="1.65" stroke-linejoin="round"/>
  <text x="187" y="59" text-anchor="middle" font-size="7" font-weight="700" fill="#0a746a">bridged (&lt;250 ms)</text>

  <line x1="10" y1="95" x2="334" y2="95" stroke="#edf3f1" stroke-width="1"/>

  <!-- Row 3: Opening (erode -> dilate, 300 ms) -->
  <text x="10" y="114" font-size="8.5" font-weight="700" fill="#075850">3. Opening</text>
  <text x="10" y="125" font-size="7.5" fill="#50635c">erode → dilate (300 ms)</text>
  <rect x="130" y="108" width="118" height="22" fill="rgba(10,116,106,0.18)"/>
  <path d="M114,130 L130,130 L130,108 L248,108 L248,130 L326,130" fill="none" stroke="#0a746a" stroke-width="1.8" stroke-linejoin="round"/>
  <line x1="278" y1="115" x2="300" y2="115" stroke="#b86e14" stroke-width="1" stroke-dasharray="2 2"/>
  <text x="289" y="105" text-anchor="middle" font-size="7" font-weight="600" fill="#8f5b14">pruned (&lt;300 ms)</text>
  <circle cx="248" cy="119" r="2.6" fill="#d45b3e"/>
  <text x="189" y="141" text-anchor="middle" font-size="7.5" font-weight="700" fill="#075850">Clean bout · 1→0 = stop (0-bout trials excluded on stop caps)</text>
</svg>`;

export const SVG_TARGETS_ROI = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 122" role="img" aria-label="Continuous circleChordSpan line-segment intersection and Clopper-Pearson binomial choice summary">
  <rect x="2" y="2" width="196" height="118" rx="8" fill="#ffffff" stroke="#d5e2de"/>
  <text x="100" y="16" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075850" letter-spacing="0.04em">CONTINUOUS CHORD INTERSECTION</text>
  <circle cx="108" cy="64" r="32" fill="rgba(212,91,62,0.09)" stroke="#d45b3e" stroke-width="1.5" stroke-dasharray="4 3"/>
  <circle cx="108" cy="64" r="2" fill="#d45b3e"/>
  <line x1="108" y1="64" x2="136" y2="80" stroke="#d45b3e" stroke-width="0.9" stroke-dasharray="2 2"/>
  <text x="126" y="79" font-size="7.5" font-weight="700" fill="#ab432a">r</text>
  <!-- Subsampled chord p_k -> p_{k+1} -->
  <line x1="34" y1="90" x2="78.5" y2="51.2" stroke="#6d8079" stroke-width="1.4" stroke-dasharray="3 2"/>
  <line x1="78.5" y1="51.2" x2="128.4" y2="39.3" stroke="#0a746a" stroke-width="2.8" stroke-linecap="round"/>
  <line x1="128.4" y1="39.3" x2="172" y2="29" stroke="#0a746a" stroke-width="1.5"/>
  <circle cx="34" cy="90" r="2.8" fill="#50635c"/>
  <circle cx="172" cy="29" r="2.8" fill="#0a746a"/>
  <circle cx="78.5" cy="51.2" r="3.4" fill="#ffffff" stroke="#0a746a" stroke-width="1.8"/>
  <circle cx="128.4" cy="39.3" r="3.0" fill="#ffffff" stroke="#0a746a" stroke-width="1.5"/>
  <text x="30" y="102" font-size="7.5" font-weight="600" fill="#50635c">pₖ</text>
  <text x="174" y="27" font-size="7.5" font-weight="600" fill="#0a746a">pₖ₊₁</text>
  <text x="64" y="44" text-anchor="end" font-size="7.5" font-weight="700" fill="#075850">u₀ entry</text>
  <text x="100" y="111" text-anchor="middle" font-size="7.5" fill="#50635c">dt_in = rowDt · (u₁ − u₀)</text>

  <rect x="204" y="2" width="138" height="118" rx="8" fill="#ffffff" stroke="#d5e2de"/>
  <text x="273" y="16" text-anchor="middle" font-size="8.5" font-weight="700" fill="#075850" letter-spacing="0.04em">FIRST CHOICE &amp; 95% CI</text>
  <rect x="218" y="30" width="48" height="22" rx="4" fill="#eef4f9" stroke="#2e6794" stroke-width="1"/>
  <text x="242" y="44" text-anchor="middle" font-size="8" font-weight="700" fill="#2e6794">L first</text>
  <rect x="278" y="30" width="48" height="22" rx="4" fill="#fdefeb" stroke="#d45b3e" stroke-width="1"/>
  <text x="302" y="44" text-anchor="middle" font-size="8" font-weight="700" fill="#ab432a">R first</text>
  <line x1="220" y1="80" x2="326" y2="80" stroke="#cbd9d5" stroke-width="2" stroke-linecap="round"/>
  <line x1="273" y1="64" x2="273" y2="94" stroke="#9db2ac" stroke-width="1.1" stroke-dasharray="2.5 2"/>
  <text x="273" y="61" text-anchor="middle" font-size="7" fill="#6d8079">p₀ = 0.5</text>
  <line x1="280" y1="80" x2="314" y2="80" stroke="#d45b3e" stroke-width="3" stroke-linecap="round"/>
  <circle cx="298" cy="80" r="4" fill="#d45b3e" stroke="#ffffff" stroke-width="1.2"/>
  <text x="273" y="109" text-anchor="middle" font-size="7.5" fill="#50635c">Clopper–Pearson 95% CI</text>
</svg>`;

export const SVG_MIRROR_POOLING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 100" role="img" aria-label="Counterbalanced mirror reflection X' = 2c - X and theta' = -theta across mirror line x = c">
  <rect x="2" y="2" width="340" height="96" rx="8" fill="#ffffff" stroke="#d5e2de"/>
  <line x1="172" y1="15" x2="172" y2="88" stroke="#0a746a" stroke-width="1.4" stroke-dasharray="4 3"/>
  <text x="172" y="11.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="#075850">Mirror axis x = c</text>
  <circle cx="96" cy="34" r="9" fill="#eef4f9" stroke="#2e6794" stroke-width="1.3"/>
  <text x="96" y="37" text-anchor="middle" font-size="7.5" font-weight="700" fill="#2e6794">−X</text>
  <path d="M136,80 C132,62 118,50 103,41" fill="none" stroke="#2e6794" stroke-width="1.8" stroke-linecap="round"/>
  <text x="86" y="86" text-anchor="middle" font-size="7.5" fill="#50635c">Reflected (−θ → +θ)</text>
  <path d="M126,56 L214,56" fill="none" stroke="#0a746a" stroke-width="1.2"/>
  <polygon points="219,56 212,52.8 212,59.2" fill="#0a746a"/>
  <text x="172" y="51" text-anchor="middle" font-size="7.5" font-weight="700" fill="#0a746a">X' = 2c − X</text>
  <circle cx="248" cy="34" r="9" fill="#fdefeb" stroke="#d45b3e" stroke-width="1.3"/>
  <text x="248" y="37" text-anchor="middle" font-size="7.5" font-weight="700" fill="#ab432a">+X</text>
  <path d="M208,80 C212,62 226,50 241,41" fill="none" stroke="#d45b3e" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M206,82 C214,64 228,52 243,43" fill="none" stroke="#2e6794" stroke-width="1.5" stroke-dasharray="3 2" stroke-linecap="round"/>
  <text x="256" y="86" text-anchor="middle" font-size="7.5" font-weight="600" fill="#075850">Pooled common frame</text>
</svg>`;

export const SVG_POLAR_STATS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 344 106" role="img" aria-label="Polar resultant vector R, Rayleigh uniformity Z = nR^2, and permutation mean-angle difference">
  <rect x="2" y="2" width="340" height="102" rx="8" fill="#ffffff" stroke="#d5e2de"/>
  <circle cx="82" cy="54" r="36" fill="#f7faf9" stroke="#cbd9d5" stroke-width="1.1"/>
  <circle cx="82" cy="54" r="18" fill="none" stroke="#e2ece9" stroke-width="0.9" stroke-dasharray="2 2"/>
  <line x1="82" y1="90" x2="82" y2="18" stroke="#cbd9d5" stroke-width="0.9"/>
  <line x1="46" y1="54" x2="118" y2="54" stroke="#cbd9d5" stroke-width="0.9"/>
  <line x1="82" y1="54" x2="98" y2="24" stroke="#9dc8bf" stroke-width="1.1"/>
  <line x1="82" y1="54" x2="108" y2="33" stroke="#9dc8bf" stroke-width="1.1"/>
  <line x1="82" y1="54" x2="103" y2="28" stroke="#0a746a" stroke-width="2.4" stroke-linecap="round"/>
  <polygon points="105,25 98.5,28.5 103.5,32.5" fill="#0a746a"/>
  <text x="82" y="13" text-anchor="middle" font-size="7.5" font-weight="700" fill="#075850">0° (+Z)</text>
  <text x="140" y="32" font-size="8.5" font-weight="700" fill="#14231f">Pre-retention resultant R ∈ [0, 1]</text>
  <text x="140" y="47" font-size="8" fill="#50635c">• Rayleigh Z = nR² (* p&lt;.05, ** .01, *** .001)</text>
  <text x="140" y="62" font-size="8" fill="#50635c">• Animal unit pools sample-weighted vectors</text>
  <text x="140" y="77" font-size="8" fill="#50635c">• 4,999-perm Δμ test + Holm compact letters</text>
  <text x="140" y="92" font-size="7.5" font-weight="600" fill="#0a746a">Immune to 2M-row chord subsampling bias</text>
</svg>`;

export const GUIDE_CHAPTERS = [
  {
    id: "overview",
    title: "Overview & Quick Start",
    shortTitle: "Quick Start",
    summary: "Drop any MATREX recording folder, switch spatial layers with Alt+1–6 or 1–7, inspect individual trials on click, and press H or ⓘ anywhere for exact methods.",
    callout: "Zero-mutation guarantee: daarideepa reads CSV, .csv.gz, and scene JSON metadata strictly read-only in memory and package-free typed browser arrays — raw experiment drives are never modified.",
    topics: ["units-exports"],
  },
  {
    id: "spaces",
    title: "MATREX Data & Spaces",
    shortTitle: "Data & Spaces",
    summary: "Atomic SourceFile + Trial + Step segment identity, Unity ground vs unwrapped treadmill sensor vs 3D altitude frames, empty-rig exclusion, and counterbalanced mirror pooling.",
    callout: "Always scope replicates by _seg_id = SourceFile + CurrentTrial + CurrentStep — restarted MATREX sessions reuse trial numbers across files.",
    topics: ["coordinate-space", "rig-gates", "mirror-pooling"],
  },
  {
    id: "flight",
    title: "Flight & Bout Morphology",
    shortTitle: "Flight & Bouts",
    summary: "Rolling 1 s differential wingbeat variance V(t) > θ, continuous-time binary Closing (dilate → erode) then Opening (erode → dilate), and trial/whole-run motivation stop caps.",
    callout: "Motionless 0-bout sitting trials (0% flight) are strictly excluded whenever any stop or non-flying-bout gate is active so 0 stops never passes 0 ≤ 0.",
    topics: ["flight-morphology"],
  },
  {
    id: "spatial",
    title: "Spatial Observers",
    shortTitle: "Spatial Layers",
    summary: "Shared multi-ring Curtain crossing filters, rowDt time-weighted Occupancy grids, OKLCH local circular Flow fields, Amanatides–Woo cell Transitions, and seam-split Heading traces.",
    callout: "Point budget affects GPU line rendering only — spatial grids, filters, ROI counts, and inferential statistics always run on every retained sample.",
    topics: ["curtain-observer", "occupancy-grid", "flow-field", "transitions", "heading-time"],
  },
  {
    id: "targets",
    title: "Targets & Windows",
    shortTitle: "Targets & Windows",
    summary: "Continuous line-segment/circle ROI chord intersection, mutually exclusive L/R first choices, exact Clopper–Pearson 95% CIs, and paired Wilcoxon spatial observation windows.",
    callout: "Choice fractions use the quality- and curtain-filtered trial denominator before Reached-only or Trim-after-exit masks so attraction rates remain unbiased.",
    topics: ["targets-roi", "windows"],
  },
  {
    id: "inference",
    title: "Metrics & Circular Inference",
    shortTitle: "Metrics & Stats",
    summary: "Pre-retention path kinematics, 2.0 s local tortuosity, Rayleigh circular uniformity, 4,999-permutation mean-angle tests, Kruskal–Wallis omnibus, and Holm compact letters.",
    callout: "Press U at any time to switch independent statistical units between Trial (segment) and Animal (mean per fly@VR) across Polar, Targets, Metrics, and Statistics.",
    topics: ["polar-stats", "trial-metrics", "inference-stats"],
  },
  {
    id: "exports",
    title: "Publication Exports & Python API",
    shortTitle: "Exports & Python",
    summary: "Aspect-aware 300-DPI PNG plates (P), Clipboard PNG (Shift+C), Vector SVG (S), self-contained offline HTML figure supplements (Shift+E), and reproducible daari-deepa-view/v1 recipes.",
    callout: "Every URL and exported JSON recipe translates 1-to-1 into Python via trajectory_dashboard.load_view_recipe() with identical rig, flight, and subset gates.",
    topics: ["units-exports", "view-recipe"],
  },
];

export const TOPICS = {
  "coordinate-space": {
    id: "coordinate-space",
    kicker: "MATREX Geometry",
    title: "Coordinate Spaces (Arena, Sensor & Altitude)",
    cmdkLabel: "Docs: Coordinate spaces (Arena X/Z, Sensor & 3D Altitude)",
    chapter: "spaces",
    svg: SVG_COORDINATE_SPACE,
    body: `
      <p>Switch spatial projection without reloading CSVs:</p>
      <ul>
        <li><b>Arena X / Z (world ground):</b> Unity left-handed plane where <code>0° = +Z</code> (forward), <code>+90° = +X</code> (right), and <code>Left &lt; 0 &lt; Right</code>.</li>
        <li><b>Sensor / treadmill (unwrapped):</b> Integrates <code>SensPosX / SensPosY</code> for open-loop <code>ClosedLoopPosition = false</code> optomotor or spherical-ball runs.</li>
        <li><b>Altitude profile (Z / Y):</b> Plots forward <code>GameObjectPosZ</code> against vertical 3D flight height <code>GameObjectPosY</code>.</li>
      </ul>`,
    locate: {sidebarTab: "subset", controlId: "coordinate-space", label: "Locate Coordinate space"},
  },

  "rig-gates": {
    id: "rig-gates",
    kicker: "Ingest & Quality Gates",
    title: "Atomic Segments & MATREX Rig Quality Gates",
    cmdkLabel: "Docs: Atomic segment rule & MATREX empty-rig quality gates",
    chapter: "spaces",
    body: `
      <p>Every replicate is scoped to the atomic key <code>_seg_id = SourceFile + CurrentTrial + CurrentStep</code> after numeric normalization (never regrouped by <code>(Trial, Step)</code> alone).</p>
      <ul>
        <li><b>Exclude empty / unmounted rigs:</b> Auto-detects inactive arenas from <code>system_config.json</code> plus zero-variance placeholder IDs (<code>"Ant ID"</code>, <code>"0"</code>, <code>"empty"</code>).</li>
        <li><b>Min steering variance:</b> Rejects motionless tethered trials whose constant yaw produces artificial <code>R = 1.00</code>.</li>
        <li><b>Jump threshold &amp; Buffer (ms):</b> Masks tracking teleports / MAD-gated velocity spikes and inserts polyline breaks so chords never bridge gaps.</li>
      </ul>`,
    locate: {sidebarTab: "filters", cardId: "rig-gates-card", controlId: "exclude-empty-rigs", label: "Locate Rig & quality gates"},
  },

  "flight-morphology": {
    id: "flight-morphology",
    kicker: "Flight & Motivation",
    title: "1-D Bout Debounce (Closing → Opening) & Stop Gates",
    cmdkLabel: "Docs: Flight bout debounce (dilate/erode) & motivation stop gates",
    chapter: "flight",
    svg: SVG_FLIGHT_MORPHOLOGY,
    body: `
      <p>Classifies flight from recorded detector state or rolling 1 s wingbeat variance <code>V(t) = Var₁ₛ(SensRotYRad) &gt; θ</code> (<code>0.01 rad²</code> auto), then cleans tracker flicker in continuous sample time (<code>rowDt</code>):</p>
      <ul>
        <li><b>1. Closing (<code>dilate → erode</code>, 250 ms):</b> Bridges internal <code>1 → 0 → 1</code> dropouts shorter than <code>Bridge stop gaps</code> without shifting outer bout edges.</li>
        <li><b>2. Opening (<code>erode → dilate</code>, 300 ms):</b> Removes isolated <code>0 → 1 → 0</code> wing twitches shorter than <code>Min flight bout</code> while keeping 100%-flying trials intact.</li>
        <li><b>Bouts &amp; Stop caps:</b> Counts cleaned <code>Bouts</code>, <code>Trial stops (1 → 0)</code>, and <code>Whole-run stops (fly@VR)</code>. Sitting <code>0</code>-bout trials are strictly excluded whenever any stop cap is active.</li>
      </ul>`,
    locate: {
      sidebarTab: "filters",
      cardId: "flight-controls",
      fallbackCardId: "rig-gates-card",
      controlId: "flight-gap-fill-ms",
      label: "Locate Flight & motivation",
    },
  },

  "mirror-pooling": {
    id: "mirror-pooling",
    kicker: "Counterbalanced Design",
    title: "Mirror Pairing & Reflected Coordinate Frame",
    cmdkLabel: "Docs: Mirror pairing & counterbalanced reflection (X' = 2c - X)",
    chapter: "spaces",
    svg: SVG_MIRROR_POOLING,
    body: `
      <p>Pools counterbalanced stimulus pairs (e.g., Left-stimulus vs Right-stimulus) into one interpretable reference frame across shared mirror coordinate <code>c</code> (shortcut <kbd>M</kbd>):</p>
      <ul>
        <li><b>X-axis reflection (left/right):</b> <code>X' = 2c − X</code> and signed yaw <code>θ' = −θ</code>.</li>
        <li><b>Z-axis reflection (forward/back):</b> <code>Z' = 2c − Z</code> and <code>θ' = wrap(180° − θ)</code>.</li>
        <li>Target ROIs reflect identically so choice counts, flow fields, and polar resultants align in the reference frame.</li>
      </ul>`,
    locate: {sidebarTab: "subset", controlId: "mirror-axis", label: "Locate Mirror pairing"},
  },

  "curtain-observer": {
    id: "curtain-observer",
    kicker: "Spatial Subset",
    title: "Shared Multi-Ring Curtain Observer",
    cmdkLabel: "Docs: Curtain multi-ring Any/All crossing observer",
    chapter: "spatial",
    body: `
      <p>Interactive spatial crossing filter shared across every workspace and spatial layer (shortcut <kbd>O</kbd>):</p>
      <ul>
        <li><b>Any / All rings:</b> Retain trajectories intersecting at least one ring (<code>Any</code>) or every ring (<code>All</code>), dragged directly on spatial canvases.</li>
        <li><b>Past vs future split:</b> Renders pre-crossing history muted and post-crossing trajectory segments at full saturation, while keeping non-matching context optional.</li>
      </ul>`,
    locate: {workspace: "trajectory", openCurtain: true, controlId: "ring-enabled", label: "Open Curtain observer"},
  },

  "occupancy-grid": {
    id: "occupancy-grid",
    kicker: "Spatial Density",
    title: "Occupancy Grid & Per-Sample rowDt Time-Weighting",
    cmdkLabel: "Docs: Occupancy grid alignment & rowDt time-weighting",
    chapter: "spatial",
    body: `
      <p>Computes 2-D spatial residence across linked panel splits (<kbd>⌥2</kbd>):</p>
      <ul>
        <li><b>Origin alignment:</b> Toggle <b>Centre a cell on origin</b> so <code>(0, 0)</code> sits at the centre of one bin rather than the shared corner of four bins.</li>
        <li><b>Exact <code>rowDt</code> integration:</b> <b>Seconds</b> and <b>Percent</b> modes accumulate true per-sample elapsed <code>rowDt</code> from pre-retention timestamps — immune to 2M-row subsampling bias and mixed rig frame rates.</li>
      </ul>`,
    locate: {workspace: "occupancy", label: "Open Occupancy layer"},
  },

  "flow-field": {
    id: "flow-field",
    kicker: "Vector Field",
    title: "Local Circular Flow Field & OKLCH Hue",
    cmdkLabel: "Docs: Local circular flow field & OKLCH direction hue",
    chapter: "spatial",
    body: `
      <p>Summarizes local heading structure inside each spatial grid cell (<kbd>⌥3</kbd>):</p>
      <ul>
        <li><b>Cell resultant <code>R</code>:</b> Mean direction <code>μ = atan2(∑ sin θ, ∑ cos θ)</code> and concentration <code>R = ‖∑ u‖ / n</code> control streamline coherence and angular spread.</li>
        <li><b>OKLCH cyclic colour:</b> Encodes <code>360°</code> direction with constant perceptual lightness and chroma (no false bright/dark cardinal seams), scaled by sample or <code>rowDt</code> abundance.</li>
      </ul>`,
    locate: {workspace: "direction", label: "Open Flow layer"},
  },

  "polar-stats": {
    id: "polar-stats",
    kicker: "Circular Statistics",
    title: "Polar Resultants, Rayleigh Test & 4,999-Perm Holm",
    cmdkLabel: "Docs: Polar R, Rayleigh uniformity & 4,999-perm circular tests",
    chapter: "inference",
    svg: SVG_POLAR_STATS,
    body: `
      <p>Evaluates directional concentration and panel mean angles (<kbd>⌥4</kbd>, unit toggle <kbd>U</kbd>):</p>
      <ul>
        <li><b>Pre-retention trial <code>R</code>:</b> Computed on full raw trajectories before row subsampling so decimated chords never inflate <code>R</code> (reported to 2 decimals without rounding <code>0.96 → 1</code>).</li>
        <li><b>Animal pooling:</b> Vector-sums sample-weighted trial unit vectors per <code>fly@VR</code>.</li>
        <li><b>Inference:</b> Zar/CircStat <b>Rayleigh</b> uniformity (<code>* p&lt;.05</code>, <code>** p&lt;.01</code>, <code>*** p&lt;.001</code>, <code>n ≥ 5</code>) and <b>4,999-permutation</b> pairwise circular mean tests with <b>Holm</b> adjustment.</li>
      </ul>`,
    locate: {workspace: "polar", label: "Open Polar layer"},
  },

  "transitions": {
    id: "transitions",
    kicker: "Conditional Fate",
    title: "Cell-Entry Transition Probability Observer",
    cmdkLabel: "Docs: Cell-entry transition probability & Amanatides–Woo traversal",
    chapter: "spatial",
    body: `
      <p>Maps conditional downstream fate <code>P(outcome | first entry into cell)</code> (<kbd>⌥5</kbd>):</p>
      <ul>
        <li><b>Amanatides–Woo chord traversal:</b> Ray-casts every continuous step chord across grid cells so high-speed flights or subsampled intervals never skip intermediate bins.</li>
        <li><b>Unique trial support:</b> Each replicate counts at most once per cell (gated by <code>Minimum support</code>) toward crossing or ending in the opposite X/Z arena half. Click any cell to inspect its raw paths.</li>
      </ul>`,
    locate: {workspace: "transitions", label: "Open Transitions layer"},
  },

  "heading-time": {
    id: "heading-time",
    kicker: "Temporal Orientation",
    title: "Signed Heading Over Local Trial Time",
    cmdkLabel: "Docs: Signed heading over time & ±180° seam splitting",
    chapter: "spatial",
    body: `
      <p>Tracks wrapped orientation or movement heading <code>θ(t) ∈ [−180°, +180°]</code> (<code>0° = +Z</code> forward) over local segment time (<kbd>4</kbd>):</p>
      <ul>
        <li><b>Seam-split trial traces:</b> Polylines break cleanly across the <code>±180°</code> wraparound boundary so vertical wrap lines never cut across <code>0°</code>.</li>
        <li><b>Animal mean &amp; density:</b> Equal-trial animal circular mean ± circular SD ribbon, or column-normalized <code>Time × Heading</code> density across <code>0°</code>-centred sectors.</li>
      </ul>`,
    locate: {workspace: "heading", label: "Open Heading workspace"},
  },

  "targets-roi": {
    id: "targets-roi",
    kicker: "Choice & Attraction",
    title: "Continuous Chord–Circle ROI Entry & Binomial Tests",
    cmdkLabel: "Docs: Target ROI chord intersection & Clopper–Pearson binomial CI",
    chapter: "targets",
    svg: SVG_TARGETS_ROI,
    body: `
      <p>Quantifies binary target choice, residence, entry latency, and bearing error (<kbd>2</kbd>):</p>
      <ul>
        <li><b>Continuous <code>circleChordSpan</code>:</b> Analytic segment–circle intersection finds exact sub-frame entry/exit times and integrates <code>rowDt</code> residence inside <code>Reach radius</code>.</li>
        <li><b>Exact binomial &amp; CI:</b> Classifies mutually exclusive <b>Left-first</b> vs <b>Right-first</b> on the unmasked quality-filtered trial table, reporting two-sided exact binomial <code>p</code> (Holm-adjusted across panels) and exact 95% <b>Clopper–Pearson CI</b>.</li>
        <li><b>Panel × Side disaggregation:</b> Splits residence, latency, and heading error <code>Δθ = wrap(θ − β)</code> by <code>Panel · L</code> and <code>Panel · R</code> with paired animal lines.</li>
      </ul>`,
    locate: {workspace: "roi", label: "Open Targets workspace"},
  },

  "windows": {
    id: "windows",
    kicker: "Paired Regions",
    title: "Paired Observation Windows (Wilcoxon Signed-Rank)",
    cmdkLabel: "Docs: Paired Window A vs B Wilcoxon signed-rank test",
    chapter: "targets",
    body: `
      <p>Compares behaviour inside two editable spatial rectangles <b>Window A</b> and <b>Window B</b> (<kbd>3</kbd>):</p>
      <ul>
        <li><b>Within-replicate pairing:</b> Computes residence (<code>rowDt</code> seconds), path walked, and circular mean direction / <code>R</code> in both windows for each replicate.</li>
        <li><b>Wilcoxon signed-rank:</b> Tests paired differences <code>(A − B)</code> via exact conditional sign-permutation (<code>n ≤ 50</code>) or tie- and continuity-corrected normal approximation (<code>n &gt; 50</code>).</li>
      </ul>`,
    locate: {workspace: "windows", label: "Open Windows workspace"},
  },

  "trial-metrics": {
    id: "trial-metrics",
    kicker: "Kinematic Summaries",
    title: "Exact Path, Vector Displacement, Speed & 2 s Tortuosity",
    cmdkLabel: "Docs: Trial path, vector displacement, speed & 2.0 s tortuosity",
    chapter: "inference",
    body: `
      <p>Pre-retention kinematic distributions per <code>Trial</code> or <code>Animal</code> unit (<kbd>5</kbd>):</p>
      <ul>
        <li><b>Distance &amp; Net displacement:</b> Exact cumulative continuous step length vs vector-sum displacement <code>‖∑ Δp‖</code> (discounting pose-continuity reset teleports).</li>
        <li><b>Median speed:</b> Median smoothed ground speed across continuous frames.</li>
        <li><b>2.0 s local tortuosity:</b> Median <code>path / chord</code> over a frame-rate-independent <code>2.0 s</code> sliding time window (<code>1.0</code> straight, <code>&gt; 1</code> sinuous; <code>NaN</code> when stationary).</li>
      </ul>`,
    locate: {workspace: "metrics", label: "Open Metrics workspace"},
  },

  "inference-stats": {
    id: "inference-stats",
    kicker: "Nonparametric Inference",
    title: "Kruskal–Wallis, Holm Pairwise Tests & Compact Letters",
    cmdkLabel: "Docs: Rayleigh, Kruskal–Wallis & Holm compact letters",
    chapter: "inference",
    body: `
      <p>Worker-side nonparametric &amp; circular inference on the exact retained intersection (<kbd>6</kbd>):</p>
      <ul>
        <li><b>Omnibus &amp; pairwise:</b> Tie-corrected <b>Kruskal–Wallis</b> <code>H(df)</code> across panels, followed by two-sided <b>Mann–Whitney U</b> pairwise tests with <b>Holm</b> step-down adjustment.</li>
        <li><b>Compact letters (<code>A, B, AB…</code>):</b> Clique-cover summary — <b>groups sharing any letter do not differ significantly at Holm-adjusted <code>α = 0.05</code></b>.</li>
      </ul>`,
    locate: {workspace: "statistics", label: "Open Statistics workspace"},
  },

  "units-exports": {
    id: "units-exports",
    kicker: "Publication Plates",
    title: "Auto-Calibrated Units, Style Presets & 300-DPI Exports",
    cmdkLabel: "Docs: Auto units, style presets (L) & 300-DPI / SVG / HTML exports",
    chapter: "exports",
    body: `
      <p>Publication-ready physical calibration and figure plates right from the top rail:</p>
      <ul>
        <li><b>Auto physical units:</b> Calibrates <code>cm</code> or <code>m</code> from MATREX scene scale when untouched; cycle <b>Journal / Talk / Dense</b> presets with <kbd>L</kbd> or distraction-free <b>Clean</b> sheet with <kbd>C</kbd>.</li>
        <li><b>One-key exports:</b> 300-DPI PNG (<kbd>P</kbd>, <code>2.5×</code> supersampled), Clipboard PNG (<kbd>⇧C</kbd>), crisp Vector SVG (<kbd>S</kbd>), and offline interactive HTML Supplement (<kbd>⇧E</kbd>).</li>
      </ul>`,
    locate: {sidebarTab: "style", controlId: "unit-scale", label: "Locate Units & figure style"},
  },

  "view-recipe": {
    id: "view-recipe",
    kicker: "Reproducibility",
    title: "View Recipes (daari-deepa-view/v1) & Python API",
    cmdkLabel: "Docs: View recipe JSON & Python load_view_recipe() snippet",
    chapter: "exports",
    code: PYTHON_RECIPE_SNIPPET,
    body: `
      <p>Every subset, rig/flight gate, mirror rule, curtain ring, and display unit persists in the URL and exports as a <code>daari-deepa-view/v1</code> JSON recipe for 1-to-1 Python reproduction:</p>`,
    locate: {sidebarTab: "style", controlId: "recipe-json", label: "Locate View recipe JSON"},
  },
};

export const TOPIC_ORDER = [
  "coordinate-space",
  "rig-gates",
  "flight-morphology",
  "mirror-pooling",
  "curtain-observer",
  "occupancy-grid",
  "flow-field",
  "polar-stats",
  "transitions",
  "heading-time",
  "targets-roi",
  "windows",
  "trial-metrics",
  "inference-stats",
  "units-exports",
  "view-recipe",
];

/**
 * Pure viewport collision clamping math for `#doc-popover`.
 * Ensures the floating popover never clips off top, bottom, left, or right edges.
 */
export function clampPopoverPosition(anchorRect, popoverSize, viewportSize, margin = 12, preferRight = false) {
  const vw = Math.max(320, Number(viewportSize?.width) || 1280);
  const vh = Math.max(240, Number(viewportSize?.height) || 800);
  const pw = Math.min(vw - margin * 2, Math.max(220, Number(popoverSize?.width) || 368));
  const ph = Math.min(vh - margin * 2, Math.max(120, Number(popoverSize?.height) || 320));

  const aLeft = Number(anchorRect?.left) || 0;
  const aTop = Number(anchorRect?.top) || 0;
  const aWidth = Math.max(0, Number(anchorRect?.width) || 18);
  const aHeight = Math.max(0, Number(anchorRect?.height) || 18);
  const aRight = Number.isFinite(Number(anchorRect?.right)) ? Number(anchorRect.right) : aLeft + aWidth;
  const aBottom = Number.isFinite(Number(anchorRect?.bottom)) ? Number(anchorRect.bottom) : aTop + aHeight;

  let left;
  let top;
  let placement = "bottom";

  if (preferRight && aRight + 10 + pw <= vw - margin) {
    left = aRight + 10;
    top = aTop - 10;
    placement = "right";
  } else if (aBottom + 8 + ph <= vh - margin) {
    left = aLeft - 8;
    top = aBottom + 8;
    placement = "bottom";
  } else if (aTop - 8 - ph >= margin) {
    left = aLeft - 8;
    top = aTop - ph - 8;
    placement = "top";
  } else {
    left = aRight + 10 <= vw - pw - margin ? aRight + 10 : aLeft - pw - 10;
    top = aTop;
    placement = "clamped";
  }

  left = Math.max(margin, Math.min(vw - pw - margin, left));
  top = Math.max(margin, Math.min(vh - ph - margin, top));
  const maxHeight = Math.max(160, vh - margin * 2);

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight: Math.round(maxHeight),
    placement,
  };
}

function stripTags(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Filter Field Guide chapters and topics against a live search query.
 */
export function filterGuideEntries(query) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  return GUIDE_CHAPTERS.map(chapter => {
    const chapterHay = `${chapter.title} ${chapter.shortTitle} ${chapter.summary} ${chapter.callout}`.toLowerCase();
    const chapterMatchesAll = terms.length > 0 && terms.every(t => chapterHay.includes(t));
    const matchedTopics = chapter.topics.filter(topicId => {
      if (!terms.length || chapterMatchesAll) return true;
      const t = TOPICS[topicId];
      if (!t) return false;
      const hay = `${t.id} ${t.kicker} ${t.title} ${t.cmdkLabel || ""} ${stripTags(t.body)} ${t.code || ""}`.toLowerCase();
      return terms.every(term => hay.includes(term));
    });
    return {
      chapterId: chapter.id,
      visible: !terms.length || matchedTopics.length > 0 || chapterMatchesAll,
      matchedTopics,
    };
  });
}

async function copyTextSafe(text) {
  if (globalThis.navigator?.clipboard?.writeText) {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  }
  const doc = globalThis.document;
  if (!doc?.createElement || !doc?.body) return false;
  const area = doc.createElement("textarea");
  area.value = text;
  area.style.cssText = "position:fixed;left:-9999px;top:0";
  doc.body.appendChild(area);
  area.select?.();
  const ok = Boolean(doc.execCommand?.("copy"));
  area.remove?.();
  return ok;
}

/**
 * Install contextual `ⓘ` micro-popovers (`#doc-popover`) and the searchable
 * 7-chapter In-App Field Guide (`#guide-modal`, shortcut `H`).
 */
export function installInlineDocs({
  byId = id => globalThis.document?.getElementById?.(id) ?? null,
  openWorkspace = () => {},
  focusControl = () => {},
  showToast = () => {},
} = {}) {
  const doc = globalThis.document;
  const win = globalThis.window || globalThis;
  const popover = byId("doc-popover");
  const guideModal = byId("guide-modal");
  const guideNav = byId("guide-nav");
  const guideContent = byId("guide-content");
  const guideSearchInput = byId("guide-search-input");
  const guideCloseBtn = byId("guide-close");

  let activeBadge = null;
  let activeTopicId = null;
  let activeChapterId = GUIDE_CHAPTERS[0].id;
  let guideRendered = false;
  let suppressScrollSpyUntil = 0;

  const popKicker = popover?.querySelector?.(".doc-popover-kicker") || byId("doc-popover-kicker");
  const popClose = popover?.querySelector?.(".doc-popover-close") || byId("doc-popover-close");
  const popTitle = popover?.querySelector?.(".doc-popover-title") || byId("doc-popover-title");
  const popDiagram = popover?.querySelector?.(".doc-popover-diagram") || byId("doc-popover-diagram");
  const popBody = popover?.querySelector?.(".doc-popover-body") || byId("doc-popover-body");
  const popOpenGuide = popover?.querySelector?.(".doc-open-guide") || byId("doc-open-guide");

  function renderCodeSnippetHtml(buttonClass = "compact guide-copy-btn") {
    return `
      <div class="guide-code">
        <div class="guide-code-head">
          <span>Python · Reproducible subset loader</span>
          <button type="button" class="${buttonClass}" data-copy-python="true">Copy Python snippet</button>
        </div>
        <pre><code>${escapeDocHtml(PYTHON_RECIPE_SNIPPET)}</code></pre>
      </div>`;
  }

  async function triggerCopyPython(btn = null) {
    try {
      await copyTextSafe(PYTHON_RECIPE_SNIPPET);
      if (btn) {
        const prev = btn.textContent;
        btn.textContent = "Copied ✓";
        setTimeout(() => {
          if (btn.textContent === "Copied ✓") btn.textContent = prev || "Copy Python snippet";
        }, 1500);
      }
      showToast("Copied Python snippet", "Paste into Python to load the exact browser recipe.");
      return true;
    } catch (_) {
      showToast("Could not copy automatically", "Select the load_view_recipe snippet to copy.");
      return false;
    }
  }

  function locateTarget(topicOrId) {
    const topic = typeof topicOrId === "string" ? TOPICS[topicOrId] : topicOrId;
    if (!topic?.locate) return false;
    closePopover();
    closeGuide();
    const spec = topic.locate;
    if (spec.workspace) {
      openWorkspace(spec.workspace);
    }
    focusControl(spec);
    return true;
  }

  function positionPopover(badge) {
    if (!popover || !badge) return null;
    const vw = Number(win.innerWidth) || 1440;
    const vh = Number(win.innerHeight) || 900;
    const anchorRect = badge.getBoundingClientRect?.() || {left: 40, top: 40, width: 18, height: 18};
    popover.style.maxHeight = `${Math.max(180, vh - 24)}px`;
    const popRect = popover.getBoundingClientRect?.() || {width: 368, height: 300};
    const popWidth = popRect.width > 20 ? popRect.width : 368;
    const popHeight = popRect.height > 20 ? popRect.height : 300;
    const inSidebar = Boolean(badge.closest?.(".sidebar"));
    const pos = clampPopoverPosition(anchorRect, {width: popWidth, height: popHeight}, {width: vw, height: vh}, 12, inSidebar);
    popover.style.position = "fixed";
    popover.style.left = `${pos.left}px`;
    popover.style.top = `${pos.top}px`;
    popover.style.maxHeight = `${pos.maxHeight}px`;
    popover.dataset.placement = pos.placement;
    return pos;
  }

  function closePopover({restoreFocus = false} = {}) {
    if (!popover || popover.hidden) {
      if (activeBadge) {
        activeBadge.setAttribute?.("aria-expanded", "false");
        activeBadge = null;
      }
      activeTopicId = null;
      return false;
    }
    popover.hidden = true;
    const prevBadge = activeBadge;
    if (prevBadge) {
      prevBadge.setAttribute?.("aria-expanded", "false");
    }
    activeBadge = null;
    activeTopicId = null;
    if (restoreFocus && prevBadge?.focus) prevBadge.focus();
    return true;
  }

  function openTopicPopover(topicId, anchorEl = null) {
    const topic = TOPICS[topicId];
    if (!topic || !popover) return false;

    if (anchorEl && activeBadge === anchorEl && activeTopicId === topicId && !popover.hidden) {
      closePopover();
      return false;
    }

    if (activeBadge && activeBadge !== anchorEl) {
      activeBadge.setAttribute?.("aria-expanded", "false");
    }

    activeBadge = anchorEl || null;
    activeTopicId = topicId;
    if (activeBadge) activeBadge.setAttribute?.("aria-expanded", "true");

    if (popKicker) popKicker.textContent = topic.kicker || "Method";
    if (popTitle) popTitle.textContent = topic.title || topicId;
    if (popDiagram) {
      popDiagram.hidden = !topic.svg;
      popDiagram.innerHTML = topic.svg || "";
    }
    if (popBody) {
      popBody.innerHTML = `${topic.body || ""}${topic.code ? renderCodeSnippetHtml("compact guide-copy-btn") : ""}`;
      const copyBtn = popBody.querySelector?.('[data-copy-python="true"]');
      copyBtn?.addEventListener?.("click", event => {
        event.preventDefault?.();
        event.stopPropagation?.();
        void triggerCopyPython(copyBtn);
      });
    }
    if (popOpenGuide) {
      popOpenGuide.dataset.topic = topicId;
    }

    popover.hidden = false;
    if (anchorEl) {
      positionPopover(anchorEl);
      if (typeof win.requestAnimationFrame === "function") {
        win.requestAnimationFrame(() => {
          if (!popover.hidden && activeBadge === anchorEl) positionPopover(anchorEl);
        });
      }
    }
    return true;
  }

  function handleBadgeClick(event, badge) {
    if (!badge || event?._inlineDocsHandled) return;
    if (event) {
      event._inlineDocsHandled = true;
      event.preventDefault?.();
      event.stopPropagation?.();
    }
    const topicId = badge.dataset?.doc || badge.getAttribute?.("data-doc");
    if (topicId) openTopicPopover(topicId, badge);
  }

  function bindBadges(root = doc) {
    if (!root?.querySelectorAll) return;
    for (const badge of root.querySelectorAll(".doc-badge[data-doc]")) {
      if (badge._inlineDocsBound) continue;
      badge._inlineDocsBound = true;
      if (!badge.getAttribute("aria-expanded")) {
        badge.setAttribute("aria-expanded", "false");
      }
      badge.addEventListener("click", event => handleBadgeClick(event, badge));
    }
  }

  function setActiveChapterNav(chapterId) {
    activeChapterId = chapterId;
    if (!guideNav?.querySelectorAll) return;
    for (const btn of guideNav.querySelectorAll(".guide-nav-item")) {
      const isMatch = btn.dataset?.chapter === chapterId;
      btn.classList?.toggle?.("active", isMatch);
      btn.setAttribute?.("aria-current", isMatch ? "true" : "false");
    }
  }

  function renderGuideOnce() {
    if (guideRendered || !guideNav || !guideContent) return;
    guideRendered = true;

    guideNav.innerHTML = GUIDE_CHAPTERS.map((ch, index) => `
      <button type="button" class="guide-nav-item${index === 0 ? " active" : ""}" data-chapter="${escapeDocHtml(ch.id)}" aria-current="${index === 0 ? "true" : "false"}">
        <span>${escapeDocHtml(`${index + 1}. ${ch.shortTitle}`)}</span>
      </button>`).join("");

    const quickStartExtra = `
      <div class="guide-section" data-guide-topic="quick-start-workflow">
        <div class="guide-section-head">
          <span class="doc-popover-kicker">Workflow</span>
          <h4>Load, Subset, Gate &amp; Inspect in Seconds</h4>
        </div>
        <p>Open <b>Source</b> (<kbd>⇧B</kbd>) to browse local or mounted drives, load the built-in synthetic choice experiment, or drag any MATREX session folder onto the window. Switch workspaces with <kbd>1</kbd>–<kbd>7</kbd>, step spatial layers with <kbd>⌥1</kbd>–<kbd>⌥6</kbd> (or <kbd>←</kbd> / <kbd>→</kbd>), click any path or observation dot to pin its exact trial telemetry, and click any <b>ⓘ</b> badge for inline definitions and visual diagrams.</p>
      </div>`;

    guideContent.innerHTML = GUIDE_CHAPTERS.map((ch, idx) => {
      const topicCards = ch.topics.map(topicId => {
        const t = TOPICS[topicId];
        if (!t) return "";
        const diagramHtml = t.svg ? `<div class="guide-diagram">${t.svg}</div>` : "";
        const codeHtml = t.code ? renderCodeSnippetHtml("compact guide-copy-btn") : "";
        const jumpHtml = t.locate
          ? `<div class="guide-section-actions"><button type="button" class="compact guide-jump-btn" data-locate-topic="${escapeDocHtml(t.id)}">Locate in workspace →</button></div>`
          : "";
        return `
          <section class="guide-section" id="guide-topic-${escapeDocHtml(t.id)}" data-guide-topic="${escapeDocHtml(t.id)}">
            <div class="guide-section-head">
              <span class="doc-popover-kicker">${escapeDocHtml(t.kicker)}</span>
              <h4>${escapeDocHtml(t.title)}</h4>
            </div>
            ${diagramHtml}
            <div class="guide-section-body">${t.body}</div>
            ${codeHtml}
            ${jumpHtml}
          </section>`;
      }).join("");

      return `
        <section class="guide-chapter" id="guide-chapter-${escapeDocHtml(ch.id)}" data-chapter-id="${escapeDocHtml(ch.id)}">
          <header class="guide-chapter-head">
            <span class="eyebrow">Chapter ${idx + 1}</span>
            <h3>${escapeDocHtml(ch.title)}</h3>
            <p>${escapeDocHtml(ch.summary)}</p>
          </header>
          <div class="guide-callout">${escapeDocHtml(ch.callout)}</div>
          ${ch.id === "overview" ? quickStartExtra : ""}
          ${topicCards}
        </section>`;
    }).join("") + `<div class="empty-control guide-empty-search" id="guide-empty-search" hidden>No Field Guide chapters or formulas matched that search.</div>`;

    for (const navBtn of guideNav.querySelectorAll?.(".guide-nav-item") || []) {
      navBtn.addEventListener("click", () => {
        const chId = navBtn.dataset?.chapter;
        if (!chId) return;
        if (guideSearchInput && guideSearchInput.value) {
          guideSearchInput.value = "";
          applyGuideFilter("");
        }
        suppressScrollSpyUntil = Date.now() + 450;
        setActiveChapterNav(chId);
        const chapterEl = guideContent.querySelector?.(`[data-chapter-id="${chId}"]`) || byId(`guide-chapter-${chId}`);
        chapterEl?.scrollIntoView?.({behavior: "auto", block: "start"});
      });
    }

    for (const jumpBtn of guideContent.querySelectorAll?.(".guide-jump-btn[data-locate-topic]") || []) {
      jumpBtn.addEventListener("click", event => {
        if (event) event._guideActionHandled = true;
        locateTarget(jumpBtn.dataset.locateTopic);
      });
    }

    for (const copyBtn of guideContent.querySelectorAll?.('[data-copy-python="true"]') || []) {
      copyBtn.addEventListener("click", event => {
        if (event) event._guideActionHandled = true;
        void triggerCopyPython(copyBtn);
      });
    }

    guideContent.addEventListener?.("click", event => {
      if (event?._guideActionHandled) return;
      const jump = event.target?.closest?.(".guide-jump-btn[data-locate-topic]");
      if (jump) {
        event._guideActionHandled = true;
        locateTarget(jump.dataset.locateTopic);
        return;
      }
      const copy = event.target?.closest?.('[data-copy-python="true"]');
      if (copy) {
        event._guideActionHandled = true;
        void triggerCopyPython(copy);
      }
    });

    guideContent.addEventListener?.("scroll", () => {
      if (Date.now() < suppressScrollSpyUntil) return;
      if (guideSearchInput?.value?.trim()) return;
      const chapters = [...(guideContent.querySelectorAll?.(".guide-chapter") || [])].filter(el => !el.hidden);
      if (!chapters.length) return;
      const scrollHeight = Number(guideContent.scrollHeight) || 0;
      const clientHeight = Number(guideContent.clientHeight) || 0;
      const scrollTop = Number(guideContent.scrollTop) || 0;
      if (scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - 12) {
        const lastId = chapters[chapters.length - 1].dataset?.chapterId;
        if (lastId && lastId !== activeChapterId) setActiveChapterNav(lastId);
        return;
      }
      const hostTop = guideContent.getBoundingClientRect?.().top || 0;
      let current = chapters[0].dataset?.chapterId || activeChapterId;
      for (const chEl of chapters) {
        const rect = chEl.getBoundingClientRect?.();
        if (rect && rect.top - hostTop <= 96) {
          current = chEl.dataset?.chapterId || current;
        }
      }
      if (current && current !== activeChapterId) setActiveChapterNav(current);
    }, {passive: true});
  }

  function applyGuideFilter(rawQuery = "") {
    renderGuideOnce();
    const results = filterGuideEntries(rawQuery);
    const hasQuery = Boolean(String(rawQuery || "").trim());
    let anyVisible = false;

    for (const entry of results) {
      if (entry.visible) anyVisible = true;
      const chEl = guideContent?.querySelector?.(`[data-chapter-id="${entry.chapterId}"]`) || byId(`guide-chapter-${entry.chapterId}`);
      if (chEl) {
        chEl.hidden = !entry.visible;
        const allowed = new Set(entry.matchedTopics);
        for (const secEl of chEl.querySelectorAll?.(".guide-section[data-guide-topic]") || []) {
          const tId = secEl.dataset.guideTopic;
          if (tId === "quick-start-workflow") {
            const wfHay = "load subset gate inspect source folder quick start keyboard layers".includes(String(rawQuery || "").trim().toLowerCase());
            secEl.hidden = hasQuery && !wfHay && !entry.matchedTopics.length;
          } else {
            secEl.hidden = hasQuery ? !allowed.has(tId) : false;
          }
        }
      }
      const navBtn = guideNav?.querySelector?.(`.guide-nav-item[data-chapter="${entry.chapterId}"]`);
      if (navBtn) {
        navBtn.classList?.toggle?.("is-dimmed", hasQuery && !entry.visible);
      }
    }

    const emptyEl = byId("guide-empty-search") || guideContent?.querySelector?.("#guide-empty-search");
    if (emptyEl) emptyEl.hidden = anyVisible;
    return results;
  }

  function openGuide(targetTopicOrChapter = null) {
    if (!guideModal) return false;
    closePopover();
    renderGuideOnce();
    guideModal.hidden = false;

    if (guideSearchInput && guideSearchInput.value) {
      guideSearchInput.value = "";
      applyGuideFilter("");
    }

    let chapterToSelect = GUIDE_CHAPTERS[0].id;
    let scrollTargetEl = null;

    if (targetTopicOrChapter) {
      if (TOPICS[targetTopicOrChapter]) {
        chapterToSelect = TOPICS[targetTopicOrChapter].chapter || chapterToSelect;
        scrollTargetEl = guideContent?.querySelector?.(`#guide-topic-${targetTopicOrChapter}`)
          || byId(`guide-topic-${targetTopicOrChapter}`);
      } else if (GUIDE_CHAPTERS.some(c => c.id === targetTopicOrChapter)) {
        chapterToSelect = targetTopicOrChapter;
        scrollTargetEl = guideContent?.querySelector?.(`[data-chapter-id="${targetTopicOrChapter}"]`)
          || byId(`guide-chapter-${targetTopicOrChapter}`);
      }
    }

    suppressScrollSpyUntil = Date.now() + 450;
    setActiveChapterNav(chapterToSelect);

    const finishFocus = () => {
      suppressScrollSpyUntil = Date.now() + 450;
      if (scrollTargetEl) {
        scrollTargetEl.scrollIntoView?.({behavior: "auto", block: "start"});
        scrollTargetEl.classList?.add?.("is-highlighted");
        setTimeout(() => scrollTargetEl.classList?.remove?.("is-highlighted"), 1600);
      } else if (guideContent) {
        guideContent.scrollTop = 0;
      }
      guideSearchInput?.focus?.();
    };

    if (typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(finishFocus);
    } else {
      finishFocus();
    }
    return true;
  }

  function closeGuide() {
    if (!guideModal || guideModal.hidden) return false;
    guideModal.hidden = true;
    return true;
  }

  function toggleGuide(targetTopicOrChapter = null) {
    if (guideModal && !guideModal.hidden && !targetTopicOrChapter) {
      return closeGuide();
    }
    return openGuide(targetTopicOrChapter);
  }

  // Wire popover controls
  popClose?.addEventListener?.("click", () => closePopover({restoreFocus: true}));
  popOpenGuide?.addEventListener?.("click", () => {
    const tId = popOpenGuide.dataset?.topic || activeTopicId;
    openGuide(tId);
  });

  // Wire guide modal controls
  guideCloseBtn?.addEventListener?.("click", closeGuide);
  guideModal?.addEventListener?.("click", event => {
    if (event.target === guideModal) closeGuide();
  });
  guideSearchInput?.addEventListener?.("input", () => {
    applyGuideFilter(guideSearchInput.value || "");
  });
  guideSearchInput?.addEventListener?.("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (guideSearchInput.value) {
        guideSearchInput.value = "";
        applyGuideFilter("");
      } else {
        closeGuide();
      }
    }
  });

  byId("sidebar-guide-button")?.addEventListener?.("click", () => openGuide());
  byId("welcome-guide-btn")?.addEventListener?.("click", () => openGuide());

  // Bind static badges & document-level delegation for dynamic badges / outside clicks / scroll
  bindBadges(doc);

  doc?.addEventListener?.("click", event => {
    const badge = event.target?.closest?.(".doc-badge[data-doc]");
    if (badge) {
      handleBadgeClick(event, badge);
      return;
    }
    if (popover && !popover.hidden) {
      if (!popover.contains?.(event.target)) {
        closePopover();
      }
    }
  });

  doc?.addEventListener?.("scroll", event => {
    if (!popover || popover.hidden) return;
    if (popover.contains?.(event.target)) return;
    closePopover();
  }, {capture: true, passive: true});

  win?.addEventListener?.("resize", () => {
    if (popover && !popover.hidden && activeBadge) {
      positionPopover(activeBadge);
    }
  });

  return {
    TOPICS,
    GUIDE_CHAPTERS,
    PYTHON_RECIPE_SNIPPET,
    bindBadges,
    openTopicPopover,
    closePopover,
    isPopoverOpen: () => Boolean(popover && !popover.hidden),
    openGuide,
    closeGuide,
    toggleGuide,
    isGuideOpen: () => Boolean(guideModal && !guideModal.hidden),
    applyGuideFilter,
    locateTarget,
    copyPythonSnippet: triggerCopyPython,
  };
}
