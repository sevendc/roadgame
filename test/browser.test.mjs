// Browser test: loads the real page in headless Chromium, captures console errors,
// builds roads with REAL mouse events, verifies simulation state, screenshots.
// Run: node test/browser.test.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
// ephemeral port: avoids collisions with anything else listening on a fixed port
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
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const errors = [];
let failed = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failed++; }
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('requestfailed', (req) => errors.push('requestfailed: ' + req.url()));

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  // 1. boot
  const booted = await page.evaluate(() => !!window.__game && !!window.__game.net);
  check('game booted (window.__game present)', booted);
  const before = await page.evaluate(() => window.__game.net.segments.size);
  check('locked district roads loaded', before > 30);

  // 2. no console/page errors so far
  check('no browser errors after boot', errors.length === 0);
  if (errors.length) errors.forEach((e) => console.error('   ', e));

  await page.screenshot({ path: 'test/shots/1-initial.png' });

  // 3. build a road with real mouse events: Housing North anchor (-60,-120) → east (80,-120)
  const playerCount = () => page.evaluate(() => [...window.__game.net.segments.values()].filter((s) => !s.locked).length);
  const a = await page.evaluate(() => window.__game.worldToScreen(-60, -120));
  const m = await page.evaluate(() => window.__game.worldToScreen(10, -120));
  const b = await page.evaluate(() => window.__game.worldToScreen(80, -120));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(m.x, m.y, { steps: 6 });
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.screenshot({ path: 'test/shots/2-preview.png' });
  await page.mouse.up();
  await page.waitForTimeout(300);

  const after = await playerCount();
  const built = await page.evaluate(() => {
    const g = window.__game;
    const seg = [...g.net.segments.values()].filter((s) => !s.locked).at(-1);
    return { costPaid: seg.costPaid, len: Math.hypot(seg.pts.at(-1).x - seg.pts[0].x, seg.pts.at(-1).z - seg.pts[0].z) };
  });
  const budget = await page.evaluate(() => window.__game.econ.budget);
  check('road committed via mouse drag', after === 1);
  console.log(`    (built ${built.len.toFixed(4)}m cost ${built.costPaid}, budget ${budget}, spent ${await page.evaluate(() => window.__game.econ.spent)})`);
  check('built segment is 140m costing 1120', built.len === 140 && built.costPaid === 1120);
  check('road spend charged (1120)', (await page.evaluate(() => window.__game.econ.spent)) === 1120);

  // 4. connect toward the Commercial anchor (80,-40): the drag lands on the
  //    district street x=80, so it gets trimmed at the nearest node (80,-80)
  //    → 40m for $320
  const c = await page.evaluate(() => window.__game.worldToScreen(80, -40));
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(c.x, c.y, { steps: 6 });
  await page.mouse.up();
  const d = await page.evaluate(() => window.__game.worldToScreen(20, -40));
  const e = await page.evaluate(() => window.__game.worldToScreen(20, -120));
  await page.mouse.move(d.x, d.y);
  await page.mouse.down();
  await page.mouse.move(e.x, e.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const spendAfter3 = await page.evaluate(() => window.__game.econ.spent);
  check('all three player roads built', (await playerCount()) >= 3);
  check('road spend consistent (1120 + 320 + 640)', spendAfter3 === 2080);

  // 4b. curved road: drag a chord from the Housing South anchor eastward and
  //     bend it with the mouse wheel while dragging (zoom is suspended).
  //     Wheel deltas are scaled by pixel distance (BEND_STEP per 100 px) with
  //     a per-event clamp, so this single -240 event bends ≈ +7.2 m.
  const segCountBeforeCurve = await page.evaluate(() => window.__game.net.segments.size);
  const f = await page.evaluate(() => window.__game.worldToScreen(-60, 120));
  const g = await page.evaluate(() => window.__game.worldToScreen(20, 120));
  await page.mouse.move(f.x, f.y);
  await page.mouse.down();
  await page.mouse.move(g.x, g.y, { steps: 6 });
  await page.mouse.wheel(0, -240); // 4 notches up → bend +24 m
  await page.waitForTimeout(100);
  await page.screenshot({ path: 'test/shots/4-curve-preview.png' });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const curve = await page.evaluate(() => {
    const segs = [...window.__game.net.segments.values()].filter((s) => !s.locked);
    const seg = segs.at(-1);
    return { n: seg.pts.length, len: Math.hypot(seg.pts.at(-1).x - seg.pts[0].x, seg.pts.at(-1).z - seg.pts[0].z) };
  });
  check('curved road committed as a sampled arc', curve.n > 10 && curve.len > 70);
  // trips can take ~30-60s through the junction chain — poll up to 45s more
  let state = null, maxFleet = 0;
  for (let i = 0; i < 45; i++) {
    state = await page.evaluate(() => {
      const g = window.__game;
      return {
        segs: g.net.segments.size,
        fleet: g.fleet.cars.length,
        trips: g.econ.trips,
        earned: g.econ.earned,
      };
    });
    maxFleet = Math.max(maxFleet, state.fleet);
    if (state.trips > 0 && i > 10) break; // let traffic accumulate a bit
    await page.waitForTimeout(1000);
  }
  state.fleet = maxFleet;
  check('cars are driving', state.fleet > 0);
  check('trips completed', state.trips > 0);
  console.log(`    (segments=${state.segs}, fleet=${state.fleet}, trips=${state.trips}, earned=$${state.earned})`);
  await page.screenshot({ path: 'test/shots/3-traffic.png' });

  // 6. M1.5 speech bubbles: unrouted demand shows waiting cars + destination
  //    bubbles; highway through-traffic keeps the fleet busy
  const waitingCars = await page.evaluate(() => window.__game.dem.waitingCars.length);
  check('waiting demand rendered as parked cars', waitingCars > 0);
  const bub = await page.evaluate(() => window.__game.bubbles.activeCount());
  check('speech bubbles visible above waiting cars', bub > 0);
  console.log(`    (waitingCars=${waitingCars}, bubbles=${bub})`);

  // 5. final: no browser errors at all
  check('no browser errors at end', errors.length === 0);
  if (errors.length) errors.forEach((e) => console.error('   ', e));
} finally {
  await browser.close();
  server.close();
}

if (failed || errors.length) { console.error(`\n${failed} failure(s)`); process.exit(1); }
console.log('\nBrowser test passed.');
