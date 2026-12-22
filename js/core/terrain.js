// Terrain: deterministic height field + water. Pure JS (no three.js).
//
// Design: gentle undulation inside the play band, hard-flattened under district
// rects (so zones/roads/buildings sit flat), rim hills rising toward the map edge,
// a carved meandering river + a lake dipping below water level. All seeded —
// same map, same terrain, every load.

const WATER_Y = -1.5;

// deterministic hash → [0,1)
function hash2(ix, iz) {
  let h = ix * 374761393 + iz * 668265263;
  h = (h ^ (h >> 13)) * 1274126177;
  h = h ^ (h >> 16);
  return ((h >>> 0) % 100000) / 100000;
}

function smooth(t) { return t * t * (3 - 2 * t); }

// value noise, period-independent, smooth interpolation
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

// district rects get hard-flattened (terrain.js needs them at load)
let flatZones = []; // [{minX,minZ,maxX,maxZ}]
export function setFlatZones(rects) { flatZones = rects; }

function flattenFactor(x, z) {
  // 1 = fully flattened to y 0 (inside a district, fading out over 30 m)
  for (const r of flatZones) {
    const dx = Math.max(r.minX - x, 0, x - r.maxX);
    const dz = Math.max(r.minZ - z, 0, z - r.maxZ);
    const d = Math.hypot(dx, dz);
    if (d > 30) continue;
    return Math.max(0, 1 - d / 30);
  }
  return 0;
}

// river centerline x as a function of z (meandering, west of the play field)
function riverX(z) {
  return -210 + 18 * Math.sin(z * 0.008) + 8 * Math.sin(z * 0.021 + 1.7);
}

// carve factor for river + lake (0 = no carving, 1 = deepest channel)
function carveFactor(x, z) {
  let f = 0;
  // river channel, half-width 24
  const dxr = Math.abs(x - riverX(z));
  if (dxr < 24) f = Math.max(f, 1 - dxr / 24);
  // lake far north-east, kept clear of the interstate corridor (x=260):
  // center (420,240) puts its west edge at x≈315 (r ≈ 85–105)
  const dxl = x - 420, dzl = z - 240;
  const dl = Math.hypot(dxl, dzl);
  const r = 85 + 12 * Math.sin(z * 0.05) + 8 * Math.sin(x * 0.07);
  if (dl < r) f = Math.max(f, 1 - dl / r);
  return f;
}

export function waterLevel() { return WATER_Y; }

export function isWater(x, z) {
  return height(x, z) < WATER_Y + 0.5;
}

// --- ground mesh surface -----------------------------------------------------
// The rendered terrain is a grid mesh that SAMPLES height() at its vertices and
// linearly interpolates between them. Between samples the mesh can bulge above
// the true field, which would bury roads/zones that use height() directly.
// Everything that must sit ON the visible terrain therefore samples the same
// bilinear surface the mesh defines.

let G = null; // { size, seg, cell, heights: Float32Array }

export function setGroundGrid(size, seg, heights) {
  G = { size, seg, cell: size / seg, heights };
}

export function groundHeight(x, z) {
  if (!G) return height(x, z);
  const half = G.size / 2;
  let gx = (x + half) / G.cell;
  let gz = (z + half) / G.cell;
  gx = Math.max(0, Math.min(G.seg - 1e-6, gx));
  gz = Math.max(0, Math.min(G.seg - 1e-6, gz));
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const fx = gx - ix, fz = gz - iz;
  const w = G.seg + 1;
  const h00 = G.heights[iz * w + ix];
  const h10 = G.heights[iz * w + ix + 1];
  const h01 = G.heights[(iz + 1) * w + ix];
  const h11 = G.heights[(iz + 1) * w + ix + 1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

// distance-weighted rim: how far outside the play band (used for hills)
// M1.5 rev.3: the flat band is wider (240/260) and hills rise more gently
// (420 m ramp, max ~24 m) so the long interstate corridor stays calm
function rimFactor(x, z) {
  const dx = Math.max(0, Math.abs(x) - 240);
  const dz = Math.max(0, Math.abs(z) - 260);
  return Math.min(1, Math.hypot(dx, dz) / 420);
}

// main height function (meters)
export function height(x, z) {
  // gentle undulation — stays above water level everywhere
  const und =
    vnoise(x * 0.012, z * 0.012) * 2.2 +
    (vnoise(x * 0.004 + 7, z * 0.004 + 3) - 0.5) * 1.6;

  // rim hills toward the map edge (gentler + lower since the flat-band widening)
  const rf = rimFactor(x, z); // 0..1 blend factor
  const hillH = 10 + vnoise(x * 0.006 + 11, z * 0.006 + 5) * 14;

  // full height outside districts
  const full = und * (1 - rf) + hillH * rf;

  // inside districts the undulation is damped (70%) so districts follow the
  // terrain instead of being flat plateaus, while roads/buildings stay calm
  const damped = und * 0.3;
  const flat = flattenFactor(x, z);
  let h = full * (1 - flat) + damped * flat;

  // carve water channels down to −7.5 m
  const carve = carveFactor(x, z);
  if (carve > 0) h = h * (1 - carve) + (-7.5) * carve;

  return h;
}

// build validation helper: does the straight segment a→b cross water or get steep?
export function segmentFits(a, b) {
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
    if (isWater(x, z)) return { ok: false, reason: 'Cannot build on water' };
    const h = height(x, z);
    if (h > 9) return { ok: false, reason: 'Slope too steep to build here' };
  }
  return { ok: true };
}
