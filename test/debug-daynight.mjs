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

// build an avenue × street lighted junction near Housing North and screenshot
const built = await page.evaluate(async () => {
  const g = window.__game;
  const { addSegment, commitPath, validateSegment } = await import('./js/core/roadgraph.js');
  let stub = null;
  outer:
  for (const key of g.net.anchors.get('Housing North') ?? []) {
    const n = g.graph.nodes.get(key);
    if (!n) continue;
    for (const dir of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = { x: n.x, z: n.z };
      const b = { x: n.x + dir[0] * 160, z: n.z + dir[1] * 160 };
      if (validateSegment(g.net, a, b, 'street').ok) { stub = { a, b }; break outer; }
    }
  }
  if (!stub) return false;
  addSegment(g.net, { pts: [stub.a, stub.b], type: 'street', costPaid: 0 });
  const c = { x: (stub.a.x + stub.b.x) / 2, z: (stub.a.z + stub.b.z) / 2 };
  let dx = stub.b.x - stub.a.x, dz = stub.b.z - stub.a.z;
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  const r = commitPath(g.net, [
    { x: c.x - dz * 70, z: c.z + dx * 70 },
    { x: c.x + dz * 70, z: c.z - dx * 70 },
  ], 'avenue', 0);
  if (r.error) return false;
  g.rebuildNetwork();
  // glide the camera onto the junction
  const jn = [...g.graph.nodes.values()].find((n) => n.light);
  if (jn) { g.controls.target.set(jn.x, 2, jn.z); g.camera.position.set(jn.x + 55, 42, jn.z + 55); }
  return !!jn;
});
console.log('lighted junction built:', built);
await page.waitForTimeout(500);
await page.screenshot({ path: 'test/shots/u-signals-day.png' });
console.log('saved test/shots/u-signals-day.png');

await browser.close();
server.closeAllConnections?.();
server.close();
