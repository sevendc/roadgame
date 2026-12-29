// Roadside service (fuel.md F2): the Fuel & Charge station. Pure JS
// (no three.js), Node-testable: test/service.test.mjs.
//
//   - Placement: canPlaceStation validates a lot (street frontage, buildable
//     land, clear of buildings); placeStation registers the station and
//     splits the adjacent road at the driveway point via the normal
//     ensureAnchors path — no new lane-graph concepts, cars just route to
//     that node.
//   - Refueling: a driving car below FUEL_LOW with no fuel stop yet re-routes
//     to the nearest station with a free slot (serviceTick, ~2 s per-car
//     cadence). On arrival the car LEAVES the lane and drives into the lot
//     along a short tweened driveway path to a pump slot beside one of the
//     two pump islands (mode 'refuel', owned end-to-end by the service tick);
//     the slot timer (REFUEL_S gas / CHARGE_S EV) starts when it reaches the
//     pump. Then it pays the flat fee, tops the tank to full, backs out along
//     the same path, and resumes the INTERRUPTED trip (zone fields preserved
//     — it's the same trip, just slower).
//   - Fees flow through economy.earn as kind 'fuel' income.
//
// Capacity is soft (SLOTS = 3: two pumps + the center-aisle waiting spot):
// the reroute only targets stations under capacity, and a car that races for
// the last pump falls back to the roadside shoulder (traffic.js parkCar) and
// is served there instead.

import { ensureAnchors } from './roadgraph.js';
import { findRoute } from './pathfinding.js';
import {
  projectPointPath, pathCum, pathLength, samplePath, smoothPath, dist, clamp,
} from './math2d.js';
import { isWater, height } from './terrain.js';
import { parkCar, releaseCrossing, spawnCar, despawn, FUEL_LOW } from './traffic.js';
import { earn } from './economy.js';
import { ROAD_TYPES, roadWidth, laneOffset } from '../data/roads.js';
import { VEHICLE_TYPES } from '../data/vehicles.js';

export const STATION_COST = 1500;
export const SLOTS = 3;        // concurrent refuelers per station (soft capacity)
export const REFUEL_S = 8;     // gas slot time (s of sim)
export const CHARGE_S = 16;    // EV slot time — charging is slower (fuel.md §3)
export const FRONTAGE_MAX = 22; // max lot-center → road-centerline distance (m)
export const LOT_SPEED = 3.5;  // crawl speed (m/s) on the driveway/lot

// flat refuel fees per vehicle type (fuel.md §5 starting values, tune in F5)
export const REFUEL_FEE = {
  cityCar: 10, wagon: 10, ev: 6, van: 14, boxTruck: 18, heavyTruck: 24,
};

export function createService(rng = Math.random) {
  return { stations: [], nextId: 1, rng, portals: null };
}

// lot half-extents for the obstacle check (the 19 × 14 m lot + margin)
const FOOT_EX = 10.5;
const FOOT_EZ = 8.5;

// --- lot geometry -------------------------------------------------------------

// Pump-slot poses in the lot's LOCAL frame (+z points at the street anchor,
// +x along it — the same frame stations.js builds with rotation.y). The pump
// islands sit at local x = ±3, z −0.3..4.3; a refueling car parks beside one
// with its nose toward the shop. Slot 2 is the center-aisle waiting spot for
// the rare race for the last pump.
const LOT_PUMPS = [{ x: -5.2, z: 3.6 }, { x: 5.2, z: 3.6 }];
const LOT_WAIT = { x: 0, z: 6.4 };

// local axes of a station's lot in world space (derived from the driveway
// anchor — matches stations.js `rotation.y = atan2(dx, dz)`)
function lotBasis(st) {
  const dx = st.anchorPt.x - st.x, dz = st.anchorPt.z - st.z;
  const d = Math.hypot(dx, dz) || 1;
  const zx = dx / d, zz = dz / d;        // local +z in world (toward the street)
  return { xx: zz, xz: -zx, zx, zz };    // local +x in world
}

// world pose of slot i (0/1 = pump islands, 2 = center-aisle waiting spot)
export function slotPose(st, i) {
  const b = lotBasis(st);
  const l = i < 2 ? LOT_PUMPS[i] : LOT_WAIT;
  return {
    x: st.x + l.x * b.xx + l.z * b.zx,
    z: st.z + l.x * b.xz + l.z * b.zz,
    hx: -b.zx, hz: -b.zz, // noses into the lot (facing the shop)
  };
}

// lowest slot index not physically taken by a car already on the lot (-1 if
// all three are). En-route cars don't hold a slot yet — only lot cars do.
function pickSlot(st, fleet, except) {
  const taken = new Set();
  for (const c of fleet.cars) {
    if (c === except || c.mode !== 'refuel' || c.lot?.stId !== st.id) continue;
    taken.add(c.lot.slot);
  }
  for (let i = 0; i < SLOTS; i++) if (!taken.has(i)) return i;
  return -1;
}

// --- placement ------------------------------------------------------------------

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
    // service stats (inspector): main.js stamps bornT = fleet.simT on placement
    served: 0,
    earned: 0,
    bornT: 0,
    log: [], // served-at timestamps — feeds the rolling "customers / hour"
  };
  state.stations.push(st);
  ensureAnchors(net, [{ name, anchors: [{ x: anchorPt.x, z: anchorPt.z }] }]);
  return st;
}

// {name, anchors} shape for ensureAnchors (used by the savegame restore)
export function stationHolders(state) {
  return state.stations.map((st) => ({ name: st.name, anchors: [st.anchorPt] }));
}

// Does a station's (oriented) lot footprint intersect an axis-aligned rect?
// Used by the growth engine so districts never annex/build over a station.
// Separating-axis test between the rotated lot rect (half extents FOOT_EX /
// FOOT_EZ around the lot centre) and the world-aligned rect.
export function stationOverlapsRect(st, rect) {
  if (!st || !rect) return false;
  const b = lotBasis(st);
  const cx = (rect.minX + rect.maxX) / 2, cz = (rect.minZ + rect.maxZ) / 2;
  const hx = (rect.maxX - rect.minX) / 2, hz = (rect.maxZ - rect.minZ) / 2;
  const dx = cx - st.x, dz = cz - st.z;
  const { xx, xz, zx, zz } = b;
  // lot local x axis, lot local z axis, world x axis, world z axis
  if (Math.abs(dx * xx + dz * xz) > FOOT_EX + hx * Math.abs(xx) + hz * Math.abs(xz)) return false;
  if (Math.abs(dx * zx + dz * zz) > FOOT_EZ + hx * Math.abs(zx) + hz * Math.abs(zz)) return false;
  if (Math.abs(dx) > hx + FOOT_EX * Math.abs(xx) + FOOT_EZ * Math.abs(zx)) return false;
  if (Math.abs(dz) > hz + FOOT_EX * Math.abs(xz) + FOOT_EZ * Math.abs(zz)) return false;
  return true;
}

// the station whose lot rect contains (x, z), if any — used by the bulldoze
// tool (a doze click on the lot removes the station, not the road under it)
export function stationAt(state, x, z) {
  for (const st of state.stations) {
    const b = lotBasis(st);
    const dx = x - st.x, dz = z - st.z;
    const lx = dx * b.xx + dz * b.xz; // world → lot-local (inverse of slotPose)
    const lz = dx * b.zx + dz * b.zz;
    if (Math.abs(lx) <= FOOT_EX && Math.abs(lz) <= FOOT_EZ) return st;
  }
  return null;
}

// Bulldoze a station (fuel.md F5): drop it from the registry and clear the
// anchor group; the caller refunds and rebuilds the graph/renderer. The
// driveway split segments stay in the net — the node turns into a plain
// pass-through (2-arm) node with no stop lines. Cars already ON the lot
// finish their back-out tween and resume (no fee — the station is gone);
// cars still en route arrive at the empty curb and are resumed by the
// service tick without a fee or a refill.
export function removeStation(state, net, id) {
  const st = state.stations.find((s) => s.id === id);
  if (!st) return null;
  state.stations = state.stations.filter((s) => s.id !== id);
  net.anchors.delete(st.name);
  return st;
}

// concurrent refuelers at a station (derived from the live fleet — no counter
// to keep in sync)
export function stationLoad(state, st, fleet) {
  let n = 0;
  for (const c of fleet.cars) if (c.fuelStop === st.id) n++;
  return n;
}

// rolling service rate for the inspector: customers served in the last
// 10 sim-minutes, expressed per hour (0 until the first customer)
export function serviceRate(st, simT) {
  const WINDOW = 600;
  let recent = 0;
  for (const t of st.log) if (simT - t < WINDOW) recent++;
  return (recent * 3600) / WINDOW;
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

// --- the refuel stop ------------------------------------------------------------

// A car arrived at its fuel stop: leave the lane and drive into the lot
// (mode 'refuel', a short tweened path road → lot front → pump slot). The
// service tick owns the car from here on; the slot timer starts at the pump.
export function serviceFuelArrive(state, fleet, car, edge, lane) {
  void lane;
  const st = state.stations.find((s) => s.id === car.fuelStop);
  if (!st) {
    // station vanished — park like any arrival, resume without a fee
    parkCar(fleet, car, edge, graph_lanes(edge));
    car.fuelStop = null;
    return;
  }
  const slot = pickSlot(st, fleet, car);
  if (slot < 0) {
    // raced for the last pump — wait on the shoulder, served there shortly
    parkCar(fleet, car, edge, graph_lanes(edge));
    car.parkUntil = fleet.simT + 2;
    return;
  }
  const b = lotBasis(st);
  const pose = slotPose(st, slot);
  const slotL = slot < 2 ? LOT_PUMPS[slot] : LOT_WAIT;
  // lot-front entry lane for this slot: between the curb and the slot, but
  // never inside the lot deeper than the apron's front strip
  const dRoad = dist(st.x, st.anchorPt.x, st.z, st.anchorPt.z);
  const entryZ = clamp(dRoad - 1.5, slotL.z + 2.6, 9);
  const entry = {
    x: st.x + slotL.x * b.xx + entryZ * b.zx,
    z: st.z + slotL.x * b.xz + entryZ * b.zz,
  };
  const pts = smoothPath([{ x: car.x, z: car.z }, entry, { x: pose.x, z: pose.z }], 3.5);
  const cum = pathCum(pts);
  car.mode = 'refuel';
  car.lot = {
    stId: st.id, slot, phase: 'in',
    pts, cum, len: cum[cum.length - 1], s: 0,
    slotT: car.type === 'ev' ? CHARGE_S : REFUEL_S,
  };
  car.parkEdgeId = edge.id; // repairFleet spot check while the car is off-lane
  car.parkNode = edge.to;
  car.parkUntil = 0;
  car.v = 0;
  car.container = null;
  car.stuckT = 0;
  releaseCrossing(car);
}

// the arrival lane for parkCar fallbacks (service.js never touches lanes
// beyond lane 0 — same assumption as resumeRoute)
function graph_lanes(edge) { return edge.lanes[0]; }

// Advance a lot car one service tick: drive in → pump (slot timer) → pay →
// back out → re-enter traffic. Returns nothing; all state is on car.lot.
function advanceLot(state, fleet, graph, econ, car, dt) {
  const lot = car.lot;
  if (!lot) { // malformed state (shouldn't happen) — fall back to a park
    car.mode = 'parked';
    car.parkUntil = fleet.simT + 2;
    return;
  }
  if (lot.phase === 'pump') {
    if (fleet.simT < car.parkUntil) return;
    const st = state.stations.find((s) => s.id === lot.stId);
    if (st) {
      const fee = earnFee(econ, car.type);
      st.served++;
      st.earned += fee;
      st.log.push(fleet.simT);
      car.fuel = 1;
    }
    car.fuelStop = null; // the pump is free again (fee already counted)
    lot.phase = 'out';
    return;
  }
  if (lot.phase === 'out' && lot.s <= 0) {
    if (fleet.simT < (lot.retryT ?? 0)) return;
    const dest = car.refuelDestNode ?? car.destNode;
    if (resumeRoute(fleet, graph, car, dest)) {
      car.refuelDestNode = null;
      car.lot = null;
    } else {
      lot.retryT = fleet.simT + 2; // spot busy / road gone — retry at the curb
    }
    return;
  }
  lot.s = clamp(lot.s + LOT_SPEED * dt * (lot.phase === 'in' ? 1 : -1), 0, lot.len);
  const r = samplePath(lot.pts, lot.cum, lot.s);
  car.x = r.x; car.z = r.z;
  car.hx = r.tx; car.hz = r.tz; // 'out' keeps facing the lot — reads as backing out
  car.v = LOT_SPEED;
  if (lot.phase === 'in' && lot.s >= lot.len) {
    const st = state.stations.find((s) => s.id === lot.stId);
    const pose = st ? slotPose(st, lot.slot) : { x: car.x, z: car.z, hx: car.hx, hz: car.hz };
    car.x = pose.x; car.z = pose.z;
    car.hx = pose.hx; car.hz = pose.hz;
    car.v = 0;
    lot.phase = 'pump';
    car.parkUntil = fleet.simT + lot.slotT; // the slot timer starts at the pump
  }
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

// The service tick (~every frame, cheap): lot cars, shoulder-served
// completions, and the low-fuel reroute scan (throttled to ~2 s per car).
// Call after demandTick, before trafficStep — a re-routed car drives its new
// leg in the same step.
export function serviceTick(state, fleet, graph, net, econ, dt) {
  // 1. lot cars (mode 'refuel'): the service tick owns them end to end
  for (const car of fleet.cars) {
    if (car.mode === 'refuel') advanceLot(state, fleet, graph, econ, car, dt);
  }
  // 2. shoulder-served completions: a refueler whose slot ran out, or a car
  //    that arrived at a VANISHED station (fuelStop already cleared) — pay
  //    the fee where a station actually served the car, fill the tank, and
  //    continue the interrupted trip
  for (const car of fleet.cars) {
    if (car.mode !== 'parked' || (!car.fuelStop && !car.refuelDestNode)) continue;
    if (fleet.simT < car.parkUntil) continue;
    const st = state.stations.find((s) => s.id === car.fuelStop);
    if (st) {
      const fee = earnFee(econ, car.type);
      st.served++;
      st.earned += fee;
      st.log.push(fleet.simT);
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
  // 3. low-fuel reroute: below the threshold, head for the nearest reachable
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
  // 4. towing (fuel.md F3): dispatch the municipal fallback tow to stranded
  //    cars (spawn at the nearest portal → the car's node). Unreachable cars
  //    are not gated and retry on a cadence — silence otherwise (§8.5, no
  //    fail state in this game).
  for (const car of fleet.cars) {
    if (car.mode !== 'stranded' || car.towEnRoute || car.service) continue;
    if ((car.towT ?? 0) > fleet.simT) continue;
    car.towT = fleet.simT + 10;
    dispatchTow(state, fleet, graph, net, car);
  }
}

// fees flow through economy.earn as kind 'fuel' income; returns the amount
function earnFee(econ, typeKey) {
  const amt = REFUEL_FEE[typeKey] ?? 10;
  earn(econ, amt, 'fuel');
  return amt;
}

// --- towing (F3, fuel.md §6) --------------------------------------------------------
//
// A car that ran dry strands on the shoulder; the municipal fallback tow (no
// Service Depot exists until F4) spawns at the nearest highway portal, drives
// to the car, HITCHES it (the car object despawns; its snapshot rides in
// truck.service.cargo and the renderer draws it on the flatbed), and delivers
// it: to the nearest reachable STATION (re-enters as a parked refuel-stop car
// → fee → tank full → the original trip resumes) or, when no station can be
// reached, to the nearest PORTAL (the trip ends, no fare — car and truck
// despawn). The truck despawns at the drop either way; the dispatch scan
// below sends a fresh one when another car strands.
//
// While a tow is en route the stranded car's fuel-regen is gated OFF
// (car.towEnRoute, traffic.js regen pass) so the car cannot wake mid-contract.
// Unreachable cars are NOT gated: the dispatch fails and the fail-safe regen
// keeps applying until the network heals (fuel.md §8.5 — no fail state).
// main.js assigns `service.portals` (the demand portal-name Set) at boot.

// Send a tow for one stranded car. Returns true when a truck is on its way.
export function dispatchTow(state, fleet, graph, net, car) {
  const edge = graph.edges.get(car.parkEdgeId);
  if (!edge || !state.portals?.size) return false;
  // nearest portal anchor by euclidean distance
  const cands = [];
  for (const name of state.portals) {
    for (const key of net.anchors.get(name) ?? []) {
      const n = graph.nodes.get(key);
      if (n) cands.push({ key, d: dist(car.x, n.x, car.z, n.z) });
    }
  }
  cands.sort((a, b) => a.d - b.d);
  for (const c of cands) {
    const route = findRoute(graph, VEHICLE_TYPES.towTruck, c.key, edge.to);
    if (!route) continue;
    const truck = spawnCar(fleet, graph, 'towTruck', route.edges, route.freeFlowTime, c.key, edge.to);
    if (!truck) continue; // portal entry blocked — try the next one
    truck.service = { role: 'tow', targetCarId: car.id, cargo: null, dropKind: null, dropStId: null };
    car.towEnRoute = true;
    return true;
  }
  return false;
}

// Phase A arrival hook for service vehicles: pickup (no cargo yet) or drop.
export function serviceTowArrive(state, fleet, graph, net, truck, edge, lane) {
  if (truck.service?.cargo) dropCargo(state, fleet, graph, net, truck, edge, lane);
  else hitchCar(state, fleet, graph, net, truck, edge, lane);
}

// The truck stands at the end of `edge`; continue with a fresh leg.
function insertTruckRoute(truck, edge, r) {
  truck.route = [edge.id, ...r.edges];
  truck.edgeIdx = 0;
}

function hitchCar(state, fleet, graph, net, truck, edge, lane) {
  const target = fleet.byId.get(truck.service.targetCarId);
  const reject = !target || target.mode !== 'stranded' || target.parkNode !== edge.to;
  if (reject) {
    if (typeof process !== 'undefined' && process.env?.TOW_DEBUG) console.log('[hitchCar] REJECT');
    // the car woke up, was served, or the network changed mid-drive — the
    // contract is void; the dispatch scan re-sends while the car still needs
    // a tow (the regen gate is lifted with the flag)
    if (target) target.towEnRoute = null;
    despawn(fleet, truck);
    return;
  }
  // hitch: the stranded car object despawns; the snapshot keeps the ORIGINAL
  // trip (a low-fuel reroute's parked destination wins over the stop node)
  const cargo = {
    id: target.id, type: target.type, color: target.color, veh: target.veh,
    destNode: target.refuelDestNode ?? target.destNode,
    originNode: target.originNode,
    originDistrict: target.originDistrict,
    destDistrict: target.destDistrict,
    exitTrip: target.exitTrip,
    freeFlowTime: target.freeFlowTime,
  };
  despawn(fleet, target);
  truck.service.cargo = cargo;
  // deliver to the nearest station with a route, else the nearest portal
  const drops = [];
  for (const st of state.stations) {
    const anchorKey = (net.anchors.get(st.name) ?? [])[0];
    if (!anchorKey) continue;
    // a null route just means the truck already stands at the anchor (the
    // station is right here) — an immediate drop is valid
    const r = anchorKey === edge.to
      ? { edges: [], freeFlowTime: 0 }
      : findRoute(graph, truck.veh, edge.to, anchorKey);
    if (r) drops.push({ st, anchorKey, d: dist(truck.x, st.x, truck.z, st.z), r });
  }
  drops.sort((a, b) => a.d - b.d);
  if (drops.length) {
    truck.service.dropKind = 'station';
    truck.service.dropStId = drops[0].st.id;
    truck.destNode = drops[0].anchorKey;
    insertTruckRoute(truck, edge, drops[0].r);
    return;
  }
  const portal = nearestPortalDrop(state, graph, net, edge.to);
  if (portal) {
    truck.service.dropKind = 'portal';
    truck.destNode = portal.key;
    insertTruckRoute(truck, edge, portal.r);
    return;
  }
  // nothing reachable from here (should be rare): put the car back on the
  // shoulder and void the contract — the scan re-dispatches later
  restrandCargo(fleet, cargo, edge, lane);
  despawn(fleet, truck);
}

// nearest portal with a route from `fromKey` (the no-station delivery target)
function nearestPortalDrop(state, graph, net, fromKey) {
  const n0 = graph.nodes.get(fromKey);
  if (!n0) return null;
  const out = [];
  for (const name of state.portals ?? []) {
    for (const key of net.anchors.get(name) ?? []) {
      const n = graph.nodes.get(key);
      if (!n) continue;
      const r = key === fromKey
        ? { edges: [], freeFlowTime: 0 }
        : findRoute(graph, VEHICLE_TYPES.towTruck, fromKey, key);
      if (r) out.push({ key, d: dist(n0.x, n.x, n0.z, n.z), r });
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out[0] ?? null;
}

// re-strand the cargo snapshot on the shoulder of `edge` (give-up fallback:
// the car re-enters the normal stranded pool and the scan retries)
function restrandCargo(fleet, cargo, edge, lane) {
  const def = ROAD_TYPES[edge.type];
  const maxStop = lane.length - (edge.stopOff ?? 3) - 2;
  const stopS = Math.max(2, maxStop);
  const r = samplePath(lane.pts, lane.cum, stopS);
  const off = laneOffset(def, 0) + 1.6;
  fleet.cars.push({
    id: cargo.id, type: cargo.type, veh: cargo.veh, color: cargo.color,
    route: [edge.id], edgeIdx: 0, edgeId: edge.id, laneIdx: 0,
    mode: 'stranded',
    parkEdgeId: edge.id, parkNode: edge.to, parkUntil: 0,
    brokenT: 0, fuel: 0, towT: fleet.simT + 10,
    originNode: cargo.originNode, originDistrict: cargo.originDistrict,
    destNode: cargo.destNode, destDistrict: cargo.destDistrict,
    exitTrip: cargo.exitTrip, freeFlowTime: cargo.freeFlowTime,
    s: stopS, v: 0,
    x: r.x + (-r.tz) * off, z: r.z + (r.tx) * off, hx: r.tx, hz: r.tz,
    container: null, stuckT: 0, crossNode: null, movFrom: null, movKey: null,
    conn: null, spawnT: fleet.simT,
    bubble: { kind: 'broken', until: fleet.simT + 2.4 },
  });
  fleet.byId.set(cargo.id, fleet.cars.at(-1));
}

// The truck arrived at the drop with a hitched car: re-spawn it at a station
// curb (parked refuel-stop car — the service tick pays the fee and resumes
// the trip) or despawn it at a portal (leave-town flow, no fare). The truck
// despawns either way; F4's depot will manage a persistent fleet.
function dropCargo(state, fleet, graph, net, truck, edge, lane) {
  const cargo = truck.service.cargo;
  if (truck.service.dropKind === 'station') {
    const st = state.stations.find((s) => s.id === truck.service.dropStId);
    if (st) {
      const def = ROAD_TYPES[edge.type];
      const maxStop = lane.length - (edge.stopOff ?? 3) - 2;
      const stopS = Math.max(2, maxStop);
      const r = samplePath(lane.pts, lane.cum, stopS);
      const off = laneOffset(def, 0) + 1.6;
      fleet.cars.push({
        id: cargo.id, type: cargo.type, veh: cargo.veh, color: cargo.color,
        route: [edge.id], edgeIdx: 0, edgeId: edge.id, laneIdx: 0,
        mode: 'parked',
        parkEdgeId: edge.id, parkNode: edge.to, parkUntil: fleet.simT + 1,
        // the refuel stop is pre-inserted: the service tick serves the car on
        // the next tick (fee → tank full → resume the ORIGINAL trip)
        fuelStop: st.id, refuelDestNode: cargo.destNode,
        fuel: 0, towT: null,
        originNode: cargo.originNode, originDistrict: cargo.originDistrict,
        destNode: cargo.destNode, destDistrict: cargo.destDistrict,
        exitTrip: cargo.exitTrip, freeFlowTime: cargo.freeFlowTime,
        s: stopS, v: 0,
        x: r.x + (-r.tz) * off, z: r.z + (r.tx) * off, hx: r.tx, hz: r.tz,
        container: null, stuckT: 0, crossNode: null, movFrom: null, movKey: null,
        conn: null, spawnT: fleet.simT,
      });
      fleet.byId.set(cargo.id, fleet.cars.at(-1));
    }
  }
  // portal drop (or the station vanished mid-drive): the trip ends, no fare
  despawn(fleet, truck);
}
