// diag9: high-res closeups of Housing North crossings, zones on/off.
// Run: node test/diag9.mjs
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

  const hideZones = (hide) => page.evaluate((hide) => {
    let n = 0;
    window.__game.scene.traverse((o) => {
      if ((o.isMesh || o.isInstancedMesh) && o.material?.transparent && o.material?.opacity === 0.3) {
        o.visible = !hide; n++;
      }
    });
    return n;
  }, hide);

  for (const mode of ['zonesOn', 'zonesOff']) {
    await hideZones(mode === 'zonesOff');
    // crossing (-100,-160): NW corner area of Housing North, from SSW at 60 deg
    await setView([-100, -160, 70, 55]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag9-x100160-${mode}.png` });
    // crossing (-100,-120) mid district
    await setView([-100, -120, 70, 55]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag9-x100120-${mode}.png` });
    // straight down over the top road
    await setView([-100, -160, 60, 88]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag9-top-x100160-${mode}.png` });
  }
  console.log('done');
} finally {
  await browser.close();
  server.close();
}
