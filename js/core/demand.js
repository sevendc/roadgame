// Trip demand. M1.5 rev.2 model (see doc/plan.md):
//   - The highway portals are the ONLY source of new cars. Portal demand
//     entries (from: 'Highway …') spawn traffic that drives in from off-map;
//     when the target district isn't connected yet the demand waits (visible
//     waiting car + speech bubble at the portal).
//   - District residents are PERSISTENT: they never despawn while in a
//     district. Parked cars wake up after a rest and pick their next trip from
//     the demand entries that originate in the district they are currently in
//     (weighted by rate). A trip TO a portal despawns the car on arrival —
//     leaving town is the only way cars disappear.
// G1 (doc/growth.md §5): demand entries in the map are TYPE TEMPLATES —
// they reference district TYPES (fromType/toType), not names, so demand
// serves districts that don't exist at map-load (G3 budding). resolveRoutes()
// below expands the templates into concrete routes against the live district
// registry; everything downstream works on concrete routes exactly as before.
// Pure JS. See doc/plan.md §4.2.

import { pickVehicleType, VEHICLE_TYPES } from '../data/vehicles.js';
import { ROAD_TYPES, laneOffset } from '../data/roads.js';
import { samplePath, projectPointPath } from './math2d.js';
import { findRoute } from './pathfinding.js';
import { spawnCar, despawn } from './traffic.js';
import { createDistricts } from './districts.js';
import { demandMultiplier, scaledRest } from './daycycle.js';

const MAX_CARS = 350;      // hard cap for perf
const MAX_WAITING = 60;    // cap on queued retry trips
const MAX_WAIT_CARS = 40;  // cap on visible waiting cars

export function createDemand(map, districts = createDistricts(map)) {
  const portalNames = new Set((map.extraAnchors ?? []).map((e) => e.name));
  const distList = districts.list.map((d) => ({ name: d.name, type: d.type }));
  return {
    // the raw type templates — kept for re-resolution when the registry
    // changes (G3 budding: refreshDemand re-expands them against it)
    templates: map.demand ?? [],
    routes: resolveRoutes(map.demand ?? [], distList, portalNames),
    portals: portalNames,
    districtNames: distList.map((d) => d.name),
    waiting: [],   // portal demand that couldn't route yet (retry + visible car)
    waitingCars: [], // visual projection of the waiting queue (for renderers)
    retryT: 1.0,
    unserved: 0,   // lifetime count of dropped demand (no route)
    waitingCount: 0,
  };
}

// Re-expand the templates against the CURRENT registry — called after a new
// district budded (G3): the type templates immediately serve it, so portal
// visitors queue at the portals with bubbles until the player connects it.
// Spawn timers of already-known from→to pairs are preserved (mid-flow cadence);
// brand-new routes start at t = 0 so the new district's first visitors queue
// up right away instead of up to 1/rate seconds later.
export function refreshDemand(dem, districts) {
  const distList = districts.list.map((d) => ({ name: d.name, type: d.type }));
  const timers = new Map(dem.routes.map((r) => [`${r.from}→${r.to}`, r.t]));
  dem.routes = resolveRoutes(dem.templates, distList, dem.portals);
  for (const r of dem.routes) {
    const key = `${r.from}→${r.to}`;
    r.t = timers.has(key) ? timers.get(key) : 0;
  }
  dem.districtNames = distList.map((d) => d.name);
}

// Expand type templates into concrete routes against the district registry.
//   - `from`/`to` stay concrete (portal names; or a portal target for
//     leaving-town trips); `fromType`/`toType` match districts by type.
//   - `self: true` pairs each source district with itself (ambient loops).
//   - Rate semantics: the template rate is the outgoing rate PER SOURCE;
//     each source splits it equally among its resolved targets, so adding a
//     new district of a type gives it a share instead of multiplying traffic
//     (growth.md §5: "every district of that type gets a share of the rate").
//   - Non-self templates with fromType === toType exclude the source itself
//     (same-district trips are what `self: true` is for).
// Every route carries `toType` (the target's district type, or 'highway' for
// portal targets) so renderers can icon it without name substrings.
export function resolveRoutes(templates, districts, portalNames) {
  const typeOf = new Map(districts.map((d) => [d.name, d.type]));
  const routes = [];
  for (const tpl of templates) {
    const sources = tpl.from
      ? [tpl.from]
      : districts.filter((d) => d.type === tpl.fromType).map((d) => d.name);
    const sharedTargets = tpl.self
      ? null
      : tpl.to
        ? [tpl.to]
        : districts.filter((d) => d.type === tpl.toType).map((d) => d.name);
    for (const from of sources) {
      const targets = tpl.self ? [from] : sharedTargets.filter((t) => t !== from);
      if (!targets.length) continue;
      const rate = tpl.rate / targets.length;
      for (const to of targets) {
        routes.push({
          from, to, rate, types: { ...tpl.types },
          toType: portalNames.has(to) ? 'highway' : (typeOf.get(to) ?? null),
          t: Math.random() * (1 / rate), // stagger first spawns
        });
      }
    }
  }
  return routes;
}

// Seed the districts with persistent residents at boot: mostly parked cars
// along the internal streets (they wake up over time) plus a couple already
// driving their ambient loop, so districts are alive from the first frame.
// `only` (G3 budding) restricts seeding to one district — the budded one —
// instead of re-seeding residents into districts that already have them.
export function seedResidents(dem, net, graph, fleet, perDistrict = 12, only = null) {
  for (const name of dem.districtNames) {
    if (only && name !== only) continue;
    const anchorKeys = net.anchors.get(name);
    if (!anchorKeys?.length) continue;
    // vehicle mix: prefer the district's ambient entry if it has one
    const ambient = dem.routes.find((r) => r.from === name && r.to === name);
    const types = ambient?.types ?? { cityCar: 0.7, wagon: 0.3 };
    for (let i = 0; i < perDistrict; i++) {
      if (fleet.cars.length >= MAX_CARS) return;
      if (i < 2) {
        // driving residents: ambient trip from one anchor to another
        const a = anchorKeys[(Math.random() * anchorKeys.length) | 0];
        let b = anchorKeys[(Math.random() * anchorKeys.length) | 0];
        if (b === a) b = anchorKeys[(anchorKeys.indexOf(a) + 1) % anchorKeys.length];
        const typeKey = pickVehicleType(types);
        const route = findRoute(graph, VEHICLE_TYPES[typeKey], a, b);
        if (!route) continue;
        const car = spawnCar(fleet, graph, typeKey, route.edges, route.freeFlowTime, a, b);
        if (car) { car.originDistrict = name; car.destDistrict = name; car.exitTrip = false; }
      } else {
        // parked residents along the district streets, waking up staggered
        const typeKey = pickVehicleType(types);
        const spot = parkSpot(graph, anchorKeys, i, typeKey, true);
        if (!spot) continue;
        fleet.cars.push({
          id: fleet.nextId++,
          type: typeKey,
          veh: VEHICLE_TYPES[typeKey],
          color: spot.color,
          route: [], edgeIdx: 0, edgeId: spot.edgeId, laneIdx: 0,
          mode: 'parked',
          s: 0, v: 0,
          spawnT: fleet.simT, freeFlowTime: 0,
          originNode: spot.parkNode, destNode: spot.parkNode,
          crossNode: null, movFrom: null, movKey: null,
          conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
          parkEdgeId: spot.edgeId, parkNode: spot.parkNode,
          parkUntil: fleet.simT + scaledRest(fleet.simT, 4 + Math.random() * 26), // staggered wake-up (rush hour shortens rests)
          parkRetries: 0,
          fuel: 1,
          destDistrict: name, exitTrip: false,
          x: spot.x, z: spot.z, hx: Math.sin(spot.angle), hz: Math.cos(spot.angle),
        });
        fleet.byId.set(fleet.cars.at(-1).id, fleet.cars.at(-1));
      }
    }
  }
}

export function demandTick(dem, net, graph, fleet, dt) {
  // rush hour (plan.md M2): the day-cycle multiplier scales the portal spawn
  // cadence — the city swells at 08:00/17:30 and calms overnight
  const mult = demandMultiplier(fleet.simT);
  // portal spawns: the only source of NEW cars
  for (const r of dem.routes) {
    if (!dem.portals.has(r.from)) continue;
    r.t -= dt * mult;
    while (r.t <= 0) {
      r.t += 1 / r.rate;
      trySpawn(dem, net, graph, fleet, r.from, r.to, r.types, null, r.toType);
    }
  }
  // residents wake up and pick their next trip
  parkedPhase(dem, net, graph, fleet);
  // retry queued portal trips (blocked spawn or no route yet)
  dem.retryT -= dt;
  if (dem.retryT <= 0) {
    dem.retryT = 1.0;
    for (let i = dem.waiting.length - 1; i >= 0; i--) {
      const w = dem.waiting[i];
      w.tries++;
      if (w.tries > 20) { dem.waiting.splice(i, 1); dem.unserved++; continue; }
      if (trySpawn(dem, net, graph, fleet, w.from, w.to, w.types, w.typeKey, w.toType)) {
        dem.waiting.splice(i, 1);
      } else {
        // refresh the parking spot (roads may have been rebuilt under it)
        w.vis = parkSpot(graph, net.anchors.get(w.from) ?? [], i, w.typeKey);
      }
    }
  }
  dem.waitingCount = dem.waiting.length;
  // visual projection: the oldest entries get a visible parked car
  dem.waitingCars = dem.waiting
    .filter((w) => w.vis)
    .slice(0, MAX_WAIT_CARS)
    .map((w) => ({ type: w.typeKey, color: w.vis.color, x: w.vis.x, z: w.vis.z, angle: w.vis.angle, to: w.to, toType: w.toType }));
}

// Parked residents: after their rest, pick the next trip from the demand
// entries originating in the district the car is currently in (weighted by
// rate). Unroutable choices are re-rolled after a short wait, so residents
// keep doing ambient loops while their district is cut off. A chosen trip to a
// portal marks the car as leaving (despawned on arrival by traffic.js).
// Waking cars PULL OUT from their own parking spot (physical entry into the
// lane they are parked beside) — the old teleport to the route start made
// cars visibly vanish from the shoulder and pop up at the district anchor.
function parkedPhase(dem, net, graph, fleet) {
  for (const car of fleet.cars) {
    if (car.mode !== 'parked' || fleet.simT < car.parkUntil) continue;
    // a refuel stop (F2) is owned by the service tick — not a resident wake
    if (car.fuelStop || car.refuelDestNode) continue;
    const options = dem.routes.filter((r) => r.from === car.destDistrict);
    let placed = false;
    for (let attempt = 0; attempt < 4 && options.length; attempt++) {
      const r = pickWeighted(options);
      const toKeys = net.anchors.get(r.to);
      if (!toKeys?.length) continue;
      const toKey = toKeys[(Math.random() * toKeys.length) | 0];
      const res = pullOut(fleet, graph, car, toKey, {
        destDistrict: r.to,
        exitTrip: dem.portals.has(r.to),
      });
      if (res === 'busy') { car.parkUntil = fleet.simT + scaledRest(fleet.simT, 1); placed = true; break; } // spot occupied, retry
      if (res) { placed = true; break; }
    }
    if (!placed) {
      // no matching demand entries: fall back to driving home (keeps standalone
      // trafficStep behavior sane); otherwise re-roll after a short wait
      if (!options.length && car.returnDestNode && car.parkNode) {
        const res = pullOut(fleet, graph, car, car.returnDestNode, {
          destDistrict: null,
          exitTrip: false,
        });
        if (res === 'busy') { car.parkUntil = fleet.simT + 1; placed = true; }
        else if (res) placed = true;
      }
      if (!placed) car.parkUntil = fleet.simT + scaledRest(fleet.simT, 2); // re-roll soon
    }
  }
}

// Physical pull-out: enter the edge the car is parked beside, at its own arc
// position, then drive on from that edge's end node. Returns 'busy' when the
// lane spot right at the car is occupied, true when the car entered traffic,
// null when the destination is unroutable from here.
function pullOut(fleet, graph, car, toKey, opts) {
  const pe = graph.edges.get(car.parkEdgeId);
  const lane = pe?.lanes[0];
  if (!pe || !lane) return null;
  const pr = projectPointPath({ x: car.x, z: car.z }, lane.pts);
  // enter the lane at the car's own arc position, but never inside the
  // junction pad — a waking resident must join traffic before the stop line
  // (see stopOff in roadgraph.js), not stand in the box waiting for a slot
  const s0 = Math.max(0.5, Math.min(pr.s, pe.length - (pe.stopOff ?? 3) - 2));
  // landing spot on the lane must be clear of other traffic
  for (const c of fleet.cars) {
    if (c.mode !== 'lane' || c.edgeId !== pe.id || c.laneIdx !== 0) continue;
    if (Math.abs(c.s - s0) < (c.veh.length + car.veh.length) * 0.5 + 2.5) return 'busy';
  }
  // route onward from the end of the parked edge (or just this edge)
  let route, tail;
  if (pe.to === toKey) {
    route = [pe.id];
    tail = (lane.length - s0) / Math.min(pe.speed, car.veh.maxSpeed);
  } else {
    const r2 = findRoute(graph, car.veh, pe.to, toKey);
    if (!r2) return null;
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
  car.spawnT = fleet.simT;
  car.freeFlowTime = tail;
  car.originNode = pe.from;
  car.destNode = toKey;
  car.originDistrict = car.destDistrict; // the district the car is leaving
  car.destDistrict = opts.destDistrict;
  car.exitTrip = opts.exitTrip;
  car.parkEdgeId = null;
  car.parkRetries = 0;
  // slide from the shoulder onto the lane at the same arc position — no jump
  const rr = samplePath(lane.pts, lane.cum, s0);
  car.x = rr.x; car.z = rr.z; car.hx = rr.tx; car.hz = rr.tz;
  return true;
}

function pickWeighted(options) {
  let total = 0;
  for (const r of options) total += r.rate;
  let x = Math.random() * total;
  for (const r of options) {
    x -= r.rate;
    if (x <= 0) return r;
  }
  return options[0];
}

// returns true if the trip was placed (spawned or queued for retry)
function trySpawn(dem, net, graph, fleet, fromName, toName, types, forceType = null, toType = null) {
  if (fleet.cars.length >= MAX_CARS) return true; // drop silently at cap
  const fromKeys = net.anchors.get(fromName);
  const toKeys = net.anchors.get(toName);
  if (!fromKeys?.length || !toKeys?.length) return true;

  const fromKey = fromKeys[(Math.random() * fromKeys.length) | 0];
  const toKey = toKeys[(Math.random() * toKeys.length) | 0];
  const typeKey = forceType ?? pickVehicleType(types);
  const veh = VEHICLE_TYPES[typeKey];

  const route = findRoute(graph, veh, fromKey, toKey);
  if (!route) {
    // no connection yet — queue as waiting demand with a visible parked car
    if (dem.waiting.length < MAX_WAITING) {
      const slot = dem.waiting.length;
      dem.waiting.push({
        from: fromName, to: toName, types, typeKey, toType, tries: 0,
        vis: parkSpot(graph, fromKeys, slot, typeKey),
      });
    } else {
      dem.unserved++;
    }
    return true;
  }
  const car = spawnCar(fleet, graph, typeKey, route.edges, route.freeFlowTime, fromKey, toKey);
  if (car) {
    car.originDistrict = fromName;
    car.destDistrict = toName;
    car.exitTrip = dem.portals.has(toName);
  } else {
    // entry blocked at the portal — retry shortly
    if (dem.waiting.length < MAX_WAITING) {
      const slot = dem.waiting.length;
      dem.waiting.push({
        from: fromName, to: toName, types, typeKey, toType, tries: 0,
        vis: parkSpot(graph, fromKeys, slot, typeKey),
      });
    }
  }
  return true;
}

// Park position beside the road just before one of the location's anchors.
// Returns { x, z, angle, color, edgeId, parkNode } or null when there is no
// road at the anchors. Used for waiting cars AND for parked seeded residents
// (resident=true spreads cars further along the street).
function parkSpot(graph, anchorKeys, slot, typeKey, resident = false) {
  const veh = VEHICLE_TYPES[typeKey];
  const color = veh.colors[slot % veh.colors.length];
  if (!anchorKeys?.length) return null;
  const key = anchorKeys[slot % anchorKeys.length];
  const node = graph.nodes.get(key);
  if (!node || !node.out.length) return null;
  const edge = graph.edges.get(node.out[slot % node.out.length]);
  const lane = edge?.lanes[0];
  if (!lane) return null;
  const s = resident ? 6 + ((slot * 7) % Math.max(8, lane.length - 14)) : 5 + (slot % 6) * 8;
  // never inside the junction pad (stop line + nose margin)
  if (s > lane.length - (edge.stopOff ?? 3) - 2) return null;
  const r = samplePath(lane.pts, lane.cum, s);
  const off = laneOffset(ROAD_TYPES[edge.type], 0) + 1.6; // onto the shoulder
  return {
    x: r.x + (-r.tz) * off,
    z: r.z + (r.tx) * off,
    angle: Math.atan2(r.tx, r.tz),
    color,
    edgeId: edge.id,
    parkNode: edge.from,
  };
}
