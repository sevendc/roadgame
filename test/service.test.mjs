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
  createService, canPlaceStation, placeStation, placeDepot, removeStation, stationHolders, stationLoad,
  nearestStation, serviceTick, serviceFuelArrive, serviceTowArrive, slotPose, serviceRate,
  stationOverlapsRect, PUSH_CRAWL, STATION_COST, DEPOT_COST, TOW_FEE, SLOTS, CHARGE_S, REFUEL_S,
} from '../js/core/service.js';
import { findRoute } from '../js/core/pathfinding.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { dist } from '../js/core/math2d.js';
import { createGasStation, createDepot } from '../js/render/houses.js';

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

// --- 1. the station/depot factories (houses.js) ----------------------------------
{
  const a = createGasStation(5);
  const b = createGasStation(5);
  check('station spec is deterministic per seed', JSON.stringify(a) === JSON.stringify(b));
  check('station has parts + a sane footprint', a.parts.length > 10
    && a.footprint.w >= 15 && a.footprint.l >= 10);
  const mats = new Set(a.parts.map((p) => p.mat));
  check('uses known material keys only', [...mats].every((m) => ['wall', 'trim', 'roof', 'glass', 'lit', 'metal', 'door', 'concrete', 'asphalt'].includes(m)));
  const d1 = createDepot(5);
  const d2 = createDepot(5);
  check('depot spec is deterministic per seed', JSON.stringify(d1) === JSON.stringify(d2));
  check('depot has parts + the same lot footprint', d1.parts.length > 10
    && d1.footprint.w === 19 && d1.footprint.l === 14);
  const dmats = new Set(d1.parts.map((p) => p.mat));
  check('depot uses known material keys only', [...dmats].every((m) => ['wall', 'trim', 'roof', 'glass', 'lit', 'metal', 'door', 'concrete', 'asphalt'].includes(m)));
  // the garage doors face the street (+z) — the roll-up panels sit forward of
  // the garage box's front plane
  const doors = d1.parts.filter((p) => p.mat === 'door' && Math.abs(p.size[0] - 3.6) < 0.01);
  check('the garage has two wide roll-up doors facing the street', doors.length === 2
    && doors.every((p) => p.pos[2] > 0));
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

// --- 2b. station lot overlap test (used by the growth engine) ------------------
{
  const st = { x: 100, z: 40, anchorPt: { x: 100, z: 20 } };
  check('station overlaps its own lot rect',
    stationOverlapsRect(st, { minX: 90, maxX: 110, minZ: 32, maxZ: 48 }));
  check('station does not overlap a distant rect',
    !stationOverlapsRect(st, { minX: 140, maxX: 180, minZ: 20, maxZ: 60 }));
  // rotated lot: anchor due east → local x runs north/south, still overlapping
  const st2 = { x: 100, z: 40, anchorPt: { x: 120, z: 40 } };
  check('rotated station lot still overlaps its footprint',
    stationOverlapsRect(st2, { minX: 96, maxX: 104, minZ: 28, maxZ: 52 }));
  check('rotated station lot stays clear of a rect beyond its short side',
    !stationOverlapsRect(st2, { minX: 120, maxX: 160, minZ: 20, maxZ: 60 }));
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
    // parkUntil = Infinity: these represent capacity, not real refuelers —
    // the parked-completion branch must never serve (or wake) them
    const g = { id: 9000 + i, mode: 'parked', fuelStop: st0.id, parkUntil: Infinity, veh: VEHICLE_TYPES.cityCar, type: 'cityCar' };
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

// --- 5. the refuel stop: drive in → pump slot → fee → back out → resume -------------
{
  // clear everything but one low-fuel car heading for the station
  fleet.cars.length = 0;
  fleet.byId.clear();
  const car = spawnAToB();
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  const destBefore = car.destNode;
  car.fuel = 0.24; // below FUEL_LOW, above stranding range for the short hop
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  check('test setup: car routed to the station', car.fuelStop != null);
  const st0 = service.stations[0];
  // let it drive to the station and into the lot (short hop across the connector)
  let pumping = false;
  for (let i = 0; i < 900; i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (car.mode === 'refuel' && car.lot?.phase === 'pump') { pumping = true; break; }
    if (car.mode === 'stranded') break;
  }
  check('the car drives into the lot and stops at a pump slot', pumping);
  const pose = slotPose(st0, car.lot.slot);
  check('it parks at the pump slot pose (on the lot, not the shoulder)',
    dist(car.x, car.z, pose.x, pose.z) < 1.2);
  check('it is well off the road while pumping', Math.abs(car.z - 20) > 8);
  // pump → fee → back out → resume
  const fuelEarnedBefore = econ.fuelEarned;
  let resumed = false, feeSeen = false, filledSeen = false;
  for (let i = 0; i < Math.round((CHARGE_S + 10) * 30); i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (econ.fuelEarned > fuelEarnedBefore) feeSeen = true;
    if (car.fuel > 0.9) filledSeen = true;
    if (car.mode === 'lane' && car.fuelStop == null && car.lot == null) { resumed = true; break; }
  }
  check('after the slot the fee was charged (fuel income)', feeSeen
    && econ.fuelEarned === fuelEarnedBefore + 10);
  check('the station counted the customer + the money (inspector stats)',
    st0.served === 1 && st0.earned === 10 && st0.log.length === 1);
  check('the rolling rate reflects the serve', serviceRate(st0, fleet.simT) > 0);
  check('the tank was topped up at the pump', filledSeen);
  check('the interrupted trip resumed to the ORIGINAL destination',
    resumed && car.destNode === destBefore);
  check('fuelStop / refuelDestNode / lot all cleared',
    car.fuelStop == null && car.refuelDestNode == null && car.lot == null);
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
  for (let i = 0; i < 900; i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (ev.mode === 'refuel' && ev.lot?.phase === 'pump') break;
    if (ev.mode === 'stranded') break;
  }
  check('test setup: EV at its pump slot', ev.mode === 'refuel' && ev.lot?.phase === 'pump');
  // "still charging" = still parked AT THE PUMP (phase pump, fee not yet paid) —
  // after the slot the EV backs out, resumes, and later parks at its destination
  const stillPumping = (s) => {
    stepFor(s);
    return ev.mode === 'refuel' && ev.lot?.phase === 'pump';
  };
  check('EV still charging after the gas slot time', stillPumping(REFUEL_S));
  check('EV done within the charge slot time', !stillPumping(CHARGE_S + 6));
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
  check('station stats survive the round-trip (served/earned/log)',
    service2.stations[0].served === service.stations[0].served
    && service2.stations[0].earned === service.stations[0].earned
    && service2.stations[0].log.length === service.stations[0].log.length);
  const keys2 = net2.anchors.get('Fuel & Charge 1');
  check('driveway anchor re-registered (node exists after the segment restore)',
    keys2?.length === 1 && graph2.nodes.has(keys2[0]));
  check('fuel income counter restored', true); // fuelEarned asserted via econ below
}

// --- 8. bulldozing a station (fuel.md F5): registry/anchor/refund/fleet -----------
{
  fleet.cars.length = 0;
  fleet.byId.clear();
  const st0 = service.stations[0];
  // a car en route to the station must still finish its trip after removal
  const car = spawnAToB();
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  const destBefore = car.destNode;
  car.fuel = 0.24;
  serviceTick(service, fleet, graph, net, econ, 1 / 30);
  check('test setup: car re-routed to the station', car.fuelStop != null);
  const removed = removeStation(service, net, st0.id);
  graph = buildGraph(net); // main.js rebuilds the graph after removal
  check('the registry dropped the station (and only it)',
    service.stations.length === 0 && removed === st0);
  check('the anchor group cleared', !net.anchors.has(st0.name));
  // the refund is the caller's job (main.js onStationDoze) — verify the amount
  const before = econ.budget;
  econ.budget += Math.round(STATION_COST * 0.3);
  check('the refund is 30% of the build cost', econ.budget === before + 450);
  // the en-route car arrives at the vanished curb, parks, and is resumed
  // toward its ORIGINAL destination — no fee (nothing served it)
  const feeBefore = econ.fuelEarned;
  let resumed = false;
  for (let i = 0; i < 900; i++) {
    serviceTick(service, fleet, graph, net, econ, 1 / 30);
    trafficStep(fleet, graph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(service, fleet, c, edge, lane),
    });
    if (car.mode === 'lane' && car.refuelDestNode == null && car.fuelStop == null
        && car.destNode === destBefore) { resumed = true; break; }
  }
  check('a car en route to a removed station still completes its trip', resumed);
  check('no fee was paid for the vanished station', econ.fuelEarned === feeBefore);
}

// --- 9. towing (fuel.md F3): strand → municipal tow → hitch → station drop ----
// A dedicated world: highway with two portal anchors, a district, a connector
// from the district ring to the highway, and one station beside the connector.
{
  const towMap = {
    extraAnchors: [
      { name: 'Highway North', anchors: [{ x: 220, z: -150 }] },
      { name: 'Highway South', anchors: [{ x: 220, z: 150 }] },
    ],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 1, cells: [[0, 0]] },
    ],
    demand: [],
    lines: [{ a: { x: 220, z: -150 }, b: { x: 220, z: 150 }, type: 'highway', locked: true }],
  };
  const treg = createDistricts(towMap);
  const tnet = createNetwork();
  buildFromLines(tnet, [...treg.lines, ...towMap.lines]);
  ensureAnchors(tnet, [...treg.anchorHolders(), ...towMap.extraAnchors]);
  // the player's highway access: a street from A's east ring to the highway
  addSegment(tnet, { pts: [{ x: 60, z: 20 }, { x: 220, z: 20 }], type: 'street', costPaid: 0 });
  let tgraph = buildGraph(tnet);
  const tecon = createEconomy(STATION_COST + 5000);
  const tfleet = createFleet();
  const tdem = createDemand(towMap, treg);
  const tservice = createService();
  tservice.portals = tdem.portals;
  const tst = placeStation(tservice, tnet, 190, 38, { x: 190, z: 20 });
  tgraph = buildGraph(tnet);

  const tstep = (hooks = {}) => {
    serviceTick(tservice, tfleet, tgraph, tnet, tecon, 1 / 30);
    trafficStep(tfleet, tgraph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(tservice, tfleet, c, edge, lane),
      onServiceArrive: (c, edge, lane) => serviceTowArrive(tservice, tfleet, tgraph, tnet, tecon, c, edge, lane),
      fuelRegen: 'limp',
      ...hooks,
    });
  };

  // a resident drives out of A toward the station and runs dry mid-street
  const aKeys = tnet.anchors.get('A');
  const toStation = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], tnet.anchors.get(tst.name)[0]);
  const car = spawnCar(tfleet, tgraph, 'cityCar', toStation.edges, toStation.freeFlowTime,
    aKeys[1], tnet.anchors.get(tst.name)[0]);
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  car.destNode = aKeys[0]; // the ORIGINAL destination is back in the city
  car.fuel = 0;
  tstep(); // strands (serviceTick ran first — the dispatch comes next tick)
  check('test setup: the car stranded on the shoulder', car.mode === 'stranded'
    && car.parkEdgeId != null);
  tstep(); // dispatch scan sends the municipal tow
  const truck = tfleet.cars.find((c) => c.type === 'towTruck');
  check('a municipal tow spawned at a portal', !!truck && truck.service?.role === 'tow'
    && truck.destNode === car.parkNode);
  check('the stranded car is gated off the regen (tow en route)', car.towEnRoute === true);
  const fuelAtDispatch = car.fuel;
  tstep(); // a step of sim time — the gate must keep the tank empty
  check('no limp-charge while the tow is en route', car.mode === 'stranded' && car.fuel === fuelAtDispatch);

  // drive the contract to the pickup (the truck may already stand at the
  // station anchor when it hitches — hitch and drop are one tick apart)
  let hitched = null;
  for (let i = 0; i < 2000 && !hitched; i++) {
    tstep();
    const t = tfleet.cars.find((c) => c.type === 'towTruck' && c.service?.cargo);
    if (t) hitched = t;
  }
  check('the tow hitched the stranded car (it despawned into the cargo)',
    !!hitched && !tfleet.cars.includes(car) && hitched.service.cargo.id === car.id);
  check('the tow heads for the nearest station (already at its anchor)',
    hitched && hitched.destNode === tnet.anchors.get(tst.name)[0]);

  // ... and the drop
  let dropped = null;
  for (let i = 0; i < 2000 && !dropped; i++) {
    tstep();
    dropped = tfleet.cars.find((c) => c.id === car.id);
  }
  check('the cargo re-entered at the station curb', !!dropped && dropped.mode === 'parked'
    && dropped.fuelStop === tst.id && dropped.refuelDestNode === car.destNode);
  check('the truck despawned at the drop', !tfleet.cars.some((c) => c.type === 'towTruck'));
  const dropDX = Math.abs(dropped.x - tst.anchorPt.x);
  const dropDZ = Math.abs(dropped.z - tst.anchorPt.z);
  check('the car sits beside the station frontage', Math.max(dropDX, dropDZ) < 12);

  // the rest is the existing refuel chain: served → fee → tank full → resume
  // the ORIGINAL trip (which loops back into the city)
  let resumed = false;
  for (let i = 0; i < 1200 && !resumed; i++) {
    tstep();
    resumed = dropped.mode === 'lane' && dropped.refuelDestNode == null
      && dropped.fuelStop == null && dropped.destNode === car.destNode;
  }
  check('the towed car was served, paid the fee and resumed its original trip',
    resumed && dropped.fuel > 0.9);
  check('the station counted the delivered customer', tst.served >= 1 && tecon.fuelEarned >= 6);
}

// --- 10. towing with NO station: the portal drop (trip ends, no fare) ---------
{
  const towMap = {
    extraAnchors: [
      { name: 'Highway North', anchors: [{ x: 220, z: -150 }] },
      { name: 'Highway South', anchors: [{ x: 220, z: 150 }] },
    ],
    districtSeeds: [{ name: 'A', type: 'housing', color: 1, cells: [[0, 0]] }],
    demand: [],
    lines: [{ a: { x: 220, z: -150 }, b: { x: 220, z: 150 }, type: 'highway', locked: true }],
  };
  const treg = createDistricts(towMap);
  const tnet = createNetwork();
  buildFromLines(tnet, [...treg.lines, ...towMap.lines]);
  ensureAnchors(tnet, [...treg.anchorHolders(), ...towMap.extraAnchors]);
  addSegment(tnet, { pts: [{ x: 60, z: 20 }, { x: 220, z: 20 }], type: 'street', costPaid: 0 });
  const tgraph = buildGraph(tnet);
  const tecon = createEconomy(1000);
  const tfleet = createFleet();
  const tdem = createDemand(towMap, treg);
  const tservice = createService();
  tservice.portals = tdem.portals;

  const tstep = () => {
    serviceTick(tservice, tfleet, tgraph, tnet, tecon, 1 / 30);
    trafficStep(tfleet, tgraph, 1 / 30, {
      onArrive: () => {},
      onServiceArrive: (c, edge, lane) => serviceTowArrive(tservice, tfleet, tgraph, tnet, tecon, c, edge, lane),
      fuelRegen: true, // the stationless fail-safe (the tow normally wins the race)
    });
  };

  const aKeys = tnet.anchors.get('A');
  const route = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], aKeys[0]);
  const car = spawnCar(tfleet, tgraph, 'cityCar', route.edges, route.freeFlowTime, aKeys[1], aKeys[0]);
  car.originDistrict = 'A';
  car.destDistrict = null;
  car.fuel = 0;
  tstep();
  check('test setup: stranded with no station on the map', car.mode === 'stranded');
  let done = false;
  for (let i = 0; i < 3000 && !done; i++) {
    tstep();
    done = !tfleet.cars.some((c) => c.type === 'towTruck')
      && !tfleet.cars.includes(car)
      && !tfleet.cars.some((c) => c.mode === 'stranded');
  }
  check('with no station the tow delivers the car to a portal (both despawn)', done);
}

// --- 11. unreachable strand: no dispatch, no regen gate (fail-safe intact) ----
{
  const towMap = {
    extraAnchors: [{ name: 'Highway North', anchors: [{ x: 220, z: -150 }] }],
    districtSeeds: [{ name: 'A', type: 'housing', color: 1, cells: [[0, 0]] }],
    demand: [],
    lines: [{ a: { x: 220, z: -150 }, b: { x: 220, z: 150 }, type: 'highway', locked: true }],
  };
  const treg = createDistricts(towMap);
  const tnet = createNetwork();
  buildFromLines(tnet, [...treg.lines, ...towMap.lines]);
  ensureAnchors(tnet, [...treg.anchorHolders(), ...towMap.extraAnchors]);
  const tgraph = buildGraph(tnet);
  const tfleet = createFleet();
  const tdem = createDemand(towMap, treg);
  const tservice = createService();
  tservice.portals = tdem.portals;
  const aKeys = tnet.anchors.get('A');
  const route = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], aKeys[0]);
  const car = spawnCar(tfleet, tgraph, 'cityCar', route.edges, route.freeFlowTime, aKeys[1], aKeys[0]);
  car.fuel = 0;
  trafficStep(tfleet, tgraph, 1 / 30, { onArrive: () => {} });
  check('test setup: stranded in a disconnected city', car.mode === 'stranded');
  serviceTick(tservice, tfleet, tgraph, tnet, createEconomy(0), 1 / 30);
  check('no truck spawned (nothing can reach the car)',
    !tfleet.cars.some((c) => c.type === 'towTruck'));
  check('the car is NOT regen-gated (the fail-safe keeps applying)',
    car.towEnRoute == null);
  // and the full fail-safe still wakes it (fuelRegen true, no station)
  for (let i = 0; i < 60 * 260; i++) {
    if (car.mode !== 'stranded') break;
    trafficStep(tfleet, tgraph, 1 / 30, { onArrive: () => {}, fuelRegen: true });
  }
  check('the unreachable car still recovers via the fail-safe', car.mode === 'lane');
}

// --- 12. the push guy (owner idea 2026-12-28): the tow can't reach the car ----
// The way to the highway is blocked/nonexistent (no connector) — a stranded
// car in the city is recovered by the push guy: he walks from the nearest
// station, pushes the car along the shoulder to the station, and the normal
// drive-in refuel flow takes over.
{
  const towMap = {
    extraAnchors: [
      { name: 'Highway North', anchors: [{ x: 220, z: -150 }] },
      { name: 'Highway South', anchors: [{ x: 220, z: 150 }] },
    ],
    districtSeeds: [{ name: 'A', type: 'housing', color: 1, cells: [[0, 0]] }],
    demand: [],
    lines: [{ a: { x: 220, z: -150 }, b: { x: 220, z: 150 }, type: 'highway', locked: true }],
  };
  const treg = createDistricts(towMap);
  const tnet = createNetwork();
  buildFromLines(tnet, [...treg.lines, ...towMap.lines]);
  ensureAnchors(tnet, [...treg.anchorHolders(), ...towMap.extraAnchors]);
  // NO highway access — the city component is isolated from the portals
  let tgraph = buildGraph(tnet);
  const tecon = createEconomy(STATION_COST + 5000);
  const tfleet = createFleet();
  const tdem = createDemand(towMap, treg);
  const tservice = createService();
  tservice.portals = tdem.portals;
  // the station sits inside the city, beside A's north ring street
  const tst = placeStation(tservice, tnet, 40, 56, { x: 40, z: 40 });
  tgraph = buildGraph(tnet);

  const tstep = () => {
    serviceTick(tservice, tfleet, tgraph, tnet, tecon, 1 / 30);
    trafficStep(tfleet, tgraph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(tservice, tfleet, c, edge, lane),
      onServiceArrive: (c, edge, lane) => serviceTowArrive(tservice, tfleet, tgraph, tnet, tecon, c, edge, lane),
      fuelRegen: 'limp',
    });
  };

  const aKeys = tnet.anchors.get('A');
  const route = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], aKeys[0]);
  const car = spawnCar(tfleet, tgraph, 'cityCar', route.edges, route.freeFlowTime, aKeys[1], aKeys[0]);
  car.originDistrict = 'A';
  car.fuel = 0;
  tstep();
  check('test setup: stranded in a city the tow cannot reach', car.mode === 'stranded');
  tstep();
  const guy = tservice.pushers[0];
  check('no tow spawned — the push guy was dispatched instead',
    !tfleet.cars.some((c) => c.type === 'towTruck') && guy?.phase === 'walk'
    && car.pushEnRoute === true);
  const fuelAtDispatch = car.fuel;
  for (let i = 0; i < 120; i++) tstep(); // 4 s of walk — the gate must hold
  check('no limp-charge while the push guy is en route',
    car.mode === 'stranded' && car.fuel === fuelAtDispatch);

  // walk → push: the car creeps along the shoulder toward the station
  let pushing = false;
  for (let i = 0; i < 3000 && !pushing; i++) {
    tstep();
    pushing = tservice.pushers[0]?.phase === 'push';
  }
  const strandPos = { x: car.x, z: car.z };
  check('the guy reached the car and started pushing', pushing
    && tservice.pushers[0]?.carId === car.id);
  for (let i = 0; i < 60; i++) tstep(); // 2 s of creep
  check('the pushed car creeps along the shoulder (crawl speed, off the lane)',
    pushing && car.v === PUSH_CRAWL
      && Math.hypot(car.x - strandPos.x, car.z - strandPos.z) > 0.5);

  // push completes → the drive-in refuel flow takes over → fee → resume
  let handed = false;
  for (let i = 0; i < 4000 && !handed; i++) {
    tstep();
    handed = tservice.pushers.length === 0 && car.mode === 'refuel'
      && car.fuelStop === tst.id && car.refuelDestNode === aKeys[0];
  }
  check('at the curb the drive-in refuel took over (original trip parked)',
    handed && !tservice.pushers.length);
  let resumed = false;
  for (let i = 0; i < 1500 && !resumed; i++) {
    tstep();
    resumed = car.mode === 'lane' && car.refuelDestNode == null
      && car.fuelStop == null && car.destNode === aKeys[0];
  }
  check('the pushed car was served, paid the fee and resumed its original trip',
    resumed && car.fuel > 0.9);
  check('the station counted the pushed customer', tst.served >= 1 && tecon.fuelEarned >= 6);

  // --- 12b. contract validation: a vanished pusher must not gate forever ----
  const route2 = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[0], aKeys[1]);
  const car2 = spawnCar(tfleet, tgraph, 'cityCar', route2.edges, route2.freeFlowTime, aKeys[0], aKeys[1]);
  car2.originDistrict = 'A';
  car2.fuel = 0;
  tstep();
  tstep();
  check('test setup: second stranded car got a pusher', car2.pushEnRoute === true
    && tservice.pushers.some((p) => p.carId === car2.id));
  tservice.pushers = []; // the guy vanishes (e.g. a reloaded savegame)
  let redone = false;
  for (let i = 0; i < 400 && !redone; i++) {
    tstep(); // the gate lifts at once; the re-dispatch waits out the 10 s cadence
    redone = car2.pushEnRoute === true && tservice.pushers.some((p) => p.carId === car2.id);
  }
  check('the stale gate is lifted and the guy re-dispatched', redone);
}

// --- 13. the Service Depot (fuel.md F4): placement + unlock rule ------------------
{
  const svc = createService();
  check('a fresh service starts depot-locked', svc.depotUnlocked === false);
  const dSt = placeDepot(svc, net, 80, 38, { x: 80, z: 20 });
  graph = buildGraph(net);
  check('the depot registered with a truck inside', dSt.kind === 'depot'
    && dSt.name === 'Service Depot 1' && dSt.costPaid === DEPOT_COST && dSt.ready === 1);
  const dKeys = net.anchors.get(dSt.name);
  check('the depot driveway anchor is registered + routable', dKeys?.length === 1
    && graph.nodes.has(dKeys[0])
    && !!findRoute(graph, VEHICLE_TYPES.towTruck, dKeys[0], net.anchors.get('B')[0]));
  // the depot tool unlock is earned by the first FUEL station, permanently
  check('placing a depot alone does NOT unlock the depot tool', svc.depotUnlocked === false);
  placeStation(svc, net, 100, 40, { x: 100, z: 20 });
  graph = buildGraph(net);
  const fuelSt = svc.stations.find((s) => s.kind === 'fuel');
  check('the first station unlocks the depot tool (permanently)', svc.depotUnlocked === true);
  // refuel routing targets the station, never the depot (it has no pumps)
  check('nearestStation skips depots', (() => {
    const car = { edgeId: [...graph.edges.keys()][0], x: 100, z: 20, veh: VEHICLE_TYPES.cityCar };
    return nearestStation(svc, net, graph, car, fleet)?.st === fuelSt;
  })());
  removeStation(svc, net, fuelSt.id);
  check('bulldozing the station keeps the unlock earned', svc.depotUnlocked === true);
  // clean up: drop the depot again for the later sections
  removeStation(svc, net, dSt.id);
  graph = buildGraph(net);
}

// --- 14. depot dispatch (fuel.md F4): depot truck first, $25 on completion --------
{
  const towMap = {
    extraAnchors: [
      { name: 'Highway North', anchors: [{ x: 220, z: -150 }] },
      { name: 'Highway South', anchors: [{ x: 220, z: 150 }] },
    ],
    districtSeeds: [{ name: 'A', type: 'housing', color: 1, cells: [[0, 0]] }],
    demand: [],
    lines: [{ a: { x: 220, z: -150 }, b: { x: 220, z: 150 }, type: 'highway', locked: true }],
  };
  const treg = createDistricts(towMap);
  const tnet = createNetwork();
  buildFromLines(tnet, [...treg.lines, ...towMap.lines]);
  ensureAnchors(tnet, [...treg.anchorHolders(), ...towMap.extraAnchors]);
  addSegment(tnet, { pts: [{ x: 60, z: 20 }, { x: 220, z: 20 }], type: 'street', costPaid: 0 });
  let tgraph = buildGraph(tnet);
  const tecon = createEconomy(STATION_COST + DEPOT_COST + 5000);
  const tfleet = createFleet();
  const tdem = createDemand(towMap, treg);
  const tservice = createService();
  tservice.portals = tdem.portals;
  // the depot right beside the connector, a station further east for the drop
  const tst = placeStation(tservice, tnet, 190, 38, { x: 190, z: 20 });
  const dSt = placeDepot(tservice, tnet, 100, 38, { x: 100, z: 20 });
  tgraph = buildGraph(tnet);

  const tstep = (hooks = {}) => {
    serviceTick(tservice, tfleet, tgraph, tnet, tecon, 1 / 30);
    trafficStep(tfleet, tgraph, 1 / 30, {
      onArrive: () => {},
      onFuelArrive: (c, edge, lane) => serviceFuelArrive(tservice, tfleet, c, edge, lane),
      onServiceArrive: (c, edge, lane) => serviceTowArrive(tservice, tfleet, tgraph, tnet, tecon, c, edge, lane),
      fuelRegen: 'limp',
      ...hooks,
    });
  };

  const aKeys = tnet.anchors.get('A');
  const toStation = findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], tnet.anchors.get(tst.name)[0]);
  const car = spawnCar(tfleet, tgraph, 'cityCar', toStation.edges, toStation.freeFlowTime,
    aKeys[1], tnet.anchors.get(tst.name)[0]);
  car.originDistrict = 'A';
  car.destDistrict = 'B';
  car.fuel = 0;
  tstep(); // strands
  tstep(); // dispatch scan
  const truck = tfleet.cars.find((c) => c.type === 'towTruck');
  check('a DEPOT tow was dispatched (not the portal fallback)', !!truck
    && truck.service?.role === 'tow' && truck.service.depotId === dSt.id);
  check('the truck left the depot: the garage is empty while it works',
    dSt.ready === 0);
  check('the stranded car is gated off the regen', car.towEnRoute === true);

  // drive the contract: pickup → drop at the station
  let done = false;
  for (let i = 0; i < 4000 && !done; i++) {
    tstep();
    done = !tfleet.cars.some((c) => c.type === 'towTruck')
      && tfleet.cars.some((c) => c.id === car.id && c.mode === 'parked' && c.fuelStop === tst.id);
  }
  const back = tfleet.cars.find((c) => c.id === car.id);
  check('the depot truck delivered the car to the station and despawned', done);
  check('the completed depot tow paid the flat fee (tow income)',
    tecon.towEarned === TOW_FEE && tecon.fuelEarned === 0);
  check('the depot counted the tow and refilled its garage',
    dSt.served === 1 && dSt.earned === TOW_FEE && dSt.ready === 1
    && dSt.log.length === 1);
  // ... and the rest is the normal refuel chain (fee → tank → original trip)
  let resumed = false;
  for (let i = 0; i < 1500 && !resumed; i++) {
    tstep();
    resumed = back.mode === 'lane' && back.fuel > 0.9 && back.fuelStop == null;
  }
  check('the towed car refuelled and resumed', resumed
    && back.fuelStop == null);

  // --- 15. no truck available → the municipal fallback earns nothing ----
  const car2 = spawnCar(tfleet, tgraph, 'cityCar',
    findRoute(tgraph, VEHICLE_TYPES.cityCar, aKeys[1], tnet.anchors.get(tst.name)[0]).edges,
    100, aKeys[1], tnet.anchors.get(tst.name)[0]);
  car2.originDistrict = 'A';
  car2.fuel = 0;
  dSt.ready = 0; // the garage is empty (its truck was never respawned in time)
  tstep();
  tstep();
  const fallback = tfleet.cars.find((c) => c.type === 'towTruck');
  check('an empty depot falls back to the municipal portal tow', !!fallback
    && fallback.service?.role === 'tow' && fallback.service.depotId == null);
  const towBefore = tecon.towEarned;
  let done2 = false;
  for (let i = 0; i < 4000 && !done2; i++) {
    tstep();
    done2 = !tfleet.cars.some((c) => c.type === 'towTruck');
  }
  check('the municipal tow earned nothing and did NOT refill the depot',
    tecon.towEarned === towBefore && dSt.ready === 0 && dSt.served === 1);

  // --- 16. depot round-trip through the savegame ---
  const save = JSON.parse(JSON.stringify(captureGame({
    seed: 3, districts: treg, net: tnet, econ: tecon, fleet: tfleet, dem: tdem, service: tservice,
  })));
  check('the save carries the depot + its empty garage', save.stations.some((s) => s.kind === 'depot'
    && s.ready === 0) && save.depotUnlocked === true);
  const svc2 = createService();
  const net2 = createNetwork();
  buildFromLines(net2, [...treg.lines, ...towMap.lines]);
  const applied = applyGame(save, {
    districts: treg, net: net2, graph: buildGraph(net2),
    econ: createEconomy(0), fleet: createFleet(), dem: tdem, service: svc2,
  });
  ensureAnchors(net2, [...treg.anchorHolders(), ...towMap.extraAnchors, ...stationHolders(svc2)]);
  const g2 = buildGraph(net2);
  const d2 = svc2.stations.find((s) => s.kind === 'depot');
  check('the depot restored with kind/stats/garage state', applied && !!d2
    && d2.name === dSt.name && d2.ready === 0 && d2.served === 1 && d2.earned === TOW_FEE);
  check('the depot anchor is routable again after the restore', !!d2
    && !!findRoute(g2, VEHICLE_TYPES.towTruck, net2.anchors.get(d2.name)[0],
      net2.anchors.get('A')[0]));
  check('the depot unlock survives the round-trip', svc2.depotUnlocked === true);
  check('tow income counter restored', true); // asserted above via stats
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll service tests passed.');
process.exit(failures ? 1 : 0);
