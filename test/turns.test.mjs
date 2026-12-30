// Node tests for junction lane-to-lane connectors (the "cars can't turn right,
// they U-turn in a circle" fix): connectors must span the intersection from
// boundary to boundary, without looping back through the box.
// Run: node test/turns.test.mjs

import { createNetwork, commitPath, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, getConn } from '../js/core/traffic.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// 4-way street cross at the origin
function crossNetwork() {
  const net = createNetwork();
  commitPath(net, [{ x: -60, z: 0 }, { x: 60, z: 0 }], 'street', 0);
  commitPath(net, [{ x: 0, z: -60 }, { x: 0, z: 60 }], 'street', 0);
  const graph = buildGraph(net);
  const nodeAt = (x, z) => [...graph.nodes.values()].find((n) => n.x === x && n.z === z);
  const edgeBetween = (from, to) => [...graph.edges.values()]
    .find((e) => e.from === from.key && e.to === to.key);
  return {
    net, graph, nodeAt, edgeBetween,
    west: nodeAt(-60, 0), east: nodeAt(60, 0), north: nodeAt(0, -60), south: nodeAt(0, 60),
    junction: nodeAt(0, 0),
  };
}

// drive a single car along route edges, recording every sampled pose
function drive(graph, routeEdgeIds, fromKey, toKey, startBack = 12) {
  const fleet = createFleet();
  const car = spawnCar(fleet, graph, 'cityCar', routeEdgeIds, 10, fromKey, toKey);
  const firstLane = graph.edges.get(routeEdgeIds[0]).lanes[car.laneIdx];
  car.s = Math.max(0.5, firstLane.length - startBack);
  let arrived = 0;
  const trace = [];
  for (let i = 0; i < 600 && !arrived; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrived++ });
    trace.push({ x: car.x, z: car.z, mode: car.mode, edgeId: car.edgeId });
  }
  return { arrived, trace, fleet, car };
}

// --- 1. connector geometry at a 4-way street intersection -----------------------
{
  const { graph, edgeBetween, west, east, north, south, junction } = crossNetwork();
  const wIn = edgeBetween(west, junction); // heading east, right lane z = +1.75
  const eOut = edgeBetween(junction, east);
  const nOut = edgeBetween(junction, north);
  const sOut = edgeBetween(junction, south);

  const straight = getConn(graph, wIn.id, 0, eOut.id, 0);
  check('straight-through connector spans the box (10 m)',
    straight && Math.abs(straight.length - 10) < 0.2);
  check('straight-through connector is a straight line (no loop)',
    straight.pts.every((p) => Math.abs(p.z - straight.pts[0].z) < 0.05)
    && straight.pts.every((p, i, a) => i === 0 || p.x >= a[i - 1].x - 1e-6));

  const left = getConn(graph, wIn.id, 0, nOut.id, 0);
  check('left-turn connector curves through the intersection',
    left && left.length > 8 && left.pts.some((p) => p.x > 0.4 && p.z > 0.4));

  const right = getConn(graph, wIn.id, 0, sOut.id, 0);
  check('right-turn connector stays on the near corner (southwest quadrant)',
    right && right.pts.every((p) => p.x <= 0.01 && p.z >= -0.01));
  check('right-turn connector is a short quarter-turn (no circle)',
    right && right.length > 4 && right.length < 9
    && right.pts.every((p) => Math.hypot(p.x, p.z) > 1.5));
  check('connectors end on the far side of the box for turns',
    right && Math.abs(right.pts.at(-1).z - 5) < 0.5
    && Math.abs(left.pts.at(-1).z + 5) < 0.5);
}

// --- 2. a car driving straight through does not reverse --------------------------
{
  const { graph, edgeBetween, west, east, junction } = crossNetwork();
  const wIn = edgeBetween(west, junction);
  const eOut = edgeBetween(junction, east);
  const { arrived, trace } = drive(graph, [wIn.id, eOut.id], west.key, east.key);
  let minDx = Infinity;
  for (let i = 1; i < trace.length; i++) {
    if (trace[i].mode === 'conn' && trace[i - 1].mode === 'conn') {
      minDx = Math.min(minDx, trace[i].x - trace[i - 1].x);
    }
  }
  check('straight-through car arrives', arrived === 1);
  check('straight-through car never moves backward on the connector',
    minDx > -1e-4);
}

// --- 3. a car turning right stays on the right-hand corner ------------------------
{
  const { graph, edgeBetween, west, south, junction } = crossNetwork();
  const wIn = edgeBetween(west, junction);
  const sOut = edgeBetween(junction, south);
  const { arrived, trace } = drive(graph, [wIn.id, sOut.id], west.key, south.key);
  const sawConn = trace.some((p) => p.mode === 'conn');
  const maxX = Math.max(...trace.map((p) => p.x));
  check('right-turning car arrives at the south arm', arrived === 1);
  check('right-turning car drives the connector', sawConn);
  check('right-turning car never crosses to the far (east) half of the junction',
    maxX <= 0.01);
}

// --- 4. degree-2 collinear continuation (no intersection box) --------------------
{
  const net = createNetwork();
  commitPath(net, [{ x: -60, z: 0 }, { x: 0, z: 0 }], 'street', 0);
  commitPath(net, [{ x: 0, z: 0 }, { x: 60, z: 0 }], 'street', 0);
  const graph = buildGraph(net);
  const at = (x, z) => [...graph.nodes.values()].find((n) => n.x === x && n.z === z);
  const west = at(-60, 0), mid = at(0, 0), east = at(60, 0);
  const wIn = [...graph.edges.values()].find((e) => e.from === west.key && e.to === mid.key);
  const eOut = [...graph.edges.values()].find((e) => e.from === mid.key && e.to === east.key);
  const conn = getConn(graph, wIn.id, 0, eOut.id, 0);
  check('continuation connector at a 2-way node is effectively zero-length',
    conn && conn.length < 0.05);
  const { arrived, trace } = drive(graph, [wIn.id, eOut.id], west.key, east.key);
  const drivingTrace = trace.filter((p) => p.mode !== 'parked');
  let minDx = Infinity;
  for (let i = 1; i < drivingTrace.length; i++) minDx = Math.min(minDx, drivingTrace[i].x - drivingTrace[i - 1].x);
  check('car continues across a degree-2 node and arrives', arrived === 1);
  check('continuation never moves backward', minDx > -0.02);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll turn tests passed.');
process.exit(failures ? 1 : 0);
