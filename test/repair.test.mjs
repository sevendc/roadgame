// repairFleet edge cases (bugs #5 cars disappear / #6 the junction dance):
// a car mid-junction (connector mode) must survive network edits without
// teleporting back into the junction throat (the visible "dance") or being
// despawned ("cars still disappear sometimes").
//
// The repro that drove the fix: every growth/build/doze event rebuilds the
// graph and calls repairFleet — the old code force-converted EVERY conn car
// back to its lane end (backward teleport) and, when an edge under a conn car
// vanished, skipped the lineage remap entirely (mode !== 'lane' gate) and
// dropped the car at the 25 m re-route radius.
// Run: node test/repair.test.mjs

import { createNetwork, addSegment, removeSegment, buildGraph, commitPath } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, repairFleet } from '../js/core/traffic.js';
import { findRoute } from '../js/core/pathfinding.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const veh = { key: 'cityCar', maxSpeed: 13.9, dirtPenalty: 1, length: 4.2 };

// small grid with a controlled 4-way junction at (60,0) and a southern loop
// so removed pieces always leave an alternative path
function makeNet() {
  const net = createNetwork();
  const lines = [
    [{ x: 0, z: 0 }, { x: 120, z: 0 }],    // E-W corridor (split at the crossing)
    [{ x: 60, z: -60 }, { x: 60, z: 60 }], // N-S stub → controlled junction
    [{ x: 0, z: -60 }, { x: 120, z: -60 }],// southern parallel
    [{ x: 0, z: 0 }, { x: 0, z: -60 }],
    [{ x: 120, z: 0 }, { x: 120, z: -60 }],
  ];
  for (const [a, b] of lines) {
    const r = commitPath(net, [a, b], 'street', 1000);
    if (r.error || !r.ids?.length) throw new Error(`setup road failed: ${JSON.stringify([a, b])} → ${JSON.stringify(r)}`);
  }
  return net;
}

function boot() {
  const net = makeNet();
  const graph = buildGraph(net);
  const fleet = createFleet();
  return { net, graph, fleet };
}

// drive a car from (0,0) to (120,0) until it is mid-junction (conn mode)
function driveIntoJunction(s) {
  const from = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 0 && n.z === 0; });
  const to = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 120 && n.z === 0; });
  const route = findRoute(s.graph, veh, from, to);
  const car = spawnCar(s.fleet, s.graph, 'cityCar', route.edges, route.freeFlowTime, from, to);
  let steps = 0;
  while (car.mode !== 'conn' && steps++ < 2000) {
    trafficStep(s.fleet, s.graph, 1 / 30, {});
  }
  return { car, from, to, stepped: steps };
}

// --- 1. a graph REBUILD alone must not move a mid-junction car -----------------
{
  const s = boot();
  const { car } = driveIntoJunction(s);
  check('setup: car is mid-junction (conn mode)', car.mode === 'conn');
  const pre = { mode: car.mode, s: car.s, x: car.x, z: car.z, connLen: car.conn.length };

  s.graph = buildGraph(s.net); // the same net, freshly built (rebuildNetwork)
  repairFleet(s.fleet, s.graph, s.net);
  check('rebuild keeps the car in conn mode (no pull-back teleport)',
    car.mode === 'conn' && Math.abs(car.s - pre.s) < 0.01);
  check('rebuild keeps the car position (no junction dance)',
    Math.hypot(car.x - pre.x, car.z - pre.z) < 0.01);
  check('nextEdgeId re-derived from the remapped route',
    car.nextEdgeId === car.route[car.edgeIdx + 1]);

  // and the trip still completes
  let arrived = false;
  let steps = 0;
  while (!arrived && steps++ < 2000) {
    trafficStep(s.fleet, s.graph, 1 / 30, { onArrive: () => { arrived = true; } });
  }
  check('the interrupted crossing still completes', arrived);
}

// --- 2. the DEPARTED edge is removed mid-junction: land forward, don't drop ----
{
  const s = boot();
  const { car } = driveIntoJunction(s);
  check('setup 2: car is mid-junction', car.mode === 'conn');
  const departed = car.edgeId.split('#')[0];

  removeSegment(s.net, Number(departed));
  s.graph = buildGraph(s.net);
  repairFleet(s.fleet, s.graph, s.net);
  const alive = s.fleet.byId.has(car.id);
  check('the car survives the departed edge removal', alive);
  if (alive) {
    check('it landed forward on its landing edge (not dropped, not respawned far away)',
      car.mode === 'lane' && Number.isFinite(car.x) && Number.isFinite(car.z));
    // the trip completes on the surviving network
    let arrived = false;
    let steps = 0;
    while (!arrived && steps++ < 3000) {
      trafficStep(s.fleet, s.graph, 1 / 30, { onArrive: () => { arrived = true; } });
    }
    check('it still completes its trip', arrived);
  }
}

// --- 3. the LANDING edge is removed mid-junction: pull back + re-route ---------
{
  const s = boot();
  const { car } = driveIntoJunction(s);
  check('setup 3: car is mid-junction', car.mode === 'conn');
  const landing = car.nextEdgeId.split('#')[0];

  removeSegment(s.net, Number(landing));
  s.graph = buildGraph(s.net);
  repairFleet(s.fleet, s.graph, s.net);
  const alive = s.fleet.byId.has(car.id);
  check('the car survives the landing edge removal (southern loop re-route)', alive);
  if (alive) {
    let arrived = false;
    let steps = 0;
    while (!arrived && steps++ < 4000) {
      trafficStep(s.fleet, s.graph, 1 / 30, { onArrive: () => { arrived = true; } });
    }
    check('it re-routes via the southern loop and arrives', arrived);
  }
}

// --- 4. a LANE car whose edge was removed keeps driving (lineage-free removal) -
{
  const s = boot();
  const from = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 0 && n.z === 0; });
  const to = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 120 && n.z === 0; });
  const route = findRoute(s.graph, veh, from, to);
  const car = spawnCar(s.fleet, s.graph, 'cityCar', route.edges, route.freeFlowTime, from, to);
  let steps = 0;
  while (car.s < 30 && steps++ < 2000) trafficStep(s.fleet, s.graph, 1 / 30, {});
  // remove the piece it is driving on (no lineage recorded by removeSegment)
  const onSeg = Number(car.edgeId.split('#')[0]);
  const x = car.x, z = car.z;
  removeSegment(s.net, onSeg);
  s.graph = buildGraph(s.net);
  repairFleet(s.fleet, s.graph, s.net);
  check('lane car on a removed road survives via the nearby-lane re-route',
    s.fleet.byId.has(car.id) && Number.isFinite(car.x) && Number.isFinite(car.z));
  if (s.fleet.byId.has(car.id)) {
    let arrived = false;
    steps = 0;
    while (!arrived && steps++ < 4000) {
      trafficStep(s.fleet, s.graph, 1 / 30, { onArrive: () => { arrived = true; } });
    }
    check('it completes its trip after the re-route', arrived);
  }
  void x; void z;
}

// --- 5. despawn reasons are recorded (the #5 diagnostics) ----------------------
// Truly unrecoverable: a single road with no other lane within the 40 m
// re-route radius — the honest despawn must leave a reason, not vanish silently.
{
  const s = boot();
  const from = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 0 && n.z === 0; });
  const to = [...s.net.nodes.keys()].find((k) => { const n = s.net.nodes.get(k); return n.x === 120 && n.z === 0; });
  const route = findRoute(s.graph, veh, from, to);
  const car = spawnCar(s.fleet, s.graph, 'cityCar', route.edges, route.freeFlowTime, from, to);
  let steps = 0;
  while (car.s < 30 && steps++ < 2000) trafficStep(s.fleet, s.graph, 1 / 30, {});
  // strip the network down to the one road the car is NOT on… then that one too
  for (const id of [...s.net.segments.keys()]) {
    const seg = s.net.segments.get(id);
    if (Number(car.edgeId.split('#')[0]) !== id) removeSegment(s.net, id);
  }
  s.graph = buildGraph(s.net);
  const onSeg = Number(car.edgeId.split('#')[0]);
  removeSegment(s.net, onSeg);
  s.graph = buildGraph(s.net);
  repairFleet(s.fleet, s.graph, s.net);
  const log = s.fleet.despawnLog;
  check('despawn log records the reason (not silently)',
    !s.fleet.byId.has(car.id) && log.some((d) => d.id === car.id && d.reason));
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nRepair tests passed.');

