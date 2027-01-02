// ad-hoc day/night visual check: noon vs midnight vs dawn screenshots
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
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
// skip the tour (fresh boot) so nothing overlays
await page.evaluate(() => document.querySelector('#tutorial .tut-skip')?.click());

const at = (h) => ((h - 7 + 24) % 24) / 24 * 480; // simT for clock hour h
for (const [name, h] of [['noon', 13], ['night', 0], ['dawn', 7]]) {
  await page.evaluate((t) => { window.__game.fleet.simT = t; }, at(h));
  await page.waitForTimeout(400); // a frame loop pass applies the new clock
  await page.screenshot({ path: `test/shots/u-daynight-${name}.png` });
  console.log(`saved test/shots/u-daynight-${name}.png`);
}

await browser.close();
server.closeAllConnections?.();
server.close();
