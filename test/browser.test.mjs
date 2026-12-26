// Browser test: loads the real page in headless Chromium, captures console errors,
// builds roads with REAL mouse events, verifies simulation state, screenshots.
// G2: the district seeds place their cells randomly per session, so all build
// drags are planned AT RUNTIME from the live registry/anchors (in-page import
// of the real validators); a forced-growth step exercises the whole growth
// cascade (graph, roads, terrain, zones, buildings). `?seed=` pins the layout.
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

  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  // 1. boot
  const booted = await page.evaluate(() => !!window.__game && !!window.__game.net);
  check('game booted (window.__game present)', booted);
  const before = await page.evaluate(() => window.__game.net.segments.size);
  check('locked district roads loaded', before > 10);
  const layout = await page.evaluate(() => ({
    seed: window.__game.seed,
    cells: window.__game.districts.list.map((d) => `${d.name}@[${[...d.cells][0]}]`),
  }));
  console.log(`    (seed=${layout.seed}: ${layout.cells.join(', ')})`);

  // 2. no console/page errors so far
  check('no browser errors after boot', errors.length === 0);
  if (errors.length) errors.forEach((e) => console.error('   ', e));

  await page.screenshot({ path: 'test/shots/1-initial.png' });

  // helper (runs in page): plan a build from a district anchor in a direction
  // that passes BOTH the road-graph validator and the build-tool checks
  // (water/steepness/district band/building spots)
  const planBuild = (district, avoid) => page.evaluate(async ([district, avoid]) => {
    const g = window.__game;
    const { validateSegment } = await import('./js/core/roadgraph.js');
    const { validateAll } = await import('./js/ui/buildtools.js');
    const keys = g.net.anchors.get(district);
    const rects = g.districts.rects();
    const spots = g.buildings();
    for (const key of keys) {
      const n = g.graph.nodes.get(key);
      const a = { x: n.x, z: n.z };
      for (const len of [120, 80, 60]) {
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const b = { x: a.x + dx * len, z: a.z + dz * len };
          if (avoid && Math.abs(b.x - avoid.x) + Math.abs(b.z - avoid.z) < 40) continue;
          const v = validateSegment(g.net, a, b, 'street');
          if (!v.ok) continue;
          const pts = [];
          for (let s = 0; s <= len; s += 10) pts.push({ x: a.x + dx * s, z: a.z + dz * s });
          const va = validateAll(g.net, pts, 'street', spots, rects);
          if (va.ok) return { a, b, cost: v.cost, len };
        }
      }
    }
    return null;
  }, [district, avoid]);

  const drag = async (a, b) => {
    const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), a);
    const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), b);
    await page.mouse.move(s1.x, s1.y);
    await page.mouse.down();
    await page.mouse.move(s2.x, s2.y, { steps: 6 });
    await page.mouse.up();
  };

  // 3. build a road with real mouse events from a district anchor
  const playerCount = () => page.evaluate(() => [...window.__game.net.segments.values()].filter((s) => !s.locked).length);
  const plan1 = await planBuild('Housing North', null);
  check('a valid build direction exists from Housing North', !!plan1);
  await drag(plan1.a, plan1.b);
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
  check('built segment charged length × street rate', built.costPaid === Math.round(built.len) * 8);
  check('road spend charged', (await page.evaluate(() => window.__game.econ.spent)) === built.costPaid);

  // 4. curved road: drag a chord from another district and bend it with the
  //    mouse wheel while dragging (zoom is suspended).
  //    Wheel deltas are scaled by pixel distance (BEND_STEP per 100 px) with
  //    a per-event clamp, so this single -240 event bends ≈ +7.2 m.
  const segCountBeforeCurve = await page.evaluate(() => window.__game.net.segments.size);
  const plan2 = await planBuild('Housing South', plan1.b);
  check('a valid build direction exists from Housing South', !!plan2);
  const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan2.a);
  const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan2.b);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  await page.mouse.move(s2.x, s2.y, { steps: 6 });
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

  // 4b. a third road from another district; spend must equal the sum charged
  const plan3 = await planBuild('Commercial', plan2.b);
  check('a valid build direction exists from Commercial', !!plan3);
  await drag(plan3.a, plan3.b);
  await page.waitForTimeout(300);
  check('all three player roads built', (await playerCount()) >= 3);
  const spend = await page.evaluate(() => {
    const g = window.__game;
    return [...g.net.segments.values()].filter((s) => !s.locked)
      .reduce((sum, s) => sum + s.costPaid, 0);
  });
  check('road spend consistent (sum of charged segments)', (await page.evaluate(() => window.__game.econ.spent)) === spend);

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

  // 7. G2 growth cascade: force a district's growth meter over its need and
  //    wait for a growth tick (every 2 s) — the district must annex a cell,
  //    build its border streets and the render side must rebuild without errors
  const growthBefore = await page.evaluate(() => ({
    segs: window.__game.net.segments.size,
    cells: window.__game.districts.byName.get('Commercial').cells.size,
    cellsTotal: window.__game.districts.list.reduce((s, d) => s + d.cells.size, 0),
  }));
  await page.evaluate(() => window.__game.econ.arrivals.set('Commercial', 999));
  await page.waitForTimeout(4000);
  const growthAfter = await page.evaluate(() => ({
    segs: window.__game.net.segments.size,
    cells: window.__game.districts.byName.get('Commercial').cells.size,
    cellsTotal: window.__game.districts.list.reduce((s, d) => s + d.cells.size, 0),
  }));
  check('forced arrivals grew the district (cell annexed + streets built)',
    growthAfter.cells > growthBefore.cells && growthAfter.segs > growthBefore.segs);
  console.log(`    (growth: ${growthBefore.cellsTotal} → ${growthAfter.cellsTotal} cells, segments ${growthBefore.segs} → ${growthAfter.segs})`);
  await page.screenshot({ path: 'test/shots/5-grown.png' });

  // 5. final: no browser errors at all (incl. the growth rebuild cascade)
  check('no browser errors at end', errors.length === 0);
  if (errors.length) errors.forEach((e) => console.error('   ', e));
} finally {
  await browser.close();
  server.close();
}

if (failed || errors.length) { console.error(`\n${failed} failure(s)`); process.exit(1); }
console.log('\nBrowser test passed.');
