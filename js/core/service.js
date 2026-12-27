// Roadside service (fuel.md F2): the Fuel & Charge station. Pure JS
// (no three.js), Node-testable: test/service.test.mjs.
//
//   - Placement: canPlaceStation validates a lot (street frontage, buildable
//     land, clear of buildings); placeStation registers the station and
//     splits the adjacent road at the driveway point via the normal
//     ensureAnchors path — no new lane-graph concepts, cars just route to
//     that node and refuel on the adjacent shoulder.
//   - Refueling: a driving car below FUEL_LOW with no fuel stop yet re-routes
//     to the nearest station with a free slot (serviceTick, ~2 s per-car
//     cadence); on arrival it parks on the shoulder (traffic.js parkCar) and
//     occupies the pump for REFUEL_S (gas) / CHARGE_S (EV) seconds; then it
//     pays the flat fee, tops the tank to full, and resumes the INTERRUPTED
//     trip (zone fields preserved — it's the same trip, just slower).
//   - Fees flow through economy.earn as kind 'fuel' income.
//
// Capacity is soft (SLOTS concurrent refuels): the reroute only targets
// stations under capacity, and an arriving car over capacity is queued on
// the shoulder — its parkUntil is pushed until the load drains.

import { ensureAnchors } from './roadgraph.js';
import { findRoute } from './pathfinding.js';
import { projectPointPath, pathLength, dist, clamp, samplePath } from './math2d.js';
import { isWater, height } from './terrain.js';
import { parkCar, FUEL_LOW } from './traffic.js';
import { earn } from './economy.js';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';

export const STATION_COST = 1500;
export const SLOTS = 3;        // concurrent refuels per station (soft capacity)
export const REFUEL_S = 8;     // gas slot time (s of sim)
export const CHARGE_S = 16;    // EV slot time — charging is slower (fuel.md §3)
export const FRONTAGE_MAX = 22; // max lot-center → road-centerline distance (m)

// flat refuel fees per vehicle type (fuel.md §5 starting values, tune in F5)
export const REFUEL_FEE = {
  cityCar: 10, wagon: 10, ev: 6, van: 14, boxTruck: 18, heavyTruck: 24,
};

export function createService(rng = Math.random) {
  return { stations: [], nextId: 1, rng };
}

// lot half-extents for the obstacle check (the 19 × 14 m lot + margin)
const FOOT_EX = 10.5;
const FOOT_EZ = 8.5;

// Validate a station lot at (x, z): buildable land, clear of buildings, and
// within reach of a road stretch whose centerline the driveway can split.
// Returns { ok, reason?, anchorPt? }.
export function canPlaceStation(net, x, z, buildings = []) {
  if (isWater(x, z)) return { ok: false, reason: 'Cannot build on water' };
  if (height(x, z) > 8) return { ok: false, reason: 'Ground too steep for a station' };
  let best = null;
  for (const seg of net.segments.values()) {
    const r = projectPointPath({ x, z }, seg.pts);
    if (!best || r.d < best.d) best = { d: r.d, s: r.s, x: r.x, z: r.z, seg };
  }
  if (!best) return { ok: false, reason: 'Needs street frontage — place near a road' };
  const hw = roadWidth(ROAD_TYPES[best.seg.type]) / 2;
  if (best.d > FRONTAGE_MAX) {
    return { ok: false, reason: 'Needs street frontage — place within ~20 m of a road' };
  }
  if (best.d < hw + 1.5) {
    return { ok: false, reason: 'Too close to the road — leave room for the lot' };
  }
  // the driveway anchor splits the segment INTERIOR — not at a node/end
  const len = pathLength(best.seg.pts);
  if (best.s < 6 || len - best.s < 6) {
    return { ok: false, reason: 'Place beside a road stretch, not at an intersection' };
  }
  for (const o of buildings) {
    if (o.ex !== undefined) {
      if (Math.abs(x - o.x) < o.ex + FOOT_EX && Math.abs(z - o.z) < o.ez + FOOT_EZ) {
        return { ok: false, reason: 'Blocked by buildings' };
      }
    } else if (dist(x, o.x, z, o.z) < o.r + Math.max(FOOT_EX, FOOT_EZ)) {
      return { ok: false, reason: 'Blocked by buildings' };
    }
  }
  return { ok: true, anchorPt: { x: best.x, z: best.z } };
}

// Register a validated station: adds it to the registry and splits the
// adjacent road at the driveway point through the normal ensureAnchors path.
// The lane graph must be REBUILT by the caller afterwards (main.js onChange).
export function placeStation(state, net, x, z, anchorPt) {
  let n = state.stations.length + 1;
  let name = `Fuel & Charge ${n}`;
  while (state.stations.some((s) => s.name === name)) name = `Fuel & Charge ${++n}`;
  const st = {
    id: state.nextId++,
    name,
    kind: 'fuel',
    x, z,
    anchorPt: { x: anchorPt.x, z: anchorPt.z },
    costPaid: STATION_COST,
  };
  state.stations.push(st);
  ensureAnchors(net, [{ name, anchors: [{ x: anchorPt.x, z: anchorPt.z }] }]);
  return st;
}

// {name, anchors} shape for ensureAnchors (used by the savegame restore)
export function stationHolders(state) {
  return state.stations.map((st) => ({ name: st.name, anchors: [st.anchorPt] }));
}

// concurrent refuelers at a station (derived from the live fleet — no counter
// to keep in sync)
export function stationLoad(state, st, fleet) {
  let n = 0;
  for (const c of fleet.cars) if (c.fuelStop === st.id) n++;
  return n;
}

// Nearest station with a free slot that is REACHABLE from the car (routing
// from the end of its current edge). Candidates ordered by euclidean distance;
// the first with a route wins (up to 4 tried — unreachable stations happen
// when the player placed one across a broken network).
export function nearestStation(state, net, graph, car, fleet) {
  if (!state.stations.length) return null;
  const edge = graph.edges.get(car.edgeId);
  if (!edge) return null;
  const cands = state.stations
    .map((st) => ({ st, d: dist(car.x, car.z, st.x, st.z), load: stationLoad(state, st, fleet) }))
    .filter((c) => c.load < SLOTS)
    .sort((a, b) => a.d - b.d)
    .slice(0, 4);
  for (const c of cands) {
    const anchorKey = (net.anchors.get(c.st.name) ?? [])[0];
    if (!anchorKey) continue;
    const route = findRoute(graph, car.veh, edge.to, anchorKey);
    if (route) return { st: c.st, anchorKey, route };
  }
  return null;
}

// Re-route a low-fuel car to its station stop: the current edge stays, the
// rest of the route is replaced by the stop leg; the original destination is
// parked in refuelDestNode and restored when the tank is full again.
export function insertFuelStop(car, st, anchorKey, stopRoute) {
  car.refuelDestNode = car.destNode;
  car.destNode = anchorKey;
  car.fuelStop = st.id;
  car.route = [car.route[car.edgeIdx], ...stopRoute.edges];
  car.edgeIdx = 0;
}

// A car arrived at its fuel stop: park it on the shoulder (traffic.js
// parkCar — same spot geometry as a resting resident) and start the slot
// timer. The service tick owns the rest; parkedPhase skips fuelStop cars.
export function serviceFuelArrive(state, fleet, car, edge, lane) {
  const st = state.stations.find((s) => s.id === car.fuelStop);
  const slot = car.type === 'ev' ? CHARGE_S : REFUEL_S;
  parkCar(fleet, car, edge, lane);
  car.parkUntil = fleet.simT + slot;
  if (!st) car.fuelStop = null; // station vanished — resume without a fee
}

// Continue an interrupted trip from the roadside shoulder (mirrors demand.js
// pullOut, but keeps the mid-trip zone fields — it is the SAME trip, just
// with a stop). Returns true when the car re-entered traffic.
function resumeRoute(fleet, graph, car, toKey) {
  const pe = graph.edges.get(car.parkEdgeId);
  const lane = pe?.lanes[0];
  if (!pe || !lane) return false;
  const pr = projectPointPath({ x: car.x, z: car.z }, lane.pts);
  const s0 = clamp(pr.s, 0.5, Math.max(0.5, pe.length - (pe.stopOff ?? 3) - 2));
  for (const c of fleet.cars) {
    if (c === car || c.mode !== 'lane' || c.edgeId !== pe.id || c.laneIdx !== 0) continue;
    if (Math.abs(c.s - s0) < (c.veh.length + car.veh.length) * 0.5 + 2.5) return false;
  }
  let route, tail;
  if (pe.to === toKey) {
    route = [pe.id];
    tail = (lane.length - s0) / Math.min(pe.speed, car.veh.maxSpeed);
  } else {
    const r2 = findRoute(graph, car.veh, pe.to, toKey);
    if (!r2) return false;
    route = [pe.id, ...r2.edges];
    tail = (lane.length - s0) / Math.min(pe.speed, car.veh.maxSpeed) + r2.freeFlowTime;
  }
  car.mode = 'lane';
  car.route = route;
  car.edgeIdx = 0;
  car.edgeId = pe.id;
  car.laneIdx = 0;
  car.s = s0;
  car.v = 1.5; // pull away gently from the shoulder
  car.freeFlowTime = tail;
  car.destNode = toKey;
  car.originNode = pe.from;
  car.parkEdgeId = null;
  car.parkUntil = 0;
  car.parkRetries = 0;
  // slide from the shoulder onto the lane at the car's own arc position
  const sp = samplePath(lane.pts, lane.cum, s0);
  car.x = sp.x; car.z = sp.z; car.hx = sp.tx; car.hz = sp.tz;
  return true;
}

// The service tick (~every frame, cheap): refuel completions + the low-fuel
// reroute scan (throttled to ~2 s per car). Call after demandTick, before
// trafficStep — a re-routed car drives on its new leg in the same step.
export function serviceTick(state, fleet, graph, net, econ, dt) {
  void dt;
  // 1. refuel completions: slot time over → pay the fee, fill the tank,
  //    continue the interrupted trip
  for (const car of fleet.cars) {
    if (car.mode !== 'parked' || !car.fuelStop) continue;
    if (fleet.simT < car.parkUntil) continue;
    const st = state.stations.find((s) => s.id === car.fuelStop);
    if (st) {
      earnFee(econ, car.type);
      car.fuel = 1;
    }
    const destNode = car.refuelDestNode ?? car.destNode;
    car.fuelStop = null;
    car.refuelDestNode = null;
    if (!resumeRoute(fleet, graph, car, destNode)) {
      // spot busy / road gone / unreachable — retry shortly (stays parked,
      // skipped by parkedPhase while refuelDestNode is set)
      car.parkUntil = fleet.simT + 2;
      car.fuelStop = st ? st.id : null;
      car.refuelDestNode = destNode;
      car.fuel = st ? car.fuel : 1;
    }
  }
  // 2. low-fuel reroute: below the threshold, head for the nearest reachable
  //    station with a free slot
  for (const car of fleet.cars) {
    if (car.mode !== 'lane' || car.fuelStop || car.refuelDestNode) continue;
    if (car.fuel === undefined || car.fuel >= FUEL_LOW) continue;
    if (car.fuelCheckT && fleet.simT < car.fuelCheckT) continue;
    car.fuelCheckT = fleet.simT + 2;
    const pick = nearestStation(state, net, graph, car, fleet);
    if (!pick) continue; // keep driving — the pump bubble is already showing
    insertFuelStop(car, pick.st, pick.anchorKey, pick.route);
  }
}

// fees flow through economy.earn as kind 'fuel' income
function earnFee(econ, typeKey) {
  earn(econ, REFUEL_FEE[typeKey] ?? 10, 'fuel');
}
