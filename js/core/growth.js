// Growth engine (G2+G3, doc/growth.md §4): districts that receive delivered
// traffic slowly annex adjacent block cells — the city grows around the
// player's network. Pure sim: street lines are added through the normal
// locked-line path (buildFromLines), anchors re-register on the new outer
// streets, terrain flat zones follow the derived rects. Rendering-side
// updates (ground regen, zone patches, buildings) happen through the
// `hooks.onGrow` callback that main.js provides.
//
// Growth pauses while the district's fleet is mostly crawling (don't reward
// gridlock with more city) and caps at MAX_CELLS per district. A district
// that cannot annex (capped or walled in) discharges its pressure by
// BUDDING a brand-new district (G3), and — play-test revision 2026-12-28 —
// the bud spawns at a RANDOM spot FAR AWAY from the existing city instead
// of next door to its parent. Only when no site or no pressured type exists
// does the meter pin ("landlocked").
//
// Play-test revision 2026-12-28 (owner feedback): annexation PREFERS
// compact shapes — square-filling cells weigh most — but does not force
// them: 1×3 rectangles and L-shapes happen, long east/west strips do not
// (the old busiest-anchor preference widened one-block seeds until every
// growth step read as "the district doubled in size").
//
// Pure JS (no three.js), Node-testable: test/growth.test.mjs.

import { buildFromLines, ensureAnchors } from './roadgraph.js';
import { setFlatZones } from './terrain.js';
import { segSegIntersect, dist } from './math2d.js';
import { stationOverlapsRect } from './service.js';
import {
  cellKey, parseCell, cellRect, cellFits, cellBorders, deriveAnchors,
  rectFromCells, makeDistrict, TYPE_COLORS,
} from './districts.js';

export const GROWTH_TICK = 2.0; // seconds between growth ticks
export const MAX_CELLS = 12;    // per district; forces budding (G3)
export const MAX_DISTRICTS = 12; // per map (growth.md §3.3); budding stops here

const CRAWL_SHARE = 0.3;   // >30% of the fleet crawling ⇒ growth paused
const PAUSE_GRACE = 3;     // sustained gridlock seconds before pausing
const BUD_MIN_DIST = 5;    // bud sites ≥ 5 cells (200 m centre distance) from EVERY district

// Demand-pressure scoring (growth.md §4, seedDistrict step 2):
// score = waiting demand targeting the type + inbound template rates
//         − districts already of that type.
// The type must score STRICTLY positive — the city buds what it is actually
// missing, and a type the templates never ask for never buds.
const WAIT_W = 2;    // per queued (unserved) demand entry targeting the type
const RATE_W = 60;   // per second of inbound template rate (≈ a minute of traffic)
const COUNT_W = 10;  // per existing district of the type
const BUD_TYPES = ['housing', 'commercial', 'industrial', 'shopping'];

export function createGrowth(districts, rng = Math.random) {
  return {
    districts,
    rng,
    t: GROWTH_TICK,
    pauseT: new Map(), // district name → sustained gridlock seconds
    budMinDist: BUD_MIN_DIST,   // test hook: raise/lower the bud-site distance rule
    lastBudDist: null,          // test hook: distance rule the last bud actually used
    maxDistricts: MAX_DISTRICTS,
  };
}

// One growth tick every GROWTH_TICK sim-seconds: drain arrivals into each
// district's meter, and grow (or bud) the districts whose meter is full.
// Returns the districts that changed this tick (annexed or budded).
export function growthTick(growth, dem, net, graph, fleet, econ, dt, hooks = {}, stations = []) {
  growth.t -= dt;
  if (growth.t > 0) return [];
  growth.t += GROWTH_TICK;

  const grown = [];
  const budded = [];
  for (const d of [...growth.districts.list]) { // snapshot: budding appends
    // gridlock guard: pause while the district's own fleet is stuck crawling
    const crawling = districtCrawling(fleet, d.name);
    const pauseT = (growth.pauseT.get(d.name) ?? 0) + (crawling ? GROWTH_TICK : -2 * GROWTH_TICK);
    growth.pauseT.set(d.name, Math.max(0, pauseT));
    if (growth.pauseT.get(d.name) >= PAUSE_GRACE) continue;

    // drain the arrival tally into the meter
    const arrivals = econ.arrivals.get(d.name) ?? 0;
    if (arrivals) econ.arrivals.set(d.name, 0);
    const total = d.growth.meter + arrivals;
    if (total < d.growth.need) { d.growth.meter = total; d.growth.landlocked = false; continue; }
    // capped or no buildable neighbour → the pressure BUDS a new district
    // (G3); only when nothing can bud does the meter pin ("landlocked")
    let cell = null;
    if (d.cells.size < MAX_CELLS) {
      cell = chooseCell(d, net, graph, econ, growth.rng, growth.districts, stations);
    }
    if (!cell) {
      const bud = budDistrict(growth, d, dem, net, stations);
      if (bud) { d.growth.meter = 0; d.growth.landlocked = false; budded.push(bud); }
      else { d.growth.meter = d.growth.need; d.growth.landlocked = true; }
      continue;
    }
    d.growth.landlocked = false;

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

  const changed = grown.concat(budded);
  if (changed.length) {
    setFlatZones(growth.districts.rects());
    if (grown.length) hooks.onGrow?.(grown);
    if (budded.length) hooks.onBud?.(budded);
  }
  // meters move on every tick (drained arrivals), not only on growth —
  // renderers use this to refresh growth-meter UI
  hooks.onTick?.(growth.districts);
  return changed;
}

// Why a district's meter is (or isn't) moving — one source of truth for the
// hover tooltip (growth.md §6) and any future HUD badge. Derived from live
// growth state, no extra sim fields beyond the `landlocked` pin flag that
// growthTick itself maintains:
//   'paused'     gridlock guard (PAUSE_GRACE ticks of >30% fleet crawling)
//   'landlocked' meter full, nothing to annex, nowhere left to bud
//   'capped'     at the MAX_CELLS block cap — full meter buds instead
//   'growing'    normal: arrivals keep filling the meter
export function growthStatus(growth, d) {
  if ((growth.pauseT.get(d.name) ?? 0) >= PAUSE_GRACE) return 'paused';
  if (d.growth.landlocked) return 'landlocked';
  if (d.cells.size >= MAX_CELLS) return 'capped';
  return 'growing';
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

// --- G3: budding a brand-new district -----------------------------------------

// A district that cannot annex (capped, or walled in) discharges its growth
// pressure by seeding a NEW district nearby: spiral site search → strongest
// demand-pressure type → street ring + anchors through the normal locked
// path. Registration (list/byName) is the caller's render cascade hook
// (main.js `onBud`) to rebuild zones/buildings and re-resolve demand.
// Returns the new district or null (no site / no pressured type / at the
// per-map district cap).
function budDistrict(growth, parent, dem, net, stations = []) {
  const reg = growth.districts;
  if (reg.list.length >= growth.maxDistricts) return null;
  const site = findBudSite(growth, net, stations);
  if (!site) return null;
  growth.lastBudDist = site.dist;
  const type = budType(dem, reg, growth.rng);
  if (!type) return null;
  const d = makeDistrict(budName(type, parent, site, reg), type,
    TYPE_COLORS[type] ?? 0xcccccc, [site.key]);
  reg.list.push(d);
  reg.byName.set(d.name, d);
  // street ring (locked) through the normal locked-line path; rect and
  // anchors are already derived on the single cell (makeDistrict)
  growInto(d, { key: site.key, i: site.i, j: site.j }, net);
  ensureAnchors(net, [{ name: d.name, anchors: d.anchors }]);
  return d;
}

// Bud site search (revised 2026-12-28 from play-test feedback): a new
// district spawns at a RANDOM spot far away from the existing city, not
// next door to its parent. Candidates come from the whole buildable
// lattice and must keep ≥ minDist lattice cells (euclidean centre
// distance) from EVERY district's cells — the parent included. The
// distance relaxes stepwise (never below 2 — the ring-overhang buffer)
// when a crowded map offers no far site; growth.lastBudDist records what
// was actually used. A candidate must be buildable land (cellFits) with a
// road-free interior; road-free ring footprint first, ring streets
// junctioning player roads as the fallback (same tiers as chooseCell).
function findBudSite(growth, net, stations = []) {
  for (let minDist = growth.budMinDist; minDist >= 2; minDist--) {
    const clean = [];
    const crossing = [];
    // the same buildable range the boot-time seed placement scans
    for (let i = -7; i <= 4; i++) {
      for (let j = -7; j <= 6; j++) {
        if (!cellFits(i, j)) continue;
        if (!farFromDistricts(i, j, minDist, growth.districts)) continue;
        if (cellBlockedByStation(i, j, stations)) continue;
        if (cellHasRoads(i, j, net)) continue;
        (cellTouchesPlayerRoads(i, j, net) ? crossing : clean)
          .push({ i, j, key: cellKey(i, j), dist: minDist });
      }
    }
    const pool = clean.length ? clean : crossing;
    if (pool.length) return pool[(growth.rng() * pool.length) | 0];
  }
  return null;
}

// Euclidean centre distance (lattice cells) from every cell of every
// district — the boot-time seed rule (MIN_SEED_DIST) applied to buds, so a
// new district always starts with room to grow AND room for the player's
// connecting roads. (Euclid ≥ 2 implies the chebyshev-2 ring buffer.)
function farFromDistricts(i, j, minDist, reg) {
  for (const d of reg.list) {
    for (const key of d.cells) {
      const { i: oi, j: oj } = parseCell(key);
      if (Math.hypot(i - oi, j - oj) < minDist) return false;
    }
  }
  return true;
}

// Demand-pressure type scoring (growth.md §4). Waiting demand counts entries
// queued at the portals; inbound pressure comes from the TEMPLATES (not the
// resolved routes) so a type with no districts yet still scores — rate ×
// sources of the template's fromType is exactly the total resolveRoutes
// expands into routes once the type exists. Ties break by the seeded rng.
function budType(dem, reg, rng) {
  const score = new Map(BUD_TYPES.map((t) => [t, 0]));
  for (const w of dem?.waiting ?? []) {
    if (score.has(w.toType)) score.set(w.toType, score.get(w.toType) + WAIT_W);
  }
  for (const tpl of dem?.templates ?? []) {
    const t = tpl.toType;
    if (!t || !score.has(t)) continue;
    const sources = tpl.from
      ? 1
      : reg.list.filter((d) => d.type === tpl.fromType).length;
    score.set(t, score.get(t) + tpl.rate * sources * RATE_W);
  }
  for (const d of reg.list) {
    if (score.has(d.type)) score.set(d.type, score.get(d.type) - COUNT_W);
  }
  let best = 0;
  for (const s of score.values()) if (s > best) best = s;
  if (best <= 0) return null;
  const tied = [...score.entries()].filter(([, s]) => s === best).map(([t]) => t);
  return tied[(rng() * tied.length) | 0];
}

// Name a bud after its type + compass direction from the parent, with a
// numeric suffix when the name is taken ('Commercial North-East',
// 'Housing South 2', ...). Names must be unique — they key net.anchors.
function budName(type, parent, site, reg) {
  const cap = type[0].toUpperCase() + type.slice(1);
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (const key of parent.cells) {
    const { i, j } = parseCell(key);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
    if (j < j0) j0 = j;
    if (j > j1) j1 = j;
  }
  const dx = site.i - (i0 + i1) / 2;
  const dz = site.j - (j0 + j1) / 2;
  const ns = dz < -0.25 ? 'North' : dz > 0.25 ? 'South' : '';
  const ew = dx > 0.25 ? 'East' : dx < -0.25 ? 'West' : '';
  const dir = [ns, ew].filter(Boolean).join('-') || 'New';
  let name = `${cap} ${dir}`;
  for (let n = 2; reg.byName.has(name); n++) name = `${cap} ${dir} ${n}`;
  return name;
}

// pick the neighbour cell to annex (growth.md §3.2, revised 2026-12-28 from
// play-test feedback): growth PREFERS compact shapes without forcing them —
// each candidate is weighted by the inverse aspect ratio of the district's
// bounding box after annexing it (square-filling cells weigh most, strip
// extensions least), the busiest anchor's side gets a small bonus, and the
// seeded rng picks. Districts may be 1×3 rectangles or L-shapes; long
// east/west strips (the old behaviour, which read as "the district doubles")
// become unlikely. A cell is "road-free" when neither its interior (hard
// rule) nor its whole annexation footprint — the cell plus the 10 m street
// band where the ring streets will run — touches a player road: growth
// still expands where there are no roads FIRST, and only deforms around the
// player's network (locked streets junctioning across theirs) when there is
// no alternative.
function chooseCell(d, net, graph, econ, rng, districts, stations = []) {
  const owned = new Set(d.cells);
  const bb = cellBBox(d);
  // cells owned by OTHER districts — growth keeps a 1-cell buffer around
  // them (chebyshev ≥ 2), covering diagonal touches whose ring overhangs
  // would share a lattice line
  const foreign = new Set();
  for (const other of districts.list) {
    if (other === d) continue;
    for (const key of other.cells) {
      const { i, j } = parseCell(key);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) foreign.add(cellKey(i + di, j + dj));
      }
    }
  }
  const clean = [];     // annexation footprint clear of player roads
  const crossing = [];  // interior free, but ring streets would meet player roads
  const seen = new Set();
  for (const key of owned) {
    const { i, j } = parseCell(key);
    for (const [ni, nj] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
      const nk = cellKey(ni, nj);
      if (owned.has(nk) || seen.has(nk)) continue;
      seen.add(nk);
      if (foreign.has(nk)) continue;
      if (!cellFits(ni, nj)) continue;
      if (cellBlockedByStation(ni, nj, stations)) continue;
      if (cellHasRoads(ni, nj, net)) continue;
      const cand = { key: nk, i: ni, j: nj, side: sideOf(bb, ni) };
      (cellTouchesPlayerRoads(ni, nj, net) ? crossing : clean).push(cand);
    }
  }
  if (!clean.length && !crossing.length) return null;
  // busiest anchor: arrivals tallied per destination node (economy.js) —
  // now only a small weight bonus (traffic pressure nudges the direction
  // among equal-shape candidates; it no longer stretches the district)
  const anchorKeys = net.anchors.get(d.name) ?? [];
  let bestKey = null, bestScore = -1;
  for (const k of anchorKeys) {
    const s = econ.nodeArrivals.get(k) ?? 0;
    if (s > bestScore) { bestScore = s; bestKey = k; }
  }
  let side = null;
  if (bestKey != null && bestScore > 0) {
    const node = graph.nodes.get(bestKey);
    if (node) side = node.x < 40 + 20 * (bb.i0 + bb.i1) ? 'w' : 'e';
  }
  return weightedPick(clean.length ? clean : crossing, (c) => {
    let w = 1 / aspectAfter(bb, c); // square-making candidates weigh most
    if (side && c.side === side) w *= 1.25;
    return w;
  }, rng);
}

// weighted random pick: one rng() draw, candidates weighted by weightOf
function weightedPick(pool, weightOf, rng) {
  let sum = 0;
  const weights = pool.map((c) => { const w = weightOf(c); sum += w; return w; });
  let r = rng() * sum;
  for (let k = 0; k < pool.length; k++) {
    r -= weights[k];
    if (r <= 0) return pool[k];
  }
  return pool.at(-1);
}

// aspect ratio (max dimension / min dimension) of the district's bounding
// box after annexing the candidate — 1 means the district would stay square
function aspectAfter(bb, cand) {
  const w = Math.max(bb.i1, cand.i) - Math.min(bb.i0, cand.i) + 1;
  const h = Math.max(bb.j1, cand.j) - Math.min(bb.j0, cand.j) + 1;
  return Math.max(w, h) / Math.min(w, h);
}

// cell-index bounding box of a district's cells
function cellBBox(d) {
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (const key of d.cells) {
    const { i, j } = parseCell(key);
    if (i < i0) i0 = i;
    if (i > i1) i1 = i;
    if (j < j0) j0 = j;
    if (j > j1) j1 = j;
  }
  return { i0, i1, j0, j1 };
}

// which side of the district a candidate extends (west/east outer streets
// carry the anchors; north/south growth has no anchor facing)
function sideOf(bb, i) {
  return i < bb.i0 ? 'w' : i > bb.i1 ? 'e' : null;
}

// A cell's annexation footprint (the cell plus the 10 m street band the ring
// streets occupy — same pad as rectFromCells) must not overlap a gas-station
// lot: growth would otherwise lay streets/buildings over a placed station.
function cellBlockedByStation(i, j, stations) {
  if (!stations || !stations.length) return false;
  const r = cellRect(i, j);
  const footprint = {
    minX: r.minX - 10, minZ: r.minZ - 10,
    maxX: r.maxX + 10, maxZ: r.maxZ + 10,
  };
  return stations.some((st) => stationOverlapsRect(st, footprint));
}

// soft preference: does the cell's whole annexation footprint — the cell
// plus the 10 m street half-band its ring streets will occupy — touch a
// PLAYER road (locked district stubs can't reach it, the district buffer
// keeps them ≥ 2 cells away)? True ⇒ the new ring streets would cross or
// junction the player's network; such cells are only used as a fallback.
function cellTouchesPlayerRoads(i, j, net) {
  const r = cellRect(i, j);
  const rect = { minX: r.minX - 10, minZ: r.minZ - 10, maxX: r.maxX + 10, maxZ: r.maxZ + 10 };
  for (const seg of net.segments.values()) {
    if (seg.locked) continue;
    for (let k = 0; k < seg.pts.length - 1; k++) {
      if (segHitsRect(seg.pts[k], seg.pts[k + 1], rect)) return true;
    }
  }
  return false;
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
  if (typeof process !== 'undefined' && process.env?.GROWTH_DEBUG) {
    console.log(`[growInto] ${d.name} cell ${cell.key}`);
    for (const l of lines) console.log(`   gap (${l.a.x},${l.a.z})→(${l.b.x},${l.b.z})`);
  }
  if (lines.length) buildFromLines(net, splitLinesAtExisting(net, lines));
}

// addSegment splits existing roads at the NEW line's ENDPOINTS and the new
// line at existing NODES — but a line CROSSING an existing segment's
// interior would overlap it with no junction. Pre-split growth lines at
// every proper crossing so both pieces T-junction onto the crossed road
// (addSegment's endpoint splits then form a real junction). Crossings at
// the crossed road's own endpoints are left alone — there's already a node.
function splitLinesAtExisting(net, lines) {
  const out = [];
  for (const l of lines) {
    let pieces = [{ ...l }];
    for (const seg of net.segments.values()) {
      const pts = seg.pts;
      const next = [];
      for (const p of pieces) {
        const q = segSegIntersect(p.a, p.b, pts[0], pts.at(-1));
        if (!q) { next.push(p); continue; }
        // crossings at either segment's endpoint are handled by node merging
        const atEndA = dist(q.x, q.z, p.a.x, p.a.z) < 0.5 || dist(q.x, q.z, p.b.x, p.b.z) < 0.5;
        const atEndB = dist(q.x, q.z, pts[0].x, pts[0].z) < 0.5 || dist(q.x, q.z, pts.at(-1).x, pts.at(-1).z) < 0.5;
        if (atEndA || atEndB) { next.push(p); continue; }
        next.push({ ...p, a: q, b: p.b }, { ...p, b: q });
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

// subtract the coverage of segments already lying on the border's lattice
// line from the border span → the missing street spans. Every covered
// interval is clamped INTO the border span — an interval lying beyond it
// (another district's street further along the same lattice line) must not
// spawn a gap reaching outside the span (that bug built "random roads"
// straight through unowned land toward other districts — and, because the
// bogus gaps overlapped each other and the real streets, duplicate
// coincident segments piled up every tick).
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
  for (const [a0, b0] of covered) {
    const a = Math.max(Math.min(a0, border.to), border.from);
    const b = Math.max(Math.min(b0, border.to), border.from);
    if (b <= cur) continue; // covered span entirely before/at the cursor
    if (a > cur) gaps.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < border.to - 1) gaps.push([cur, border.to]);
  return gaps.filter(([a, b]) => b - a > 1).map(([a, b]) => border.axis === 'x'
    ? { a: { x: border.at, z: a }, b: { x: border.at, z: b }, type: 'street', locked: true }
    : { a: { x: a, z: border.at }, b: { x: b, z: border.at }, type: 'street', locked: true });
}
