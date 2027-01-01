// noisetex.js — the procedural texture renderer (noisetex.md P2). Pure core:
// render(recipe, seed) → { color: RGBA Uint8Array, height: Float32Array,
// normal: RGBA Uint8Array }. Deterministic, no three.js, no DOM — the browser
// adapter (render/proctex.js) turns the arrays into CanvasTextures; the Node
// adapter (scripts/gen-proctextures.mjs) bakes the same arrays into PNGs.
//
// The interpreter: each recipe layer evaluates a [-1,1] tileable field per
// pixel and blends into the accumulated height; the height runs through the
// recipe's tonemap into color; the height also feeds heightToNormal (bump
// maps for free, noisetex.md §3).

import { makeNoise, fbm, ridged, worley, bands, panelLines, heightToNormal, tonemap } from './noise.js';

function evalLayer(noise, layer, u, v) {
  switch (layer.type) {
    case 'fbm': {
      if (layer.warp) {
        // domain warp by two integer-frequency fields (stays tileable)
        const wu = u + layer.warp * 0.5 * fbm(noise, u, v, { freq: 3, octaves: 3 });
        const wv = v + layer.warp * 0.5 * fbm(noise, u + 0.37, v + 0.61, { freq: 3, octaves: 3 });
        return fbm(noise, wu - Math.floor(wu), wv - Math.floor(wv), layer);
      }
      return fbm(noise, u, v, layer);
    }
    case 'ridged': return ridged(noise, u, v, layer);
    case 'worley': return worley(noise, u, v, layer);
    case 'bands': return bands(noise, u, v, layer);
    case 'lines': return panelLines(u, layer.count ?? 6, layer.softness ?? 0.08);
    default: throw new Error(`unknown layer type: ${layer.type}`);
  }
}

function blendInto(h, layer, value) {
  const scaled = value * layer.amp;
  switch (layer.blend ?? 'add') {
    case 'add': return h + scaled;
    case 'max': return Math.max(h, scaled);
    case 'mul': return h * (1 + scaled * 0.5);
    default: throw new Error(`unknown blend: ${layer.blend}`);
  }
}

export function render(recipe, seed, size = recipe.size, { uShift = 0, vShift = 0 } = {}) {
  const noise = makeNoise(seed);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // uShift/vShift add whole periods (u+1) — the torus ops, the periodic
      // Worley grid and the pattern helpers are all exactly periodic, so a
      // full-period shift re-samples the same field (used by the tiling test)
      const u = x / size + uShift, v = y / size + vShift;
      let h = 0;
      for (const layer of recipe.layers) {
        h = blendInto(h, layer, evalLayer(noise, layer, u, v));
      }
      height[y * size + x] = h;
    }
  }
  // height → color via the tonemap ([-1,1] input expected)
  const color = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const [r, g, b] = tonemapStops(recipe.tonemap, height[i]);
    color[i * 4] = r; color[i * 4 + 1] = g; color[i * 4 + 2] = b; color[i * 4 + 3] = 255;
  }
  const normal = heightToNormal(height, size, recipe.normalStrength ?? 2);
  return { color, height, normal, size };
}

function tonemapStops(tm, t) {
  const [r, g, b] = tonemap(tm.stops, { contrast: tm.contrast, gamma: tm.gamma }, t);
  return [Math.round(r), Math.round(g), Math.round(b)];
}

// Simple statistics for the test suite's per-recipe sanity bands: per-channel
// mean + pooled sigma of the color buffer (RGB only).
export function stats(color) {
  const n = color.length / 4;
  const sum = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    sum[0] += color[i * 4]; sum[1] += color[i * 4 + 1]; sum[2] += color[i * 4 + 2];
  }
  const mean = sum.map((s) => s / n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 3; ch++) {
      const d = color[i * 4 + ch] - mean[ch];
      sq += d * d;
    }
  }
  return { mean, sigma: Math.sqrt(sq / (n * 3)) };
}
