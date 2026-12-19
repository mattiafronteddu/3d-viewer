// UI logic. Saving goes through a second "Salva / Condividi" tap, because iOS only allows
// navigator.share() inside a fresh user gesture (not after an async conversion).
import { Viewer } from './viewer.js';
import { readFile, extOf } from './readers.js';
import { FORMATS, countTriangles, estimateSTEPBytes, fmtBytes } from './writers.js';

const STEP_WARN_BYTES = 300 * 1024 * 1024;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const viewer = new Viewer($('#viewport'));
const state = { parts: [], file: null, format: '', info: null, pending: null, exportFmt: 'step' };

// ---------------------------------------------------------------- open

const input = $('#fileInput');
// no `accept` attribute: iOS would grey out .step/.stp files otherwise
$('#btnOpen').addEventListener('click', () => input.click());
$('#btnOpenBig').addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  const f = input.files && input.files[0];
  input.value = '';
  if (f) openFile(f);
});

// drag & drop (desktop)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (f) openFile(f);
});

async function openFile(file) {
  closeSheet();
  hideSave();
  setBusy('Lettura file…');
  document.body.dataset.state = 'loading';
  const t0 = performance.now();
  try {
    const res = await readFile(file, (msg) => setBusy(msg));
    if (!res.parts.length || !countTriangles(res.parts)) throw new Error('Il file non contiene triangoli visualizzabili');
    setBusy('Preparazione vista…');
    await nextFrame();
    state.parts = res.parts;
    state.file = file;
    state.format = res.format;
    state.info = { ...res.info, totalMs: Math.round(performance.now() - t0) };
    viewer.setParts(res.parts);
    $('#optEdges').checked = viewer.showEdges;
    $('#fileTitle').textContent = file.name;
    $$('#bottombar button').forEach((b) => { b.disabled = false; });
    document.body.dataset.state = 'loaded';
    document.querySelectorAll('.toast').forEach((t) => t.remove()); // stale error from a previous file
    if (res.warning) toast('Attenzione: ' + res.warning);
    fillInfo();
    fillFormats();
  } catch (err) {
    console.error(err);
    document.body.dataset.state = state.parts.length ? 'loaded' : 'empty';
    document.body.dataset.error = String(err.message || err);
    toast('Errore: ' + (err.message || err));
  } finally {
    setBusy(null);
  }
}

// ---------------------------------------------------------------- busy / toast

function setBusy(msg) {
  $('#busy').hidden = !msg;
  if (msg) $('#busyMsg').textContent = msg;
}

let toastTimer;
function toast(msg) {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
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
  sheet.dataset.panel = panel;
  sheet.hidden = false;
  $$('#bottombar [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === panel));
  if (panel === 'convert') fillFormats();
}
function closeSheet() {
  sheet.hidden = true;
  $$('#bottombar [data-tab]').forEach((b) => b.classList.remove('on'));
}
$$('#bottombar [data-tab]').forEach((b) => b.addEventListener('click', () => openSheet(b.dataset.tab)));
$('#btnFit').addEventListener('click', () => viewer.fit());
// tapping the model closes the sheet
$('#viewport').addEventListener('pointerdown', () => { if (!sheet.hidden) closeSheet(); });

// ---------------------------------------------------------------- info

const nf = new Intl.NumberFormat('it-CH');
const fmtLen = (v) => (v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(3));

function fillInfo() {
  const i = state.info || {};
  const dims = viewer.dimensions();
  const rows = [
    ['File', state.file.name],
    ['Dimensione', fmtBytes(state.file.size)],
    ['Formato', state.format],
    ['Lettore', i.reader || '–'],
    ['Triangoli', nf.format(countTriangles(state.parts))],
    ['Parti', nf.format(state.parts.length)],
  ];
  if (i.products) rows.push(['Prodotti STEP', nf.format(i.products)]);
  if (i.instances) rows.push(['Istanze', nf.format(i.instances)]);
  if (dims) rows.push(['Ingombro', `${fmtLen(dims.x)} × ${fmtLen(dims.y)} × ${fmtLen(dims.z)}`]);
  rows.push(['Tempo di apertura', (state.info.totalMs / 1000).toFixed(1) + ' s']);
  const dl = $('#infoList');
  dl.innerHTML = '';
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  const list = $('#partList');
  list.innerHTML = '';
  const max = 1000;
  $('#partCount').textContent = '(' + nf.format(state.parts.length) + ')';
  state.parts.slice(0, max).forEach((p, idx) => {
    const li = document.createElement('li');
    const sw = document.createElement('span'); sw.className = 'sw';
    const c = p.color || [0.72, 0.74, 0.78];
    sw.style.background = `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.name || 'parte ' + (idx + 1);
    const tc = document.createElement('span'); tc.className = 'tc';
    tc.textContent = nf.format((p.indices ? p.indices.length : p.positions.length / 3) / 3) + ' tr.';
    li.append(sw, nm, tc);
    li.addEventListener('click', () => {
      const off = li.classList.toggle('off');
      viewer.setPartVisible(idx, !off);
    });
    list.appendChild(li);
  });
  if (state.parts.length > max) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = `… altre ${nf.format(state.parts.length - max)} parti`;
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------- view panel

$$('[data-view]').forEach((b) => b.addEventListener('click', () => viewer.setView(b.dataset.view)));
$('#optEdges').addEventListener('change', async (e) => {
  if (e.target.checked && viewer.triangles > 400000) { setBusy('Calcolo bordi…'); await nextFrame(); }
  viewer.setEdges(e.target.checked);
  setBusy(null);
});
$('#optWire').addEventListener('change', (e) => viewer.setWireframe(e.target.checked));
$('#optGrid').addEventListener('change', (e) => viewer.setGrid(e.target.checked));
$$('[data-up]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-up]').forEach((x) => x.classList.toggle('on', x === b));
  viewer.setUpAxis(b.dataset.up);
}));
$('#btnShot').addEventListener('click', async () => {
  const blob = await viewer.screenshot();
  offerSave(blob, baseName() + '.png', 'image/png');
});

// ---------------------------------------------------------------- convert panel

function baseName() {
  const n = state.file ? state.file.name : 'modello';
  return n.replace(/\.[^.]+$/, '') || 'modello';
}

const ratio = () => Number($('#simplify').value) || 1;
$('#simplify').addEventListener('change', () => fillFormats());

function fillFormats() {
  const box = $('#fmtList');
  box.innerHTML = '';
  const stepBytes = estimateSTEPBytes(state.parts) * ratio();
  for (const [key, f] of Object.entries(FORMATS)) {
    const lab = document.createElement('label');
    const r = document.createElement('input');
    r.type = 'radio'; r.name = 'fmt'; r.value = key; r.checked = key === state.exportFmt;
    r.addEventListener('change', () => { state.exportFmt = key; updateNote(); });
    const l = document.createElement('span'); l.className = 'lbl'; l.textContent = f.label;
    const est = document.createElement('span'); est.className = 'est';
    if (key === 'step') {
      est.textContent = '~' + fmtBytes(stepBytes);
      if (stepBytes > STEP_WARN_BYTES) est.classList.add('warn');
    }
    lab.append(r, l, est);
    box.appendChild(lab);
  }
  updateNote();
}

function updateNote() {
  const notes = {
    step: 'Ogni triangolo diventa una faccia piana (B-rep sfaccettato). Mesh chiusa = solido, aperta = superficie. Colori mantenuti.',
    stl: 'Il formato più compatibile. Senza colori.',
    stla: 'STL testuale: circa 5 volte più grande del binario.',
    obj: 'Una "o" per parte; colori come colori per vertice.',
    ply: 'Binario, con colori per vertice.',
  };
  const src = extOf(state.file && state.file.name);
  let note = notes[state.exportFmt] || '';
  if (state.exportFmt === 'step' && (src === 'step' || src === 'stp')) note += ' Nota: il file di partenza è già uno STEP.';
  const tris = countTriangles(state.parts);
  if (ratio() < 1) {
    note += ` Riduzione: circa ${nf.format(Math.round(tris * ratio()))} triangoli invece di ${nf.format(tris)}; ` +
      'vale solo per il file esportato, la vista non cambia.';
  } else if (state.exportFmt === 'step' && estimateSTEPBytes(state.parts) > STEP_WARN_BYTES) {
    note += ' File molto grande: conviene ridurre i triangoli.';
  }
  $('#convNote').textContent = note;
}

$('#btnExport').addEventListener('click', async () => {
  const parts = state.parts;
  if (!parts.length) { toast('Apri prima un file'); return; }
  const fmt = state.exportFmt;
  const r = ratio();
  if (fmt === 'step') {
    const est = estimateSTEPBytes(parts) * r;
    if (est > STEP_WARN_BYTES && !confirm(
      `Il file STEP sarà di circa ${fmtBytes(est)} (${nf.format(Math.round(countTriangles(parts) * r))} triangoli).\n` +
      'Su iPhone potrebbe esaurire la memoria. Puoi annullare e scegliere "Riduci triangoli".\nContinuare?')) return;
  }
  const f = FORMATS[fmt];
  hideSave();
  setBusy((r < 1 ? 'Semplificazione e conversione in ' : 'Conversione in ') + f.label + '…');
  try {
    const visible = parts.filter((_, i) => viewer.meshes[i] ? viewer.meshes[i].visible : true);
    const res = await exportParts(fmt, visible.length ? visible : parts, baseName(), r);
    const blob = new Blob(res.chunks, { type: f.mime });
    const suffix = r < 1 ? '_' + Math.round(r * 100) + 'pc' : '';
    offerSave(blob, baseName() + suffix + '.' + f.ext, f.mime, res.triangles);
  } catch (err) {
    console.error(err);
    toast('Conversione non riuscita: ' + (err.message || err));
  } finally {
    setBusy(null);
  }
});

function exportParts(format, parts, name, ratio = 1) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      if (e.data.type === 'progress') { setBusy(e.data.msg); return; }
      w.terminate();
      if (e.data.type === 'error') reject(new Error(e.data.message)); else resolve(e.data);
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Errore nel worker di esportazione')); };
    const plain = parts.map((p) => ({
      name: p.name, positions: p.positions, indices: p.indices, color: p.color, vertexColors: p.vertexColors || null,
    }));
    w.postMessage({ format, parts: plain, name, ratio });
  });
}

// ---------------------------------------------------------------- save / share

function offerSave(blob, name, mime, triangles) {
  state.pending = { blob, name, mime };
  $('#saveName').textContent = name;
  $('#saveSize').textContent = fmtBytes(blob.size) + (triangles ? ' · ' + nf.format(triangles) + ' triangoli' : '');
  $('#savebar').hidden = false;
  document.body.dataset.saveReady = '1';
  if (sheet.hidden) openSheet(sheet.dataset.panel || 'convert');
  requestAnimationFrame(() => $('#savebar').scrollIntoView({ behavior: 'smooth', block: 'end' }));
}

function hideSave() {
  state.pending = null;
  $('#savebar').hidden = true;
  delete document.body.dataset.saveReady;
}

$('#btnSave').addEventListener('click', async () => {
  const p = state.pending;
  if (!p) return;
  const file = new File([p.blob], p.name, { type: p.mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: p.name });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('share failed, falling back to download', err);
    }
  }
  const url = URL.createObjectURL(p.blob);
  const a = document.createElement('a');
  a.href = url; a.download = p.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});

// ---------------------------------------------------------------- service worker (HTTPS only)

const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if ('serviceWorker' in navigator && window.isSecureContext && !local) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW non registrato', e));
}

window.__app = { state, viewer, openFile }; // for tools/e2e.mjs
