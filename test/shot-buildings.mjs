// Ad-hoc: close-up screenshots of the new buildings (not part of any suite).
// Run: node test/shot-buildings.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'text/plain' };

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

// orbit-into-district shots: place the camera near the ground inside each district
const shots = [
  { name: 'housing', cx: -100, cz: -125, r: 38, pitch: 0.55 },
  { name: 'commercial', cx: 115, cz: 0, r: 45, pitch: 0.6 },
  { name: 'industrial', cx: 0, cz: -10, r: 42, pitch: 0.55 },
];
for (const s of shots) {
  await page.evaluate(({ cx, cz, r, pitch }) => {
    const cam = window.__game.camera;
    const ctl = window.__game.controls;
    // position via spherical around a district center
    const target = new window.__game.THREE.Vector3(cx, 0, cz);
    const y = Math.sin(pitch) * r;
    const h = Math.cos(pitch) * r;
    cam.position.set(cx + h * 0.35, y + 6, cz + h);
    if (ctl.target !== undefined) ctl.target.copy(target);
    cam.lookAt(target);
  }, s);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `test/shots/bld-${s.name}.png` });
}
await browser.close();
server.close();
console.log('done');
