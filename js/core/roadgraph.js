// Road network model + lane graph construction. See doc/plan.md §6.1.
// Pure JS (no three.js) — runs in Node smoke tests.
//
// net (network, topological): segments (polylines) and junction nodes.
//   node keys are quantized to the grid lattice; node positions are exact.
// graph (lane graph, for traffic): directed edges per segment direction,
//   each with parallel lane paths offset to the right of travel.

import {
  CELL, quantize, dist, segSegIntersect, projectPointSeg, projectPointPath,
  pathCum, pathLength, smoothPath, offsetPath, samplePath,
} from './math2d.js';
import { ROAD_TYPES, roadWidth, laneOffset } from '../data/roads.js';
import { initLight } from './intersections.js';

const EPS = 1.0;         // merge tolerance in meters
const SMOOTH_R = 4;      // corner rounding radius at polyline interior vertices

export function createNetwork() {
  return { segments: new Map(), nodes: new Map(), nextId: 1, anchors: new Map(), lineage: new Map() };
}

// net.lineage: oldSegId -> [{ id, s0, s1 }] — where split/absorbed segments live on.
// repairFleet uses it to keep driving cars through network edits.

function nodeFor(net, p) {
  const key = quantize(p.x, p.z);
  let node = net.nodes.get(key);
  if (!node) {
    node = { key, x: p.x, z: p.z, segs: new Set() };
    net.nodes.set(key, node);
  }
  return node;
}

function createSegment(net, pts, type, locked, costPaid, id) {
  if (pts.length < 2 || pathLength(pts) < 1) return null;
  // save/restore path pins the id so lane-graph edge ids stay stable
  const sid = id ?? net.nextId++;
  if (sid >= net.nextId) net.nextId = sid + 1;
  const a = nodeFor(net, pts[0]);
  const b = nodeFor(net, pts.at(-1));
  const seg = { id: sid, type, pts, locked, costPaid, a: a.key, b: b.key };
  net.segments.set(seg.id, seg);
  a.segs.add(seg.id);
  b.segs.add(seg.id);
  return seg;
}

// Split an existing segment at point p (p is expected to lie on it).
// Returns the two new segment ids.
export function splitSegment(net, seg, p) {
  const r = projectPointPath(p, seg.pts);
  const s = r.s;
  if (s < 0.5 || s > pathLength(seg.pts) - 0.5) return [seg.id]; // degenerate split point
  const joint = { x: r.x, z: r.z };
  const ptsA = [];
  const ptsB = [];
  let sAcc = 0;
  let inserted = false;
  for (let i = 0; i < seg.pts.length; i++) {
    if (i > 0) {
      const segLen = Math.hypot(seg.pts[i].x - seg.pts[i - 1].x, seg.pts[i].z - seg.pts[i - 1].z);
      const nextS = sAcc + segLen;
      if (!inserted && s <= nextS) {
        ptsA.push(joint);
        ptsB.push(joint);
        inserted = true;
      }
      sAcc = nextS;
    }
    if (sAcc <= s + 0.001 || !inserted) ptsA.push(seg.pts[i]);
    if (sAcc >= s - 0.001 || inserted) ptsB.push(seg.pts[i]);
  }
  net.segments.delete(seg.id);
  net.nodes.get(seg.a)?.segs.delete(seg.id);
  net.nodes.get(seg.b)?.segs.delete(seg.id);
  const total = pathLength(seg.pts) || 1;
  const fA = s / total;
  const sa = createSegment(net, ptsA, seg.type, seg.locked, seg.costPaid * fA);
  const sb = createSegment(net, ptsB, seg.type, seg.locked, seg.costPaid * (1 - fA));
  // record lineage so cars driving the old segment survive the edit
  const lin = [];
  if (sa) lin.push({ id: sa.id, s0: 0, s1: s });
  if (sb) lin.push({ id: sb.id, s0: s, s1: total });
  if (lin.length) net.lineage.set(seg.id, lin);
  return [sa?.id, sb?.id].filter(Boolean);
}

function pointOnPathInterior(p, pts, eps = EPS) {
  const r = projectPointPath(p, pts);
  if (r.d > eps) return null;
  const s = r.s, total = pathLength(pts);
  if (s < 1 || s > total - 1) return null; // endpoints handled by node merging
  return { s, x: r.x, z: r.z };
}

// Add a segment (already validated). Handles:
//  - T-connections: existing segments whose interior passes near the new endpoints are split
//  - the new polyline passing near existing nodes in its interior is split there (auto-connect)
//  - collinear overlap with the endpoint ON the existing road: the overlapping tail of the
//    existing road is absorbed (player draws onward from an interior district-street point)
// Returns created segment ids.
export function addSegment(net, spec) {
  const absorbed = [];
  if (spec.pts.length === 2) {
    const r = resolveConnection(net, spec.pts[0], spec.pts.at(-1));
    if (!r) return [];
    spec = { ...spec, pts: [r.a, r.b] };
  }
  absorbCollinearOverlaps(net, spec.pts[0], spec.pts.at(-1), absorbed);
  // 1. split existing segments at the new endpoints (T junctions)
  for (const p of [spec.pts[0], spec.pts.at(-1)]) {
    for (const seg of [...net.segments.values()]) {
      const hit = pointOnPathInterior(p, seg.pts);
      if (hit) splitSegment(net, seg, p);
    }
  }
  // 2. split the new polyline at existing nodes lying on it (auto-connect T the other way)
  let pieces = [spec.pts.map((p) => ({ x: p.x, z: p.z }))];
  for (const node of [...net.nodes.values()]) {
    const np = { x: node.x, z: node.z };
    const next = [];
    for (const piece of pieces) {
      const hit = pointOnPathInterior(np, piece);
      if (!hit) { next.push(piece); continue; }
      const r = projectPointPath(np, piece);
      const { ptsA, ptsB } = splitPtsAt(piece, { x: r.x, z: r.z });
      next.push(ptsA, ptsB);
    }
    pieces = next;
  }
  const ids = [];
  const totalLen = pieces.reduce((s, p) => s + pathLength(p), 0);
  for (const piece of pieces) {
    const cost = totalLen > 0 ? Math.round((pathLength(piece) / totalLen) * (spec.costPaid ?? 0)) : 0;
    const seg = createSegment(net, piece, spec.type, spec.locked ?? false, cost);
    if (seg) ids.push(seg.id);
  }
  // resolve absorbed pieces onto the new road so cars keep driving
  if (ids.length && absorbed.length) {
    const newSeg = net.segments.get(ids[0]);
    for (const ab of absorbed) {
      const pr = projectPointPath(ab.startPt, newSeg.pts);
      net.lineage.set(ab.oldId, [{ id: ids[0], s0: pr.s, s1: pr.s + ab.len }]);
    }
  }
  return ids;
}

// Resolve how a proposed straight segment meets collinear existing roads.
// - new START on an existing road → continuation: overlapping pieces get absorbed
//   at commit (handled in addSegment)
// - new END runs into an existing road → overshoot: the segment is trimmed back
//   to the nearest edge of the road it ran into (district roads stay intact)
// Returns { a, b } or null when the result would be degenerate.
export function resolveConnection(net, a, b) {
  for (const seg of [...net.segments.values()]) {
    if (overlapLen(a, b, seg.pts[0], seg.pts.at(-1)) <= 0.5) continue;
    const ra = projectPointPath(a, seg.pts);
    if (ra.d < EPS) continue; // start on this road → continuation, keep b
    const rb = projectPointPath(b, seg.pts);
    if (rb.d < EPS) {
      // overshoot: stop at the nearest edge of the road we ran into
      const d1 = dist(a.x, a.z, seg.pts[0].x, seg.pts[0].z);
      const d2 = dist(a.x, a.z, seg.pts.at(-1).x, seg.pts.at(-1).z);
      b = d1 <= d2 ? { x: seg.pts[0].x, z: seg.pts[0].z } : { x: seg.pts.at(-1).x, z: seg.pts.at(-1).z };
      if (dist(a.x, a.z, b.x, b.z) < CELL * 0.5) return null;
    }
  }
  return { a: { x: a.x, z: a.z }, b: { x: b.x, z: b.z } };
}

// Grow a segment's end to meet a road it visibly almost reached. Drag ends are
// constrained to lattice points, so aiming at a road and releasing short leaves
// a dead stub with a grass gap and no junction to fill it (the exact-lattice
// miss sits just outside SNAP_DIST). If the segment's own direction crosses a
// road's centerline just past the end (≤ 2.5 cells — covers one- and two-cell
// perpendicular misses (10/20 m) and 45° diagonal misses (7–21 m along the ray);
// parallel roads never cross the ray), extend the end to the crossing so
// addSegment splits the target and a real junction forms. Rendering fills the
// junction for free. Wider gaps read as deliberate stubs and stay put — the
// live preview shows exactly what will be built. Returns the (possibly
// unchanged) end point.
export function nearMissExtend(net, a, b, maxT = CELL * 2.5) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < CELL * 0.5) return { x: b.x, z: b.z };
  const ux = dx / len, uz = dz / len;
  let bestT = Infinity;
  for (const seg of net.segments.values()) {
    const pts = seg.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const px = pts[i].x, pz = pts[i].z;
      const vx = pts[i + 1].x - px, vz = pts[i + 1].z - pz;
      const cross = ux * vz - uz * vx;
      if (Math.abs(cross) < 1e-9) continue; // ray parallel to this chord
      const rx = px - b.x, rz = pz - b.z;
      const t = (rx * vz - rz * vx) / cross; // distance ahead of the end
      if (t <= 0.25 || t > maxT) continue;
      // chord parameter via projection (independent of the cross formula)
      const sl = Math.hypot(vx, vz) || 1;
      const sProj = ((b.x + ux * t - px) * vx + (b.z + uz * t - pz) * vz) / (sl * sl);
      if (sProj < 0 || sProj > 1) continue;
      if (t < bestT) bestT = t;
    }
  }
  if (!isFinite(bestT)) return { x: b.x, z: b.z };
  return { x: b.x + ux * bestT, z: b.z + uz * bestT };
}

// If the new straight segment starts ON an existing road and runs along it, the
// overlapping pieces are absorbed (the player's road replaces their continuation).
// Deleted pieces are reported in `absorbed` for car lineage tracking.
function absorbCollinearOverlaps(net, a, b, absorbed) {
  for (const seg of [...net.segments.values()]) {
    if (overlapLen(a, b, seg.pts[0], seg.pts.at(-1)) <= 0.5) continue;
    const ra = projectPointPath(a, seg.pts);
    if (!(ra.d < EPS)) continue; // only continuation draws absorb
    const total = pathLength(seg.pts);
    const rb = projectPointPath(b, seg.pts);
    let ids = [seg.id];
    if (ra.s > 1 && ra.s < total - 1) {
      ids = [...splitSegment(net, seg, a)];
    } else if (rb.d < EPS && rb.s > 1 && rb.s < total - 1) {
      ids = [...splitSegment(net, seg, b)];
    }
    for (const id of [...new Set(ids)]) {
      const s2 = net.segments.get(id);
      if (!s2) continue;
      if (overlapLen(a, b, s2.pts[0], s2.pts.at(-1)) > 0.5) {
        absorbed.push({ oldId: id, startPt: s2.pts[0], len: pathLength(s2.pts) });
        removeSegment(net, id);
      }
    }
  }
}

// Split a polyline point list into two at arc position, inserting the joint point.
function splitPtsAt(pts, joint) {
  const r = projectPointPath(joint, pts);
  const s = r.s;
  const ptsA = [], ptsB = [];
  let sAcc = 0, inserted = false;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      const segLen = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      const nextS = sAcc + segLen;
      if (!inserted && s <= nextS) { ptsA.push(joint); ptsB.push(joint); inserted = true; }
      sAcc = nextS;
    }
    if (!inserted || sAcc <= s + 0.001) ptsA.push(pts[i]);
    if (inserted || sAcc >= s - 0.001) ptsB.push(pts[i]);
  }
  return { ptsA, ptsB };
}

export function removeSegment(net, id) {
  const seg = net.segments.get(id);
  if (!seg) return false;
  net.segments.delete(id);
  for (const key of [seg.a, seg.b]) {
    const node = net.nodes.get(key);
    if (node) {
      node.segs.delete(id);
      if (node.segs.size === 0) net.nodes.delete(key);
    }
  }
  return true;
}

// Replace an existing segment's road type in place (same geometry/endpoints).
// `reverse` reverses the polyline, which chooses the traffic direction when
// the new type is one-way (a one-way builds only its dir-0 edge a→b).
// `costPaid` updates the segment's sunk cost (caller charges the upgrade).
// The old id is recorded in net.lineage so repairFleet remaps driving cars;
// cars whose direction no longer exists are re-routed by its fallback.
// Returns { id, seg, oldId, oldType, unchanged? } or null.
export function replaceSegmentType(net, id, newType, { reverse = false, costPaid = null } = {}) {
  const seg = net.segments.get(id);
  if (!seg || !ROAD_TYPES[newType]) return null;
  if (seg.type === newType && !reverse) {
    return { id: seg.id, seg, oldId: seg.id, oldType: seg.type, unchanged: true };
  }
  const oldId = seg.id;
  const oldType = seg.type;
  const pts = reverse
    ? seg.pts.slice().reverse().map((p) => ({ x: p.x, z: p.z }))
    : seg.pts;
  const locked = seg.locked;
  const paid = costPaid ?? seg.costPaid ?? 0;
  removeSegment(net, oldId);
  const newSeg = createSegment(net, pts, newType, locked, paid);
  if (!newSeg) return null;
  const total = pathLength(pts);
  net.lineage.set(oldId, [{ id: newSeg.id, s0: 0, s1: total, flip: reverse }]);
  return { id: newSeg.id, seg: newSeg, oldId, oldType };
}

// Save/restore: rebuild the network from persisted segments with their ids
// preserved, so the lane graph (built afterwards) reproduces identical edge
// ids and every saved car route stays valid. Node keys are re-derived from
// the endpoints; anchors must be re-registered via ensureAnchors afterwards.
export function restoreSegments(net, saved) {
  net.segments.clear();
  net.nodes.clear();
  net.lineage.clear();
  net.nextId = 1;
  for (const s of saved) {
    createSegment(net, s.pts, s.type, s.locked ?? false, s.costPaid ?? 0, s.id);
  }
}

// --- map building helpers -------------------------------------------------

// Build a network from straight lines, auto-splitting every proper crossing and
// T-touch so all junctions become shared nodes. lines: [{ a:{x,z}, b:{x,z}, type, locked }]
export function buildFromLines(net, lines) {
  const stack = lines.map((l) => ({
    a: { x: l.a.x, z: l.a.z }, b: { x: l.b.x, z: l.b.z },
    type: l.type, locked: l.locked ?? true,
  }));
  const out = [];
  let guard = 0;
  while (stack.length && guard++ < 5000) {
    const A = stack.pop();
    let ASplit = false;
    for (let j = 0; j < out.length && !ASplit; ) {
      const B = out[j];
      const q = segSegIntersect(A.a, A.b, B.a, B.b);
      if (!q) { j++; continue; }
      const qp = { x: q.x, z: q.z };
      const atEndA = dist(q.x, q.z, A.a.x, A.a.z) < 1e-6 || dist(q.x, q.z, A.b.x, A.b.z) < 1e-6;
      const atEndB = dist(q.x, q.z, B.a.x, B.a.z) < 1e-6 || dist(q.x, q.z, B.b.x, B.b.z) < 1e-6;
      if (atEndA && atEndB) { j++; continue; } // shared endpoint, nothing to do
      if (!atEndA) {
        // A must split at the crossing; split B too if the point is in B's interior
        if (!atEndB) {
          out.splice(j, 1);
          stack.push(...splitLine(B, qp));
        }
        stack.push(...splitLine(A, qp));
        ASplit = true;
      } else {
        // A's endpoint touches B's interior → split B only
        out.splice(j, 1);
        stack.push(...splitLine(B, qp));
      }
    }
    if (!ASplit) out.push(A);
  }
  for (const s of out) {
    addSegment(net, { pts: [s.a, s.b], type: s.type, locked: s.locked });
  }
}

// split a 2-point line into two at point q
function splitLine(line, q) {
  return [
    { a: line.a, b: q, type: line.type, locked: line.locked },
    { a: q, b: line.b, type: line.type, locked: line.locked },
  ];
}

// Ensure anchor points are junction nodes (split any segment passing through them)
// and register them per district. Returns nothing; read net.anchors.
export function ensureAnchors(net, districts) {
  for (const d of districts) {
    const keys = [];
    for (const ap of d.anchors) {
      const p = { x: ap.x, z: ap.z };
      for (const seg of [...net.segments.values()]) {
        const hit = pointOnPathInterior(p, seg.pts);
        if (hit) splitSegment(net, seg, p);
      }
      const node = nodeFor(net, p);
      keys.push(node.key);
    }
    net.anchors.set(d.name, keys);
  }
}

// --- lane graph ------------------------------------------------------------

// Build the directed lane graph from the network. Cheap enough to fully rebuild
// on every network edit (maps are small).
export function buildGraph(net) {
  const nodes = new Map();
  const edges = new Map();

  // Junction pad extent along this arm: how far the bare-asphalt intersection
  // reaches from the node center toward this edge, from every crossing arm
  // (`halfWidth(otherArm) / |sin θ|` — same geometry as the paint trim in
  // citymesh.js). Collinear continuations don't bound the pad and are skipped.
  function padExtentAtNode(net, seg, atKey) {
    const node = net.nodes.get(atKey);
    const end = net.nodes.get(atKey === seg.a ? seg.b : seg.a);
    if (!node || !end) return 0;
    const mx = end.x - node.x, mz = end.z - node.z;
    const ml = Math.hypot(mx, mz) || 1;
    let ext = 0;
    for (const sid of node.segs) {
      if (sid === seg.id) continue;
      const s2 = net.segments.get(sid);
      const otherKey = s2.a === atKey ? s2.b : s2.a;
      const op = net.nodes.get(otherKey);
      if (!op) continue;
      const dx = op.x - node.x, dz = op.z - node.z;
      const l = Math.hypot(dx, dz) || 1;
      const cross = Math.abs((mx * dz - mz * dx) / (ml * l));
      if (cross < 0.2) continue; // collinear arm — doesn't bound the pad here
      const hw = roadWidth(ROAD_TYPES[s2.type]) / 2;
      ext = Math.max(ext, Math.min(hw / cross, 60));
    }
    return ext;
  }

  // Stop-line offset for an edge ending at `toKey`: just beyond the junction
  // pad so a car held at the line keeps its whole body outside the box.
  // Edges without crossing arms fall back to the legacy 3 m offset. Clamped to
  // a third of the arm so short arms between close junctions keep a usable
  // stop line.
  function stopOffsetAtNode(net, seg, toKey, armLen) {
    const ext = padExtentAtNode(net, seg, toKey);
    if (ext <= 0) return 3;
    return Math.min(ext + 2, armLen * 0.35);
  }

  const gnode = (key) => {
    let n = nodes.get(key);
    if (!n) {
      const nn = net.nodes.get(key);
      n = {
        key, x: nn.x, z: nn.z, segs: nn.segs, out: [],
        crossing: new Map(), // carId -> movement key (inEdge>outEdge)
        _conf: new Map(),    // movement-pair conflict cache
      };
      nodes.set(key, n);
    }
    return n;
  };

  for (const seg of net.segments.values()) {
    const def = ROAD_TYPES[seg.type];
    const center = smoothPath(seg.pts, SMOOTH_R);
    const len = pathLength(center);
    // one-way roads (M7/known issue #10) build only their own-direction edge:
    // traffic flows A→B exactly as drawn — pathfinding simply never sees a
    // reverse edge, so no route can drive against it
    const dirs = def.oneway ? [0] : [0, 1];
    for (const dir of dirs) {
      const base = dir === 0 ? center : center.slice().reverse();
      const lanes = [];
      for (let li = 0; li < def.lanesPerDir; li++) {
        const pts = offsetPath(base, laneOffset(def, li));
        lanes.push({ pts, cum: pathCum(pts), length: pathLength(pts), cars: [], _mark: -1 });
      }
      const toKey = dir === 0 ? seg.b : seg.a;
      const fromKey = dir === 0 ? seg.a : seg.b;
      const padTo = padExtentAtNode(net, seg, toKey);
      const padFrom = padExtentAtNode(net, seg, fromKey);
      const edge = {
        id: `${seg.id}#${dir}`,
        segId: seg.id, dir, type: seg.type, speed: def.speed, length: len,
        from: fromKey,
        to: toKey,
        lanes,
        stopOff: stopOffsetAtNode(net, seg, toKey, len),
        // pad extent at the edge's FROM node along this segment (traffic.js's
        // junction-clear check used the reverse twin's stopOff for this; a
        // one-way road has no reverse twin, so carry it explicitly)
        stopOffFrom: stopOffsetAtNode(net, seg, fromKey, len),
        // intersection half-extents along this edge at its TO / FROM node:
        // lane-to-lane connectors start/end at the intersection boundary
        // (not at the node center inside the box), so turns curve around the
        // correct corner instead of looping through the middle
        padTo: Math.min(padTo, len * 0.35),
        padFrom: Math.min(padFrom, len * 0.35),
      };
      edges.set(edge.id, edge);
      gnode(edge.from).out.push(edge.id);
    }
  }
  // every network node must exist in the graph even without outgoing edges —
  // a one-way road's far node has none (traffic only ever arrives there), and
  // findRoute's target lookup would otherwise miss it
  for (const key of net.nodes.keys()) gnode(key);
  for (const n of nodes.values()) n.controlled = n.out.length > 2;
  // adaptive traffic lights (plan.md M2, js/core/intersections.js): qualify
  // every controlled junction and plan its axis groups — re-derived on every
  // rebuild (grants re-request after edits, nothing else needs to persist)
  for (const n of nodes.values()) initLight(n, edges);
  return { nodes, edges };
}

// --- commit (used by the build tool) -----------------------------------------

// Does sub-segment [p,q] of the new path PROPERLY cross the existing road
// (s0→s1)? True only when the path passes through the road's line (endpoints
// on opposite sides) strictly inside the road span. Merely touching (T-junction
// intent, or a sampled point grazing the line) returns null.
function pathProperCross(p, q, s0, s1) {
  const inter = segSegIntersect(p, q, s0, s1);
  if (!inter) return null;
  const dx = s1.x - s0.x, dz = s1.z - s0.z;
  const side = (pt) => (pt.x - s0.x) * dz - (pt.z - s0.z) * dx;
  const sp = side(p), sq = side(q);
  if (sp * sq >= 0) return null; // same side or on the line → touch at most
  if (dist(inter.x, inter.z, s0.x, s0.z) < 0.5 || dist(inter.x, inter.z, s1.x, s1.z) < 0.5) return null;
  return inter;
}

// Add a path (straight or curved polyline), splitting both it and any crossed
// segments at proper crossing points. Locked roads reject the build. Splits can
// create pieces other parts of the path still cross — rescan until stable.
// Returns { ids: [...] } or { error: 'reason' } (nothing was modified on error).
export function commitPath(net, pts, type, costPaid) {
  pts = pts.map((p) => ({ x: p.x, z: p.z }));
  let guard = 0;
  while (guard++ < 60) {
    let split = false;
    outer:
    for (let i = 0; i < pts.length - 1; i++) {
      for (const seg of [...net.segments.values()]) {
        const q = pathProperCross(pts[i], pts[i + 1], seg.pts[0], seg.pts.at(-1));
        if (!q) continue;
        if (seg.locked) return { error: 'Roads cannot cross district roads' };
        splitSegment(net, seg, q); // existing segment splits at the crossing
        split = true;
        break outer;
      }
    }
    if (!split) break;
  }
  return { ids: addSegment(net, { pts, type, costPaid }) };
}

// --- validation ------------------------------------------------------------

// Validate a proposed path (polyline of x/z points, straight or curved).
// Returns { ok: true, cost, length } or { ok: false, reason }.
// Rules: min length; no collinear overlap with existing roads (unless an
// endpoint lands on that road — continuation/absorb); locked roads must not
// be crossed (proper crossings of unlocked roads are allowed: commit splits);
// the new ribbon must not run on top of / alongside an existing ribbon
// (ribbon-overlap rule below).
export function validatePath(net, pts, type) {
  const def = ROAD_TYPES[type];
  const length = pathLength(pts);
  if (length < CELL * 0.5) return { ok: false, reason: 'Too short' };
  const cost = Math.round(length * def.costPerM);

  for (const seg of net.segments.values()) {
    // overlap test: how much of our path hugs the existing road?
    let near = 0;
    for (const p of pts) {
      if (projectPointPath(p, seg.pts).d < 2.5) near++;
    }
    if (near > pts.length * 0.7) {
      // unless one of the new endpoints touches this road — then the hugging
      // part is absorbed (locked tails) or trimmed (resolveConnection)
      const ra = projectPointPath(pts[0], seg.pts);
      const rb = projectPointPath(pts.at(-1), seg.pts);
      if (!(ra.d < EPS || rb.d < EPS)) return { ok: false, reason: 'Overlaps an existing road' };
      // redrawing the whole span of an existing player road is not a build action
      if (near >= pts.length * 0.9 && !seg.locked) return { ok: false, reason: 'Road already here' };
    }
  }
  // locked roads must not be crossed by any sub-segment of the new path
  for (let i = 0; i < pts.length - 1; i++) {
    for (const seg of net.segments.values()) {
      if (!seg.locked) continue;
      if (pathProperCross(pts[i], pts[i + 1], seg.pts[0], seg.pts.at(-1))) {
        return { ok: false, reason: 'Roads cannot cross district roads' };
      }
    }
  }
  const spacing = validateRibbonSpacing(net, pts, pathCum(pts), type);
  if (!spacing.ok) return spacing;
  return { ok: true, cost, length };
}

// Ribbon-spacing rule: a new road's ribbon must never run on top of or
// alongside an existing road's ribbon. Overlap between the two ribbons is
// only legitimate as a short JUNCTION CONTACT:
//  - at a proper crossing point (commit splits both into a junction), or
//  - where a candidate ENDPOINT touches the road (T junction; a collinear
//    touch is a continuation and gets absorbed by the commit logic).
// Everything else — parallel ribbons closer than half their widths, a road
// hugging alongside and diverging, shallow curve grazes — is rejected.
// Contact spans longer than ~1.5 road widths can't be a junction on the 45°
// lattice, so they are rejected too.
function validateRibbonSpacing(net, pts, cum, type) {
  const w1 = roadWidth(ROAD_TYPES[type]);
  const L = cum.at(-1);
  for (const seg of net.segments.values()) {
    const w2 = roadWidth(ROAD_TYPES[seg.type]);
    const thr = (w1 + w2) / 2 - 0.4;  // ribbon surfaces closer than this overlap
    const cap = (w1 + w2) * 1.5;      // max junction-contact span along the path
    // quick reject: segment's own bounding radius vs candidate bounding radius
    // (cheap distance prune before the sampled test)
    if (bboxDist(pts, seg.pts) > thr) continue;

    // arc positions of proper crossings with this segment
    const crossings = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const q = pathProperCross(pts[i], pts[i + 1], seg.pts[0], seg.pts.at(-1));
      if (q) crossings.push(cum[i] + dist(pts[i].x, pts[i].z, q.x, q.z));
    }
    const ra = projectPointPath(pts[0], seg.pts);
    const rb = projectPointPath(pts.at(-1), seg.pts);
    const endTouch = ra.d < EPS || rb.d < EPS;
    const collinear = overlapLen(pts[0], pts.at(-1), seg.pts[0], seg.pts.at(-1)) > 0.5;

    // contiguous spans of samples whose ribbons would overlap
    let runS = -1;
    let reject = false;
    const badRun = (s0, s1) => {
      const span = s1 - s0 + 2; // +2: sample step slack
      if (span < 1) return;     // grazing touch
      const hasCross = crossings.some((c) => c >= s0 - 2.5 && c <= s1 + 2.5);
      const touchesEnd = s0 <= 2.5 || s1 >= L - 2.5;
      if (hasCross && span <= cap) return;                              // crossing junction
      if (touchesEnd && endTouch && (span <= cap || collinear)) return; // T / continuation
      reject = true;
    };
    for (let s = 0; s <= L + 0.01; s += 2) {
      const ss = Math.min(s, L);
      const p = samplePath(pts, cum, ss);
      const overlapping = projectPointPath(p, seg.pts).d < thr;
      if (overlapping && runS < 0) runS = ss;
      else if (!overlapping && runS >= 0) { badRun(runS, ss); runS = -1; }
    }
    if (runS >= 0) badRun(runS, L);
    if (reject) return { ok: false, reason: 'Overlaps an existing road' };
  }
  return { ok: true };
}

// min distance between the bounding boxes of two polylines (cheap prune)
function bboxDist(a, b) {
  let ax0 = Infinity, ax1 = -Infinity, az0 = Infinity, az1 = -Infinity;
  for (const p of a) { ax0 = Math.min(ax0, p.x); ax1 = Math.max(ax1, p.x); az0 = Math.min(az0, p.z); az1 = Math.max(az1, p.z); }
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
  for (const p of b) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
  const dx = Math.max(0, Math.max(ax0 - bx1, bx0 - ax1));
  const dz = Math.max(0, Math.max(az0 - bz1, bz0 - az1));
  return Math.hypot(dx, dz);
}

// Validate a proposed straight segment between points a and b.
// Returns { ok: true, cost, length } or { ok: false, reason }.
export function validateSegment(net, a, b, type) {
  return validatePath(net, [a, b], type);
}

// length of collinear overlap between two segments (0 if not collinear)
function overlapLen(a1, a2, b1, b2) {
  const dax = a2.x - a1.x, daz = a2.z - a1.z;
  const dbx = b2.x - b1.x, dbz = b2.z - b1.z;
  const la = Math.hypot(dax, daz), lb = Math.hypot(dbx, dbz);
  if (la < 1e-6 || lb < 1e-6) return 0;
  const na = { x: dax / la, z: daz / la }, nb = { x: dbx / lb, z: dbz / lb };
  if (Math.abs(na.x * nb.z - na.z * nb.x) > 0.02) return 0; // not parallel
  // must also lie on the same line: perpendicular offset of b1 from a's axis
  const perp = (b1.x - a1.x) * na.z - (b1.z - a1.z) * na.x;
  if (Math.abs(perp) > 0.5) return 0;
  // projection intervals of b on a's axis
  const t1 = ((b1.x - a1.x) * na.x + (b1.z - a1.z) * na.z);
  const t2 = ((b2.x - a1.x) * na.x + (b2.z - a1.z) * na.z);
  const lo = Math.max(0, Math.min(t1, t2));
  const hi = Math.min(la, Math.max(t1, t2));
  return Math.max(0, hi - lo);
}
