// Ad-hoc deadlock repro (not part of any suite): a street is walled off by
// stopped cars; a car queued at the junction must re-route around it via
// replanStuck (called from inside trafficStep) and still reach its destination.
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

const net = createNetwork();
buildFromLines(net, [
  { a: { x: -300, z: 0 }, b: { x: 0, z: 0 }, type: 'street' },      // approach
  { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },      // jammed direct
  { a: { x: 0, z: 0 }, b: { x: 0, z: 600 }, type: 'street' },      // long ring (~9x)
  { a: { x: 0, z: 600 }, b: { x: 900, z: 600 }, type: 'street' },
  { a: { x: 900, z: 600 }, b: { x: 300, z: 600 }, type: 'street' },
  { a: { x: 300, z: 600 }, b: { x: 300, z: 0 }, type: 'street' },
]);
const graph = buildGraph(net);
const direct = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
const approach = [...graph.edges.values()].find((e) => e.from === '-30:0' && e.to === '0:0');

const fleet = createFleet();

// wall of dead cars on the direct street (a full queue, nobody moves)
const veh = VEHICLE_TYPES.cityCar;
const wall = [];
for (let i = 0; i < 8; i++) {
  const c = {
    id: fleet.nextId++, type: 'cityCar', veh, color: '#888',
    route: [direct.id], edgeIdx: 0, edgeId: direct.id, laneIdx: 0,
    mode: 'lane', s: 4 + i * 7, v: 0, spawnT: 0, freeFlowTime: 30,
    originNode: '0:0', destNode: '30:0', crossNode: null, movFrom: null, movKey: null,
    conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
    parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1,
    x: 0, z: 0, hx: 1, hz: 0,
  };
  wall.push(c);
  fleet.cars.push(c);
}

// the observer wants to drive through the jam; it must go around instead
const car = spawnCar(fleet, graph, 'cityCar', [approach.id, direct.id], 60, '-30:0', '30:0');

let replanned = false;
let arrived = false;
let replanT = -1;
for (let i = 0; i < 30 * 240 && fleet.cars.includes(car); i++) {
  trafficStep(fleet, graph, 1 / 30, { onArrive: (c) => { if (c === car) arrived = true; } });
  for (const c of wall) { c.v = 0; c.s = Math.min(c.s, direct.lanes[0].length - 4); } // immovable jam
  if (!replanned && car.route[1] !== direct.id) { replanned = true; replanT = i / 30; }
  if (car.route[1] !== direct.id) replanned = true;
  if (i % 150 === 0) {
    console.log(`t=${(i / 30).toFixed(0)}s edge=${car.edgeId === approach.id ? 'appr' : car.edgeId} idx=${car.edgeIdx} s=${car.s.toFixed(1)} v=${car.v.toFixed(2)} lineWait=${(car.lineWaitT ?? 0).toFixed(1)} stuckT=${(car.stuckT ?? 0).toFixed(1)} cross=${!!car.crossNode} route1=${car.route[1]}`);
  }
}

console.log(`replanned around the jam at t=${replanT.toFixed(0)}s: ${replanned}`);
console.log(`arrived via the detour:   ${arrived}`);
console.log(`fleet size at end:        ${fleet.cars.length} (8 wall cars + arrivals)`);
if (!replanned || !arrived) { console.error('FAIL'); process.exit(1); }
console.log('deadlock dissolved — car rerouted and completed its trip');
