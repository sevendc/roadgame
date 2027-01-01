// proctex.js — browser adapter for the procedural texture factory
// (noisetex.md P3/P4). Replaces every TextureLoader path: textures are
// RENDERED at boot from the recipes (js/core/texrecipes.js) via the same pure
// renderer (js/core/noisetex.js) the Node baker uses — no PNG assets.
//
// Boot strategy: consumers get a real THREE.CanvasTexture immediately, filled
// with the recipe's mid-tonemap color; the actual bake runs one recipe per
// idle slice and flips the textures when done (needsUpdate). ~0.5 s per 512²
// recipe, so the whole set pops in over the first ~2 s without blocking boot.
//
// Seeds: fixed default per recipe (identical look every boot; ?seed=N bug
// reports stay pixel-stable) with a `?texseed=N` URL override for variation.
//
// P4: every recipe ships a normal map derived from its height channel
// (bump-for-free); setBump() registers materials so the ⚙ "Bump maps" toggle
// can attach/detach them live (off = zero cost).

import * as THREE from 'three';
import { RECIPES } from '../core/texrecipes.js';
import { render } from '../core/noisetex.js';

// per-recipe default seeds: hash of the name — stable across boots/engines
function defaultSeed(name) {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = (Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0);
  return h >>> 0;
}
const texUrlSeed = typeof location !== 'undefined'
  ? Number(new URLSearchParams(location.search).get('texseed')) || null
  : null;
export function recipeSeed(name) {
  return texUrlSeed ?? defaultSeed(name);
}

const texState = new Map(); // name -> { recipe, baked, color, normal, users:Set }
const pending = [];
let pumping = false;
const bumpMaterials = new Set(); // { material, name, scale }
let bumpOn = true;

function entry(name) {
  let e = texState.get(name);
  if (!e) {
    e = { recipe: RECIPES[name], baked: false, color: null, normal: null, users: new Set() };
    if (!e.recipe) throw new Error(`no such recipe: ${name}`);
    texState.set(name, e);
    pending.push(name);
    pump();
  }
  return e;
}

function pump() {
  if (pumping || !pending.length) return;
  pumping = true;
  const step = () => {
    pumping = false;
    const name = pending.shift();
    if (!name) return;
    const e = texState.get(name);
    const { color, normal } = render(e.recipe, recipeSeed(name));
    e.color = color;
    e.normal = normal;
    e.baked = true;
    for (const tex of e.users) {
      applyColor(tex, e);
      tex.needsUpdate = true;
    }
    if (e.normalTex) applyNormal(e);
    for (const u of bumpMaterials) applyBump(u);
    if (pending.length) {
      pumping = true;
      (typeof requestIdleCallback === 'function'
        ? requestIdleCallback(() => step(), { timeout: 200 })
        : setTimeout(step, 16));
    }
  };
  (typeof requestIdleCallback === 'function'
    ? requestIdleCallback(() => step(), { timeout: 200 })
    : setTimeout(step, 0));
}

function placeholderColor(recipe) {
  // mid-tonemap color: the bake's own palette, so the pre-bake frames match
  const stops = recipe.tonemap.stops;
  const mid = stops[Math.floor(stops.length / 2)][1];
  return [mid[0], mid[1], mid[2], 255];
}

function applyColor(tex, e) {
  const ctx = tex.image.getContext('2d');
  const img = new ImageData(new Uint8ClampedArray(e.color), e.recipe.size, e.recipe.size);
  ctx.putImageData(img, 0, 0);
}

// ---- public -------------------------------------------------------------------
// Color texture for a recipe name ('grass', 'asphalt', …) — usable immediately,
// transparently swapped when the bake lands. repeat/mirroring can be set by the
// caller afterwards (CanvasTexture behaves like any Texture).
export function procTexture(name) {
  const e = entry(name);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = e.recipe.size;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; // color-space discipline (risk §4)
  tex.wrapS = tex.wrapT = e.recipe.wrap === 'repeat' ? THREE.RepeatWrapping : THREE.MirroredRepeatWrapping;
  // placeholder fill until the bake lands
  const ctx = canvas.getContext('2d');
  const [r, g, b, a] = placeholderColor(e.recipe);
  ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
  ctx.fillRect(0, 0, e.recipe.size, e.recipe.size);
  e.users.add(tex);
  if (e.baked) { applyColor(tex, e); tex.needsUpdate = true; }
  return tex;
}

// Normal map for a recipe (linear color space — normal maps are data).
// Returns null until/unless the recipe exists; baking piggybacks on the color.
export function procNormal(name) {
  const e = entry(name);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = e.recipe.size;
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = e.recipe.wrap === 'repeat' ? THREE.RepeatWrapping : THREE.MirroredRepeatWrapping;
  e.normalTex = tex;
  if (e.baked) applyNormal(e);
  return tex;
}

function applyNormal(e) {
  const ctx = e.normalTex.image.getContext('2d');
  const img = new ImageData(new Uint8ClampedArray(e.normal), e.recipe.size, e.recipe.size);
  ctx.putImageData(img, 0, 0);
  e.normalTex.needsUpdate = true;
}

// Register a material for the bump-map toggle (P4): attaches the recipe's
// normal map when bump is on, detaches (zero cost) when off. scale = normalScale.
export function setBump(material, name, scale = 1) {
  const user = { material, name, scale };
  bumpMaterials.add(user);
  applyBump(user);
  return user;
}

function applyBump(user) {
  const e = texState.get(user.name);
  if (!e) return;
  const on = bumpOn && e.normalTex && e.baked;
  user.material.normalMap = on ? e.normalTex : null;
  user.material.normalScale = new THREE.Vector2(user.scale, user.scale);
  user.material.needsUpdate = true;
}

// The ⚙ "Bump maps" toggle (P4) — live-applies to every registered material.
export function setBumpMaps(on) {
  bumpOn = !!on;
  for (const u of bumpMaterials) applyBump(u);
}
export function bumpMapsOn() { return bumpOn; }
