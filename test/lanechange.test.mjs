// Node test: lane changes on multi-lane edges (user bug report 2027-01-01:
// "the highway has 2 lanes but cars do not change the lanes just to get by").
// Two parts under test:
//   1. an impeded car moves to a clearly freer adjacent lane and gets by
//   2. entry lane choice distributes over equal lanes (no lane-0 funnel)
// Run: node test/lanechange.test.mjs
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, chooseEntryLane } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. an impeded car changes lanes and gets past the queue --------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' },
  ]);
  const graph = buildGraph(net);
  const edge = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  check('setup: highway edge has 2 lanes', edge.lanes.length === 2);
  const fleet = createFleet();

  // wall of immovable cars in lane 0
  const veh = VEHICLE_TYPES.cityCar;
  const wall = [];
  for (let i = 0; i < 6; i++) {
    const c = {
      id: fleet.nextId++, type: 'cityCar', veh, color: '#888',
      route: [edge.id], edgeIdx: 0, edgeId: edge.id, laneIdx: 0,
      mode: 'lane', s: 100 + i * 8, v: 0, spawnT: 0, freeFlowTime: 30,
      originNode: '0:0', destNode: '30:0', crossNode: null, movFrom: null, movKey: null,
      conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
      parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1,
      x: 0, z: 0, hx: 1, hz: 0,
    };
    wall.push(c);
    fleet.cars.push(c);
  }

  // the observer: behind the wall in lane 0
  const car = spawnCar(fleet, graph, 'cityCar', [edge.id], 30, '0:0', '30:0');
  car.laneIdx = 0;
  car.s = 50;
  car.v = 10;

  let changed = false, passed = false;
  for (let i = 0; i < 30 * 30; i++) {
    trafficStep(fleet, graph, 1 / 30, {});
    for (const c of wall) { c.v = 0; c.s = Math.min(c.s, edge.lanes[0].length - 40); }
    if (car.laneIdx === 1) changed = true;
    if (changed && car.s > 160) { passed = true; break; }
  }
  check('impeded car changes to the free lane', changed);
  check('…and gets past the queue in that lane', passed);
  check('the wall never moved (still blocking lane 0)',
    wall.every((c) => c.v === 0 || c.s < edge.lanes[0].length - 39));
}

// --- 2. entry lane choice distributes over equal lanes --------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' },
  ]);
  const graph = buildGraph(net);
  const edge = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  const fleet = createFleet();
  const counts = [0, 0];
  for (let i = 0; i < 24; i++) {
    // carLen small vs the huge edge: every pick is a free-lane tie → random
    counts[chooseEntryLane(fleet, edge, 4)]++;
  }
  check('entry picks spread over both lanes of an equal edge',
    counts[0] > 4 && counts[1] > 4, JSON.stringify(counts));
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nLane change tests passed.');
