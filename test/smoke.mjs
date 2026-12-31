// Node smoke test for core simulation modules (no three.js needed).
// Run: node test/smoke.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment, validateSegment, removeSegment } from '../js/core/roadgraph.js';
import { findRoute } from '../js/core/pathfinding.js';
import { createFleet, trafficStep, spawnCar, repairFleet, reconsiderRoutes, replanStuck } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { createEconomy, onTrip, incomePerMin } from '../js/core/economy.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { TEST_MAP, createMapNetwork } from '../js/data/maps/testmap.js';
import { createDistricts } from '../js/core/districts.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. simple L network ----------------------------------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 100, z: 0 }, type: 'street' },
    { a: { x: 100, z: 0 }, b: { x: 100, z: 100 }, type: 'street' },
  ]);
  check('L network: 2 segments, 3 nodes', net.segments.size === 2 && net.nodes.size === 3);
  const graph = buildGraph(net);
  check('L graph: 4 directed edges', graph.edges.size === 4);
  const from = '0:0', to = '10:10';
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, from, to);
  check('L route found with 2 edges', route && route.edges.length === 2);

  const fleet = createFleet();
  const econ = createEconomy(1000);
  const car = spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime);
  check('car spawned', !!car);
  let arrived = 0;
  for (let i = 0; i < 3000 && fleet.cars.length; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: (c) => { arrived++; onTrip(econ, c, fleet.simT); } });
  }
  check('car arrived at destination', arrived === 1);
  // trips with no district zones (raw spawnCar) count but pay nothing
  check('zoneless trip counts without payout', econ.trips === 1 && econ.earned === 0);
}

// --- 2. crossing auto-split ---------------------------------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 200, z: 0 }, type: 'street' },
    { a: { x: 100, z: -100 }, b: { x: 100, z: 100 }, type: 'street' },
  ]);
  check('X crossing split into 4 segments', net.segments.size === 4);
  check('X crossing creates center node', net.nodes.has('10:0'));
  const graph = buildGraph(net);
  const center = graph.nodes.get('10:0');
  check('center node is controlled (4 arms)', center.controlled === true);
  // route across the junction (0,0 is at the junction center; 1 edge from origin)
  const r = findRoute(graph, VEHICLE_TYPES.cityCar, '0:0', '10:0');
  check('route through junction', r && r.edges.length === 1);
}

// --- 3. seed districts: connect + earn on a synthetic two-district map -------
// (the real map's seeds place their cells randomly, so the coordinate-driven
// flow runs on an explicit, deterministic mini map: two one-cell districts
// two cells apart, plus a portal on its own highway)
{
  const mini = {
    extraAnchors: [{ name: 'Portal', anchors: [{ x: 500, z: 20 }] }],
    districtSeeds: [
      { name: 'D1', type: 'housing', color: 0xe8c46a, cells: [[0, 0]] },
      { name: 'D2', type: 'commercial', color: 0x5fb0a5, cells: [[3, 0]] },
    ],
    demand: [
      { from: 'Portal', toType: 'housing', rate: 0.1, types: { cityCar: 1 } },
      { fromType: 'housing', toType: 'commercial', rate: 0.09, types: { cityCar: 1 } },
      { fromType: 'commercial', toType: 'housing', rate: 0.09, types: { cityCar: 1 } },
      { fromType: 'housing', self: true, rate: 0.05, types: { cityCar: 1 } },
      { fromType: 'commercial', self: true, rate: 0.03, types: { cityCar: 1 } },
      { fromType: 'housing', to: 'Portal', rate: 0.05, types: { cityCar: 1 } },
      { fromType: 'commercial', to: 'Portal', rate: 0.03, types: { cityCar: 1 } },
    ],
    lines: [{ a: { x: 400, z: 20 }, b: { x: 600, z: 20 }, type: 'highway', locked: true }],
  };
  const reg = createDistricts(mini);
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...mini.lines]);
  ensureAnchors(net, [...reg.anchorHolders(), ...mini.extraAnchors]);
  check('mini anchors registered (2 per district + portal)',
    net.anchors.get('D1').length === 2 && net.anchors.get('D2').length === 2 && net.anchors.get('Portal').length === 1);

  // before connecting: no route housing → commercial (2 empty cells between)
  let graph = buildGraph(net);
  const veh = VEHICLE_TYPES.cityCar;
  const noRoute = findRoute(graph, veh, net.anchors.get('D1')[0], net.anchors.get('D2')[0]);
  check('no route before districts are connected', noRoute === null);

  // ambient circulation: route between the two anchors of the SAME district
  const amb = findRoute(graph, veh, net.anchors.get('D1')[0], net.anchors.get('D1')[1]);
  check('ambient intra-district route exists (around the stub ring)', !!amb);

  // player builds the connecting street: D1's east anchor (60,20) → D2's west anchor (140,20)
  const a = { x: 60, z: 20 }, b = { x: 140, z: 20 };
  const v = validateSegment(net, a, b, 'street');
  check('connect build is valid and costs 640', v.ok && v.cost === 640);
  addSegment(net, { pts: [a, b], type: 'street', costPaid: v.cost });
  graph = buildGraph(net);

  const route = findRoute(graph, veh, net.anchors.get('D1')[0], net.anchors.get('D2')[0]);
  check('route exists after connecting', !!route);

  // run demand + traffic for 30 sim-seconds (residents seeded like the real game)
  const fleet = createFleet();
  const dem = createDemand(mini, reg);
  seedResidents(dem, net, graph, fleet, 6);
  const econ = createEconomy(8000);
  let trips = 0;
  const dt = 1 / 30;
  for (let i = 0; i < 30 * 30; i++) {
    demandTick(dem, net, graph, fleet, dt);
    trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  }
  check('cars spawned while simulating', fleet.cars.length > 0);
  check('waiting demand accumulates (unconnected portal visitors)', dem.waitingCount > 0);

  // connect the portal: D2's east anchor (180,20) east to the highway end (400,20)
  addSegment(net, { pts: [{ x: 180, z: 20 }, { x: 400, z: 20 }], type: 'street', costPaid: 1760 });
  graph = buildGraph(net);
  repairFleet(fleet, graph);
  const r3 = findRoute(graph, veh, net.anchors.get('Portal')[0], net.anchors.get('D1')[0]);
  check('route portal → housing after second connection', !!r3);

  // simulate 90 more sim-seconds with traffic accumulating
  for (let i = 0; i < 90 * 30; i++) {
    demandTick(dem, net, graph, fleet, dt);
    trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  }
  check('trips completed end-to-end', trips > 5);
  check('economy earning', econ.earned > 0 && incomePerMin(econ) > 0);
  // income policy: only inter-district trips pay (see js/core/economy.js);
  // growth feed: arrivals tally fills only for cross-boundary trips
  const econZone = createEconomy(0);
  const mkCar = (o, d, node) => ({ veh: { fare: 100 }, spawnT: 0, freeFlowTime: 10, originDistrict: o, destDistrict: d, destNode: node });
  onTrip(econZone, mkCar('D1', 'D1', 'x'), 10);
  check('intra-district trips pay nothing and feed no growth', econZone.earned === 0 && econZone.trips === 1 && (econZone.arrivals.get('D1') ?? 0) === 0);
  onTrip(econZone, mkCar('D1', 'D2', 'n1'), 10);
  check('cross-district trips pay and tally arrivals', econZone.earned > 0 && econZone.arrivals.get('D2') === 1 && econZone.nodeArrivals.get('n1') === 1);
  // sanity: no NaN positions
  let nan = false;
  for (const c of fleet.cars) if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.v)) nan = true;
  check('no NaN car state', !nan);
  check('reasonable active fleet', fleet.cars.length > 5 && fleet.cars.length < 350);
  console.log(`    (fleet=${fleet.cars.length}, trips=${trips}, earned=$${econ.earned}, waiting=${dem.waitingCount}, unserved=${dem.unserved})`);
}

// --- 3b. the real map: seed registry + isolated-city simulation ----------------
{
  const reg = createDistricts(TEST_MAP); // fixed default rng → deterministic layout
  const net = createMapNetwork(reg);
  check('map anchors registered (2 per seed district + 2 portals)',
    reg.list.every((d) => net.anchors.get(d.name).length === 2)
    && net.anchors.get('Highway North').length === 1 && net.anchors.get('Highway South').length === 1);

  let graph = buildGraph(net);
  const veh = VEHICLE_TYPES.cityCar;
  // every one-block district circulates around its own stub ring
  check('ambient intra-district route exists in every district',
    reg.list.every((d) => {
      const keys = net.anchors.get(d.name);
      return !!findRoute(graph, veh, keys[0], keys[1]);
    }));
  check('no route between districts before the player connects them',
    findRoute(graph, veh, net.anchors.get('Housing North')[0], net.anchors.get('Commercial')[0]) === null);

  // the isolated city still lives: residents loop, portal visitors queue
  const fleet = createFleet();
  const dem = createDemand(TEST_MAP, reg);
  seedResidents(dem, net, graph, fleet, 6);
  const econ = createEconomy(TEST_MAP.budget);
  let trips = 0;
  const dt = 1 / 30;
  for (let i = 0; i < 30 * 30; i++) {
    demandTick(dem, net, graph, fleet, dt);
    trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  }
  check('isolated city: residents circulate', fleet.cars.length > 0);
  check('isolated city: portal visitors wait with bubbles', dem.waitingCount > 0);
  let nan = false;
  for (const c of fleet.cars) if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.v)) nan = true;
  check('isolated city: no NaN car state', !nan);
  console.log(`    (seeded layout: ${reg.list.map((d) => `${d.name}@[${[...d.cells][0]}]`).join(' ')})`);
}

// --- 4. map data is grid-aligned (M1.5 regression guard) ----------------------
{
  const reg = createDistricts(TEST_MAP);
  let misaligned = 0;
  const align = (p) => { if (Math.round(p.x) % 10 !== 0 || Math.round(p.z) % 10 !== 0) misaligned++; };
  // derived stub streets + the map's own lines
  for (const l of [...reg.lines, ...TEST_MAP.lines]) { align(l.a); align(l.b); }
  check('all locked map vertices sit on the 10 m grid', misaligned === 0);
  // derived anchors too
  let anchorBad = 0;
  for (const d of reg.list) {
    for (const a of d.anchors) {
      if (a.x % 10 !== 0 || a.z % 10 !== 0) anchorBad++;
    }
  }
  check('all anchors sit on the 10 m grid', anchorBad === 0);
}

// --- 5. cars survive network edits (split + T-connect) ------------------------
{
  const net = createNetwork();
  buildFromLines(net, [{ a: { x: 0, z: 0 }, b: { x: 200, z: 0 }, type: 'street' }]);
  let graph = buildGraph(net);
  const fleet = createFleet();
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, '0:0', '20:0');
  spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, '0:0', '20:0');
  for (let i = 0; i < 45; i++) trafficStep(fleet, graph, 1 / 30, {});
  check('car is mid-route before the edit', fleet.cars.length === 1 && fleet.cars[0].s > 3);
  // player T-connects mid-segment: the road splits under the car
  addSegment(net, { pts: [{ x: 100, z: 0 }, { x: 100, z: 100 }], type: 'street', costPaid: 800 });
  graph = buildGraph(net);
  repairFleet(fleet, graph, net);
  check('car survives a segment split', fleet.cars.length === 1);
  let arrived = 0;
  for (let i = 0; i < 3000 && fleet.cars.length; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrived++ });
  }
  check('surviving car completes its trip', arrived >= 1);
}

// --- 6. park at destination, reuse via demand (resident lifecycle) --------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 200, z: 0 }, type: 'street' },
    { a: { x: 200, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const fleet = createFleet();
  // no demand entries → the resident fallback (drive home) reactivates the car
  const dem = createDemand({ demand: [], districts: [], extraAnchors: [] });
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, '0:0', '30:0');
  spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, '0:0', '30:0');
  let arrivals = 0;
  let sawParked = false;
  for (let i = 0; i < 6000; i++) {
    demandTick(dem, net, graph, fleet, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrivals++ });
    if (fleet.cars.some((c) => c.mode === 'parked')) sawParked = true;
  }
  check('car parks at its destination', sawParked);
  check('resident car is reactivated (2+ arrivals)', arrivals >= 2);
  check('round trip keeps the car alive', fleet.cars.length === 1);
}

// --- 6b. portal trips despawn on arrival (cars leave the map) --------------------
{
  const net = createNetwork();
  buildFromLines(net, [{ a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' }]);
  const graph = buildGraph(net);
  const fleet = createFleet();
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, '0:0', '30:0');
  const car = spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, '0:0', '30:0');
  car.exitTrip = true; // heading for a highway portal
  let arrivals = 0;
  for (let i = 0; i < 3000 && fleet.cars.length; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrivals++ });
  }
  check('exit trip pays out and despawns the car', arrivals === 1 && fleet.cars.length === 0);
}

// --- 7. congestion-aware routing ----------------------------------------------
{
  // two parallel routes; the short direct one is jammed (cong = 0.9)
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },      // direct
    { a: { x: 0, z: 0 }, b: { x: 0, z: 300 }, type: 'street' },      // detour
    { a: { x: 0, z: 300 }, b: { x: 300, z: 300 }, type: 'street' },
    { a: { x: 300, z: 300 }, b: { x: 300, z: 0 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const direct = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  for (const e of graph.edges.values()) {
    if (e.segId === direct.segId) e.cong = 0.9; else e.cong = 0;
  }
  const veh = VEHICLE_TYPES.cityCar;
  const detour = findRoute(graph, veh, '0:0', '30:0');
  check('jammed direct road is avoided', !!detour && detour.edges[0] !== `${direct.segId}#0`);

  // a car that was routed through the jam re-evaluates and switches
  const fleet = createFleet();
  for (const e of graph.edges.values()) e.cong = 0; // route clean first
  const clean = findRoute(graph, veh, '0:0', '30:0');
  spawnCar(fleet, graph, 'cityCar', clean.edges, clean.freeFlowTime, '0:0', '30:0');
  // re-apply the jam
  for (const e of graph.edges.values()) {
    if (e.segId === direct.segId) e.cong = 0.9;
  }
  reconsiderRoutes(fleet, graph);
  check('reconsiderRoutes keeps the car drivable', fleet.cars.length === 1 && fleet.cars[0].route.length > 0);
}

// --- 7b. stall-triggered replanning (reroute around a jammed maneuver) ---------
{
  // direct street A—B will be the blocked maneuver; a longer ring exists around
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: -300, z: 0 }, b: { x: 0, z: 0 }, type: 'street' },     // approach
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },      // jammed direct
    { a: { x: 0, z: 0 }, b: { x: 0, z: 300 }, type: 'street' },      // detour ring
    { a: { x: 0, z: 300 }, b: { x: 300, z: 300 }, type: 'street' },
    { a: { x: 300, z: 300 }, b: { x: 300, z: 0 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const direct = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  const fleet = createFleet();
  const approach = [...graph.edges.values()].find((e) => e.from === '-30:0' && e.to === '0:0');
  const car = spawnCar(fleet, graph, 'cityCar',
    [approach.id, direct.id], 60, '-30:0', '30:0');
  car.destNode = '30:0';
  // not stuck yet: no replan
  replanStuck(fleet, graph);
  check('unstalled car keeps its route', car.route[1] === direct.id);
  // stuck at the line for 5 s: re-route around the blocked maneuver
  car.lineWaitT = 5;
  fleet.simT = 10;
  replanStuck(fleet, graph);
  check('stalled car re-routes around the jam', car.route[1] !== direct.id);
  check('rerouted car keeps the current edge', car.route[0] === approach.id);
  check('detour goes around the ring', graph.edges.get(car.route[1])?.to === '0:30');
  check('wait timers reset after replan', car.lineWaitT === 0 && car.slotWaitT === 0);
  // cooldown: immediately stuck again does not re-plan within the cooldown
  car.lineWaitT = 5;
  replanStuck(fleet, graph);
  check('replan respects its cooldown', car.route[1] !== direct.id);
}
{
  // a true dead end: the only continuation is the U-turn — the plan is kept
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const fleet = createFleet();
  const fwd = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  const back = [...graph.edges.values()].find((e) => e.from === '30:0' && e.to === '0:0');
  const car = spawnCar(fleet, graph, 'cityCar', [fwd.id, back.id], 60, '0:0', '0:0');
  car.destNode = '0:0';
  car.lineWaitT = 5;
  fleet.simT = 10;
  replanStuck(fleet, graph);
  check('dead-end U-turn plan is kept', car.route[1] === back.id);
}
{
  // desperate tier: the only way around is ~10x longer and congestion hasn't
  // registered yet (cong = 0) — after a long stall the car still escapes
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: -300, z: 0 }, b: { x: 0, z: 0 }, type: 'street' },     // approach
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },      // jammed direct
    { a: { x: 0, z: 0 }, b: { x: 0, z: 600 }, type: 'street' },
    { a: { x: 0, z: 600 }, b: { x: 900, z: 600 }, type: 'street' },
    { a: { x: 900, z: 600 }, b: { x: 900, z: 300 }, type: 'street' },
    { a: { x: 900, z: 300 }, b: { x: 300, z: 300 }, type: 'street' },
    { a: { x: 300, z: 300 }, b: { x: 300, z: 0 }, type: 'street' },  // ring back to dest
  ]);
  const graph = buildGraph(net);
  const direct = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  const approach = [...graph.edges.values()].find((e) => e.from === '-30:0' && e.to === '0:0');
  const fleet = createFleet();
  const car = spawnCar(fleet, graph, 'cityCar', [approach.id, direct.id], 60, '-30:0', '30:0');
  car.destNode = '30:0';
  car.lineWaitT = 5; // short stall: sane tolerance only — the ring is too long
  fleet.simT = 10;
  replanStuck(fleet, graph);
  check('short stall does not take an absurd detour', car.route.length === 2);
  car.lineWaitT = 16; // deadlock-tier stall: any way around wins
  fleet.simT = 20;    // past the per-car cooldown
  replanStuck(fleet, graph);
  check('long stall escapes via the ring', car.route.length > 2 && graph.edges.get(car.route[1])?.to === '0:60');
}

// --- 8. demolish ------------------------------------------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 100, z: 0 }, type: 'street' },
  ]);
  const id = [...net.segments.keys()][0];
  removeSegment(net, id);
  check('removeSegment clears nodes', net.nodes.size === 0 && net.segments.size === 0);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll core smoke tests passed.');
