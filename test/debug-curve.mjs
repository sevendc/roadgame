// ad-hoc: minimal repro of the curve-mode click / tech-dialog interference
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try { res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(await readFile(file)); }
  catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const probe = () => page.evaluate(() => ({
  gated: window.__game.hud.tech.gated,
  points: window.__game.hud.tech.points,
  techdialog: !!document.getElementById('techdialog'),
  curveLocked: document.querySelector('#road-modes button[data-mode="curve"]')?.classList.contains('locked'),
  streetLocked: document.querySelector('#road-cards button[data-road="street"]')?.classList.contains('locked'),
  activeTool: window.__game.hud.tool,
}));
console.log('after boot:', JSON.stringify(await probe()));

await page.click('#road-modes button[data-mode="curve"]');
await page.waitForTimeout(200);
console.log('after curve click:', JSON.stringify(await probe()));

// close any dialog and try the street card click (§4b)
await page.keyboard.press('Escape');
await page.click('#road-cards button[data-road="street"]');
await page.waitForTimeout(200);
console.log('after street click:', JSON.stringify(await probe()));

await browser.close();
server.closeAllConnections?.();
server.close();
