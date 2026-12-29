// Node tests for the growth engine (G2, doc/growth.md §4): meters fill from
// arrivals, districts annex adjacent cells, missing border streets are built
// through the normal locked-line path, anchors re-register, caps and the
// gridlock pause hold, and the whole sequence is deterministic per rng.
// Run: node test/growth.test.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createDistricts, cellRect } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet } from '../js/core/traffic.js';
import { createGrowth, growthTick, MAX_CELLS } from '../js/core/growth.js';
import { createDemand, refreshDemand } from '../js/core/demand.js';
import { stationOverlapsRect } from '../js/core/service.js';
import { mulberry32 } from '../js/core/math2d.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// deterministic map with EXPLICIT cells (no random placement).
// demand: a housing-pressure template — the default fuel for G3 budding
// tests (housing scores +4: 0.4·60 − 2·10; commercial/industrial negative).
function makeMap() {
  return {
    extraAnchors: [],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 0xe8c46a, cells: [[0, 0]] },
      { name: 'B', type: 'commercial', color: 0x5fb0a5, cells: [[5, 0]] },
    ],
    demand: [
      { fromType: 'commercial', toType: 'housing', rate: 0.4, types: { cityCar: 1 } },
    ],
    lines: [],
  };
}

function bootFrom(map, rngSeed) {
  const reg = createDistricts(map, mulberry32(rngSeed)); // explicit cells → rng unused for placement
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...(map.lines ?? [])]);
  ensureAnchors(net, [...reg.anchorHolders(), ...(map.extraAnchors ?? [])]);
  const graph = buildGraph(net);
  const econ = createEconomy(0);
  const fleet = createFleet();
  const dem = createDemand(map, reg);
  const growth = createGrowth(reg, mulberry32(rngSeed));
  return { reg, net, graph, econ, fleet, dem, growth };
}

function boot(rngSeed) {
  return bootFrom(makeMap(), rngSeed);
}

// dt > GROWTH_TICK so every tick() call fires exactly one growth tick;
// after a growth the graph is rebuilt (main.js's onGrow/onBud do the same)
const tick = (s, stations = []) => {
  const grown = growthTick(s.growth, s.dem, s.net, s.graph, s.fleet, s.econ, 2.1, {}, stations);
  if (grown.length) s.graph = buildGraph(s.net);
  return grown;
};

// wall a district in: a street through the interior of every 4-neighbour
// cell (blocks annexation via the no-roads rule; same recipe as §4)
function wallIn(s, d) {
  for (const key of [...d.cells]) {
    const [i, j] = key.split(',').map(Number);
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const x = 40 * (i + dx) + 40, z = 40 * (j + dz) + 20;
      addSegment(s.net, { pts: [{ x, z: z - 30 }, { x, z: z + 30 }], type: 'street', costPaid: 0 });
    }
  }
  s.graph = buildGraph(s.net);
}

// every existing district keeps a 1-cell chebyshev buffer around a cell
function buffered(s, key) {
  const [i, j] = key.split(',').map(Number);
  return s.reg.list.every((d) => [...d.cells].every((k) => {
    const [oi, oj] = k.split(',').map(Number);
    return Math.max(Math.abs(i - oi), Math.abs(j - oj)) >= 2 || k === key;
  }));
}

// euclidean centre distance from every district's cells (buds spawn far away)
function farFrom(s, key, minDist) {
  const [i, j] = key.split(',').map(Number);
  return s.reg.list.every((d) => [...d.cells].every((k) => {
    const [oi, oj] = k.split(',').map(Number);
    return k === key || Math.hypot(i - oi, j - oj) >= minDist;
  }));
}

// --- 1. one growth event ------------------------------------------------------
{
  const s = boot(5);
  const segsBefore = s.net.segments.size;
  s.econ.arrivals.set('A', 23); // exactly the seed's need (15 + 8·1)
  const grown = tick(s);
  const d = s.reg.byName.get('A');
  check('meter full ⇒ district grows on the tick', grown.length === 1 && grown[0].name === 'A');
  check('a cell was annexed', d.cells.size === 2);
  check('meter resets after growing', d.growth.meter === 0);
  check('need scales with the new size (15 + 8·2)', d.growth.need === 31);
  check('border streets were built for the annexed cell', s.net.segments.size > segsBefore);
  check('anchors re-registered (still 2)', s.net.anchors.get('A').length === 2);
  const cells = [...d.cells].map((k) => k.split(',').map(Number));
  const rects = cells.map(([i, j]) => cellRect(i, j));
  const minX = Math.min(...rects.map((r) => r.minX));
  const maxX = Math.max(...rects.map((r) => r.maxX));
  const anchors = s.net.anchors.get('A').map((k) => s.graph.nodes.get(k));
  check('anchors sit on the outer west/east streets',
    anchors.some((n) => n.x === minX) && anchors.some((n) => n.x === maxX));
  check('anchor z stays a row centre (never a lattice line)',
    anchors.every((n) => ((n.z % 40) + 40) % 40 === 20));
  check('rect followed the growth', d.rect.minX === minX - 10 && d.rect.maxX === maxX + 10);
  check('all growth streets are locked (not dozeable)', [...s.net.segments.values()].every((sg) => sg.locked));
}

// --- 2. arrivals below the need accumulate, growth fires at the need ----------
{
  const s = boot(6);
  const d = s.reg.byName.get('A');
  s.econ.arrivals.set('A', 5); // < need 23
  tick(s);
  check('meter accumulates without growing', d.cells.size === 1 && d.growth.meter === 5);
  s.econ.arrivals.set('A', 9);
  tick(s);
  check('meter still short of the need', d.cells.size === 1 && d.growth.meter === 14);
  s.econ.arrivals.set('A', 9);
  tick(s);
  check('district grows once the meter crosses the need', d.cells.size === 2 && d.growth.meter === 0);
}

// --- 3. ambient loops do not feed growth (economy policy) ---------------------
// arrivals are tallied in economy.onTrip only for cross-boundary trips;
// growth only ever sees what economy tallied (asserted in smoke §3)

// --- 4. the no-roads rule: growth deforms around player roads -----------------
{
  const s = boot(7);
  // player walls through the interiors of the cells east and west of A
  // (off the lattice lines so they don't merge with the stub ring)
  addSegment(s.net, { pts: [{ x: 90, z: -20 }, { x: 90, z: 60 }], type: 'street', costPaid: 0 });
  addSegment(s.net, { pts: [{ x: 0, z: -20 }, { x: 0, z: 60 }], type: 'street', costPaid: 0 });
  s.econ.arrivals.set('A', 23);
  const grown = tick(s);
  const d = s.reg.byName.get('A');
  check('walled sides are rejected, growth still finds a free side',
    grown.length === 1 && d.cells.size === 2);
  const [ci, cj] = [...d.cells].map((k) => k.split(',').map(Number))
    .find(([i, j]) => i !== 0 || j !== 0);
  check('annexed cell is 4-adjacent to the seed', Math.abs(ci) + Math.abs(cj) === 1);
  check('annexed cell avoided the walls', ci !== 1 && ci !== -1);
}

// --- 4b. growth never annexes a cell occupied by a Fuel & Charge station ------
{
  const s = boot(21);
  // station centred in A's east neighbour cell (1,0): x [60,100], z [0,40]
  const station = { x: 80, z: 20, anchorPt: { x: 80, z: 34 } };
  // steer growth east (busiest anchor) — without the station this is the pick
  const keys = s.net.anchors.get('A');
  const east = keys.map((k) => s.graph.nodes.get(k)).sort((a, b) => b.x - a.x)[0];
  s.econ.nodeArrivals.set(east.key, 100);
  s.econ.arrivals.set('A', 23);
  const grown = tick(s, [station]);
  const A = s.reg.byName.get('A');
  check('district still grows when a station blocks the preferred side',
    grown.length === 1 && A.cells.size === 2);
  check('growth avoids the cell containing a gas station', !A.cells.has('1,0'));

  // all four neighbours have stations → no annexation; pressure buds away
  // from every station lot
  const s2 = boot(22);
  const stations = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([i, j]) => ({
    x: 20 + 40 * i + 20, z: 40 * j + 20,
    anchorPt: { x: 20 + 40 * i + 20, z: 40 * j + 34 },
  }));
  s2.econ.arrivals.set('A', 23);
  const grown2 = tick(s2, stations);
  const A2 = s2.reg.byName.get('A');
  const bud = grown2.find((d) => d !== A2);
  check('station-surrounded district does not annex over a station', A2.cells.size === 1);
  check('its pressure buds a new district instead', !!bud && bud.cells.size === 1);
  if (bud) {
    const [bi, bj] = [...bud.cells][0].split(',').map(Number);
    const cr = cellRect(bi, bj);
    const footprint = { minX: cr.minX - 10, minZ: cr.minZ - 10, maxX: cr.maxX + 10, maxZ: cr.maxZ + 10 };
    const blocked = stations.some((st) => stationOverlapsRect(st, footprint));
    check('bud site stays clear of every station lot', !blocked);
  }
}

// --- 5. caps: a capped district BUDS a new one (G3); unpressured pins ---------
{
  const s = boot(8);
  let ticks = 0;
  while (s.reg.byName.get('A').cells.size < MAX_CELLS && ticks < 60) {
    s.econ.arrivals.set('A', 30);
    tick(s);
    ticks++;
  }
  const A = s.reg.byName.get('A');
  check('district grows to the cap', A.cells.size === MAX_CELLS && ticks < 60);
  const segsBefore = s.net.segments.size;
  s.econ.arrivals.set('A', 200); // ≥ the level-12 need (111)
  const grown = tick(s);
  const bud = grown.find((d) => d !== A);
  check('capped district buds a NEW district instead of growing',
    !!bud && bud !== A && bud.cells.size === 1);
  check('bud is of the pressured type (housing)', bud?.type === 'housing');
  check('bud name is unique and registered', !!bud?.name && s.reg.byName.get(bud.name) === bud
    && bud.name !== 'A' && bud.name !== 'B');
  check('parent meter discharged by the bud', A.growth.meter === 0 && A.cells.size === MAX_CELLS);
  check('bud street ring was built (locked)', s.net.segments.size > segsBefore
    && [...s.net.segments.values()].every((sg) => sg.locked));
  check('bud anchors registered (2)', s.net.anchors.get(bud.name)?.length === 2);
  check('bud keeps a 1-cell buffer from every district', buffered(s, [...bud.cells][0]));
  // budType is GLOBAL: the first bud made housing count 2, but 0.4·60 − 2·10
  // is still +4 — the pressured type buds once more before the pressure dies
  s.econ.arrivals.set('A', 200);
  const grown2 = tick(s);
  const bud2 = grown2.find((d) => d !== A);
  check('still-pressured type buds again', !!bud2 && bud2.type === 'housing');
  // now housing scores 0.4·60 − 3·10 = −6 and nothing is positive → pin
  s.econ.arrivals.set('A', 200);
  const grown3 = tick(s);
  check('budding stops when no type is pressured (meter pins)',
    grown3.length === 0 && s.reg.list.length === 4 && A.growth.meter === A.growth.need);

  // landlocked with NO demand pressure at all: nothing buds, meter pins.
  // (With pressure, a landlocked district discharges it by budding — the
  // pressured case is the next block.)
  const map2 = makeMap();
  map2.demand = [];
  const s2 = bootFrom(map2, 9);
  const [i, j] = [...s2.reg.byName.get('B').cells][0].split(',').map(Number);
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const x = 40 * (i + dx) + 40, z = 40 * (j + dz) + 20;
    addSegment(s2.net, { pts: [{ x, z: z - 30 }, { x, z: z + 30 }], type: 'street', costPaid: 0 });
  }
  s2.econ.arrivals.set('B', 500);
  tick(s2);
  const B = s2.reg.byName.get('B');
  check('landlocked, unpressured district keeps its meter capped, no growth',
    B.cells.size === 1 && B.growth.meter === B.growth.need && s2.reg.list.length === 2);

  // landlocked but PRESSURED: the same walls, plus commercial demand — the
  // pressure buds a commercial district OUTSIDE the walls
  const map3 = makeMap();
  map3.demand = [{ fromType: 'housing', toType: 'commercial', rate: 0.5, types: { cityCar: 1 } }];
  const s3 = bootFrom(map3, 10);
  wallIn(s3, s3.reg.byName.get('B'));
  s3.econ.arrivals.set('B', 500);
  const grownB = tick(s3);
  const bud3 = grownB.find((d) => d !== s3.reg.byName.get('B'));
  check('landlocked but pressured district buds', !!bud3 && bud3.type === 'commercial'
    && bud3.cells.size === 1);
  check('bud site sits outside the walls (buffer rule holds)', bud3 && buffered(s3, [...bud3.cells][0]));
}

// --- 6. deterministic growth sequence ----------------------------------------
{
  const run = (rngSeed) => {
    const s = boot(rngSeed);
    const seq = [];
    for (let t = 0; t < 12; t++) {
      s.econ.arrivals.set('A', 40);
      for (const d of tick(s)) seq.push([...d.cells].sort().join('|'));
    }
    return seq;
  };
  const a = run(11), b = run(11);
  check('same seed ⇒ same growth sequence', JSON.stringify(a) === JSON.stringify(b) && a.length > 3);
  const c = run(12);
  check('different seed ⇒ (almost surely) different sequence', JSON.stringify(a) !== JSON.stringify(c));
}

// --- 7. gridlock pause ---------------------------------------------------------
{
  const s = boot(13);
  // fake fleet: A's residents all crawling (stuckT above the frustration
  // threshold traffic.js Phase D uses)
  const mkCar = () => ({ mode: 'lane', originDistrict: 'A', stuckT: 5, v: 0 });
  s.fleet.cars.push(mkCar(), mkCar());
  s.econ.arrivals.set('A', 100);
  tick(s); // first crawling tick: pause timer 2 < 3 → still grows
  check('growth before the pause grace', s.reg.byName.get('A').cells.size === 2);
  s.econ.arrivals.set('A', 100);
  tick(s); // second crawling tick: timer 4 ≥ 3 → paused
  check('paused district does not grow', s.reg.byName.get('A').cells.size === 2);
  check('paused district keeps its arrivals banked', s.econ.arrivals.get('A') === 100);
  s.fleet.cars.length = 0; // jam clears
  tick(s);
  check('growth resumes after the jam', s.reg.byName.get('A').cells.size === 3);
}

// --- 5b. the buffer rule: growth never touches another district ---------------
{
  const s = boot(14);
  // drive the busiest-anchor preference east every tick so A marches
  // straight toward B (5 cells away) — the buffer must stop it one cell
  // short and divert the growth elsewhere
  let ticks = 0;
  while (ticks++ < 40) {
    s.econ.arrivals.set('A', 60);
    const keys = s.net.anchors.get('A');
    const east = keys.map((k) => s.graph.nodes.get(k)).sort((a, b) => b.x - a.x)[0];
    s.econ.nodeArrivals.set(east.key, 100); // busiest anchor = east
    tick(s);
  }
  const A = s.reg.byName.get('A');
  const Bcells = [...s.reg.byName.get('B').cells].map((k) => k.split(',').map(Number));
  const tooClose = [...A.cells].some((k) => {
    const [i, j] = k.split(',').map(Number);
    return Bcells.some(([bi, bj]) => Math.max(Math.abs(i - bi), Math.abs(j - bj)) <= 1);
  });
  check('growth keeps a 1-cell buffer around other districts', !tooClose && A.cells.size > 2);
  check('buffered district still grows (diverts, not stalls)', A.cells.size >= 4);
}

// --- 5c. road-free preference: expand away from player roads first -----------
{
  const s = boot(15);
  // east is the busiest-anchor side, but a player road runs along the east
  // neighbour's border line (x=100): annexing (1,0) would junction it
  addSegment(s.net, { pts: [{ x: 100, z: -20 }, { x: 100, z: 60 }], type: 'street', costPaid: 0 });
  let ticks = 0;
  let first = null;
  while (ticks++ < 10) {
    s.econ.arrivals.set('A', 60);
    const keys = s.net.anchors.get('A');
    const east = keys.map((k) => s.graph.nodes.get(k)).sort((a, b) => b.x - a.x)[0];
    s.econ.nodeArrivals.set(east.key, 100);
    const grown = tick(s);
    if (!first && grown.length) first = [...grown[0].cells].map((k) => k.split(',').map(Number));
  }
  // the FIRST annexation must not be the east cell (1,0) even though its
  // side is preferred — growth went to a road-free side instead
  check('growth prefers road-free cells over the anchor side', first !== null
    && !first.some(([i, j]) => i === 1 && j === 0));
  check('road-free side was found (still grew)', first !== null);
}

// --- 5d. border gaps stay inside the cell span (no free connections) ---------
// Two districts whose rings lie on the SAME lattice line far apart: when A
// annexes a cell whose border line coincides with B's street line, the gap
// walk must clamp covered intervals into the border span — else it builds a
// street straight through unowned land to B's ring.
{
  const map = {
    extraAnchors: [],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 1, cells: [[0, 0]] },
      { name: 'B', type: 'commercial', color: 2, cells: [[2, 2]] },
    ],
    demand: [],
    lines: [],
  };
  const s = bootFrom(map, 16);
  // growth is shape-weighted now, not anchor-marched — wall the other three
  // sides (off-lattice, like the original recipe) so (1,0) is the only
  // annexable cell; the test targets the border-gap clamp, not the direction
  addSegment(s.net, { pts: [{ x: 0, z: -10 }, { x: 0, z: 50 }], type: 'street', costPaid: 0 });
  addSegment(s.net, { pts: [{ x: 30, z: 60 }, { x: 50, z: 60 }], type: 'street', costPaid: 0 });
  addSegment(s.net, { pts: [{ x: 30, z: -20 }, { x: 50, z: -20 }], type: 'street', costPaid: 0 });
  s.graph = buildGraph(s.net);
  s.econ.arrivals.set('A', 60);
  tick(s); // A annexes (1,0); its east border line x=100 coincides with B's west ring
  const x100 = [...s.net.segments.values()].filter((sg) => sg.pts.every((p) => Math.abs(p.x - 100) < 0.01));
  const clean = x100.every((sg) => {
    const mn = Math.min(...sg.pts.map((p) => p.z));
    const mx = Math.max(...sg.pts.map((p) => p.z));
    return mx <= 50.01 || mn >= 69.99; // A's span ends at 50, B's ring starts at 70
  });
  const built = x100.length > 0
    && Math.min(...x100.flatMap((sg) => sg.pts.map((p) => p.z))) <= -9.9
    && Math.max(...x100.flatMap((sg) => sg.pts.map((p) => p.z))) >= 49.9;
  check('annexed border street stays inside its span', clean && built);
  check('no street bridges the gap to the other district (no 50–70m filler)',
    !x100.some((sg) => {
      const mn = Math.min(...sg.pts.map((p) => p.z));
      const mx = Math.max(...sg.pts.map((p) => p.z));
      return mn < 50 && mx > 70;
    }));
}

// --- 8. type scoring: the strongest demand pressure decides the bud type -----
{
  const mk = (commercialRate, industrialRate) => ({
    extraAnchors: [],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 1, cells: [[0, 0]] },
      { name: 'B', type: 'industrial', color: 2, cells: [[5, 0]] },
    ],
    demand: [
      // commercial: rate·60 − 0 (no commercial district yet)
      { fromType: 'housing', toType: 'commercial', rate: commercialRate, types: { cityCar: 1 } },
      // industrial: rate·60 − 10 (B exists)
      { fromType: 'housing', toType: 'industrial', rate: industrialRate, types: { cityCar: 1 } },
    ],
    lines: [],
  });
  const run = (cRate, iRate, rngSeed) => {
    const s = bootFrom(mk(cRate, iRate), rngSeed);
    wallIn(s, s.reg.byName.get('A'));
    s.econ.arrivals.set('A', 500);
    const grown = tick(s);
    return grown.find((d) => d !== s.reg.byName.get('A'))?.type ?? null;
  };
  check('commercial (unbuilt type, +30) beats industrial (+20)', run(0.5, 0.5, 41) === 'commercial');
  check('industrial (+32) overtakes when its pressure rises', run(0.5, 0.7, 42) === 'industrial');
  check('a type with no positive score never buds', (() => {
    const s = bootFrom(mk(0, 0), 43); // all pressures ≤ 0
    wallIn(s, s.reg.byName.get('A'));
    s.econ.arrivals.set('A', 500);
    const grown = tick(s);
    return grown.length === 0
      && s.reg.byName.get('A').growth.meter === s.reg.byName.get('A').growth.need;
  })());
}

// --- 9. portal demand auto-targets the bud (G3 checklist) ----------------------
{
  const map = {
    extraAnchors: [
      { name: 'Highway North', anchors: [{ x: 300, z: -40 }] },
      { name: 'Highway South', anchors: [{ x: 300, z: 40 }] },
    ],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 1, cells: [[0, 0]] },
      { name: 'B', type: 'industrial', color: 2, cells: [[5, 0]] },
    ],
    demand: [
      { from: 'Highway North', toType: 'commercial', rate: 0.1, types: { cityCar: 1 } },
      { from: 'Highway South', toType: 'commercial', rate: 0.1, types: { cityCar: 1 } },
    ],
    lines: [{ a: { x: 300, z: -40 }, b: { x: 300, z: 40 }, type: 'highway', locked: true }],
  };
  const s = bootFrom(map, 44);
  wallIn(s, s.reg.byName.get('A')); // portal pressure (12 − 0) buds commercial
  s.econ.arrivals.set('A', 500);
  const grown = tick(s);
  const bud = grown.find((d) => d !== s.reg.byName.get('A'));
  check('portal pressure buds the targeted type (commercial)', bud?.type === 'commercial');
  check('no route serves the bud before refresh', bud && !s.dem.routes.some((r) => r.to === bud.name));
  refreshDemand(s.dem, s.reg);
  check('refreshed portal templates target the bud',
    bud && s.dem.routes.some((r) => r.to === bud.name && r.from === 'Highway North')
      && s.dem.routes.some((r) => r.to === bud.name && r.from === 'Highway South'));
  check('new routes start ready to spawn (t = 0)',
    bud && s.dem.routes.filter((r) => r.to === bud.name).every((r) => r.t === 0));
  check('refresh kept the district names in sync', s.dem.districtNames.includes(bud.name));
}

// --- 10. the per-map district cap blocks budding -------------------------------
{
  const s = boot(45);
  s.growth.maxDistricts = 2; // A + B already at the cap
  let ticks = 0;
  while (s.reg.byName.get('A').cells.size < MAX_CELLS && ticks++ < 60) {
    s.econ.arrivals.set('A', 30);
    tick(s);
  }
  s.econ.arrivals.set('A', 200);
  const grown = tick(s);
  const A = s.reg.byName.get('A');
  check('district cap blocks budding (meter pins)',
    grown.length === 0 && s.reg.list.length === 2 && A.growth.meter === A.growth.need);
}

// --- 11. budding is deterministic per rng --------------------------------------
{
  const run = (rngSeed) => {
    const s = boot(rngSeed);
    let ticks = 0;
    while (s.reg.byName.get('A').cells.size < MAX_CELLS && ticks++ < 60) {
      s.econ.arrivals.set('A', 30);
      tick(s);
    }
    s.econ.arrivals.set('A', 200);
    return tick(s).filter((d) => d.name !== 'A')
      .map((d) => `${d.name}@${[...d.cells][0]}`);
  };
  const a = run(31), b = run(31);
  check('same seed ⇒ same bud (name + cell)', a.length === 1 && JSON.stringify(a) === JSON.stringify(b));
  check('different seed also buds exactly one district', run(32).length === 1);
}

// --- 12. compact growth (2026-12-28 play-test revision): no more strips -----
// Annexation PREFERS compact shapes without forcing squares: 1×3 rectangles
// and L-shapes happen, but a district never stretches into a long strip (the
// old anchor-marched growth widened one-block seeds until every step read as
// "the district doubled in size").
{
  const runs = [20, 21, 22, 23, 24].map((seed) => {
    const s = boot(seed);
    const d = s.reg.byName.get('A');
    const steps = [];
    let ticks = 0;
    while (d.cells.size < MAX_CELLS && ticks++ < 80) {
      s.econ.arrivals.set('A', 60);
      for (const g of tick(s)) {
        if (g !== d) continue;
        let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
        for (const k of g.cells) {
          const [i, j] = k.split(',').map(Number);
          i0 = Math.min(i0, i); i1 = Math.max(i1, i);
          j0 = Math.min(j0, j); j1 = Math.max(j1, j);
        }
        steps.push({ n: g.cells.size, w: i1 - i0 + 1, h: j1 - j0 + 1 });
      }
    }
    return { seed, steps };
  });
  const shape = ({ w, h }) => `${w}x${h}`;
  check('every district reaches the cell cap', runs.every((r) => r.steps.length === MAX_CELLS - 1));
  check('no strip growth: a 1-wide district never exceeds 3 cells long',
    runs.every((r) => r.steps.every(({ w, h }) => Math.min(w, h) > 1 || Math.max(w, h) <= 3)));
  check('no extreme aspect ratios (a 1×3 is fine, a 1×4 is not)',
    runs.every((r) => r.steps.every(({ w, h }) => Math.max(w, h) <= 3 * Math.min(w, h))));
  check('districts stay compact at the cap (aspect ≤ 2)',
    runs.every((r) => {
      const f = r.steps.at(-1);
      return Math.max(f.w, f.h) <= 2 * Math.min(f.w, f.h);
    }));
  check('shapes are organic, not hard-locked squares: some step (≥ 3 cells) is '
    + 'an L-shape or a 1×3 rectangle',
    runs.some((r) => r.steps.some(({ n, w, h }) => (w * h > n && n >= 3)
      || (Math.min(w, h) === 1 && Math.max(w, h) === 3))));
  check('different seeds grow different shapes',
    new Set(runs.map((r) => shape(r.steps.at(-1)))).size > 1);
}

// --- 13. buds spawn far away (2026-12-28 play-test revision) ------------------
// A district with no room to grow seeds its successor at a RANDOM spot
// ≥ 5 lattice cells (200 m centre distance) from EVERY district — not next
// door to its parent.
{
  const s = boot(25);
  wallIn(s, s.reg.byName.get('A'));
  s.econ.arrivals.set('A', 500);
  const grown = tick(s);
  const bud = grown.find((d) => d !== s.reg.byName.get('A'));
  check('no room to grow ⇒ a new district buds', !!bud);
  check('bud spawned ≥ 5 cells from EVERY district (far away, not next door)',
    bud && farFrom(s, [...bud.cells][0], 5));
  check('the full distance rule was honoured (no relaxation needed)',
    s.growth.lastBudDist === 5);
  check('bud still keeps the ring buffer', bud && buffered(s, [...bud.cells][0]));
}
// relaxation: an impossible distance rule still buds (stepping down to the
// buffer floor) instead of pinning the meter
{
  const s = boot(26);
  s.growth.budMinDist = 20; // impossible on this map
  wallIn(s, s.reg.byName.get('A'));
  s.econ.arrivals.set('A', 500);
  const grown = tick(s);
  const bud = grown.find((d) => d !== s.reg.byName.get('A'));
  check('impossible distance relaxes stepwise and still buds', !!bud
    && s.growth.lastBudDist < 20 && s.growth.lastBudDist >= 2);
  check('relaxed bud keeps the ring buffer', bud && buffered(s, [...bud.cells][0]));
}

// --- 14. growthStatus (G4 hover-tooltip source) ---------------------------------
// One derived status per district — paused / landlocked / capped / growing —
// shared by the UI tooltip; the `landlocked` pin flag must clear again when
// the district can grow or bud.
{
  const { growthStatus } = await import('../js/core/growth.js');

  // normal: a freshly booted district is growing
  const s = boot(27);
  check('unblocked district reads as growing',
    growthStatus(s.growth, s.reg.byName.get('A')) === 'growing');

  // capped: drive A to MAX_CELLS with the bud disabled (no demand pressure)
  const map2 = makeMap();
  map2.demand = [];
  const s2 = bootFrom(map2, 9);
  const A2 = s2.reg.byName.get('A');
  s2.growth.budMinDist = 20; // impossible → no budded districts to confuse the count
  while (A2.cells.size < MAX_CELLS) { s2.econ.arrivals.set('A', 60); tick(s2); }
  check('district at the block cap reads as capped',
    A2.cells.size === MAX_CELLS && growthStatus(s2.growth, A2) === 'capped');

  // landlocked: wall a fresh district in with no demand → meter pins, and the
  // flag clears once demand pressure lets it bud again (the §5 recipe)
  const map3 = makeMap();
  map3.demand = [];
  const s3 = bootFrom(map3, 9);
  wallIn(s3, s3.reg.byName.get('B'));
  s3.econ.arrivals.set('B', 500);
  tick(s3);
  const B3 = s3.reg.byName.get('B');
  check('walled-in, unpressured district reads as landlocked',
    B3.growth.landlocked === true && growthStatus(s3.growth, B3) === 'landlocked');
  // pressure arrives (a template lands, as main.js's onBud refresh does for a
  // live city): the next full meter buds INSTEAD of pinning and the flag clears
  s3.dem.templates.push({ fromType: 'housing', toType: 'commercial', rate: 0.5, types: { cityCar: 1 } });
  refreshDemand(s3.dem, s3.reg);
  s3.econ.arrivals.set('B', 500);
  const grownB = tick(s3);
  const bud3 = grownB.find((d) => d !== B3);
  check('later pressure buds and the landlocked flag clears',
    !!bud3 && B3.growth.landlocked === false && growthStatus(s3.growth, B3) === 'growing');

  // paused: the §7 recipe — a fully crawling fleet holds growth
  const s4 = boot(13);
  const mkCar = () => ({ mode: 'lane', originDistrict: 'A', stuckT: 5, v: 0 });
  s4.fleet.cars.push(mkCar(), mkCar());
  s4.econ.arrivals.set('A', 100);
  tick(s4); tick(s4); // two crawling ticks clear the PAUSE_GRACE
  check('gridlocked district reads as paused',
    growthStatus(s4.growth, s4.reg.byName.get('A')) === 'paused');
  s4.fleet.cars.length = 0;
  tick(s4);
  check('jam clears ⇒ status returns to growing',
    growthStatus(s4.growth, s4.reg.byName.get('A')) === 'growing');
}


console.log(failures ? `\n${failures} failure(s)` : '\nAll growth tests passed.');
process.exit(failures ? 1 : 0);
