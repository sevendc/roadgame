// Traffic simulation: IDM car-following on lanes, conflict-based junction control.
// Pure JS (no three.js). See doc/plan.md §6.3 / §6.4.
//
// Junction control (M1): each controlled node tracks "crossing" movements
// (inEdge → outEdge). A movement may join concurrently if it doesn't conflict
// with any registered movement: same start arm, merge into the same exit edge,
// or geometrically crossing connector paths. Cars also wait for exit-lane space
// so they never block the box: grants re-check exit space until the car enters,
// and a slot held by a car stopped inside the box times out and is released.

import { VEHICLE_TYPES } from '../data/vehicles.js';
import { ROAD_TYPES, laneOffset } from '../data/roads.js';
import { samplePath, clamp, segSegIntersect, projectPointPath, pathLength } from './math2d.js';
import { findRoute } from './pathfinding.js';
import { scaledRest } from './daycycle.js';
import { initLight, isGreen, updateLight } from './intersections.js';

const SIM = {
  S0: 2.0,       // IDM minimum standstill gap (m)
  T: 1.1,        // IDM desired time headway (s)
  LOOKAHEAD: 70, // how far a car looks ahead across lanes/links (m)
  STOP_OFF: 3.0, // stop line offset before a controlled junction node (m)
  REQ_DIST: 26,  // distance at which a car starts slowing for a junction
  GRANT_DIST: 12,// distance from the stop line at which a car may claim a slot
  EXIT_CLEAR: 6, // free length needed on the exit edge beyond the landing point (m)
  LC_CD: 4,      // lane-change cooldown per car (s) — anti-weaving
};

// --- fuel (fuel.md F1) ---------------------------------------------------------
// Every car carries fuel ∈ [0, 1], drained by distance driven (Phase C). Below
// FUEL_LOW the driver pops a low-fuel bubble (the "decided it's a problem"
// moment); at empty the car strands on the roadside shoulder like a parked
// car — never blocking its lane — and waits. The F1 fail-safe trickle-charges
// it back to full over FUEL_REGEN_S seconds and it resumes its interrupted
// trip. fuel.md F2 gates the regen OFF once real stations exist
// (hooks.fuelRegen === false) — refueling at stations / towing (F3) must be
// the actual answer; the trickle only keeps a stationless map playable.
export const FUEL_LOW = 0.25;
export const FUEL_REGEN_S = 240; // stranded trickle-charge: full tank over 4 min
// 'limp' regen cap (fuel.md F2): with a station on the map a stranded car
// charges only this much, just enough to reach a pump — not a free refill.
export const FUEL_LIMP = 0.15;

export function createFleet() {
  return { cars: [], nextId: 1, simT: 0, tick: 0, used: [], byId: new Map(),
    // despawn diagnostics (bug #5): the last despawns with their reason —
    // 'exit-trip' is the legit leaving-town flow, anything else is worth a look
    despawnLog: [] };
}

export function despawn(fleet, car, reason = 'unspecified') {
  releaseCrossing(car);
  const i = fleet.cars.indexOf(car);
  if (i >= 0) fleet.cars.splice(i, 1);
  fleet.byId.delete(car.id);
  if (fleet.despawnLog) {
    fleet.despawnLog.push({ t: Math.round(fleet.simT), id: car.id, reason });
    if (fleet.despawnLog.length > 64) fleet.despawnLog.shift();
  }
}

// --- junction movement bookkeeping -------------------------------------------

export function releaseCrossing(car) {
  if (car.crossNode && car.crossNode.crossing) {
    car.crossNode.crossing.delete(car.id);
  }
  car.crossNode = null;
  car.movKey = null;
}

// conflict between two movements (from/to are edge ids) at one node
function movementsConflict(graph, node, movA, movB) {
  if (movA.from === movB.from) return true; // same start arm: serialized
  if (movA.to === movB.to) return true;     // merging into the same exit lane
  const keyA = movA.from + '>' + movA.to, keyB = movB.from + '>' + movB.to;
  const pairKey = keyA < keyB ? keyA + '#' + keyB : keyB + '#' + keyA;
  let cached = node._conf.get(pairKey);
  if (cached === undefined) {
    const ca = getConn(graph, movA.from, 0, movA.to, 0);
    const cb = getConn(graph, movB.from, 0, movB.to, 0);
    cached = (!ca || !cb) ? true : pathsIntersect(ca.pts, cb.pts);
    node._conf.set(pairKey, cached);
  }
  return cached;
}

function pathsIntersect(pa, pb) {
  for (let i = 0; i < pa.length - 1; i++) {
    for (let j = 0; j < pb.length - 1; j++) {
      if (segSegIntersect(pa[i], pa[i + 1], pb[j], pb[j + 1])) return true;
    }
  }
  return false;
}

function canJoin(graph, node, movKey) {
  if (node.crossing.size === 0) return true;
  const [from, to] = movKey.split('>');
  for (const other of node.crossing.values()) {
    const [of, ot] = other.split('>');
    if (movementsConflict(graph, node, { from, to }, { from: of, to: ot })) return false;
  }
  return true;
}

// is there room on the exit edge so the car fully clears the junction?
function exitSpaceOk(fleet, graph, toEdgeId, carLen) {
  const edge = graph.edges.get(toEdgeId);
  if (!edge) return false;
  for (const c of fleet.cars) {
    if (c.mode === 'lane' && c.edgeId === toEdgeId) {
      if (c.s - c.veh.length < SIM.EXIT_CLEAR) return false;
    } else if (c.mode === 'conn' && c.nextEdgeId === toEdgeId) {
      return false; // a car is about to land there
    }
  }
  return true;
}

// starvation guard: has some car earned a priority window at one of this
// node's stop lines (waited 6+ s), and does its movement conflict with the
// requested one? Only the longest-waiting waiter claims the node, so two
// starved arms cannot refuse each other into a freeze.
function starvedBy(fleet, graph, nodeKey, car, fromId, toId) {
  let best = null;
  for (const c of fleet.cars) {
    if (c === car || c.mode !== 'lane' || c.crossNode) continue;
    if (!((c.priorityUntil ?? 0) > fleet.simT)) continue;
    const e = graph.edges.get(c.edgeId);
    if (!e || e.to !== nodeKey) continue;
    if (!best || c.lineWaitT > best.lineWaitT) best = c;
  }
  if (!best) return false;
  const to = best.route[best.edgeIdx + 1];
  if (!to) return false;
  return movementsConflict(graph, graph.nodes.get(nodeKey), { from: best.edgeId, to }, { from: fromId, to: toId });
}

// --- spawning -----------------------------------------------------------------

export function spawnCar(fleet, graph, typeKey, route, freeFlowTime, fromKey, toKey) {
  const veh = VEHICLE_TYPES[typeKey];
  const edge = graph.edges.get(route[0]);
  if (!edge) return null;
  const laneIdx = chooseEntryLane(fleet, edge, veh.length);
  if (laneIdx < 0) return null; // entry blocked
  const colors = veh.colors;
  const car = {
    id: fleet.nextId++,
    type: typeKey,
    veh,
    color: colors[(Math.random() * colors.length) | 0],
    route,
    edgeIdx: 0,
    edgeId: route[0],
    laneIdx,
    mode: 'lane',
    s: 0.5,
    v: Math.min(veh.maxSpeed, edge.speed) * 0.35,
    spawnT: fleet.simT,
    freeFlowTime,
    originNode: fromKey,
    destNode: toKey,
    crossNode: null,
    movFrom: null,
    movKey: null,
    conn: null,
    nextEdgeId: null,
    nextLaneIdx: 0,
    container: null,
    // parked-at-destination state
    parkEdgeId: null,
    parkNode: null,
    parkUntil: 0,
    parkRetries: 0,
    fuel: 1, // fuel.md F1: drains with distance; empty strands the car
    // live render state
    x: 0, z: 0, hx: 1, hz: 0,
  };
  const r = samplePath(edge.lanes[laneIdx].pts, edge.lanes[laneIdx].cum, 0.5);
  car.x = r.x; car.z = r.z; car.hx = r.tx; car.hz = r.tz;
  fleet.cars.push(car);
  fleet.byId.set(car.id, car);
  return car;
}

// choose the entry lane with the most room at the start (scans the live fleet,
// because lane.cars is only fresh right after trafficStep). -1 = blocked.
// Ties break RANDOMLY: with a "first lane wins" tie-break, every car entering
// an edge whose lanes are equally free stacked into lane 0 and the adjacent
// lane stayed empty for the whole edge (user bug report: 2-lane highway with
// a 1-lane queue).
export function chooseEntryLane(fleet, edge, carLen) {
  let best = 0, bestGap = -1;
  for (let li = 0; li < edge.lanes.length; li++) {
    let gap = 999;
    for (const c of fleet.cars) {
      if (c.mode !== 'lane' || c.edgeId !== edge.id || c.laneIdx !== li) continue;
      if (c.s < 15) gap = Math.min(gap, c.s - c.veh.length);
    }
    if (gap > bestGap || (gap === bestGap && Math.random() < 0.5)) { bestGap = gap; best = li; }
  }
  if (bestGap < carLen + 2.5) return -1; // entry blocked
  return best;
}

// pick the lane with the shortest queue near its start (tie → random, same
// reasoning as chooseEntryLane)
function pickLane(fleet, edge) {
  let best = 0, bestCount = Infinity;
  for (let li = 0; li < edge.lanes.length; li++) {
    const lane = edge.lanes[li];
    // stale container (not rebuilt this tick) = no cars on it
    let n = 0;
    if (lane._mark === fleet.tick) {
      for (const c of lane.cars) if (c.s < 30) n++;
    }
    if (n < bestCount || (n === bestCount && Math.random() < 0.5)) { bestCount = n; best = li; }
  }
  return best;
}

// True if another car already occupies the landing spot (body overlap).
function landingBlocked(fleet, edgeId, laneIdx, s, carLen) {
  for (const c of fleet.cars) {
    if (c.mode !== 'lane' || c.edgeId !== edgeId || c.laneIdx !== laneIdx) continue;
    if (Math.abs(c.s - s) < (c.veh.length + carLen) * 0.5) return true;
  }
  return false;
}

// Attempt to move a car from the end of its lane into the connector toward the
// next route edge. Returns 'arrive' | 'blocked' | 'wait' | 'ok'.
function tryTransition(fleet, graph, car, lane, endS = lane.length) {
  const nextIdx = car.edgeIdx + 1;
  if (nextIdx >= car.route.length) return 'arrive';
  const nextEdge = graph.edges.get(car.route[nextIdx]);
  if (!nextEdge) return 'blocked';
  const nextLaneIdx = pickLane(fleet, nextEdge);
  const overshoot = car.s - endS;
  const landS = overshoot + (nextEdge.padFrom ?? 0);
  if (landingBlocked(fleet, nextEdge.id, nextLaneIdx, landS, car.veh.length)) {
    car.s = endS; // hold just before the junction box
    car.v = 0;
    return 'wait';
  }
  // don't enter the box if the exit edge can't absorb us
  if (!exitSpaceOk(fleet, graph, nextEdge.id, car.veh.length)) {
    car.s = endS;
    car.v = 0;
    return 'wait';
  }
  const conn = getConn(graph, car.edgeId, car.laneIdx, car.route[nextIdx], nextLaneIdx);
  if (!conn) return 'blocked';
  // straight-through continuation at a degree-2 node: connector has no
  // length, hop directly onto the next edge at the matching position
  if (conn.length < 1e-3) {
    car.mode = 'lane';
    car.edgeId = nextEdge.id;
    car.edgeIdx = nextIdx;
    car.laneIdx = nextLaneIdx;
    car.s = Math.max(0, landS);
    car.conn = null;
    car.landedT = fleet.simT;
    return 'ok';
  }
  car.mode = 'conn';
  car.s = overshoot;
  car.conn = conn;
  car.nextEdgeId = nextEdge.id;
  car.nextLaneIdx = nextLaneIdx;
  return 'ok';
}

// --- connectors (short bezier links between two lane paths at a node) -------

export function getConn(graph, fromEdgeId, fromLane, toEdgeId, toLane) {
  const key = `${fromEdgeId}|${fromLane}>${toEdgeId}|${toLane}`;
  let conn = graph.conns?.get(key);
  if (conn) return conn;
  const eA = graph.edges.get(fromEdgeId);
  const eB = graph.edges.get(toEdgeId);
  if (!eA || !eB) return null;
  const laneA = eA.lanes[fromLane], laneB = eB.lanes[toLane];
  if (!laneA || !laneB) return null;
  // start/end at the intersection boundary (pad extent), not at the node center
  // inside the box: this makes right/left turns curve around the proper
  // corner and straight-through movements cross the box straight instead of
  // looping back on themselves
  const sA = Math.max(0, laneA.length - (eA.padTo ?? 0));
  const sB = Math.min(laneB.length, eB.padFrom ?? 0);
  const ra = samplePath(laneA.pts, laneA.cum, sA);
  const rb = samplePath(laneB.pts, laneB.cum, sB);
  const pa = { x: ra.x, z: ra.z };
  const pb = { x: rb.x, z: rb.z };
  const endT = { tx: ra.tx, tz: ra.tz };
  const startT = { tx: rb.tx, tz: rb.tz };
  const d = Math.hypot(pb.x - pa.x, pb.z - pa.z);
  const pts = [];
  if (d < 1e-3) {
    // coincident endpoints (continuation through a degree-2 node): a tiny
    // straight stub in the travel direction keeps samplePath's tangent valid
    pts.push({ x: pa.x, z: pa.z }, { x: pa.x + endT.tx * 0.01, z: pa.z + endT.tz * 0.01 });
  } else {
    const k = clamp(d * 0.6, 1.5, 14);
    const c1 = { x: pa.x + endT.tx * k, z: pa.z + endT.tz * k };
    const c2 = { x: pb.x - startT.tx * k, z: pb.z - startT.tz * k };
    const STEPS = 8;
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS, it = 1 - t;
      pts.push({
        x: it * it * it * pa.x + 3 * it * it * t * c1.x + 3 * it * t * t * c2.x + t * t * t * pb.x,
        z: it * it * it * pa.z + 3 * it * it * t * c1.z + 3 * it * t * t * c2.z + t * t * t * pb.z,
      });
    }
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  conn = { pts, cum, length: cum.at(-1), cars: [], _mark: -1, speed: Math.min(eA.speed, eB.speed) };
  if (!graph.conns) graph.conns = new Map();
  graph.conns.set(key, conn);
  return conn;
}

// --- leader search ------------------------------------------------------------

// find the leader (car ahead) across lane → connector → next lane chains
export function findLeader(fleet, car, graph) {
  let gapBase = 0;
  const seq = [];
  if (car.mode === 'lane') {
    const edge = graph.edges.get(car.edgeId);
    const lane = edge.lanes[car.laneIdx];
    seq.push({ obj: lane, startS: car.s });
    gapBase = Math.max(0, lane.length - (edge.padTo ?? 0) - car.s);
    for (let i = car.edgeIdx + 1; i < car.route.length && gapBase < SIM.LOOKAHEAD; i++) {
      const e2 = graph.edges.get(car.route[i]);
      if (!e2) break;
      // the landing lane is chosen at transition time via pickLane; use the same
      // choice for the immediate next edge so a crossing car sees the queue it
      // will actually land in (not just lane 0)
      const li = (i === car.edgeIdx + 1) ? pickLane(fleet, e2) : 0;
      const conn = getConn(graph, car.edgeId, car.laneIdx, car.route[i], li);
      if (conn) { seq.push({ obj: conn, startS: null }); gapBase += conn.length - (e2.padFrom ?? 0); }
      const lane2 = e2.lanes[li];
      seq.push({ obj: lane2, startS: null });
      gapBase += lane2.length;
      // note: lanes beyond the next edge still assume lane 0; the error is
      // bounded by one lane offset and is acceptable.
    }
  } else {
    seq.push({ obj: car.conn, startS: car.s });
    const e2 = graph.edges.get(car.nextEdgeId);
    gapBase = car.conn.length - car.s - (e2?.padFrom ?? 0);
    if (e2) seq.push({ obj: e2.lanes[car.nextLaneIdx], startS: null });
  }

  for (const item of seq) {
    const obj = item.obj;
    if (!obj) break;
    // containers not rebuilt this tick have no cars on them (stale data = empty)
    if (obj._mark !== fleet.tick) continue;
    const cars = obj.cars;
    let leader = null;
    if (item.startS != null) {
      let bestS = Infinity;
      for (const c of cars) if (c !== car && c.s > car.s && c.s < bestS) { bestS = c.s; leader = c; }
    } else {
      // entering this container: leader is the rearmost car (smallest s)
      let bestS = Infinity;
      for (const c of cars) if (c.s < bestS) { bestS = c.s; leader = c; }
    }
    if (leader) {
      const gap = (item.startS != null)
        ? (leader.s - leader.veh.length) - car.s               // leader in the same container
        : gapBase + (leader.s - leader.veh.length);            // leader in a downstream container
      return { gap: Math.max(gap, 0.1), dV: car.v - leader.v, leader };
    }
  }
  return { gap: Infinity, dV: 0, leader: null };
}

// Park an arrived car beside the road near its destination anchor. Resident
// cars rest here and are reactivated by demand.js (parkedPhase) for their next
// trip; portal-destination trips never park — they despawn (leave the map).
// Exported for service.js (F2): a car arriving at a refuel stop parks the same
// way, with its slot timer owned by the service tick.
export function parkCar(fleet, car, edge, lane) {
  const def = ROAD_TYPES[edge.type];
  // park just beside where the car actually stopped (no backward jump to a
  // fixed spot near the anchor — the arrival should read as a smooth stop),
  // but never inside the junction pad: the shoulder spot stays short of the
  // stop line so a waking resident pulls out before it, not inside the box
  const maxStop = lane.length - (edge.stopOff ?? 3) - 2;
  const stopS = Math.min(Math.max(car.s - 1, 2), Math.max(2, maxStop));
  const r = samplePath(lane.pts, lane.cum, stopS);
  const off = laneOffset(def, car.laneIdx) + 1.6; // onto the shoulder
  car.mode = 'parked';
  car.parkEdgeId = edge.id;
  car.parkNode = edge.to;
  car.returnDestNode = car.originNode;
  car.parkUntil = fleet.simT + scaledRest(fleet.simT, 6 + Math.random() * 8); // rush hour shortens rests
  car.x = r.x + (-r.tz) * off;
  car.z = r.z + (r.tx) * off;
  car.hx = r.tx; car.hz = r.tz;
  car.v = 0;
  car.container = null;
  releaseCrossing(car);
}

// A car out of fuel pulls over to the roadside shoulder at its own arc
// position (the same shoulder geometry as parkCar — never inside the junction
// pad, never blocking the lane) and waits. Route and trip fields stay intact:
// the regen fail-safe (or a future tow/refuel) resumes the interrupted trip.
function strandCar(fleet, car, edge, lane) {
  const def = ROAD_TYPES[edge.type];
  const maxStop = lane.length - (edge.stopOff ?? 3) - 2;
  const stopS = Math.min(Math.max(car.s, 1), Math.max(1, maxStop));
  const r = samplePath(lane.pts, lane.cum, stopS);
  const off = laneOffset(def, car.laneIdx) + 1.6; // onto the shoulder
  car.mode = 'stranded';
  car.parkEdgeId = edge.id; // repairFleet spot check (like parked cars)
  car.parkNode = edge.to;
  car.parkUntil = 0;        // the fuel-regen pass wakes it, not parkedPhase
  car.brokenT = 0;
  car.x = r.x + (-r.tz) * off;
  car.z = r.z + (r.tx) * off;
  car.hx = r.tx; car.hz = r.tz;
  car.v = 0;
  car.container = null;
  car.stuckT = 0;
  car.bubble = { kind: 'broken', until: fleet.simT + 2.4 };
  releaseCrossing(car);
}

// Resume a stranded car whose tank is full again: re-enter its lane at the
// car's own arc position (mirrors demand.js pullOut, but keeps the trip
// fields — originDistrict/destDistrict/exitTrip are mid-trip state, not a new
// departure) and continue the stored route tail. Retry on the next tick when
// the lane spot right here is occupied.
function unstrandCar(fleet, graph, car) {
  const edge = graph.edges.get(car.parkEdgeId);
  if (!edge) return; // road removed under it — repairFleet handles the drop
  const laneIdx = Math.min(car.laneIdx, edge.lanes.length - 1);
  const lane = edge.lanes[laneIdx];
  if (!lane) return;
  const pr = projectPointPath({ x: car.x, z: car.z }, lane.pts);
  const s0 = clamp(pr.s, 0.5, Math.max(0.5, lane.length - (edge.stopOff ?? 3) - 2));
  for (const c of fleet.cars) {
    if (c.mode !== 'lane' || c.edgeId !== edge.id || c.laneIdx !== laneIdx) continue;
    if (Math.abs(c.s - s0) < (c.veh.length + car.veh.length) * 0.5 + 2.5) return; // spot busy
  }
  let route;
  if (car.edgeIdx + 1 >= car.route.length) {
    // the strand happened on the final edge — the destination is its end node
    route = [edge.id];
  } else {
    const nextId = car.route[car.edgeIdx + 1];
    if (graph.edges.has(nextId)) {
      route = [edge.id, ...car.route.slice(car.edgeIdx + 1)];
    } else {
      // the network changed while stranded — re-route to the destination
      const alt = findRoute(graph, car.veh, edge.to, car.destNode);
      if (!alt) return; // destination unreachable — stay stranded, retry later
      route = [edge.id, ...alt.edges];
    }
  }
  let tail = (lane.length - s0) / Math.min(edge.speed, car.veh.maxSpeed);
  for (let i = 1; i < route.length; i++) {
    const e2 = graph.edges.get(route[i]);
    if (e2) tail += edgeCostSteady(graph, e2, car.veh.maxSpeed);
  }
  car.mode = 'lane';
  car.route = route;
  car.edgeIdx = 0;
  car.edgeId = edge.id;
  car.laneIdx = laneIdx;
  car.s = s0;
  car.v = 1.5; // pull away gently from the shoulder
  car.freeFlowTime = tail;
  car.parkEdgeId = null;
  car.bubble = null;
  const rr = samplePath(lane.pts, lane.cum, s0);
  car.x = rr.x; car.z = rr.z; car.hx = rr.tx; car.hz = rr.tz;
}

// --- congestion-aware routing ------------------------------------------------

// Every 0.5 s: measure how far each edge's traffic is from free-flow speed and
// keep an EMA per edge (0 = free, 1 = stopped). Feeds the pathfinding cost.
export function updateCongestion(graph) {
  for (const e of graph.edges.values()) {
    let n = 0, vSum = 0;
    for (const lane of e.lanes) {
      for (const c of lane.cars) { n++; vSum += c.v; }
    }
    const ratio = n ? vSum / (n * e.speed) : 1;
    const jam = 1 - Math.min(1, Math.max(0, ratio));
    e.cong = (e.cong ?? 0) * 0.85 + jam * 0.15;
  }
}

// deterministic edge cost (no jitter) for route comparisons
function edgeCostSteady(graph, edge, maxSpeed) {
  const v0 = Math.min(edge.speed, maxSpeed);
  let c = (edge.length / v0) * (1 + (edge.cong ?? 0) * 4);
  if (edge.type === 'dirt') c *= 2; // generic penalty for comparisons
  return c;
}

// Every 2 s a few driving cars re-evaluate their remaining route against current
// congestion; they switch when an alternative is clearly (>20%) cheaper.
export function reconsiderRoutes(fleet, graph) {
  let budget = 5;
  for (const car of fleet.cars) {
    if (budget <= 0) break;
    if (car.mode !== 'lane' || !car.destNode) continue;
    if (car.crossNode) continue;
    // a freshly stall-replanned car keeps its detour for a while — don't
    // second-guess it back into the jam on paper costs (replanStuck below)
    if (fleet.simT - (car.lastReplanT ?? -99) < 20) continue;
    const edge = graph.edges.get(car.edgeId);
    if (!edge) continue;
    if (car.edgeIdx + 1 >= car.route.length) continue;
    const nextNode = edge.to;
    let old = 0;
    for (let i = car.edgeIdx + 1; i < car.route.length; i++) {
      const e = graph.edges.get(car.route[i]);
      if (!e) { old = Infinity; break; }
      old += edgeCostSteady(graph, e, car.veh.maxSpeed);
    }
    const alt = findRoute(graph, car.veh, nextNode, car.destNode);
    if (!alt) continue;
    let altCost = 0;
    for (const eid of alt.edges) {
      altCost += edgeCostSteady(graph, graph.edges.get(eid), car.veh.maxSpeed);
    }
    if (altCost < old * 0.8) {
      car.route = [...car.route.slice(0, car.edgeIdx + 1), ...alt.edges];
      budget--;
    }
  }
}

// --- stall-triggered replanning ----------------------------------------------
// reconsiderRoutes only switches when an alternative is clearly cheaper *on
// paper* — but a car standing at a junction line (queue spillback, or a U-turn
// whose exit street is full) is stuck for as long as that takes to drain, and
// the congestion EMA registers the jam only slowly. So: after a few seconds of
// stall the car re-plans its remaining route with the maneuver it cannot
// execute avoided (findRoute opts.avoid), and adopts a genuinely different way
// around the jam even if the detour is somewhat longer. At a true dead end the
// only route still re-uses the blocked edge — the plan is kept and the queue
// must drain physically.
const REPLAN_STALL_S = 4;     // seconds stuck before a car re-plans
const REPLAN_CRAWL_S = 6;     // general crawl threshold (mid-edge queue spillback)
const REPLAN_COOLDOWN_S = 8;  // per-car minimum time between re-plans
const REPLAN_TOLERANCE = 4;   // accept the detour up to this factor worse
// still stuck after 15 s (a real deadlock, e.g. the U-turn exit street is
// full): any way around beats standing forever, so the detour tolerance
// widens a lot — even a long ring road wins over a frozen queue.
const REPLAN_DESPERATE_S = 15;
const REPLAN_DESPERATE_TOL = 12;
// must stay above REPLAN_DESPERATE_TOL, or A* returns the avoided edge itself
const REPLAN_AVOID_PENALTY = 16;

export function replanStuck(fleet, graph) {
  let budget = 4;
  for (const car of fleet.cars) {
    if (budget <= 0) break;
    if (car.mode !== 'lane' || !car.destNode || car.crossNode) continue;
    if (car.edgeIdx + 1 >= car.route.length) continue;
    const edge = graph.edges.get(car.edgeId);
    if (!edge) continue;
    // stall at a junction line (queueing for a slot / exit space) or a long
    // crawl anywhere (queue spilled back past the stop line)
    const stall = Math.max(car.lineWaitT ?? 0, car.slotWaitT ?? 0);
    const crawl = car.stuckT ?? 0;
    const stuckFor = Math.max(stall, crawl > REPLAN_CRAWL_S ? crawl : 0);
    if (stuckFor < REPLAN_STALL_S) continue;
    if (fleet.simT - (car.lastReplanT ?? -99) < REPLAN_COOLDOWN_S) continue;
    const nextEdgeId = car.route[car.edgeIdx + 1];
    let old = 0;
    for (let i = car.edgeIdx + 1; i < car.route.length; i++) {
      const e = graph.edges.get(car.route[i]);
      if (!e) { old = Infinity; break; }
      old += edgeCostSteady(graph, e, car.veh.maxSpeed);
    }
    const alt = findRoute(graph, car.veh, edge.to, car.destNode,
      { avoid: new Set([nextEdgeId]), avoidPenalty: REPLAN_AVOID_PENALTY });
    if (!alt || !alt.edges.length) continue;
    let altCost = 0;
    for (const eid of alt.edges) {
      altCost += edgeCostSteady(graph, graph.edges.get(eid), car.veh.maxSpeed);
    }
    // adopt only if it actually escapes the blocked maneuver and stays a sane
    // detour — the longer the stall, the worse a detour we accept (at a true
    // dead end the only route re-uses the edge and is never adopted)
    const tol = stuckFor >= REPLAN_DESPERATE_S ? REPLAN_DESPERATE_TOL : REPLAN_TOLERANCE;
    if (alt.edges[0] !== nextEdgeId && altCost < old * tol) {
      car.route = [...car.route.slice(0, car.edgeIdx + 1), ...alt.edges];
      car.lineWaitT = 0;
      car.slotWaitT = 0;
    }
    // cooldown either way — don't re-plan the same stall every pass
    car.lastReplanT = fleet.simT;
    budget--;
  }
}

// --- lane changes (jam dissipation) -------------------------------------------
// Cars never changed lanes mid-edge: combined with the "first lane wins"
// tie-breaks in the lane pickers, every car entering an edge stacked into one
// lane and the adjacent lane stayed empty along the whole edge (user bug
// report: a 2-lane highway with a 1-lane queue). An impeded car with a
// clearly freer adjacent lane moves over and zipper-merges at the queue tail.
// Runs BEFORE Phase B, so all occupancy here comes from LIVE fleet scans —
// the container buckets are stale at this point and findLeader treats them
// as empty (its `_mark` convention).
function laneChanges(fleet, graph) {
  for (const car of fleet.cars) {
    if (car.mode !== 'lane' || car.crossNode) continue;
    const edge = graph.edges.get(car.edgeId);
    if (!edge || edge.lanes.length < 2) continue;
    if (fleet.simT - (car.laneChangeT ?? -99) < SIM.LC_CD) continue; // anti-weaving
    // only when actually impeded by the car ahead
    const vLim = Math.min(car.veh.maxSpeed, edge.speed);
    if (car.v > vLim * 0.6) continue;
    // not right at the junction box / final approach
    const lane = edge.lanes[car.laneIdx];
    if (!lane || car.s > lane.length - (edge.padTo ?? 0) - 6) continue;

    // bumper-to-bumper gap ahead / behind for one lane of this edge, scanned
    // from the live fleet (last-tick positions, 33 ms stale — margins absorb it)
    const scan = (li) => {
      let gapA = Infinity, gapB = Infinity;
      for (const o of fleet.cars) {
        if (o === car) continue;
        const body = car.veh.length * 0.5;
        if (o.mode === 'lane' && o.edgeId === edge.id && o.laneIdx === li) {
          const ahead = o.s - o.veh.length - car.s;
          const behind = car.s - (o.s + o.veh.length);
          if (ahead >= -body && ahead < gapA) gapA = ahead;
          if (behind >= -body && behind < gapB) gapB = behind;
        } else if (o.mode === 'conn' && o.nextEdgeId === edge.id && o.nextLaneIdx === li) {
          // a connector car lands at (padFrom + overshoot) — treat its landing
          // spot as an occupant of the target lane
          const landS = (edge.padFrom ?? 0) + Math.max(0, o.s - o.conn.length);
          const ahead = landS - o.veh.length - car.s;
          const behind = car.s - (landS + o.veh.length);
          if (ahead >= -body && ahead < gapA) gapA = ahead;
          if (behind >= -body && behind < gapB) gapB = behind;
        }
      }
      if (gapA === Infinity) gapA = Math.max(0, lane.length - (edge.padTo ?? 0) - car.s);
      return { gapA, gapB };
    };

    const cur = scan(car.laneIdx);
    // impeded = the leader in my lane is closer than a comfortable stop
    if (cur.gapA > Math.max(SIM.S0 + 4, car.v * 0.9)) continue;

    // most room ahead in an adjacent lane, without cutting anyone off
    let best = -1, bestGap = 0;
    for (let li = 0; li < edge.lanes.length; li++) {
      if (li === car.laneIdx) continue;
      if (!edge.lanes[li]) continue;
      const { gapA, gapB } = scan(li);
      if (gapA > bestGap
          && gapA > car.veh.length + SIM.S0 + car.v * 1.2
          && gapB > 6) {
        best = li; bestGap = gapA;
      }
    }
    // move over only for a real improvement (no ping-ponging between equals)
    if (best >= 0 && bestGap > cur.gapA * 2 + 4) {
      car.laneIdx = best;
      car.laneChangeT = fleet.simT;
    }
  }
}

// --- main step ---------------------------------------------------------------

export function trafficStep(fleet, graph, dt, hooks = {}) {
  fleet.simT += dt;
  fleet.tick++;

  // congestion bookkeeping + periodic re-routing
  fleet._congT = (fleet._congT ?? 0) + dt;
  if (fleet._congT >= 0.5) { fleet._congT = 0; updateCongestion(graph); }
  fleet._recheckT = (fleet._recheckT ?? 0) + dt;
  if (fleet._recheckT >= 2.0) { fleet._recheckT = 0; reconsiderRoutes(fleet, graph); }
  // stall-triggered replans: cars stuck at a jammed junction re-route around it
  fleet._replanT = (fleet._replanT ?? 0) + dt;
  if (fleet._replanT >= 1.0) { fleet._replanT = 0; replanStuck(fleet, graph); }

  // NOTE: parked-car reactivation lives in demand.js (parkedPhase) — residents
  // pick their next trip from the district demand matrix there.

  // Phase A: transitions & arrivals & crossing release.
  // Iterates a SNAPSHOT: the arrival hooks may splice cars in or out of
  // fleet.cars (a tow truck hitching despawns the stranded car at a lower
  // index; a drop re-spawns it) — without the snapshot the reverse loop
  // would re-process a shifted car twice in one pass.
  const phaseA = fleet.cars.slice();
  for (const car of phaseA) {
    if (car.mode === 'parked' || car.mode === 'stranded' || car.mode === 'refuel') continue;
    const edge = graph.edges.get(car.edgeId);
    if (!edge) { hooks.onBlocked?.(car); despawn(fleet, car, 'edge-vanished'); continue; }

    if (car.mode === 'lane') {
      if (!edge.lanes[car.laneIdx]) car.laneIdx = 0; // lane count changed (road upgraded)
      const lane = edge.lanes[car.laneIdx];
      // out of fuel: pull over to the shoulder and wait (fuel.md F1)
      if ((car.fuel ?? 1) <= 0) { strandCar(fleet, car, edge, lane); continue; }
      // release the junction slot once we've passed through it (into a different edge)
      if (car.crossNode && car.edgeId !== car.movFrom) {
        // clear of the box = center beyond the pad extent on this exit arm
        // (the pad extent at this edge's FROM node, along this segment —
        // includes a +2 line margin we don't need here)
        const clearS = edge.stopOffFrom > 3 ? edge.stopOffFrom - 2 : 3;
        if (car.s > clearS) {
          releaseCrossing(car);
          // a landed car stuck in a queue just past the node must not hold the
          // previous node's slot forever (it may never clear the box)
        } else if (car.v < 0.3 && fleet.simT - (car.landedT ?? fleet.simT) > 4) {
          releaseCrossing(car);
        }
      }
      const nextIdx = car.edgeIdx + 1;
      const hasNext = nextIdx < car.route.length;
      // transition begins at the intersection boundary (pad extent), not at the
      // node center: the connector spans the junction box
      const endS = hasNext ? Math.max(0, lane.length - (edge.padTo ?? 0)) : lane.length;
      if (car.s > endS) {
        if (!hasNext) {
          // fuel-stop arrival (F2): the refuel service owns the parking +
          // slot timer; no fare, no resident re-roll
          if (car.fuelStop) { hooks.onFuelArrive?.(car, edge, lane); continue; }
          // service vehicles (F3 tow trucks): pickup/drop dispatch lives in
          // the service tick — no fare, no resident re-roll
          if (car.service) { hooks.onServiceArrive?.(car, edge, lane); continue; }
          // arrived: pay out, then either leave the map (portal trip) or park
          // beside the road and wait for the next resident trip
          hooks.onArrive?.(car);
          if (car.exitTrip) { despawn(fleet, car, 'exit-trip'); continue; }
          parkCar(fleet, car, edge, lane);
          continue;
        }
        const res = tryTransition(fleet, graph, car, lane, endS);
        if (res === 'blocked') { hooks.onBlocked?.(car); despawn(fleet, car, 'route-broken'); continue; }
        // 'wait': hold at the junction box until the landing spot clears
      }
    } else {
      if (car.s > car.conn.length) {
        const nextEdge = graph.edges.get(car.nextEdgeId);
        const landS = (car.s - car.conn.length) + (nextEdge?.padFrom ?? 0);
        if (!nextEdge) { despawn(fleet, car, 'landing-edge-vanished'); continue; }
        if (!nextEdge.lanes[car.nextLaneIdx]) car.nextLaneIdx = 0;
        if (landingBlocked(fleet, nextEdge.id, car.nextLaneIdx, landS, car.veh.length)) {
          car.s = car.conn.length; // hold at the connector end
          car.v = 0;
          // last resort: a car stopped inside the box must not keep its crossing
          // slot forever — release it so conflicting movements can drain the jam
          if (car.crossNode) {
            car.boxT = (car.boxT ?? 0) + dt;
            if (car.boxT > 8) releaseCrossing(car);
          }
        } else {
          car.boxT = 0;
          car.mode = 'lane';
          car.edgeId = car.nextEdgeId;
          car.edgeIdx++;
          car.laneIdx = car.nextLaneIdx;
          car.s = landS;
          car.conn = null;
          car.landedT = fleet.simT;
        }
      }
    }
  }

  // lane changes (jam dissipation): before Phase B so the containers bucket
  // the car into its new lane in the same tick
  laneChanges(fleet, graph);

  // Phase B: container bookkeeping (cars sorted into lane/connector lists)
  fleet.used.length = 0;
  for (const car of fleet.cars) {
    if (car.mode === 'parked' || car.mode === 'stranded' || car.mode === 'refuel') continue;
    let obj;
    if (car.mode === 'lane') {
      const edge = graph.edges.get(car.edgeId);
      if (!edge) continue;
      obj = edge.lanes[car.laneIdx];
    } else {
      obj = car.conn;
    }
    if (obj._mark !== fleet.tick) { obj.cars.length = 0; obj._mark = fleet.tick; fleet.used.push(obj); }
    obj.cars.push(car);
    car.container = obj;
  }
  for (const obj of fleet.used) {
    if (obj.cars.length > 1) obj.cars.sort((a, b) => a.s - b.s);
  }

  // Phase C: IDM acceleration + junction slot requests + integration
  for (const car of fleet.cars) {
    if (car.mode === 'parked' || car.mode === 'stranded' || car.mode === 'refuel') continue;
    const edge = car.mode === 'lane' ? graph.edges.get(car.edgeId) : null;
    const v0 = Math.min(car.veh.maxSpeed, edge ? edge.speed : car.conn.speed);
    let gap = Infinity, dV = 0;

    const lead = findLeader(fleet, car, graph);
    if (lead.gap < gap) { gap = lead.gap; dV = lead.dV; }

    // junction approach speed envelope (city streets): a car not yet granted a
    // slot must never be faster than what still stops at the stop line with the
    // IDM's own decel (max decel ≈ a in the IDM). Without this, cars land from
    // the previous junction at speed, cannot brake in time, blow through the
    // line and strand inside the pad. Granted cars are exempt — they are
    // committed to crossing and must keep flow. Highway traffic is exempt (its
    // through movements never yield).
    let v0eff = v0;
    if (car.mode === 'lane' && edge) {
      const laneHere = edge.lanes[car.laneIdx] ?? edge.lanes[0];
      if (car.edgeIdx + 1 >= car.route.length) {
        // final approach to the destination (a district anchor can sit ON a
        // junction node): roll up smoothly instead of crossing the box at
        // full speed and parking from a blur
        const rem = Math.max((laneHere?.length ?? 0) - car.s, 0);
        v0eff = Math.min(v0eff, Math.sqrt(2 * car.veh.accel * rem) + 0.6);
      } else if (!car.crossNode && edge.type !== 'highway') {
        const node = graph.nodes.get(edge.to);
        if (node?.controlled) {
          const dts = ((laneHere?.length ?? 0) - (edge.stopOff ?? SIM.STOP_OFF)) - car.s;
          if (dts < 45) {
            v0eff = Math.min(v0eff, Math.sqrt(2 * car.veh.accel * Math.max(dts, 0)) + 0.5);
          }
        }
      }
    }

    // junction slot (controlled nodes only, lane mode, not the final edge)
    if (car.mode === 'lane' && edge && car.edgeIdx + 1 < car.route.length) {
      const node = graph.nodes.get(edge.to);
      if (node && node.controlled) {
        const lane = edge.lanes[car.laneIdx];
        // high-speed edges need a much longer look-ahead to stop in time
        const reqDist = Math.max(SIM.REQ_DIST, v0 * 2.2);
        // stop line sits just outside the junction pad (see stopOff in roadgraph.js)
        const stopLine = lane.length - (edge.stopOff ?? SIM.STOP_OFF);
        const distToStop = stopLine - car.s;
        // a stopped car far from the line must not hold its slot (it is leader-blocked)
        if (car.crossNode && car.edgeId === car.movFrom && car.v < 0.3 && distToStop > 4) {
          releaseCrossing(car);
        }
        // a granted car standing still before the box (queued behind other cars,
        // or waiting for exit space) must lose its slot after a moment: the slot
        // serializes the whole start arm, so a blocked holder deadlocks the
        // queue behind it — the car in front can never be granted while it waits.
        // Only BEFORE the stop line: past the line the car is committed — it
        // cannot re-queue (no reversing), and revoking there strands it inside
        // the pad waiting for conflicts to clear.
        if (car.crossNode && car.edgeId === car.movFrom) {
          if (car.v < 0.3) {
            car.slotWaitT = (car.slotWaitT ?? 0) + dt;
            if (car.slotWaitT > 3 && distToStop > 0) releaseCrossing(car);
          } else {
            car.slotWaitT = 0;
          }
        }
        // a granted car BEFORE the stop line whose exit space was lost (queue
        // spilled back over the landing spot) holds at the line, keeping its
        // slot and priority — but only briefly: the hold can oscillate
        // (stop-and-go while the exit queue drains), which would reset any
        // v-based stall timer and hold the slot for the whole drain. After 2 s
        // of continuous hold the slot is released and the car becomes a normal
        // line-queuer (it re-grants when the exit clears). Past the line the
        // car is committed and proceeds — revoking there would strand it
        // inside the pad (it cannot reverse).
        // (Applies to HIGHWAY edges too: their prio grant used to skip the
        // exit check AND this release — a granted car with a full one-way exit
        // held its slot for 99+ s and serialized its whole start arm.)
        if (car.crossNode && distToStop > 0 &&
            !exitSpaceOk(fleet, graph, car.route[car.edgeIdx + 1], car.veh.length)) {
          if (distToStop < gap) { gap = Math.max(distToStop, 0.05); dV = car.v; } // hold at the line
          car.exitHoldT = (car.exitHoldT ?? 0) + dt;
          if (car.exitHoldT > 2) releaseCrossing(car);
        } else {
          car.exitHoldT = 0;
        }
        // fairness clock: time spent standing at this stop line. After 6 s a
        // car earns an 8 s priority window over conflicting movements, then the
        // clock restarts — an opposing platoon cannot starve a side street
        // forever, and the node never fully freezes behind one waiting car.
        if (!car.crossNode && car.v < 0.3 && distToStop < 5) {
          car.lineWaitT = (car.lineWaitT ?? 0) + dt;
          if (!car.priorityUntil && car.lineWaitT > 6) car.priorityUntil = fleet.simT + 8;
          if (car.priorityUntil && fleet.simT > car.priorityUntil) {
            car.priorityUntil = 0;
            car.lineWaitT = 0;
          }
        } else {
          car.lineWaitT = Math.max(0, (car.lineWaitT ?? 0) - dt * 2);
          car.priorityUntil = 0;
        }
        if (distToStop < reqDist) {
          if (!car.crossNode) {
            const nextEdgeId = car.route[car.edgeIdx + 1];
            const movKey = edge.id + '>' + nextEdgeId;
            const readyToCross = distToStop < SIM.GRANT_DIST && (car.v > 0.5 || distToStop < 4);
            // adaptive lights (plan.md M2, js/core/intersections.js): a RED arm
            // may not claim a slot — the car queues at the stop line (the
            // virtual stopped leader below handles stopping, the "red light =
            // virtual stationary vehicle" pattern from the research survey).
            // Green arms claim exactly as before. On lighted junctions the
            // adaptive cycle IS the fairness mechanism, so the starvation
            // guard stands down there (it stays for unlighted junctions).
            const lighted = !!node.light;
            const green = !lighted || isGreen(node, edge.id);
            // highway traffic never yields at ramp merges: through movements are
            // granted immediately (ramp cars only join when no highway movement
            // is registered, i.e. they wait for a gap) — highway junctions are
            // never lighted (lightEligible refuses highway arms), so prio and
            // lights never overlap
            const prio = edge.type === 'highway';
            // starvation guard: yield to a car with an active priority window
            const yielding = !lighted && !prio && starvedBy(fleet, graph, edge.to, car, edge.id, nextEdgeId);
            // exit space is mandatory for EVERY grant — a slot into a full
            // edge parks its holder at the junction box holding the whole
            // start arm (reproduced deadlock: the highway prio grant used to
            // skip this check and the highway jammed solid). Highway prio
            // still skips the conflict check (through movements merge freely).
            const exitOk = exitSpaceOk(fleet, graph, nextEdgeId, car.veh.length);
            if (readyToCross && green && !yielding && exitOk && (prio || canJoin(graph, node, movKey))) {
              node.crossing.set(car.id, movKey);
              car.crossNode = node;
              car.movKey = movKey;
              car.movFrom = edge.id;
              car.slotWaitT = 0;
              car.lineWaitT = 0;
              car.priorityUntil = 0;
            } else if (distToStop < gap) {
              gap = Math.max(distToStop, 0.05); // virtual stopped leader at the stop line
              dV = car.v;
            }
          }
        }
      }
    }

    // IDM
    const a = car.veh.accel, b = car.veh.brake;
    car._v0 = v0eff; // speed limit this tick (frustration detection reads it)
    let acc;
    if (gap === Infinity) {
      acc = a * (1 - Math.pow(car.v / v0eff, 4));
    } else {
      const sStar = SIM.S0 + Math.max(0, car.v * SIM.T + (car.v * dV) / (2 * Math.sqrt(a * b)));
      acc = a * (1 - Math.pow(car.v / v0eff, 4) - Math.pow(sStar / Math.max(gap, 0.5), 2));
    }
    car.v = Math.max(0, car.v + acc * dt);
    car.s += car.v * dt;
    // fuel drains with distance driven (fuel.md F1) — idling/braking is free
    if (car.fuel > 0 && !car.service) car.fuel = Math.max(0, car.fuel - (car.v * dt) / car.veh.range);

    // sample render position
    const r = samplePath(car.container.pts, car.container.cum, Math.min(car.s, car.container.length));
    car.x = r.x; car.z = r.z; car.hx = r.tx; car.hz = r.tz;
  }

  // adaptive traffic lights (plan.md M2, js/core/intersections.js): a slow
  // per-node pass AFTER Phase C — the lane buckets are fresh, so per-axis
  // demand is measured live and the phase machine advances on fleet.simT
  fleet._lightsT = (fleet._lightsT ?? 0) + dt;
  if (fleet._lightsT >= 0.25) {
    fleet._lightsT = 0;
    const edges = graph.edges;
    for (const node of graph.nodes.values()) {
      if (node.light) updateLight(node, fleet, edges);
    }
  }

  // Phase D: driver mood (speech-bubble state, read by render/bubbles.js).
  // A car crawling well below its desired speed builds frustration; past a
  // threshold it pops an angry bubble (rate-limited per car).
  for (const car of fleet.cars) {
    if (car.mode === 'parked' || car.mode === 'stranded' || car.mode === 'refuel') { car.stuckT = 0; continue; }
    const v0ref = car._v0 ?? car.veh.maxSpeed;
    const ratio = car.v / Math.max(v0ref, 1);
    if (ratio < 0.35) car.stuckT = (car.stuckT ?? 0) + dt;
    else car.stuckT = Math.max(0, (car.stuckT ?? 0) - dt * 2);
    if (car.stuckT > 2.5 && fleet.simT - (car.lastBubbleT ?? -99) > 8) {
      car.bubble = { kind: 'angry', until: fleet.simT + 2.4 };
      car.lastBubbleT = fleet.simT;
    }
    // low fuel: the driver "decided it's a problem" — a pump bubble asks the
    // player for a station (rate-limited like the angry bubble, fuel.md F1)
    if (car.fuel !== undefined && car.fuel < FUEL_LOW
        && fleet.simT - (car.lastBubbleT ?? -99) > 8) {
      car.bubble = { kind: 'fuel', until: fleet.simT + 2.4 };
      car.lastBubbleT = fleet.simT;
    }
  }

  // fuel-regen (fuel.md F1): hooks.fuelRegen selects the recovery mode for
  // stranded cars —
  //   true/undefined : the F1 fail-safe — trickle back to FULL over
  //                    FUEL_REGEN_S and resume the interrupted trip (the
  //                    default; main.js keeps it while NO station exists: a
  //                    stationless map must not accumulate dead cars).
  //   'limp'         : stations exist (fuel.md F2) — charge only to FUEL_LIMP,
  //                    then wake; the car limps off the shoulder and the
  //                    service tick reroutes it to the nearest station (main.js
  //                    passes 'limp' once a station is on the map).
  //   false          : no regen at all — a tow is already on its way (fuel.md
  //                    F3 will pass this for cars with a tow en route).
  const regenMode = hooks.fuelRegen ?? true;
  for (const car of fleet.cars) {
    if (car.mode !== 'stranded') continue;
    // keep the broken bubble visible, staggered by id so a mass breakdown
    // doesn't eat the whole bubble pool
    if ((fleet.simT + car.id) % 4 < dt) {
      car.bubble = { kind: 'broken', until: fleet.simT + 2.4 };
    }
    // a tow truck or the push guy is handling this car (fuel.md F3): no
    // self-recovery while service is en route — the trickle would wake it
    // mid-contract
    if (car.towEnRoute || car.pushEnRoute) continue;
    if (!regenMode) continue;
    const cap = regenMode === 'limp' ? FUEL_LIMP : 1;
    if ((car.fuel ?? 0) < cap) car.fuel = Math.min(cap, (car.fuel ?? 0) + dt / FUEL_REGEN_S);
    if ((car.fuel ?? 0) >= cap) unstrandCar(fleet, graph, car);
  }
}

// Rebuild hook: after the network changes, remap driving cars onto the new
// segments (via net.lineage) instead of dropping them; only cars with no viable
// position get despawned.
export function repairFleet(fleet, graph, net) {
  const lineage = net?.lineage ?? new Map();

  // resolve one old edge id against the lineage graph (recursive, depth-capped).
  // `flip` marks a lineage piece whose polyline was reversed (road replace),
  // so dir 0 maps to dir 1 and vice versa.
  const remapEdge = (oldEdgeId, depth = 0) => {
    if (graph.edges.has(oldEdgeId)) return [oldEdgeId];
    if (depth > 4) return null;
    const [segId, dir] = oldEdgeId.split('#');
    // net.segments / lineage keys are numeric segment ids, edge ids are strings
    const pieces = lineage.get(segId) ?? lineage.get(Number(segId));
    if (!pieces?.length) return null;
    const out = [];
    for (const p of pieces) {
      const effDir = p.flip ? (dir === '0' ? '1' : '0') : dir;
      const m = remapEdge(`${p.id}#${effDir}`, depth + 1);
      if (m) out.push(...m);
    }
    return out.length ? out : null;
  };

  for (let i = fleet.cars.length - 1; i >= 0; i--) {
    const car = fleet.cars[i];

    if (car.mode === 'parked' || car.mode === 'stranded' || car.mode === 'refuel') {
      // parked cars only need their spot edge to still exist (stranded cars
      // set parkEdgeId on the shoulder spot they occupy, same check; refuel
      // cars keep the arrival edge while they sit on the station lot)
      if (car.parkEdgeId && !graph.edges.has(car.parkEdgeId)) {
        const mapped = remapEdge(car.parkEdgeId)?.[0];
        if (mapped && graph.edges.has(mapped)) {
          car.parkEdgeId = mapped;
          car.parkNode = graph.edges.get(mapped).to;
        } else {
          fleet.cars.splice(i, 1);
          fleet.byId.delete(car.id);
          fleet.despawnLog?.push({ t: Math.round(fleet.simT), id: car.id, reason: 'park-spot-edge-gone' });
        }
      }
      continue;
    }

    let kept = true;

    // 0. a car mid-junction (connector mode): its connector regenerates
    // IDENTICALLY from the same lane endpoints, so if both its edges survive
    // the edit the car stays exactly where it is — pulling it back to the lane
    // end made every growth/build event teleport mid-junction cars backward
    // into the junction throat and re-run the crossing (the visible "dance",
    // known issue #6). Only a vanished edge needs the fallbacks below.
    const connCar = car.mode === 'conn';
    if (connCar && graph.edges.has(car.edgeId) && graph.edges.has(car.nextEdgeId)) {
      // remap the remaining route, then re-derive nextEdgeId from it
      const remapped = [];
      for (let r = car.edgeIdx; r < car.route.length; r++) {
        const m = remapEdge(car.route[r]);
        if (!m) { kept = false; break; }
        remapped.push(...m);
      }
      if (kept) {
        car.route = remapped;
        car.edgeIdx = remapped.indexOf(car.edgeId);
        const nextIdx = car.edgeIdx + 1;
        const nextId = remapped[nextIdx];
        if (car.edgeIdx < 0 || !nextId || !graph.edges.has(nextId)) {
          kept = false; // fall through to the generic fallbacks
        } else {
          car.nextEdgeId = nextId;
          const ne = graph.edges.get(nextId);
          if (!ne.lanes[car.nextLaneIdx]) car.nextLaneIdx = 0;
          // s stays valid: the regenerated connector has the same geometry
        }
      }
      if (kept) {
        car.crossNode = null; // nodes were rebuilt; re-request at the junction
        car.movKey = null;
        car.container = null;
        continue; // nothing else to fix for this car
      }
      kept = true; // reset: evaluate the generic fallbacks from here
    }

    // 1. remap the current edge (with arc-length offset)
    const segId = car.edgeId.split('#')[0];
    const dir = car.edgeId.split('#')[1];
    if (graph.edges.has(car.edgeId)) {
      if (car.mode === 'conn') {
        // the departed edge survived but step 0 failed: either the landing
        // edge is gone or the route remap broke. The car is AT the junction —
        // land it on the surviving next edge (small forward hop, route tail
        // rebuilt fresh), or pull it back to the lane end if even that is
        // gone. This used to teleport every conn car on every rebuild.
        const fromEdge = graph.edges.get(car.edgeId);
        const nextEdge = graph.edges.get(car.nextEdgeId);
        const landS = car.s - (car.conn?.length ?? 0) + (nextEdge?.padFrom ?? 0);
        if (nextEdge && landS >= 0 && Number.isFinite(landS)) {
          const li = Math.min(car.nextLaneIdx, nextEdge.lanes.length - 1);
          if (!nextEdge.lanes[li]) {
            car.mode = 'lane'; // degenerate landing edge — pull back instead
            car.edgeId = fromEdge.id;
            car.s = (fromEdge.lanes[car.laneIdx]?.length ?? 0) + 0.01;
            car.conn = null;
            car.nextEdgeId = null;
            const alt = car.destNode
              ? findRoute(graph, car.veh, fromEdge.to, car.destNode)
              : null;
            if (!alt) { kept = false; }
            else { car.route = [car.edgeId, ...alt.edges]; car.edgeIdx = 0; }
          } else {
            car.mode = 'lane';
            car.edgeId = nextEdge.id;
            car.laneIdx = li;
            car.s = Math.max(0.01, landS);
            car.conn = null;
            car.nextEdgeId = null;
            const alt = car.destNode
              ? findRoute(graph, car.veh, nextEdge.to, car.destNode)
              : null;
            car.route = alt ? [car.edgeId, ...alt.edges] : [car.edgeId];
            car.edgeIdx = 0;
          }
        } else if (fromEdge && fromEdge.lanes[car.laneIdx]) {
          car.mode = 'lane';
          car.s = Math.max(0.01, fromEdge.lanes[car.laneIdx].length - (fromEdge.padTo ?? 0) + 0.01);
          car.conn = null;
          car.nextEdgeId = null;
          const alt = car.destNode
            ? findRoute(graph, car.veh, fromEdge.to, car.destNode)
            : null;
          if (!alt) { kept = false; }
          else { car.route = [car.edgeId, ...alt.edges]; car.edgeIdx = 0; }
        } else {
          kept = false; // both edges gone — generic fallbacks below
        }
      }
    } else {
      const pieces = lineage.get(segId) ?? lineage.get(Number(segId));
      let mapped = false;
      if (pieces && car.mode === 'lane') {
        for (const p of pieces) {
          if (car.s >= p.s0 - 0.5 && car.s <= p.s1 + 0.5) {
            const effDir = p.flip ? (dir === '0' ? '1' : '0') : dir;
            const eid = `${p.id}#${effDir}`;
            if (graph.edges.has(eid)) {
              car.edgeId = eid;
              car.s = Math.max(0.01, p.flip ? (p.s1 - car.s) : (car.s - p.s0));
              mapped = true;
              break;
            }
          }
        }
      }
      if (!mapped) kept = false;
    }

    // 2. remap the remaining route
    if (kept) {
      const remapped = [];
      for (let r = car.edgeIdx; r < car.route.length; r++) {
        const m = remapEdge(car.route[r]);
        if (!m) { kept = false; break; }
        remapped.push(...m);
      }
      if (kept) {
        car.route = remapped;
        car.edgeIdx = remapped.indexOf(car.edgeId);
        if (car.edgeIdx < 0) kept = false;
        // trim anything beyond the destination so remapped cars don't overshoot
        if (kept && car.destNode) {
          for (let r = 0; r < remapped.length; r++) {
            if (graph.edges.get(remapped[r])?.to === car.destNode) {
              car.route = remapped.slice(0, r + 1);
              car.edgeIdx = Math.min(car.edgeIdx, r);
              break;
            }
          }
        }
      }
    }

    // 3. last resort: re-route from the nearest lane to the car's last position
    if (!kept && car.destNode && Number.isFinite(car.x)) {
      let best = null;
      for (const e of graph.edges.values()) {
        for (let li = 0; li < e.lanes.length; li++) {
          const pr = projectPointPath(car, e.lanes[li].pts);
          if (pr.d >= 40) continue;
          // the snapped lane must actually be able to REACH the destination —
          // the nearest lane often points elsewhere (stub / opposite piece),
          // and requiring the whole fresh route to include the snapped edge
          // (the old check) dropped the car whenever it didn't
          const rest = findRoute(graph, car.veh, e.to, car.destNode);
          if (!rest) continue;
          const score = pr.d + rest.freeFlowTime * 3; // nearby lanes that lead home win
          if (!best || score < best.score) {
            best = { score, edgeId: e.id, laneIdx: li, s: pr.s, rest };
          }
        }
      }
      // 40 m: a demolished road's own continuation is often this far away (the
      // car sits mid-piece); within that radius snapping to the nearest usable
      // lane reads as the car continuing on the surviving network. Beyond it
      // the car is genuinely stranded on removed asphalt — honest despawn.
      if (best) {
        car.route = [best.edgeId, ...best.rest.edges];
        car.edgeIdx = 0;
        car.edgeId = best.edgeId;
        car.laneIdx = best.laneIdx;
        car.mode = 'lane';
        car.s = Math.max(0.01, best.s);
        car.conn = null;
        car.v = Math.min(car.v || 2, 6);
        car.freeFlowTime = best.rest.freeFlowTime;
        kept = true;
      }
    }

    if (!kept) {
      fleet.cars.splice(i, 1);
      fleet.byId.delete(car.id);
      fleet.despawnLog?.push({ t: Math.round(fleet.simT), id: car.id, reason: 'repair-unrecoverable' });
    } else {
      car.crossNode = null; // nodes were rebuilt; re-request at the junction
      car.movKey = null;
      car.container = null;
    }
  }
}
