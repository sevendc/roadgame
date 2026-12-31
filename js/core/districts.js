// District registry (G1+G2, doc/growth.md §3): districts are RUNTIME STATE —
// sets of block cells on a 40 m lattice — instead of static map rectangles.
// Everything the rest of the game reads (rect, anchors, street lines, growth
// meter) derives from the cells, so the growth engine (G2) can annex cells
// and the consumers (buildtools, citymesh, terrain, demand) keep working
// unchanged off the derived data.
//
// Block lattice: cell (i, j) spans x [20 + 40·i, 60 + 40·i), z [40·j, 40 + 40·j).
// Lattice lines sit at x ≡ 20 (mod 40) and z ≡ 0 (mod 40). The origin was
// chosen so the map's district grids tile street-line to street-line:
// streets ARE the lattice lines bordering owned cells, so a growing
// district annexes a cell and adds only its missing border lines.
//
// Seeds declare { name, type, color } — cells are assigned at boot (explicit
// `cells` for determinism in tests, otherwise drawn randomly from the
// buildable cells; each run of the game starts a different city). Street
// stubs (a ring around the seed cell) and anchors are DERIVED.
//
// Pure JS (no three.js), Node-testable: test/districts.test.mjs.

import { mulberry32 } from './math2d.js';
import { isWater, height } from './terrain.js';

export const BLOCK = 40;

export function cellKey(i, j) {
  return `${i},${j}`;
}

export function parseCell(key) {
  const [i, j] = key.split(',').map(Number);
  return { i, j };
}

// World rect of one lattice cell, inclusive of its bordering lattice lines
// (the streets a growing district builds along them).
export function cellRect(i, j) {
  return {
    minX: 20 + BLOCK * i,
    minZ: BLOCK * j,
    maxX: 60 + BLOCK * i,
    maxZ: BLOCK + BLOCK * j,
  };
}

// Which lattice cell a world point falls into.
export function cellAt(x, z) {
  return { i: Math.floor((x - 20) / BLOCK), j: Math.floor(z / BLOCK) };
}

// Bounding box of a set of cells, grown by `pad` metres on every side.
// pad = half the street right-of-way: streets run along the lattice lines
// bordering the outer cells, so the district cover extends pad metres
// beyond the outer cell edges. This IS the district `rect` the rest of the
// game reads (buildtools no-build band, terrain flat zones, zone patches).
export function rectFromCells(keys, pad = 10) {
  if (!keys.length) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const key of keys) {
    const { i, j } = parseCell(key);
    const r = cellRect(i, j);
    if (r.minX < minX) minX = r.minX;
    if (r.minZ < minZ) minZ = r.minZ;
    if (r.maxX > maxX) maxX = r.maxX;
    if (r.maxZ > maxZ) maxZ = r.maxZ;
  }
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad };
}

// A cell is annexable when it is buildable land: inside the flat play band,
// clear of water (the river runs along the west edge) and rim-hill slopes,
// and clear of the interstate corridor on the east edge (x=260). Sampled on
// a 3×3 grid over the cell grown by the street half-band.
export function cellFits(i, j) {
  if (cellRect(i, j).maxX > 200) return false; // keep clear of the highway
  const r = cellRect(i, j);
  const g = 14; // street half-band + margin
  for (let sx = 0; sx <= 2; sx++) {
    for (let sz = 0; sz <= 2; sz++) {
      const x = r.minX - g + (sx / 2) * (r.maxX - r.minX + 2 * g);
      const z = r.minZ - g + (sz / 2) * (r.maxZ - r.minZ + 2 * g);
      if (isWater(x, z)) return false;
      if (height(x, z) > 8) return false; // rim hills / steep ground
    }
  }
  return true;
}

// One cell's border spans, extended 10 m past the corners (half the street
// right-of-way): the four ring streets around a block.
export function cellBorders(i, j) {
  const r = cellRect(i, j);
  const o = 10;
  return [
    { axis: 'x', at: r.minX, from: r.minZ - o, to: r.maxZ + o },
    { axis: 'x', at: r.maxX, from: r.minZ - o, to: r.maxZ + o },
    { axis: 'z', at: r.minZ, from: r.minX - o, to: r.maxX + o },
    { axis: 'z', at: r.maxZ, from: r.minX - o, to: r.maxX + o },
  ];
}

// Union border spans per lattice line into street lines: adjacent cells
// share lines, so their spans merge into one continuous street.
export function mergeBorders(borders) {
  const vert = new Map(); // x → spans
  const horz = new Map(); // z → spans
  for (const b of borders) {
    const map = b.axis === 'x' ? vert : horz;
    if (!map.has(b.at)) map.set(b.at, []);
    map.get(b.at).push([b.from, b.to]);
  }
  const lines = [];
  const emit = (axis, at, spans) => {
    spans.sort((p, q) => p[0] - q[0]);
    let cur = null;
    for (const [a, b] of spans) {
      if (cur && a <= cur[1]) { cur[1] = Math.max(cur[1], b); continue; }
      if (cur) lines.push(finLine(axis, at, cur[0], cur[1]));
      cur = [a, b];
    }
    if (cur) lines.push(finLine(axis, at, cur[0], cur[1]));
  };
  for (const [x, spans] of vert) emit('x', x, spans);
  for (const [z, spans] of horz) emit('z', z, spans);
  return lines;
}

function finLine(axis, at, a, b) {
  return axis === 'x'
    ? { a: { x: at, z: a }, b: { x: at, z: b }, type: 'street', locked: true }
    : { a: { x: a, z: at }, b: { x: b, z: at }, type: 'street', locked: true };
}

// Anchors for a district's current cells: on the outer WEST and EAST street
// lines (x = 20+40·i0 and x = 20+40·(i1+1)), at the row centre (a multiple
// of 20, never a lattice line — those are street crossings) of a row the
// outer column actually owns. Robust for any polyomino shape.
export function deriveAnchors(cells) {
  let i0 = Infinity, i1 = -Infinity;
  const rowsOf = new Map(); // column i → Set of rows j
  for (const key of cells) {
    const { i, j } = parseCell(key);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
    if (!rowsOf.has(i)) rowsOf.set(i, new Set());
    rowsOf.get(i).add(j);
  }
  // pick the owned row centre closest to the column's own mean
  const anchorZ = (col) => {
    const rows = [...rowsOf.get(col)];
    const zc = rows.reduce((s, j) => s + 40 * j + 20, 0) / rows.length;
    let best = 40 * rows[0] + 20, bestD = Infinity;
    for (const j of rows) {
      const z = 40 * j + 20;
      const d = Math.abs(z - zc);
      if (d < bestD || (d === bestD && z < best)) { bestD = d; best = z; }
    }
    return best;
  };
  return [
    { x: 20 + 40 * i0, z: anchorZ(i0) },      // west outer street
    { x: 20 + 40 * (i1 + 1), z: anchorZ(i1) }, // east outer street
  ];
}

// Canonical color per district type — budded districts (G3) pick theirs from
// this table (map seeds may carry custom colors; buds use the type color).
export const TYPE_COLORS = {
  housing: 0xe8c46a,
  commercial: 0x5fb0a5,
  industrial: 0x7a8699,
  shopping: 0xb56ad9,
};

// One runtime district object — the single shape every consumer reads.
// `cells` is the source of truth; rect, anchors and the growth meter derive
// from it. Used by map boot (createDistricts), G3 budding and the savegame
// (restoring a district that didn't exist at map-load).
export function makeDistrict(name, type, color, cellKeys) {
  const cells = new Set(cellKeys);
  const size = Math.max(1, cells.size);
  return {
    name,
    type: type ?? null, // housing | commercial | industrial | shopping
    color,
    cells,
    rect: rectFromCells([...cells]),
    anchors: deriveAnchors(cells),
    // growth meter (read by the growth engine, G2): filled by completed
    // arrivals from outside the district; need scales with its size
    growth: { meter: 0, need: 15 + 8 * size },
  };
}

// Random starting placement: each seed with no explicit cells draws a cell
// from the buildable candidates, keeping districts apart. Districts need
// room to breathe AND room for the player's connecting roads: seed cell
// centres stay MIN_SEED_DIST lattice cells apart (euclidean), i.e. the
// street rings never come closer than (MIN_SEED_DIST − 2)·40 m. Relaxed
// stepwise if a crowded map ever can't honour the full distance — never
// below 2 cells (diagonal neighbours would overlap their ring overhangs).
export const MIN_SEED_DIST = 4; // 4 cells = 160 m centre distance, ≥120 m ring gap

function assignCells(seeds, rng) {
  const cand = [];
  for (let i = -7; i <= 4; i++) {
    for (let j = -7; j <= 6; j++) {
      if (cellFits(i, j)) cand.push({ i, j });
    }
  }
  // Fisher–Yates with the injected rng
  for (let k = cand.length - 1; k > 0; k--) {
    const m = (rng() * (k + 1)) | 0;
    [cand[k], cand[m]] = [cand[m], cand[k]];
  }
  const placed = [];
  for (const seed of seeds) {
    if (seed.cells?.length) { placed.push(parseCell(cellKey(...seed.cells[0]))); continue; }
    let dist = MIN_SEED_DIST;
    let cell = null;
    while (!cell && dist > 2) {
      cell = cand.find((c) => placed.every((p) =>
        Math.hypot(c.i - p.i, c.j - p.j) >= dist));
      if (!cell) dist--; // relax the minimum rather than fail
    }
    if (!cell) throw new Error('no buildable cell left for district seed');
    placed.push(cell);
  }
  return placed;
}

// Build the runtime registry from a map's district seeds. Seeds declare
// { name, type, color } plus optional explicit cells (tests); rect, street
// stubs and anchors are all DERIVED from the cells.
export function createDistricts(map, rng = mulberry32(1)) {
  const seeds = map.districtSeeds ?? map.districts ?? [];
  const placed = assignCells(seeds, rng);
  const list = seeds.map((seed, si) => makeDistrict(
    seed.name,
    seed.type ?? null,
    seed.color,
    (seed.cells ?? [[placed[si].i, placed[si].j]]).map(([i, j]) => cellKey(i, j)),
  ));
  const byName = new Map(list.map((d) => [d.name, d]));
  const byType = (type) => list.filter((d) => d.type === type);
  // all district street stubs, deduped across districts (adjacent districts
  // share lattice lines → one continuous street)
  const lines = mergeBorders([...list.flatMap((d) => [...d.cells])]
    .map((key) => {
      const { i, j } = parseCell(key);
      return cellBorders(i, j);
    })
    .flat());
  return {
    list,
    byName,
    byType,
    lines,
    rects: () => list.map((d) => d.rect),
    // {name, anchors} shape consumed by roadgraph.ensureAnchors
    anchorHolders: () => list.map((d) => ({ name: d.name, anchors: d.anchors })),
  };
}
