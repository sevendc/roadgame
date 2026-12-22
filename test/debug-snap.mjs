// Debug: print exactly what the first drag built and where things snapped.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8933;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  try {
    const data = await readFile(normalize(join(ROOT, p)));
    res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const info = await page.evaluate(() => {
  const g = window.__game;
  // nodes near the drag line
  const near = [];
  for (const n of g.net.nodes.values()) {
    if (Math.abs(n.z + 125) < 15 && n.x > -70 && n.x < 90) near.push([n.key, n.x, n.z]);
  }
  return { nodesNear: near };
});
console.log('nodes near z=-125:', JSON.stringify(info.nodesNear));

const a = await page.evaluate(() => window.__game.worldToScreen(-55, -125));
const b = await page.evaluate(() => window.__game.worldToScreen(75, -125));
console.log('screen a', JSON.stringify(a), 'b', JSON.stringify(b));

// wrap snapPoint ground tracking: patch groundPoint via events we can't see; instead log positions the tool saw
await page.evaluate(() => {
  const g = window.__game;
  g.trace = [];
  // hook into the render loop by sampling pointer? simpler: patch EventTarget capture
  window.addEventListener('pointermove', (e) => g.trace.push(['move', e.clientX, e.clientY]), true);
  window.addEventListener('pointerdown', (e) => g.trace.push(['down', e.clientX, e.clientY]), true);
  window.addEventListener('pointerup', (e) => g.trace.push(['up', e.clientX, e.clientY]), true);
});

await page.mouse.move(a.x, a.y);
await page.mouse.down();
await page.mouse.move(b.x, b.y, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(300);

const built = await page.evaluate(() => {
  const g = window.__game;
  const segs = [...g.net.segments.values()].filter((s) => !s.locked);
  return segs.map((s) => ({ pts: s.pts.map((p) => [p.x, p.z]), cost: s.costPaid }));
});
console.log('built segments:', JSON.stringify(built));
const trace = await page.evaluate(() => window.__game.trace);
console.log('pointer trace:', JSON.stringify(trace));
await browser.close();
server.close();
