// diag10: measure ribbon/zone/terrain heights on a fine grid in the gap strip
// south of the (-100,-160) crossing. Run: node test/diag10.mjs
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
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  page.on('pageerror', (err) => console.log('[pageerror]', err.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  const res = await page.evaluate(() => {
    const THREE = window.__game.THREE;
    const ray = new THREE.Raycaster();
    const targets = window.__game.scene.children.filter((c) => c.isMesh || c.isGroup || c.isInstancedMesh);
    const classify = (o) => {
      const m = o.material;
      if (!m) return 'other';
      if (m.transparent && m.opacity === 0.3) return 'zone';
      if (o.isMesh && o.userData.segId !== undefined) return 'ribbon';
      if (o.isMesh && m.map?.image?.src?.endsWith('dirt.png')) return 'skirt';
      if (m.map?.image?.src?.endsWith('grass.png')) return 'terrain';
      return 'other';
    };
    const out = [];
    for (let z = -158; z <= -146; z += 1) {
      const row = [];
      for (let x = -106; x <= -94; x += 2) {
        ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
        const h = { ribbon: null, zone: null, terrain: null };
        for (const hit of ray.intersectObjects(targets, true)) {
          const k = classify(hit.object);
          if (k in h && h[k] === null) h[k] = +hit.point.y.toFixed(3);
        }
        const gap = h.ribbon !== null && h.zone !== null ? (h.ribbon - h.zone).toFixed(3) : '-';
        row.push(`${x},${z}: rib=${h.ribbon} zone=${h.zone} terr=${h.terrain} gap=${gap}`);
      }
      out.push(row.join(' | '));
    }
    return out;
  });
  console.log(res.join('\n'));
} finally {
  await browser.close();
  server.close();
}
