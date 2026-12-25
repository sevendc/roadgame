// Watch the fleet on a fresh load: log every car id that appears or vanishes,
// with its last known position/type/mode, to find what pops in and out.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8948;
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
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });

// instrument: snapshot the fleet every 500ms in-page, diff against previous
await page.evaluate(() => {
  const g = window.__game;
  window.__diag = { prev: new Map(), events: [] };
  g.__diagTimer = setInterval(() => {
    const d = window.__diag;
    const now = new Map();
    for (const car of g.fleet.cars) {
      now.set(car.id, {
        type: car.type, mode: car.mode, exitTrip: !!car.exitTrip,
        x: +car.x.toFixed(1), z: +car.z.toFixed(1),
        destDistrict: car.destDistrict ?? null,
      });
    }
    for (const [id, s] of d.prev) {
      if (!now.has(id)) d.events.push({ ev: 'despawn', id, ...s, simT: +g.fleet.simT.toFixed(1) });
    }
    for (const [id, s] of now) {
      if (!d.prev.has(id)) d.events.push({ ev: 'spawn', id, ...s, simT: +g.fleet.simT.toFixed(1) });
    }
    d.prev = now;
  }, 500);
});

// let it run ~45 sim seconds
await page.waitForTimeout(45000);

const report = await page.evaluate(() => {
  clearInterval(window.__diagTimer);
  const d = window.__diag;
  const events = d.events;
  const despawns = events.filter((e) => e.ev === 'despawn');
  const spawns = events.filter((e) => e.ev === 'spawn');
  const g = window.__game;
  const summary = {
    totalEvents: events.length,
    despawns: despawns.length,
    spawns: spawns.length,
    fleetSize: g.fleet.cars.length,
    waiting: g.dem.waiting.length,
    unserved: g.dem.unserved,
    simT: +g.fleet.simT.toFixed(1),
  };
  // despawn locations clustered: are they in districts? (district bounds from net)
  return { summary, despawnSamples: despawns.slice(0, 40), spawnSamples: spawns.slice(0, 40) };
});
console.log(JSON.stringify(report, null, 1));
await browser.close();
server.close();
