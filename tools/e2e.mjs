// End-to-end test in headless Chrome with an iPhone viewport.
//   node tools/e2e.mjs [file...]
// Without arguments it generates test files (STL, OBJ, PLY, STEP B-rep, STEP tessellated) in test-out/.
// For each file: open, wait for the model, screenshot to test-out/e2e-<name>.png, then a STEP export.
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { makeBox, makeGridSurface, makeTessellatedStep } from './fixtures.mjs';
import { writeSTLBinary, writeOBJ, writePLY, writeSTEP } from '../app/js/writers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-out');
mkdirSync(out, { recursive: true });

function findChrome() {
  const c = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const f = c.find((p) => existsSync(p));
  if (!f) throw new Error('Chrome/Edge non trovato: imposta CHROME_PATH');
  return f;
}

function makeFiles() {
  const parts = [
    makeBox('Cubo', [0, 0, 0], [10, 20, 30], [0.85, 0.25, 0.2]),
    makeBox('Box', [20, 0, 0], [8, 8, 8], [0.2, 0.5, 0.9]),
    makeGridSurface('Superficie', 20, 40, -10, [0.3, 0.7, 0.35]),
  ];
  const files = {
    'e2e.stl': writeSTLBinary(parts),
    'e2e.obj': writeOBJ(parts).join(''),
    'e2e.ply': writePLY(parts),
    'e2e-brep.step': writeSTEP(parts, { name: 'e2e' }).join(''),
    'e2e-tess.stp': makeTessellatedStep(),
    'e2e-misto.stp': makeTessellatedStep({ withBrep: true }),
  };
  return Object.entries(files).map(([n, d]) => {
    const p = join(out, n);
    writeFileSync(p, d);
    return p;
  });
}

const files = process.argv.length > 2 ? process.argv.slice(2).map((f) => resolve(f)) : makeFiles();
const port = 8199;
const server = await startServer(port, { quiet: true });
const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
let failed = 0;
try {
  const page = await browser.newPage();
  await page.emulate({
    viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  // "Save / Share" falls back to a download on desktop: never write into the user's Downloads folder
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warn') logs.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
  page.on('dialog', (d) => { console.log('     dialog: ' + d.message().replace(/\n/g, ' ')); d.accept(); }); // confirm() for large STEP exports
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });
  await page.screenshot({ path: join(out, 'e2e-00-empty.png') });

  for (const f of files) {
    const name = basename(f);
    const t0 = Date.now();
    await page.evaluate(() => { document.body.dataset.state = 'x'; delete document.body.dataset.error; });
    const input = await page.$('#fileInput');
    await input.uploadFile(f);
    await page.waitForFunction(() => ['loaded', 'empty'].includes(document.body.dataset.state) && document.getElementById('busy').hidden, { timeout: 600000 });
    const r = await page.evaluate(() => ({
      state: document.body.dataset.state,
      error: document.body.dataset.error || null,
      format: window.__app.state.format,
      parts: window.__app.state.parts.length,
      triangles: window.__app.viewer.triangles,
      info: [...document.querySelectorAll('#infoList dt')].map((dt) => dt.textContent + ': ' + dt.nextElementSibling.textContent),
    }));
    const ok = !r.error && r.triangles > 0;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${r.format}, ${r.parts} parti, ${r.triangles} triangoli, ${Date.now() - t0} ms${r.error ? ' — ' + r.error : ''}`);
    await new Promise((res) => setTimeout(res, 300));
    await page.screenshot({ path: join(out, 'e2e-' + name.replace(/\W+/g, '_') + '.png') });

    // view bar: a tap on "Top" must move the camera above the model and highlight the button
    if (f === files[0]) {
      const before = await page.evaluate(() => window.__app.viewer.camera.position.toArray());
      await page.click('#viewbar [data-view="top"]');
      const v = await page.evaluate(() => ({
        pos: window.__app.viewer.camera.position.toArray(),
        target: window.__app.viewer.controls.target.toArray(),
        on: [...document.querySelectorAll('#viewbar .on')].map((b) => b.dataset.view),
      }));
      const fromAbove = v.pos[1] - v.target[1] > 0.99 * Math.hypot(v.pos[0] - v.target[0], v.pos[1] - v.target[1], v.pos[2] - v.target[2]);
      const ok = fromAbove && v.on.join() === 'top' && v.pos.join() !== before.join();
      if (!ok) failed++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} barra viste: Top → camera dall'alto ${fromAbove}, evidenziato ${v.on}`);
      await page.screenshot({ path: join(out, 'e2e-03-top.png') });
      await page.click('#viewbar [data-view="iso"]');
    }

    // every sheet must actually show its panel (a CSS selector left behind once made "Display" empty)
    if (f === files[0]) {
      for (const tab of ['info', 'display']) {
        await page.click(`[data-tab="${tab}"]`);
        await new Promise((res) => setTimeout(res, 400));
        const h = await page.evaluate((t) => {
          const p = document.querySelector(`.panel[data-panel="${t}"]`);
          return p ? p.getBoundingClientRect().height : 0;
        }, tab);
        if (h < 80) failed++;
        console.log(`${h >= 80 ? 'ok  ' : 'FAIL'} pannello ${tab}: ${Math.round(h)} px visibili`);
        await page.screenshot({ path: join(out, `e2e-05-panel-${tab}.png`) });
        await page.click(`[data-tab="${tab}"]`); // close
        await new Promise((res) => setTimeout(res, 400));
      }
    }

    // open the Info sheet once, for a screenshot of the panel
    if (f === files[0]) {
      await page.click('[data-tab="info"]');
      await new Promise((res) => setTimeout(res, 400));
      await page.screenshot({ path: join(out, 'e2e-01-info.png') });
      await page.click('[data-tab="info"]');
    }

    // export to STEP through the UI
    if (ok) {
      await page.evaluate(() => { delete document.body.dataset.saveReady; document.querySelectorAll('.toast').forEach((t) => t.remove()); });
      await page.click('#btnShare'); // share button, top right -> Save / Share dialog
      await new Promise((res) => setTimeout(res, 300)); // pop-in animation
      // the dialog fits the screen and its action button is visible (it used to be hidden below the list)
      const dlg = await page.evaluate(() => {
        const b = document.getElementById('btnExport').getBoundingClientRect();
        return { open: !document.getElementById('saveDialog').hidden, btnVisible: b.height > 0 && b.bottom <= innerHeight && b.top >= 0 };
      });
      if (!dlg.open || !dlg.btnVisible) failed++;
      console.log(`     ${dlg.open && dlg.btnVisible ? 'ok' : 'FAIL'} popup Save / Share aperto, pulsante visibile`);
      // default choice: the original file, shared directly in the same tap
      const orig = await page.evaluate(() => ({
        checked: document.querySelector('input[name="fmt"]:checked')?.value,
        button: document.getElementById('btnExport').textContent,
      }));
      await page.evaluate(() => { window.__lastShare = null; });
      await page.click('#btnExport');
      const shared = await page.evaluate(() => window.__lastShare);
      const origOk = orig.checked === 'original' && orig.button === 'Save / Share' && shared === name;
      if (!origOk) failed++;
      console.log(`     ${origOk ? 'ok' : 'FAIL'} file originale: ${orig.checked}, "${orig.button}", condiviso ${shared}`);
      if (f === files[0]) await page.screenshot({ path: join(out, 'e2e-04-share.png') });
      await page.click('label:has(input[name="fmt"][value="step"])'); // the radio itself is hidden in the tile
      const conv = await page.evaluate(() => document.getElementById('btnExport').textContent);
      if (conv !== 'Convert to STEP') failed++;
      await page.click('#btnExport');
      await page.waitForFunction(() => document.body.dataset.saveReady === '1' || document.querySelector('.toast'), { timeout: 600000 });
      const save = await page.evaluate(() => ({ ready: !!document.body.dataset.saveReady, size: document.getElementById('saveSize').textContent, toast: document.querySelector('.toast')?.textContent }));
      if (!save.ready) failed++;
      console.log(`     export STEP: ${save.ready ? save.size : 'FAIL ' + save.toast}`);
      if (f === files[0]) await page.screenshot({ path: join(out, 'e2e-02-convert.png') });
      await page.click('#saveClose');
    }
  }
  if (logs.length) console.log('\nConsole:\n  ' + logs.join('\n  '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} FALLITI` : '\nE2E OK (screenshot in test-out/)');
process.exit(failed ? 1 : 0);
