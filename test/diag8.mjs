// diag8: fine scan of road footprints — for each district road, raycast down
// across its expected ribbon footprint and report where ribbon is missing.
// Run: node test/diag8.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8941;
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

  const scan = await page.evaluate(() => {
    const THREE = window.__game.THREE;
    const ray = new THREE.Raycaster();
    const targets = window.__game.scene.children.filter((c) => c.isMesh || c.isGroup || c.isInstancedMesh);
    const hasRibbon = (x, z) => {
      ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
      return ray.intersectObjects(targets, true).some((h) => h.object.isMesh && h.object.userData.segId !== undefined);
    };
    const out = [];
    // Housing North horizontals (z=-160,-120,-80) and verticals (x=-140,-100,-60)
    const report1D = (label, fixed, isZ, from, to, offsets) => {
      let runs = [];
      let cur = null;
      for (let t = from; t <= to; t += 1) {
        for (const off of offsets) {
          const x = isZ ? t : fixed + off;
          const z = isZ ? fixed + off : t;
          const ok = hasRibbon(x, z);
          if (!ok) {
            if (!cur) runs.push(cur = []);
            cur.push(isZ ? `x=${t}@${off > 0 ? 'S' : 'N'}` : `z=${t}@${off > 0 ? 'E' : 'W'}`);
          } else cur = null;
        }
      }
      if (runs.length) out.push(`${label}: missing at ${runs.map((r) => r[0] + (r.length > 1 ? `..${r.at(-1)} (${r.length}m)` : '')).join(', ')}`);
    };
    // horizontal roads: scan along x, probe at z offsets ±3.5 (inner edge zone)
    report1D('HN top z=-160', -160, true, -150, -50, [-4.7, 4.7]);
    report1D('HN mid z=-120', -120, true, -150, -50, [-4.7, 4.7]);
    report1D('HN bot z=-80', -80, true, -150, -50, [-4.7, 4.7]);
    // vertical roads: scan along z, probe at x offsets ±3.5
    report1D('HN v x=-140', -140, false, -170, -80, [-4.7, 4.7]);
    report1D('HN v x=-100', -100, false, -170, -80, [-4.7, 4.7]);
    report1D('HN v x=-60', -60, false, -170, -80, [-4.7, 4.7]);
    return out;
  });
  console.log(scan.join('\n'));
} finally {
  await browser.close();
  server.close();
}
