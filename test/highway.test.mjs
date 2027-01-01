// Node test: the jammed-highway deadlock (user bug report 2027-01-01).
// A highway car was granted a junction slot WITHOUT an exit-space check
// (prio grant), then held that slot for 99+ s in front of a full one-lane
// one-way exit — serializing its whole start arm while the highway filled
// up behind it (75 stopped cars, avg 0.6 m/s). Two fixes under test:
//   1. EVERY grant (prio included) requires exit space on the landing edge
//   2. the exit-hold release (2 s) applies to highway edges too
// Run: node test/highway.test.mjs
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// map: highway A→J, then a one-way exit J→E, plus a side street so J is
// controlled (node.out.length > 2). The exit edge will be walled off.
const net = createNetwork();
buildFromLines(net, [
  { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' },
  { a: { x: 300, z: 0 }, b: { x: 600, z: 0 }, type: 'oneway' },
  { a: { x: 300, z: 0 }, b: { x: 300, z: 300 }, type: 'street' },
]);
const graph = buildGraph(net);
const jKey = '30:0';
check('junction is controlled (3+ arms)', graph.nodes.get(jKey)?.controlled === true);
const hw = [...graph.edges.values()].find((e) => e.type === 'highway' && e.from === '0:0' && e.to === jKey);
const exit = [...graph.edges.values()].find((e) => e.type === 'oneway' && e.from === jKey);
check('setup: highway + one-way exit edges exist', !!hw && !!exit);

const fleet = createFleet();

// wall of immovable cars on the one-way exit edge (the jam)
const veh = VEHICLE_TYPES.cityCar;
const wall = [];
for (let i = 0; i < 8; i++) {
  const c = {
    id: fleet.nextId++, type: 'cityCar', veh, color: '#888',
    route: [exit.id], edgeIdx: 0, edgeId: exit.id, laneIdx: 0,
    mode: 'lane', s: 4 + i * 7, v: 0, spawnT: 0, freeFlowTime: 30,
    originNode: jKey, destNode: '60:0', crossNode: null, movFrom: null, movKey: null,
    conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
    parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1,
    x: 0, z: 0, hx: 1, hz: 0,
  };
  wall.push(c);
  fleet.cars.push(c);
}

// the highway car wants to exit onto the (full) one-way
const car = spawnCar(fleet, graph, 'cityCar', [hw.id, exit.id], 60, '0:0', '60:0');
car.destNode = '60:0';
car.s = hw.length - 30; // near the junction already
car.v = 6;

// --- 1. no grant while the exit edge is full ------------------------------------
for (let i = 0; i < 30 * 8; i++) {
  trafficStep(fleet, graph, 1 / 30, {});
  for (const c of wall) { c.v = 0; c.s = Math.min(c.s, exit.lanes[0].length - 4); }
}
check('highway car holds at the line with NO slot while the exit is full',
  !!fleet.byId.get(car.id) && !car.crossNode);
check('the queue behind is not starved by a slot holder',
  fleet.cars.filter((c) => c.crossNode).length === 0);

// --- 2. once the exit clears, the car is granted and crosses --------------------
for (const c of wall) fleet.cars.splice(fleet.cars.indexOf(c), 1);
let granted = false, crossed = false;
for (let i = 0; i < 30 * 20 && !crossed; i++) {
  trafficStep(fleet, graph, 1 / 30, {});
  if (car.crossNode) granted = true;
  if (car.edgeId === exit.id) crossed = true;
}
check('exit cleared → the highway car gets its slot', granted);
check('…and completes the crossing onto the one-way', crossed);

// --- 3. a granted car whose exit space is LOST releases its slot (2 s) ----------
{
  const net2 = createNetwork();
  buildFromLines(net2, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' },
    { a: { x: 300, z: 0 }, b: { x: 600, z: 0 }, type: 'oneway' },
    { a: { x: 300, z: 0 }, b: { x: 300, z: 300 }, type: 'street' },
  ]);
  const graph2 = buildGraph(net2);
  const fleet2 = createFleet();
  const exit2 = [...graph2.edges.values()].find((e) => e.type === 'oneway' && e.from === '30:0');
  const hw2 = [...graph2.edges.values()].find((e) => e.type === 'highway' && e.from === '0:0');
  const car2 = spawnCar(fleet2, graph2, 'cityCar', [hw2.id, exit2.id], 60, '0:0', '60:0');
  car2.destNode = '60:0';
  car2.s = hw2.length - 8; // right at the line
  car2.v = 3;
  // grant happens against the EMPTY exit; then the landing spot fills
  let held = false;
  for (let i = 0; i < 30 * 10 && !held; i++) {
    trafficStep(fleet2, graph2, 1 / 30, {});
    if (car2.crossNode) held = true;
  }
  check('setup: car granted a slot against a clear exit', held);
  const blocker = {
    id: fleet2.nextId++, type: 'cityCar', veh: VEHICLE_TYPES.cityCar, color: '#888',
    route: [exit2.id], edgeIdx: 0, edgeId: exit2.id, laneIdx: 0,
    mode: 'lane', s: 4, v: 0, spawnT: 0, freeFlowTime: 30,
    originNode: '30:0', destNode: '60:0', crossNode: null, movFrom: null, movKey: null,
    conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
    parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1,
    x: 0, z: 0, hx: 1, hz: 0,
  };
  fleet2.cars.push(blocker);
  fleet2.byId.set(blocker.id, blocker);
  // 3 s of blocked exit: the exit-hold release must fire for the highway car
  let released = false;
  for (let i = 0; i < 30 * 3; i++) {
    trafficStep(fleet2, graph2, 1 / 30, {});
    blocker.v = 0;
    if (!car2.crossNode) { released = true; break; }
  }
  check('granted highway car releases its slot when the exit space is lost', released);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nHighway deadlock tests passed.');
