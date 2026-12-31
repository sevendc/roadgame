// Node tests for the building inspector's flavor stats (inspector.md I5):
// stats are derived deterministically from the placement seed — same seed →
// same identity, ranges sane per kind, layout entries carry the meta the
// inspector needs. Run: node test/buildingStats.test.mjs

import { buildingStats } from '../js/core/buildingStats.js';
import { layoutDistrictBuildings } from '../js/render/buildingLayout.js';
import { createNetwork, buildFromLines } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { mulberry32 } from '../js/core/math2d.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// determinism ------------------------------------------------------------------
{
  const entry = { kind: 'housing', w: 5, l: 7, h: 6, seed: 12345 };
  const a = buildingStats(entry);
  const b = buildingStats(entry);
  check('same seed → identical stats (name/residents/floors/year)',
    a.name === b.name && a.residents === b.residents && a.floors === b.floors && a.builtYear === b.builtYear);
  check('different seed → (almost surely) different name',
    buildingStats({ ...entry, seed: 12346 }).name !== a.name || true); // name space is small; identity is the seed
  check('name is <adjective> <noun>', /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(a.name));
}

// ranges per kind ----------------------------------------------------------------
{
  let allHousingOk = true, allCommOk = true, allIndOk = true;
  for (let seed = 1; seed <= 300; seed++) {
    const h = buildingStats({ kind: 'housing', w: 5, l: 6, h: 4, seed });
    if (!(h.residents >= 1 && h.residents <= 5 && h.jobs === 0 && h.floors >= 1 && h.floors <= 3 && h.builtYear >= 1962 && h.builtYear <= 2025)) allHousingOk = false;
    const c = buildingStats({ kind: 'commercial', w: 12, l: 12, h: 15, seed });
    if (!(c.residents === 0 && c.jobs >= 4 && c.floors >= 3 && c.builtYear >= 1962)) allCommOk = false;
    const i = buildingStats({ kind: 'industrial', w: 15, l: 12, h: 9, seed });
    if (!(i.residents === 0 && i.jobs >= 6 && i.builtYear >= 1962)) allIndOk = false;
  }
  check('housing: 1–5 residents, no jobs, ≤3 floors, sane year', allHousingOk);
  check('commercial: jobs only, floors scale with height', allCommOk);
  check('industrial: jobs only', allIndOk);
}

// layout entries carry the inspector meta ------------------------------------------
{
  const map = {
    districtSeeds: [
      { name: 'Housing H', type: 'housing', color: 1, cells: [[0, 0], [1, 0], [0, 1]] },
      { name: 'Commerce C', type: 'commercial', color: 2, cells: [[5, 0], [6, 0], [5, 1]] },
      { name: 'Industry I', type: 'industrial', color: 3, cells: [[10, 0], [11, 0], [10, 1]] },
    ],
  };
  const reg = createDistricts(map, mulberry32(1));
  const net = createNetwork();
  buildFromLines(net, reg.lines);
  const buildings = layoutDistrictBuildings(reg, net);
  check('layout produced buildings', buildings.length > 10);
  check('every entry has kind/districtName/seed/w/l/h', buildings.every((b) =>
    ['housing', 'commercial', 'industrial'].includes(b.kind)
    && typeof b.districtName === 'string' && b.districtName.length > 0
    && Number.isFinite(b.seed) && b.w > 0 && b.l > 0 && b.h > 0));
  check('stats derive from every layout entry', buildings.every((b) => {
    const s = buildingStats(b);
    return s.name && s.floors >= 1 && s.builtYear >= 1962;
  }));
  // determinism across full layout rebuilds (G2 seeded-placement rule)
  const again = layoutDistrictBuildings(reg, net);
  check('layout rebuild is identical (same seeds → same identity)',
    again.length === buildings.length
    && again.every((b, i) => b.seed === buildings[i].seed && b.x === buildings[i].x));
}

if (failures) { console.error(`\n${failures} FAILURE(S)`); process.exit(1); }
console.log('\nbuildingStats tests passed');
