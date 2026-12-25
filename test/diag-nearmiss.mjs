// Diag 5: reproduce the near-miss stub — street dragged toward a through
// street but ending one lattice cell (10 m) short of its centerline.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8943;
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
}

await aim(30, 165, 90, 80);
await page.click('[data-tool="street"]');
await drag(-30, 150, 90, 150);   // through street along z=150
await drag(30, 120, 30, 140);   // stub from the south, ends 10 m short (z=140)

const info = await page.evaluate(() => {
  const g = window.__game;
  const segs = [];
  for (const seg of g.net.segments.values()) {
    if (seg.locked) continue;
    segs.push({ id: seg.id, type: seg.type, pts: seg.pts.map((p) => [p.x, p.z]) });
  }
  const nodes = [];
  for (const node of g.net.nodes.values()) {
    if (!segInfo(node)) continue;
    function segInfo() { return true; }
    nodes.push({ x: node.x, z: node.z, n: node.segs.size });
  }
  return { segs, nodes: nodes.filter((n) => Math.abs(n.x) < 120 && n.z > 100 && n.z < 200) };
});
console.log(JSON.stringify(info, null, 1));

await aim(30, 143, 42, 1.5);
await page.waitForTimeout(300);
await page.screenshot({ path: join(ROOT, 'test', 'shots', 'diag-nearmiss.png') });
console.log('saved diag-nearmiss.png');
await browser.close();
server.close();
