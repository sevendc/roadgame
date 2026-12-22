// Node test for curved road segments (M1.5). Run: node test/curve.test.mjs

import { arcPoints, pathLength, dist } from '../js/core/math2d.js';
import { createNetwork, addSegment, validatePath, buildGraph, commitPath } from '../js/core/roadgraph.js';
import { findRoute } from '../js/core/pathfinding.js';
import { createFleet, trafficStep, spawnCar } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const A = { x: 0, z: 0 };
const B = { x: 100, z: 0 };
// perpendicular offset of p to the right of the A→B chord
function chordOffset(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const L = Math.hypot(dx, dz);
  return ((p.x - a.x) * (-dz) + (p.z - a.z) * dx) / L;
}
function maxOffset(pts, a, b) {
  return Math.max(...pts.map((p) => chordOffset(p, a, b)));
}

// --- arc geometry --------------------------------------------------------------
{
  const pts = arcPoints(A, B, 20);
  check('arc points generated for a real bend', !!pts);
  check('arc starts and ends exactly at the chord ends',
    dist(pts[0].x, pts[0].z, A.x, A.z) < 1e-9 && dist(pts.at(-1).x, pts.at(-1).z, B.x, B.z) < 1e-9);
  check('arc bulges to the right (+ side for eastward travel)', chordOffset(pts[10], A, B) > 5);
  check('arc is longer than the chord', pathLength(pts) > 100);
  const left = arcPoints(A, B, -20);
  check('negative bend bulges left', chordOffset(left[10], A, B) < -5);

  // apex should be near the requested bulge
  check('apex reaches ~the bend amount', Math.abs(maxOffset(pts, A, B) - 20) < 2.5);

  // sampling density: consecutive points ≤ ~3 m apart
  let maxGap = 0;
  for (let i = 1; i < pts.length; i++) maxGap = Math.max(maxGap, dist(pts[i].x, pts[i].z, pts[i - 1].x, pts[i - 1].z));
  check('arc samples are dense', maxGap < 4);

  check('tiny bend → straight (null)', arcPoints(A, B, 0.2) === null);
  check('zero-length chord → null', arcPoints(A, A, 20) === null);

  // endpoints must be lattice-aligned after snapping (nodes are quantized)
  const snapped = arcPoints({ x: -60, z: -120 }, { x: 80, z: -120 }, 24);
  check('snapped endpoints stay on the grid', snapped[0].x % 10 === 0 && snapped.at(-1).x % 10 === 0);
  // the bulge is measured from the CHORD, whatever its position/angle
  check('bulge is chord-relative (not absolute z)', Math.abs(maxOffset(snapped, snapped[0], snapped.at(-1)) - 24) < 2.5);
}

// --- curved segment in the network ----------------------------------------------
{
  const net = createNetwork();
  // a curved street from (-60,-120) to (80,-120) bulging toward the map center
  const pts = arcPoints({ x: -60, z: -120 }, { x: 80, z: -120 }, 24);
  const v = validatePath(net, pts, 'street');
  check('curve validates on an empty network', v.ok && v.cost > 100 * 8);

  const ids = addSegment(net, { pts, type: 'street', costPaid: v.cost });
  check('curve committed as one segment', ids.length === 1);
  const seg = net.segments.get(ids[0]);
  check('curve stores its sampled polyline', seg.pts.length > 10);

  const graph = buildGraph(net);
  check('curve produces directed lane edges', graph.edges.size === 2);
  const from = '-6:-12', to = '8:-12';
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, from, to);
  check('route crosses the curve', !!route && route.edges.length === 1);

  const fleet = createFleet();
  spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, from, to);
  let arrived = 0;
  for (let i = 0; i < 2000 && fleet.cars.length; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrived++ });
  }
  // the car parks at the destination and is reused for the return trip (M1),
  // so it keeps making round trips — one completed arrival is enough here
  check('car drives the curve to the end', arrived >= 1);
  check('curve keeps a mid-point off the chord', Math.abs(chordOffset(pts[10], pts[0], pts.at(-1))) > 5);
}

// --- crossing: a curve crossing a straight road splits both ----------------------
{
  const net = createNetwork();
  // straight road along z=0
  addSegment(net, { pts: [{ x: 0, z: 0 }, { x: 120, z: 0 }], type: 'street', costPaid: 960 });
  // curve from (40,-80) to (80,80), bulging east — crosses z=0 mid-arc
  const pts = arcPoints({ x: 40, z: -80 }, { x: 80, z: 80 }, -30);
  const before = net.segments.size;
  const res = commitPath(net, pts, 'street', 1000);
  check('crossing curve committed', !res.error && res.ids.length >= 1 && net.segments.size > before);
  // the straight road must have been split at the crossing point
  const straight = [...net.segments.values()].filter((s) => Math.abs(s.pts[0].z) < 0.01 && Math.abs(s.pts.at(-1).z) < 0.01);
  check('straight road split by the curve', straight.length === 2);
  const graph = buildGraph(net);
  check('junction graph builds after curve crossing', graph.edges.size === 2 * net.segments.size);
}

// --- locked roads reject crossing ------------------------------------------------
{
  const net = createNetwork();
  addSegment(net, { pts: [{ x: 0, z: 0 }, { x: 120, z: 0 }], type: 'street', locked: true });
  const pts = arcPoints({ x: 40, z: -80 }, { x: 80, z: 80 }, -30);
  const before = net.segments.size;
  const res = commitPath(net, pts, 'street', 1000);
  check('curve cannot cross a locked road', !!res.error && net.segments.size === before);
}

console.log(failures === 0 ? '\nAll curve tests passed.' : `\n${failures} curve tests FAILED.`);
process.exit(failures === 0 ? 0 : 1);
