// Stress test: 20 sim-minutes, measure throughput, jam behavior, perf, stability.
import { createMapNetwork } from '../js/data/maps/testmap.js';
import { buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, repairFleet } from '../js/core/traffic.js';
import { createDemand, demandTick } from '../js/core/demand.js';
import { createEconomy, onTrip, incomePerMin, avgTripTime } from '../js/core/economy.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';

const net = createMapNetwork();
// a player connects the districts over the first minute:
addSegment(net, { pts: [{ x: -40, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 640 });
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand(TEST_MAP);
const econ = createEconomy(TEST_MAP.budget);
const dt = 1 / 30;

let trips = 0;
const t0 = Date.now();
const N = 1200 * 30; // 1200 sim-seconds
const samples = [];
for (let i = 0; i < N; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, { onArrive: (c) => { trips++; onTrip(econ, c, fleet.simT); } });
  if (i % (120 * 30) === 0) {
    let moving = 0;
    for (const c of fleet.cars) if (c.v > 1) moving++;
    samples.push(`t=${(i / 30).toFixed(0).padStart(4)}s fleet=${String(fleet.cars.length).padStart(3)} moving=${String(moving).padStart(3)} trips=${trips} wait=${dem.waitingCount}`);
  }
  // player builds more roads at t=300
  if (i === 300 * 30) {
    addSegment(net, { pts: [{ x: 30, z: 90 }, { x: 30, z: 20 }], type: 'street', costPaid: 640 });
    addSegment(net, { pts: [{ x: 30, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 80 });
    addSegment(net, { pts: [{ x: -30, z: 90 }, { x: -40, z: 60 }], type: 'street', costPaid: 200 });
    graph = buildGraph(net);
    repairFleet(fleet, graph);
  }
}
const wall = Date.now() - t0;
let nan = 0, vSum = 0;
for (const c of fleet.cars) {
  if (!Number.isFinite(c.x) || !Number.isFinite(c.v) || c.v < 0) nan++;
  vSum += c.v;
}
console.log(samples.join('\n'));
console.log(`\nwall=${wall}ms for ${N} steps (${(N / (wall / 1000)).toFixed(0)} steps/s, need 30)`);
console.log(`fleet=${fleet.cars.length} trips=${trips} earned=$${econ.earned} income=$${incomePerMin(econ)}/min avgTrip=${avgTripTime(econ).toFixed(0)}s nan=${nan}`);
console.log(`avg speed of active cars: ${(vSum / Math.max(1, fleet.cars.length)).toFixed(1)} m/s`);
