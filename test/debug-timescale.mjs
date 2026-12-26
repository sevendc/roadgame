// Ad-hoc diagnostic: time-scale wiring (pause / 4x fast-forward).
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  try { const data = await readFile(file); res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' }); res.end(data); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror:', e.message));
await page.goto(`http://localhost:${server.address().port}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
const probe = () => page.evaluate(() => ({ ts: window.__game.timeScale, simT: Math.round(window.__game.fleet.simT * 100) / 100 }));
console.log('before:', JSON.stringify(await probe()));
await page.evaluate(() => window.__game.setTimeScale(0));
console.log('after setTimeScale(0):', JSON.stringify(await probe()));
await page.waitForTimeout(1000);
console.log('after 1s paused:', JSON.stringify(await probe()));
await page.evaluate(() => window.__game.setTimeScale(4));
await page.waitForTimeout(1500);
console.log('after 1.5s at 4x:', JSON.stringify(await probe()));
await browser.close(); server.close();
