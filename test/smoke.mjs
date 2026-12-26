// Node smoke test for core simulation modules (no three.js needed).
// Run: node test/smoke.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment, validateSegment, removeSegment } from '../js/core/roadgraph.js';
import { findRoute } from '../js/core/pathfinding.js';
import { createFleet, trafficStep, spawnCar, repairFleet, reconsiderRoutes } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { createEconomy, onTrip, incomePerMin } from '../js/core/economy.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';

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

// --- 3. test map: districts + anchors + flow --------------------------------
{
  const net = createNetwork();
  buildFromLines(net, TEST_MAP.lines);
  ensureAnchors(net, [...TEST_MAP.districts, ...(TEST_MAP.extraAnchors ?? [])]);
  check('map anchors registered', net.anchors.get('Housing North').length === 3 && net.anchors.get('Industrial').length === 4);

  // before connecting: no route housing → commercial
  let graph = buildGraph(net);
  const veh = VEHICLE_TYPES.cityCar;
  const noRoute = findRoute(graph, veh, net.anchors.get('Housing North')[0], net.anchors.get('Commercial')[0]);
  check('no route before districts are connected', noRoute === null);

  // ambient circulation: route between two anchors of the SAME district
  const amb = findRoute(graph, veh, net.anchors.get('Housing North')[0], net.anchors.get('Housing North')[1]);
  check('ambient intra-district route exists', !!amb);

  // player builds a connecting street: (-60,-120) → (80,-120), then down to the Commercial anchor
  const a = { x: -60, z: -120 }, b = { x: 80, z: -120 };
  const v = validateSegment(net, a, b, 'street');
  check('connect build is valid and costs 1120', v.ok && v.cost === 1120);
  addSegment(net, { pts: [a, b], type: 'street', costPaid: v.cost });
  addSegment(net, { pts: [{ x: 80, z: -120 }, { x: 80, z: -40 }], type: 'street', costPaid: 640 });
  graph = buildGraph(net);

  const route = findRoute(graph, veh, net.anchors.get('Housing North')[0], net.anchors.get('Commercial')[0]);
  check('route exists after connecting', !!route);

  // route housing → industrial (needs a different player road)
  const r2 = findRoute(graph, veh, net.anchors.get('Housing North')[0], net.anchors.get('Industrial')[0]);
  check('no route housing → industrial yet', r2 === null);

  // run demand + traffic for 30 sim-seconds (residents seeded like the real game)
  const fleet = createFleet();
  const dem = createDemand(TEST_MAP);
  seedResidents(dem, net, graph, fleet, 6);
  const econ = createEconomy(TEST_MAP.budget);
  let trips = 0;
  const dt = 1 / 30;
  for (let i = 0; i < 30 * 30; i++) {
    demandTick(dem, net, graph, fleet, dt);
    trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  }
  check('cars spawned while simulating', fleet.cars.length > 0);
  check('waiting demand accumulates (unconnected destinations)', dem.waitingCount > 0);

  // connect industrial: (20,-40) north to (20,-120), crossing the corridor road
  addSegment(net, { pts: [{ x: 20, z: -40 }, { x: 20, z: -120 }], type: 'street', costPaid: 640 });
  graph = buildGraph(net);
  repairFleet(fleet, graph);
  const r3 = findRoute(graph, VEHICLE_TYPES.boxTruck, net.anchors.get('Industrial')[0], net.anchors.get('Housing North')[0]);
  check('box truck routes industrial → housing after second connection', !!r3);

  // simulate 90 more sim-seconds with traffic accumulating
  let jamOk = true;
  for (let i = 0; i < 90 * 30; i++) {
    demandTick(dem, net, graph, fleet, dt);
    trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  }
  check('trips completed end-to-end', trips > 5);
  check('economy earning', econ.earned > 0 && incomePerMin(econ) > 0);
  // income policy: only inter-district trips pay (see js/core/economy.js)
  const econZone = createEconomy(0);
  const mkCar = (o, d) => ({ veh: { fare: 100 }, spawnT: 0, freeFlowTime: 10, originDistrict: o, destDistrict: d });
  onTrip(econZone, mkCar('Housing North', 'Housing North'), 10);
  check('intra-district trips pay nothing', econZone.earned === 0 && econZone.trips === 1);
  onTrip(econZone, mkCar('Housing North', 'Commercial'), 10);
  check('cross-district trips pay', econZone.earned > 0);
  // sanity: no NaN positions
  let nan = false;
  for (const c of fleet.cars) if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.v)) nan = true;
  check('no NaN car state', !nan);
  check('reasonable active fleet', fleet.cars.length > 5 && fleet.cars.length < 350);
  console.log(`    (fleet=${fleet.cars.length}, trips=${trips}, earned=$${econ.earned}, waiting=${dem.waitingCount}, unserved=${dem.unserved})`);
}

// --- 4. map data is grid-aligned (M1.5 regression guard) ----------------------
{
  const net = createNetwork();
  buildFromLines(net, TEST_MAP.lines);
  let misaligned = 0;
  for (const seg of net.segments.values()) {
    for (const p of seg.pts) {
      if (Math.round(p.x) % 10 !== 0 || Math.round(p.z) % 10 !== 0) misaligned++;
    }
  }
  check('all locked map vertices sit on the 10 m grid', misaligned === 0);
  // anchors too
  let anchorBad = 0;
  for (const d of TEST_MAP.districts) {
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
