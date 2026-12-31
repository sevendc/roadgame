// Node tests for the district registry (G1, doc/growth.md §3): block
// lattice, derived rects, seed parsing and the type-template demand
// expansion. Run: node test/districts.test.mjs

import {
  BLOCK, cellKey, parseCell, cellRect, cellAt, rectFromCells, cellFits, createDistricts, MIN_SEED_DIST,
} from '../js/core/districts.js';
import { createDemand, resolveRoutes } from '../js/core/demand.js';
import { mulberry32 } from '../js/core/math2d.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. lattice primitives ---------------------------------------------------
{
  check('cellRect tiles the plane from the lattice origin', JSON.stringify(cellRect(0, 0)) === JSON.stringify({ minX: 20, minZ: 0, maxX: 60, maxZ: 40 }));
  check('cellRect negative indices', cellRect(-1, -1).minX === -20 && cellRect(-1, -1).minZ === -40);
  check('cellAt is the inverse of cellRect', cellAt(30, 10).i === 0 && cellAt(30, 10).j === 0);
  check('cellAt on lattice lines belongs to the cell starting there', cellAt(20, 0).i === 0 && cellAt(20, 0).j === 0);
  check('cellAt negative coords', cellAt(-110, -130).i === -4 && cellAt(-110, -130).j === -4);
  check('cellKey/parseCell roundtrip', parseCell(cellKey(-3, 7)).i === -3 && parseCell(cellKey(-3, 7)).j === 7);
  check('BLOCK is 40 m (4 build-cells of 10 m)', BLOCK === 40);

  // a 2x2 district of cells between its streets
  const keys = [cellKey(0, 0), cellKey(1, 0), cellKey(0, 1), cellKey(1, 1)];
  const r = rectFromCells(keys, 10);
  check('rectFromCells: 2x2 bbox grown by the street half-width',
    r.minX === 10 && r.minZ === -10 && r.maxX === 110 && r.maxZ === 90);
  check('rectFromCells: single cell', JSON.stringify(rectFromCells([cellKey(2, 3)])) === JSON.stringify({ minX: 90, minZ: 110, maxX: 150, maxZ: 170 }));
  check('rectFromCells: L-shape bbox', (() => {
    const r = rectFromCells([cellKey(0, 0), cellKey(1, 0), cellKey(0, 1)]);
    return r.minX === 10 && r.minZ === -10 && r.maxX === 110 && r.maxZ === 90;
  })());
  check('rectFromCells: empty set is null', rectFromCells([]) === null);
}

// --- 2. the test map's registry (random one-block placement) ------------------
{
  const reg = createDistricts(TEST_MAP); // fixed default rng → deterministic layout
  check('four districts registered', reg.list.length === 4);
  check('registry exposes names', ['Housing North', 'Housing South', 'Commercial', 'Industrial'].every((n) => reg.byName.has(n)));
  check('district types declared by seeds', reg.byName.get('Housing North').type === 'housing'
    && reg.byName.get('Commercial').type === 'commercial'
    && reg.byName.get('Industrial').type === 'industrial');

  // every district starts as ONE block cell (G2 map rework)…
  check('every seed district starts as a single block cell', reg.list.every((d) => d.cells.size === 1));
  // …drawn from the buildable candidates, kept well apart: seed cell centres
  // stay MIN_SEED_DIST lattice cells apart (euclidean), so the street rings
  // never come closer than (MIN_SEED_DIST − 2)·40 m and never touch corners
  const cells = reg.list.map((d) => [...d.cells][0].split(',').map(Number));
  let tooClose = 0;
  for (let a = 0; a < cells.length; a++) {
    for (let b = a + 1; b < cells.length; b++) {
      if (Math.hypot(cells[a][0] - cells[b][0], cells[a][1] - cells[b][1]) < MIN_SEED_DIST) tooClose++;
    }
  }
  check(`starting cells are ≥ ${MIN_SEED_DIST} cells apart (${MIN_SEED_DIST * 40} m centres)`, tooClose === 0);
  check('starting cells sit on buildable land', cells.every(([i, j]) => cellFits(i, j)));

  // derived rects: single-cell bbox + 10 m street half-width on every side
  check('rects derive from the single cell', reg.list.every((d) => {
    const [i, j] = [...d.cells][0].split(',').map(Number);
    const r = cellRect(i, j);
    return d.rect.minX === r.minX - 10 && d.rect.minZ === r.minZ - 10
      && d.rect.maxX === r.maxX + 10 && d.rect.maxZ === r.maxZ + 10;
  }));

  // stub streets: a ring of 4 lines around the cell (no sharing — the
  // placement keeps districts apart), all locked
  check('each district contributes a 4-line stub ring', reg.lines.length === 16
    && reg.lines.every((l) => l.type === 'street' && l.locked));
  const d0 = reg.list[0];
  const [i0, j0] = [...d0.cells][0].split(',').map(Number);
  const r0 = cellRect(i0, j0);
  const own = reg.lines.filter((l) => {
    if (l.a.x === l.b.x && (l.a.x === r0.minX || l.a.x === r0.maxX)) {
      return Math.min(l.a.z, l.b.z) < r0.maxZ && Math.max(l.a.z, l.b.z) > r0.minZ;
    }
    if (l.a.z === l.b.z && (l.a.z === r0.minZ || l.a.z === r0.maxZ)) {
      return Math.min(l.a.x, l.b.x) < r0.maxX && Math.max(l.a.x, l.b.x) > r0.minX;
    }
    return false;
  });
  check('the ring spans the cell ± 10 m', own.length === 4 && own.every((l) => {
    const len = Math.hypot(l.b.x - l.a.x, l.b.z - l.a.z);
    return len === 60; // cell 40 + 2×10 overhang
  }));

  // derived anchors: on the outer west/east ring streets, at row centres
  check('anchors derive from the cells (west + east outer street)',
    reg.list.every((d) => {
      const [i, j] = [...d.cells][0].split(',').map(Number);
      const r = cellRect(i, j);
      return d.anchors.length === 2
        && d.anchors.some((a) => a.x === r.minX) && d.anchors.some((a) => a.x === r.maxX)
        && d.anchors.every((a) => a.z === 40 * j + 20);
    }));

  check('rects() lists every district rect', reg.rects().length === 4);
  check('anchorHolders keep the ensureAnchors shape', reg.anchorHolders().every((h) => h.name && Array.isArray(h.anchors) && h.anchors.length > 0));

  // growth meter: need = 15 + 8·cells (growth.md §4), meter starts empty
  check('growth need for a one-block seed', reg.list.every((d) => d.growth.need === 23));
  check('growth meters start at zero', reg.list.every((d) => d.growth.meter === 0));

  // buildability invariant: every anchor must sit OUTSIDE the 16 m no-build
  // band the buildtools derive from the rect, so player roads can always
  // connect to the district (16 m inset — see buildtools.validateAll)
  let anchorBlocked = 0;
  for (const d of reg.list) {
    const r = d.rect;
    for (const a of d.anchors) {
      if (a.x > r.minX + 16 && a.x < r.maxX - 16 && a.z > r.minZ + 16 && a.z < r.maxZ - 16) anchorBlocked++;
    }
  }
  check('every anchor is connectable (outside the no-build band)', anchorBlocked === 0);

  // no two derived rects may overlap (zone patches / flat zones stay disjoint)
  let overlaps = 0;
  for (let a = 0; a < reg.list.length; a++) {
    for (let b = a + 1; b < reg.list.length; b++) {
      const ra = reg.list[a].rect, rb = reg.list[b].rect;
      if (ra.minX < rb.maxX && rb.minX < ra.maxX && ra.minZ < rb.maxZ && rb.minZ < ra.maxZ) overlaps++;
    }
  }
  check('derived district rects do not overlap', overlaps === 0);

  // placement is deterministic for a given rng — and varies across seeds
  const layout = (s) => createDistricts(TEST_MAP, mulberry32(s)).list.map((d) => [...d.cells][0]).join(' ');
  check('same rng seed ⇒ same layout', layout(1) === layout(1));
  check('different rng seed ⇒ (almost surely) different layout', layout(1) !== layout(2));

  // explicit cells are still honoured (tests / future scripted maps)
  const fixed = createDistricts({
    districtSeeds: [{ name: 'X', type: 'housing', color: 1, cells: [[2, 3]] }],
  });
  check('explicit cells bypass placement', [...fixed.list[0].cells][0] === '2,3'
    && fixed.list[0].anchors.length === 2);
}

// --- 2b. cellFits: buildable-land filter --------------------------------------
{
  // a normal in-band cell fits…
  check('in-band cell fits', cellFits(-2, 0) === true);
  // …cells in the river channel do not (the river meanders around x ≈ −210)
  check('river cell rejected', cellFits(-5, 0) === false);
  // cells overlapping the interstate corridor (x = 260) do not
  check('highway corridor cell rejected', cellFits(5, 0) === false);
}

// --- 3. type-template demand expansion --------------------------------------
{
  const reg = [
    { name: 'House A', type: 'housing' },
    { name: 'House B', type: 'housing' },
    { name: 'Shop', type: 'commercial' },
    { name: 'Plant', type: 'industrial' },
  ];
  const portals = new Set(['HWN']);

  // per-source rate split among resolved targets
  const r1 = resolveRoutes([
    { from: 'HWN', toType: 'housing', rate: 0.02, types: { cityCar: 1 } },
  ], reg, portals);
  check('portal template splits rate among target districts',
    r1.length === 2 && r1.every((r) => r.rate === 0.01) && r1.every((r) => r.from === 'HWN'));

  const r2 = resolveRoutes([
    { fromType: 'housing', toType: 'commercial', rate: 0.09, types: { cityCar: 1 } },
  ], reg, portals);
  check('district template: every district of the type emits the rate',
    r2.length === 2 && r2.every((r) => r.rate === 0.09)
    && r2.some((r) => r.from === 'House A') && r2.some((r) => r.from === 'House B')
    && r2.every((r) => r.to === 'Shop'));

  // self loops pair each district with itself
  const r3 = resolveRoutes([
    { fromType: 'housing', self: true, rate: 0.05, types: { cityCar: 1 } },
  ], reg, portals);
  check('self template makes one self-loop per district',
    r3.length === 2 && r3.every((r) => r.rate === 0.05)
    && r3.some((r) => r.from === 'House A' && r.to === 'House A')
    && r3.some((r) => r.from === 'House B' && r.to === 'House B'));

  // concrete portal targets pass through; toType resolves to 'highway'
  const r4 = resolveRoutes([
    { fromType: 'housing', to: 'HWN', rate: 0.02, types: { cityCar: 1 } },
  ], reg, portals);
  check('leaving-town template resolves to the concrete portal',
    r4.length === 2 && r4.every((r) => r.to === 'HWN' && r.rate === 0.02 && r.toType === 'highway'));

  // district targets resolve to the district's type
  const r5 = resolveRoutes([
    { from: 'HWN', toType: 'industrial', rate: 0.01, types: { cityCar: 1 } },
  ], reg, portals);
  check('visitor route toType is the target district type', r5.length === 1 && r5[0].toType === 'industrial');

  // non-self same-type templates exclude the source itself
  const r6 = resolveRoutes([
    { fromType: 'housing', toType: 'housing', rate: 0.04, types: { cityCar: 1 } },
  ], reg, portals);
  check('same-type template skips self (self:true is for that)',
    r6.length === 2 && r6.every((r) => r.from !== r.to));

  // templates for types with no districts expand to nothing
  check('unmatched type template expands to nothing', resolveRoutes([
    { fromType: 'shopping', toType: 'housing', rate: 0.1, types: { cityCar: 1 } },
  ], reg, portals).length === 0);
}

// --- 4. the real map's demand resolves against its registry ------------------
{
  const reg = createDistricts(TEST_MAP);
  const dem = createDemand(TEST_MAP, reg);
  const portalNames = dem.portals;

  check('all resolved routes reference registered names', dem.routes.every((r) =>
    (portalNames.has(r.from) || reg.byName.has(r.from))
    && (portalNames.has(r.to) || reg.byName.has(r.to))));

  // portal spawn totals (the only source of NEW cars) are preserved exactly
  const portalOut = (name) => dem.routes.filter((r) => r.from === name)
    .reduce((s, r) => s + r.rate, 0);
  check('Highway North outgoing spawn rate unchanged (0.125)', Math.abs(portalOut('Highway North') - 0.125) < 1e-9);
  check('Highway South outgoing spawn rate unchanged (0.11)', Math.abs(portalOut('Highway South') - 0.11) < 1e-9);

  // both housing districts are served by both portals (type share)
  const hnVisitors = dem.routes.filter((r) => r.from === 'Highway North' && r.to === 'Housing North').reduce((s, r) => s + r.rate, 0);
  check('each housing district gets a share of portal visitor demand', Math.abs(hnVisitors - 0.01) < 1e-9);

  // every district still has ambient + outbound resident options
  for (const d of reg.list) {
    const out = dem.routes.filter((r) => r.from === d.name);
    check(`${d.name} has resident trip options`, out.length >= 2 && out.some((r) => r.from === r.to));
  }

  // every route carries a bubble-able toType; portal targets are 'highway'
  check('routes carry toType for icons', dem.routes.every((r) =>
    r.toType === 'highway' ? portalNames.has(r.to) : r.toType === reg.byName.get(r.to)?.type));

  // waiting demand keeps working: unconnected destinations queue with types
  check('district names listed for seedResidents', dem.districtNames.length === 4
    && dem.districtNames.includes('Commercial'));
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll district tests passed.');
process.exit(failures ? 1 : 0);
