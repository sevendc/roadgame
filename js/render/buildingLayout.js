// Deterministic district building placement — pure JS (no three.js), so Node
// tests can exercise it directly (test/buildings.test.mjs).
//
// Candidates are generated per OWNED CELL on the 40 m block lattice instead of
// on the district's bounding box. The old bbox grid had a fixed 14 m pitch
// anchored to the district's west/south edge: because 40 is not a multiple of
// 14, cells annexed on some lattice offsets got grid points only near their
// border streets, every footprint was rejected by the street clearance, and the
// cell ended up as street + zero buildings ("empty lots"). Per-cell offsets
// keep every cell's candidates well inside its block, and a center fallback
// guarantees at least one building unless the interior is actually blocked.

import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { cellRect, parseCell } from '../core/districts.js';
import { mulberry32 } from '../core/math2d.js';
import { createBuilding } from './houses.js';

// cell-local candidate centres (40 m cell → 14/26 m keep ≥ 14 m to the ring street)
const GRID_OFFSETS = [14, 26];
const BUILDING_MARGIN = 0.8; // min gap between two building footprints (m)

function hashSeed(x, z, di) {
  return (Math.imul(Math.round(x * 8) | 0, 0x27d4eb2d)
    ^ Math.imul(Math.round(z * 8) | 0, 0x9e3779b1)
    ^ Math.imul(di + 1, 0x85ebca6b)) >>> 0;
}

function makeSpec(kind, brand, seed) {
  if (kind === 'housing') {
    const roll = brand();
    if (roll < 0.45) return createBuilding('cottage', { w: 4.2 + brand() * 1.6, l: 5 + brand() * 2 }, seed);
    if (roll < 0.75) return createBuilding('ranch', { w: 5.5 + brand() * 1.5, l: 7 + brand() * 1.5, h: 3 + brand() * 0.5 }, seed);
    return createBuilding('townhouse', { w: 4.8 + brand() * 1.2, l: 5.5 + brand() * 1, h: 5.2 + brand() * 2.4 }, seed);
  }
  if (kind === 'commercial') {
    return createBuilding('commercial', { w: 9 + brand() * 6, l: 9 + brand() * 6, h: 8 + brand() * 8 }, seed);
  }
  return createBuilding('industrial', { w: 11 + brand() * 8, l: 10 + brand() * 4, h: 7 + brand() * 4 }, seed);
}

function kindOf(type) {
  if (type === 'housing') return 'housing';
  if (type === 'commercial' || type === 'shopping') return 'commercial';
  return 'industrial';
}

// Does a footprint at (x, z) with half extents (ex, ez) overlap a road ribbon?
function hitsRoad(net, x, z, ex, ez) {
  for (const seg of net.segments.values()) {
    const half = roadWidth(ROAD_TYPES[seg.type]) / 2 + 0.4;
    for (let k = 0; k < seg.pts.length - 1; k++) {
      if (segHitsBox(seg.pts[k], seg.pts[k + 1], x, z, ex + half, ez + half)) return true;
    }
  }
  return false;
}

function overlapsBuilding(buildings, x, z, ex, ez) {
  for (const b of buildings) {
    if (Math.abs(x - b.x) < ex + b.ex + BUILDING_MARGIN
      && Math.abs(z - b.z) < ez + b.ez + BUILDING_MARGIN) return true;
  }
  return false;
}

function tryPlace(kind, di, districtName, x0, z0, net, out) {
  const brand = mulberry32(hashSeed(x0, z0, di));
  const x = x0 + (brand() - 0.5) * 5;
  const z = z0 + (brand() - 0.5) * 5;
  const rot = brand() < 0.5 ? 0 : Math.PI / 2;
  const seed = hashSeed(x, z, di);
  const spec = makeSpec(kind, brand, seed);
  const fp = spec.footprint;
  // axis-aligned half extents (rot is only ever 0 or 90°)
  const ex = (rot ? fp.l : fp.w) / 2, ez = (rot ? fp.w : fp.l) / 2;
  if (hitsRoad(net, x, z, ex, ez)) return null;
  if (overlapsBuilding(out, x, z, ex, ez)) return null;
  // height = top of the tallest part (footprint only carries w/l) — the
  // building inspector derives floors/built-year from it (inspector.md I5)
  let h = 0;
  for (const p of spec.parts) h = Math.max(h, p.pos[1] + p.size[1] / 2);
  const entry = {
    x, z, rot, ex, ez, parts: spec.parts,
    r: Math.max(fp.w, fp.l) * 0.75 + 2.5, // coarse circle fallback for build validation
    // inspector meta (M6): deterministic identity — same seed → same flavor
    kind, districtName, seed, w: fp.w, l: fp.l, h,
  };
  out.push(entry);
  return entry;
}

// Returns the list of buildings for every district:
// { x, z, rot, ex, ez, r, parts, kind, districtName, seed, w, l, h }.
export function layoutDistrictBuildings(districts, net) {
  const buildings = [];
  districts.list.forEach((d, di) => {
    const kind = kindOf(d.type);
    for (const key of d.cells) {
      const { i, j } = parseCell(key);
      const cell = cellRect(i, j);
      const before = buildings.length;
      for (const ox of GRID_OFFSETS) {
        for (const oz of GRID_OFFSETS) {
          tryPlace(kind, di, d.name, cell.minX + ox, cell.minZ + oz, net, buildings);
        }
      }
      if (buildings.length === before) {
        // guarantee: an annexed block gets at least one building. The center
        // candidate stays clear of the ring streets for every building style.
        tryPlace(kind, di, d.name, cell.minX + 20, cell.minZ + 20, net, buildings);
      }
    }
  });
  return buildings;
}

// Segment vs axis-aligned rectangle intersection (Liang–Barsky slab clip).
// Rect is centered at (cx, cz) with half extents (hx, hz).
export function segHitsBox(a, b, cx, cz, hx, hz) {
  const dx = b.x - a.x, dz = b.z - a.z;
  let t0 = 0, t1 = 1;
  const edges = [
    [-dx, a.x - (cx - hx)], [dx, (cx + hx) - a.x], // x slab
    [-dz, a.z - (cz - hz)], [dz, (cz + hz) - a.z], // z slab
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t0 <= t1;
}
