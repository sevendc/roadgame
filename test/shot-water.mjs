// One-off visual check of the shader water: aims the camera at the river and
// the lake, lets the waves animate, saves screenshots.
// Run: node test/shot-water.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8932;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);

  // lake close-up (reflection + see-through + glitter check)
  await page.evaluate(() => {
    const controls = window.__game.controls;
    controls.target.set(235, -2, 175);
    window.__game.camera.position.set(140, 90, 80);
    controls.update();
  });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: 'test/shots/water-lake.png' });

  // river from the default-style angle (bands + shore blending check)
  await page.evaluate(() => {
    const controls = window.__game.controls;
    controls.target.set(-180, -2, 200);
    window.__game.camera.position.set(-330, 110, 330);
    controls.update();
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test/shots/water-river.png' });

  // low glancing angle: reflections of the world should appear on the surface
  await page.evaluate(() => {
    const controls = window.__game.controls;
    controls.target.set(235, 30, 175);
    window.__game.camera.position.set(370, 10, 300);
    controls.update();
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test/shots/water-glancing.png' });

  // diagnostic: crank the reflection floor so world reflections dominate
  await page.evaluate(() => {
    const u = window.__game.cityFx.water.mesh.material.uniforms;
    u.uReflFloor.value = 0.85;
    u.uSpecStrength.value = 0;
    u.uRippleStrength.value = 0.1;
  });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'test/shots/water-refl-diag.png' });

  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no errors');
} finally {
  await browser.close();
  server.close();
}
