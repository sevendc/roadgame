// ad-hoc screenshot (not part of any suite): place a station with the real
// tool click, zoom in, and capture the asphalt apron + driveway ribbon.
// Run: node test/shot-station.mjs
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
  // build a connector so there's a long straight street to place beside
  await page.evaluate(() => {
    const g = window.__game;
    const a = g.net.anchors.get('Housing North')[0];
    const b = g.net.anchors.get('Commercial')[0];
    const { addSegment } = null ?? {};
    // use the live build path instead: pick any long unlocked segment's side
  });
  await page.click('#toolbar button[data-tool="fuelStation"]');
  const spot = await page.evaluate(async () => {
    const g = window.__game;
    const { canPlaceStation } = await import('./js/core/service.js');
    for (let x = -400; x <= 400; x += 10) {
      for (let z = -400; z <= 400; z += 10) {
        if (canPlaceStation(g.net, x, z, g.buildings()).ok) return { x, z };
      }
    }
    return null;
  });
  if (!spot) { console.log('no spot found'); process.exit(1); }
  // aim the camera AT the spot first so the click lands on it
  await page.evaluate((s) => {
    const g = window.__game;
    g.controls.target.set(s.x, 0, s.z);
    g.camera.position.set(s.x + 30, 45, s.z + 50);
  }, spot);
  await page.waitForTimeout(300);
  const scr = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), spot);
  await page.mouse.click(scr.x, scr.y);
  await page.waitForTimeout(600);
  // close-up on the placed station (lot + driveway + road)
  await page.evaluate(() => {
    const g = window.__game;
    const st = g.service.stations[0];
    g.controls.target.set(st.anchorPt.x, 1, st.anchorPt.z);
    g.camera.position.set(st.x - 6, 22, st.z + 30);
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test/shots/13-asphalt.png' });
  // select the station → service-stats panel
  await page.click('#toolbar button[data-tool="select"]');
  await page.waitForTimeout(200);
  const scr2 = await page.evaluate(() => {
    const s = window.__game.service.stations[0];
    return window.__game.worldToScreen(s.x, s.z);
  });
  await page.mouse.click(scr2.x, scr2.y);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test/shots/14-station-stats.png' });
  console.log('saved test/shots/13-asphalt.png + test/shots/14-station-stats.png');
} finally {
  await browser.close();
  server.close();
}
