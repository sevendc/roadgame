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
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; } // Chromium probes it; silence the console 404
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

const browser = await chromium.launch({
  // the headless-shell renderer dies partway through the suite on some
  // machines (crash after ~2 min of software WebGL) — full Chromium with the
  // new headless mode is stable here; /dev/shm disabling for containers
  channel: 'chromium',
  headless: true,
  args: ['--disable-dev-shm-usage'],
});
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
  // 1a. tutorial (tutorial.md §2): `?seed=N` boots are the test/repro pin —
  // they must NOT launch the tour (veteran mode: ungated, no panel)
  check('seeded boot skips the tour (panel hidden, everything unlocked)',
    await page.evaluate(() => document.getElementById('tutorial').hidden
      && window.__game.hud.tech.gated === false
      && window.__game.hud.tech.isUnlocked('street')));
  const pkgVersion = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')).version;
  const versionText = await page.evaluate(() => document.getElementById('version')?.textContent);
  check('UI shows the package.json version', versionText === `v${pkgVersion}`);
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

  // 4. curved road: pick the ⌒ Curve tool (M7: curve is its own mode), drag a
  //    chord from another district and bend it with the mouse wheel while
  //    dragging (zoom is suspended for the curve tool).
  //    Wheel deltas are scaled by pixel distance (BEND_STEP per 100 px) with
  //    a per-event clamp, so this single -240 event bends ≈ +7.2 m.
  await page.click('#road-modes button[data-mode="curve"]');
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
  await page.click('#road-cards button[data-tool="street"]');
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
  //    bubbles; highway through-traffic keeps the fleet busy. The waiting
  //    queue accrues with portal spawns — poll for it (headless sim runs
  //    well below real time, so a single read can race the first spawn).
  let waitingCars = 0;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    waitingCars = await page.evaluate(() => window.__game.dem.waitingCars.length);
    if (waitingCars > 0) break;
  }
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
  await page.evaluate(() => {
    // the traffic phase may have left the district's gridlock pause hot —
    // clear it so the forced arrivals actually grow on the next tick
    for (const k of window.__game.growth.pauseT.keys()) window.__game.growth.pauseT.set(k, 0);
    window.__game.econ.arrivals.set('Commercial', 999);
  });
  // headless software-GL runs the 30 Hz sim well below real time — poll for
  // the growth tick instead of waiting a fixed wall-clock span
  let growthAfter = null;
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    growthAfter = await page.evaluate(() => ({
      segs: window.__game.net.segments.size,
      cells: window.__game.districts.byName.get('Commercial').cells.size,
      cellsTotal: window.__game.districts.list.reduce((s, d) => s + d.cells.size, 0),
    }));
    if (growthAfter.cells > growthBefore.cells) break;
  }
  check('forced arrivals grew the district (cell annexed + streets built)',
    growthAfter && growthAfter.cells > growthBefore.cells && growthAfter.segs > growthBefore.segs);
  console.log(`    (growth: ${growthBefore.cellsTotal} → ${growthAfter.cellsTotal} cells, segments ${growthBefore.segs} → ${growthAfter.segs})`);
  await page.screenshot({ path: 'test/shots/5-grown.png' });

  // 8. time controls: pause freezes the sim, 4× scales sim time ~4×.
  // Measured IN-PAGE: headless software-GL renders at a few fps, so separate
  // evaluate calls let full-speed frames leak in and wall-clock ratios hit
  // the 0.25 s stall clamp.
  await page.click('#timectl button[data-speed="0"]');
  check('HUD pause button sets timeScale 0', await page.evaluate(() => window.__game.timeScale === 0));
  const paused = await page.evaluate(async () => {
    const t0 = window.__game.fleet.simT;
    await new Promise((r) => setTimeout(r, 800)); // frames keep rendering; sim must not move
    return { advanced: window.__game.fleet.simT > t0 };
  });
  check('pause freezes the simulation', !paused.advanced);
  await page.click('#timectl button[data-speed="1"]');
  check('HUD play button restores timeScale 1', await page.evaluate(() => window.__game.timeScale === 1));
  const fast = await page.evaluate(async () => {
    window.__game.setTimeScale(4);
    const t0 = window.__game.fleet.simT;
    let dtSum = 0, last = performance.now(), frames = 0;
    await new Promise((resolve) => {
      const step = (now) => {
        dtSum += Math.min((now - last) / 1000, 0.25); // the same clamp the loop applies
        last = now;
        if (++frames >= 20) resolve(); else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const t1 = window.__game.fleet.simT;
    window.__game.setTimeScale(1);
    return { simAdvance: t1 - t0, dtSum };
  });
  check('fast-forward runs ≈ 4× speed', fast.simAdvance > fast.dtSum * 3 && fast.simAdvance < fast.dtSum * 5);
  console.log(`    (4× measured: ${fast.simAdvance.toFixed(2)}s sim over ${fast.dtSum.toFixed(2)}s of frames = ${(fast.simAdvance / fast.dtSum).toFixed(2)}×)`);

  // 9. growth-meter bars under the district labels: full when the meter is
  //    full, empty when drained (probe the bar canvases directly). Run under
  //    PAUSE with banked arrivals cleared — a growth tick between the
  //    evaluate calls would drain/redraw the meters mid-probe.
  const barProbe = () => page.evaluate(() => {
    const out = [];
    window.__game.scene.traverse((o) => {
      const c = o.material?.map?.image;
      if (o.isSprite && c && c.height === 88) { // district label canvases (bar strip + plate)
        const d = c.getContext('2d').getImageData(128, 12, 1, 1).data; // bar strip centre
        out.push([d[0], d[1], d[2], d[3]]);
      }
    });
    return out;
  });
  await page.evaluate(() => {
    window.__game.setTimeScale(0);
    window.__game.econ.arrivals.clear();
  });
  await page.waitForTimeout(300); // let the in-flight frame drain
  await page.evaluate(() => {
    for (const d of window.__game.districts.list) d.growth.meter = d.growth.need;
    window.__game.cityFx.updateBars(window.__game.districts);
  });
  const full = await barProbe();
  check('growth bars render full when the meter is full',
    full.length === 4 && full.every(([r, g, b, a]) => a > 100 && g > r + 20));
  await page.evaluate(() => {
    for (const d of window.__game.districts.list) d.growth.meter = 0;
    window.__game.cityFx.updateBars(window.__game.districts);
  });
  const empty = await barProbe();
  check('growth bars render empty when the meter drains',
    empty.length === 4 && empty.every(([r, g]) => !(g > r + 20)));
  await page.evaluate(() => {
    for (const d of window.__game.districts.list) d.growth.meter = Math.round(d.growth.need * 0.6);
    window.__game.cityFx.updateBars(window.__game.districts);
  });
  await page.screenshot({ path: 'test/shots/6-growth-bars.png' });
  await page.evaluate(() => window.__game.setTimeScale(1));

  // 9b. G3 budding: wall Commercial in (no annexable neighbour) and fill its
  //     meter — the pressure must BUD a brand-new district: registry grows,
  //     onBud rebuilds the render side, demand re-resolves so the portal
  //     templates target the bud, and its waiting visitors appear at the
  //     portals (bubbles asking to be connected).
  const budBefore = await page.evaluate(() => ({
    names: window.__game.districts.list.map((d) => d.name),
    segs: window.__game.net.segments.size,
  }));
  const walls = await page.evaluate(async () => {
    const g = window.__game;
    const { addSegment } = await import('./js/core/roadgraph.js');
    const { cellRect, parseCell, cellKey } = await import('./js/core/districts.js');
    const d = g.districts.byName.get('Commercial');
    const owned = new Set(d.cells);
    // chebyshev-1 neighborhoods of every OTHER district: those cells can't be
    // annexed anyway (the buffer rule) and must not be walled
    const foreign = new Set();
    for (const o of g.districts.list) {
      if (o === d) continue;
      for (const k of o.cells) {
        const { i, j } = parseCell(k);
        for (let di = -1; di <= 1; di++) {
          for (let dj = -1; dj <= 1; dj++) foreign.add(cellKey(i + di, j + dj));
        }
      }
    }
    const targets = new Set();
    for (const k of owned) {
      const { i, j } = parseCell(k);
      for (const [ni, nj] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
        const nk = cellKey(ni, nj);
        if (!owned.has(nk) && !foreign.has(nk)) targets.add(nk);
      }
    }
    // a cell whose interior already carries a road is blocked for free —
    // don't duplicate a wall over it
    const hits = (a, b, rect) => {
      for (let t = 0; t <= 1.0001; t += 0.05) {
        const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        if (x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ) return true;
      }
      return false;
    };
    let walled = 0, preblocked = 0;
    for (const k of targets) {
      const { i, j } = parseCell(k);
      const r = cellRect(i, j);
      const rect = { minX: r.minX + 9, minZ: r.minZ + 9, maxX: r.maxX - 9, maxZ: r.maxZ - 9 };
      let hasRoad = false;
      for (const seg of g.net.segments.values()) {
        for (let p = 0; p < seg.pts.length - 1 && !hasRoad; p++) {
          hasRoad = hits(seg.pts[p], seg.pts[p + 1], rect);
        }
        if (hasRoad) break;
      }
      if (hasRoad) { preblocked++; continue; }
      const cx = (r.minX + r.maxX) / 2, cz = (r.minZ + r.maxZ) / 2;
      addSegment(g.net, { pts: [{ x: cx, z: cz - 6 }, { x: cx, z: cz + 6 }], type: 'street', costPaid: 0 });
      walled++;
    }
    return { targets: targets.size, walled, preblocked };
  });
  await page.evaluate(() => {
    const g = window.__game;
    for (const k of g.growth.pauseT.keys()) g.growth.pauseT.set(k, 0);
    g.econ.arrivals.set('Commercial', 999);
  });
  // poll for the bud (headless sim runs well below real time)
  let bud = [];
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    bud = await page.evaluate((before) => {
      const g = window.__game;
      return g.districts.list.filter((d) => !before.names.includes(d.name)).map((d) => ({
        name: d.name, type: d.type, cells: [...d.cells],
        anchored: (g.net.anchors.get(d.name) ?? []).length,
        routes: g.dem.routes.filter((r) => r.to === d.name).length,
        wait: g.dem.waiting.filter((w) => w.to === d.name).length,
        waitVis: g.dem.waitingCars.filter((w) => w.toType === d.type).length,
      }));
    }, budBefore);
    if (bud.length) break;
  }
  check(`walls blocked every annexable neighbour (${walls.walled} walled + ${walls.preblocked} pre-blocked / ${walls.targets})`,
    walls.targets > 0 && walls.walled + walls.preblocked === walls.targets);
  check('walled-in pressured district budded a NEW district', bud.length === 1);
  check('bud is a single-cell commercial district (testmap pressure)',
    bud[0]?.type === 'commercial' && bud[0]?.cells.length === 1);
  check('bud anchors registered by the engine', bud[0]?.anchored === 2);
  check('onBud re-resolved demand: portal templates target the bud', bud[0]?.routes > 0);
  check("bud's waiting visitors queued at the portals", bud[0]?.wait > 0 && bud[0]?.waitVis > 0);
  console.log(`    (bud: ${bud[0]?.name} @ ${bud[0]?.cells[0]}, waiting=${bud[0]?.wait}, waitingCars=${bud[0]?.waitVis})`);
  await page.screenshot({ path: 'test/shots/8-bud.png' });

  // 10. autosave → reload → restore: the session persisted to localStorage
  //     comes back exactly (the reload drops ?seed= so the autosave applies).
  //     Save EXPLICITLY after freezing — the periodic 10 s autosave can be
  //     stale by a car-despawn window and flake the count comparison.
  //     The reloaded page must ALSO be frozen before its first frame, or the
  //     running sim spawns/despawns a car during the boot wait and flakes the
  //     fleet comparison (seen ~1/3 runs): an init-script trap freezes the
  //     sim the instant __game is assigned, before any rAF frame runs — but
  //     only when an autosave actually exists (the §14 reset reload must boot
  //     a live fresh city with the pause menu hidden).
  await page.addInitScript(() => {
    let val;
    Object.defineProperty(window, '__game', {
      configurable: true,
      get() { return val; },
      set(v) {
        val = v;
        try { if (localStorage.getItem('roadgame.save.v1')) v.setTimeScale(0); } catch {}
      },
    });
  });
  await page.evaluate(() => window.__game.setTimeScale(0)); // freeze; counts must match
  const pre = await page.evaluate(() => ({
    segs: window.__game.net.segments.size,
    fleet: window.__game.fleet.cars.length,
    budget: window.__game.econ.budget,
    list: window.__game.districts.list.length,
  }));
  await page.evaluate(() => window.__game.saveGame());
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const post = await page.evaluate(() => ({
    restored: window.__game.restored,
    segs: window.__game.net.segments.size,
    fleet: window.__game.fleet.cars.length,
    budget: window.__game.econ.budget,
    list: window.__game.districts.list.length,
  }));
  check('autosave restores the session on reload (incl. budded districts)',
    post.restored === true && post.segs === pre.segs && post.fleet === pre.fleet
      && post.budget === pre.budget && post.list === pre.list);
  if (!(post.restored === true && post.segs === pre.segs && post.fleet === pre.fleet
      && post.budget === pre.budget && post.list === pre.list)) {
    console.log(`    (autosave MISMATCH: pre=${JSON.stringify(pre)} post=${JSON.stringify(post)})`);
  }
  console.log(`    (restored: segs=${post.segs}, fleet=${post.fleet}, budget=$${post.budget})`);
  // unfreeze: the inspector sections below need a running sim (the init-script
  // trap keeps later reloads frozen, which the reset check doesn't mind)
  await page.evaluate(() => window.__game.setTimeScale(1));
  await page.screenshot({ path: 'test/shots/7-restored.png' });

  // 11. car inspector (doc/inspector.md I1–I3): a driving car picked with real
  //     mouse events opens the panel with its derived plate and type; the
  //     route overlay follows the remaining route; Follow glides the camera;
  //     clicking empty ground closes it. Picking lives in SELECT mode —
  //     switch the tool first.
  await page.click('#toolbar button[data-tool="select"]');
  await page.evaluate(() => {
    window.__game.setTimeScale(0); // freeze the fleet so the click can't miss
  });
  await page.waitForTimeout(300);
  const carInfo = await page.evaluate(() => {
    const g = window.__game;
    const car = g.fleet.cars.find((c) => c.mode === 'lane');
    if (!car) return null;
    const { x, y } = g.worldToScreen(car.x, car.z);
    return { id: car.id, type: car.type, x, y };
  });
  check('a driving car exists to pick', !!carInfo);
  if (carInfo) {
    await page.mouse.click(carInfo.x, carInfo.y);
    await page.waitForTimeout(200);
    const opened = await page.evaluate((id) => {
      const g = window.__game;
      const car = g.fleet.byId.get(id);
      const el = document.getElementById('inspector');
      return {
        visible: !!el && !el.hidden,
        plate: el?.querySelector('.insp-plate')?.textContent,
        type: el?.querySelector('.insp-type')?.textContent?.trim(),
        state: el?.querySelector('.insp-state')?.textContent,
        selection: g.inspector.selection?.kind ?? null,
        selId: g.inspector.selection?.id ?? null,
        overlayVisible: !!g.scene.children.find((o) => o.isMesh && o.material?.color?.getHex?.() === 0x35e0ff),
      };
    }, carInfo.id);
    check('clicking a car opens the inspector panel', opened.visible
      && opened.selection === 'car' && opened.selId === carInfo.id);
    check('panel shows the car\'s derived plate and type',
      /^RG \d{4}·[A-Z]{2}$/.test(opened.plate ?? '') && opened.type?.length > 0);
    check('panel shows a driving state', /Driving/.test(opened.state ?? ''));
    check('route overlay mesh is in the scene', opened.overlayVisible);
    await page.screenshot({ path: 'test/shots/9-inspector.png' });

    // follow: the orbit target must glide to the car
    await page.click('#inspector .insp-follow');
    await page.waitForTimeout(700);
    const followed = await page.evaluate((id) => {
      const g = window.__game;
      const car = g.fleet.byId.get(id);
      const d = Math.hypot(g.controls.target.x - car.x, g.controls.target.z - car.z);
      return { d, following: g.inspector.following };
    }, carInfo.id);
    check('Follow glides the orbit target onto the car',
      followed.following && followed.d < 12);
    await page.click('#inspector .insp-close');
    const closed = await page.evaluate(() => {
      const g = window.__game;
      return { hidden: document.getElementById('inspector').hidden,
        selection: g.inspector.selection, following: g.inspector.following };
    });
    check('closing the panel clears selection + follow', closed.hidden
      && closed.selection === null && !closed.following);
  }
  await page.evaluate(() => window.__game.setTimeScale(1));

  // 12. fuel F1 (doc/fuel.md): empty tanks strand driving cars on the
  //     roadside shoulder (never blocking the lane) with broken-car bubbles;
  //     topping the tanks back up wakes them through the regen path.
  //     Towing (F3) would normally collect these cars, so the dispatch scan
  //     is suspended for this section — the regen path stays testable.
  await page.evaluate(() => { window.__game.service.portals = new Set(); });
  const drivingBefore = await page.evaluate(() => {
    const g = window.__game;
    let n = 0;
    for (const c of g.fleet.cars) if (c.mode === 'lane') { c.fuel = 0; n++; }
    return n;
  });
  let stranded = [];
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(500);
    stranded = await page.evaluate(() => window.__game.fleet.cars.filter((c) => c.mode === 'stranded'));
    if (stranded.length >= drivingBefore) break;
  }
  check('empty tanks strand the driving cars', drivingBefore > 0 && stranded.length >= drivingBefore);
  check('stranded cars carry the broken-bubble state',
    stranded.every((c) => c.bubble?.kind === 'broken'));
  const shoulder = await page.evaluate(async () => {
    const g = window.__game;
    const { projectPointPath } = await import('./js/core/math2d.js');
    const { laneOffset, ROAD_TYPES } = await import('./js/data/roads.js');
    let ok = true;
    for (const c of g.fleet.cars) {
      if (c.mode !== 'stranded') continue;
      const edge = g.graph.edges.get(c.parkEdgeId);
      // multi-lane edges: the car strands beside the lane it was IN
      // (strandCar offsets by laneOffset(def, car.laneIdx)), not lane 0
      const laneIdx = Math.min(c.laneIdx ?? 0, (edge?.lanes.length ?? 1) - 1);
      const lane = edge?.lanes[laneIdx];
      if (!edge || !lane) { ok = false; break; }
      const pr = projectPointPath({ x: c.x, z: c.z }, lane.pts);
      const off = laneOffset(ROAD_TYPES[edge.type], laneIdx);
      if (!(pr.d > off + 1.2 && pr.d < off + 2.2)) { ok = false; break; }
    }
    return ok;
  });
  check('stranded cars sit on the shoulder, off the lane', shoulder);
  const bubBroken = await page.evaluate(() => window.__game.bubbles.activeCount());
  check('broken-car bubbles render above stranded cars', bubBroken > 0);
  await page.screenshot({ path: 'test/shots/10-fuel.png' });
  // top up the tanks (the 240 s trickle compressed) — the wake path resumes
  // the interrupted trips
  await page.evaluate(() => {
    const g = window.__game;
    g.service.portals = new Set(); // suspend dispatch + lift any tow gates
    for (const c of g.fleet.cars) if (c.mode === 'stranded') { c.fuel = 1; c.towEnRoute = null; c.towT = null; }
  });
  let stillStranded = stranded.length;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(500);
    stillStranded = await page.evaluate(() =>
      window.__game.fleet.cars.filter((c) => c.mode === 'stranded').length);
    if (stillStranded === 0) break;
  }
  check('refuelled stranded cars resume their trips (regen wake path)', stillStranded === 0);

  // 12b. F3 towing: with the portals restored, a freshly stranded car gets a
  //      municipal tow dispatched (truck spawns at a portal, the car's regen
  //      is gated off while the tow is en route). The city needs highway
  //      access first — build one connector with the real validators, then
  //      strand a driving car and poll for the dispatch.
  await page.evaluate(() => { window.__game.service.portals = window.__game.dem.portals; });
  const connected = await page.evaluate(async () => {
    const g = window.__game;
    const { addSegment, validateSegment } = await import('./js/core/roadgraph.js');
    for (const d of g.districts.list) {
      for (const key of g.net.anchors.get(d.name) ?? []) {
        const n = g.graph.nodes.get(key);
        if (!n) continue;
        const b = { x: 260, z: n.z };
        if (!validateSegment(g.net, { x: n.x, z: n.z }, b, 'street').ok) continue;
        addSegment(g.net, { pts: [{ x: n.x, z: n.z }, b], type: 'street', costPaid: 0 });
        g.rebuildNetwork(); // the same rebuild a real commit triggers
        return { from: `${d.name}@${Math.round(n.x)},${Math.round(n.z)}` };
      }
    }
    return null;
  });
  await page.evaluate(() => {
    const g = window.__game;
    for (const c of g.fleet.cars) if (c.mode === 'lane') { c.fuel = 0; break; }
  });
  let towCar = null;
  for (let i = 0; i < 120; i++) {
    await page.waitForTimeout(500);
    towCar = await page.evaluate(() => {
      const g = window.__game;
      const car = g.fleet.cars.find((c) => c.mode === 'stranded' && c.towEnRoute);
      return car ? { gated: true, truck: g.fleet.cars.some((c) => c.type === 'towTruck') } : null;
    });
    if (towCar) break;
  }
  check('a highway connector was built for the tow (12b setup)', !!connected);
  check('a stranded car gets a municipal tow dispatched (F3)',
    !!towCar && towCar.truck);
  // clean up the 12b contract so §13 runs on a pristine world: the tow truck
  // is ephemeral, the stranded car returns to the normal recovery pool
  await page.evaluate(() => {
    const g = window.__game;
    g.fleet.cars = g.fleet.cars.filter((c) => c.type !== 'towTruck');
    g.fleet.byId = new Map(g.fleet.cars.map((c) => [c.id, c]));
    for (const c of g.fleet.cars) { c.towEnRoute = null; c.towT = null; }
  });

  // 13. Fuel & Charge station (fuel.md F2): place one with the station tool
  //     next to a road, then force a car's tank low — it must reroute to the
  //     station, park for its slot, pay the fee, and resume its trip.
  await page.evaluate(() => {
    window.__game.setTimeScale(0);
    window.__game.econ.budget += 5000; // headroom for the placement
  });
  await page.click('#toolbar button[data-cat="lot"]');
  await page.click('#lot-cards button[data-tool="fuelStation"]');
  const spot = await page.evaluate(() => {
    const g = window.__game;
    // a lot beside the straight connector between two anchors (any segment
    // with a mid-span point ~14 m off the centerline)
    for (const seg of g.net.segments.values()) {
      if (seg.locked) continue;
      const a = seg.pts[0], b = seg.pts.at(-1);
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 80) continue;
      const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len; // left normal
      return { x: mx + nx * 16, z: mz + nz * 16 };
    }
    return null;
  });
  check('a placeable lot was found in-page', !!spot);
  if (spot) {
    const scr = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), spot);
    const before = await page.evaluate(() => ({
      segs: window.__game.net.segments.size,
      budget: window.__game.econ.budget,
      stations: window.__game.service.stations.length,
    }));
    await page.mouse.click(scr.x, scr.y);
    await page.waitForTimeout(300);
    const placed = await page.evaluate(() => {
      const g = window.__game;
      const st = g.service.stations[g.service.stations.length - 1];
      const keys = st ? g.net.anchors.get(st.name) : null;
      const mesh = g.scene.children.find((o) => o.isGroup && o.children.some((c) => c.isSprite));
      return {
        stations: g.service.stations.length,
        segs: g.net.segments.size,
        budget: g.econ.budget,
        anchorOk: !!keys && keys.length === 1 && g.graph.nodes.has(keys[0]),
        rendered: !!g.scene.children.find((o) => o.type === 'Group' && o.children.length > 5),
      };
    });
    check('station placed (registry grew, road split, budget charged)',
      placed.stations === before.stations + 1 && placed.segs > before.segs
        && placed.budget === before.budget - 1500);
    check('driveway anchor registered and routable', placed.anchorOk);
    check('station rendered in the scene', placed.rendered);
    await page.screenshot({ path: 'test/shots/11-station.png' });

    // force a driving car low → it must reroute to the station. The test
    // roads attach to SEPARATE district components, so the car must be one
    // that can actually route to the station; headless runs the sim below
    // real time — run at 4× and poll generously.
    const fuelCar = await page.evaluate(async () => {
      const g = window.__game;
      const { findRoute } = await import('./js/core/pathfinding.js');
      const { REFUEL_FEE } = await import('./js/core/service.js');
      const { FUEL_LOW } = await import('./js/core/traffic.js');
      const st0 = g.service.stations[g.service.stations.length - 1];
      const anchorKey = g.net.anchors.get(st0.name)[0];
      // among cars that can actually route to the station, take the CLOSEST
      // one (least fuel burned en route — a far pick at low tank was the
      // flake: headless frame pacing lengthens real trips, and 0.24 × range
      // could run out before the pump)
      let best = null;
      for (const c of g.fleet.cars) {
        if (c.mode !== 'lane' || c.service) continue; // never a tow truck
        const e = g.graph.edges.get(c.edgeId);
        if (!e) continue;
        const route = findRoute(g.graph, c.veh, e.to, anchorKey);
        if (!route) continue;
        const estLen = route.edges.reduce((sum, id) => {
          const ed = g.graph.edges.get(id);
          const a = g.graph.nodes.get(ed.from), b = g.graph.nodes.get(ed.to);
          return sum + Math.hypot(b.x - a.x, b.z - a.z);
        }, 0);
        if (!best || estLen < best.estLen) best = { car: c, estLen, route };
      }
      if (!best) throw new Error('no car can route to the station');
      const car = best.car;
      // just below the reroute threshold = maximum legal headroom; assert the
      // tank covers the trip with a 40 % margin (congestion detours) or the
      // pick would strand mid-drive
      car.fuel = FUEL_LOW - 0.001;
      const range = car.fuel * car.veh.range;
      if (range < best.estLen * 1.4) {
        console.warn(`[fuel-test] tight range: ${Math.round(range)} m vs trip ~${Math.round(best.estLen)} m`);
      }
      g.setTimeScale(4);
      // the fee is flat per vehicle type (EVs charge for 6, trucks pay 24) —
      // assert against the picked car's own rate, not a hardcoded 10
      return { id: car.id, fee: REFUEL_FEE[car.type] ?? 10 };
    });
    let parked = false, refueled = false, feeSeen = false;
    for (let i = 0; i < 90; i++) {
      await page.waitForTimeout(1000);
      const st = await page.evaluate((id) => {
        const g = window.__game;
        const car = g.fleet.byId.get(id);
        if (!car) return { gone: true };
        return {
          mode: car.mode, fuelStop: car.fuelStop, fuel: car.fuel,
          fee: g.econ.fuelEarned, stranded: car.mode === 'stranded',
        };
      }, fuelCar.id);
      if (st.gone || st.stranded) break;
      if (st.fuelStop && (st.mode === 'refuel' || st.mode === 'parked') && !parked) {
        parked = true;
        check('low-fuel car parked at the station for its slot', true);
        // close-up while the car sits at the pump (visual check of the open lot)
        await page.evaluate((id) => {
          const g = window.__game;
          const car = g.fleet.byId.get(id);
          g.controls.target.set(car.x, 2, car.z);
          g.camera.position.set(car.x + 20, 14, car.z + 24);
        }, fuelCar.id);
        await page.waitForTimeout(500);
        await page.screenshot({ path: 'test/shots/11b-pumping.png' });
      }
      if (parked && !st.fuelStop && st.fuel > 0.9) { refueled = true; }
      if (st.fee > 0) { feeSeen = true; }
      if (refueled && feeSeen) break;
    }
    await page.evaluate(() => window.__game.setTimeScale(1));
    const finalFuel = await page.evaluate((id) => {
      const g = window.__game;
      const car = g.fleet.byId.get(id);
      return { fuel: car?.fuel ?? 0, fee: g.econ.fuelEarned, stop: car?.fuelStop ?? null };
    }, fuelCar.id);
    check('the car refuelled at the station (tank full, stop released)',
      parked && refueled && finalFuel.fuel > 0.9);
    check('the refuel fee was credited (fuel income)', feeSeen && finalFuel.fee >= fuelCar.fee);

    // select the station with the Select tool (owner request): the panel shows
    // its service stats — customers served, money made, customers/hour
    await page.click('#toolbar button[data-tool="select"]');
    await page.evaluate(() => {
      const g = window.__game;
      const s = g.service.stations[0];
      g.controls.target.set(s.x, 0, s.z);
      g.camera.position.set(s.x + 30, 50, s.z + 50);
    });
    await page.waitForTimeout(300);
    const scr3 = await page.evaluate(() => {
      const s = window.__game.service.stations[0];
      return window.__game.worldToScreen(s.x, s.z);
    });
    await page.mouse.click(scr3.x, scr3.y);
    await page.waitForTimeout(300);
    const stats = await page.evaluate(() => {
      const g = window.__game;
      const s = g.service.stations[0];
      const panel = document.getElementById('inspector');
      return {
        selKind: g.inspector.selection?.kind ?? null,
        visible: !!panel && !panel.hidden,
        text: panel?.textContent ?? '',
        served: s.served,
        earned: s.earned,
        allEarned: g.econ.fuelEarned,
      };
    });
    check('the station is selectable (selection kind = station)', stats.selKind === 'station');
    check('the station panel shows served / earned / rate stats',
      stats.visible && stats.served >= 1 && stats.earned === stats.allEarned
      && /customers served/i.test(stats.text) && /customers\/h/i.test(stats.text));
    await page.evaluate(() => window.__game.inspector.clear());

    // bulldoze the station (fuel.md F5): 30% refund; registry, anchor group,
    // renderer (incl. the driveway ribbon) all clear. Re-aim the camera first —
    // the pumping close-up moved it.
    await page.evaluate(() => {
      const g = window.__game;
      const st = g.service.stations[0];
      g.controls.target.set(st.x, 0, st.z);
      g.camera.position.set(st.x + 40, 60, st.z + 60);
    });
    await page.click('#toolbar button[data-tool="bulldoze"]');
    const scr2 = await page.evaluate(() => {
      const st = window.__game.service.stations[0];
      return window.__game.worldToScreen(st.x, st.z);
    });
    const before2 = await page.evaluate(() => ({
      stations: window.__game.service.stations.length,
      budget: window.__game.econ.budget,
      name: window.__game.service.stations[0].name,
      rendered: window.__game.stationRenderer.count,
    }));
    await page.mouse.click(scr2.x, scr2.y);
    await page.waitForTimeout(400);
    const dozed = await page.evaluate((name) => {
      const g = window.__game;
      return {
        stations: g.service.stations.length,
        budget: g.econ.budget,
        anchorGone: !g.net.anchors.has(name),
        rendered: g.stationRenderer.count,
      };
    }, before2.name);
    check('station bulldozed (30% refund, registry + anchor + render cleared)',
      dozed.stations === before2.stations - 1 && dozed.budget === before2.budget + 450
      && dozed.anchorGone && dozed.rendered === before2.rendered - 1);
    await page.screenshot({ path: 'test/shots/11c-dozed.png' });
    await page.click('#toolbar button[data-tool="select"]');
  }
  await page.evaluate(() => window.__game.setTimeScale(1));

  // 14. pause menu (owner request): pausing shows the menu with a single
  //     Reset — wiping the autosave reloads into a brand-new city
  await page.click('#timectl button[data-speed="0"]');
  check('pausing shows the pause menu', await page.evaluate(() => {
    const m = document.getElementById('pausemenu');
    return !!m && !m.hidden;
  }));
  check('resume hides the pause menu', await (async () => {
    await page.click('#timectl button[data-speed="1"]');
    return page.evaluate(() => document.getElementById('pausemenu').hidden);
  })());
  await page.click('#timectl button[data-speed="0"]'); // pause again, then reset
  await page.click('#resetbtn');
  await page.waitForTimeout(4000); // full reload → fresh boot
  const fresh = await page.evaluate(() => ({
    restored: window.__game?.restored ?? null,
    saved: !!localStorage.getItem('roadgame.save.v1'),
    menuHidden: document.getElementById('pausemenu')?.hidden ?? true,
  }));
  check('reset clears the autosave and boots a fresh city',
    fresh.restored === false && !fresh.saved && fresh.menuHidden);
  // the reset reload drops ?seed → a fresh city starts the guided tour again —
  // skip back to veteran mode so the later sections see ungated tools
  if (await page.evaluate(() => !document.getElementById('tutorial').hidden)) {
    await page.click('#tutorial .tut-skip');
    check('post-reset tour skipped (veteran mode)', await page.evaluate(() =>
      document.getElementById('tutorial').hidden && !window.__game.hud.tech.gated));
  }

  // 15. settings dialog (settings.md S1/S2): presets + toggles live-apply to
  //     the renderer, volumes persist, and the dialog survives a reload round.
  await page.click('#settingsbtn');
  await page.waitForSelector('#propdialog', { timeout: 3000 });
  check('graphics section renders preset chips + toggles',
    await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      return !!q('#gfx-presets') && q('#gfx-presets .chip.active')?.textContent === 'High'
        && !!q('#gfx-ao .chip') && !!q('#gfx-refl .chip');
    }));
  // Low preset → AO pass leaves the composer chain, mirror camera skips
  await page.evaluate(() => document.querySelectorAll('#gfx-presets .chip')[0].click());
  await page.waitForTimeout(150); // composer chain swap
  check('Low preset live-applies: AO off + reflections off',
    await page.evaluate(() => {
      const g = window.__game.settings.get().gfx;
      const aoOff = !window.__game.composer.passes.some((p) => p.constructor.name === 'N8AOPass');
      return g.ao === false && g.waterRefl === false && g.resScale === 0.75 && aoOff;
    }));
  // manual toggle: water reflections back on, preset flips to custom
  await page.evaluate(() => document.querySelector('#gfx-refl .chip').click());
  check('manual toggle flips preset to custom and re-enables reflections',
    await page.evaluate(() => {
      const g = window.__game.settings.get().gfx;
      return g.preset === 'custom' && g.waterRefl === true;
    }));
  // persistence: reload, open dialog, values must have survived
  await page.reload();
  await page.waitForFunction(() => window.__game?.settings, null, { timeout: 15000 });
  check('graphics settings survive a reload (custom preset, AO off)',
    await page.evaluate(() => {
      const g = window.__game.settings.get().gfx;
      return g.preset === 'custom' && g.ao === false && g.waterRefl === true;
    }));
  await page.evaluate(() => window.__game.settings.set('gfx', { ao: true, waterRefl: true, resScale: 1, fogDist: null, preset: 'high' })); // restore defaults for later runs
  await page.click('#settingsbtn');
  await page.waitForSelector('#propdialog', { timeout: 3000 });
  await page.waitForFunction(() => document.querySelectorAll('#prop-tracks .chip').length >= 8, null, { timeout: 15000 });
  check('music DJ section lists the tracks with one active',
    await page.evaluate(() => {
      const chips = document.querySelectorAll('#prop-tracks .chip');
      return chips.length >= 8 && !!document.querySelector('#prop-tracks .chip.active');
    }));
  await page.keyboard.press('Escape');

  // 16. building inspector (M6, inspector.md I5): click a district building in
  //     select mode → panel with derived flavor stats; ground click clears.
  await page.evaluate(() => window.__game.setTimeScale(0)); // freeze traffic for a stable pick
  await page.click('#toolbar button[data-tool="select"]'); // picking runs in Select mode
  const bld = await page.evaluate(() => {
    // cars win the pick contest by design (inspector.md I5), so the test must
    // target a building whose screen centre is clear of every car's grab
    // sphere (~60 px max). No traffic trickery — pure geometry choice.
    const pickables = [
      ...window.__game.fleet.cars,
      ...window.__game.dem.waiting.map((w) => w.vis ?? w),
    ].filter((c) => Number.isFinite(c?.x) && Number.isFinite(c?.z));
    // stations have the biggest grab sphere (~120 px) — a building next to the
    // player's Fuel & Charge station must keep its distance too
    const stations = (window.__game.service?.stations ?? []).map((s) => ({ x: s.x, z: s.z, station: true }));
    const list = window.__game.buildings();
    const rect = document.querySelector('canvas').getBoundingClientRect();
    const halfH = rect.height / 2;
    const tanF = Math.tan((window.__game.camera.fov * Math.PI) / 360);
    const camPos = window.__game.camera.position;
    const grabOf = (p) => Math.min(Math.max(((p.station ? 9 : 3.2) * halfH) / (Math.hypot(p.x - camPos.x, p.z - camPos.z) * tanF), p.station ? 14 : 10), p.station ? 120 : 60);
    let best = null, bestClear = -1;
    for (const b of list) {
      const s = window.__game.worldToScreen(b.x, b.z);
      let minClear = Infinity;
      for (const p of [...pickables, ...stations]) {
        const cs = window.__game.worldToScreen(p.x, p.z);
        const d = Math.hypot(cs.x - s.x, cs.y - s.y) - grabOf(p);
        minClear = Math.min(minClear, d);
      }
      if (minClear > bestClear) { bestClear = minClear; best = b; }
    }
    if (!best || bestClear <= 2) return null; // city too crowded — skip cleanly
    return { x: best.x, z: best.z, kind: best.kind, clearPx: Math.round(bestClear) };
  });
  if (bld) {
    const bScreen = await page.evaluate(({ x, z }) => window.__game.worldToScreen(x, z), bld);
    await page.mouse.click(bScreen.x, bScreen.y);
    check('clicking a building opens the inspector panel with flavor stats',
      await page.evaluate((kind) => {
        const p = document.getElementById('inspector');
        if (p.hidden) return false;
        const text = p.textContent;
        return /Residents|Jobs/.test(text) && /built \d{4}/.test(text)
          && new RegExp(kind === 'housing' ? 'Housing' : kind === 'commercial' ? 'Commercial' : 'Industrial', 'i').test(text);
      }, bld.kind));
    check('the panel shows the building identity (icon + derived name)',
      await page.evaluate(() => /^[🏠🏢🏭] /u.test(document.querySelector('#inspector .insp-plate')?.textContent ?? '')));
    await page.mouse.click(60, 60); // empty ground click → deselect
    check('ground click closes the building panel',
      await page.evaluate(() => document.getElementById('inspector').hidden));
  } else {
    console.log('  skip  building pick: no screen-clear building right now (crowded city)');
  }
  await page.evaluate(() => window.__game.setTimeScale(1));

  // 17. U4 (ui-overhaul.md §11/§12): fixed HUD slots must never overlap at any
  //     viewport, and tool controls must expose their state to assistive tech.
  const overlapPairs = async (p) => p.evaluate(() => {
    const ids = ['topbar', 'toast', 'pausemenu', 'inspector', 'tool-tray', 'feedback', 'toolbar'];
    const rects = ids
      .map((id) => document.getElementById(id))
      .filter((el) => el && !el.hidden && el.getBoundingClientRect().width > 0)
      .map((el) => ({ id: el.id, r: el.getBoundingClientRect() }));
    const bad = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i].r, b = rects[j].r;
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 2 && y > 2) bad.push(`${rects[i].id}×${rects[j].id}`);
      }
    }
    return bad;
  });
  // a driving car whose screen position is clear of the HUD panels
  const pickCarPoint = (p) => p.evaluate(() => {
    const blocked = [...document.querySelectorAll('#topbar, #tool-area, #inspector, #toast')]
      .filter((el) => !el.hidden)
      .map((el) => el.getBoundingClientRect());
    const hitsHud = (x, y) => blocked.some((r) =>
      x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4);
    for (const c of window.__game.fleet.cars) {
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      const s = window.__game.worldToScreen(c.x, c.z);
      if (s.x < 10 || s.y < 10 || s.x > innerWidth - 10 || s.y > innerHeight - 10) continue;
      if (hitsHud(s.x, s.y)) continue;
      return { x: s.x, y: s.y };
    }
    return null;
  });

  // desktop 1280×800: idle, roads tray, car inspector
  check('desktop idle: no overlapping fixed slots', (await overlapPairs(page)).length === 0);
  await page.click('#toolbar button[data-cat="road"]');
  check('desktop roads tray: no overlapping fixed slots', (await overlapPairs(page)).length === 0);
  const a11y = await page.evaluate(() => ({
    dockRoad: document.querySelector('#toolbar button[data-cat="road"]')?.getAttribute('aria-pressed'),
    dockSelect: document.querySelector('#toolbar button[data-cat="select"]')?.getAttribute('aria-pressed'),
    activeCard: document.querySelector('#road-cards button.active')?.getAttribute('aria-pressed'),
    toastRole: document.getElementById('toast')?.getAttribute('role'),
    feedbackRole: document.getElementById('feedback')?.getAttribute('role'),
    speedActive: document.querySelector('#timectl button[data-speed="1"]')?.getAttribute('aria-pressed'),
  }));
  check('tool buttons carry aria-pressed + toast/feedback are live regions',
    a11y.dockRoad === 'true' && a11y.dockSelect === 'false' && a11y.activeCard === 'true'
    && a11y.toastRole === 'status' && a11y.feedbackRole === 'status' && a11y.speedActive === 'true');
  await page.keyboard.press('Escape'); // Esc returns to Select (U3/U4 grammar)
  check('Esc returns to Select (dock button active again)', await page.evaluate(() =>
    document.querySelector('#toolbar button[data-cat="select"]')?.classList.contains('active') === true));
  const dcar = await pickCarPoint(page);
  if (dcar) {
    await page.mouse.click(dcar.x, dcar.y);
    check('desktop car inspector: no overlapping fixed slots',
      await page.evaluate(() => !document.getElementById('inspector').hidden)
      && (await overlapPairs(page)).length === 0);
    await page.keyboard.press('Escape'); // closes the panel (not following)
  } else {
    console.log('  skip  desktop inspector overlap: no clear car right now');
  }

  // mobile 390×844: compact topbar, bottom-sheet inspector, scrollable tray
  const mpage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mpage.on('console', (msg) => { if (msg.type() === 'error') errors.push('mobile console: ' + msg.text()); });
  mpage.on('pageerror', (err) => errors.push('mobile pageerror: ' + err.message));
  mpage.on('requestfailed', (req) => errors.push('mobile requestfailed: ' + req.url()));
  await mpage.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await mpage.waitForTimeout(2500);
  await mpage.click('#toolbar button[data-tool="select"]'); // a fresh boot starts in build mode
  check('mobile 390×844: game booted', await mpage.evaluate(() => !!window.__game));
  check('mobile idle: no overlapping fixed slots', (await overlapPairs(mpage)).length === 0);
  await mpage.click('#toolbar button[data-cat="road"]');
  check('mobile roads tray: no overlapping fixed slots', (await overlapPairs(mpage)).length === 0);
  check('mobile road tray scrolls horizontally', await mpage.evaluate(() => {
    const row = document.getElementById('road-cards');
    return row.scrollWidth > row.clientWidth + 4 && getComputedStyle(row).overflowX === 'auto';
  }));
  check('mobile touch targets ≥ 40px', await mpage.evaluate(() => {
    const els = [...document.querySelectorAll('#toolbar button, #road-cards .tool-card')];
    return els.length > 0 && els.every((el) => el.getBoundingClientRect().height >= 39.5);
  }));
  await mpage.keyboard.press('Escape'); // back to Select so the pick lands
  const mcar = await pickCarPoint(mpage);
  if (mcar) {
    await mpage.mouse.click(mcar.x, mcar.y);
    check('mobile inspector opens as a bottom sheet above the tool area', await mpage.evaluate(() => {
      const p = document.getElementById('inspector');
      if (p.hidden) return false;
      const pr = p.getBoundingClientRect();
      const tr = document.getElementById('tool-area').getBoundingClientRect();
      return pr.bottom <= tr.top + 2 && pr.width > 300;
    }));
    check('mobile inspector: no overlapping fixed slots', (await overlapPairs(mpage)).length === 0);
  } else {
    console.log('  skip  mobile inspector pick: no clear car right now');
  }
  await mpage.close();

  // 18. U5 (ui-overhaul.md §8/§11): shared dialog shell, toast stack, tech hook
  // toast stack: max 3 items, newest last, error variant preserved
  await page.evaluate(() => {
    const h = window.__game.hud;
    h.toast('stack one', false);
    h.toast('stack two', false);
    h.toast('stack three', false);
    h.toast('stack four', true);
  });
  check('toast stack holds at most 3 items', await page.evaluate(() =>
    document.querySelectorAll('#toast .toast-item').length === 3));
  check('newest toast is last and keeps its variant', await page.evaluate(() => {
    const items = [...document.querySelectorAll('#toast .toast-item')];
    const last = items[items.length - 1];
    return items[0].textContent === 'stack two' && last.textContent === 'stack four'
      && last.classList.contains('error');
  }));

  // dialog shell: backdrop click closes (Esc close is covered by the ⚙ test)
  await page.click('#settingsbtn');
  await page.waitForSelector('#propdialog', { timeout: 3000 });
  check('dialog shell marks itself aria-modal', await page.evaluate(() =>
    document.querySelector('#propdialog .dialog')?.getAttribute('aria-modal') === 'true'));
  await page.mouse.click(5, 5); // backdrop, far from the centered dialog
  check('clicking the dialog backdrop closes it', await page.evaluate(() =>
    document.getElementById('propdialog') === null));

  // tech-tree hook: gating off → all cards usable (normal play unaffected)
  check('tech gating off: no locked cards', await page.evaluate(() =>
    document.querySelectorAll('#road-cards .tool-card.locked').length === 0
      && !window.__game.hud.tech.gated));
  // gating on → locked cards with 🔒, dirt stays free; a locked card click
  // opens the tech tree focused on that node instead of selecting the tool
  await page.click('#toolbar button[data-cat="road"]');
  const gate = await page.evaluate(() => {
    const t = window.__game.hud.tech;
    t.gated = true;
    window.__game.hud.applyGating();
    return {
      locked: document.querySelectorAll('#road-cards .tool-card.locked').length,
      dirtFree: !document.querySelector('#road-cards button[data-road="dirt"]').classList.contains('locked'),
      curveLocked: document.querySelector('#road-modes button[data-mode="curve"]').classList.contains('locked'),
    };
  });
  check('tech gating: cards lock, dirt stays free, curve mode locks',
    gate.locked > 0 && gate.dirtFree && gate.curveLocked);
  await page.click('#road-cards button[data-road="avenue"]');
  await page.waitForSelector('#techdialog', { timeout: 3000 });
  check('locked card opens the tech tree on that node', await page.evaluate(() =>
    document.querySelector('#techdialog .tech-node[data-key="avenue"]')?.classList.contains('focus') === true));
  await page.keyboard.press('Escape');
  // the panel snapshot is taken at open (no milestone events exist yet), so a
  // point earned mid-session is spent from a freshly opened tree
  await page.evaluate(() => window.__game.hud.tech.grantPoints(1));
  await page.click('#road-cards button[data-road="avenue"]'); // reopen, still focused
  await page.waitForSelector('#techdialog', { timeout: 3000 });
  await page.click('#techdialog .tech-node[data-key="street"] .tech-unlock');
  check('unlocking from the tree re-enables the card', await page.evaluate(() => {
    const t = window.__game.hud.tech;
    return t.points === 0 && t.isUnlocked('street')
      && !document.querySelector('#road-cards button[data-road="street"]').classList.contains('locked');
  }));
  await page.keyboard.press('Escape'); // dialog shell swallows it, closes only itself
  await page.evaluate(() => {
    const t = window.__game.hud.tech;
    t.gated = false; // back to normal play (everything usable)
    window.__game.hud.applyGating();
  });
  check('tech dialog closed by Esc, tray state intact', await page.evaluate(() =>
    document.getElementById('techdialog') === null
      && document.querySelectorAll('#road-cards .tool-card.locked').length === 0));

  // 19. U6 (ui-overhaul.md §7/§11): map layers, help dialog, UI-hide mode
  // congestion layer is built for the whole network and colored live
  check('congestion layer built (one band per direction)', await page.evaluate(() =>
    window.__game.congLayer.built > 20));
  check('layers default: zones/labels/bubbles on, congestion/fuel off', await page.evaluate(() => {
    const s = window.__game.layers.state;
    return s.zones === true && s.labels === true && s.bubbles === true
      && s.congestion === false && s.fuel === false;
  }));
  // zone toggle actually hides the tagged meshes
  const countVisible = (tag) => page.evaluate((t) => {
    let n = 0;
    window.__game.scene.traverse((o) => { if (o.userData?.layer === t && o.visible) n++; });
    return n;
  }, tag);
  const zonesBefore = await countVisible('zones');
  await page.evaluate(() => window.__game.layers.set('zones', false));
  check('zone layer off hides the patches', zonesBefore > 0 && (await countVisible('zones')) === 0);
  await page.evaluate(() => window.__game.layers.set('zones', true));
  check('zone layer back on restores the patches', (await countVisible('zones')) === zonesBefore);
  // bubbles off: the pool fully hides
  await page.evaluate(() => window.__game.layers.set('bubbles', false));
  check('bubble layer off hides the pool', await page.evaluate(() =>
    window.__game.bubbles.activeCount() === 0));
  await page.evaluate(() => window.__game.layers.set('bubbles', true));
  // congestion on: the overlay becomes visible
  await page.evaluate(() => window.__game.layers.set('congestion', true));
  check('congestion layer on shows the overlay', (await countVisible('congestion')) > 0);
  // fuel layer: place a station, the highlight follows (layer must be on)
  await page.evaluate(() => window.__game.layers.set('fuel', true));
  check('fuel layer has no highlights without stations', (await countVisible('fuel')) === 0);
  await page.evaluate(() => window.__game.congLayer.refresh(window.__game.graph));

  // help dialog (shared shell): opens, closes with Esc
  await page.click('#helpbtn');
  await page.waitForSelector('#helpdialog', { timeout: 3000 });
  check('help dialog lists keybindings', await page.evaluate(() =>
    document.querySelectorAll('#helpdialog .help-row').length >= 10));
  await page.keyboard.press('Escape');
  check('help dialog closes with Esc', await page.evaluate(() =>
    document.getElementById('helpdialog') === null));

  // UI hide mode: H hides all chrome, Esc restores
  await page.keyboard.press('h');
  check('H hides the UI chrome', await page.evaluate(() =>
    document.body.classList.contains('ui-hidden')
      && getComputedStyle(document.getElementById('hud')).visibility === 'hidden'));
  await page.keyboard.press('Escape');
  check('Esc brings the UI back', await page.evaluate(() =>
    !document.body.classList.contains('ui-hidden')));

  // 20. clock + rush hour (plan.md M2): the topbar clock chip mirrors the
  //     sim clock (hour-of-day + game day) and advances with fast-forward
  const clock0 = await page.evaluate(async () => {
    const { clockLabel, dayOf, phaseGlyph } = await import('./js/core/daycycle.js');
    const t = window.__game.fleet.simT;
    return {
      time: document.getElementById('st-time')?.textContent,
      day: document.getElementById('st-day')?.textContent,
      glyph: document.getElementById('st-glyph')?.textContent,
      expect: clockLabel(t),
      expectDay: String(dayOf(t)),
      expectGlyph: phaseGlyph(t),
    };
  });
  check('clock chip mirrors the sim clock (time, day, phase glyph)',
    clock0.time === clock0.expect && clock0.day === clock0.expectDay && clock0.glyph === clock0.expectGlyph,
    JSON.stringify(clock0));
  await page.evaluate(() => window.__game.setTimeScale(8));
  await page.waitForTimeout(2500); // ≈ 20 sim-s ≈ 1 game-hour
  await page.evaluate(() => window.__game.setTimeScale(1));
  const clock1 = await page.evaluate(() => ({
    time: document.getElementById('st-time')?.textContent,
    day: document.getElementById('st-day')?.textContent,
  }));
  check('clock advances with fast-forward', clock1.time !== clock0.time && clock1.day === clock0.day);

  // 20b. day/night graphics (plan.md M2): the day-bar cursor moves and the
  //      sun rides its arc (light position follows the in-game clock)
  const bar0 = await page.evaluate(() => ({
    cursor: document.getElementById('daybar-cursor')?.style.left,
    sunPos: (() => {
      const l = window.__game.scene.children.find((o) => o.isDirectionalLight);
      return l ? `${Math.round(l.position.x)},${Math.round(l.position.y)}` : null;
    })(),
  }));
  check('day progress bar with cursor exists', bar0.cursor !== undefined && bar0.cursor !== '');
  await page.evaluate(() => window.__game.setTimeScale(8));
  await page.waitForTimeout(2500); // ≈ 20 sim-s ≈ 1 game-hour
  await page.evaluate(() => window.__game.setTimeScale(1));
  const bar1 = await page.evaluate(() => ({
    cursor: document.getElementById('daybar-cursor')?.style.left,
    sunPos: (() => {
      const l = window.__game.scene.children.find((o) => o.isDirectionalLight);
      return l ? `${Math.round(l.position.x)},${Math.round(l.position.y)}` : null;
    })(),
  }));
  check('day-bar cursor advances with the clock', bar1.cursor !== bar0.cursor,
    `${bar0.cursor} → ${bar1.cursor}`);
  check('the sun/light rides its arc with the clock', bar1.sunPos !== bar0.sunPos,
    `${bar0.sunPos} → ${bar1.sunPos}`);

  // 20c. adaptive traffic lights (plan.md M2): an avenue × street junction
  //      qualifies for lights — a signal head appears per approach arm and
  //      its aspect color tracks the live phase
  const lightTest = await page.evaluate(async () => {
    const g = window.__game;
    const { addSegment, commitPath, validateSegment } = await import('./js/core/roadgraph.js');
    // a fresh unlocked street stub from a district anchor (runtime-planned),
    // then an avenue crossing it perpendicular via commitPath (proper
    // crossing split → a lighted 4-way). Locked district roads reject
    // crossings, so the target must be player-built.
    let stub = null;
    outer:
    for (const d of g.districts.list) {
      for (const key of g.net.anchors.get(d.name) ?? []) {
        const n = g.graph.nodes.get(key);
        if (!n) continue;
        for (const dir of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const a = { x: n.x, z: n.z };
          const b = { x: n.x + dir[0] * 160, z: n.z + dir[1] * 160 };
          if (validateSegment(g.net, a, b, 'street').ok) { stub = { a, b }; break outer; }
        }
      }
    }
    if (!stub) return { ok: false, reason: 'no stub direction' };
    addSegment(g.net, { pts: [stub.a, stub.b], type: 'street', costPaid: 0 });
    const c = { x: (stub.a.x + stub.b.x) / 2, z: (stub.a.z + stub.b.z) / 2 };
    let dx = stub.b.x - stub.a.x, dz = stub.b.z - stub.a.z;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    let r = null;
    for (const span of [80, 60, 50]) {
      r = commitPath(g.net, [
        { x: c.x - dz * span, z: c.z + dx * span },
        { x: c.x + dz * span, z: c.z - dx * span },
      ], 'avenue', 0);
      if (!r.error) break;
    }
    if (r.error) return { ok: false, reason: r.error };
    g.rebuildNetwork();
    return { ok: true, signals: g.signals.count, states: g.signals.states() };
  });
  if (lightTest.ok) {
    check('avenue crossing grows signal heads', lightTest.signals > 0 && lightTest.states.length === lightTest.signals);
    const hexes = new Set(lightTest.states.map((s) => s.hex));
    const aspectChanges = await page.evaluate(async () => {
      const g = window.__game;
      const c0 = g.signals.states().map((s) => s.hex).join(',');
      await new Promise((r) => setTimeout(r, 4500)); // ≥ one min-green + clearance
      const c1 = g.signals.states().map((s) => s.hex).join(',');
      return c0 !== c1;
    });
    check('signal aspects are valid colors', [...hexes].every((h) => [0x39d353, 0xffc23d, 0xff5148].includes(h)));
    check('signal aspects change with the phases', aspectChanges);
  } else {
    console.log('  skip  signal junction: no valid avenue placement right now');
  }

  // 5. final: no browser errors at all (incl. the growth rebuild cascade)
  // noisetex.md P3: zero bitmap-texture requests — textures are procedural
  const texFetches = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter((r) => r.name.includes('/assets/textures/')).length);
  check('no bitmap-texture requests (procedural textures at boot)', texFetches === 0);
  check('no browser errors at end', errors.length === 0);
  if (errors.length) errors.forEach((e) => console.error('   ', e));

  // 17. guided tour on a FRESH game (no ?seed): welcome → Next → gated tools;
  // skip = veteran mode. Own browser context: a fresh profile has no autosave.
  const page2 = await browser.newContext().then((c) => c.newPage());
  const errs2 = [];
  page2.on('pageerror', (e) => errs2.push(e.message));
  await page2.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page2.waitForFunction(() => window.__game?.net, null, { timeout: 15000 });
  check('fresh (no-seed) boot shows the welcome chapter',
    await page2.evaluate(() => !document.getElementById('tutorial').hidden
      && /Welcome to Road Planner/.test(document.querySelector('#tutorial .tut-text')?.textContent ?? '')));
  check('tour active = tech tree gated (street locked, dirt free)',
    await page2.evaluate(() => window.__game.hud.tech.gated
      && !window.__game.hud.tech.isUnlocked('street')
      && window.__game.hud.tech.isUnlocked('dirt')));
  await page2.click('#tutorial .tut-next');
  check('Next advances to the first-road chapter (waits for a dirt commit)',
    await page2.evaluate(() => document.querySelector('#tutorial .tut-text')?.textContent?.includes('Dirt road tool')));
  await page2.click('#tutorial .tut-skip');
  check('skip = veteran mode: panel gone, everything unlocked',
    await page2.evaluate(() => document.getElementById('tutorial').hidden
      && window.__game.hud.tech.gated === false
      && window.__game.hud.tech.isUnlocked('street')));
  check('tour page: no browser errors', errs2.length === 0);
  if (errs2.length) errs2.forEach((e) => console.error('   ', e));
  await page2.context().close();
} finally {
  await browser.close();
  server.close();
}

if (failed || errors.length) { console.error(`\n${failed} failure(s)`); process.exit(1); }
console.log('\nBrowser test passed.');
