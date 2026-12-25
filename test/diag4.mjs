// diag: reproduce road z-fighting + gaps on district roads at various camera
// distances/elevations. Run: node test/diag4.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8937;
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

  // (cx,cz): look-at, dist: orbit distance, elevDeg: camera elevation above horizon
  const shot = async (name, cx, cz, dist, elevDeg) => {
    await page.evaluate(([cx, cz, dist, elevDeg]) => {
      const { camera, controls } = window.__game;
      const elev = (elevDeg * Math.PI) / 180;
      const horiz = dist * Math.cos(elev);
      controls.target.set(cx, 0, cz);
      camera.position.set(cx, dist * Math.sin(elev), cz + horiz);
      controls.update();
    }, [cx, cz, dist, elevDeg]);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test/shots/diag4-${name}.png` });
    console.log('shot', name);
  };

  // Housing North district center (-100,-120): zoom sequence at 30° elevation
  await shot('hn-d60-e30', -100, -120, 60, 30);
  await shot('hn-d150-e30', -100, -120, 150, 30);
  await shot('hn-d300-e30', -100, -120, 300, 30);
  await shot('hn-d600-e30', -100, -120, 600, 30);
  await shot('hn-d1100-e30', -100, -120, 1100, 30);
  // grazing angles at mid distance (worst case for depth precision)
  await shot('hn-d300-e10', -100, -120, 300, 10);
  await shot('hn-d600-e10', -100, -120, 600, 10);
  await shot('hn-d600-e5', -100, -120, 600, 5);
  // default camera view for reference
  await shot('hn-default', -100, -120, 470, 35);
  // close-ups of junctions to look for gaps: 4-way crossing + district corner
  await shot('junction-4way', -140, -120, 90, 40);
  await shot('district-corner', -140, -80, 90, 40);
  await shot('industrial-dirt', 0, -10, 120, 35);
} finally {
  await browser.close();
  server.close();
}
