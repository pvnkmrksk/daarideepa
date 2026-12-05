'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'native_dashboard', 'static');
const CSS_DIR = path.join(STATIC_DIR, 'css');

const ALL_CSS_FILES = [
  path.join(STATIC_DIR, 'dashboard.css'),
  path.join(STATIC_DIR, 'live.css'),
  path.join(STATIC_DIR, 'replay.css'),
  path.join(CSS_DIR, 'tokens.css'),
  path.join(CSS_DIR, 'base.css'),
  path.join(CSS_DIR, 'shell.css'),
  path.join(CSS_DIR, 'sidebar.css'),
  path.join(CSS_DIR, 'workspace.css'),
  path.join(CSS_DIR, 'overlays.css'),
];

/**
 * Strip CSS comments and quoted strings (`"..."` / `'...'`) so brace/paren
 * balance checks are never confused by inline SVG data URLs or content strings.
 */
function stripCssStringsAndComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      assert.notEqual(close, -1, 'Unclosed /* ... */ comment in CSS');
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += '""';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function assertBalancedCssSyntax(absPath) {
  const rel = path.relative(ROOT, absPath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const cleaned = stripCssStringsAndComments(raw);

  let braceDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '{') braceDepth += 1;
    else if (ch === '}') {
      braceDepth -= 1;
      assert.ok(braceDepth >= 0, `Unexpected closing "}" in ${rel} at offset ${i}`);
    } else if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      assert.ok(parenDepth >= 0, `Unexpected closing ")" in ${rel} at offset ${i}`);
    }
  }
  assert.equal(braceDepth, 0, `Unclosed "{" brace in ${rel} (remaining depth: ${braceDepth})`);
  assert.equal(parenDepth, 0, `Unclosed "(" paren in ${rel} (remaining depth: ${parenDepth})`);
}

function main() {
  // 1. Every CSS file exists and has strictly balanced braces, parens, and comments
  for (const filePath of ALL_CSS_FILES) {
    assert.ok(fs.existsSync(filePath), `Expected CSS file ${path.relative(ROOT, filePath)} to exist`);
    assertBalancedCssSyntax(filePath);
  }

  // 2. Cascade @layer order & import manifest in dashboard.css
  const dashboardCss = fs.readFileSync(path.join(STATIC_DIR, 'dashboard.css'), 'utf8');
  assert.match(
    dashboardCss,
    /@layer\s+tokens,\s*base,\s*shell,\s*sidebar,\s*workspace,\s*overlays;/,
    'dashboard.css declares exact 6-layer cascade order',
  );
  for (const layerName of ['tokens', 'base', 'shell', 'sidebar', 'workspace', 'overlays']) {
    assert.match(dashboardCss, new RegExp(`@import\\s+url\\("/static/css/${layerName}\\.css"\\);`));
    const layerSource = fs.readFileSync(path.join(CSS_DIR, `${layerName}.css`), 'utf8');
    assert.match(layerSource, new RegExp(`@layer\\s+${layerName}\\s*\\{`), `${layerName}.css wraps rules in @layer ${layerName}`);
  }

  // 3. Modern Precision Tokens, Hairlines, Frosted Glass, Scrollbars & Keycaps
  const tokensCss = fs.readFileSync(path.join(CSS_DIR, 'tokens.css'), 'utf8');
  assert.match(tokensCss, /--paper:\s*#f4f7f6;/, 'Architectural cool-warm canvas token');
  assert.match(tokensCss, /--panel:\s*#ffffff;/, 'Crisp porcelain panel token');
  assert.match(tokensCss, /--hairline:\s*rgba\(15,\s*31,\s*27,\s*0\.085\);/, 'Precision hairline border token');
  assert.match(tokensCss, /--teal:\s*#0a746a;/, 'Emerald instrument accent token');
  assert.match(tokensCss, /--glass-blur:\s*blur\(18px\)\s*saturate\(1\.35\);/, 'Frosted glass backdrop token');

  const baseCss = fs.readFileSync(path.join(CSS_DIR, 'base.css'), 'utf8');
  assert.match(baseCss, /::-webkit-scrollbar\s*\{[\s\S]*?width:\s*5px;/, 'Ultra-slim 5px custom scrollbar');
  assert.match(baseCss, /kbd\s*\{[\s\S]*?linear-gradient\(180deg,\s*#ffffff[\s\S]*?box-shadow:\s*0\s+1px\s+0\s+#c6d4cf/, 'Tactile 3D <kbd> keycaps');

  // 4. Custom Toggle Switches (excluding .animal-toggle!), 30px Inputs, Custom Select Chevrons & Sliders
  assert.match(
    baseCss,
    /label\.check:not\(\.animal-toggle\)\s*>\s*input\[type="checkbox"\]\s*\{[\s\S]*?appearance:\s*none;[\s\S]*?width:\s*28px;[\s\S]*?height:\s*16px;/,
    'Linear/iOS-style 28x16 toggle switch on label.check > input[type="checkbox"] excluding .animal-toggle',
  );
  assert.match(
    baseCss,
    /label\.check:not\(\.animal-toggle\)\s*>\s*input\[type="checkbox"\]:checked::after\s*\{[\s\S]*?translateX\(12px\)/,
    'Toggle switch thumb translates 12px right when checked',
  );
  assert.match(
    baseCss,
    /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\),\s*select\s*\{[\s\S]*?height:\s*30px;[\s\S]*?border-radius:\s*7px;/,
    'Taut 30px precision inputs and selects',
  );
  assert.match(
    baseCss,
    /select\s*\{[\s\S]*?appearance:\s*none;[\s\S]*?padding-right:\s*26px;[\s\S]*?background-image:\s*url\("data:image\/svg\+xml,/,
    'Custom inline SVG chevron on <select>',
  );
  assert.match(
    baseCss,
    /input\[type="range"\]:hover:not\(:disabled\)::-webkit-slider-thumb\s*\{[\s\S]*?scale\(1\.1\)/,
    'Refined emerald range slider thumb hover scale 1.1',
  );

  // 5. Sidebar Utility Pills, Recessed Tabs, Animal Swatch Preservation & Rotating SVG Accordions
  const sidebarCss = fs.readFileSync(path.join(CSS_DIR, 'sidebar.css'), 'utf8');
  assert.match(sidebarCss, /\.sidebar-util-row[\s\S]*?display:\s*flex;/, 'Sidebar compact utility row styled');
  assert.match(sidebarCss, /\.util-pill\s*\{/, 'Compact .util-pill styled');
  assert.match(sidebarCss, /\.sidebar-tabs\s*\{[\s\S]*?background:\s*#e9f0ee;/, 'Recessed .sidebar-tabs pill bar');
  assert.match(sidebarCss, /\.sidebar-tabs\s+button\.active\s*\{[\s\S]*?background:\s*#ffffff;/, 'Elevated white active sidebar tab');
  assert.match(
    sidebarCss,
    /details\.control-card\s*>\s*summary::after\s*\{[\s\S]*?background-image:\s*url\("data:image\/svg\+xml,/,
    'Control card accordion uses SVG chevron instead of raw ASCII +/-',
  );
  assert.match(
    sidebarCss,
    /details\.control-card\[open\]\s*>\s*summary::after\s*\{[\s\S]*?rotate\(90deg\)/,
    'Control card SVG chevron rotates 90deg when [open]',
  );
  assert.ok(!sidebarCss.includes('content: "+"') && !sidebarCss.includes('content: "−"'), 'Raw ASCII +/- removed from control-card summary');
  assert.match(
    sidebarCss,
    /label\.animal-toggle\s+input\[type="checkbox"\]\s*\{[\s\S]*?opacity:\s*0;/,
    '.animal-toggle pill checkbox stays invisible overlay (unaffected by toggle switch)',
  );
  assert.match(
    sidebarCss,
    /\.flight-morphology-details\s*>\s*summary\s*\{[\s\S]*?white-space:\s*nowrap;/,
    'Internal bout debounce summary stays clean single-line',
  );
  assert.match(
    sidebarCss,
    /\.two-up\s*\{[\s\S]*?align-items:\s*end;/,
    '.two-up aligns paired input baselines even when one label wraps',
  );

  // 6. Wave-8 (#70) Inline Documentation Components: .doc-badge, .doc-popover, .methods-strip, #guide-modal / .guide-dialog
  assert.match(baseCss, /\.doc-badge\s*\{[\s\S]*?width:\s*17px;[\s\S]*?height:\s*17px;/, '17x17 circular .doc-badge trigger pill');
  assert.match(baseCss, /\.doc-badge\[aria-expanded="true"\]/, '.doc-badge aria-expanded state styled');

  const workspaceCss = fs.readFileSync(path.join(CSS_DIR, 'workspace.css'), 'utf8');
  assert.match(workspaceCss, /\.empty-welcome-card\s*\{[\s\S]*?max-width:\s*660px;/, 'Welcome hero card wide enough for 4 single-row action pills');
  for (const cls of [
    '\\.methods-strip',
    '\\.methods-pill',
    '\\.methods-headline',
    '\\.methods-expand-hint',
    '\\.methods-grid',
    '\\.methods-item',
    '\\.summary-table-scroll\\s+thead\\s+th',
  ]) {
    assert.match(workspaceCss, new RegExp(cls), `workspace.css defines ${cls}`);
  }

  const overlaysCss = fs.readFileSync(path.join(CSS_DIR, 'overlays.css'), 'utf8');
  for (const cls of [
    '\\.doc-popover\\s*\\{',
    '\\.doc-popover-head',
    '\\.doc-popover-kicker',
    '\\.doc-popover-title',
    '\\.doc-popover-diagram',
    '\\.doc-popover-body',
    '\\.doc-popover-foot',
    '\\.doc-open-guide',
    '#guide-modal\\.modal-backdrop',
    '\\.guide-dialog\\s*\\{',
    '\\.guide-head',
    '#guide-search-input',
    '\\.guide-layout',
    '\\.guide-nav',
    '\\.guide-nav-item\\.active',
    '\\.guide-content',
    '\\.guide-chapter',
    '\\.guide-section',
    '\\.guide-diagram',
    '\\.guide-callout',
    '\\.guide-code',
    '\\.guide-code-head',
    '\\.guide-copy-btn',
    '\\.guide-jump-btn',
    '\\.guide-empty-search',
  ]) {
    assert.match(overlaysCss, new RegExp(cls), `overlays.css defines ${cls}`);
  }
  assert.match(
    overlaysCss,
    /\.doc-popover\s*\{[\s\S]*?width:\s*min\(376px,\s*calc\(100vw\s*-\s*24px\)\);[\s\S]*?backdrop-filter:\s*blur\(18px\)/,
    'Frosted glass viewport-clamped .doc-popover',
  );
  assert.match(
    overlaysCss,
    /\.guide-layout\s*\{[\s\S]*?grid-template-columns:\s*220px\s+minmax\(0,\s*1fr\);/,
    'Two-column 220px + 1fr Field Guide layout',
  );
  assert.match(
    overlaysCss,
    /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.guide-layout\s*\{[\s\S]*?grid-template-columns:\s*1fr;/,
    'Field Guide collapses to responsive single-column below 720px',
  );

  // 7. Frosted Top Rail, Clean Mode Overrides & All @container workspace Breakpoints
  const shellCss = fs.readFileSync(path.join(CSS_DIR, 'shell.css'), 'utf8');
  assert.match(shellCss, /\.view-rail\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*0\.86\);[\s\S]*?backdrop-filter:\s*blur\(16px\)/, 'Frosted top .view-rail');
  assert.match(shellCss, /\.clean-mode\s+\.sidebar\s*\{\s*display:\s*none\s*!important;/s, '.clean-mode hides .sidebar');
  for (const cleanHidden of [
    '\\.clean-mode\\s+\\.doc-badge',
    '\\.clean-mode\\s+\\.doc-popover',
    '\\.clean-mode\\s+\\.methods-strip',
    '\\.clean-mode\\s+#guide-modal',
  ]) {
    assert.match(shellCss, new RegExp(cleanHidden), `Clean mode hides ${cleanHidden}`);
  }
  for (const bp of ['min-width: 781px', 'max-width: 1680px', 'max-width: 1520px', 'max-width: 1360px', 'max-width: 1160px', 'max-width: 820px']) {
    const escaped = bp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(shellCss, new RegExp(`@container\\s+workspace\\s*\\(${escaped}\\)`), `Preserves @container workspace (${bp})`);
  }

  // 8. Live & Replay Polish Parity
  const liveCss = fs.readFileSync(path.join(STATIC_DIR, 'live.css'), 'utf8');
  assert.match(liveCss, /\.util-pill\[hidden\]/, 'live.css preserves [hidden] on .util-pill');
  assert.match(liveCss, /\.live-controls-content\s*\{[\s\S]*?backdrop-filter:/, 'Frosted live controls popover');

  const replayHtml = fs.readFileSync(path.join(STATIC_DIR, 'replay.html'), 'utf8');
  assert.match(replayHtml, /content="#f4f7f6"/, 'replay.html theme-color matches architectural canvas');
  assert.match(replayHtml, /class="check replay-context"/, 'replay.html checkbox uses sleek toggle switch');
  for (const id of ['run-name', 'toggle', 'scrubber', 'clock', 'fit', 'reload', 'future', 'trajectory', 'status']) {
    assert.match(replayHtml, new RegExp(`id="${id}"`), `replay.html preserves #${id}`);
  }

  console.log('PASS: Wave 8 sleek modern instrument CSS design system, inline-doc components, switches/chevrons, Clean mode & @container rail rules');
}

main();
