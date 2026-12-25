// diag7: top-down screenshots + ribbon-vs-terrain/zone clearance audit to find
// where roads get buried ("gaps"). Run: node test/diag7.mjs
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

  // top-down over each district at a readable scale
  const districts = [
    ['housingN', -100, -125], ['housingS', -100, 125], ['commercial', 115, 0], ['industrial', 0, -10],
  ];
  for (const [name, cx, cz] of districts) {
    await page.evaluate(([cx, cz]) => {
      const { camera, controls } = window.__game;
      controls.target.set(cx, 0, cz);
      camera.position.set(cx, 200, cz + 2); // near-vertical
      controls.update();
    }, [cx, cz]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag7-top-${name}.png` });
  }

  // clearance audit: every ribbon vertex vs the surfaces below it
  const report = await page.evaluate(() => {
    const THREE = window.__game.THREE;
    const ray = new THREE.Raycaster();
    const classify = (o) => {
      const m = o.material;
      if (!m) return 'other';
      const src = m.map && m.map.image && m.map.image.src ? m.map.image.src.split('/').pop() : '';
      if (m.transparent && m.opacity === 0.3) return 'zone';
      if (o.isInstancedMesh) return 'instanced';
      if (o.isMesh && o.userData.segId !== undefined) return 'ribbon';
      if (o.isMesh && src === 'dirt.png') return 'skirt';
      if (src === 'grass.png') return 'terrain';
      return 'other';
    };
    const ribbons = [];
    window.__game.scene.traverse((o) => {
      if (o.isMesh && o.userData.segId !== undefined) ribbons.push(o);
    });
    const worst = { terrain: Infinity, zone: Infinity, terrainAt: null, zoneAt: null };
    let count = 0;
    for (const mesh of ribbons) {
      const pos = mesh.geometry.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        ray.set(new THREE.Vector3(v.x, v.y - 0.005, v.z), new THREE.Vector3(0, -1, 0));
        const targets = window.__game.scene.children.filter((c) => c.isMesh || c.isGroup || c.isInstancedMesh);
        const hits = ray.intersectObjects(targets, true)
          .filter((h) => (h.object.isMesh || h.object.isInstancedMesh) && h.object !== mesh);
        count++;
        for (const h of hits) {
          const kind = classify(h.object);
          const clearance = v.y - h.point.y;
          if (kind === 'terrain' && clearance < worst.terrain) {
            worst.terrain = clearance; worst.terrainAt = { x: +v.x.toFixed(1), z: +v.z.toFixed(1), seg: mesh.userData.segId };
          }
          if (kind === 'zone' && clearance < worst.zone) {
            worst.zone = clearance; worst.zoneAt = { x: +v.x.toFixed(1), z: +v.z.toFixed(1), seg: mesh.userData.segId };
          }
        }
      }
    }
    return { ribbons: ribbons.length, verts: count, worst };
  });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  server.close();
}
