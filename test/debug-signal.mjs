// ad-hoc: probe why the E2E avenue crossing produced no lighted junction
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
await page.evaluate(() => document.querySelector('#tutorial .tut-skip')?.click());

const probe = await page.evaluate(async () => {
  const g = window.__game;
  const { addSegment } = await import('./js/core/roadgraph.js');
  const seg = [...g.net.segments.values()].filter((s) => s.type === 'street')
    .sort((a, b) => Math.hypot(b.pts.at(-1).x - b.pts[0].x, b.pts.at(-1).z - b.pts[0].z)
      - Math.hypot(a.pts.at(-1).x - a.pts[0].x, a.pts.at(-1).z - a.pts[0].z))[0];
  if (!seg) return { err: 'no street segment' };
  const c = { x: (seg.pts[0].x + seg.pts.at(-1).x) / 2, z: (seg.pts[0].z + seg.pts.at(-1).z) / 2 };
  let dx = seg.pts.at(-1).x - seg.pts[0].x, dz = seg.pts.at(-1).z - seg.pts[0].z;
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  const a = { x: c.x - dz * 70, z: c.z + dx * 70 };
  const b = { x: c.x + dz * 70, z: c.z - dx * 70 };
  let ok = false, err = null;
  try { addSegment(g.net, { pts: [a, b], type: 'avenue', costPaid: 0 }); ok = true; } catch (e) { err = e.message; }
  g.rebuildNetwork();
  // junction nodes touched by the new avenue
  const nodes = [...g.net.nodes.values()].filter((n) => {
    let av = false, hw = false, arms = 0;
    for (const e of g.graph.edges.values()) {
      if (e.to === n.key || e.from === n.key) { arms++; if (e.type === 'avenue') av = true; if (e.type === 'highway') hw = true; }
    }
    return av && arms >= 6;
  }).map((n) => n.key);
  const lightStates = nodes.map((k) => ({ key: k, light: !!g.graph.nodes.get(k)?.light }));
  return { ok, err, signals: g.signals.count, crossedNodes: nodes, lightStates, segLen: Math.round(Math.hypot(dx, dz) * 1000) / 1000 };
});
console.log('probe:', JSON.stringify(probe, null, 1));

await browser.close();
server.closeAllConnections?.();
server.close();
