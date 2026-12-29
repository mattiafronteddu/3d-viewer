// Split view in headless Chrome with a desktop window: two files side by side, independent tools, back button, closing.
// Screenshots in test-out/split-*.png.
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { makeBox, makeTessellatedStep } from './fixtures.mjs';
import { writeSTLBinary } from '../app/js/writers.js';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'test-out');
mkdirSync(out, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find((p) => existsSync(p));
const A = join(out, 'split-a.stl'), B = join(out, 'split-b.stp');
writeFileSync(A, writeSTLBinary([makeBox('Cube', [0, 0, 0], [10, 20, 30])]));
writeFileSync(B, makeTessellatedStep());

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 8196;
const server = await startServer(port, { quiet: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 800 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });
  const loaded = (f, name) => f.waitForFunction((n) => document.body.dataset.state === 'loaded' && document.getElementById('busy').hidden && document.getElementById('fileTitle').textContent === n, { timeout: 60000 }, name);
  const paneFrame = async () => (await page.waitForSelector('#pane2')).contentFrame();
  const rect = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
  const url = page.url();

  // two files chosen together
  await (await page.$('#fileInput')).uploadFile(A, B);
  let pane = await paneFrame();
  await loaded(page, 'split-a.stl'); await loaded(pane, 'split-b.stp');
  check(true, 'due file scelti insieme: uno per riquadro');
  const r1 = await rect('#viewport'), r2 = await rect('#pane2');
  check(r1[0] === 0 && r1[2] === 700 && r2[0] === 700 && r2[2] === 700 && r2[3] === 800, `meta e meta: ${r1} | ${r2}`);
  await sleep(300);
  await page.screenshot({ path: join(out, 'split-01-two.png') });

  // a real click on each model selects in that pane only
  await page.mouse.click(350, 390); await sleep(150);
  const sel = async () => [await page.$eval('#selChip', (e) => !e.hidden), await pane.$eval('#selChip', (e) => !e.hidden)];
  check(String(await sel()) === 'true,false', 'il tocco a sinistra seleziona solo a sinistra');

  // overlays in both panes, one history entry: back closes everything, no navigation
  await pane.click('[data-tool="section"]');
  await page.click('[data-tab="info"]'); await sleep(300);
  check(await pane.$eval('#sectionCard', (e) => !e.hidden) && await page.$eval('#sheet', (e) => !e.hidden), 'sezione a destra e pannello a sinistra insieme');
  await page.screenshot({ path: join(out, 'split-02-tools.png') });
  await page.click('[data-tab="info"]'); await sleep(300);
  check(await pane.$eval('#sectionCard', (e) => !e.hidden), 'chiudere a sinistra non chiude a destra');
  await page.evaluate(() => history.back()); await sleep(300);
  check(await pane.$eval('#sectionCard', (e) => e.hidden) && page.url() === url, 'Indietro chiude lo strumento a destra');

  // narrow window: stacked
  await page.setViewport({ width: 500, height: 900 }); await sleep(300);
  const s1 = await rect('body'), s2 = await rect('#pane2');
  check(s1[3] === 450 && s2[1] === 450 && s2[2] === 500, `finestra stretta, uno sopra l'altro: ${s1} | ${s2}`);
  await page.screenshot({ path: join(out, 'split-03-stacked.png') });
  await page.setViewport({ width: 1400, height: 800 }); await sleep(300);

  // close with an open tool in the pane, then reopen with the button
  await pane.click('[data-tool="measure"]');
  await pane.click('#btnPaneClose'); await sleep(400);
  check(!(await page.$('#pane2')) && (await rect('#viewport'))[2] === 1400, 'chiusura: il primo file torna a tutta pagina');
  check(await page.evaluate(() => document.body.dataset.state === 'loaded' && !history.state), 'il primo file resta aperto, cronologia pulita');
  await page.click('#btnSplit');
  pane = await paneFrame();
  await pane.waitForSelector('#emptyRecent .open-recent', { visible: true });
  await sleep(300);
  await page.screenshot({ path: join(out, 'split-04-empty.png') });
  await (await pane.$('#fileInput')).uploadFile(B);
  await loaded(pane, 'split-b.stp');
  check(await page.$eval('#fileTitle', (e) => e.textContent) === 'split-a.stl', 'file aperto dal riquadro di destra, quello di sinistra non cambia');
  await page.click('#btnSplit'); await sleep(200);
  check(!(await page.$('#pane2')), 'il pulsante chiude la divisione');
  check(!errors.length, 'nessun errore JS ' + errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} FALLITI` : '\nSPLIT OK');
process.exit(failed ? 1 : 0);
