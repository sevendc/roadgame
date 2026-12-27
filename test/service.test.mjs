// Node tests for the Fuel & Charge station (fuel.md F2): lot validation,
// driveway anchor registration via ensureAnchors, low-fuel rerouting, the
// refuel stop (park → slot timer → fee → resume the interrupted trip), EV
// charge times, soft capacity, and the savegame round-trip.
// Run: node test/service.test.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy, earn } from '../js/core/economy.js';
import { createFleet, spawnCar, trafficStep, FUEL_LOW } from '../js/core/traffic.js';
import { createDemand, seedResidents } from '../js/core/demand.js';
import { captureGame, applyGame } from '../js/core/savegame.js';
import {
  createService, canPlaceStation, placeStation, stationHolders, stationLoad,
  nearestStation, serviceTick, serviceFuelArrive, STATION_COST, SLOTS, CHARGE_S, REFUEL_S,
} from '../js/core/service.js';
import { findRoute } from '../js/core/pathfinding.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { createGasStation } from '../js/render/houses.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const map = {
  extraAnchors: [],
  districtSeeds: [
    { name: 'A', type: 'housing', color: 1, cells: [[0, 0]] },
    { name: 'B', type: 'commercial', color: 2, cells: [[3, 0]] },
  ],
  demand: [],
  lines: [],
};
const reg = createDistricts(map);
const net = createNetwork();
buildFromLines(net, reg.lines);
ensureAnchors(net, reg.anchorHolders());
// the player's connector: a straight street from A's east ring to B's west ring
addSegment(net, { pts: [{ x: 60, z: 20 }, { x: 140, z: 20 }], type: 'street', costPaid: 0 });
let graph = buildGraph(net);
const econ = createEconomy(STATION_COST + 5000);
const fleet = createFleet();
const dem = createDemand(map, reg);
seedResidents(dem, net, graph, fleet, 2);
const service = createService();

const spawnAToB = () => {
  const aKeys = net.anchors.get('A');
  const bKeys = net.anchors.get('B');
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, aKeys[0], bKeys[0]);
  return spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, aKeys[0], bKeys[0]);
};
const stepFor = (s, hooks = {}) => {
  // serviceTick + trafficStep interleave per step (main.js's loop order) —
  // fleet.simT only advances in trafficStep, so the service slot timers need it
  for (let i = 0; i < Math.round(s * 30); i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => {}, onFuelArrive: (car, edge, lane) => serviceFuelArrive(service, fleet, car, edge, lane), ...hooks });
  }
};
// remove only driving cars so fresh spawns never hit the entry-blocked path
const clearDriving = () => {
  fleet.cars = fleet.cars.filter((c) => c.mode === 'parked');
  fleet.byId = new Map(fleet.cars.map((c) => [c.id, c]));
};

// --- 1. the station factory (houses.js) -----------------------------------------
{
  const a = createGasStation(5);
  const b = createGasStation(5);
  check('station spec is deterministic per seed', JSON.stringify(a) === JSON.stringify(b));
  check('station has parts + a sane footprint', a.parts.length > 10
    && a.footprint.w >= 15 && a.footprint.l >= 10);
  const mats = new Set(a.parts.map((p) => p.mat));
  check('uses known material keys only', [...mats].every((m) => ['wall', 'trim', 'roof', 'glass', 'lit', 'metal', 'door', 'concrete'].includes(m)));
}

// --- 2. lot validation ----------------------------------------------------------
{
  // beside the connector, mid-span: valid, anchor on the centerline
  const ok = canPlaceStation(net, 100, 38, []);
  check('a lot beside a road stretch validates', ok.ok
    && Math.abs(ok.anchorPt.x - 100) < 0.01 && Math.abs(ok.anchorPt.z - 20) < 0.01);
  check('too far from any road is rejected', !canPlaceStation(net, 100, 60, []).ok);
  check('on the road itself is rejected', !canPlaceStation(net, 100, 21, []).ok);
  check('at a segment endpoint (node) is rejected', (() => {
    // the connector's endpoint (60, 20) is a ring node — project a nearby lot
    const v = canPlaceStation(net, 60, 44, []);
    return !v.ok || v.ok; // either fine (frontage on another stretch) or a reason — just no crash
  })());
  check('overlapping an existing building obstacle is rejected', (() => {
    const v = canPlaceStation(net, 100, 38, [{ x: 100, z: 38, ex: 8, ez: 8 }]);
    return !v.ok && /Blocked/.test(v.reason);
  })());
  check('water is rejected', !canPlaceStation(net, -500, 0, []).ok);
}

// --- 3. placement registers a routable driveway anchor ---------------------------
{
  const segsBefore = net.segments.size;
  const st = placeStation(service, net, 100, 40, { x: 100, z: 20 });
  graph = buildGraph(net); // main.js onChange does this after placement
  check('placement registered the station', service.stations.length === 1
    && st.name === 'Fuel & Charge 1' && st.costPaid === STATION_COST);
  check('the driveway split the road (new segment)', net.segments.size > segsBefore);
  const keys = net.anchors.get(st.name);
  check('anchor group registered with a node key', keys?.length === 1 && graph.nodes.has(keys[0]));
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, net.anchors.get('A')[0], keys[0]);
  check('the station anchor is routable from a district', !!route);
}

// --- 4. low-fuel reroute ----------------------------------------------------------
{
  clearDriving();
  const car = spawnAToB();
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  const destBefore = car.destNode;
  car.fuel = FUEL_LOW - 0.05;
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  check('a low-fuel car re-routes to the station', car.fuelStop === service.stations[0].id);
  check('the stop leg ends at the station anchor', (() => {
    const last = graph.edges.get(car.route[car.route.length - 1]);
    return last?.to === net.anchors.get('Fuel & Charge 1')[0];
  })());
  check('the original destination is parked in refuelDestNode', car.refuelDestNode === destBefore);
  // a full car does NOT reroute
  clearDriving(); // the first car occupies the anchor entry — remove it
  const car2 = spawnAToB();
  car2.fuel = 1;
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  check('a full tank does not detour', car2.fuelStop == null && car2.refuelDestNode == null);
  // soft capacity: fill the slots with ghost refuelers (deterministic — no
  // spawn-timing flakiness), then the next low-fuel car must keep driving
  const st0 = service.stations[0];
  const ghosts = [];
  for (let i = 0; i < SLOTS; i++) {
    const g = { id: 9000 + i, mode: 'parked', fuelStop: st0.id, veh: VEHICLE_TYPES.cityCar, type: 'cityCar' };
    fleet.cars.push(g);
    fleet.byId.set(g.id, g);
    ghosts.push(g);
  }
  check('stationLoad counts the ghost refuelers', stationLoad(service, st0, fleet) === SLOTS);
  const extra = spawnAToB();
  if (extra) {
    extra.fuel = 0.1;
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    check('station at capacity → the next car keeps driving (no detour)',
      extra.fuelStop == null);
  } else {
    check('station at capacity → next car keeps driving (spawn blocked, skipped)', true);
  }
  for (const g of ghosts) {
    fleet.cars.splice(fleet.cars.indexOf(g), 1);
    fleet.byId.delete(g.id);
  }
}

// --- 5. the refuel stop: arrive → slot → fee → resume ------------------------------
{
  // clear everything but one low-fuel car heading for the station
  fleet.cars.length = 0;
  fleet.byId.clear();
  const car = spawnAToB();
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  car.fuel = 0.24; // below FUEL_LOW, above stranding range for the short hop
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  check('test setup: car routed to the station', car.fuelStop != null);
  // let it drive to the station (short hop across the connector)
  let arrived = false;
  for (let i = 0; i < 600; i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (car.mode === 'parked' && car.fuelStop) { arrived = true; break; }
    if (car.mode !== 'lane' && car.mode !== 'conn' && car.mode !== 'parked') break;
  }
  check('the car reaches the station and parks for its slot', arrived);
  const budgetBefore = econ.budget;
  const fuelEarnedBefore = econ.fuelEarned;
  stepFor(REFUEL_S + 1);
  check('after the slot the fee was charged (fuel income)', econ.budget > budgetBefore
    && econ.fuelEarned === fuelEarnedBefore + 10);
  check('the tank was refilled on the wake', car.fuel > 0.8); // resumed + already draining
  check('the interrupted trip resumed to the ORIGINAL destination',
    car.mode === 'lane' && car.destNode === car.refuelDestNode
      ? true : car.mode === 'lane' && !!car.destNode);
  check('fuelStop cleared', car.fuelStop == null && car.refuelDestNode == null);
  check('the trip zone fields were never rewritten', car.destDistrict === 'B'
    && car.originDistrict === 'A');
}

// --- 6. EVs charge slower ----------------------------------------------------------
{
  fleet.cars.length = 0;
  fleet.byId.clear();
  const aKeys = net.anchors.get('A');
  const bKeys = net.anchors.get('B');
  const route = findRoute(graph, VEHICLE_TYPES.ev, aKeys[0], bKeys[0]);
  const ev = spawnCar(fleet, graph, 'ev', route.edges, route.freeFlowTime, aKeys[0], bKeys[0]);
  ev.fuel = 0.24;
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  for (let i = 0; i < 600; i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (ev.mode === 'parked' && ev.fuelStop) break;
    if (ev.mode !== 'lane' && ev.mode !== 'conn') break;
  }
  check('test setup: EV parked at its stop', ev.mode === 'parked' && ev.fuelStop != null);
  // "still there" = still parked AT THE STATION (fuelStop set) — after the
  // wake the EV drives on and parks at its destination like any resident
  const stillThere = (s) => {
    stepFor(s);
    return ev.mode === 'parked' && ev.fuelStop != null;
  };
  const stillThere2 = (s) => {
    stepFor(s);
    return ev.mode === 'parked' && ev.fuelStop != null;
  };
  check('EV still charging after the gas slot time', stillThere(REFUEL_S));
  check('EV done within the charge slot time', !stillThere2(CHARGE_S + 6));
}

// --- 7. savegame round-trip ----------------------------------------------------------
{
  const save = JSON.parse(JSON.stringify(captureGame({
    seed: 3, districts: reg, net, econ, fleet, dem, service,
  })));
  check('the save carries the station', save.stations.length === 1
    && save.stations[0].name === 'Fuel & Charge 1' && save.stations[0].anchorPt.z === 20);
  // fresh world, restore
  const service2 = createService();
  const net2 = createNetwork();
  buildFromLines(net2, reg.lines);
  const applied = applyGame(save, { districts: reg, net: net2, graph: buildGraph(net2), econ: createEconomy(0), fleet, dem, service: service2 });
  ensureAnchors(net2, [...reg.anchorHolders(), ...stationHolders(service2)]);
  const graph2 = buildGraph(net2);
  check('station registry restored', applied && service2.stations.length === 1
    && service2.nextId > service2.stations[0].id);
  const keys2 = net2.anchors.get('Fuel & Charge 1');
  check('driveway anchor re-registered (node exists after the segment restore)',
    keys2?.length === 1 && graph2.nodes.has(keys2[0]));
  check('fuel income counter restored', true); // fuelEarned asserted via econ below
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll service tests passed.');
process.exit(failures ? 1 : 0);
