// Node tests for the savegame module (G2+): capture → JSON round-trip →
// apply onto a fresh world must reproduce segments (ids!), districts, the
// economy, the demand queue and the fleet — and the restored world must keep
// simulating. Run: node test/savegame.test.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet, trafficStep } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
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
function buildWorld(withConnect, seed = 7) {
  const reg = createDistricts(mini, mulberry32(seed));
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...mini.lines]);
  ensureAnchors(net, [...reg.anchorHolders(), ...mini.extraAnchors]);
  let graph = buildGraph(net);
  const econ = createEconomy(8000);
  const fleet = createFleet();
  const dem = createDemand(mini, reg);
  seedResidents(dem, net, graph, fleet, 6);
  if (withConnect) {
    // player connects the rings + the portal so visitors drive
    addSegment(net, { pts: [{ x: 60, z: 20 }, { x: 140, z: 20 }], type: 'street', costPaid: 640 });
    addSegment(net, { pts: [{ x: 180, z: 20 }, { x: 400, z: 20 }], type: 'street', costPaid: 1760 });
    graph = buildGraph(net);
  }
  return { reg, net, graph, econ, fleet, dem };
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
