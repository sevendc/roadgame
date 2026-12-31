// ad-hoc: inspect mobile HUD state after opening the roads tray (U4 debug)
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try { res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(await readFile(file)); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.evaluate(() => {
  window._hits = [];
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    document.getElementById('toolbar').addEventListener(type, (e) =>
      window._hits.push(`${type}: ${e.target.id || e.target.dataset?.cat || e.target.tagName}`), true);
  }
});
await page.click('#toolbar button[data-cat=road]');
await page.waitForTimeout(200);
const hits = await page.evaluate(() => window._hits);
console.log('hits:', JSON.stringify(hits));
const state = await page.evaluate(() => {
  const row = document.getElementById('road-cards');
  const tray = document.getElementById('tool-tray');
  const btn = document.querySelector('#toolbar button[data-cat=road]');
  return {
    mq720: matchMedia('(max-width: 720px)').matches,
    trayHidden: tray?.hidden,
    roadGroupHidden: document.getElementById('road-tray')?.hidden,
    rowW: row?.getBoundingClientRect().width,
    scrollW: row?.scrollWidth, clientW: row?.clientWidth,
    overflowX: row ? getComputedStyle(row).overflowX : null,
    btnH: btn?.getBoundingClientRect().height,
    cardH: document.querySelector('#road-cards .tool-card')?.getBoundingClientRect().height,
    toolAreaH: getComputedStyle(document.documentElement).getPropertyValue('--tool-area-h'),
    topbarH: getComputedStyle(document.documentElement).getPropertyValue('--topbar-h'),
    bodyCls: document.body.className,
  };
});
console.log(JSON.stringify(state, null, 2));
console.log('hits:', JSON.stringify(hits));
await browser.close();
server.closeAllConnections?.();
server.close();
