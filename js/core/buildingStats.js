// buildingStats.js — flavor stats for the Building Inspector (inspector.md I5,
// plan.md M6): name, residents, jobs, floors, built-year — all DERIVED
// deterministically from the building's placement seed (G2's seeded placement
// rule means rebuilds keep the same numbers). Pure core: no three.js, no DOM —
// Node-testable (test/buildingStats.test.mjs).
//
// Input: a building layout entry (js/render/buildingLayout.js): kind ('housing'
// | 'commercial' | 'industrial'), footprint w/l (m), height h (m, from the
// tallest part), seed (the placement hash). Same seed → same identity, always.

import { mulberry32 } from './math2d.js';

const ADJECTIVES = {
  housing: ['Alder', 'Birch', 'Clover', 'Daisy', 'Elm', 'Fern', 'Hazel', 'Ivy', 'Juniper', 'Maple', 'Poppy', 'Willow'],
  commercial: ['Bayline', 'Coppergate', 'Crestway', 'First Union', 'Grand Plaza', 'Harborline', 'Meridian', 'Northgate', 'Silverline', 'Summit', 'Union', 'Vantage'],
  industrial: ['Anvil', 'Boiler', 'Cargomill', 'Foundry', 'Girder', 'Ironworks', 'Lumberyard', 'Piston', 'Rolling Stock', 'Smelter', 'Stackyard', 'Welding'],
};
const NOUNS = {
  housing: ['Cottage', 'Ranch', 'Rowhouse', 'House', 'Residence', 'Homestead'],
  commercial: ['Offices', 'Exchange', 'Tower', 'Center', 'Gallery', 'Works'],
  industrial: ['Depot', 'Plant', 'Mill', 'Yard', 'Works', 'Warehouse'],
};

// jobs capacity scales with floor area; residents with housing size
function derive(kind, w, l, h, rng) {
  const floors = Math.max(1, Math.round(h / 3.2));
  const area = w * l * floors; // gross floor area, m²
  if (kind === 'housing') {
    const base = w * l > 30 ? 2 : 1; // cottages are small
    const residents = base + Math.floor(rng() * (w * l > 30 ? 4 : 3)); // 1–5
    return { residents, jobs: 0, floors: Math.min(floors, 3) };
  }
  if (kind === 'commercial') {
    return { residents: 0, jobs: Math.max(4, Math.round(area / 40 + rng() * 10)), floors };
  }
  return { residents: 0, jobs: Math.max(6, Math.round(area / 55 + rng() * 14)), floors };
}

const KIND_LABEL = { housing: 'housing', commercial: 'commercial', industrial: 'industrial' };

export function buildingStats(entry) {
  const { kind, w, l, h, seed } = entry;
  const rng = mulberry32((seed ^ 0x5bf03635) >>> 0);
  const lists = ADJECTIVES[kind] ?? ADJECTIVES.housing;
  const nouns = NOUNS[kind] ?? NOUNS.housing;
  const name = `${lists[Math.floor(rng() * lists.length)]} ${nouns[Math.floor(rng() * nouns.length)]}`;
  const { residents, jobs, floors } = derive(kind, w, l, h, rng);
  const builtYear = 1962 + Math.floor(rng() * 64); // 1962–2025, stable per seed
  return {
    name,
    kind: KIND_LABEL[kind] ?? kind,
    residents,
    jobs,
    floors,
    builtYear,
    area: Math.round(w * l * floors),
  };
}
