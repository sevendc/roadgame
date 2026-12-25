// Close-up comparison: locked district grid crossing vs player-built crossing.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8946;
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
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(800);

function aim(x, z, h, b) {
  return page.evaluate(([x, z, h, b]) => {
    const g = window.__game;
    g.controls.target.set(x, 0, z);
    g.camera.position.set(x, h, z + b);
    g.controls.update();
  }, [x, z, h, b]);
}
async function drag(x1, z1, x2, z2) {
  const s1 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x1, z1]);
  const s2 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x2, z2]);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  await page.mouse.move((s1.x + s2.x) / 2, (s1.y + s2.y) / 2);
  await page.mouse.move(s2.x, s2.y);
  await page.mouse.up();
  await page.waitForTimeout(60);
}
async function shot(name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(ROOT, 'test', 'shots', name) });
  console.log('saved', name);
}

// 1. locked Housing South grid crossing close-up (x=-60 z=120..160 region: nodes at (-60,120),(-60,160) etc.)
await aim(-80, 140, 60, 2);
await shot('district-crossing-topdown.png');
await aim(-100, 140, 50, 2);
await shot('district-crossing-topdown2.png');

// 2. player-built street x street crossing for comparison (empty area z=250)
await aim(40, 250, 130, 90);
await page.click('[data-tool="street"]');
await drag(-20, 250, 100, 250);
await drag(30, 200, 30, 300);
await aim(30, 250, 50, 2);
await shot('player-crossing-topdown.png');

// 3. inspect: does every locked grid node have a pad? dump pads near (-60,120) etc.
const info = await page.evaluate(() => {
  const g = window.__game;
  let roadsGroup = null;
  g.scene.traverse((o) => { if (o.userData?.segId !== undefined && o.parent) roadsGroup = o.parent; });
  const pads = [];
  if (roadsGroup) {
    for (const child of roadsGroup.children) {
      if (child.userData.segId !== undefined) continue;
      child.geometry.computeBoundingBox();
      const bb = child.geometry.boundingBox;
      // pad = flat fan, dark asphalt material with map; skip skirts (map + green tint) & paint
      const c = child.material?.color;
      if (c && child.material.map && c.b > 0.9 && c.r > 0.9) {
        pads.push({ min: [bb.min.x, bb.min.z].map((v) => +v.toFixed(1)), max: [bb.max.x, bb.max.z].map((v) => +v.toFixed(1)), y: +bb.min.y.toFixed(3), verts: child.geometry.attributes.position.count });
      }
    }
  }
  // locked nodes in Housing South with their seg counts
  const nodes = [];
  for (const node of g.net.nodes.values()) {
    if (node.x >= -70 && node.x <= -50 && node.z >= 110 && node.z <= 170) {
      nodes.push({ x: node.x, z: node.z, n: node.segs.size });
    }
  }
  return { pads: pads.slice(0, 40), nodes };
});
console.log('Housing South nodes:', JSON.stringify(info.nodes));
console.log('pads (sample):', JSON.stringify(info.pads.filter((p) => p.min[0] > -120 && p.min[0] < 0 && p.min[1] > 80 && p.min[1] < 200), null, 1));

await browser.close();
server.close();
