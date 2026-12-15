'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const STATIC_DIR = path.join(ROOT, 'native_dashboard', 'static');

const moduleUrlCache = new Map();
function toNodeModuleUrl(relStaticPath) {
  const clean = relStaticPath.replace(/^\/static\//, '');
  if (moduleUrlCache.has(clean)) return moduleUrlCache.get(clean);
  const fullPath = path.join(STATIC_DIR, clean);
  let source = fs.readFileSync(fullPath, 'utf8');
  source = source.replace(
    /(from\s+["'])(\/static\/[^"']+)(["'])/g,
    (_, pre, spec, post) => `${pre}${toNodeModuleUrl(spec)}${post}`,
  );
  const url = 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64');
  moduleUrlCache.set(clean, url);
  return url;
}

function resolveStaticModulePath(fromFile, spec) {
  if (spec.startsWith('/static/')) {
    return path.join(STATIC_DIR, spec.slice('/static/'.length));
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return path.resolve(path.dirname(fromFile), spec);
  }
  throw new Error(`Unsupported specifier "${spec}" in ${fromFile}`);
}

function makeFakeElement(tag = 'div', props = {}) {
  const listeners = new Map();
  const children = [];
  const classSet = new Set();
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    scrollTop: 0,
    textContent: '',
    _innerHTML: '',
    title: '',
    dataset: {},
    parentElement: null,
    style: {
      cssText: '',
      left: '',
      top: '',
      position: '',
      maxHeight: '',
      boxShadow: '',
      borderRadius: '',
      setProperty() {},
      removeProperty() {},
    },
    classList: {
      add: (...names) => names.forEach(n => n && classSet.add(n)),
      remove: (...names) => names.forEach(n => classSet.delete(n)),
      toggle: (n, force) => {
        const next = force !== undefined ? Boolean(force) : !classSet.has(n);
        if (next) classSet.add(n); else classSet.delete(n);
        return next;
      },
      contains: n => classSet.has(n),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
    },
    getAttribute(k) {
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (camel in this.dataset) return this.dataset[camel];
      }
      return null;
    },
    appendChild(child) {
      child.parentElement = this;
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const n of nodes) this.appendChild(n);
    },
    contains(other) {
      if (other === this) return true;
      return children.some(c => c === other || c.contains?.(other));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '.sidebar' && cur.classList?.contains('sidebar')) return cur;
        if (sel === '.doc-badge[data-doc]' && cur.classList?.contains('doc-badge') && cur.dataset?.doc) return cur;
        if (sel === 'details.control-card' && cur.tagName === 'DETAILS' && cur.classList?.contains('control-card')) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    remove() {},
    focus() { this._focused = true; },
    blur() { this._focused = false; },
    scrollIntoView() { this._scrolledIntoView = true; },
    getBoundingClientRect: () => ({left: 24, top: 64, right: 42, bottom: 82, width: 18, height: 18}),
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    dispatchEvent(event) {
      const arr = listeners.get(event.type) || [];
      for (const fn of arr) fn(event);
      return !event.defaultPrevented;
    },
    click() {
      const evt = {
        type: 'click',
        target: this,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
      };
      this.dispatchEvent(evt);
      return evt;
    },
    querySelector(sel) {
      const all = this.querySelectorAll(sel);
      return all[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const visit = node => {
        for (const child of node.children || []) {
          if (matchesSimpleSelector(child, sel)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    },
    get children() { return children; },
  };
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { return this._innerHTML; },
    set(v) { this._innerHTML = String(v ?? ''); },
  });
  Object.defineProperty(el, 'className', {
    get: () => [...classSet].join(' '),
    set: v => {
      classSet.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(t => classSet.add(t));
    },
  });
  return Object.assign(el, props);
}

function matchesSimpleSelector(el, sel) {
  if (sel === '.cmdk-item') return el.classList.contains('cmdk-item');
  if (sel === '.doc-badge[data-doc]') return el.classList.contains('doc-badge') && Boolean(el.dataset.doc);
  if (sel === '.doc-popover-kicker') return el.classList.contains('doc-popover-kicker');
  if (sel === '.doc-popover-close') return el.classList.contains('doc-popover-close');
  if (sel === '.doc-popover-title') return el.classList.contains('doc-popover-title');
  if (sel === '.doc-popover-diagram') return el.classList.contains('doc-popover-diagram');
  if (sel === '.doc-popover-body') return el.classList.contains('doc-popover-body');
  if (sel === '.doc-open-guide') return el.classList.contains('doc-open-guide');
  if (sel === '.guide-nav-item') return el.classList.contains('guide-nav-item');
  if (sel === '.guide-chapter') return el.classList.contains('guide-chapter');
  if (sel === '.guide-section[data-guide-topic]') return el.classList.contains('guide-section') && Boolean(el.dataset.guideTopic);
  if (sel === '.guide-jump-btn[data-locate-topic]') return el.classList.contains('guide-jump-btn') && Boolean(el.dataset.locateTopic);
  if (sel === '[data-copy-python="true"]') return el.dataset.copyPython === 'true';
  if (sel === '#guide-empty-search') return el.id === 'guide-empty-search';
  const chNavMatch = sel.match(/^\.guide-nav-item\[data-chapter="([^"]+)"\]$/);
  if (chNavMatch) return el.classList.contains('guide-nav-item') && el.dataset.chapter === chNavMatch[1];
  const chMatch = sel.match(/^\[data-chapter-id="([^"]+)"\]$/);
  if (chMatch) return el.dataset.chapterId === chMatch[1];
  const idMatch = sel.match(/^#([A-Za-z0-9_-]+)$/);
  if (idMatch) return el.id === idMatch[1];
  return false;
}

/**
 * Lightweight HTML parser for guide Nav & Content sections so we can exercise
 * interactive Guide navigation, live search, copy-Python, and locate-in-workspace in Node.
 */
function hydrateGuideContainer(container) {
  let raw = '';
  Object.defineProperty(container, 'innerHTML', {
    get() { return raw; },
    set(html) {
      raw = String(html ?? '');
      container.replaceChildren();
      if (container.id === 'guide-nav') {
        for (const m of raw.matchAll(/<button[^>]*class="([^"]*)"[^>]*data-chapter="([^"]+)"[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span>[\s\S]*?<\/button>/g)) {
          const btn = makeFakeElement('button', {textContent: m[3]});
          btn.className = m[1];
          btn.dataset.chapter = m[2];
          container.appendChild(btn);
        }
      } else if (container.id === 'guide-content') {
        const chRegex = /<section class="guide-chapter" id="([^"]+)" data-chapter-id="([^"]+)">([\s\S]*?)(?=<section class="guide-chapter"|<div class="empty-control guide-empty-search")/g;
        for (const cm of raw.matchAll(chRegex)) {
          const chEl = makeFakeElement('section', {id: cm[1]});
          chEl.className = 'guide-chapter';
          chEl.dataset.chapterId = cm[2];
          const chBody = cm[3];
          for (const sm of chBody.matchAll(/<section class="guide-section" id="([^"]+)" data-guide-topic="([^"]+)">([\s\S]*?)<\/section>/g)) {
            const secEl = makeFakeElement('section', {id: sm[1]});
            secEl.className = 'guide-section';
            secEl.dataset.guideTopic = sm[2];
            const secInner = sm[3];
            if (secInner.includes('data-copy-python="true"')) {
              const copyBtn = makeFakeElement('button', {textContent: 'Copy Python snippet'});
              copyBtn.className = 'compact guide-copy-btn';
              copyBtn.dataset.copyPython = 'true';
              secEl.appendChild(copyBtn);
            }
            const locMatch = secInner.match(/data-locate-topic="([^"]+)"/);
            if (locMatch) {
              const jumpBtn = makeFakeElement('button', {textContent: 'Locate in workspace →'});
              jumpBtn.className = 'compact guide-jump-btn';
              jumpBtn.dataset.locateTopic = locMatch[1];
              secEl.appendChild(jumpBtn);
            }
            chEl.appendChild(secEl);
          }
          for (const qm of chBody.matchAll(/<div class="guide-section" data-guide-topic="([^"]+)">([\s\S]*?)<\/div>\s*(?=<section|$)/g)) {
            const qEl = makeFakeElement('div');
            qEl.className = 'guide-section';
            qEl.dataset.guideTopic = qm[1];
            chEl.appendChild(qEl);
          }
          container.appendChild(chEl);
        }
        if (raw.includes('id="guide-empty-search"')) {
          const emptyEl = makeFakeElement('div', {id: 'guide-empty-search', hidden: true});
          emptyEl.className = 'empty-control guide-empty-search';
          container.appendChild(emptyEl);
        }
      }
    },
  });
  return container;
}

async function main() {
  // 1. V8 SourceTextModule link check across app.js & all ui/*.js including inline_docs.js
  const inlineDocsSource = fs.readFileSync(path.join(STATIC_DIR, 'ui', 'inline_docs.js'), 'utf8');
  assert.ok(!/^\s*import\s+/m.test(inlineDocsSource), 'inline_docs.js is a zero-dependency ES module');

  if (typeof vm.SourceTextModule === 'function') {
    const modCache = new Map();
    const loadVmMod = filePath => {
      if (modCache.has(filePath)) return modCache.get(filePath);
      const m = new vm.SourceTextModule(fs.readFileSync(filePath, 'utf8'), {identifier: filePath});
      modCache.set(filePath, m);
      return m;
    };
    const inlineVmMod = loadVmMod(path.join(STATIC_DIR, 'ui', 'inline_docs.js'));
    assert.equal(inlineVmMod.dependencySpecifiers.length, 0, 'inline_docs.js V8 AST has 0 dependencySpecifiers');
    const appMod = loadVmMod(path.join(STATIC_DIR, 'app.js'));
    await appMod.link((spec, refMod) => loadVmMod(resolveStaticModulePath(refMod.identifier, spec)));
    assert.equal(appMod.status, 'linked');
  }

  // 2. TOPICS (16), SVG Concept Diagrams, Python Recipe & 7 GUIDE_CHAPTERS verification
  const docsMod = await import(toNodeModuleUrl('/static/ui/inline_docs.js'));
  const expectedTopics = [
    'coordinate-space',
    'rig-gates',
    'flight-morphology',
    'mirror-pooling',
    'curtain-observer',
    'occupancy-grid',
    'flow-field',
    'polar-stats',
    'transitions',
    'heading-time',
    'targets-roi',
    'windows',
    'trial-metrics',
    'inference-stats',
    'units-exports',
    'view-recipe',
  ];
  assert.deepEqual(docsMod.TOPIC_ORDER, expectedTopics, 'All 16 topics ordered canonically');
  for (const id of expectedTopics) {
    const t = docsMod.TOPICS[id];
    assert.ok(t, `Missing topic "${id}"`);
    assert.ok(t.kicker && t.title && t.body && t.chapter, `Topic "${id}" has kicker, title, body & chapter`);
  }

  // Required inline SVG diagrams
  for (const svgTopic of ['coordinate-space', 'flight-morphology', 'targets-roi']) {
    const svg = docsMod.TOPICS[svgTopic].svg;
    assert.ok(svg && svg.startsWith('<svg ') && svg.endsWith('</svg>'), `${svgTopic} has crisp inline <svg>`);
    assert.match(svg, /viewBox="0 0 \d+ \d+"/, `${svgTopic} SVG defines viewBox`);
    assert.match(svg, /role="img"/, `${svgTopic} SVG defines accessible role="img"`);
  }
  assert.match(docsMod.TOPICS['coordinate-space'].svg, /0° \(\+Z\)/);
  assert.match(docsMod.TOPICS['coordinate-space'].svg, /SENSOR X \/ Y/);
  assert.match(docsMod.TOPICS['coordinate-space'].svg, /ALTITUDE Z \/ Y/);

  assert.match(docsMod.TOPICS['flight-morphology'].svg, /120 ms dip/);
  assert.match(docsMod.TOPICS['flight-morphology'].svg, /150 ms twitch/);
  assert.match(docsMod.TOPICS['flight-morphology'].svg, /dilate → erode \(250 ms\)/);
  assert.match(docsMod.TOPICS['flight-morphology'].svg, /erode → dilate \(300 ms\)/);

  assert.match(docsMod.TOPICS['targets-roi'].svg, /Clopper–Pearson 95% CI/);
  assert.match(docsMod.TOPICS['targets-roi'].svg, /rowDt/);

  assert.match(docsMod.PYTHON_RECIPE_SNIPPET, /^from trajectory_dashboard import load_view_recipe/m);
  assert.equal(docsMod.PYTHON_RECIPE_SNIPPET.trim().split('\n').length, 4, '4-line Python recipe snippet');
  assert.equal(docsMod.TOPICS['view-recipe'].code, docsMod.PYTHON_RECIPE_SNIPPET);

  assert.equal(docsMod.GUIDE_CHAPTERS.length, 7, 'Field Guide has 7 structured chapters');
  assert.deepEqual(
    docsMod.GUIDE_CHAPTERS.map(c => c.title),
    [
      'Overview & Quick Start',
      'MATREX Data & Spaces',
      'Flight & Bout Morphology',
      'Spatial Observers',
      'Targets & Windows',
      'Metrics & Circular Inference',
      'Publication Exports & Python API',
    ],
  );

  // 3. HTML Shell, Wave-8 Contract (#70), .methods-strip & smoke_native.py checks
  const indexHtml = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(STATIC_DIR, 'app.js'), 'utf8');
  const inspectorJs = fs.readFileSync(path.join(STATIC_DIR, 'ui', 'inspector_table.js'), 'utf8');
  const smokePy = fs.readFileSync(path.join(ROOT, 'tools', 'smoke_native.py'), 'utf8');

  assert.ok(smokePy.includes('"/static/ui/inline_docs.js"'), 'tools/smoke_native.py checks /static/ui/inline_docs.js');

  // Preserve all critical existing DOM IDs & Export native report button label
  assert.match(indexHtml, /id="apply-button"/);
  assert.match(indexHtml, /id="export-button"[^>]*>Export native report<\/button>/);
  assert.match(indexHtml, /class="sidebar-util-row[^"]*"[\s\S]*?id="sidebar-guide-button"[^>]*>Guide <kbd>H<\/kbd><\/button>/);
  assert.match(indexHtml, /id="live-link" href="\/live\/"/);
  assert.match(indexHtml, /id="recorded-link" href="\/" hidden/);
  assert.match(indexHtml, /id="welcome-guide-btn"[^>]*>Field guide <kbd>H<\/kbd><\/button>/);

  // #doc-popover & #guide-modal contract structure
  assert.match(indexHtml, /<aside class="doc-popover" id="doc-popover"[^>]*hidden>/);
  for (const cls of [
    'doc-popover-head', 'doc-popover-kicker', 'doc-popover-close',
    'doc-popover-title', 'doc-popover-diagram', 'doc-popover-body',
    'doc-popover-foot', 'doc-open-guide',
  ]) {
    assert.ok(indexHtml.includes(cls), `index.html #doc-popover contains .${cls}`);
  }
  assert.match(indexHtml, /<div class="modal-backdrop" id="guide-modal" hidden/);
  for (const token of ['class="guide-dialog"', 'class="guide-head"', 'id="guide-search-input"', 'id="guide-close"', 'class="guide-layout"', 'class="guide-nav"', 'class="guide-content"']) {
    assert.ok(indexHtml.includes(token), `index.html #guide-modal contains ${token}`);
  }

  // Shortcuts modal documents H
  const shortcutsSlice = indexHtml.slice(indexHtml.indexOf('id="shortcuts-modal"'));
  assert.match(shortcutsSlice, /Interactive Field Guide[\s\S]{0,40}<kbd>H<\/kbd>/);

  // Every data-doc="..." attribute in index.html & inspector_table.js maps to a valid TOPICS entry
  const badgeIdsInHtml = [...indexHtml.matchAll(/class="doc-badge"\s+data-doc="([^"]+)"/g)].map(m => m[1]);
  const badgeIdsInInspector = [...inspectorJs.matchAll(/class="doc-badge"\s+data-doc="([^"]+)"/g)].map(m => m[1]);
  assert.ok(badgeIdsInHtml.length >= 18, `Expected >= 18 .doc-badge triggers in index.html, found ${badgeIdsInHtml.length}`);
  for (const id of [...badgeIdsInHtml, ...badgeIdsInInspector]) {
    assert.ok(docsMod.TOPICS[id], `Unknown data-doc="${id}" in markup`);
  }
  for (const topicId of expectedTopics) {
    assert.ok(badgeIdsInHtml.includes(topicId), `Topic "${topicId}" has at least one .doc-badge in index.html`);
  }

  // Collapsible .methods-strip in Windows, Metrics, Statistics (index.html) and Targets (app.js)
  const htmlMethodsStrips = [...indexHtml.matchAll(/<details class="methods-strip">/g)];
  assert.equal(htmlMethodsStrips.length, 3, 'Windows, Metrics & Statistics have collapsible .methods-strip in index.html');
  assert.ok(appJs.includes('<details class="methods-strip"'), 'Targets renderChoiceSummary uses collapsible .methods-strip');
  assert.ok(!appJs.includes('class="choice-summary-note"'), 'Bulky 4-line choice-summary-note wall of text removed');
  assert.ok(!appJs.includes('class="choice-methodology"'), 'No legacy choice-methodology wall of text');

  // 4. Viewport Collision Clamping Math (1920x1080 and 1440x900 corners)
  for (const vp of [{width: 1920, height: 1080}, {width: 1440, height: 900}]) {
    for (const anchor of [
      {left: 4, top: 4, width: 17, height: 17},
      {left: vp.width - 20, top: 8, width: 17, height: 17},
      {left: 14, top: vp.height - 20, width: 17, height: 17},
      {left: vp.width - 22, top: vp.height - 18, width: 17, height: 17},
      {left: 310, top: 240, width: 17, height: 17},
    ]) {
      const popSize = {width: 376, height: 340};
      const pos = docsMod.clampPopoverPosition(anchor, popSize, vp, 12, anchor.left < 340);
      assert.ok(pos.left >= 12, `Clamped left >= 12 (${pos.left})`);
      assert.ok(pos.top >= 12, `Clamped top >= 12 (${pos.top})`);
      assert.ok(pos.left + popSize.width <= vp.width - 12, `Clamped right <= vw - 12 (${pos.left + popSize.width} vs ${vp.width})`);
      assert.ok(pos.top + popSize.height <= vp.height - 12, `Clamped bottom <= vh - 12 (${pos.top + popSize.height} vs ${vp.height})`);
    }
  }

  // 5. Interactive DOM Controller tests: Badge click inside <details><summary>, Popover -> Guide, Search, Copy, Locate
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let copiedClipboardText = null;

  const docRoot = makeFakeElement('div');
  const sidebarEl = makeFakeElement('aside');
  sidebarEl.className = 'sidebar';
  const flightDetails = makeFakeElement('details', {id: 'flight-controls', open: true});
  flightDetails.className = 'control-card flight-card';
  const flightSummary = makeFakeElement('summary');
  const flightBadge = makeFakeElement('button');
  flightBadge.className = 'doc-badge';
  flightBadge.dataset.doc = 'flight-morphology';
  flightSummary.appendChild(flightBadge);
  flightDetails.appendChild(flightSummary);
  sidebarEl.appendChild(flightDetails);
  // Simulate native <summary> toggle IF default was not prevented
  flightSummary.addEventListener('click', evt => {
    if (!evt.defaultPrevented && !evt.stopped) flightDetails.open = !flightDetails.open;
  });
  docRoot.appendChild(sidebarEl);

  const popoverEl = makeFakeElement('aside', {id: 'doc-popover', hidden: true});
  popoverEl.className = 'doc-popover';
  popoverEl.getBoundingClientRect = () => ({left: 0, top: 0, width: 368, height: 310});
  const popKicker = makeFakeElement('span'); popKicker.className = 'doc-popover-kicker';
  const popClose = makeFakeElement('button'); popClose.className = 'doc-popover-close';
  const popTitle = makeFakeElement('h4'); popTitle.className = 'doc-popover-title';
  const popDiagram = makeFakeElement('div', {hidden: true}); popDiagram.className = 'doc-popover-diagram';
  const popBody = makeFakeElement('div'); popBody.className = 'doc-popover-body';
  const popOpenGuide = makeFakeElement('button'); popOpenGuide.className = 'doc-open-guide';
  popoverEl.append(popKicker, popClose, popTitle, popDiagram, popBody, popOpenGuide);
  docRoot.appendChild(popoverEl);

  const guideModal = makeFakeElement('div', {id: 'guide-modal', hidden: true});
  const guideNav = hydrateGuideContainer(makeFakeElement('nav', {id: 'guide-nav'}));
  const guideContent = hydrateGuideContainer(makeFakeElement('article', {id: 'guide-content'}));
  const guideSearchInput = makeFakeElement('input', {id: 'guide-search-input'});
  const guideClose = makeFakeElement('button', {id: 'guide-close'});
  const sidebarGuideBtn = makeFakeElement('button', {id: 'sidebar-guide-button'});
  const welcomeGuideBtn = makeFakeElement('button', {id: 'welcome-guide-btn'});
  guideModal.append(guideSearchInput, guideClose, guideNav, guideContent);
  docRoot.append(guideModal, sidebarGuideBtn, welcomeGuideBtn);

  const byTestId = id => {
    const map = {
      'doc-popover': popoverEl,
      'guide-modal': guideModal,
      'guide-nav': guideNav,
      'guide-content': guideContent,
      'guide-search-input': guideSearchInput,
      'guide-close': guideClose,
      'sidebar-guide-button': sidebarGuideBtn,
      'welcome-guide-btn': welcomeGuideBtn,
    };
    return map[id] || guideContent.querySelector(`#${id}`) || null;
  };

  const docListeners = new Map();
  globalThis.document = {
    getElementById: byTestId,
    querySelectorAll: sel => docRoot.querySelectorAll(sel),
    createElement: tag => makeFakeElement(tag),
    body: docRoot,
    addEventListener(type, fn) {
      const arr = docListeners.get(type) || [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    dispatchDocEvent(event) {
      for (const fn of docListeners.get(event.type) || []) fn(event);
    },
  };
  globalThis.window = {
    innerWidth: 1440,
    innerHeight: 900,
    requestAnimationFrame: fn => { fn(); return 1; },
    addEventListener() {},
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {clipboard: {async writeText(txt) { copiedClipboardText = txt; }}},
  });

  try {
    let openedWorkspace = null;
    let focusedSpec = null;
    let lastToast = null;

    const controller = docsMod.installInlineDocs({
      byId: byTestId,
      openWorkspace: ws => { openedWorkspace = ws; },
      focusControl: spec => { focusedSpec = spec; },
      showToast: (title, detail) => { lastToast = {title, detail}; },
    });

    // Clicking .doc-badge prevents <details> collapse and opens #doc-popover with 3-row SVG
    assert.equal(flightBadge.getAttribute('aria-expanded'), 'false');
    const clickEvt = flightBadge.click();
    assert.equal(clickEvt.defaultPrevented, true, 'Badge click prevents <summary> default toggle');
    assert.equal(clickEvt.stopped, true, 'Badge click stops propagation to <details>');
    assert.equal(flightDetails.open, true, '<details> remains open when clicking ⓘ');
    assert.equal(controller.isPopoverOpen(), true);
    assert.equal(flightBadge.getAttribute('aria-expanded'), 'true');
    assert.equal(popDiagram.hidden, false);
    assert.ok(popDiagram.innerHTML.includes('120 ms dip'));

    // Clicking "Open in Field Guide →" closes popover and opens #guide-modal on Flight chapter
    popOpenGuide.click();
    assert.equal(controller.isPopoverOpen(), false);
    assert.equal(flightBadge.getAttribute('aria-expanded'), 'false');
    assert.equal(controller.isGuideOpen(), true);
    assert.equal(guideNav.querySelectorAll('.guide-nav-item').length, 7);
    const activeNav = guideNav.querySelectorAll('.guide-nav-item').find(b => b.classList.contains('active'));
    assert.equal(activeNav.dataset.chapter, 'flight', 'Guide jumped directly to Flight chapter');
    const highlightedSec = guideContent.querySelector('#guide-topic-flight-morphology');
    assert.equal(highlightedSec._scrolledIntoView, true);

    // Clicking "7. Exports & Python" keeps chapter 7 active even if a scroll event fires immediately
    const exportsNavBtn = guideNav.querySelector('.guide-nav-item[data-chapter="exports"]');
    assert.ok(exportsNavBtn, 'Exports & Python nav button exists');
    exportsNavBtn.click();
    guideContent.dispatchEvent({type: 'scroll'});
    assert.equal(exportsNavBtn.classList.contains('active'), true, 'Chapter 7 nav stays active across programmatic scroll');

    // Live search filtering inside #guide-modal
    guideSearchInput.value = 'Clopper–Pearson';
    guideSearchInput.dispatchEvent({type: 'input'});
    const targetsChapter = guideContent.querySelector('[data-chapter-id="targets"]');
    const spacesChapter = guideContent.querySelector('[data-chapter-id="spaces"]');
    assert.equal(targetsChapter.hidden, false, 'Targets chapter matches Clopper–Pearson');
    assert.equal(spacesChapter.hidden, true, 'Non-matching chapters hidden during search');

    // Escape inside search input clears search first, second Escape closes modal
    guideSearchInput.dispatchEvent({type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {}});
    assert.equal(guideSearchInput.value, '');
    assert.equal(spacesChapter.hidden, false, 'Clearing search restores all 7 chapters');
    assert.equal(controller.isGuideOpen(), true);
    guideSearchInput.dispatchEvent({type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {}});
    assert.equal(controller.isGuideOpen(), false);

    // Copy Python snippet button writes exact 4-line load_view_recipe snippet
    welcomeGuideBtn.click();
    assert.equal(controller.isGuideOpen(), true);
    const copyBtn = guideContent.querySelectorAll('[data-copy-python="true"]')[0];
    assert.ok(copyBtn, 'Guide renders Copy Python snippet button');
    copyBtn.click();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(copiedClipboardText, docsMod.PYTHON_RECIPE_SNIPPET);
    assert.equal(copyBtn.textContent, 'Copied ✓');
    assert.equal(lastToast?.title, 'Copied Python snippet');

    // "Locate in workspace →" closes modal & jumps to workspace/control
    const polarJump = guideContent.querySelectorAll('.guide-jump-btn[data-locate-topic]')
      .find(b => b.dataset.locateTopic === 'polar-stats');
    assert.ok(polarJump, 'Polar topic has Locate in workspace button');
    polarJump.click();
    assert.equal(controller.isGuideOpen(), false);
    assert.equal(openedWorkspace, 'polar');
    assert.equal(focusedSpec.workspace, 'polar');

    // Outside scroll closes open popover (while scroll inside popover does not)
    controller.openTopicPopover('coordinate-space', flightBadge);
    assert.equal(controller.isPopoverOpen(), true);
    globalThis.document.dispatchDocEvent({type: 'scroll', target: popBody});
    assert.equal(controller.isPopoverOpen(), true, 'Scrolling inside popover keeps it open');
    globalThis.document.dispatchDocEvent({type: 'scroll', target: sidebarEl});
    assert.equal(controller.isPopoverOpen(), false, 'Scrolling workspace/sidebar closes popover');

    // 6. Command Palette fuzzy search over Field Guide topics
    const storeMod = await import(toNodeModuleUrl('/static/ui/store.js'));
    const cmdkMod = await import(toNodeModuleUrl('/static/ui/command_palette.js'));
    globalThis.requestAnimationFrame = fn => { fn(); return 1; };
    const cmdkModal = makeFakeElement('div', {hidden: true});
    const cmdkInput = makeFakeElement('input');
    const cmdkList = makeFakeElement('div');
    let cmdkOpenedTopic = null;
    const palette = cmdkMod.mountCommandPalette({
      byId: id => ({'cmdk-modal': cmdkModal, 'cmdk-input': cmdkInput, 'cmdk-list': cmdkList, 'shortcuts-modal': makeFakeElement('div', {hidden: true})}[id] || null),
      uiStore: storeMod.createUiStore(),
      getDatasetHeader: () => null,
      getDisplayNames: () => ({}),
      setDashboardView() {},
      loadDataset() {},
      toggleSidebar() {},
      setSidebarTab() {},
      resetView() {},
      toggleCleanMode() {},
      toggleCurtain() {},
      toggleMirrorPool() {},
      clearSubsetOverrides() {},
      soloAnimalByIndex() {},
      downloadActivePlot() {},
      downloadActiveSvg() {},
      copyActivePlot() {},
      exportNativeReport() {},
      openSourceBrowser() {},
      openFieldGuide: topic => { cmdkOpenedTopic = topic ?? '__root__'; },
    });

    palette.openCmdk();
    cmdkInput.value = 'dilate/erode';
    cmdkInput.dispatchEvent({type: 'input'});
    const morphCmd = cmdkList.children.find(c => c.innerHTML?.includes('Docs: Flight bout debounce'));
    assert.ok(morphCmd, 'Cmd+K fuzzy-matches Docs: Flight bout debounce (dilate/erode)');
    morphCmd.click();
    assert.equal(cmdkOpenedTopic, 'flight-morphology');

    palette.openCmdk();
    cmdkInput.value = 'Holm compact letters';
    cmdkInput.dispatchEvent({type: 'input'});
    const statsCmd = cmdkList.children.find(c => c.innerHTML?.includes('Holm compact letters'));
    assert.ok(statsCmd, 'Cmd+K fuzzy-matches Docs: Rayleigh, Kruskal–Wallis & Holm compact letters');
    statsCmd.click();
    assert.equal(cmdkOpenedTopic, 'inference-stats');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }

  console.log('PASS: Wave-8 inline documentation popovers, SVG diagrams, viewport clamping, methods strips, Cmd+K docs search, and 7-chapter Field Guide verified');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
