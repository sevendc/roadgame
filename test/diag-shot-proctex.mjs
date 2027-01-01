// diag-shot-proctex.mjs — screenshot the procedural-texture look (P3/P4)
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ogg': 'audio/ogg' };
const server = createServer((req, res) => {
  let p = req.url.split('?')[0].split('#')[0];
  if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__game?.net, null, { timeout: 15000 });
await page.waitForTimeout(3500); // let the idle-sliced texture bakes land
await page.evaluate(() => {
  const g = window.__game;
  g.controls.target.set(0, 0, 0);
  g.camera.position.set(-260, 190, 300);
});
await page.waitForTimeout(600);
await page.screenshot({ path: 'test/shots/proctex-overview.png' });
await page.evaluate(() => {
  const g = window.__game;
  g.camera.position.set(-120, 60, 80); // closer: road ribbons + ground detail
  g.controls.target.set(-40, 0, -60);
});
await page.waitForTimeout(600);
await page.screenshot({ path: 'test/shots/proctex-close.png' });
// ACES on for comparison
await page.evaluate(() => window.__game.settings.set('gfx', { toneMap: true, preset: 'custom' }));
await page.waitForTimeout(400);
await page.screenshot({ path: 'test/shots/proctex-aces.png' });
await browser.close();
server.close();
console.log('shots written');
