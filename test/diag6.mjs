// diag6: raycast straight down at problem spots to measure exact y of each
// surface (terrain, zone, skirt, road ribbon). Run: node test/diag6.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8939;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (err) => console.log('[pageerror]', err.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  const spots = [
    // along the west vertical road of Housing North (x=-140) near the north
    // end, where the tan patches showed
    [-140, -168], [-140, -166], [-140, -164], [-140, -162], [-140, -160],
    [-140, -158], [-140, -156], [-140, -154], [-140, -152], [-140, -150],
    // top road (z=-160) west part
    [-138, -160], [-134, -160], [-130, -160],
    // mid-road reference (south half, no patches)
    [-140, -100], [-140, -90],
  ];
  const res = await page.evaluate((spots) => {
    const THREE = window.__game.THREE;
    const ray = new THREE.Raycaster();
    const classify = (o) => {
      const m = o.material;
      if (!m) return o.type;
      const src = m.map && m.map.image && m.map.image.src ? m.map.image.src.split('/').pop() : '';
      if (m.transparent && m.opacity === 0.3) return 'zone';
      if (o.isInstancedMesh) return 'instanced';
      if (o.isMesh && o.userData.segId !== undefined) return 'ribbon#' + o.userData.segId;
      if (o.isMesh && src === 'dirt.png') return 'skirt';
      if (src === 'grass.png') return 'terrain';
      if (src) return 'mesh:' + src;
      return o.type;
    };
    const out = [];
    for (const [x, z] of spots) {
      ray.set(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0));
      const targets = window.__game.scene.children.filter((c) => c.isMesh || c.isGroup || c.isInstancedMesh);
      const hits = ray.intersectObjects(targets, true)
        .filter((h) => h.object.isMesh || h.object.isInstancedMesh)
        .map((h) => ({ kind: classify(h.object), y: +h.point.y.toFixed(3) }));
      out.push({ x, z, hits });
    }
    return out;
  }, spots);
  for (const r of res) {
    console.log(`(${r.x},${r.z}): ` + r.hits.map((h) => `${h.kind}@${h.y}`).join('  '));
  }
} finally {
  await browser.close();
  server.close();
}
