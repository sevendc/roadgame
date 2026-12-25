// Ad-hoc: close-up screenshots of the new vehicles (not part of any suite).
// Run: node test/shot-cars.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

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
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
await page.waitForFunction('!!window.__game');
await page.waitForTimeout(4000); // let traffic build up

// low camera over a street with parked cars + traffic
const shots = [
  { name: 'street', cx: -100, cz: -120, r: 70, pitch: 0.75 },
  { name: 'roadside', cx: -60, cz: -140, r: 62, pitch: 1.05 },
];
for (const s of shots) {
  await page.evaluate(({ cx, cz, r, pitch }) => {
    const cam = window.__game.camera;
    const ctl = window.__game.controls;
    const h = Math.cos(pitch) * r;
    ctl.target.set(cx, 0.5, cz);
    cam.position.set(cx + h * 0.25, Math.sin(pitch) * r, cz + h);
    ctl.update();
  }, s);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `test/shots/car-${s.name}.png` });
}
await browser.close();
server.close();
console.log('done');
