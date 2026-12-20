// Simulates, in Chrome, the iPhone installed-app viewport bug: screen 393x852, page height 793 (the screen
// minus the 59 pt status bar) with a translucent status bar (safe area top 59, bottom 34). The app must move
// its bottom-anchored UI down to the real bottom of the screen; on a healthy iPhone it must change nothing.
//   node tools/e2e-ios-viewport.mjs
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
import { startServer } from './serve.mjs';

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .filter(Boolean).find((p) => existsSync(p));
const server = await startServer(8190, { quiet: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = 0;
try {
  for (const [label, pageH, wantShift] of [['iPhone con il difetto (pagina 793 su schermo 852)', 793, 59], ['iPhone sano (pagina 852)', 852, 0]]) {
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }); });
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 393, height: pageH, deviceScaleFactor: 3, mobile: true, screenWidth: 393, screenHeight: 852 });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
    await page.goto('http://localhost:8190/', { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 300));
    const r = await page.evaluate(() => ({
      shift: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ios-shift')),
      bar: Math.round(document.getElementById('bottombar').getBoundingClientRect().bottom),
    }));
    const ok = r.shift === wantShift && r.bar === 852;
    if (!ok) failed++;
    console.log(`${ok ? '  ok   ' : '  FAIL '}${label}: spostamento ${r.shift} px, barra in basso fino a ${r.bar} (atteso 852)`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} FALLITI` : '\nVIEWPORT IPHONE OK');
process.exit(failed ? 1 : 0);
