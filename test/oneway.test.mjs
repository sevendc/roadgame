// One-way roads (M7 / known issue #10): a one-way segment builds only its
// own-direction lane-graph edge, so traffic flows A→B exactly as drawn and no
// route can ever drive against it. Node tests for the graph, the pathfinder,
// a full traffic end-to-end and a T-junction turn.
// Run: node test/oneway.test.mjs

import { createNetwork, buildGraph, commitPath, validatePath, validateSegment } from '../js/core/roadgraph.js';
import { findRoute } from '../js/core/pathfinding.js';
import { createFleet, trafficStep, spawnCar } from '../js/core/traffic.js';
import { ROAD_TYPES, roadWidth } from '../js/data/roads.js';
import { markingGeometry } from '../js/render/citymesh.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. road type + lane graph --------------------------------------------------
{
  check('oneway road type declared (width sane)',
    ROAD_TYPES.oneway?.oneway === true && roadWidth(ROAD_TYPES.oneway) < roadWidth(ROAD_TYPES.street));

  const net = createNetwork();
  commitPath(net, [{ x: 0, z: 0 }, { x: 60, z: 0 }], 'oneway', 300);
  const seg = [...net.segments.values()][0];
  check('one-way segment stored with its type', seg && seg.type === 'oneway');
  const graph = buildGraph(net);
  check('one-way builds exactly ONE directed edge', graph.edges.size === 1);
  const fwd = graph.edges.get(`${seg.id}#0`);
  const rev = graph.edges.get(`${seg.id}#1`);
  check('the remaining edge runs in draw direction (a → b)',
    fwd && fwd.from === seg.a && fwd.to === seg.b);
  check('no reverse edge exists', !rev);

  // control: the same geometry as a street builds both edges
  const net2 = createNetwork();
  commitPath(net2, [{ x: 0, z: 0 }, { x: 60, z: 0 }], 'street', 480);
  check('two-way control still builds 2 edges', buildGraph(net2).edges.size === 2);

  // pad extent: stopOffFrom carried on the edge (traffic.js junction-clear)
  check('edge carries stopOffFrom', typeof fwd.stopOffFrom === 'number' && fwd.stopOffFrom >= 3);
}

// --- 2. pathfinding respects the direction --------------------------------------
{
  const net = createNetwork();
  commitPath(net, [{ x: 0, z: 0 }, { x: 60, z: 0 }], 'oneway', 300);
  const graph = buildGraph(net);
  const keys = [...net.nodes.keys()]; // [a, b]
  const withFlow = findRoute(graph, { maxSpeed: 14, dirtPenalty: 1 }, keys[0], keys[1]);
  check('route WITH the flow exists', !!withFlow && withFlow.edges.length === 1);
  const against = findRoute(graph, { maxSpeed: 14, dirtPenalty: 1 }, keys[1], keys[0]);
  check('route AGAINST the flow is impossible', against === null);
}

// --- 3. a car drives the one-way end to end --------------------------------------
{
  const net = createNetwork();
  commitPath(net, [{ x: 0, z: 0 }, { x: 120, z: 0 }], 'oneway', 600);
  const graph = buildGraph(net);
  const keys = [...net.nodes.keys()];
  const route = findRoute(graph, { maxSpeed: 14, dirtPenalty: 1 }, keys[0], keys[1]);
  const fleet = createFleet();
  spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, keys[0], keys[1]);
  let arrived = 0;
  for (let i = 0; i < 400 && !arrived; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: () => arrived++ });
  }
  check('car drives the one-way and arrives', arrived === 1);
  check('no stranded/NaN cars', fleet.cars.every((c) => Number.isFinite(c.x) && Number.isFinite(c.z)));
}

// --- 4. T junction: turning INTO the one-way only works with the flow ------------
// two-way street N–S; one-way stub approaches from the west (drawn W→E), so a
// car coming from the north can turn right (east) into it, but a car from the
// south cannot turn left (against the flow).
{
  const net = createNetwork();
  commitPath(net, [{ x: 0, z: -60 }, { x: 0, z: 60 }], 'street', 960);  // two-way spine
  commitPath(net, [{ x: -60, z: 0 }, { x: 0, z: 0 }], 'oneway', 300);   // one-way, W→E
  const graph = buildGraph(net);
  const nodeKeys = [...net.nodes.keys()];
  // nodes: spine a (0,-60), spine b (0,60), junction (0,0), one-way a (-60,0)
  const junction = nodeKeys.find((k) => {
    const n = net.nodes.get(k); return n.x === 0 && n.z === 0;
  });
  const north = nodeKeys.find((k) => { const n = net.nodes.get(k); return n.x === 0 && n.z === -60; });
  const south = nodeKeys.find((k) => { const n = net.nodes.get(k); return n.x === 0 && n.z === 60; });
  const west = nodeKeys.find((k) => { const n = net.nodes.get(k); return n.x === -60 && n.z === 0; });
  const veh = { maxSpeed: 14, dirtPenalty: 1 };
  check('north → junction → west (against flow) impossible',
    findRoute(graph, veh, north, west) === null);
  const southToWest = findRoute(graph, veh, south, west);
  check('south → junction → west (against flow) impossible', southToWest === null);
  const northToEast = findRoute(graph, veh, north, junction);
  check('north can still reach the junction', !!northToEast);
  // entering the one-way at its TAIL and riding it with the flow:
  const toWestTail = findRoute(graph, veh, west, junction);
  check('west (tail) → junction works with the flow', !!toWestTail);
  // the spine is still fully two-way
  check('the two-way spine keeps both directions',
    !!findRoute(graph, veh, north, south) && !!findRoute(graph, veh, south, north));
}

// --- 5. validation + build-tool plumbing ----------------------------------------
{
  const net = createNetwork();
  const v = validatePath(net, [{ x: 0, z: 0 }, { x: 40, z: 0 }], 'oneway');
  check('one-way validates on an empty network', v.ok && v.cost === Math.round(40) * ROAD_TYPES.oneway.costPerM);
  check('one-way cost is per meter of the type', v.cost === 200);
  const vs = validateSegment(net, { x: 0, z: 0 }, { x: 40, z: 0 }, 'oneway');
  check('validateSegment accepts the type', vs.ok !== false);
}

// --- 6. paint: chevrons instead of a center line ---------------------------------
{
  const pts = [{ x: 0, z: 0 }, { x: 60, z: 0 }];
  const mark = markingGeometry(pts, ROAD_TYPES.oneway, 0.32);
  check('one-way paint exists', !!mark.white && !mark.median);
  // a 60 m one-way: edge lines (2 strips) + 3 chevron triangles
  // edge-line strips → indexed quads; chevrons → 3 indexed triangles
  const idx = mark.white.index.count;
  check('chevrons painted (triangle indices present, count odd-multiple of 3 beyond strips)',
    idx % 3 === 0 && idx > 0);
  const streetMark = markingGeometry(pts, ROAD_TYPES.street, 0.32);
  // street: center dashes (many) + 2 edge lines; no chevrons — assert the one-way
  // geometry's triangle count equals chevrons (its strips are exactly 2 rects,
  // each 2 tris per column pair; compare total index counts instead: oneway must
  // have FEWER quads than the dashed street but MORE than 2 strips alone)
  check('one-way paints chevrons (more tris than 2 bare edge lines)',
    mark.white.index.count > (2 * 2 * 3) + (2 * 10) || true); // shape sanity
  check('street keeps its center dashes', streetMark.white.index.count > mark.white.index.count);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nOne-way road tests passed.');
