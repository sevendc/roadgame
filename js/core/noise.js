// noise.js — the procedural texture engine's noise core (noisetex.md P1).
// Pure, deterministic, Node-testable. NO three.js, NO DOM.
//
// Building blocks:
//   - seeded 4D simplex (simplex-noise, perm table from our mulberry32)
//   - TILEABLE 2D sampling on the 4D torus: (u, v) → noise4D on two circles —
//     the property that makes world-affine road UVs seamless everywhere
//     (z-fighting doctrine: u=(x+z)/7, v=(x−z)/7 wraps on any plane)
//   - fBm (tileable by construction: integer frequency multiples stay on the
//     same torus), ridged variant, domain warp, tileable Worley (F1 speckle)
//   - pattern helpers: warped bands / lines / grids (cliff strata, facade panels)
//   - tonemap: ramp stops + gamma/contrast/gain — recipe color shaping
//   - heightToNormal: sobel on the height channel (bump maps for free)
//
// Determinism: every entry point takes an integer seed; same seed ⇒ same bytes
// (asserted byte-equal in test/noisetex.test.mjs). Cross-engine float drift in
// cos/sin is owned by the Node tests (risk §6): browsers are treated as
// visually equal, never byte-asserted.

// NOTE on discontinuities: Gustavson-style simplex (what `simplex-noise`
// implements) ranks local coordinates with strict `>` comparisons, so the
// field has measure-zero jump hyperplanes where two unskewed local coords are
// exactly equal (measured jump ≈ 5.6e-4 of the [-1,1] range ⇒ ≤ ~2 8-bit units
// after a typical tonemap — invisible). Torus sampling can straddle such a
// hyperplane with a 1-ulp input difference, so exact byte equality across a
// period is impossible in general; test/noisetex.test.mjs therefore asserts
// wrap equality within a small tolerance, and the Node tests own determinism
// byte-exactly (same inputs ⇒ same bytes, which IS guaranteed).

import { createNoise4D } from 'simplex-noise';
import { mulberry32 } from './math2d.js';

export const TAU = Math.PI * 2;

// Seeded 4D simplex. `random` defaults to mulberry32(seed) — the one PRNG.
export function makeNoise(seed) {
  return createNoise4D(mulberry32(seed >>> 0));
}

// Sample a tileable 2D field at (u, v) ∈ [0, 1)² through the 4D torus:
// two circles of radius R embedded in 4D. Tileable by construction; R
// (torusRadius) trades feature softness against torus curvature — 1.0 is a
// good default for feature scales we use (freq ≥ 2 per tile).
export function sample(noise, u, v, freq, radius = 1.0) {
  const a = u * freq * TAU, b = v * freq * TAU;
  return noise(Math.cos(a) * radius, Math.sin(a) * radius, Math.cos(b) * radius, Math.sin(b) * radius);
}

// Fractal Brownian motion over the tileable sampler. octaves ≥ 1; each octave
// doubles the frequency (stays tileable — integer multiples), amplitude × gain.
export function fbm(noise, u, v, { freq = 4, octaves = 4, gain = 0.5, radius = 1.0 } = {}) {
  let sum = 0, amp = 1, f = freq, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += sample(noise, u, v, f, radius) * amp;
    norm += amp;
    amp *= gain;
    f *= 2;
  }
  return sum / norm; // roughly [-1, 1]
}

// Ridged fBm: sharp crests (1 − |n|), octave-weighted — mountains, strata.
export function ridged(noise, u, v, { freq = 4, octaves = 4, gain = 0.5, radius = 1.0 } = {}) {
  let sum = 0, amp = 1, f = freq, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += (1 - Math.abs(sample(noise, u, v, f, radius))) * amp;
    norm += amp;
    amp *= gain;
    f *= 2;
  }
  return (sum / norm) * 2 - 1; // back to roughly [-1, 1]
}

// Domain warp: offset (u, v) by two tileable fields before sampling `sampleFn`.
// Warp fields use integer-frequency multiples of the base → still tileable.
export function warped(noise, u, v, warpAmp, inner) {
  const wu = u + warpAmp * sample(noise, u, v, 3) * 0.5;
  const wv = v + warpAmp * sample(noise, u + 0.37, v + 0.61, 3) * 0.5;
  return inner(wu - Math.floor(wu), wv - Math.floor(wv));
}

// Tileable Worley: cellular speckle on an N×N periodic grid. Feature points
// are hashed per cell (deterministic via mulberry32 on the cell hash).
// opts: { cells, warp, power, edge }:
//   edge=false (default) — F1 peaks at the feature points (speckle dots);
//   edge=true — F2−F1: cell INTERIORS are bright, dark cracks at the borders
//   (stones-and-gaps — the gravel look; polka dots were the F1 failure mode);
//   warp offsets the sample point by a tileable fBm (angular clasts);
//   power sharpens via |val|^power before the sign remap.
export function worley(noise, u, v, { cells = 16, warp = 0, power = 1, edge = false } = {}) {
  let uu = u, vv = v;
  if (warp) {
    uu += warp * 0.5 * fbm(noise, u, v, { freq: 5, octaves: 3 });
    vv += warp * 0.5 * fbm(noise, u + 0.37, v + 0.61, { freq: 5, octaves: 3 });
  }
  const N = cells;
  const gx = uu * N, gy = vv * N;
  const cx = Math.floor(gx), cy = Math.floor(gy);
  let f1 = Infinity, f2 = Infinity;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cellX = cx + ox, cellY = cy + oy;
      // per-cell feature point from a hash of the WRAPPED cell coords
      const h = (Math.imul(((cellX % N) + N) % N, 0x27d4eb2d)
        ^ Math.imul(((cellY % N) + N) % N, 0x9e3779b1)) >>> 0;
      const rng = mulberry32(h);
      const fx = cellX + rng(), fy = cellY + rng();
      const dx = fx - gx, dy = fy - gy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
  }
  let val = edge
    ? Math.min((f2 - f1) / 0.45, 1) * 2 - 1 // cell interiors bright, cracks dark
    : 1 - Math.min(f1 / 0.75, 1) * 2;       // ≈ [−1, 1], speckle peaks at points
  if (power !== 1) val = Math.sign(val) * Math.pow(Math.abs(val), power);
  return val;
}

// Warped horizontal bands (cliff strata): sine of the v axis, warped by fBm.
export function bands(noise, u, v, { freq = 14, warpAmp = 0.06, warpFreq = 5, bias = 0 } = {}) {
  const w = warpAmp * fbm(noise, u, v, { freq: warpFreq, octaves: 3 });
  return Math.sin((v + w + bias) * freq * TAU);
}

// Vertical panel lines (facade): distance to the nearest line of `count`
// columns, softened; 0 at a line center, −1 between columns.
export function panelLines(u, count = 6, softness = 0.08) {
  const x = u * count;
  const d = Math.abs(x - Math.floor(x + 0.5)); // distance to column center
  return 1 - Math.min(d / softness, 1) * 2;
}

// Tonemap: ramp stops (position in [0,1] → [r,g,b] 0–255) + gamma/contrast.
// contrast 1 = linear; >1 steepens around 0.5, <1 flattens. gamma is the
// output exponent (1 = none). Returns [r, g, b] floats 0–255.
export function tonemap(stops, { contrast = 1, gamma = 1 } = {}, t) {
  const x = Math.min(1, Math.max(0, (t + 1) / 2)); // [-1,1] → [0,1]
  let c = 0.5 + (x - 0.5) * contrast; // steepen around mid
  c = Math.min(1, Math.max(0, c));
  c = Math.pow(c, gamma);
  // ramp: piecewise-linear between stops (stops sorted by position)
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i], [p1, c1] = stops[i + 1];
    if (c <= p0) return c0;
    if (c <= p1) {
      const k = (c - p0) / (p1 - p0);
      return [
        c0[0] + (c1[0] - c0[0]) * k,
        c0[1] + (c1[1] - c0[1]) * k,
        c0[2] + (c1[2] - c0[2]) * k,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

// Height channel → tangent-space normal (RGBA Uint8Array, tangent +Y up).
// strength in "bump height pixels"; sobel on the wrapping height field
// (wraps indices — the height channel tiles exactly like the color).
export function heightToNormal(height, size, strength = 2) {
  const out = new Uint8Array(size * size * 4);
  const at = (x, y) => height[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) / 255;
      const dy = (at(x, y + 1) - at(x, y - 1)) / 255;
      let nx = -dx * strength, ny = -dy * strength, nz = 1;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= len; ny /= len; nz /= len;
      const i = (y * size + x) * 4;
      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}
