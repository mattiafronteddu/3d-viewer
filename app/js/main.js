// UI logic. Saving goes through a second "Save / Share" tap after a conversion, because iOS only allows
// navigator.share() inside a fresh user gesture (not after an async conversion).
import { Viewer } from './viewer.js';
import { readFile, extOf, remesh } from './readers.js';
import { FORMATS, countTriangles, estimateSTEPBytes, fmtBytes } from './writers.js';
import { listRecent, addRecent, getRecent, removeRecent } from './recent.js';
import { MATERIALS } from './repair.js';

const STEP_WARN_BYTES = 300 * 1024 * 1024;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const nf = new Intl.NumberFormat('en-US');

const viewer = new Viewer($('#viewport'));
const state = { parts: [], file: null, format: '', info: null, pending: null, exportFmt: 'original', tool: null, pendingView: null };

// Split view: the second file lives in an iframe with this same page (?pane=2), so each side has its own
// model, tools and panels. HOST = the main page's hooks when this page is the second pane, otherwise null.
const HOST = (() => {
  try { return window.parent !== window && new URLSearchParams(location.search).has('pane') ? window.parent.__split : null; } catch { return null; }
})();
let pane = null; // the iframe of the second pane (main page only)
const paneApp = () => (pane && pane.contentWindow && pane.contentWindow.__app) || null;

// Android back button (and browser back): closes what is open — dialog, panel, measure/section tool —
// instead of leaving the app. One history entry stands for "something is open".
let backEntry = false, skipPop = false;
const ownOverlay = () => !$('#saveDialog').hidden || !$('#sheet').hidden || !!state.tool;
const anyOverlay = () => ownOverlay() || !!(paneApp() && paneApp().ownOverlay());
const closeOverlays = () => { closeDialog(); closeSheet(); setTool(null); };
// the two panes share one browser history: only the main page keeps the entry
function overlayOpened() {
  if (HOST) { HOST.overlayOpened(); return; }
  if (!backEntry) { backEntry = true; history.pushState({ overlay: 1 }, ''); }
}
function overlayClosed() {
  if (HOST) { HOST.overlayClosed(); return; }
  // deferred: closing one thing to open another (e.g. panel -> dialog) must not consume the entry
  setTimeout(() => {
    if (backEntry && !anyOverlay()) { backEntry = false; skipPop = true; history.back(); }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (HOST) return;
  if (skipPop) { skipPop = false; return; }
  if (backEntry) { backEntry = false; closeOverlays(); if (paneApp()) paneApp().closeOverlays(); }
});

// ---------------------------------------------------------------- open

const input = $('#fileInput');
// no `accept` attribute: iOS would grey out .step/.stp files otherwise
$('#btnOpen').addEventListener('click', async () => {
  if ((await listRecent()).length) openSheet('open'); else input.click();
});
$('#btnOpenBig').addEventListener('click', () => input.click());
$('#btnBrowse').addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  const files = [...(input.files || [])];
  input.value = '';
  openFiles(files);
});

// drag & drop (desktop)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  openFiles([...((e.dataTransfer && e.dataTransfer.files) || [])]);
});

// "Open with" from the operating system (installed app on desktop Chrome/Edge; not available on iOS)
if ('launchQueue' in window && !HOST) {
  window.launchQueue.setConsumer(async (params) => {
    if (params.files && params.files.length) openFiles(await Promise.all(params.files.slice(0, 2).map((h) => h.getFile())));
  });
}

// Two files chosen (or dropped) together open side by side; from the second pane only one can be opened.
const wideEnough = window.matchMedia('(min-width: 700px)'); // same limit as #btnSplit in style.css
const syncMultiple = () => { input.multiple = !HOST && wideEnough.matches; };
syncMultiple();
wideEnough.addEventListener('change', syncMultiple);
async function openFiles(files) {
  if (!files.length) return;
  const two = files.length > 1 && !HOST && (pane || wideEnough.matches);
  const first = openFile(files[0]);
  if (two) {
    const app = await openSplit();
    if (app) app.openFile(files[1]);
  }
  await first;
  if (files.length > (two ? 2 : 1)) toast(two ? 'Only the first two files were opened' : 'Only the first file was opened', 'info');
}

async function openFile(file) {
  closeSheet();
  closeDialog();
  setTool(null);
  hideSave();
  setBusy('Reading file…');
  document.body.dataset.state = 'loading';
  const t0 = performance.now();
  try {
    const res = await readFile(file, (msg) => setBusy(msg));
    if (!res.parts.length || !countTriangles(res.parts)) throw new Error('The file contains no triangles to display');
    setBusy('Preparing view…');
    await nextFrame();
    state.parts = res.parts;
    state.file = file;
    state.format = res.format;
    state.info = { ...res.info, totalMs: Math.round(performance.now() - t0) };
    state.exportFmt = 'original';
    viewer.setParts(res.parts);
    $('#optEdges').checked = viewer.showEdges;
    $('#explode').value = 0;
    $('#fileTitle').textContent = file.name;
    $$('.needs-file').forEach((b) => { b.disabled = false; });
    document.body.dataset.state = 'loaded';
    updateInsets(); // the view bar is visible now
    document.querySelectorAll('.toast').forEach((t) => t.remove()); // stale error from a previous file
    if (res.warning) toast('Warning: ' + res.warning);
    state.isolated = false;
    $('#btnShowAll').hidden = true;
    $('#btnIsolate').hidden = false;
    $('#partTree').innerHTML = ''; // the old tree points at the previous file's parts
    // per-file analysis starts again
    state.mass = null; state.check = null; state.repaired = false; state.cog = null; state.hiRes = null;
    $('#optCoG').checked = false;
    $('#checkResult').innerHTML = '';
    $('#repairOpts').hidden = true;
    $('#massList').innerHTML = '';
    $('#massNote').textContent = '';
    sectionState.hole = null;
    loadNotes();
    showSelection(null);
    fillParts();
    fillFormats();
    if (state.pendingView && state.pendingView.f === file.name) {
      viewer.setViewState(state.pendingView);
      state.pendingView = null;
      history.replaceState(null, '', location.pathname + location.search);
    }
    addRecent(file).then(() => {
      renderRecent();
      if (HOST) HOST.renderRecent(); else if (paneApp()) paneApp().renderRecent();
    });
  } catch (err) {
    console.error(err);
    document.body.dataset.state = state.parts.length ? 'loaded' : 'empty';
    document.body.dataset.error = String(err.message || err);
    toast('Error: ' + (err.message || err));
  } finally {
    setBusy(null);
  }
}

// ---------------------------------------------------------------- split view

let paneReady = null; // promise of the second pane's __app (null if it was closed while loading)
function openSplit() {
  if (paneReady) return paneReady;
  pane = document.createElement('iframe');
  pane.id = 'pane2';
  pane.title = 'Second file';
  const frame = pane;
  paneReady = new Promise((resolve) => {
    frame.addEventListener('load', () => resolve(pane === frame ? paneApp() : null), { once: true });
  });
  pane.src = location.pathname + '?pane=2';
  document.body.appendChild(pane);
  splitChanged();
  return paneReady;
}
function closeSplit() {
  if (!pane) return;
  pane.remove(); // the browser frees its model and WebGL context
  pane = null;
  paneReady = null;
  splitChanged();
  overlayClosed(); // a panel may have been open in there
}
function splitChanged() {
  document.documentElement.classList.toggle('split', !!pane);
  $('#btnSplit').classList.toggle('on', !!pane);
  $('#btnSplit').setAttribute('aria-pressed', String(!!pane));
  // the viewport changed shape: frame the model again
  viewer.resize();
  updateInsets();
  viewer.fit();
}
if (HOST) {
  document.documentElement.classList.add('pane');
  $('#btnPaneClose').hidden = false;
  $('#btnPaneClose').addEventListener('click', () => HOST.closeSplit());
} else {
  $('#btnSplit').addEventListener('click', () => { if (pane) closeSplit(); else openSplit(); });
  window.__split = { overlayOpened, overlayClosed, closeSplit, renderRecent };
}

// ---------------------------------------------------------------- recent files

const timeAgo = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

let recentKey = null;
async function renderRecent() {
  const items = await listRecent();
  // rebuild only when the list really changed: a list replaced under the finger loses the tap
  const key = JSON.stringify(items.map((r) => [r.name, r.size, Math.floor((Date.now() - r.date) / 60000)]));
  if (key === recentKey) return;
  recentKey = key;
  for (const ul of $$('.recent-list')) {
    ul.innerHTML = '';
    for (const r of items) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'open-recent';
      const n = document.createElement('span'); n.className = 'rn'; n.textContent = r.name;
      const m = document.createElement('span'); m.className = 'rm'; m.textContent = fmtBytes(r.size) + ' · ' + timeAgo(r.date);
      b.append(n, m);
      b.addEventListener('click', () => openRecent(r.name));
      const del = document.createElement('button');
      del.className = 'del'; del.textContent = '×'; del.setAttribute('aria-label', 'Remove ' + r.name);
      del.addEventListener('click', async () => { await removeRecent(r.name); renderRecent(); });
      li.append(b, del);
      ul.appendChild(li);
    }
  }
  $('#emptyRecent').hidden = !items.length;
}

let openingRecent = false;
async function openRecent(name) {
  if (openingRecent) return; // a second tap while it is loading does nothing
  openingRecent = true;
  setBusy('Opening ' + name + '…'); // immediate feedback: reading from the device can take a moment
  try {
    const f = await getRecent(name);
    if (f) await openFile(f);
    else { setBusy(null); toast('This file is no longer available'); recentKey = null; renderRecent(); }
  } finally {
    openingRecent = false;
  }
}

// ---------------------------------------------------------------- busy / toast

// onCancel: shows a Cancel button (long operations, e.g. fine meshing for export)
function setBusy(msg, onCancel = null) {
  $('#busy').hidden = !msg;
  if (msg) $('#busyMsg').textContent = msg;
  $('#busyCancel').hidden = !(msg && onCancel);
  $('#busyCancel').onclick = onCancel;
}

let toastTimer;
function toast(msg, kind = '') {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); document.body.appendChild(t); }
  t.className = 'toast ' + kind;
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 6000);
  t.onclick = () => t.remove();
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------------------------------------------------------------- sheet / tabs

const sheet = $('#sheet');
function openSheet(panel) {
  if (!sheet.hidden && sheet.dataset.panel === panel) { closeSheet(); return; }
  setTool(null);
  sheet.dataset.panel = panel;
  sheet.hidden = false;
  overlayOpened();
  $$('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === panel));
  if (panel === 'open') renderRecent();
  if (panel === 'info' && $('#massBox').open) computeMass();
}
function closeSheet() {
  if (sheet.hidden) return;
  sheet.hidden = true;
  $$('[data-tab]').forEach((b) => b.classList.remove('on'));
  overlayClosed();
}
// bottom bar tabs + the share button at the top right (data-tab="convert")
$$('[data-tab]').forEach((b) => b.addEventListener('click', () => openSheet(b.dataset.tab)));
$('#btnFit').addEventListener('click', () => viewer.fit());
// touching the model closes the sheet
$('#viewport').addEventListener('pointerdown', () => { if (!sheet.hidden) closeSheet(); });

// ---------------------------------------------------------------- view bar (always visible)

const markView = (name) => $$('#viewbar [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
$$('#viewbar [data-view]').forEach((b) => b.addEventListener('click', () => {
  viewer.setView(b.dataset.view);
  markView(b.dataset.view);
}));
viewer.onViewChange = markView; // null when the user orbits away from a standard view

// ---------------------------------------------------------------- tools: measure, section

function setTool(tool) {
  if (state.tool === tool) tool = null;
  // leave the previous tool
  if (state.tool === 'measure') { viewer.setMeasureMode(null); viewer.clearMeasures(); }
  if (state.tool === 'section') viewer.setSection(null);
  if (state.tool === 'notes') endNoteEdit();
  viewer.pickOnce = null;
  state.tool = tool;
  $$('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
  $('#measureCard').hidden = tool !== 'measure';
  $('#sectionCard').hidden = tool !== 'section';
  $('#notesCard').hidden = tool !== 'notes';
  $('#selChip').hidden = !!tool || !viewer.selected;
  if (tool) closeSheet();
  if (tool === 'measure') {
    viewer.select(null);
    viewer.setMeasureMode($('[data-measure].on').dataset.measure);
  }
  if (tool === 'section') applySection();
  if (tool === 'notes') { viewer.select(null); armNote(); }
  if (tool) overlayOpened(); else overlayClosed();
  updateInsets();
}

// Space taken by the UI floating over the model, so standard views frame it in the free band.
// (The small selection chip is not counted: a tap on a part must not move the model.)
function updateInsets() {
  if (document.body.dataset.state !== 'loaded') return;
  const vp = $('#viewport').getBoundingClientRect();
  const box = (sel) => { const e = $(sel); const r = e && !e.hidden ? e.getBoundingClientRect() : null; return r && r.height ? r : null; };
  let top = 0;
  for (const s of ['#measureCard', '#sectionCard', '#notesCard']) { const r = box(s); if (r) top = Math.max(top, r.bottom - vp.top + 8); }
  const vb = box('#viewbar');
  viewer.setInsets(Math.round(top), vb ? Math.round(vp.bottom - vb.top + 8) : 0);
}
window.addEventListener('resize', () => requestAnimationFrame(updateInsets));
$$('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

viewer.onMeasure = (text) => { $('#measureOut').textContent = text; };
$$('[data-measure]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-measure]').forEach((x) => x.classList.toggle('on', x === b));
  viewer.setMeasureMode(b.dataset.measure);
}));
$('#btnMeasureClear').addEventListener('click', () => viewer.clearMeasures());
$('#btnMeasureDone').addEventListener('click', () => setTool(null));

// Section: X / Y / Z planes, or a plane aligned with a hole picked on the model (through its axis or across it).
const sectionState = { axis: 'z', flip: false, hole: null, holePlane: 'through' };
function applySection() {
  const t = Number($('#sectionPos').value) / 1000;
  $('#holeRow').hidden = sectionState.axis !== 'hole';
  if (sectionState.axis !== 'hole') { viewer.pickOnce = null; viewer.setSection(sectionState.axis, t, sectionState.flip); return; }
  if (!sectionState.hole) { // wait for the user to tap a hole; no plane meanwhile
    viewer.setSection(null);
    armHolePick();
    return;
  }
  viewer.section.flip = sectionState.flip;
  viewer.setSection('custom', t, sectionState.flip);
}
// the next tap on the model chooses the hole (and every later tap changes it)
function armHolePick(msg = 'Tap the inside wall of a hole (or a shaft)') {
  $('#holeInfo').textContent = msg;
  viewer.pickOnce = (hit) => {
    const cyl = viewer.cylinderAt(hit);
    if (!cyl) { armHolePick('That is not a round hole: tap the inside wall of a hole'); return; }
    sectionState.hole = { center: viewer.toModelPoint(cyl.center), dir: viewer.toModelDir(cyl.dir), r: cyl.r };
    placeHoleSection();
  };
}
// plane through the hole axis facing the viewer, or across the axis through the hole's centre
function placeHoleSection() {
  const h = sectionState.hole;
  let n;
  if (sectionState.holePlane === 'across') n = h.dir.clone();
  else {
    const v = viewer.viewDirModel();
    n = v.clone().addScaledVector(h.dir, -v.dot(h.dir));
    if (n.lengthSq() < 1e-6) n = Math.abs(h.dir.x) < 0.9 ? new h.dir.constructor(1, 0, 0) : new h.dir.constructor(0, 1, 0);
    n.addScaledVector(h.dir, -n.dot(h.dir)).normalize();
  }
  const t = viewer.setSectionPlane(n, h.center);
  viewer.setSection('custom', t, sectionState.flip);
  $('#sectionPos').value = Math.round(t * 1000);
  armHolePick(`Hole Ø ${(h.r * 2).toFixed(2)} mm · plane ${sectionState.holePlane === 'across' ? 'across' : 'through'} its axis · tap another hole to change`);
  updateInsets();
}
$$('[data-axis]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-axis]').forEach((x) => x.classList.toggle('on', x === b));
  sectionState.axis = b.dataset.axis;
  if (b.dataset.axis === 'hole') sectionState.hole = null;
  applySection();
  updateInsets();
}));
$$('[data-holeplane]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-holeplane]').forEach((x) => x.classList.toggle('on', x === b));
  sectionState.holePlane = b.dataset.holeplane;
  if (sectionState.hole) placeHoleSection();
}));
$('#sectionPos').addEventListener('input', applySection);
$('#btnSectionFlip').addEventListener('click', () => { sectionState.flip = !sectionState.flip; applySection(); });
$('#btnSectionDone').addEventListener('click', () => setTool(null));

// ---------------------------------------------------------------- notes
// Pins with a text, stuck to the parts; kept on this device per file (name + size).

const notesKey = () => state.file ? '3dv-notes:' + state.file.name + ':' + state.file.size : null;
function loadNotes() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(notesKey()) || '[]'); } catch { /* none */ }
  viewer.setNotes(Array.isArray(list) ? list : []);
  renderNoteList();
}
function saveNotes() {
  const list = viewer.notes.map(({ id, text, group, local }) => ({ id, text, group, local }));
  try { localStorage.setItem(notesKey(), JSON.stringify(list)); } catch { /* storage full or private */ }
  viewer.setNotes(list);
  renderNoteList();
}
function renderNoteList() {
  const ol = $('#noteList');
  ol.innerHTML = '';
  viewer.notes.forEach((n, i) => {
    const li = document.createElement('li');
    const b = document.createElement('b'); b.textContent = i + 1;
    const s = document.createElement('span'); s.textContent = n.text || '(no text)';
    const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', 'Delete note ' + (i + 1));
    x.addEventListener('click', () => { viewer.notes.splice(i, 1); saveNotes(); });
    li.append(b, s, x);
    ol.appendChild(li);
  });
  $('#btnNotesClear').disabled = !viewer.notes.length;
  updateInsets();
}
let pendingNote = null;
function armNote() {
  $('#notesHint').textContent = viewer.notes.length ? 'Tap the model to add another note' : 'Tap the model where the note goes';
  viewer.pickOnce = (hit) => {
    pendingNote = viewer.noteFromHit(hit, '');
    $('#noteEdit').hidden = false;
    $('#notesHint').textContent = `Note ${viewer.notes.length + 1}: type the text`;
    const input = $('#noteText');
    input.value = '';
    input.focus(); // inside the tap: iOS opens the keyboard
    updateInsets();
  };
}
function endNoteEdit() {
  pendingNote = null;
  $('#noteEdit').hidden = true;
}
$('#btnNoteSave').addEventListener('click', () => {
  if (!pendingNote) return;
  pendingNote.text = $('#noteText').value.trim();
  viewer.notes.push(pendingNote);
  endNoteEdit();
  saveNotes();
  armNote();
});
$('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnNoteSave').click(); });
$('#btnNoteCancel').addEventListener('click', () => { endNoteEdit(); armNote(); updateInsets(); });
$('#btnNotesClear').addEventListener('click', () => {
  if (!viewer.notes.length || !confirm(`Delete all ${viewer.notes.length} notes of this file?`)) return;
  viewer.notes = [];
  saveNotes();
  armNote();
});
$('#btnNotesDone').addEventListener('click', () => setTool(null));

// ---------------------------------------------------------------- selection

viewer.onSelect = (i) => {
  const p = state.parts[i];
  showSelection(i === null ? null : { name: p.name || 'part', parts: [i], key: '/' + p.path.join('/') });
};

function showSelection(sel) {
  if (!sel && state.isolated) endIsolate(); // nothing selected: bring back the hidden parts
  state.selection = sel;
  $('#selChip').hidden = !sel || !!state.tool;
  if (sel) $('#selName').textContent = sel.name;
  $$('#partTree .row').forEach((r) => r.classList.toggle('sel', !!sel && r.dataset.key === sel.key));
  if (state.mass) showMass(); // mass of the selection too
}

$('#btnIsolate').addEventListener('click', () => {
  viewer.isolateSelected();
  state.isolated = true;
  $('#btnShowAll').hidden = false;
  $('#btnIsolate').hidden = true;
  syncTreeVisibility();
});
function endIsolate() {
  viewer.showAll();
  state.isolated = false;
  $('#btnShowAll').hidden = true;
  $('#btnIsolate').hidden = false;
  syncTreeVisibility();
}
$('#btnShowAll').addEventListener('click', endIsolate);
$('#btnDeselect').addEventListener('click', () => {
  viewer.select(null);
  showSelection(null);
});

// ---------------------------------------------------------------- parts: tree + explode + details

const fmtLen = (v) => (v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(3));
const partTris = (p) => (p.indices ? p.indices.length : p.positions.length / 3) / 3;
const rgb = (c) => `rgb(${(c || [0.72, 0.74, 0.78]).map((x) => Math.round(x * 255)).join(',')})`;
const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3 3.6M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 4.4-1"/></svg>';

// Tree from the assembly paths: node = { name, key, children: Map, parts: [], all: [] }
function buildTree(parts) {
  const root = { name: '', key: '', children: new Map(), parts: [], all: [] };
  parts.forEach((p, i) => {
    let node = root;
    node.all.push(i);
    for (const seg of p.path) {
      if (!node.children.has(seg)) node.children.set(seg, { name: seg, key: node.key + '/' + seg, children: new Map(), parts: [], all: [] });
      node = node.children.get(seg);
      node.all.push(i);
    }
    node.parts.push(i);
  });
  return root;
}

function fillParts() {
  const i = state.info || {};
  const dims = viewer.dimensions();
  const rows = [
    ['File', state.file.name],
    ['Size', fmtBytes(state.file.size)],
    ['Format', state.format],
    ['Reader', i.reader || '–'],
    ['Triangles', nf.format(countTriangles(state.parts))],
    ['Parts', nf.format(state.parts.length)],
  ];
  if (i.products) rows.push(['STEP products', nf.format(i.products)]);
  if (i.instances) rows.push(['Instances', nf.format(i.instances)]);
  if (dims) rows.push(['Bounding box', `${fmtLen(dims.x)} × ${fmtLen(dims.y)} × ${fmtLen(dims.z)} mm`]);
  rows.push(['Load time', (state.info.totalMs / 1000).toFixed(1) + ' s']);
  rows.push(['App version', APP_VERSION]);
  const dl = $('#infoList');
  dl.innerHTML = '';
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  $('#partCount').textContent = '(' + nf.format(new Set(state.parts.map((p) => p.group)).size) + ')';
  $('#explodeRow').hidden = viewer.explodeGroups <= 1;

  state.tree = buildTree(state.parts);
  const ul = $('#partTree');
  ul.innerHTML = '';
  const top = [...state.tree.children.values()];
  // a single root (the assembly) starts expanded
  for (const n of top) ul.appendChild(treeRow(n, top.length === 1));
}

function treeRow(node, expanded = false) {
  const li = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'row';
  row.dataset.key = node.key;
  const hasKids = node.children.size > 0;
  const caret = document.createElement('button');
  caret.className = 'caret' + (hasKids ? '' : ' leaf');
  caret.textContent = expanded ? '▾' : '▸';
  const eye = document.createElement('button');
  eye.className = 'eye';
  eye.innerHTML = EYE;
  eye.setAttribute('aria-label', 'Show / hide ' + node.name);
  const sw = document.createElement('span');
  sw.className = 'sw';
  sw.style.background = rgb(state.parts[node.all[0]].color);
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = node.name;
  const tc = document.createElement('span');
  tc.className = 'tc';
  const instances = new Set(node.all.map((k) => state.parts[k].group)).size;
  tc.textContent = hasKids || instances > 1 ? '×' + instances : nf.format(node.all.reduce((s, k) => s + partTris(state.parts[k]), 0)) + ' tri.';
  row.append(caret, eye, sw, nm, tc);
  li.appendChild(row);
  let sub = null;
  const expand = (on) => {
    if (on && !sub && hasKids) {
      sub = document.createElement('ul');
      for (const c of node.children.values()) sub.appendChild(treeRow(c));
      li.appendChild(sub);
      syncTreeVisibility();
    }
    if (sub) sub.hidden = !on;
    caret.textContent = on ? '▾' : '▸';
  };
  if (expanded) expand(true);
  caret.addEventListener('click', () => expand(caret.textContent === '▸'));
  eye.addEventListener('click', () => {
    const show = !node.all.every((k) => viewer.meshes[k].visible);
    for (const k of node.all) viewer.setPartVisible(k, show);
    syncTreeVisibility();
  });
  nm.addEventListener('click', () => {
    viewer.selectParts(node.all);
    showSelection({ name: node.name, parts: node.all, key: node.key });
  });
  row._node = node;
  row._eye = eye;
  return li;
}

function syncTreeVisibility() {
  for (const row of $$('#partTree .row')) {
    const n = row._node;
    if (!n) continue;
    const vis = n.all.filter((k) => viewer.meshes[k] && viewer.meshes[k].visible).length;
    row.classList.toggle('off', vis === 0);
    row._eye.innerHTML = vis === 0 ? EYE_OFF : EYE;
  }
}

$('#explode').addEventListener('input', (e) => viewer.setExplode(Number(e.target.value) / 100));

// ---------------------------------------------------------------- display panel

$$('[data-look]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-look]').forEach((x) => x.classList.toggle('on', x === b));
  viewer.setLook(b.dataset.look);
}));
$('#optShadow').addEventListener('change', (e) => viewer.setShadow(e.target.checked));
$('#optEdges').addEventListener('change', async (e) => {
  if (e.target.checked && viewer.triangles > 400000) { setBusy('Computing edges…'); await nextFrame(); }
  viewer.setEdges(e.target.checked);
  setBusy(null);
});
$('#optWire').addEventListener('change', (e) => viewer.setWireframe(e.target.checked));
$$('[data-up]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-up]').forEach((x) => x.classList.toggle('on', x === b));
  viewer.setUpAxis(b.dataset.up);
}));
// Screenshot: saved straight away. Android / computer: download (Downloads / gallery).
// iPhone: the iOS share sheet opens with "Save Image" (a web app cannot write to Photos by itself);
// the PNG is made synchronously so the tap still counts as the user gesture iOS requires.
$('#btnShot').addEventListener('click', () => {
  const blob = viewer.screenshotNow();
  const d = new Date(), p = (x) => String(x).padStart(2, '0');
  const name = `${originalBase()}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.png`;
  if (isIOS) shareBlob(blob, name, 'image/png');
  else { downloadBlob(blob, name); toast('Screenshot saved: ' + name, 'info'); }
});

$$('[data-proj]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-proj]').forEach((x) => x.classList.toggle('on', x === b));
  viewer.setProjection(b.dataset.proj);
}));
$('#optXray').addEventListener('change', (e) => viewer.setXray(e.target.checked));
$('#optPartColors').addEventListener('change', (e) => viewer.setColorByPart(e.target.checked));

// ---------------------------------------------------------------- mesh worker (check, repair, mass)

// parts grouped by instance: [{ group, parts, indices }]
function groupsOf(parts) {
  const map = new Map();
  parts.forEach((p, i) => {
    if (!map.has(p.group)) map.set(p.group, { group: p.group, parts: [], indices: [] });
    const g = map.get(p.group);
    g.parts.push({ name: p.name, positions: p.positions, indices: p.indices, color: p.color, vertexColors: p.vertexColors || null, path: p.path, group: p.group });
    g.indices.push(i);
  });
  return [...map.values()];
}

function runMeshWorker(op, groups, opts, label) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./mesh-worker.js', import.meta.url), { type: 'module' });
    const cancel = () => { w.terminate(); reject(new DOMException('Cancelled', 'AbortError')); };
    if (label) setBusy(label, cancel);
    w.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { if (label) setBusy(`${label} ${d.done}/${d.total}`, cancel); return; }
      w.terminate();
      if (d.type === 'error') reject(new Error(d.message)); else resolve(d.results);
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Mesh worker error')); };
    w.postMessage({ op, groups: groups.map(({ group, parts }) => ({ group, parts })), opts });
  });
}

// ---------------------------------------------------------------- mass properties

const MATERIAL_LIST = [...MATERIALS, ['custom', 'Custom…', null]];
const sel = $('#material');
for (const [key, label, rho] of MATERIAL_LIST) {
  const o = document.createElement('option');
  o.value = key;
  o.textContent = rho ? `${label} · ${rho} g/cm³` : label;
  sel.appendChild(o);
}
const matPref = (() => { try { return JSON.parse(localStorage.getItem('3dv-material')) || {}; } catch { return {}; } })();
sel.value = MATERIAL_LIST.some(([k]) => k === matPref.key) ? matPref.key : 'steel';
$('#density').value = matPref.custom || '1.00';
function density() {
  const m = MATERIAL_LIST.find(([k]) => k === sel.value);
  if (m && m[2]) return m[2];
  const v = parseFloat(String($('#density').value).replace(',', '.'));
  return v > 0 ? v : 1;
}
function saveMaterial() {
  $('#density').hidden = sel.value !== 'custom';
  try { localStorage.setItem('3dv-material', JSON.stringify({ key: sel.value, custom: $('#density').value })); } catch { /* ignore */ }
  showMass();
}
sel.addEventListener('change', saveMaterial);
$('#density').addEventListener('change', saveMaterial);
$('#density').hidden = sel.value !== 'custom';

let massJobFor = null; // the parts array being computed (a new file or a repair makes a new array)
// computed once per file (and again after a repair), in the background
async function computeMass() {
  const parts = state.parts;
  if (state.mass || massJobFor === parts || !parts.length) return;
  massJobFor = parts;
  $('#massNote').textContent = 'Computing…';
  try {
    const res = await runMeshWorker('mass', groupsOf(parts));
    if (state.parts === parts) { state.mass = new Map(res.map((r) => [r.group, r])); showMass(); }
  } catch (err) {
    console.error(err);
    if (state.parts === parts) $('#massNote').textContent = 'Could not compute: ' + err.message;
  } finally {
    if (massJobFor === parts) massJobFor = null;
  }
}

const fmtNum = (v, d = 2) => nf.format(+v.toFixed(d));
function showMass() {
  const dl = $('#massList');
  if (!state.mass) { dl.innerHTML = ''; return; }
  const rho = density(); // g/cm³ = 0.001 g/mm³
  const sum = (groups) => {
    let v = 0, a = 0, cx = 0, cy = 0, cz = 0, open = 0, n = 0;
    for (const g of groups) {
      const r = state.mass.get(g);
      if (!r) continue;
      n++;
      if (!r.closed || !r.center) { open++; continue; }
      v += r.volume; a += r.area;
      cx += r.center[0] * r.volume; cy += r.center[1] * r.volume; cz += r.center[2] * r.volume;
    }
    return { v, a, open, n, center: v > 0 ? [cx / v, cy / v, cz / v] : null };
  };
  const all = sum(state.mass.keys());
  const rows = [];
  const add = (title, s) => {
    const grams = s.v * rho / 1000;
    rows.push([title + ' mass', s.v > 0 ? (grams >= 1000 ? fmtNum(grams / 1000, 3) + ' kg' : fmtNum(grams, 1) + ' g') : '–']);
    rows.push(['Volume', s.v > 0 ? fmtNum(s.v / 1000, 2) + ' cm³' : '–']);
    rows.push(['Surface', s.a > 0 ? fmtNum(s.a / 100, 2) + ' cm²' : '–']);
    rows.push(['Centre of mass', s.center ? s.center.map((x) => fmtNum(x, 2)).join(' · ') + ' mm' : '–']);
  };
  add(all.n > 1 ? 'Total' : 'Part', all);
  const selGroups = viewer.selected ? [...viewer.selected] : null;
  if (selGroups && selGroups.length && selGroups.length < all.n) {
    const s = sum(selGroups);
    rows.push(['—', '']);
    add('Selected', s);
  }
  dl.innerHTML = '';
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  $('#massNote').textContent = all.open
    ? `${all.open} of ${all.n} parts are not closed solids and are left out: use Mesh check & repair below.`
    : `Density ${density()} g/cm³. Coordinates of the file, in mm.`;
  state.cog = all.center;
  if ($('#optCoG').checked) viewer.setMarker(state.cog, 'CoG');
}
$('#optCoG').addEventListener('change', (e) => viewer.setMarker(e.target.checked ? state.cog : null, 'CoG'));
$('#massBox').addEventListener('toggle', () => { if ($('#massBox').open) computeMass(); });

// ---------------------------------------------------------------- mesh check & repair

async function checkMesh() {
  try {
    const res = await runMeshWorker('check', groupsOf(state.parts), null, 'Checking the mesh…');
    state.check = res;
    showCheck();
  } catch (err) {
    if (err.name !== 'AbortError') toast('Check failed: ' + err.message);
  } finally {
    setBusy(null);
  }
}

function showCheck(repairReport = null) {
  const res = state.check || [];
  const bad = res.filter((r) => !r.ok);
  const sumOf = (k) => res.reduce((s, r) => s + (typeof r[k] === 'number' ? r[k] : r[k] ? 1 : 0), 0);
  const box = $('#checkResult');
  box.innerHTML = '';
  if (repairReport) {
    const r = repairReport;
    const done = [];
    if (r.filledHoles) done.push(`${r.filledHoles} hole${r.filledHoles > 1 ? 's' : ''} filled`);
    if (r.flipped) done.push(`${r.flipped} triangle${r.flipped > 1 ? 's' : ''} turned the right way`);
    if (r.removedDuplicates) done.push(`${r.removedDuplicates} duplicate triangle${r.removedDuplicates > 1 ? 's' : ''} removed`);
    if (r.removedDegenerate) done.push(`${r.removedDegenerate} degenerate triangle${r.removedDegenerate > 1 ? 's' : ''} removed`);
    if (r.weldedVertices) done.push(`${nf.format(r.weldedVertices)} duplicate vertices merged`);
    if (r.removedShells) done.push(`${r.removedShells} loose piece${r.removedShells > 1 ? 's' : ''} removed`);
    const p = document.createElement('p');
    p.className = 'fixed';
    p.textContent = 'Repaired: ' + (done.length ? done.join(', ') : 'nothing to change') + '.';
    box.appendChild(p);
  }
  const head = document.createElement('p');
  head.className = bad.length ? 'bad' : 'ok';
  head.textContent = bad.length
    ? `${bad.length} of ${res.length} part${res.length > 1 ? 's have' : ' has'} problems`
    : `All ${res.length} part${res.length > 1 ? 's are' : ' is a'} closed, clean solid${res.length > 1 ? 's' : ''} ✓`;
  box.appendChild(head);
  if (bad.length) {
    const ul = document.createElement('ul');
    const item = (n, text) => { if (n) { const li = document.createElement('li'); li.textContent = text(n); ul.appendChild(li); } };
    item(sumOf('holes'), (n) => `${nf.format(n)} hole${n > 1 ? 's' : ''} (${nf.format(sumOf('openEdges'))} open edges)`);
    item(sumOf('nonManifold'), (n) => `${nf.format(n)} non-manifold edge${n > 1 ? 's' : ''} (more than two faces)`);
    item(sumOf('flipped'), (n) => `${nf.format(n)} edge${n > 1 ? 's' : ''} between triangles facing opposite ways`);
    item(res.filter((r) => r.inverted).length, (n) => `${n} part${n > 1 ? 's' : ''} inside out (normals pointing in)`);
    item(sumOf('duplicates'), (n) => `${nf.format(n)} duplicate triangle${n > 1 ? 's' : ''}`);
    item(sumOf('degenerate'), (n) => `${nf.format(n)} degenerate triangle${n > 1 ? 's' : ''} (zero area)`);
    box.appendChild(ul);
    if (brepMode() && !state.repaired) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'This file has exact geometry: open edges here usually mean gaps between faces in the CAD model itself.';
      box.appendChild(p);
    }
  }
  $('#repairOpts').hidden = !bad.length;
  showProblems();
}

function showProblems() {
  const on = $('#optShowProblems').checked && state.check && state.check.some((r) => r.openEdges);
  if (!on) { viewer.setProblemSegments(null); return; }
  if (viewer.explodeT) { viewer.setExplode(0); $('#explode').value = 0; } // red edges are drawn on the assembled model
  const segs = state.check.filter((r) => r.openSegments && r.openSegments.length).map((r) => r.openSegments);
  const all = new Float32Array(segs.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of segs) { all.set(a, o); o += a.length; }
  viewer.setProblemSegments(all);
}
$('#optShowProblems').addEventListener('change', showProblems);
$('#btnCheck').addEventListener('click', checkMesh);

$('#btnRepair').addEventListener('click', async () => {
  const badGroups = new Set((state.check || []).filter((r) => !r.ok).map((r) => r.group));
  const groups = groupsOf(state.parts).filter((g) => badGroups.has(g.group));
  if (!groups.length) return;
  try {
    const res = await runMeshWorker('repair', groups, { fillHoles: $('#optFillHoles').checked, removeSmall: $('#optDebris').checked }, 'Repairing…');
    const total = {};
    const parts = state.parts.slice();
    res.forEach((r, k) => {
      groups[k].indices.forEach((pi, j) => { parts[pi] = { ...parts[pi], ...r.parts[j] }; });
      for (const [key, v] of Object.entries(r.report)) total[key] = (total[key] || 0) + v;
    });
    state.parts = parts;
    state.repaired = true; // exports now use this mesh (not a new mesh of the original file)
    state.hiRes = null;
    state.mass = null;
    showMass(); // old values go until the new ones are computed
    viewer.setParts(parts, { keepView: true });
    $('#explode').value = 0; // the new meshes start assembled
    fillParts();
    setBusy('Checking again…');
    state.check = await runMeshWorker('check', groupsOf(state.parts));
    showCheck(total);
    if ($('#massBox').open || $('#optCoG').checked) computeMass(); // also puts the CoG marker back
  } catch (err) {
    if (err.name !== 'AbortError') toast('Repair failed: ' + err.message);
  } finally {
    setBusy(null);
  }
});

// ---------------------------------------------------------------- AR
// iPhone / iPad: AR Quick Look with a USDZ built on the fly.
// Android: WebXR 'immersive-ar' (Chrome + ARCore), rendered by viewer.startWebXR.
// The button only appears when one of the two is available.

const quickLookAR = (() => { try { return document.createElement('a').relList.supports('ar'); } catch { return false; } })();
let webXRAR = false;
$('#btnAR').hidden = !quickLookAR;
if (!quickLookAR && navigator.xr && navigator.xr.isSessionSupported) {
  navigator.xr.isSessionSupported('immersive-ar').then((ok) => { webXRAR = ok; $('#btnAR').hidden = !ok; }).catch(() => {});
}
$('#btnAR').addEventListener('click', async () => {
  if (webXRAR) { startAndroidAR(); return; }
  setBusy('Preparing AR model…');
  try {
    const blob = await viewer.exportUSDZ();
    const a = document.createElement('a');
    a.rel = 'ar';
    a.href = URL.createObjectURL(blob);
    a.appendChild(document.createElement('img')); // Quick Look needs an <img> child
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (err) {
    console.error(err);
    toast('AR not available: ' + (err.message || err));
  } finally {
    setBusy(null);
  }
});

let arSession = null;
async function startAndroidAR() {
  closeSheet(); closeDialog(); setTool(null);
  const overlay = $('#arOverlay');
  overlay.hidden = false;
  try {
    arSession = await viewer.startWebXR(overlay, () => { overlay.hidden = true; arSession = null; });
  } catch (err) {
    overlay.hidden = true;
    console.error(err);
    toast('AR could not start: ' + (err.message || err));
  }
}
$('#btnARExit').addEventListener('click', () => { if (arSession) arSession.end(); });

// ---------------------------------------------------------------- save / share / convert

// Name of the opened file without extension (the default for everything that is saved)
function originalBase() {
  const n = state.file ? state.file.name : 'model';
  return n.replace(/\.[^.]+$/, '') || 'model';
}

// ---- file name chosen in the Save / Share dialog (the extension follows the format)
const nameInput = $('#fileNameInput');
// characters not allowed in file names on Windows / Android / iOS -> "-"; no leading/trailing dots or spaces
const cleanName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120);
// a new file starts from its own name; the same file keeps what was typed
function syncName() {
  if (state.nameFor !== state.file) { state.nameFor = state.file; nameInput.value = originalBase(); }
}
function baseName() {
  syncName();
  // a name typed with the extension of the chosen format keeps working ("plate.stl" -> "plate")
  const ext = currentExt();
  let n = cleanName(nameInput.value || '');
  if (ext && n.toLowerCase().endsWith('.' + ext.toLowerCase())) n = n.slice(0, -ext.length - 1);
  return n || originalBase();
}
function currentExt() {
  if (state.pending) return state.pending.ext;
  if (state.exportFmt === 'original') return extOf(state.file && state.file.name) || '';
  const f = exportChoices().find(([k]) => k === state.exportFmt);
  return f ? f[1].ext : '';
}
function showExt() { const e = currentExt(); $('#fileNameExt').textContent = e ? '.' + e : ''; }
nameInput.addEventListener('input', () => {
  // a file that is ready to save follows the new name (no need to convert again)
  if (state.pending) {
    state.pending.name = baseName() + '.' + state.pending.ext;
    $('#saveName').textContent = state.pending.name;
  }
});
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
nameInput.addEventListener('blur', () => { nameInput.value = baseName(); }); // show the cleaned name

// "original" = the opened file as it is; "usdz" is built from the view (main thread); the rest = writers.js
const SHORT = {
  step: ['STEP', 'CAD exchange'], stl: ['STL', 'binary · 3D printing'], stla: ['STL', 'ASCII text'],
  obj: ['OBJ', 'mesh + colours'], ply: ['PLY', 'mesh + colours'], glb: ['GLB', 'web · Blender · Office'],
  '3mf': ['3MF', '3D printing · colours'], usdz: ['USDZ', 'Apple AR'],
};
function exportChoices() {
  const ext = (extOf(state.file && state.file.name) || 'file').toUpperCase();
  return [
    ['original', { label: `Original file (${ext})` }],
    ...Object.entries(FORMATS),
    ['usdz', { label: 'USDZ (AR, Apple)', ext: 'usdz', mime: 'model/vnd.usdz+zip' }],
  ];
}

function openDialog() {
  closeSheet();
  setTool(null);
  syncName();
  fillFormats();
  $('#saveDialog').hidden = false;
  overlayOpened();
}
function closeDialog() {
  if ($('#saveDialog').hidden) return;
  $('#saveDialog').hidden = true;
  overlayClosed();
}
$('#btnShare').addEventListener('click', openDialog);
$('#saveClose').addEventListener('click', closeDialog);
$('#saveDialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeDialog(); }); // tap outside
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDialog(); });

const FILE_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

function fillFormats() {
  const box = $('#fmtList');
  box.innerHTML = '';
  const stepBytes = estimateSTEPBytes(state.parts);
  const tile = (key, title, sub, est, wide = false) => {
    const lab = document.createElement('label');
    if (wide) lab.className = 'wide';
    const r = document.createElement('input');
    r.type = 'radio'; r.name = 'fmt'; r.value = key; r.checked = key === state.exportFmt;
    r.addEventListener('change', () => { state.exportFmt = key; updateNote(); });
    const l = document.createElement('span'); l.className = 'lbl'; l.textContent = title;
    const s = document.createElement('span'); s.className = 'sub'; s.textContent = sub;
    const e = document.createElement('span'); e.className = 'est'; e.textContent = est || '';
    if (key === 'step' && stepBytes > STEP_WARN_BYTES) e.classList.add('warn');
    if (wide) {
      const txt = document.createElement('span'); txt.className = 'txt';
      txt.append(l, s);
      lab.insertAdjacentHTML('beforeend', FILE_ICON);
      lab.append(r, txt, e);
    } else {
      lab.append(r, l, s);
      if (est) lab.append(e);
    }
    box.appendChild(lab);
  };
  for (const [key, f] of exportChoices()) {
    if (key === 'original') {
      tile(key, f.label, state.file ? state.file.name : '', state.file ? fmtBytes(state.file.size) : '', true);
      const t = document.createElement('div'); t.className = 'group-title'; t.textContent = 'Convert to';
      box.appendChild(t);
    } else {
      const [title, sub] = SHORT[key] || [f.label, ''];
      // with a re-mesh at the chosen quality the size is only known afterwards
      tile(key, title, sub, key === 'step' && !qualityApplies('step') ? '~' + fmtBytes(stepBytes) : '');
    }
  }
  $('#qLin').value = quality.linear;
  $('#qAng').value = quality.angular;
  updateNote();
}

// ---- export mesh quality (exact-geometry files: STEP B-rep, IGES, BREP)
// The view keeps the light mesh; for an export the file is meshed again with these tolerances.
const Q_DEFAULT = { linear: 0.025, angular: 1 }; // mm, degrees (the user's choice)
let quality = (() => {
  try {
    const q = JSON.parse(localStorage.getItem('3dv-quality'));
    if (q && q.linear > 0 && q.angular > 0) return q;
  } catch { /* private mode */ }
  return { ...Q_DEFAULT };
})();
const brepMode = () => (/^(STEP \(B-rep\)|IGES|BREP)/.test(state.format) ? 'all' : /mixed assembly/.test(state.format) ? 'mixed' : null);
// after a repair the repaired mesh is what gets exported (meshing the original file again would undo it)
const qualityApplies = (fmt = state.exportFmt) => !!brepMode() && !state.repaired && !['original', 'usdz', 'png'].includes(fmt);
const clampQ = (v, lo, hi, d) => (Number.isFinite(v) && v > 0 ? Math.min(hi, Math.max(lo, v)) : d);
function readQuality() {
  const num = (id) => parseFloat(String($(id).value).replace(',', '.'));
  quality = { linear: clampQ(num('#qLin'), 0.001, 10, Q_DEFAULT.linear), angular: clampQ(num('#qAng'), 0.1, 45, Q_DEFAULT.angular) };
  $('#qLin').value = quality.linear;
  $('#qAng').value = quality.angular;
  try { localStorage.setItem('3dv-quality', JSON.stringify(quality)); } catch { /* ignore */ }
  hideSave(); // a file made with other tolerances is not what is asked now
  fillFormats();
}
$('#qLin').addEventListener('change', readQuality);
$('#qAng').addEventListener('change', readQuality);

// Parts to export: the visible ones; for exact-geometry files, meshed again at the chosen quality
// (cached per file and tolerances, so several formats don't mesh again). Hidden parts are matched by instance.
async function exportSource(fmt) {
  const hidden = new Set();
  const groups = new Map();
  state.parts.forEach((p, i) => {
    const vis = viewer.meshes[i] ? viewer.meshes[i].visible : true;
    groups.set(p.group, (groups.get(p.group) || false) || vis);
  });
  for (const [g, anyVisible] of groups) if (!anyVisible) hidden.add(g);
  let parts = state.parts;
  if (qualityApplies(fmt)) {
    const key = `${quality.linear}/${quality.angular}`;
    if (!state.hiRes || state.hiRes.file !== state.file || state.hiRes.key !== key) {
      const ac = new AbortController();
      const cancel = () => ac.abort();
      setBusy(`Meshing at ${quality.linear} mm / ${quality.angular}°…`, cancel);
      const fine = await remesh(state.file, quality, (msg) => setBusy(msg, cancel), ac.signal);
      window.__remeshCount = (window.__remeshCount || 0) + 1; // for tools/e2e-features.mjs
      let all = fine;
      if (brepMode() === 'mixed') { // keep the tessellated parts, replace the B-rep ones
        for (const p of fine) p.group += 1e6;
        all = [...state.parts.filter((p) => p.group < 1e6), ...fine];
      }
      state.hiRes = { file: state.file, key, parts: all };
    }
    parts = state.hiRes.parts;
  }
  const visible = parts.filter((p) => !hidden.has(p.group));
  return visible.length ? visible : parts;
}

function updateNote() {
  const notes = {
    original: 'Save or share the file as it is, without conversion.',
    png: 'Screenshot of the current view (PNG). Choose a format above to save the model instead.',
    step: 'Each triangle becomes a planar face (faceted B-rep). Closed mesh = solid, open mesh = surface. Colours are kept.',
    stl: 'The most widely supported format. No colours.',
    stla: 'Text STL: about 5 times larger than binary.',
    obj: 'One "o" object per part; colours as vertex colours.',
    ply: 'Binary, with vertex colours.',
    glb: 'Single-file glTF (metres, Y up) for the web, PowerPoint, Blender… Parts and colours are kept.',
    '3mf': 'For 3D printing slicers: millimetres, one object per part, colours.',
    usdz: 'For AR Quick Look on iPhone and iPad (real size, on the floor). Uses the current look and exploded view.',
  };
  const src = extOf(state.file && state.file.name);
  let note = notes[state.exportFmt] || '';
  if (state.exportFmt === 'step' && (src === 'step' || src === 'stp')) note += ' Note: the source file is already a STEP file.';
  const q = qualityApplies();
  $('#qualityRow').hidden = !q;
  if (q) {
    note += ` The model is meshed again at ${quality.linear} mm / ${quality.angular}° for this export (the view is not affected).` +
      ' Small values take longer and give much larger files.';
  } else if (state.exportFmt === 'step' && estimateSTEPBytes(state.parts) > STEP_WARN_BYTES) {
    note += ' This mesh is very dense: the STEP file will be very large.';
  }
  if (state.exportFmt !== 'original' && state.exportFmt !== 'usdz' && viewer.meshes.some((m) => !m.visible)) {
    note += ' Hidden parts are left out.';
  }
  $('#convNote').textContent = note;
  // the original file can be shared right away; a conversion needs a second tap (see top of file)
  const f = exportChoices().find(([k]) => k === state.exportFmt);
  $('#btnExport').textContent = state.exportFmt === 'original' || !f ? 'Save / Share' : 'Convert to ' + (SHORT[state.exportFmt] || [f[1].label])[0];
  showExt();
  // a result from another format is no longer what is selected
  if (state.pending && state.pending.fmt !== state.exportFmt) hideSave();
}

$('#btnExport').addEventListener('click', async () => {
  const parts = state.parts;
  if (!parts.length) { toast('Open a file first'); return; }
  const fmt = state.exportFmt;
  if (fmt === 'original') {
    const ext = extOf(state.file.name);
    shareBlob(state.file, baseName() + (ext ? '.' + ext : ''), state.file.type || 'application/octet-stream');
    return;
  }
  const f = exportChoices().find(([k]) => k === fmt)[1];
  hideSave();
  try {
    if (fmt === 'usdz') {
      setBusy('Converting to ' + f.label + '…');
      offerSave(await viewer.exportUSDZ(), baseName() + '.usdz', f.mime, 0, fmt);
      return;
    }
    const src = await exportSource(fmt); // may mesh again at the chosen quality (cancellable)
    if (fmt === 'step') {
      const est = estimateSTEPBytes(src);
      setBusy(null);
      if (est > STEP_WARN_BYTES && !confirm(
        `The STEP file will be about ${fmtBytes(est)} (${nf.format(countTriangles(src))} triangles).\n` +
        'A phone may run out of memory. Continue?')) return;
    }
    setBusy('Converting to ' + f.label + '…');
    const res = await exportParts(fmt, src, baseName());
    const blob = new Blob(res.chunks, { type: f.mime });
    offerSave(blob, baseName() + '.' + f.ext, f.mime, res.triangles, fmt);
  } catch (err) {
    if (err && err.name === 'AbortError') { toast('Cancelled', 'info'); return; }
    console.error(err);
    toast('Conversion failed: ' + (err.message || err));
  } finally {
    setBusy(null);
  }
});

function exportParts(format, parts, name) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      w.terminate();
      if (e.data.type === 'error') reject(new Error(e.data.message)); else resolve(e.data);
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Export worker error')); };
    const plain = parts.map((p) => ({
      name: p.name, positions: p.positions, indices: p.indices, color: p.color, vertexColors: p.vertexColors || null,
    }));
    w.postMessage({ format, parts: plain, name });
  });
}

// Result ready: the dialog footer swaps the Convert button for the file and its "Save / Share" button.
function offerSave(blob, name, mime, triangles, fmt = state.exportFmt) {
  // the dialog must describe what is ready: a screenshot ('png') selects no format tile
  state.exportFmt = fmt;
  if ($('#saveDialog').hidden) openDialog(); else fillFormats();
  const ext = extOf(name);
  state.pending = { blob, name, mime, fmt, ext };
  $('#saveName').textContent = name;
  $('#saveSize').textContent = fmtBytes(blob.size) + (triangles ? ' · ' + nf.format(triangles) + ' triangles' : '');
  $('#savebar').hidden = false;
  $('#btnExport').hidden = true;
  showExt();
  document.body.dataset.saveReady = '1';
}

function hideSave() {
  state.pending = null;
  $('#savebar').hidden = true;
  $('#btnExport').hidden = false;
  showExt();
  delete document.body.dataset.saveReady;
}

$('#btnSave').addEventListener('click', () => {
  const p = state.pending;
  if (p) shareBlob(p.blob, p.name, p.mime);
});

// iOS share sheet (Save to Files, AirDrop, Mail…) when available, otherwise a plain download.
// Must be called synchronously from a tap.
async function shareBlob(blob, name, mime) {
  const file = blob instanceof File && blob.name === name ? blob : new File([blob], name, { type: mime });
  window.__lastShare = name; // for tools/e2e.mjs
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('share failed, falling back to download', err);
    }
  }
  downloadBlob(file, name);
}

// Plain download (Downloads folder on Android and computers).
function downloadBlob(blob, name) {
  window.__lastDownload = name; // for tools/e2e.mjs
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------- view links
// The link carries only the file name and the camera: the file itself never leaves the device.
// It reopens the view if the receiver has the same file among the recent ones.

function viewLink() {
  const v = { f: state.file.name, ...viewer.getViewState() };
  return location.origin + location.pathname + '#view=' + encodeURIComponent(JSON.stringify(v));
}
window.__viewLink = () => viewLink(); // for tools/e2e.mjs

$('#btnViewLink').addEventListener('click', async () => {
  const url = viewLink();
  if (navigator.share) {
    try { await navigator.share({ url, title: state.file.name + ' – 3D Viewer' }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied. It opens this view for anyone who has ' + state.file.name + ' among the recent files.', 'info');
  } catch {
    prompt('Copy this link:', url);
  }
});

async function handleViewLink() {
  const m = /#view=(.+)$/.exec(location.hash);
  if (!m) return;
  let v;
  try { v = JSON.parse(decodeURIComponent(m[1])); } catch { return; }
  if (!v || !v.f) return;
  state.pendingView = v;
  const f = await getRecent(v.f);
  if (f) openFile(f);
  else toast(`This link shows a view of "${v.f}". Open that file to see it.`, 'info');
}

// ---------------------------------------------------------------- start

// ---------------------------------------------------------------- install

// Android / desktop Chrome & Edge: the browser offers installation through this event -> our own button.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('#btnInstall').hidden = !!HOST;
});
$('#btnInstall').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  $('#btnInstall').hidden = true;
});
window.addEventListener('appinstalled', () => { $('#btnInstall').hidden = true; });
// iPhone / iPad in Safari: no install event, show how to do it (not inside the installed app)
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
$('#iosHint').hidden = !(isIOS && !standalone) || !!HOST;

// iPhone installed app with a translucent status bar: some iOS versions give the page a height without the
// status bar (innerHeight = screen − status bar) but draw it from the very top of the screen, so everything
// anchored at the bottom sits too high by that amount and a gap is left below. Measure the real gap and
// move the bottom-anchored UI down by it (CSS --ios-shift). Anywhere else it stays 0.
function fixIOSViewport() {
  let shift = 0;
  if (isIOS && standalone) {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
    const safeTop = probe.getBoundingClientRect().height;
    probe.remove();
    const portrait = window.innerHeight >= window.innerWidth;
    const full = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    const gap = full - window.innerHeight;
    if (safeTop > 0 && gap > 0 && Math.abs(gap - safeTop) <= 6) shift = gap;
    window.__iosViewport = { safeTop, full, innerHeight: window.innerHeight, shift }; // diagnostics
  }
  document.documentElement.style.setProperty('--ios-shift', shift + 'px');
}
fixIOSViewport();
window.addEventListener('resize', () => requestAnimationFrame(fixIOSViewport));
window.addEventListener('orientationchange', () => setTimeout(fixIOSViewport, 300));

// ---------------------------------------------------------------- files shared from other apps (Android)
// The service worker parks the shared file in a cache and reopens the app with ?shared=1.

async function openSharedFile() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', location.pathname + location.hash);
  try {
    const c = await caches.open('3dviewer-inbox');
    const res = await c.match('inbox');
    if (!res) return;
    const name = decodeURIComponent(res.headers.get('X-File-Name') || 'shared-file');
    const file = new File([await res.blob()], name);
    await c.delete('inbox');
    openFile(file);
  } catch (err) {
    console.error(err);
    toast('Could not open the shared file');
  }
}

renderRecent();
openSharedFile();
handleViewLink();
window.addEventListener('hashchange', handleViewLink);

// service worker (HTTPS only)
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
// Updates are automatic: every deploy changes sw.js (version = commit id); the browser notices it when the
// app is opened or comes back to the foreground, installs the new files and the page switches over.
// The second pane leaves this to the main page.
if ('serviceWorker' in navigator && window.isSecureContext && !local && !HOST) {
  const hadController = !!navigator.serviceWorker.controller;
  const reg = navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  reg.catch((e) => console.warn('Service worker not registered', e));
  // an installed iPhone app can stay in memory for days: check again when it comes back to the foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reg.then((r) => r.update()).catch(() => {});
  });
  // A new version took over: reload right away if nothing is open, otherwise offer it (one tap).
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install: this page is already the current version
    if (document.body.dataset.state !== 'loaded' && !(paneApp() && paneApp().state.file)) { location.reload(); return; }
    toast('A new version of 3D Viewer is ready. Tap here to update.', 'info');
    $('.toast').onclick = () => location.reload();
    clearTimeout(toastTimer); // keep it until tapped
  });
}
const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || 'dev';
$('#appVer').textContent = 'Version ' + APP_VERSION;

window.__app = { state, viewer, openFile, openRecent, renderRecent, ownOverlay, closeOverlays }; // for the split view and tools/e2e*.mjs
