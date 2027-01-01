#!/usr/bin/env node
// gen-proctextures.mjs — Node adapter for the procedural texture factory
// (noisetex.md P2): bakes every recipe (js/core/texrecipes.js, via the same
// js/core/noisetex.js render() the browser will use at boot) into PNGs for
// offline eyeballing / regression baselines.
//
// Usage:
//   node scripts/gen-proctextures.mjs [--seed N] [--out art/proctex] [--tilecheck]
//
// --tilecheck additionally writes each recipe tiled 2×2 so seams are easy to
// eyeball (the old PNG set's trick, minus the crossfading — torus sampling is
// seamless by construction).

import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { RECIPES } from '../js/core/texrecipes.js';
import { render } from '../js/core/noisetex.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i === -1) return def;
  argv.splice(i, 1); // remove the flag
  const v = argv[i];
  if (v === undefined) return true; // bare flag
  argv.splice(i, 1); // remove the value
  return v;
};
const seed = Number(opt('--seed', 2026)) >>> 0;
const outDir = path.join(ROOT, String(opt('--out', 'art/proctex')));
const tilecheck = opt('--tilecheck', false) !== false;

mkdirSync(outDir, { recursive: true });

function writePng(file, color, size) {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < size * size * 4; i++) png.data[i] = color[i];
  writeFileSync(file, PNG.sync.write(png));
}

// tiled 2×2 so seams are easy to eyeball
function writeTiledPng(file, color, size) {
  const png = new PNG({ width: size * 2, height: size * 2 });
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const src = (y * size + x) * 4;
          const dst = ((ty * size + y) * size * 2 + (tx * size + x)) * 4;
          for (let ch = 0; ch < 4; ch++) png.data[dst + ch] = color[src + ch];
        }
      }
    }
  }
  writeFileSync(file, PNG.sync.write(png));
}

console.log(`[proctex] baking seed ${seed} → ${path.relative(ROOT, outDir)}`);
for (const [name, recipe] of Object.entries(RECIPES)) {
  const t0 = Date.now();
  const { color, size } = render(recipe, seed);
  writePng(path.join(outDir, `${name}.png`), color, size);
  if (tilecheck) writeTiledPng(path.join(outDir, `${name}-2x2.png`), color, size);
  console.log(`  ${name}: ${size}² in ${Date.now() - t0} ms`);
}
console.log(`[proctex] done — review the PNGs, then P3 swaps them into the runtime`);
