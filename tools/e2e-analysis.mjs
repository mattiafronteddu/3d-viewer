// End-to-end test of the analysis features in headless Chrome (iPhone viewport):
// orthographic camera, X-ray, colour by part, mass properties, mesh check & repair, notes (kept after a
// reload), screenshot with labels, section aligned with a hole, BVH picking on a big mesh.
//   node tools/e2e-analysis.mjs [--android]
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { DEVICE, DEVICE_NAME } from './devices.mjs';
import { makeBox, makeTube } from './fixtures.mjs';
import { writeSTLBinary, writeOBJ } from '../app/js/writers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-out');
mkdirSync(out, { recursive: true });

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .filter(Boolean).find((p) => existsSync(p));

// test models
const F = {
  cube: join(out, 'a-cube.stl'), // 10 x 20 x 30 box at the origin
  tubes: join(out, 'a-tubes.obj'), // two parts: tubes, hole Ø 13.2, h 10, at (0,0) and (40,40)
  broken: join(out, 'a-broken.stl'), // the box without its top face, one triangle flipped, one duplicated
  big: join(out, 'a-big.stl'), // a tube with 400 000 triangles
};
writeFileSync(F.cube, writeSTLBinary([makeBox('Cube', [0, 0, 0], [10, 20, 30])]));
writeFileSync(F.tubes, writeOBJ([makeTube('Tube 1', [0, 0], 15, 6.6, 10, 48), makeTube('Tube 2', [40, 40], 15, 6.6, 10, 48)]).join(''));
{
  const b = makeBox('Broken', [0, 0, 0], [10, 20, 30]);
  const I = [...b.indices];
  I.splice(6, 6); // +z face gone (quads: -z, +z, ...; two triangles each)
  [I[0], I[1]] = [I[1], I[0]]; // a triangle of the -z face flipped
  I.push(I[6], I[7], I[8]); // a duplicate
  writeFileSync(F.broken, writeSTLBinary([{ ...b, indices: new Uint32Array(I) }]));
}
writeFileSync(F.big, writeSTLBinary([makeTube('Big', [0, 0], 30, 20, 40, 50000)]));

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 8197;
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
  const tab = async (name) => { await page.click(`[data-tab="${name}"]`); await sleep(400); };
  const closeSheet = () => page.evaluate(() => { const s = document.getElementById('sheet'); if (!s.hidden) document.querySelector('[data-tab].on')?.click(); });
  const massRows = () => page.$$eval('#massList dt', (dts) => Object.fromEntries(dts.map((dt) => [dt.textContent, dt.nextElementSibling?.textContent])));
  const waitMass = () => page.waitForFunction(() => document.querySelectorAll('#massList dt').length > 0, { timeout: 30000 });

  // ------------------------------------------------------------------ display
  console.log('Vista ortogonale, raggi X, colori per parte');
  let r = await open(F.cube);
  check(!r.err && r.tris === 12, 'cubo aperto');
  await tab('display');
  await page.click('[data-proj="ortho"]'); await sleep(150);
  const ortho = await page.evaluate(() => { const v = window.__app.viewer; return { o: !!v.camera.isOrthographicCamera, h: v.camera.top - v.camera.bottom }; });
  check(ortho.o && ortho.h > 0, `vista ortogonale attiva (altezza inquadrata ${ortho.h.toFixed(1)} mm)`);
  await closeSheet(); await sleep(300);
  await view('front');
  await page.screenshot({ path: join(out, 'a-01-ortho.png') });
  // the cube fits on screen in ortho too: its corners project inside the viewport
  const corners = await page.evaluate(() => {
    const v = window.__app.viewer, b = v.box(), r = v.renderer.domElement.getBoundingClientRect();
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const p = b.min.clone().set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(v.camera);
      pts.push(Math.abs(p.x) <= 1.001 && Math.abs(p.y) <= 1.001);
    }
    return pts.every(Boolean) && r.width > 0;
  });
  check(corners, 'Fit in ortogonale: tutto il modello nell\'inquadratura');
  await tab('display');
  await page.click('[data-proj="persp"]'); await sleep(150);
  check(await page.evaluate(() => !!window.__app.viewer.camera.isPerspectiveCamera), 'di nuovo in prospettiva');
  await page.$eval('#optXray', (e) => e.click()); await sleep(100);
  const xr = await page.evaluate(() => { const m = window.__app.viewer.meshes[0].material; return { t: m.transparent, o: m.opacity }; });
  check(xr.t && xr.o < 0.5, `raggi X: trasparente (opacità ${xr.o})`);
  await closeSheet(); await sleep(300);
  await page.screenshot({ path: join(out, 'a-02-xray.png') });
  await tab('display');
  await page.$eval('#optXray', (e) => e.click()); await sleep(100);
  check(await page.evaluate(() => !window.__app.viewer.meshes[0].material.transparent), 'raggi X spenti');

  r = await open(F.tubes);
  await tab('display');
  await page.$eval('#optPartColors', (e) => e.click()); await sleep(100);
  const cols = await page.evaluate(() => window.__app.viewer.meshes.map((m) => m.material.color.getHexString()));
  check(cols.length === 2 && cols[0] !== cols[1], 'colori per parte: ' + cols.join(', '));
  await closeSheet(); await sleep(300);
  await page.screenshot({ path: join(out, 'a-03-partcolors.png') });
  await tab('display');
  await page.$eval('#optPartColors', (e) => e.click()); await sleep(100);
  await closeSheet(); await sleep(300);

  // ------------------------------------------------------------------ mass properties
  console.log('Proprietà di massa');
  r = await open(F.cube);
  await page.evaluate(() => localStorage.removeItem('3dv-material'));
  await tab('info');
  await page.select('#material', 'steel');
  await waitMass();
  let mr = await massRows();
  check(mr['Volume'] === '6 cm³' && mr['Surface'] === '22 cm²', `volume ${mr['Volume']}, superficie ${mr['Surface']}`);
  check(mr['Part mass'] === '47.1 g', `massa in acciaio (7.85 g/cm³): ${mr['Part mass']}`);
  check(mr['Centre of mass'] === '5 · 10 · 15 mm', `baricentro ${mr['Centre of mass']}`);
  await page.$eval('#massBox', (e) => e.scrollIntoView());
  await page.screenshot({ path: join(out, 'a-04-mass.png') });
  await page.select('#material', 'aluminium'); await sleep(100);
  mr = await massRows();
  check(mr['Part mass'] === '16.2 g', `alluminio (2.70 g/cm³): ${mr['Part mass']}`);
  await page.select('#material', 'custom'); await sleep(50);
  await page.$eval('#density', (e) => { e.value = '1,5'; e.dispatchEvent(new Event('change')); });
  mr = await massRows();
  check(mr['Part mass'] === '9 g', `densità a mano 1,5 g/cm³: ${mr['Part mass']}`);
  await page.$eval('#optCoG', (e) => e.click()); await sleep(100);
  check(await page.evaluate(() => !!document.querySelector('.vmarker')), 'baricentro mostrato sul modello');
  await closeSheet(); await sleep(300);
  await page.screenshot({ path: join(out, 'a-04-cog.png') });
  await tab('info');
  await page.$eval('#optCoG', (e) => e.click()); await sleep(50);
  check(await page.evaluate(() => !document.querySelector('.vmarker')), 'baricentro nascosto');
  // two parts: total and the selected one
  r = await open(F.tubes);
  await tab('info');
  await waitMass();
  mr = await massRows();
  check(mr['Total mass'] === '17.1 g', `due tubi, totale ${mr['Total mass']} (densità 1,5)`);
  await page.select('#material', 'steel'); await sleep(50);
  await closeSheet(); await sleep(300);

  // ------------------------------------------------------------------ check & repair
  console.log('Controllo e riparazione della mesh');
  r = await open(F.broken);
  check(!r.err && r.tris === 11, `mesh rovinata aperta: ${r.tris} triangoli`);
  await tab('info');
  await page.$eval('#checkBox', (e) => { e.open = true; });
  await page.click('#btnCheck');
  await page.waitForFunction(() => document.getElementById('busy').hidden && document.querySelector('#checkResult p'), { timeout: 30000 });
  let cr = await text('#checkResult');
  check(cr.startsWith('1 of 1 part has problems') && cr.includes('1 hole') && cr.includes('1 duplicate triangle'), 'difetti trovati: ' + cr.replace(/\s+/g, ' '));
  check(await visible('#repairOpts'), 'opzioni di riparazione mostrate');
  await page.$eval('#checkBox', (e) => e.scrollIntoView());
  await page.screenshot({ path: join(out, 'a-05-panel.png') });
  check(await page.evaluate(() => !!window.__app.viewer.problemLines), 'bordi del buco evidenziati in rosso');
  await closeSheet(); await sleep(300);
  await page.screenshot({ path: join(out, 'a-05-problems.png') });
  await tab('info');
  mr = await massRows();
  check(mr['Volume'] === '–', 'volume non calcolato su un solido aperto');
  await page.click('#btnRepair');
  await page.waitForFunction(() => document.getElementById('busy').hidden && document.querySelector('#checkResult p.fixed'), { timeout: 30000 });
  cr = await text('#checkResult');
  check(cr.includes('1 hole filled') && cr.includes('All 1 part is a closed, clean solid'), 'riparata: ' + cr.replace(/\s+/g, ' '));
  check(!(await visible('#repairOpts')) && await page.evaluate(() => !window.__app.viewer.problemLines), 'niente più da riparare, bordi rossi spariti');
  await page.waitForFunction(() => [...document.querySelectorAll('#massList dd')].some((d) => d.textContent.endsWith('cm³')), { timeout: 30000 });
  mr = await massRows();
  check(mr['Volume'] === '6 cm³', 'volume dopo la riparazione: ' + mr['Volume']);
  check(await page.evaluate(() => window.__app.viewer.triangles === 12), 'mesh riparata nel visualizzatore: 12 triangoli');
  await closeSheet(); await sleep(300);

  // ------------------------------------------------------------------ notes
  console.log('Note sul modello');
  r = await open(F.cube);
  await view('iso');
  await page.click('[data-tool="notes"]'); await sleep(100);
  check(await visible('#notesCard') && (await text('#notesHint')).startsWith('Tap the model'), 'scheda note aperta');
  await tapModel(5, 10, 30);
  check(await visible('#noteEdit'), 'tocco sul modello: campo di testo aperto');
  await page.type('#noteText', 'Check thread M6');
  await page.keyboard.press('Enter'); await sleep(100);
  await tapModel(10, 10, 15);
  await page.type('#noteText', 'Chamfer');
  await page.click('#btnNoteSave'); await sleep(100);
  let pins = await page.$$eval('.vnote', (es) => es.map((e) => e.textContent));
  check(pins.join(' | ') === '1 Check thread M6 | 2 Chamfer', 'due note: ' + pins.join(' | '));
  check((await page.$$('#noteList li')).length === 2, 'elenco delle note');
  await page.screenshot({ path: join(out, 'a-06-notes.png') });
  // screenshot with labels: the note pins are drawn into the PNG
  const shotPixels = () => page.evaluate(async () => {
    const blob = window.__app.viewer.screenshotNow();
    const img = await createImageBitmap(blob);
    const c = new OffscreenCanvas(img.width, img.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    let white = 0, blue = 0, orange = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) white++;
      if (Math.abs(d[i] - 31) < 6 && Math.abs(d[i + 1] - 111) < 6 && Math.abs(d[i + 2] - 235) < 6) blue++;
      if (Math.abs(d[i] - 255) < 4 && Math.abs(d[i + 1] - 176) < 6 && Math.abs(d[i + 2] - 32) < 8) orange++;
    }
    return { white, blue, orange };
  });
  const px = await shotPixels();
  check(px.white > 500 && px.blue > 100, `screenshot con le note disegnate (${px.white} px bianchi, ${px.blue} px numeri blu)`);
  // a note survives a reload (kept on this device for this file)
  await page.click('#btnNotesDone');
  await page.goto('about:blank');
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });
  r = await open(F.cube);
  pins = await page.$$eval('.vnote', (es) => es.map((e) => e.textContent));
  check(pins.length === 2 && pins[0] === '1 Check thread M6', 'note ritrovate dopo il ricaricamento: ' + pins.join(' | '));
  await page.click('[data-tool="notes"]'); await sleep(100);
  await page.click('#noteList li button'); await sleep(100);
  pins = await page.$$eval('.vnote', (es) => es.map((e) => e.textContent));
  check(pins.join(' | ') === '1 Chamfer', 'nota cancellata, numerazione rifatta, nessun segnaposto rimasto: ' + pins.join(' | '));
  await page.click('#btnNotesClear'); await sleep(100);
  check((await page.$$('.vnote')).length === 0, 'Delete all');
  await page.click('#btnNotesDone');
  r = await open(F.tubes);
  check((await page.$$('.vnote')).length === 0, 'altro file: nessuna nota');

  // screenshot with a measurement label (orange)
  await view('iso');
  await page.click('[data-tool="measure"]');
  await page.click('[data-measure="distance"]');
  await tapModel(10.8, 0, 10);
  await tapModel(50.8, 40, 10);
  const px2 = await shotPixels();
  check(px2.orange > 300, `screenshot con la quota disegnata (${px2.orange} px arancioni)`);
  await page.click('#btnMeasureClear');
  await page.click('#btnMeasureDone');

  // ------------------------------------------------------------------ section aligned with a hole
  console.log('Sezione allineata a un foro');
  const wall = (cx, cy) => [cx + 6.6 * Math.cos(0.75 * Math.PI), cy + 6.6 * Math.sin(0.75 * Math.PI), 7];
  await view('iso');
  await page.click('[data-tool="section"]'); await sleep(100);
  await page.click('[data-axis="hole"]'); await sleep(100);
  check(await visible('#holeRow') && (await text('#holeInfo')).startsWith('Tap the inside wall'), 'chiede di toccare un foro');
  check(await page.evaluate(() => window.__app.viewer.meshes[0].material.clippingPlanes.length === 0), 'nessun taglio prima di scegliere il foro');
  await tapModel(10.8, 0, 10); // top face of the tube: not a hole
  check((await text('#holeInfo')).startsWith('That is not a round hole'), 'faccia piana rifiutata');
  await tapModel(...wall(0, 0));
  const planeOf = () => page.evaluate(() => {
    const v = window.__app.viewer, s = v.section;
    const { lo, hi } = v.extentAlong(s.normal);
    return { axis: s.axis, n: s.normal.toArray(), d: lo + (hi - lo) * s.t, planes: v.meshes[0].material.clippingPlanes.length };
  });
  let pl = await planeOf();
  check(pl.axis === 'custom' && pl.planes === 1 && Math.abs(pl.n[2]) < 1e-6 && Math.abs(pl.d) < 1e-3,
    `piano lungo l'asse del foro: normale (${pl.n.map((x) => x.toFixed(3))}), passa per l'asse (scarto ${pl.d.toExponential(1)})`);
  check((await text('#holeInfo')).startsWith('Hole Ø 13.20 mm'), await text('#holeInfo'));
  await page.screenshot({ path: join(out, 'a-07-hole-section.png') });
  await page.click('[data-holeplane="across"]'); await sleep(100);
  pl = await planeOf();
  check(Math.abs(Math.abs(pl.n[2]) - 1) < 1e-6 && Math.abs(Math.abs(pl.d) - 5) < 1e-3, `piano trasversale all'asse, a metà foro (z = ${Math.abs(pl.d).toFixed(3)})`);
  await page.screenshot({ path: join(out, 'a-08-hole-across.png') });
  await page.click('#btnSectionFlip'); await sleep(50);
  pl = await planeOf();
  check(Math.abs(Math.abs(pl.d) - 5) < 1e-3 && await page.evaluate(() => window.__app.viewer.section.flip), 'Flip tiene l\'altra metà, stesso piano');
  await page.click('[data-axis="z"]'); await sleep(50);
  check(!(await visible('#holeRow')) && (await planeOf()).axis === 'z', 'di nuovo piano Z');
  await page.click('#btnSectionDone');

  // ------------------------------------------------------------------ BVH on a big mesh
  console.log('Modello grande (BVH)');
  r = await open(F.big);
  check(r.tris === 400000, `tubo da ${r.tris} triangoli`);
  await page.waitForFunction(() => window.__app.viewer.meshes.every((m) => m.geometry.boundsTree), { timeout: 30000 });
  check(true, 'indice BVH costruito in background');
  await view('front');
  const t = await page.evaluate(() => {
    const v = window.__app.viewer, r = v.renderer.domElement.getBoundingClientRect();
    const t0 = performance.now();
    let hits = 0;
    for (let i = 0; i < 50; i++) if (v.pick(r.left + r.width * (0.3 + i / 125), r.top + r.height / 2)) hits++;
    return { ms: (performance.now() - t0) / 50, hits };
  });
  check(t.hits > 40 && t.ms < 20, `tocco sul modello: ${t.ms.toFixed(2)} ms ciascuno (${t.hits}/50 colpiti)`);

  check(errors.length === 0, 'nessun errore JavaScript' + (errors.length ? ': ' + errors.join(' | ') : ''));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} FALLITI` : '\nANALISI OK (screenshot in test-out/a-*.png)');
process.exit(failed ? 1 : 0);
