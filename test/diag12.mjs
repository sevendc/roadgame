// diag12: isolate the cover-up mechanism at the (-100,-160) crossing.
// Variants: (a) zone polygonOffset off, (b) skirts hidden, (c) both,
// each shot straight down + oblique. Run: node test/diag12.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8945;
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

  const setView = ([cx, cz, dist, elevDeg]) => page.evaluate(([cx, cz, dist, elevDeg]) => {
    const { camera, controls } = window.__game;
    const elev = (elevDeg * Math.PI) / 180;
    controls.target.set(cx, 0, cz);
    camera.position.set(cx, dist * Math.sin(elev), cz + dist * Math.cos(elev));
    controls.update();
  }, [cx, cz, dist, elevDeg]);

  const variant = async (name, fn) => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
    const info = await page.evaluate(fn);
    console.log(name, JSON.stringify(info));
    await setView([-100, -160, 60, 88]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag12-top-${name}.png` });
    await setView([-100, -160, 80, 35]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag12-oblique-${name}.png` });
  };

  await variant('baseline', () => 'ok');
  await variant('zone-no-offset', () => {
    let n = 0;
    window.__game.scene.traverse((o) => {
      if ((o.isMesh || o.isInstancedMesh) && o.material?.transparent && o.material?.opacity === 0.3) {
        o.material.polygonOffset = false; o.material.needsUpdate = true; n++;
      }
    });
    return { zones: n };
  });
  await variant('no-skirts', () => {
    let n = 0;
    window.__game.scene.traverse((o) => {
      if (o.isMesh && !o.isInstancedMesh && o.userData.segId === undefined && o.material?.map) {
        o.visible = false; n++;
      }
    });
    return { hidden: n };
  });
  await variant('both', () => {
    let z = 0, s = 0;
    window.__game.scene.traverse((o) => {
      if ((o.isMesh || o.isInstancedMesh) && o.material?.transparent && o.material?.opacity === 0.3) {
        o.material.polygonOffset = false; o.material.needsUpdate = true; z++;
      }
      if (o.isMesh && !o.isInstancedMesh && o.userData.segId === undefined && o.material?.map) {
        o.visible = false; s++;
      }
    });
    return { zones: z, hidden: s };
  });
} finally {
  await browser.close();
  server.close();
}
