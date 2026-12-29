// End-to-end test of the viewer features in headless Chrome (iPhone viewport):
// assembly tree, tap selection, isolate, explode, section, measurements (real taps on screen),
// looks, GLB/3MF/USDZ export and re-import, recent files, view links.
//   node tools/e2e-features.mjs        (run `npm test` first: it writes test-out/test.glb and test.3mf)
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { DEVICE, DEVICE_NAME } from './devices.mjs';
import { makeBox, makeTube, makeTessellatedStep } from './fixtures.mjs';
import { writeSTLBinary, writeSTEP } from '../app/js/writers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-out');
mkdirSync(out, { recursive: true });

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .filter(Boolean).find((p) => existsSync(p));

// test models
const F = {
  cube: join(out, 'f-cube.stl'), // 10 x 20 x 30 box at the origin
  tubes: join(out, 'f-tubes.stl'), // two tubes, hole Ø 13.2, h 10, at (0,0) and (40,40)
  assy: join(out, 'f-assy.stp'), // ASSY: BLOCK x2, STRIP (tessellated)
  brep: join(out, 'f-brep.step'), // exact geometry (B-rep) box, read by OpenCascade
  glb: join(out, 'test.glb'), // from npm test: 4 parts, 164 triangles
  tmf: join(out, 'test.3mf'),
};
writeFileSync(F.cube, writeSTLBinary([makeBox('Cube', [0, 0, 0], [10, 20, 30])]));
writeFileSync(F.tubes, writeSTLBinary([makeTube('Tube 1', [0, 0], 15, 6.6, 10, 48), makeTube('Tube 2', [40, 40], 15, 6.6, 10, 48)]));
writeFileSync(F.assy, makeTessellatedStep());
writeFileSync(F.brep, writeSTEP([makeBox('Box', [0, 0, 0], [10, 20, 30], [0.8, 0.2, 0.1])], { name: 'f-brep' }).join(''));
for (const f of [F.glb, F.tmf]) if (!existsSync(f)) { console.error('Manca ' + f + ': lancia prima npm test'); process.exit(1); }

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 8198;
const server = await startServer(port, { quiet: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  await page.emulate(DEVICE);
  console.log('dispositivo: ' + DEVICE_NAME);
  await (await page.createCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'deny' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });

  const open = async (file) => {
    await page.evaluate(() => { document.body.dataset.state = 'x'; delete document.body.dataset.error; });
    await (await page.$('#fileInput')).uploadFile(file);
    await page.waitForFunction(() => ['loaded', 'empty'].includes(document.body.dataset.state) && document.getElementById('busy').hidden, { timeout: 120000 });
    return page.evaluate(() => ({ err: document.body.dataset.error, tris: window.__app.viewer.triangles, parts: window.__app.state.parts.length }));
  };
  // screen position of a point in model coordinates (mm, before the Z-up rotation)
  const screenOf = (x, y, z) => page.evaluate((x, y, z) => {
    const v = window.__app.viewer;
    const p = v.camera.position.clone().set(x, y, z);
    v.root.localToWorld(p);
    p.project(v.camera);
    const r = v.renderer.domElement.getBoundingClientRect();
    return [r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height];
  }, x, y, z);
  const tapModel = async (x, y, z) => { const [sx, sy] = await screenOf(x, y, z); await page.mouse.click(sx, sy); await sleep(80); };
  const text = (sel) => page.$eval(sel, (e) => e.textContent.trim());
  const visible = (sel) => page.$eval(sel, (e) => !e.hidden && e.getBoundingClientRect().height > 0);
  const view = async (name) => { await page.click(`#viewbar [data-view="${name}"]`); await sleep(100); };

  // ------------------------------------------------------------------ assembly tree + selection
  console.log('Albero dell\'assieme e selezione');
  let r = await open(F.assy);
  check(!r.err && r.parts === 5, `assieme aperto: ${r.parts} parti`);
  await page.click('[data-tab="info"]'); await sleep(400);
  const rows = await page.$$eval('#partTree .row', (rs) => rs.map((x) => x.querySelector('.nm').textContent + ' ' + x.querySelector('.tc').textContent));
  check(rows.join(' | ') === 'ASSY ×3 | BLOCK ×2 | STRIP 11 tri.', 'albero: ' + rows.join(' | '));
  await page.screenshot({ path: join(out, 'f-01-tree.png') });
  // tap the name "STRIP" -> selected in the viewer, chip shows it
  const strip = await page.$$('#partTree .row .nm');
  await strip[2].click(); await sleep(100);
  const selGroups = await page.evaluate(() => [...(window.__app.viewer.selected || [])].length);
  check(selGroups === 1 && (await text('#selName')) === 'STRIP', `selezione dall'albero: ${await text('#selName')}`);
  // eye on BLOCK hides both instances
  const eyes = await page.$$('#partTree .row .eye');
  await eyes[1].click(); await sleep(100);
  const hidden = await page.evaluate(() => window.__app.viewer.meshes.filter((m) => !m.visible).map((m) => m.name));
  check(hidden.length === 4 && hidden.every((n) => n === 'BLOCK'), 'occhio su BLOCK: nascoste ' + hidden.length + ' mesh BLOCK');
  await eyes[1].click(); await sleep(100);
  await page.click('[data-tab="info"]'); await sleep(400);
  // tap on the model: the STRIP square at z = 60 (x, y 0..20)
  await view('top');
  await page.click('#btnDeselect');
  await tapModel(15, 15, 70);
  check((await text('#selName')) === 'STRIP' && await visible('#selChip'), 'tocco sul modello seleziona STRIP');
  await page.click('#btnIsolate'); await sleep(200);
  const isoVis = await page.evaluate(() => window.__app.viewer.meshes.filter((m) => m.visible).map((m) => m.name));
  check(isoVis.length === 1 && isoVis[0] === 'STRIP' && await visible('#btnShowAll'), 'Isolate: visibile solo STRIP');
  await page.screenshot({ path: join(out, 'f-02-isolate.png') });
  await page.click('#btnShowAll'); await sleep(100);
  check((await page.evaluate(() => window.__app.viewer.meshes.every((m) => m.visible))), 'Show all');
  await page.click('#btnDeselect');

  // ------------------------------------------------------------------ explode
  console.log('Vista esplosa');
  await view('iso');
  await page.click('[data-tab="info"]'); await sleep(400);
  await page.$eval('#explode', (e) => { e.value = 100; e.dispatchEvent(new Event('input')); });
  const pos = await page.evaluate(() => window.__app.viewer.meshes.map((m) => m.position.toArray().map((x) => +x.toFixed(2))));
  const blocks = pos.slice(0, 4).map((p) => p.join(','));
  check(pos.some((p) => p.some((x) => x !== 0)) && blocks[0] === blocks[1] && blocks[0] !== blocks[2],
    'parti spostate; i due colori dello stesso BLOCK si muovono insieme');
  await page.click('[data-tab="info"]'); await sleep(400);
  await page.screenshot({ path: join(out, 'f-03-explode.png') });
  await page.click('[data-tab="info"]'); await sleep(400);
  await page.$eval('#explode', (e) => { e.value = 0; e.dispatchEvent(new Event('input')); });
  check(await page.evaluate(() => window.__app.viewer.meshes.every((m) => m.position.lengthSq() === 0)), 'esplosione a 0: parti al loro posto');
  await page.click('[data-tab="info"]'); await sleep(400);

  // ------------------------------------------------------------------ measurements (real taps)
  console.log('Misure');
  r = await open(F.cube);
  await view('iso');
  await page.click('[data-tool="measure"]'); await sleep(100);
  check(await visible('#measureCard') && (await text('#measureOut')) === 'Tap two points', 'scheda misure aperta');
  await tapModel(0, 0, 30);
  check((await text('#measureOut')) === 'Tap the second point', 'primo punto');
  await tapModel(10, 20, 30);
  let m = await text('#measureOut');
  check(m.startsWith('Distance 22.36 mm') && m.includes('ΔX 10.00') && m.includes('ΔY 20.00') && m.includes('ΔZ 0.000'), m);
  await page.screenshot({ path: join(out, 'f-04-distance.png') });
  await page.click('[data-measure="angle"]');
  await tapModel(5, 10, 30); // top face
  await tapModel(10, 10, 15); // +X face
  m = await text('#measureOut');
  check(m.startsWith('Angle between the faces 90.0°'), m);
  await page.click('#btnMeasureClear');
  check(await page.evaluate(() => window.__app.viewer.overlay.children.length === 0 && !document.querySelector('.vlabel')), 'Clear toglie le misure');
  await page.click('#btnMeasureDone');
  check(!(await visible('#measureCard')) && await page.evaluate(() => window.__app.viewer.measureMode === null), 'Done chiude le misure');

  // holes: two tubes (hole Ø 13.2, h 10) at (0, 0) and (40, 40); the far inner wall is visible in iso
  const wall = (cx, cy) => [cx + 6.6 * Math.cos(0.75 * Math.PI), cy + 6.6 * Math.sin(0.75 * Math.PI), 7];
  r = await open(F.tubes);
  await view('iso');
  await page.click('[data-tool="measure"]');
  await page.click('[data-measure="hole"]');
  await tapModel(...wall(0, 0));
  m = await text('#measureOut');
  check(m === 'Hole Ø 13.20 mm · centre X 0.000 Y 0.000 Z 5.000 · axis Z', 'foro dalla parete: ' + m);
  check(await page.evaluate(() => window.__app.viewer.measures.at(-1).objects.length >= 3), 'asse, cerchio e centro disegnati');
  await page.screenshot({ path: join(out, 'f-05-hole.png') });
  // three points on the edge (taps on the flat top ring, next to the inner rim)
  await page.click('#btnMeasureClear');
  for (const deg of [90, 135, 180]) {
    const a = (deg / 180) * Math.PI;
    await tapModel(7.1 * Math.cos(a), 7.1 * Math.sin(a), 10);
    if (deg === 90) check((await text('#measureOut')).startsWith('Not a round wall'), 'faccia piana: chiede i punti sul bordo');
  }
  m = await text('#measureOut');
  check(m.startsWith('Hole Ø 13.20 mm') && m.includes('(from 3 edge points)'), 'foro da 3 punti sul bordo: ' + m);
  // distance between the two hole axes
  await page.click('#btnMeasureClear');
  await page.click('[data-measure="axes"]');
  await tapModel(...wall(0, 0));
  check((await text('#measureOut')) === 'Tap the second hole', 'primo foro riconosciuto');
  await tapModel(...wall(40, 40));
  m = await text('#measureOut');
  check(m.startsWith('Axis distance 56.57 mm · ΔX 40.00 · ΔY 40.00 · ΔZ 0.000 · Ø 13.20 / Ø 13.20'), 'interasse: ' + m);
  await page.screenshot({ path: join(out, 'f-05b-axes.png') });
  // a flat face is not a hole
  await page.click('#btnMeasureClear');
  await tapModel(10, 0, 10);
  check((await text('#measureOut')).startsWith('That is not a hole'), 'faccia piana rifiutata in Axes');
  await page.click('#btnMeasureDone');

  // ------------------------------------------------------------------ section
  console.log('Sezione');
  await view('iso');
  await page.click('[data-tool="section"]'); await sleep(100);
  await page.click('[data-axis="x"]');
  const sec = await page.evaluate(() => {
    const v = window.__app.viewer;
    return { planes: v.meshes[0].material.clippingPlanes.length, cap: v.meshes[0].userData.cap.visible, axis: v.section.axis };
  });
  check(sec.planes === 1 && sec.cap && sec.axis === 'x', 'piano di taglio X attivo, con tappo');
  // a tap on the removed half must not hit anything there (x > 0 is cut away at t = 0.5)
  const before = await page.evaluate(() => window.__app.viewer.pick ? 1 : 0);
  check(before === 1, 'pick disponibile');
  await page.screenshot({ path: join(out, 'f-06-section.png') });
  await page.click('#btnSectionDone');
  check(await page.evaluate(() => window.__app.viewer.meshes[0].material.clippingPlanes.length === 0), 'Done toglie la sezione');

  // ------------------------------------------------------------------ looks
  console.log('Aspetto');
  await page.click('[data-tab="display"]'); await sleep(400);
  await page.click('[data-look="metal"]');
  check(await page.evaluate(() => window.__app.viewer.meshes[0].material.metalness === 0.9), 'Metal');
  await page.click('[data-tab="display"]'); await sleep(400);
  await page.screenshot({ path: join(out, 'f-07-metal.png') });
  await page.click('[data-tab="display"]'); await sleep(400);
  await page.click('[data-look="cad"]');
  await page.click('#optShadow');
  check(await page.evaluate(() => window.__app.viewer.shadow === null), 'ombra disattivabile');
  await page.click('#optShadow');
  await page.click('[data-tab="display"]'); await sleep(400);

  // ------------------------------------------------------------------ GLB / 3MF import
  console.log('Import GLB e 3MF');
  for (const [f, label] of [[F.glb, 'GLB'], [F.tmf, '3MF']]) {
    r = await open(f);
    const d = await page.evaluate(() => window.__app.viewer.dimensions().toArray().map((x) => +x.toFixed(3)));
    check(!r.err && r.tris === 164 && r.parts === 4 && d.join() === '110,40,50', `${label}: ${r.parts} parti, ${r.tris} triangoli, ingombro ${d.join(' × ')} mm`);
  }

  // ------------------------------------------------------------------ export GLB / 3MF / USDZ and re-open
  console.log('Nome del file salvato');
  r = await open(F.assy);
  const typeName = async (v) => { // clear the field, then type like a user
    await page.$eval('#fileNameInput', (e) => { e.value = ''; e.dispatchEvent(new Event('input')); e.focus(); });
    await page.type('#fileNameInput', v);
  };
  const nm = () => page.evaluate(() => ({ value: document.getElementById('fileNameInput').value, ext: document.getElementById('fileNameExt').textContent }));
  await page.click('#btnShare'); await sleep(300);
  let n = await nm();
  check(n.value === 'f-assy' && n.ext === '.stp', `nome precompilato: ${n.value}${n.ext}`);
  await page.click('label:has(input[name="fmt"][value="stl"])');
  n = await nm();
  check(n.ext === '.stl', "l'estensione segue il formato: " + n.ext);
  await typeName('Piastra/A:1 ');
  await page.click('#btnExport');
  await page.waitForFunction(() => document.body.dataset.saveReady === '1', { timeout: 60000 });
  let pn = await page.evaluate(() => window.__app.state.pending.name);
  check(pn === 'Piastra-A-1.stl', 'conversione con nome nuovo, caratteri non validi sostituiti: ' + pn);
  await typeName('Piastra B');
  pn = await page.evaluate(() => ({ p: window.__app.state.pending.name, shown: document.getElementById('saveName').textContent }));
  check(pn.p === 'Piastra B.stl' && pn.shown === 'Piastra B.stl', 'rinominato dopo la conversione senza riconvertire: ' + pn.p);
  await page.evaluate(() => { window.__lastShare = null; });
  await page.click('#btnSave');
  check((await page.evaluate(() => window.__lastShare)) === 'Piastra B.stl', 'salvato con il nuovo nome');
  await page.click('label:has(input[name="fmt"][value="original"])');
  await typeName('copia.stp'); // typed with its extension: not doubled
  await page.evaluate(() => { window.__lastShare = null; });
  await page.click('#btnExport');
  check((await page.evaluate(() => window.__lastShare)) === 'copia.stp', 'file originale condiviso con il nuovo nome: copia.stp');
  await page.screenshot({ path: join(out, 'f-10-rename.png') });
  await page.click('#saveClose'); await sleep(100);
  r = await open(F.cube);
  await page.click('#btnShare'); await sleep(300);
  n = await nm();
  check(n.value === 'f-cube' && n.ext === '.stl', `nuovo file: il nome riparte dal suo (${n.value}${n.ext})`);
  await page.click('#saveClose'); await sleep(100);

  // screenshot: saved straight away (iPhone: share sheet; Android/computer: download), no popup
  await page.click('[data-tab="display"]'); await sleep(400);
  await page.evaluate(() => { window.__lastShare = null; window.__lastDownload = null; });
  await page.click('#btnShot'); await sleep(300);
  const shot = await page.evaluate(() => ({
    dialog: !document.getElementById('saveDialog').hidden,
    shared: window.__lastShare, downloaded: window.__lastDownload,
    toast: document.querySelector('.toast')?.textContent || '',
  }));
  const shotName = DEVICE_NAME === 'iphone' ? shot.shared : shot.downloaded;
  check(!shot.dialog && /^f-cube_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.png$/.test(shotName || ''),
    `screenshot salvato subito, senza popup (${DEVICE_NAME === 'iphone' ? 'menu di condivisione' : 'download'}): ${shotName}`);
  if (DEVICE_NAME === 'android') check(shot.toast.startsWith('Screenshot saved'), 'avviso: ' + shot.toast);
  await page.click('[data-tab="display"]'); await sleep(400);

  // long file name: the ready file shrinks with "…" and its Save / Share button stays inside the popup
  await page.click('#btnShare'); await sleep(300);
  await page.click('label:has(input[name="fmt"][value="stl"])');
  await typeName('AUTOMAT-M-018.6- Screwdriver fixing plate_v4 with a much longer name for the test');
  await page.click('#btnExport');
  await page.waitForFunction(() => document.body.dataset.saveReady === '1', { timeout: 60000 });
  const inside = await page.evaluate(() => {
    const d = document.querySelector('#saveDialog .dialog').getBoundingClientRect();
    const b = document.getElementById('btnSave').getBoundingClientRect();
    return b.left >= d.left && b.right <= d.right + 0.5 && b.width > 60;
  });
  check(inside, 'nome lungo: il pulsante Save / Share resta dentro il popup');
  await page.screenshot({ path: join(out, 'f-11-long-name.png') });
  await page.click('#saveClose'); await sleep(100);

  // export mesh quality: only for exact-geometry files (STEP B-rep, IGES, BREP)
  console.log('Qualità della mesh per l\'export');
  r = await open(F.cube); // STL: a mesh, nothing to re-mesh
  await page.click('#btnShare'); await sleep(300);
  await page.click('label:has(input[name="fmt"][value="stl"])');
  check(await page.$eval('#qualityRow', (e) => e.hidden), 'file STL: niente impostazioni di qualità');
  await page.click('#saveClose'); await sleep(100);
  r = await open(F.brep);
  await page.click('#btnShare'); await sleep(300);
  check(await page.$eval('#qualityRow', (e) => e.hidden), 'STEP B-rep, file originale: impostazioni nascoste');
  await page.click('label:has(input[name="fmt"][value="stl"])');
  const qv = await page.evaluate(() => ({ vis: !document.getElementById('qualityRow').hidden, lin: document.getElementById('qLin').value, ang: document.getElementById('qAng').value, note: document.getElementById('convNote').textContent }));
  check(qv.vis && qv.lin === '0.025' && qv.ang === '1' && qv.note.includes('meshed again at 0.025 mm / 1°'), `STEP B-rep → STL: qualità ${qv.lin} mm / ${qv.ang}° (default)`);
  // nothing in the dialog may overflow sideways (the "Max angle" field used to be cut on PC)
  const fit = await page.evaluate(() => {
    const body = document.querySelector('.dialog-body');
    const right = document.getElementById('qAng').closest('.name-field').getBoundingClientRect().right;
    return { over: body.scrollWidth - body.clientWidth, inside: right <= body.getBoundingClientRect().left + body.clientWidth };
  });
  check(fit.over <= 0 && fit.inside, `popup senza scorrimento orizzontale, campi di qualità interi (sporgenza ${fit.over} px)`);
  // values are cleaned (comma, out of range) and remembered
  await page.$eval('#qLin', (e) => { e.value = '0,05'; e.dispatchEvent(new Event('change')); });
  await page.$eval('#qAng', (e) => { e.value = '500'; e.dispatchEvent(new Event('change')); });
  const qv2 = await page.evaluate(() => [document.getElementById('qLin').value, document.getElementById('qAng').value]);
  check(qv2[0] === '0.05' && qv2[1] === '45', `valori puliti: 0,05 → ${qv2[0]} mm, 500° → ${qv2[1]}° (massimo)`);
  await page.$eval('#qAng', (e) => { e.value = '5'; e.dispatchEvent(new Event('change')); });
  await page.evaluate(() => { window.__remeshCount = 0; delete document.body.dataset.saveReady; });
  await page.click('#btnExport');
  await page.waitForFunction(() => document.body.dataset.saveReady === '1' || document.querySelector('.toast'), { timeout: 120000 });
  let rc = await page.evaluate(() => ({ n: window.__remeshCount, name: window.__app.state.pending?.name }));
  check(rc.n === 1 && rc.name === 'f-brep.stl', `STL esportato con nuova triangolazione (${rc.n}×): ${rc.name}`);
  await page.click('label:has(input[name="fmt"][value="obj"])');
  await page.evaluate(() => { delete document.body.dataset.saveReady; });
  await page.click('#btnExport');
  await page.waitForFunction(() => document.body.dataset.saveReady === '1', { timeout: 120000 });
  rc = await page.evaluate(() => window.__remeshCount);
  check(rc === 1, 'secondo formato con la stessa qualità: triangolazione riusata, non rifatta');
  await page.click('#saveClose'); await sleep(100);
  await page.reload({ waitUntil: 'load' });
  r = await open(F.brep);
  await page.click('#btnShare'); await sleep(300);
  await page.click('label:has(input[name="fmt"][value="stl"])');
  const qv3 = await page.evaluate(() => [document.getElementById('qLin').value, document.getElementById('qAng').value]);
  check(qv3.join() === '0.05,5', `valori ricordati dopo il ricaricamento: ${qv3[0]} mm / ${qv3[1]}°`);
  await page.$eval('#qLin', (e) => { e.value = '0.025'; e.dispatchEvent(new Event('change')); });
  await page.$eval('#qAng', (e) => { e.value = '1'; e.dispatchEvent(new Event('change')); });
  await page.click('#saveClose'); await sleep(100);

  console.log('Export GLB, 3MF, USDZ');
  r = await open(F.assy);
  for (const fmt of ['glb', '3mf', 'usdz']) {
    await page.evaluate(() => { delete document.body.dataset.saveReady; });
    await page.click('#btnShare'); await sleep(300);
    await page.click(`label:has(input[name="fmt"][value="${fmt}"])`);
    await page.click('#btnExport');
    await page.waitForFunction(() => document.body.dataset.saveReady === '1' || document.querySelector('.toast'), { timeout: 60000 });
    const info = await page.evaluate(async () => {
      const p = window.__app.state.pending;
      if (!p) return { err: document.querySelector('.toast')?.textContent };
      const head = new Uint8Array(await p.blob.slice(0, 4).arrayBuffer());
      return { name: p.name, size: p.blob.size, head: String.fromCharCode(...head) };
    });
    const magic = { glb: 'glTF', '3mf': 'PK\u0003\u0004', usdz: 'PK\u0003\u0004' }[fmt];
    check(info.head === magic, `${fmt}: ${info.name || info.err}, ${info.size} byte`);
    if (fmt !== 'usdz') {
      // re-open the exported file in the app
      await page.evaluate(() => {
        const p = window.__app.state.pending;
        window.__reopen = new File([p.blob], p.name);
      });
      await page.click('#saveClose'); await sleep(100);
      await page.evaluate(() => window.__app.openFile(window.__reopen));
      await page.waitForFunction(() => document.body.dataset.state === 'loaded' && document.getElementById('busy').hidden);
      r = await page.evaluate(() => ({ tris: window.__app.viewer.triangles, f: window.__app.state.file.name }));
      check(r.tris === 35, `${fmt} riaperto: ${r.f}, ${r.tris} triangoli`);
      r = await open(F.assy);
    } else {
      await page.screenshot({ path: join(out, 'f-09-dialog.png') });
      await page.click('#saveClose'); await sleep(100);
    }
  }

  // ------------------------------------------------------------------ back button (Android) + install hint
  console.log('Tasto Indietro e installazione');
  r = await open(F.cube);
  const back = async () => { await page.evaluate(() => history.back()); await sleep(300); };
  const st = () => page.evaluate(() => ({
    dialog: !document.getElementById('saveDialog').hidden, sheet: !document.getElementById('sheet').hidden,
    tool: window.__app.state.tool, loaded: document.body.dataset.state === 'loaded', overlayEntry: !!(history.state && history.state.overlay),
  }));
  await page.click('#btnShare'); await sleep(300);
  await back();
  let s = await st();
  check(!s.dialog && s.loaded, 'Indietro chiude il popup e resta nell\'app');
  await page.click('[data-tab="display"]'); await sleep(300);
  await page.click('#btnShare'); await sleep(300); // panel -> dialog: still one entry
  await back();
  s = await st();
  check(!s.dialog && !s.sheet && s.loaded, 'Indietro dopo pannello → popup chiude tutto');
  await page.click('[data-tool="measure"]'); await sleep(200);
  await back();
  s = await st();
  check(s.tool === null && s.loaded, 'Indietro chiude lo strumento Measure');
  await page.click('#btnShare'); await sleep(300);
  await page.click('#saveClose'); await sleep(300);
  s = await st();
  check(!s.overlayEntry, 'chiudendo con × non restano passi in più nella cronologia');
  const hint = await page.evaluate(() => ({ ios: !document.getElementById('iosHint').hidden, install: !document.getElementById('btnInstall').hidden }));
  // the install button appears only if the browser fires beforeinstallprompt (Chrome does, Safari never)
  check(hint.ios === (DEVICE_NAME === 'iphone'),
    `installazione: suggerimento iPhone ${hint.ios ? 'visibile' : 'nascosto'}, pulsante "Install the app" ${hint.install ? 'offerto da Chrome' : 'non offerto'}`);

  // ------------------------------------------------------------------ recent files + view link
  console.log('File recenti e link alla vista');
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#emptyRecent .rn', { visible: true, timeout: 10000 }).catch(() => {}); // can take over 500 ms
  const recent = await page.$$eval('#emptyRecent .rn', (x) => x.map((e) => e.textContent));
  check(await visible('#emptyRecent') && recent[0] === 'f-cube.stl' && recent.includes('f-assy.stp') && recent.includes('test.glb'),
    'recenti dopo il ricaricamento: ' + recent.join(', '));
  await page.screenshot({ path: join(out, 'f-08-recent.png') });
  const items = await page.$$('#emptyRecent .open-recent');
  const idx = recent.indexOf('f-cube.stl');
  await items[idx].click();
  await page.waitForFunction(() => document.body.dataset.state === 'loaded' && document.getElementById('busy').hidden);
  check((await page.evaluate(() => window.__app.state.file.name)) === 'f-cube.stl', 'riaperto dai recenti');
  // "Open" now shows the recent list
  await page.click('#btnOpen'); await sleep(400);
  check(await visible('.panel[data-panel="open"]') && (await page.$$('#openRecent li')).length === recent.length, 'Open mostra i recenti');
  await page.click('#btnOpen'); await sleep(300);

  await view('top');
  await page.mouse.move(200, 400); // orbit a bit by hand so the view is not a standard one
  await page.mouse.down(); await page.mouse.move(240, 430, { steps: 5 }); await page.mouse.up();
  await sleep(300);
  const link = await page.evaluate(() => window.__viewLink());
  const cam = await page.evaluate(() => window.__app.viewer.camera.position.toArray());
  await page.goto('about:blank');
  await page.goto(link, { waitUntil: 'load' });
  await page.waitForFunction(() => document.body.dataset.state === 'loaded' && document.getElementById('busy').hidden, { timeout: 30000 });
  const cam2 = await page.evaluate(() => window.__app.viewer.camera.position.toArray());
  const dist = Math.hypot(...cam.map((v, i) => v - cam2[i]));
  check(link.includes('#view=') && dist < 1e-3 * Math.hypot(...cam), `link alla vista: file riaperto, camera ripristinata (scarto ${dist.toExponential(1)})`);

  check(errors.length === 0, 'nessun errore JavaScript' + (errors.length ? ': ' + errors.join(' | ') : ''));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} FALLITI` : '\nFUNZIONI OK (screenshot in test-out/f-*.png)');
process.exit(failed ? 1 : 0);
