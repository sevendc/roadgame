// Debug: isolate the water crosshatch artifact by toggling shader uniforms.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8936;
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
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

// look down at the river (move target too, or OrbitControls snaps back)
await page.evaluate(() => {
  const g = window.__game;
  g.controls.target.set(-190, -1, 20);
  g.camera.position.set(-260, 80, 150);
  g.controls.update();
});
await page.waitForTimeout(300);

const setU = (name, val) => page.evaluate(([n, v]) => {
  const g = window.__game;
  const mesh = g.cityFx.water.mesh;
  mesh.material.uniforms[n].value = v;
}, [name, val]);

await page.screenshot({ path: 'test/shots/water-0-baseline.png' });
await setU('uRippleStrength', 0);
await page.waitForTimeout(200);
await page.screenshot({ path: 'test/shots/water-1-noripple.png' });
await setU('uDistortion', 0);
await page.waitForTimeout(200);
await page.screenshot({ path: 'test/shots/water-2-nodistort.png' });
// disable reflection entirely: point uReflection at a 1x1 white? use uDistortion large? just set reflection mix via glancing... hack: set camera high straight down
await setU('uRippleStrength', 0.18);
await setU('uDistortion', 0.06);
await page.waitForTimeout(200);
await page.screenshot({ path: 'test/shots/water-3-restored.png' });

await browser.close();
server.close();
console.log('done');
