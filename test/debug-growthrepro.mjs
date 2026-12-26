// Ad-hoc: reproduce the growth street anomalies in Node (deterministic).
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { buildGraph } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet } from '../js/core/traffic.js';
import { createGrowth, growthTick } from '../js/core/growth.js';
import { createDemand } from '../js/core/demand.js';
import { mulberry32 } from '../js/core/math2d.js';

const reg = createDistricts(TEST_MAP, mulberry32(12345));
const net = createMapNetwork(reg);
let graph = buildGraph(net);
const econ = createEconomy(0);
const fleet = createFleet();
const dem = createDemand(TEST_MAP, reg);
const growth = createGrowth(reg, mulberry32(12345 ^ 0x9e3779b9));

const dump = (label) => {
  console.log(`\n--- ${label} ---`);
  console.log('cells:', reg.list.map((d) => `${d.name.split(' ')[0]}:[${[...d.cells].join(' ')}]`).join(' | '));
  for (const s of net.segments.values()) {
    const len = Math.hypot(s.pts.at(-1).x - s.pts[0].x, s.pts.at(-1).z - s.pts[0].z);
    if (len > 75) console.log(`  LONG id=${s.id} len=${Math.round(len)} (${s.pts[0].x},${s.pts[0].z})→(${s.pts.at(-1).x},${s.pts.at(-1).z})`);
  }
};

dump('boot');
for (const d of reg.list) d.growth.meter = d.growth.need;
for (const n of ['Housing North', 'Housing South', 'Commercial', 'Industrial']) econ.arrivals.set(n, 999);
const grown = growthTick(growth, dem, net, graph, fleet, econ, 2.1, {});
graph = buildGraph(net);
console.log('\ngrown:', grown.map((d) => d.name).join(', '));
dump('after 1 tick');

for (let t = 0; t < 3; t++) {
  for (const d of reg.list) d.growth.meter = d.growth.need;
  for (const n of ['Housing North', 'Housing South', 'Commercial', 'Industrial']) econ.arrivals.set(n, 999);
  growthTick(growth, dem, net, graph, fleet, econ, 2.1, {});
  graph = buildGraph(net);
  dump(`after tick ${t + 2}`);
}
