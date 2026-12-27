// Node tests for the car inspector's pure parts (doc/inspector.md I1+I2):
// plateFor derives a stable plate from (car.id, seed), and routePts walks a
// car's REMAINING route as a polyline from its own arc position to the
// destination node. Run: node test/inspector.test.mjs

import { plateFor } from '../js/data/vehicles.js';
import { routePts } from '../js/render/routepath.js';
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

  // parked cars have no route to draw
  car.mode = 'parked';
  check('parked car ⇒ no route points', routePts(graph, car) === null);
  car.mode = 'lane';

  // a route whose edge vanished mid-drive yields no points (repairFleet's
  // problem domain, the overlay must not crash)
  const ghost = { ...car, route: ['nope#0', ...car.route], edgeIdx: 0 };
  check('unknown edge in route ⇒ null (no crash)', routePts(graph, ghost) === null);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll inspector tests passed.');
process.exit(failures ? 1 : 0);
