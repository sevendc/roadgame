// Node tests for the savegame module (G2+): capture → JSON round-trip →
// apply onto a fresh world must reproduce segments (ids!), districts, the
// economy, the demand queue and the fleet — and the restored world must keep
// simulating. Run: node test/savegame.test.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet, trafficStep, spawnCar } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { findRoute } from '../js/core/pathfinding.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { captureGame, applyGame, encodeSave, decodeSave } from '../js/core/savegame.js';
import { TEST_MAP, createMapNetwork } from '../js/data/maps/testmap.js';
import { mulberry32 } from '../js/core/math2d.js';
import { createGrowth, growthTick } from '../js/core/growth.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const mini = {
  extraAnchors: [{ name: 'Portal', anchors: [{ x: 500, z: 20 }] }],
  districtSeeds: [
    { name: 'D1', type: 'housing', color: 0xe8c46a, cells: [[0, 0]] },
    { name: 'D2', type: 'commercial', color: 0x5fb0a5, cells: [[3, 0]] },
  ],
  demand: [
    { from: 'Portal', toType: 'housing', rate: 0.1, types: { cityCar: 1 } },
    { fromType: 'housing', self: true, rate: 0.05, types: { cityCar: 1 } },
  ],
  lines: [{ a: { x: 400, z: 20 }, b: { x: 600, z: 20 }, type: 'highway', locked: true }],
};

// build a world from scratch; withConnect adds a portal connector and runs
// the sim for a while so cars exist (some mid-crossing)
function buildWorld(withConnect, seed = 7, map = mini) {
  const reg = createDistricts(map, mulberry32(seed));
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...map.lines]);
  ensureAnchors(net, [...reg.anchorHolders(), ...map.extraAnchors]);
  let graph = buildGraph(net);
  const econ = createEconomy(8000);
  const fleet = createFleet();
  const dem = createDemand(map, reg);
  seedResidents(dem, net, graph, fleet, 6);
  if (withConnect) {
    // player connects the rings + the portal so visitors drive
    addSegment(net, { pts: [{ x: 60, z: 20 }, { x: 140, z: 20 }], type: 'street', costPaid: 640 });
    addSegment(net, { pts: [{ x: 180, z: 20 }, { x: 400, z: 20 }], type: 'street', costPaid: 1760 });
    graph = buildGraph(net);
  }
  return { reg, net, graph, econ, fleet, dem };
}

// wall a district in: a street through the interior of every 4-neighbour cell
function wallIn(w, d) {
  for (const key of [...d.cells]) {
    const [i, j] = key.split(',').map(Number);
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const x = 40 * (i + dx) + 40, z = 40 * (j + dz) + 20;
      addSegment(w.net, { pts: [{ x, z: z - 30 }, { x, z: z + 30 }], type: 'street', costPaid: 0 });
    }
  }
  w.graph = buildGraph(w.net);
}

const step = (w, n) => {
  for (let i = 0; i < n; i++) {
    demandTick(w.dem, w.net, w.graph, w.fleet, 1 / 30);
    trafficStep(w.fleet, w.graph, 1 / 30, { onArrive: () => {} });
  }
};

// --- 1. capture → JSON text → apply onto a fresh world -----------------------
{
  const w = buildWorld(true);
  step(w, 45 * 30); // 45 sim-seconds of traffic (spawns, driving, parking)
  const save = captureGame({ seed: 7, districts: w.reg, net: w.net, econ: w.econ, fleet: w.fleet, dem: w.dem });
  const text = JSON.stringify(save); // the localStorage / link payload
  const parsed = JSON.parse(text);

  // fresh world, same inputs, NO residents (the save replaces them)
  const r = buildWorld(false);
  const ok = applyGame(parsed, { districts: r.reg, net: r.net, graph: r.graph, econ: r.econ, fleet: r.fleet, dem: r.dem });
  check('applyGame accepts a JSON-round-tripped save', ok === true);
  ensureAnchors(r.net, [...r.reg.anchorHolders(), ...mini.extraAnchors]);
  r.graph = buildGraph(r.net);

  check('segments restored with identical ids and geometry',
    [...w.net.segments.values()].length === [...r.net.segments.values()].length
    && [...w.net.segments.values()].every((s, i) => {
      const t = [...r.net.segments.values()][i];
      return s.id === t.id && s.type === t.type && s.locked === t.locked
        && Math.abs(s.pts[0].x - t.pts[0].x) < 1e-6 && Math.abs(s.pts.at(-1).z - t.pts.at(-1).z) < 1e-6;
    }));
  check('anchors re-derive to the same node keys',
    [...w.net.anchors.keys()].every((k) => JSON.stringify(w.net.anchors.get(k)) === JSON.stringify(r.net.anchors.get(k))));
  check('fleet restored with the same ids and edge routes',
    w.fleet.cars.length === r.fleet.cars.length
    && w.fleet.cars.every((c, i) => {
      const t = r.fleet.cars[i];
      return c.id === t.id && c.mode === t.mode && c.edgeId === t.edgeId
        && JSON.stringify(c.route) === JSON.stringify(t.route);
    }));
  check('mid-crossing cars re-derive their connector', (() => {
    const connCars = r.fleet.cars.filter((c) => c.mode === 'conn');
    return connCars.length === 0 || connCars.every((c) => !!c.conn && Array.isArray(c.conn.pts));
  })());
  check('economy restored (budget/trips/tallies)',
    r.econ.budget === w.econ.budget && r.econ.trips === w.econ.trips
    && r.econ.earned === w.econ.earned && JSON.stringify([...r.econ.arrivals]) === JSON.stringify([...w.econ.arrivals]));
  check('growth meters restored',
    w.reg.list.every((d, i) => r.reg.list[i].growth.meter === d.growth.meter && [...r.reg.list[i].cells].join() === [...d.cells].join()));
  check('demand waiting queue restored',
    r.dem.waiting.length === w.dem.waiting.length && r.dem.unserved === w.dem.unserved);

  // the restored world keeps simulating without NaNs
  let nan = false;
  step(r, 300);
  for (const c of r.fleet.cars) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.v)) nan = true;
  }
  check('restored world simulates cleanly', !nan && r.fleet.cars.length > 0);
}

// --- 1b. mid-crossing car on a player-built road survives restore --------------
// applyGame used to re-derive the connector from the graph built BEFORE the
// saved segments were restored, so a car mid-junction on a player-built road
// (absent from that stale graph) was silently dropped.
{
  const w = buildWorld(true);
  const d1east = w.net.anchors.get('D1').find((k) => w.graph.nodes.get(k).x === 60);
  const d2east = w.net.anchors.get('D2').find((k) => w.graph.nodes.get(k).x === 180);
  const route = findRoute(w.graph, VEHICLE_TYPES.cityCar, d1east, d2east);
  check('test setup: route across the player connector', !!route && route.edges.length > 1);
  const fleet = createFleet();
  const car = spawnCar(fleet, w.graph, 'cityCar', route.edges, route.freeFlowTime, d1east, d2east);
  const pIdx = route.edges.findIndex((id) => !w.net.segments.get(Number(id.split('#')[0])).locked);
  check('test setup: route uses the player connector', pIdx >= 0);
  const pe = w.graph.edges.get(route.edges[pIdx]);
  car.edgeIdx = pIdx;
  car.edgeId = pe.id;
  car.laneIdx = 0;
  car.s = pe.lanes[0].length - 2;
  let connOnPlayer = false;
  for (let i = 0; i < 120; i++) {
    trafficStep(fleet, w.graph, 1 / 30, { onArrive: () => {} });
    if (car.mode === 'conn' && car.edgeId === pe.id) { connOnPlayer = true; break; }
  }
  check('test setup: car is mid-crossing on the player connector', connOnPlayer);
  const save = JSON.parse(JSON.stringify(captureGame({ seed: 7, districts: w.reg, net: w.net, econ: w.econ, fleet, dem: w.dem })));
  const r = buildWorld(false);
  applyGame(save, { districts: r.reg, net: r.net, graph: r.graph, econ: r.econ, fleet: r.fleet, dem: r.dem });
  check('mid-crossing car on a player road survives restore',
    r.fleet.cars.length === 1 && r.fleet.cars[0].id === car.id
    && r.fleet.cars[0].mode === 'conn' && !!r.fleet.cars[0].conn);
}

// --- 2. growth state round-trips (districts grown before saving) --------------
{
  const w = buildWorld(true);
  const growth = createGrowth(w.reg, mulberry32(5));
  w.econ.arrivals.set('D1', 999);
  growthTick(growth, w.dem, w.net, w.graph, w.fleet, w.econ, 2.1, {});
  const save = JSON.parse(JSON.stringify(captureGame({ seed: 7, districts: w.reg, net: w.net, econ: w.econ, fleet: w.fleet, dem: w.dem })));
  const r = buildWorld(false);
  applyGame(save, { districts: r.reg, net: r.net, graph: r.graph, econ: r.econ, fleet: r.fleet, dem: r.dem });
  ensureAnchors(r.net, [...r.reg.anchorHolders(), ...mini.extraAnchors]);
  r.graph = buildGraph(r.net);
  const d1 = r.reg.byName.get('D1');
  check('grown district restored (2 cells + meter)', d1.cells.size === 2 && d1.growth.meter === d1.growth.need);
  // and growth continues on the restored district
  const growth2 = createGrowth(r.reg, mulberry32(5));
  r.econ.arrivals.set('D1', 999);
  growthTick(growth2, r.dem, r.net, r.graph, r.fleet, r.econ, 2.1, {});
  check('restored district keeps growing', r.reg.byName.get('D1').cells.size >= 2);
}

// --- 2b. budded districts round-trip (G3): the registry recreates them -------
{
  const miniBud = {
    ...mini,
    demand: [
      ...mini.demand,
      // commercial pressure so a walled-in D2 buds a commercial district
      { fromType: 'housing', toType: 'commercial', rate: 0.3, types: { cityCar: 1 } },
    ],
  };
  const w = buildWorld(true, 7, miniBud);
  const growth = createGrowth(w.reg, mulberry32(5));
  wallIn(w, w.reg.byName.get('D2'));
  w.econ.arrivals.set('D2', 999);
  growthTick(growth, w.dem, w.net, w.graph, w.fleet, w.econ, 2.1, {});
  const bud = w.reg.list.find((d) => d !== w.reg.byName.get('D1') && d !== w.reg.byName.get('D2'));
  check('D2 budded a commercial district (test precondition)', !!bud && bud.type === 'commercial');

  const save = JSON.parse(JSON.stringify(captureGame({ seed: 7, districts: w.reg, net: w.net, econ: w.econ, fleet: w.fleet, dem: w.dem })));
  const r = buildWorld(false, 7, miniBud);
  check('budded district recreated on restore', applyGame(save, { districts: r.reg, net: r.net, graph: r.graph, econ: r.econ, fleet: r.fleet, dem: r.dem }) === true
    && r.reg.list.length === 3
    && r.reg.byName.get(bud.name)?.type === 'commercial'
    && [...r.reg.byName.get(bud.name).cells][0] === [...bud.cells][0]);
  ensureAnchors(r.net, [...r.reg.anchorHolders(), ...mini.extraAnchors]);
  r.graph = buildGraph(r.net);
  check('bud streets + anchors restored identically',
    r.net.segments.size === w.net.segments.size
    && JSON.stringify(r.net.anchors.get(bud.name)) === JSON.stringify(w.net.anchors.get(bud.name)));
}

// --- 3. the state-link codec round-trips -------------------------------------
{
  const w = buildWorld(true);
  step(w, 600);
  const save = captureGame({ seed: 7, districts: w.reg, net: w.net, econ: w.econ, fleet: w.fleet, dem: w.dem });
  const link = await encodeSave(save);
  check('encoded link uses the #s= hash format', link.startsWith('s='));
  const decoded = await decodeSave(link);
  check('decode(encode(save)) === save', JSON.stringify(decoded) === JSON.stringify(save));
  // and the decoded save applies
  const r = buildWorld(false);
  check('decoded link applies to a fresh world', applyGame(decoded, { districts: r.reg, net: r.net, graph: r.graph, econ: r.econ, fleet: r.fleet, dem: r.dem }) === true);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll savegame tests passed.');
process.exit(failures ? 1 : 0);
