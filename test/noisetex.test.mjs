// Node tests for the procedural texture engine (noisetex.md §5, P1+P2):
// determinism (byte-equal), torus tiling exactness (col 0 ≈ col W, row 0 ≈
// row W — the world-affine road UV guarantee), per-recipe mean/sigma sanity
// bands, and the normal map contract. Run: node test/noisetex.test.mjs

import { RECIPES } from '../js/core/texrecipes.js';
import { render, stats } from '../js/core/noisetex.js';
import { makeNoise, sample, heightToNormal } from '../js/core/noise.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// 1. determinism -----------------------------------------------------------------
{
  const a = render(RECIPES.grass, 12345, 128);
  const b = render(RECIPES.grass, 12345, 128);
  const c = render(RECIPES.grass, 12346, 128);
  check('same seed ⇒ byte-equal color', Buffer.compare(Buffer.from(a.color), Buffer.from(b.color)) === 0);
  check('same seed ⇒ byte-equal height', Buffer.compare(Buffer.from(a.height.buffer), Buffer.from(b.height.buffer)) === 0);
  check('different seed ⇒ different color', Buffer.compare(Buffer.from(a.color), Buffer.from(c.color)) !== 0);
}

// 2. torus tiling: a FULL-PERIOD shift (u+1) must reproduce the same texture —
// the actual seamless-loop guarantee for world-affine road UVs. Gustavson
// simplex's rank hyperplanes (see noise.js) can add a few 8-bit units at
// measure-zero sample points, hence the small tolerance.
{
  let allTile = true;
  for (const [name, recipe] of Object.entries(RECIPES)) {
    const a = render(recipe, 2026, 96);
    const b = render(recipe, 2026, 96, { uShift: 1 });
    const c = render(recipe, 2026, 96, { vShift: 1 });
    for (let i = 0; i < a.color.length; i += 4) {
      if (Math.abs(a.color[i] - b.color[i]) > 4
        || Math.abs(a.color[i + 1] - b.color[i + 1]) > 4
        || Math.abs(a.color[i + 2] - b.color[i + 2]) > 4) { allTile = false; }
    if (Math.abs(a.height[i / 4] - c.height[i / 4]) > 0.05) { allTile = false; }
    }
  }
  check('torus tiling: full-period (u+1 / v+1) shift reproduces every recipe', allTile);
}

// 3. noise core: torus sampler tiles for any integer frequency (tolerance per
// the rank-hyperplane note — sub-visible in the tonemapped output)
{
  const noise = makeNoise(7);
  let ok = true;
  for (const freq of [2, 3, 4, 5, 7, 12]) {
    for (let k = 0; k < 200; k++) {
      const u = k / 200;
      if (Math.abs(sample(noise, u, 0.3, freq) - sample(noise, u, 1.3, freq)) > 1e-2) ok = false;
      if (Math.abs(sample(noise, 0.3, u, freq) - sample(noise, 1.3, u, freq)) > 1e-2) ok = false;
    }
  }
  check('torus sampler: sample(u+1) ≈ sample(u) for all integer freqs (≤1e-2)', ok);
}

// 4. recipe sanity bands (catches a broken tonemap going flat or clipping) ---------
{
  for (const [name, recipe] of Object.entries(RECIPES)) {
    const { color } = render(recipe, 99, 128);
    const { mean, sigma } = stats(color);
    const inMean = recipe.mean[0] <= mean[0] && mean[1] <= recipe.mean[1];
    check(`${name}: mean ${mean.map((m) => m.toFixed(0)).join('/')} in [${recipe.mean.join(', ')}]`, inMean);
    check(`${name}: sigma ${sigma.toFixed(1)} in [${recipe.sigma.join(', ')}]`,
      sigma >= recipe.sigma[0] && sigma <= recipe.sigma[1]);
  }
}

// 5. normal map contract ------------------------------------------------------------
{
  // flat height → neutral normal (128, 128, 255)
  const flat = new Float32Array(16 * 16); // all zeros
  const n = heightToNormal(flat, 16, 2);
  check('flat height ⇒ neutral normal (128,128,255)',
    n[0] === 128 && n[1] === 128 && n[2] === 255 && n[3] === 255);
  // ramp height → tilted normal (interior pixel: the wrap makes edge pixels
  // legitimately point the other way on a wrapping field)
  const ramp = new Float32Array(16 * 16).map((_, i) => (i % 16) * 16);
  const rn = heightToNormal(ramp, 16, 2);
  check('ramp height ⇒ tilted normal (interior nx < 128)', rn[(0 * 16 + 4) * 4] < 128);
  // recipe normal is byte-stable
  const a = render(RECIPES.gravel, 5, 64).normal;
  const b = render(RECIPES.gravel, 5, 64).normal;
  check('recipe normal maps are byte-stable', Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0);
}

if (failures) { console.error(`\n${failures} FAILURE(S)`); process.exit(1); }
console.log('\nnoisetex tests passed');
