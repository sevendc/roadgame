// Probe: is the terrain bulging above the road ribbon near junction seams?
// Samples groundHeight on a fine grid around the T-seam and compares with the
// ribbon's crest+lift.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8942;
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

// build the avenue + one T street (same as shot-junctions.mjs)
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

const out = await page.evaluate(() => {
  // fine sample of the raw procedural height around the seam (x=30, z≈141)
  const rows = [];
  let maxH = -1e9, maxAt = null;
  for (let z = 125; z <= 155; z += 1) {
    const row = [];
    for (let x = 24; x <= 36; x += 2) {
      // heightField without the ground grid: use the scene mesh itself instead
      row.push(null);
    }
    rows.push(row);
  }
  // sample the RENDERED ground mesh surface: raycast down at grid points
  const g = window.__game;
  const THREE = g.THREE;
  const ray = new THREE.Raycaster();
  // only test the ground mesh and the road group (sprites break raycast)
  let ground = null, roadGroup = null;
  g.scene.traverse((o) => {
    if (o.geometry && o.geometry.type === 'PlaneGeometry' && !ground) ground = o;
    if (!roadGroup && o.children && o.children.some((c) => c.userData && c.userData.segId)) roadGroup = o;
  });
  const targets = [ground, ...(roadGroup ? roadGroup.children : [])];
  const res = [];
  for (let z = 125; z <= 155; z += 2) {
    for (let x = 24; x <= 36; x += 3) {
      ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
      const hits = ray.intersectObjects(targets, false);
      // first hit from above = terrain or road surface
      const h = hits.length ? +hits[0].point.y.toFixed(3) : null;
      const what = hits.length ? (hits[0].object.userData.segId ? 'road' : 'terrain') : 'none';
      res.push({ x, z, y: h, what });
    }
  }
  return res;
});
let bad = [];
for (const r of out) {
  if (r.what !== 'road' && r.z > 128 && r.z < 152 && r.x > 26 && r.x < 34) {
    bad.push(r);
  }
}
console.log('sample points where terrain/skirt is the top surface inside the corridor:');
for (const r of bad) console.log(JSON.stringify(r));
const ys = bad.map((r) => r.y);
if (ys.length) console.log('terrain top y range in corridor:', Math.min(...ys).toFixed(3), '..', Math.max(...ys).toFixed(3));
console.log('(street ribbon at the seam should be ~crest+0.24; anything at/below terrain here is occluded at grazing angles)');

await browser.close();
server.close();
