// Diagnostic: find permanently-stopped cars and explain why they're stuck.
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, repairFleet } from '../js/core/traffic.js';
import { createDemand, demandTick } from '../js/core/demand.js';

const net = createMapNetwork();
addSegment(net, { pts: [{ x: -40, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 640 });
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand(TEST_MAP);
const dt = 1 / 30;

for (let i = 0; i < 700 * 30; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, {});
  if (i === 300 * 30) {
    addSegment(net, { pts: [{ x: 30, z: 90 }, { x: 30, z: 20 }], type: 'street', costPaid: 640 });
    addSegment(net, { pts: [{ x: 30, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 80 });
    addSegment(net, { pts: [{ x: -30, z: 90 }, { x: -40, z: 60 }], type: 'street', costPaid: 200 });
    graph = buildGraph(net);
    repairFleet(fleet, graph);
  }
}
// snapshot: stopped cars grouped by (edge, position bucket)
const stopped = fleet.cars.filter((c) => c.v < 0.2);
console.log('fleet', fleet.cars.length, 'stopped', stopped.length);
const groups = new Map();
for (const c of stopped) {
  const k = `${c.edgeId}|${c.mode}`;
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(c);
}
for (const [k, cars] of groups) {
  console.log(`\n${k}: ${cars.length} stopped cars`);
  const c0 = cars[0];
  const edge = graph.edges.get(c0.edgeId);
  const lane = edge?.lanes[c0.laneIdx];
  console.log(`  sample: s=${c0.s.toFixed(1)} of laneLen=${lane?.length.toFixed(1)} routeIdx=${c0.edgeIdx}/${c0.route.length} route=${c0.route.join(',')}`);
  console.log(`  s positions: [${cars.slice(0, 8).map((c) => c.s.toFixed(1)).join(', ')}]`);
  if (edge) {
    const node = graph.nodes.get(edge.to);
    console.log(`  next node ${edge.to} controlled=${node?.controlled} crossing=${node ? [...node.crossing.values()].join(';') : '-'}`);
    // who is crossing, where are they?
    if (node) {
      for (const [cid, mov] of node.crossing) {
        const cc = fleet.byId.get(cid);
        if (cc) console.log(`    crossing car${cid} mov=${mov} mode=${cc.mode} edge=${cc.edgeId} s=${cc.s.toFixed(1)} v=${cc.v.toFixed(2)}`);
        else console.log(`    crossing car${cid} GONE!`);
      }
    }
  }
}
