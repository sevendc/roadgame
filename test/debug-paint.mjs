// Debug probe: are marking meshes in the scene, where, and at what y?
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8936;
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
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(800);

const info = await page.evaluate(() => {
  const g = window.__game;
  const scene = g.scene;
  // find the roads group (has children with userData.segId)
  let roadGroup = null;
  scene.traverse((o) => {
    if (!roadGroup && o.children && o.children.some((c) => c.userData && c.userData.segId)) roadGroup = o;
  });
  const out = { group: !!roadGroup, children: 0, seg: 0, paint: 0, sample: null, ribbonY: null, paintY: null };
  if (!roadGroup) return out;
  out.children = roadGroup.children.length;
  for (const c of roadGroup.children) {
    if (c.userData.segId) out.seg++;
    else out.paint++;
  }
  const net = g.net;
  const seg = [...net.segments.values()].find((s) => s.type === 'street' && !s.locked === false);
  const street = [...net.segments.values()].find((s) => s.type === 'street');
  // first locked street near commercial: x 70..160
  const cs = [...net.segments.values()].find((s) => s.type === 'street' && s.pts[0].x >= 70 && s.pts[0].x <= 160);
  out.cs = cs ? cs.pts : null;
  // paint meshes: list first 6 with geometry bounding boxes and material colors
  const paints = roadGroup.children.filter((c) => !c.userData.segId).slice(0, 6);
  out.paintMeshes = paints.map((c) => {
    c.geometry.computeBoundingBox();
    const bb = c.geometry.boundingBox;
    return {
      type: c.geometry.type,
      bbMin: [bb.min.x, bb.min.y, bb.min.z].map((v) => +v.toFixed(2)),
      bbMax: [bb.max.x, bb.max.y, bb.max.z].map((v) => +v.toFixed(2)),
      color: c.material.color && c.material.color.getHexString(),
      visible: c.visible,
      count: c.geometry.attributes.position.count,
    };
  });
  return out;
});
console.log(JSON.stringify(info, null, 2));

await browser.close();
server.close();
