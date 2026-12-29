// Node tests for district building placement (js/render/buildingLayout.js).
// Regression for known issue #2: cells annexed on some lattice offsets used
// to get zero buildings (street + empty lot) because the 14 m bbox grid fell
// out of phase with the 40 m block lattice.
// Run: node test/buildings.test.mjs

import { createDistricts, cellRect, parseCell } from '../js/core/districts.js';
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet } from '../js/core/traffic.js';
import { createDemand } from '../js/core/demand.js';
import { createGrowth, growthTick, MAX_CELLS } from '../js/core/growth.js';
import { mulberry32 } from '../js/core/math2d.js';
import { layoutDistrictBuildings, segHitsRect } from '../js/render/buildingLayout.js';
import { ROAD_TYPES, roadWidth } from '../js/data/roads.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const inCell = (b, i, j) => {
  const r = cellRect(i, j);
  return b.x >= r.minX && b.x < r.maxX && b.z >= r.minZ && b.z < r.maxZ;
};
const cellCount = (buildings, i, j) =>
  buildings.filter((b) => inCell(b, i, j)).length;

// --- 1. every owned cell of every district type gets buildings ------------------
{
  const map = {
    districtSeeds: [
      { name: 'H', type: 'housing', color: 1, cells: [[0, 0], [1, 0], [0, 1], [2, 1]] },
      { name: 'C', type: 'commercial', color: 2, cells: [[5, 0], [6, 0], [5, 1], [7, 1]] },
      { name: 'I', type: 'industrial', color: 3, cells: [[10, 0], [11, 0], [10, 1], [12, 1]] },
      { name: 'S', type: 'shopping', color: 4, cells: [[15, 0], [16, 0], [15, 1], [17, 1]] },
    ],
  };
  const reg = createDistricts(map, mulberry32(1));
  const net = createNetwork();
  buildFromLines(net, reg.lines);
  const buildings = layoutDistrictBuildings(reg, net);

  let empty = [];
  for (const d of reg.list) {
    for (const key of d.cells) {
      const { i, j } = parseCell(key);
      if (cellCount(buildings, i, j) === 0) empty.push(`${d.name}@${key}`);
    }
  }
  check('every owned cell gets at least one building', empty.length === 0 && buildings.length > 0);
  check('deterministic: same districts + net ⇒ identical layout',
    JSON.stringify(layoutDistrictBuildings(reg, net)) === JSON.stringify(buildings));

  // only owned cells are built on (an L-shaped district's bbox holes stay empty)
  check('no building lands outside an owned cell',
    buildings.every((b) => reg.list.some((d) => [...d.cells].some((key) => {
      const { i, j } = parseCell(key);
      return inCell(b, i, j);
    }))));

  // street clearance: no building footprint intersects a road ribbon
  const roadHit = buildings.some((b) => {
    for (const seg of net.segments.values()) {
      const half = roadWidth(ROAD_TYPES[seg.type]) / 2 + 0.4;
      for (let k = 0; k < seg.pts.length - 1; k++) {
        if (segHitsRect(seg.pts[k], seg.pts[k + 1], b.x, b.z, b.ex + half, b.ez + half)) return true;
      }
    }
    return false;
  });
  check('buildings keep clear of street corridors', !roadHit);

  // buildings do not overlap each other (0.8 m gap, small float tolerance)
  let overlap = false;
  for (let a = 0; a < buildings.length && !overlap; a++) {
    for (let b = a + 1; b < buildings.length; b++) {
      const A = buildings[a], B = buildings[b];
      if (Math.abs(A.x - B.x) < A.ex + B.ex + 0.8 - 1e-6
        && Math.abs(A.z - B.z) < A.ez + B.ez + 0.8 - 1e-6) { overlap = true; break; }
    }
  }
  check('buildings do not overlap each other', !overlap);
}

// --- 2. grown districts never produce empty cells (TEST_MAP + growth) ------------
{
  for (const seed of [12345, 1, 2]) {
    const ds = createDistricts(TEST_MAP, mulberry32(seed));
    const net = createMapNetwork(ds);
    let graph = buildGraph(net);
    const econ = createEconomy(0);
    const fleet = createFleet();
    const dem = createDemand(TEST_MAP, ds);
    const growth = createGrowth(ds, mulberry32(seed ^ 0x9e3779b9));
    for (let t = 0; t < 20; t++) {
      for (const d of ds.list) if (d.cells.size < MAX_CELLS) econ.arrivals.set(d.name, 200);
      const grown = growthTick(growth, dem, net, graph, fleet, econ, 2.1, {});
      if (grown.length) graph = buildGraph(net);
    }
    const buildings = layoutDistrictBuildings(ds, net);
    const empty = [];
    let cells = 0;
    for (const d of ds.list) {
      for (const key of d.cells) {
        const { i, j } = parseCell(key);
        cells++;
        if (cellCount(buildings, i, j) === 0) empty.push(`${d.name}@${key}`);
      }
    }
    check(`seed ${seed}: grown city has buildings in all ${cells} cells (no empty lots)`,
      cells > 20 && empty.length === 0);
  }
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll buildings tests passed.');
process.exit(failures ? 1 : 0);
