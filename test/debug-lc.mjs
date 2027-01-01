// ad-hoc: trace the lane-change decision in the wall scenario
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, findLeader } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

const net = createNetwork();
buildFromLines(net, [{ a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' }]);
const graph = buildGraph(net);
const edge = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
const fleet = createFleet();
const veh = VEHICLE_TYPES.cityCar;
const wall = [];
for (let i = 0; i < 6; i++) {
  const c = { id: fleet.nextId++, type: 'cityCar', veh, color: '#888', route: [edge.id], edgeIdx: 0, edgeId: edge.id, laneIdx: 0, mode: 'lane', s: 100 + i * 8, v: 0, spawnT: 0, freeFlowTime: 30, originNode: '0:0', destNode: '30:0', crossNode: null, movFrom: null, movKey: null, conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null, parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1, x: 0, z: 0, hx: 1, hz: 0 };
  wall.push(c); fleet.cars.push(c);
}
const car = spawnCar(fleet, graph, 'cityCar', [edge.id], 30, '0:0', '30:0');
car.laneIdx = 0; car.s = 50; car.v = 10;
for (let i = 0; i < 30 * 20; i++) {
  trafficStep(fleet, graph, 1 / 30, {});
  for (const c of wall) { c.v = 0; c.s = Math.min(c.s, edge.lanes[0].length - 40); }
  if (i % 30 === 0 || car.laneIdx === 1) {
    const lead = findLeader(fleet, car, graph);
    console.log(`t=${(i / 30).toFixed(0)} lane=${car.laneIdx} s=${car.s.toFixed(1)} v=${car.v.toFixed(2)} gap=${lead.gap === Infinity ? 'inf' : lead.gap.toFixed(1)} wall0s=${wall[0].s.toFixed(1)} wall0v=${wall[0].v.toFixed(2)}`);
  }
  if (car.laneIdx === 1) { console.log('CHANGED at step', i); break; }
}
