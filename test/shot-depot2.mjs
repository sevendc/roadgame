// ad-hoc screenshot (not part of any suite): close-up beauty shot of the
// depot garage from the street side (roll-up doors + livery + sign).
// Run: node test/shot-depot2.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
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
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  const place = async (tool) => {
    await page.click(`#toolbar button[data-tool="${tool}"]`);
    const spot = await page.evaluate(async (tool) => {
      const { canPlaceStation } = await import('/js/core/service.js');
      const g = window.__game;
      for (let x = -400; x <= 400; x += 10) {
        for (let z = -400; z <= 400; z += 10) {
          if (canPlaceStation(g.net, x, z, g.buildings()).ok) return { x, z };
        }
      }
      return null;
    }, tool);
    if (!spot) { console.log('no spot found'); process.exit(1); }
    await page.evaluate((s) => {
      const g = window.__game;
      g.controls.target.set(s.x, 0, s.z);
      g.camera.position.set(s.x + 30, 45, s.z + 50);
    }, spot);
    await page.waitForTimeout(300);
    const scr = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), spot);
    await page.mouse.click(scr.x, scr.y);
    await page.waitForTimeout(600);
    return spot;
  };
  await place('fuelStation');
  await place('depot');
  // camera on the STREET side of the depot, looking at the doors
  await page.evaluate(() => {
    const g = window.__game;
    const d = g.service.stations.find((s) => s.kind === 'depot');
    const dx = d.anchorPt.x - d.x, dz = d.anchorPt.z - d.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len; // lot +z direction (toward the street)
    g.controls.target.set(d.x + ux * 4, 2, d.z + uz * 4);
    g.camera.position.set(d.x + ux * 26 + (-uz) * 14, 11, d.z + uz * 26 + (ux) * 14);
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test/shots/15b-depot-doors.png' });
  console.log('saved test/shots/15b-depot-doors.png');
} finally {
  await browser.close();
  server.close();
}
