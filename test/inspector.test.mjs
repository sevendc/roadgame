// Node tests for the car inspector's pure parts (doc/inspector.md I1+I2):
// plateFor derives a stable plate from (car.id, seed), and routePts walks a
// car's REMAINING route as a polyline from its own arc position to the
// destination node. Run: node test/inspector.test.mjs

import { plateFor } from '../js/data/vehicles.js';
import { routePts, ROUTE_SAMPLE_STEP } from '../js/render/routepath.js';
import { ROUTE_LIFT } from '../js/render/routemesh.js';
import { roadSurfaceY } from '../js/render/citymesh.js';
import { ROAD_TYPES, roadWidth } from '../js/data/roads.js';
import { height } from '../js/core/terrain.js';
import { createNetwork, buildFromLines, ensureAnchors, buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createFleet, spawnCar } from '../js/core/traffic.js';
import { findRoute } from '../js/core/pathfinding.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. plates ------------------------------------------------------------------
{
  const a = plateFor(12345, 7);
  const b = plateFor(12345, 7);
  check('same id+seed ⇒ same plate', a === b);
  check('format is RG <4 digits>·<2 letters>', /^RG \d{4}·[A-Z]{2}$/.test(a));
  check('≤ 10 characters (panel size)', a.length <= 10);
  check('no I/O/Q in the letters', !/[IOQ]/.test(a));
  check('digits stay in a 4-digit range', Number(a.slice(3, 7)) >= 1000 && Number(a.slice(3, 7)) <= 9999);
  const set = new Set();
  for (let id = 1; id <= 3000; id++) set.add(plateFor(id, 7));
  check('ids get distinct plates (3000 ids)', set.size > 2900);
  check('seed changes the plate', plateFor(12345, 7) !== plateFor(12345, 8));
  // the savegame round-trips car.id as a plain number — the plate must survive it
  const roundTrip = JSON.parse(JSON.stringify({ id: 12345 }));
  check('plate survives a JSON round-trip of the id', plateFor(roundTrip.id, 7) === a);
}

// --- 2. route walk --------------------------------------------------------------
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
// the player's connector between the two rings (their anchors face each other)
addSegment(net, { pts: [{ x: 60, z: 20 }, { x: 140, z: 20 }], type: 'street', costPaid: 0 });
const graph = buildGraph(net);
const fleet = createFleet();

{
  const aKeys = net.anchors.get('A');
  const bKeys = net.anchors.get('B');
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, aKeys[0], bKeys[0]);
  check('test setup: a route exists A → B', !!route && route.edges.length > 0);
  const car = spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, aKeys[0], bKeys[0]);
  check('test setup: car spawned', !!car);
  car.s = 5; // mid-edge on the first edge

  const pts = routePts(graph, car);
  check('walking route produces points', !!pts && pts.length > 3);
  const start = pts[0];
  const edge = graph.edges.get(car.route[0]);
  const lane = edge.lanes[car.laneIdx];
  // starts ON the car's current lane (within a sample step of its arc position)
  const firstLane = lane.pts;
  const nearLane = firstLane.some((p) => Math.hypot(p.x - start.x, p.z - start.z) < 0.5)
    || Math.hypot(firstLane[0].x - start.x, firstLane[0].z - start.z) < 12;
  check('starts on the car\'s current lane', nearLane);
  // ends at the destination node of the last edge
  const lastEdge = graph.edges.get(car.route[car.route.length - 1]);
  const destNode = graph.nodes.get(lastEdge.to);
  const end = pts[pts.length - 1];
  check('ends at the destination node', Math.hypot(end.x - destNode.x, end.z - destNode.z) < 12);
  // monotone-ish: covers every remaining edge (each edge contributes its lane pts)
  check('remaining edges all contribute points', pts.length >= car.route.length - car.edgeIdx);
  // yAt sampler is applied
  const marked = routePts(graph, car, () => 42);
  check('injected y sampler is used', marked.every((p) => p.y === 42));
  // y defaults to 0 without a sampler
  check('no sampler ⇒ y = 0', pts.every((p) => p.y === 0));

  // straight graph edges are 2-point polylines; the route walk samples them
  // densely every ROUTE_SAMPLE_STEP so the overlay follows the terrain instead
  // of drawing a straight 3D chord that dives under hills
  let maxGap = 0;
  for (let i = 1; i < pts.length; i++) {
    maxGap = Math.max(maxGap, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  check('route is densely sampled along straight lanes',
    pts.length > 10 && maxGap <= ROUTE_SAMPLE_STEP + 3);
  // the sampler receives the road centerline (lane offset removed) + the edge,
  // so the renderer can evaluate the exact ribbon surface height
  const calls = [];
  routePts(graph, car, (x, z, tx, tz, edge, cx, cz) => {
    calls.push({ x, z, edge, cx, cz });
    return 0;
  });
  const lateral = calls.map((c) => Math.hypot(c.x - c.cx, c.z - c.cz));
  const streetLaneOffset = Math.abs(lateral[0]);
  check('y sampler gets the edge and a centerline point',
    calls.length > 10 && calls.every((c) => c.edge && c.edge.type === 'street')
      && streetLaneOffset > 0.5 && streetLaneOffset < 5);
  check('lane points sit on the right of the centerline at the lane offset',
    lateral.every((d) => Math.abs(d - streetLaneOffset) < 0.75));

  // parked cars have no route to draw
  car.mode = 'parked';
  check('parked car ⇒ no route points', routePts(graph, car) === null);
  car.mode = 'lane';

  // a route whose edge vanished mid-drive yields no points (repairFleet's
  // problem domain, the overlay must not crash)
  const ghost = { ...car, route: ['nope#0', ...car.route], edgeIdx: 0 };
  check('unknown edge in route ⇒ null (no crash)', routePts(graph, ghost) === null);
}

// --- 3. route overlay stays above the terrain over a long straight edge ------
{
  const net2 = createNetwork();
  addSegment(net2, { pts: [{ x: -160, z: 20 }, { x: 60, z: 20 }], type: 'street', costPaid: 0 });
  const g2 = buildGraph(net2);
  const edge = [...g2.edges.values()].find((e) => e.dir === 0) ?? [...g2.edges.values()][0];
  const fleet2 = createFleet();
  const car2 = spawnCar(fleet2, g2, 'cityCar', [edge.id], 10, edge.from, edge.to);
  check('test setup: car on the long straight edge', !!car2);
  const pts2 = routePts(g2, car2, (px, pz, tx, tz, e, cx, cz) => {
    const def = ROAD_TYPES[e.type];
    return roadSurfaceY(cx, cz, -tz, tx, def ? roadWidth(def) / 2 : 7);
  });
  check('a 220 m straight edge produces dense route samples', pts2.length > 20);
  // interpolate the route line between samples and check it never goes below
  // the terrain surface (before the fix, 2-point straight edges dove under hills)
  let minClear = Infinity;
  for (let i = 0; i < pts2.length - 1; i++) {
    for (const f of [0, 0.25, 0.5, 0.75]) {
      const x = pts2[i].x + (pts2[i + 1].x - pts2[i].x) * f;
      const z = pts2[i].z + (pts2[i + 1].z - pts2[i].z) * f;
      const y = pts2[i].y + (pts2[i + 1].y - pts2[i].y) * f + ROUTE_LIFT;
      minClear = Math.min(minClear, y - height(x, z));
    }
  }
  check('route overlay stays above the terrain everywhere (no clipping)', minClear > 0.30);
  console.log(`    (min clearance above terrain: ${minClear.toFixed(2)} m, samples: ${pts2.length})`);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll inspector tests passed.');
process.exit(failures ? 1 : 0);
