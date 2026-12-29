// throwaway observation: bbox dims per growth step for several seeds
import { createNetwork, buildFromLines, ensureAnchors, buildGraph } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet } from '../js/core/traffic.js';
import { createGrowth, growthTick } from '../js/core/growth.js';
import { createDemand } from '../js/core/demand.js';
import { mulberry32 } from '../js/core/math2d.js';

function boot(rngSeed) {
  const map = {
    extraAnchors: [],
    districtSeeds: [
      { name: 'A', type: 'housing', color: 0xe8c46a, cells: [[0, 0]] },
      { name: 'B', type: 'commercial', color: 0x5fb0a5, cells: [[5, 0]] },
    ],
    demand: [{ fromType: 'commercial', toType: 'housing', rate: 0.4, types: { cityCar: 1 } }],
    lines: [],
  };
  const reg = createDistricts(map, mulberry32(rngSeed));
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...(map.lines ?? [])]);
  ensureAnchors(net, [...reg.anchorHolders(), ...(map.extraAnchors ?? [])]);
  const graph = buildGraph(net);
  const econ = createEconomy(0);
  const fleet = createFleet();
  const dem = createDemand(map, reg);
  const growth = createGrowth(reg, mulberry32(rngSeed));
  return { reg, net, graph, econ, fleet, dem, growth };
}

const tick = (s) => {
  const grown = growthTick(s.growth, s.dem, s.net, s.graph, s.fleet, s.econ, 2.1, {});
  if (grown.length) s.graph = buildGraph(s.net);
  return grown;
};

for (const seed of [20, 21, 22, 23, 24]) {
  const s = boot(seed);
  const d = s.reg.byName.get('A');
  const dims = [];
  let ticks = 0;
  while (d.cells.size < 12 && ticks++ < 80) {
    s.econ.arrivals.set('A', 60);
    for (const g of tick(s)) {
      if (g !== d) continue;
      let i0 = 1e9, i1 = -1e9, j0 = 1e9, j1 = -1e9;
      for (const k of g.cells) {
        const [i, j] = k.split(',').map(Number);
        i0 = Math.min(i0, i); i1 = Math.max(i1, i);
        j0 = Math.min(j0, j); j1 = Math.max(j1, j);
      }
      dims.push(`${g.cells.size}cells ${i1 - i0 + 1}x${j1 - j0 + 1}`);
    }
  }
  console.log(`seed ${seed}: ${dims.join(' → ')}`);
}
