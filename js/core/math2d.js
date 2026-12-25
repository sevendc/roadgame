// 2D math helpers + grid constants. Pure JS (no three.js) so core logic runs in Node tests.
// World coords are (x, z) on the ground plane; y is up (three.js convention).

export const CELL = 10; // grid cell size in meters — all road vertices snap to this lattice

export function quantize(x, z) {
  return `${Math.round(x / CELL)}:${Math.round(z / CELL)}`;
}

export function gridPoint(x, z) {
  return { x: Math.round(x / CELL) * CELL, z: Math.round(z / CELL) * CELL };
}

export function dist(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

// 2D cross product in the xz plane
function cross(px, pz, qx, qz) {
  return px * qz - pz * qx;
}

// Segment-segment intersection. Returns { x, z, t, u } with t,u in [0,1], or null.
export function segSegIntersect(a1, a2, b1, b2) {
  const dax = a2.x - a1.x, daz = a2.z - a1.z;
  const dbx = b2.x - b1.x, dbz = b2.z - b1.z;
  const den = cross(dax, daz, dbx, dbz);
  if (Math.abs(den) < 1e-9) return null; // parallel; collinear overlap handled elsewhere
  const ox = b1.x - a1.x, oz = b1.z - a1.z;
  const t = cross(ox, oz, dbx, dbz) / den;
  const u = cross(ox, oz, dax, daz) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a1.x + t * dax, z: a1.z + t * daz, t, u };
}

// Closest point on segment ab to p. Returns { t, x, z, d }.
export function projectPointSeg(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const L2 = dx * dx + dz * dz;
  let t = L2 > 1e-9 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a.x + t * dx, z = a.z + t * dz;
  return { t, x, z, d: Math.hypot(p.x - x, p.z - z) };
}

// Closest point on a polyline. Returns { d, x, z, s } where s = arc length along the polyline.
export function projectPointPath(p, pts) {
  let best = { d: Infinity, x: 0, z: 0, s: 0 };
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const r = projectPointSeg(p, pts[i], pts[i + 1]);
    if (r.d < best.d) {
      const segLen = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
      best = { d: r.d, x: r.x, z: r.z, s: s + r.t * segLen };
    }
    s += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
  }
  return best;
}

// Cumulative arc lengths for a polyline: cum[i] = length of pts[0..i]
export function pathCum(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  return cum;
}

export function pathLength(pts) {
  return pathCum(pts).at(-1) ?? 0;
}

// Sample position + unit tangent on a polyline at arc length s (clamped).
export function samplePath(pts, cum, s) {
  const total = cum.at(-1);
  if (s <= 0) {
    const dx = pts[1].x - pts[0].x, dz = pts[1].z - pts[0].z;
    const l = Math.hypot(dx, dz) || 1;
    return { x: pts[0].x, z: pts[0].z, tx: dx / l, tz: dz / l };
  }
  if (s >= total) {
    const n = pts.length;
    const dx = pts[n - 1].x - pts[n - 2].x, dz = pts[n - 1].z - pts[n - 2].z;
    const l = Math.hypot(dx, dz) || 1;
    return { x: pts[n - 1].x, z: pts[n - 1].z, tx: dx / l, tz: dz / l };
  }
  // binary search for the segment containing s
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid; else hi = mid;
  }
  const segLen = cum[lo + 1] - cum[lo] || 1;
  const f = (s - cum[lo]) / segLen;
  const dx = pts[lo + 1].x - pts[lo].x, dz = pts[lo + 1].z - pts[lo].z;
  return {
    x: pts[lo].x + f * dx,
    z: pts[lo].z + f * dz,
    tx: dx / segLen,
    tz: dz / segLen,
  };
}

// Circular arc through the chord a→b, bulging `bend` meters to the RIGHT of
// travel (negative = left). Returns sampled points (endpoints exact), or null
// when the bend is too small to be worth curving (caller draws straight).
// Used for curved road segments (M1.5): the bend is chosen with the mouse wheel
// while dragging; the arc becomes an ordinary polyline segment on commit.
export function arcPoints(a, b, bend, maxStep = 2.5) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const L = Math.hypot(dx, dz);
  if (L < 1e-6 || Math.abs(bend) < 0.75) return null;
  const nx = -dz / L, nz = dx / L; // right of travel
  const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
  // circle center on the chord's perpendicular bisector; apex (M + n·bend) lies
  // on the minor arc as long as |bend| < L/2 (the build tool clamps to 0.45·L)
  const tc = (bend * bend - (L / 2) * (L / 2)) / (2 * bend);
  const R = Math.abs(bend - tc);
  const cx = mx + nx * tc, cz = mz + nz * tc;
  const a0 = Math.atan2(a.z - cz, a.x - cx);
  let d = Math.atan2(b.z - cz, b.x - cx) - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const arcLen = Math.abs(d) * R;
  const n = Math.max(8, Math.min(90, Math.ceil(arcLen / maxStep)));
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const t = a0 + (d * k) / n;
    pts.push({ x: cx + Math.cos(t) * R, z: cz + Math.sin(t) * R });
  }
  pts[0] = { x: a.x, z: a.z };     // kill float drift: endpoints must be exact
  pts[n] = { x: b.x, z: b.z };     // (they become quantized graph nodes)
  return pts;
}

// Polyline with corners rounded (quadratic bezier at interior vertices).
export function smoothPath(pts, radius = 4) {
  if (pts.length <= 2) return pts.map((p) => ({ x: p.x, z: p.z }));
  const out = [{ x: pts[0].x, z: pts[0].z }];
  for (let i = 1; i < pts.length - 1; i++) {
    const v = pts[i], a0 = pts[i - 1], b0 = pts[i + 1];
    const l1 = Math.hypot(v.x - a0.x, v.z - a0.z);
    const l2 = Math.hypot(b0.x - v.x, b0.z - v.z);
    let d1x = (v.x - a0.x) / (l1 || 1), d1z = (v.z - a0.z) / (l1 || 1);
    let d2x = (b0.x - v.x) / (l2 || 1), d2z = (b0.z - v.z) / (l2 || 1);
    const dot = d1x * d2x + d1z * d2z;
    if (dot > 0.999) { out.push({ x: v.x, z: v.z }); continue; } // collinear, no curve
    const d = Math.min(radius, l1 * 0.5, l2 * 0.5);
    const ax = v.x - d1x * d, az = v.z - d1z * d;
    const bx = v.x + d2x * d, bz = v.z + d2z * d;
    const STEPS = 4;
    for (let k = 0; k <= STEPS; k++) {
      const t = k / STEPS;
      const it = 1 - t;
      // quadratic bezier: (it^2)a + 2it t v + t^2 b
      out.push({
        x: it * it * ax + 2 * it * t * v.x + t * t * bx,
        z: it * it * az + 2 * it * t * v.z + t * t * bz,
      });
    }
  }
  out.push({ x: pts.at(-1).x, z: pts.at(-1).z });
  return out;
}

// Offset a polyline laterally by d meters to the right of travel direction (right-hand traffic).
export function offsetPath(pts, d) {
  const n = pts.length;
  if (n < 2) return pts.map((p) => ({ x: p.x, z: p.z }));
  const out = new Array(n);
  const norms = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
    const l = Math.hypot(dx, dz) || 1;
    // right of heading (dx, dz) is (-dz, dx) in the xz plane (y up, north = -z)
    norms.push({ x: -dz / l, z: dx / l });
  }
  for (let i = 0; i < n; i++) {
    let nx, nz;
    if (i === 0) { nx = norms[0].x; nz = norms[0].z; }
    else if (i === n - 1) { nx = norms.at(-1).x; nz = norms.at(-1).z; }
    else {
      const a = norms[i - 1], b = norms[i];
      const l = Math.hypot(a.x + b.x, a.z + b.z) || 1;
      nx = (a.x + b.x) / l; nz = (a.z + b.z) / l;
    }
    out[i] = { x: pts[i].x + nx * d, z: pts[i].z + nz * d };
  }
  return out;
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// Deterministic seeded RNG (mulberry32). Same seed ⇒ same sequence, so
// procedural content (terrain, trees, buildings) is reproducible run to run.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
