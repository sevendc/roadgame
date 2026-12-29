// Ad-hoc screenshot script (not part of any suite): boots the game headlessly,
// draws a one-way road from a district anchor and captures the mid-drag
// direction arrow + the committed road's painted chevrons.
// Run: node test/shot-oneway.mjs  (output in gitignored test/shots/)

import { chromium } from 'playwright';
import { createServer } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';

const server = createServer((req, res) => {
  const f = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  try {
    const data = readFileSync(join(process.cwd(), f));
    res.setHeader('Content-Type', f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(data);
  } catch { res.statusCode = 404; res.end('nope'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.error('PAGEERROR:', e.message));
await page.goto(`http://localhost:${PORT}/?seed=12345`);
await page.waitForTimeout(2500);

// plan a straight one-way build from Housing North's anchor with the real validators
const plan2 = await page.evaluate(async () => {
  const g = window.__game;
  const { validateAll } = await import('./js/ui/buildtools.js');
  const { validateSegment } = await import('./js/core/roadgraph.js');
  const keys = g.net.anchors.get('Housing North');
  const rects = g.districts.rects();
  const spots = g.buildings();
  for (const key of keys) {
    const n = g.graph.nodes.get(key);
    const a = { x: n.x, z: n.z };
    for (const len of [120, 80]) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const b = { x: a.x + dx * len, z: a.z + dz * len };
        if (!validateSegment(g.net, a, b, 'oneway').ok) continue;
        const pts = [];
        for (let s = 0; s <= len; s += 10) pts.push({ x: a.x + dx * s, z: a.z + dz * s });
        if (!validateAll(g.net, pts, 'oneway', spots, rects).ok) continue;
        return { a, b, len };
      }
    }
  }
  return null;
});
if (!plan2) { console.error('no valid one-way plan found'); process.exit(1); }

await page.click('#toolbar button[data-tool="oneway"]');
const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan2.a);
const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan2.b);
await page.mouse.move(s1.x, s1.y);
await page.mouse.down();
await page.mouse.move(s2.x, s2.y, { steps: 6 });
await page.waitForTimeout(400);
await page.screenshot({ path: 'test/shots/oneway-preview-arrow.png' });
await page.mouse.up();
await page.waitForTimeout(400);
// frame the new road
await page.evaluate(() => {
  const g = window.__game;
  const seg = [...g.net.segments.values()].filter((s) => !s.locked).at(-1);
  const cx = (seg.pts[0].x + seg.pts.at(-1).x) / 2;
  const cz = (seg.pts[0].z + seg.pts.at(-1).z) / 2;
  g.controls.target.set(cx, 0, cz);
  g.camera.position.set(cx + 30, 60, cz + 70);
});
await page.waitForTimeout(500);
await page.screenshot({ path: 'test/shots/oneway-committed.png' });

// let traffic flow for a while and capture cars on the one-way
await page.evaluate(() => window.__game.setTimeScale(4));
await page.waitForTimeout(9000);
await page.evaluate(() => window.__game.setTimeScale(1));
await page.screenshot({ path: 'test/shots/oneway-traffic.png' });

console.log('shots written to test/shots/oneway-*.png');
await browser.close();
server.close();
