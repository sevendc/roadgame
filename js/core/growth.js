// Growth engine (G2, doc/growth.md §4): districts that receive delivered
// traffic slowly annex adjacent block cells — the city grows around the
// player's network. Pure sim: street lines are added through the normal
// locked-line path (buildFromLines), anchors re-register on the new outer
// streets, terrain flat zones follow the derived rects. Rendering-side
// updates (ground regen, zone patches, buildings) happen through the
// `hooks.onGrow` callback that main.js provides.
//
// Growth pauses while the district's fleet is mostly crawling (don't reward
// gridlock with more city) and caps at MAX_CELLS per district. A district
// with no buildable neighbour just keeps its meter capped ("landlocked";
// HUD signal + budding come with G3).
//
// Pure JS (no three.js), Node-testable: test/growth.test.mjs.

import { buildFromLines, ensureAnchors } from './roadgraph.js';
import { setFlatZones } from './terrain.js';
import { cellKey, parseCell, cellRect, cellFits, cellBorders, deriveAnchors, rectFromCells } from './districts.js';

export const GROWTH_TICK = 2.0; // seconds between growth ticks
export const MAX_CELLS = 12;    // per district; forces budding (G3)

const CRAWL_SHARE = 0.3;   // >30% of the fleet crawling ⇒ growth paused
const PAUSE_GRACE = 3;     // sustained gridlock seconds before pausing

export function createGrowth(districts, rng = Math.random) {
  return {
    districts,
    rng,
    t: GROWTH_TICK,
    pauseT: new Map(), // district name → sustained gridlock seconds
  };
}

// One growth tick every GROWTH_TICK sim-seconds: drain arrivals into each
// district's meter, and grow the districts whose meter is full. Returns the
// districts that grew this tick (usually 0 or 1).
export function growthTick(growth, dem, net, graph, fleet, econ, dt, hooks = {}) {
  growth.t -= dt;
  if (growth.t > 0) return [];
  growth.t += GROWTH_TICK;

  const grown = [];
  for (const d of growth.districts.list) {
    // gridlock guard: pause while the district's own fleet is stuck crawling
    const crawling = districtCrawling(fleet, d.name);
    const pauseT = (growth.pauseT.get(d.name) ?? 0) + (crawling ? GROWTH_TICK : -2 * GROWTH_TICK);
    growth.pauseT.set(d.name, Math.max(0, pauseT));
    if (growth.pauseT.get(d.name) >= PAUSE_GRACE) continue;

    // drain the arrival tally into the meter
    const arrivals = econ.arrivals.get(d.name) ?? 0;
    if (arrivals) econ.arrivals.set(d.name, 0);
    const total = d.growth.meter + arrivals;
    if (total < d.growth.need) { d.growth.meter = total; continue; }
    // caps: max size, or no buildable neighbour (landlocked) → meter pins
    if (d.cells.size >= MAX_CELLS) { d.growth.meter = d.growth.need; continue; }
    const cell = chooseCell(d, net, graph, econ, growth.rng);
    if (!cell) { d.growth.meter = d.growth.need; continue; }

    // grow: annex the cell, add its missing border streets
    growInto(d, cell, net);
    // anchors re-register on the new outer streets
    d.anchors = deriveAnchors(d.cells);
    ensureAnchors(net, [{ name: d.name, anchors: d.anchors }]);
    d.rect = rectFromCells([...d.cells]);
    d.growth.need = 15 + 8 * d.cells.size;
    d.growth.meter = Math.max(0, Math.min(total - d.growth.need, d.growth.need));
    grown.push(d);
  }

  if (grown.length) {
    setFlatZones(growth.districts.rects());
    hooks.onGrow?.(grown);
  }
  return grown;
}

// is most of this district's fleet stuck crawling? (the frustration signal
// traffic.js Phase D already computes per car — car.stuckT)
function districtCrawling(fleet, name) {
  let total = 0, stuck = 0;
  for (const car of fleet.cars) {
    if (car.mode !== 'lane' || car.originDistrict !== name) continue;
    total++;
    if ((car.stuckT ?? 0) > 2.5) stuck++;
  }
  return total > 0 && stuck / total > CRAWL_SHARE;
}

// pick the neighbour cell to annex (growth.md §3.2 + §3.1): buildable land,
// unowned, free of any road segment; prefer the side of the busiest anchor
// so traffic pressure steers growth direction.
function chooseCell(d, net, graph, econ, rng) {
  const owned = new Set(d.cells);
  const candidates = [];
  for (const key of owned) {
    const { i, j } = parseCell(key);
    for (const [ni, nj] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
      const nk = cellKey(ni, nj);
      if (owned.has(nk)) continue;
      if (candidates.some((c) => c.key === nk)) continue;
      if (!cellFits(ni, nj)) continue;
      if (cellHasRoads(ni, nj, net)) continue;
      candidates.push({ key: nk, i: ni, j: nj, side: sideOf(d, ni, nj) });
    }
  }
  if (!candidates.length) return null;
  // busiest anchor: arrivals tallied per destination node (economy.js)
  const anchorKeys = net.anchors.get(d.name) ?? [];
  let bestKey = null, bestScore = -1;
  for (const k of anchorKeys) {
    const s = econ.nodeArrivals.get(k) ?? 0;
    if (s > bestScore) { bestScore = s; bestKey = k; }
  }
  let side = null;
  if (bestKey != null && bestScore > 0) {
    const node = graph.nodes.get(bestKey);
    if (node) side = node.x < (cellRectBBox(d).minX + cellRectBBox(d).maxX) / 2 ? 'w' : 'e';
  }
  const preferred = side ? candidates.filter((c) => c.side === side) : [];
  const pool = preferred.length ? preferred : candidates;
  return pool[(rng() * pool.length) | 0];
}

function sideOf(d, i, j) {
  const { i0, i1 } = colRange(d);
  return i < i0 ? 'w' : i > i1 ? 'e' : null; // north/south growth has no anchor facing
}

function colRange(d) {
  let i0 = Infinity, i1 = -Infinity;
  for (const key of d.cells) {
    const { i } = parseCell(key);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
  }
  return { i0, i1 };
}

function cellRectBBox(d) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const key of d.cells) {
    const { i, j } = parseCell(key);
    const r = cellRect(i, j);
    if (r.minX < minX) minX = r.minX;
    if (r.minZ < minZ) minZ = r.minZ;
    if (r.maxX > maxX) maxX = r.maxX;
    if (r.maxZ > maxZ) maxZ = r.maxZ;
  }
  return { minX, minZ, maxX, maxZ };
}

// the "no roads" rule: a cell is annexable only when no road segment
// (locked OR player) passes through its buildable interior (growth.md §3.2
// — the city deforms around the player's network instead of deleting it).
// The cell rect is SHRUNK by the widest road half-width + margin: streets
// running along the cell's border lattice lines (the district's own ring,
// shared edges) stay clear of the interior check, while anything crossing
// the block itself blocks annexation.
function cellHasRoads(i, j, net) {
  const r = cellRect(i, j);
  const s = 9; // widest road half-width (highway) + margin
  const rect = { minX: r.minX + s, minZ: r.minZ + s, maxX: r.maxX - s, maxZ: r.maxZ - s };
  for (const seg of net.segments.values()) {
    for (let k = 0; k < seg.pts.length - 1; k++) {
      if (segHitsRect(seg.pts[k], seg.pts[k + 1], rect)) return true;
    }
  }
  return false;
}

// Liang–Barsky slab clip: does segment a→b intersect the axis-aligned rect?
function segHitsRect(a, b, rect) {
  const dx = b.x - a.x, dz = b.z - a.z;
  let t0 = 0, t1 = 1;
  const edges = [
    [-dx, a.x - rect.minX], [dx, rect.maxX - a.x],
    [-dz, a.z - rect.minZ], [dz, rect.maxZ - a.z],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t0 <= t1;
}

// Annex the cell and build only its MISSING border streets: each border is
// clipped against the streets already on that lattice line, so shared edges
// with existing cells (or coincidental roads along the line) are not
// duplicated — the new spans T-junction onto the existing street ends.
function growInto(d, cell, net) {
  d.cells.add(cell.key);
  const lines = [];
  for (const border of cellBorders(cell.i, cell.j)) {
    lines.push(...borderGaps(border, net));
  }
  if (lines.length) buildFromLines(net, lines);
}

// subtract the coverage of segments already lying on the border's lattice
// line from the border span → the missing street spans
function borderGaps(border, net) {
  const onLine = (pt) => Math.abs((border.axis === 'x' ? pt.x : pt.z) - border.at) < 0.01;
  const covered = [];
  for (const seg of net.segments.values()) {
    if (!seg.pts.every(onLine)) continue;
    let a = Infinity, b = -Infinity;
    for (const pt of seg.pts) {
      const v = border.axis === 'x' ? pt.z : pt.x;
      if (v < a) a = v;
      if (v > b) b = v;
    }
    covered.push([a, b]);
  }
  covered.sort((p, q) => p[0] - q[0]);
  const gaps = [];
  let cur = border.from;
  for (const [a, b] of covered) {
    const ca = Math.max(a, border.from), cb = Math.min(b, border.to);
    if (ca > cur) gaps.push([cur, ca]);
    cur = Math.max(cur, cb);
  }
  if (cur < border.to - 1) gaps.push([cur, border.to]);
  return gaps.map(([a, b]) => border.axis === 'x'
    ? { a: { x: border.at, z: a }, b: { x: border.at, z: b }, type: 'street', locked: true }
    : { a: { x: a, z: border.at }, b: { x: b, z: border.at }, type: 'street', locked: true });
}
