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
import { mulberry32 } from '../js/core/math2d.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// deterministic map with EXPLICIT cells (no random placement)
function makeMap() {
  return {
    extraAnchors: [],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 0xe8c46a, cells: [[0, 0]] },
      { name: 'B', type: 'commercial', color: 0x5fb0a5, cells: [[5, 0]] },
    ],
    demand: [],
    lines: [],
  };
}

function bootFrom(map, rngSeed) {
  const reg = createDistricts(map, mulberry32(rngSeed)); // explicit cells → rng unused for placement
  const net = createNetwork();
  buildFromLines(net, reg.lines);
  ensureAnchors(net, reg.anchorHolders());
  const graph = buildGraph(net);
  const econ = createEconomy(0);
  const fleet = createFleet();
  const growth = createGrowth(reg, mulberry32(rngSeed));
  return { reg, net, graph, econ, fleet, growth };
}

function boot(rngSeed) {
  return bootFrom(makeMap(), rngSeed);
}

// dt > GROWTH_TICK so every tick() call fires exactly one growth tick;
// after a growth the graph is rebuilt (main.js's onGrow does the same)
const tick = (s) => {
  const grown = growthTick(s.growth, null, s.net, s.graph, s.fleet, s.econ, 2.1, {});
  if (grown.length) s.graph = buildGraph(s.net);
  return grown;
};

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

// --- 5. caps and landlocked districts ----------------------------------------
{
  const s = boot(8);
  let ticks = 0;
  while (s.reg.byName.get('A').cells.size < MAX_CELLS && ticks < 60) {
    s.econ.arrivals.set('A', 30);
    tick(s);
    ticks++;
  }
  const d = s.reg.byName.get('A');
  check('district grows to the cap', d.cells.size === MAX_CELLS && ticks < 60);
  s.econ.arrivals.set('A', 200); // ≥ the level-12 need (111)
  tick(s);
  check('capped district stops growing (meter pins)',
    d.cells.size === MAX_CELLS && d.growth.meter === d.growth.need);

  // landlocked: B walled in on all four sides (vertical walls through every
  // neighbour cell's interior)
  const s2 = boot(9);
  const [i, j] = [...s2.reg.byName.get('B').cells][0].split(',').map(Number);
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const x = 40 * (i + dx) + 40, z = 40 * (j + dz) + 20;
    addSegment(s2.net, { pts: [{ x, z: z - 30 }, { x, z: z + 30 }], type: 'street', costPaid: 0 });
  }
  s2.econ.arrivals.set('B', 500);
  tick(s2);
  const B = s2.reg.byName.get('B');
  check('landlocked district keeps its meter capped, no growth',
    B.cells.size === 1 && B.growth.meter === B.growth.need);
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
  s.econ.arrivals.set('A', 60);
  const keys = s.net.anchors.get('A');
  const east = keys.map((k) => s.graph.nodes.get(k)).sort((a, b) => b.x - a.x)[0];
  s.econ.nodeArrivals.set(east.key, 100);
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

console.log(failures ? `\n${failures} failure(s)` : '\nAll growth tests passed.');
process.exit(failures ? 1 : 0);
