// ad-hoc screenshot (not part of any suite): unlock the depot with a station,
// place the depot with the real tool click, zoom in, and capture the garage
// (roll-up doors, livery, sign) + the inspector's depot panel.
// Run: node test/shot-depot.mjs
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

  // helper: place a lot with the real tool click at the first valid spot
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

  // the depot tool must be locked before the first station
  const locked = await page.evaluate(() => document.getElementById('depotbtn')?.disabled);
  console.log('depot button locked at boot:', locked);
  await place('fuelStation'); // unlocks the depot
  const depot = await place('depot');
  console.log('depot placed at', depot);
  const unlocked = await page.evaluate(() => document.getElementById('depotbtn')?.disabled);
  console.log('depot button locked after station:', unlocked);

  // close-up on the placed depot (garage doors face the driveway/road)
  await page.evaluate(() => {
    const g = window.__game;
    const d = g.service.stations.find((s) => s.kind === 'depot');
    g.controls.target.set(d.anchorPt.x, 1, d.anchorPt.z);
    g.camera.position.set(d.x - 6, 20, d.z + 32);
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test/shots/15-depot.png' });
  // select the depot → inspector panel
  await page.click('#toolbar button[data-tool="select"]');
  await page.waitForTimeout(200);
  const scr2 = await page.evaluate(() => {
    const d = window.__game.service.stations.find((s) => s.kind === 'depot');
    return window.__game.worldToScreen(d.x, d.z);
  });
  await page.mouse.click(scr2.x, scr2.y);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test/shots/16-depot-stats.png' });
  console.log('saved test/shots/15-depot.png + test/shots/16-depot-stats.png');
} finally {
  await browser.close();
  server.close();
}
