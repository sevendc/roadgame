// Probe: for the T-junction streets, compare the trimmed ribbon bounding boxes
// against the through avenue ribbon to find the gap.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8940;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(600);

// rebuild the same test junctions as shot-junctions.mjs
function aim(x, z, height = 80, back = 90) {
  return page.evaluate(([x, z, h, b]) => {
    const g = window.__game;
    g.controls.target.set(x, 0, z);
    g.camera.position.set(x, h, z + b);
    g.controls.update();
  }, [x, z, height, back]);
}
async function drag(x1, z1, x2, z2) {
  const s1 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x1, z1]);
  const s2 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x2, z2]);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  await page.mouse.move((s1.x + s2.x) / 2, (s1.y + s2.y) / 2);
  await page.mouse.move(s2.x, s2.y);
  await page.mouse.up();
}
await aim(10, 165, 150, 140);
await page.click('[data-tool="avenue"]');
await drag(-30, 150, 90, 150);
await page.click('[data-tool="street"]');
await drag(30, 150, 30, 90);
await drag(70, 150, 70, 105);

const info = await page.evaluate(() => {
  const g = window.__game;
  const out = [];
  // find the roads group
  let roadGroup = null;
  g.scene.traverse((o) => {
    if (!roadGroup && o.children && o.children.some((c) => c.userData && c.userData.segId)) roadGroup = o;
  });
  const meshById = new Map();
  for (const c of roadGroup.children) if (c.userData.segId) meshById.set(c.userData.segId, c);
  const bb = (m) => {
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox;
    return { x: [b.min.x, b.max.x].map((v) => +v.toFixed(1)), z: [b.min.z, b.max.z].map((v) => +v.toFixed(1)), y: [b.min.y, b.max.y].map((v) => +v.toFixed(2)) };
  };
  for (const s of g.net.segments.values()) {
    if (s.locked) continue;
    out.push({ id: s.id, type: s.type, pts: s.pts.map((p) => [p.x, p.z]), mesh: bb(meshById.get(s.id)) });
  }
  return out;
});
for (const r of info) console.log(JSON.stringify(r));

await browser.close();
server.close();
