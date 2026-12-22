// Temporary diagnostic: catch overlapping cars in lane 43#0 and trace the rear car.
import { createMapNetwork } from '../js/data/maps/testmap.js';
import { buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep } from '../js/core/traffic.js';
import { createDemand, demandTick } from '../js/core/demand.js';

const net = createMapNetwork();
addSegment(net, { pts: [{ x: -40, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 640 });
addSegment(net, { pts: [{ x: 30, z: 90 }, { x: 30, z: 20 }], type: 'street', costPaid: 640 });
addSegment(net, { pts: [{ x: -30, z: 90 }, { x: -40, z: 60 }], type: 'street', costPaid: 0 });
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand({
  demand: [
    { from: 'Housing', to: 'Commercial', rate: 0.45, types: { cityCar: 1 } },
    { from: 'Commercial', to: 'Housing', rate: 0.45, types: { cityCar: 1 } },
  ],
});
const dt = 1 / 30;

let worst = 0, worstInfo = '', traced = false;
for (let i = 0; i < 240 * 30; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, {});
  for (const [, e] of graph.edges) {
    for (const lane of e.lanes) {
      for (let k = 1; k < lane.cars.length; k++) {
        const a = lane.cars[k - 1], b = lane.cars[k]; // a behind, b ahead
        const pen = a.s - (b.s - b.veh.length); // >0 = a's front inside b's body
        if (pen > worst) {
          worst = pen;
          worstInfo = `t=${fleet.simT.toFixed(0)} edge=${e.id} front ${b.id} s=${b.s.toFixed(1)} v=${b.v.toFixed(1)} | rear ${a.id} s=${a.s.toFixed(1)} v=${a.v.toFixed(1)}`;
        }
      }
    }
  }
  if (worst > 3 && !traced) {
    traced = true;
    const pair = [];
    for (const [, e] of graph.edges) {
      for (const lane of e.lanes) {
        for (let k = 1; k < lane.cars.length; k++) {
          const a = lane.cars[k - 1], b = lane.cars[k];
          if (a.s - (b.s - b.veh.length) > 3) pair.push(a.id, b.id);
        }
      }
    }
    console.log('--- tracing pair', pair.join(','), 'from t=' + fleet.simT.toFixed(1) + ' ---');
    for (let j = 0; j < 40; j++) {
      trafficStep(fleet, graph, dt, {});
      const parts = [];
      for (const c of fleet.cars) {
        if (pair.includes(c.id)) {
          parts.push(`car${c.id}[${c.mode}] edge=${c.edgeId} lane=${c.laneIdx} s=${c.s.toFixed(2)} v=${c.v.toFixed(2)} cross=${!!c.crossNode} mov=${c.movKey ?? '-'} routeIdx=${c.edgeIdx}/${c.route.length} route=${c.route.join(',')}`);
        }
      }
      console.log(' t=' + fleet.simT.toFixed(2), parts.join('  ||  '));
    }
    process.exit(0);
  }
}
console.log('worst penetration over 240 sim-s:', worst.toFixed(2), 'm');
console.log(worstInfo);
