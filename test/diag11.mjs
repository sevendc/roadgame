// diag11: force-debug colors (zone=red, skirt=green, ribbon=blue) and shoot the
// gap strip at (-100,-160) crossing. Also pixel-sample the original colors.
// Run: node test/diag11.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8944;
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
  await setView([-100, -160, 60, 88]);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test/shots/diag11-plain.png' });

  // color overrides
  await page.evaluate(() => {
    window.__game.scene.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      const m = o.material;
      if (!m) return;
      if (m.transparent && m.opacity === 0.3) { m.color.set(0xff0000); m.opacity = 0.85; m.map = null; m.needsUpdate = true; }
      else if (o.isMesh && o.userData.segId !== undefined) { m.color.set(0x0000ff); m.map = null; m.needsUpdate = true; }
      else if (o.isMesh && !o.isInstancedMesh && m.map?.image?.src?.endsWith('dirt.png')) { m.color.set(0x00ff00); m.map = null; m.needsUpdate = true; }
      if (o.isInstancedMesh) { o.material.color.set(0xffff00); o.material.map = null; o.material.needsUpdate = true; }
    });
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test/shots/diag11-debug.png' });

  // same view with shadows fully disabled (may need material recompile)
  await page.evaluate(() => {
    window.__game.scene.traverse((o) => { if (o.isMesh || o.isInstancedMesh) { o.receiveShadow = false; o.castShadow = false; } });
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test/shots/diag11-debug-noshadow.png' });
  console.log('done');
} finally {
  await browser.close();
  server.close();
}
