// Modular, seeded building factory — pure JS (no three.js), so Node tests can
// exercise it directly (test/houses.test.mjs).
//
// Every create*() returns a building SPEC in LOCAL space:
//   { parts: [...], footprint: { w, l } }
// origin = building center at ground level, y up, +z = front face.
// A part is a primitive descriptor:
//   { kind: 'box' | 'pyramid' | 'gable' | 'cyl',
//     mat:  'wall' | 'trim' | 'roof' | 'glass' | 'lit' | 'metal' | 'door' | 'concrete',
//     pos:  [x, y, z] — part CENTER,
//     size: [sx, sy, sz] — full extents; for 'cyl' = [diameter, height, diameter],
//     rot:  extra Y-rotation in radians (default 0),
//     color: hex tint or null (renderer defaults to white) }
//
// js/render/citymesh.js transforms parts into world space and merges them into
// a handful of InstancedMesh pools keyed by (kind, mat), so hundreds of
// visually distinct buildings cost only ~8 draw calls.
//
// Same (params, seed) ⇒ same building. Different seeds vary roof shape, window
// mix, porch style, chimney / dormer / AC placement, and so on. Adding a new
// building type = one more create*() here; the renderer needs no changes.

import { mulberry32 } from '../core/math2d.js';

const pickOne = (arr, rng) => arr[(rng() * arr.length) | 0];

// --- palettes ------------------------------------------------------------------

const WALLS = [0xd9b38c, 0xc9d4c5, 0xd9c9a3, 0xb8c9d4, 0xd4b8b8, 0xe0d6c2, 0xbfd0dd, 0xdcc7b0];
const BRICKS = [0xa9664a, 0xb98263, 0x9c7a5b, 0xb5876b, 0x8f5f4a];
const ROOFS = [0x8a4a3a, 0x7a4438, 0x6e4a3e, 0x4e5560, 0x5d6b5e, 0x6b5344];
const TRIMS = [0xf1ece2, 0xe6e0d2, 0xdde4e6, 0xf4efe6];
const DOORS = [0x6b4a35, 0x4a5d6b, 0x7a3b32, 0x3f4a3a, 0x8a6a3e];
const SHUTTERS = [0x5d7260, 0x62707e, 0x7a5a4a, 0x4f5d66];
const AWNINGS = [0x7a4a3a, 0x4a6a5d, 0x4a5d7a, 0x8a6a3e];
const INDUSTRIAL = [0x9aa4ac, 0x8a939c, 0xa3a8ad, 0x8f9aa8, 0xa8aeb4];
const COMMERCIAL = [0x9fc4c0, 0xcfd8dc, 0xb8cfd9, 0xd9d0c0, 0xa8b8c4];
const CONCRETE = 0x9b968c;
const CHIMNEY = 0x8f6f58;

// --- part helpers ----------------------------------------------------------------

function part(kind, mat, pos, size, opts = {}) {
  return { kind, mat, pos, size, rot: opts.rot ?? 0, color: opts.color ?? null };
}

// One window: trim frame + glass pane (both proud of the wall by distinct
// offsets so nothing z-fights), optional shutter pair.
// o.face: '+z'|'-z'|'+x'|'-x' (outward normal); o.u: coordinate along the wall;
// o.y: window center height; o.d: distance from house center to the wall plane
// along the face normal; o.lit / o.shutters: booleans.
function addWindow(parts, o) {
  const frame = part('box', 'trim', null, null, { color: o.frame ?? null });
  const glass = part('box', o.lit ? 'lit' : 'glass', null, null);
  const dz = o.face[1] === 'z';
  const coord = (proud) => (o.face[0] === '+' ? o.d + proud : -(o.d + proud));
  frame.pos = dz ? [o.u, o.y, coord(0.055)] : [coord(0.055), o.y, o.u];
  frame.size = dz ? [o.w + 0.16, o.h + 0.16, 0.09] : [0.09, o.h + 0.16, o.w + 0.16];
  glass.pos = dz ? [o.u, o.y, coord(0.085)] : [coord(0.085), o.y, o.u];
  glass.size = dz ? [o.w, o.h, 0.05] : [0.05, o.h, o.w];
  parts.push(frame, glass);
  if (o.shutters) {
    for (const s of [-1, 1]) {
      const u = o.u + s * (o.w / 2 + 0.16);
      parts.push(part('box', 'trim',
        dz ? [u, o.y, coord(0.03)] : [coord(0.03), o.y, u],
        dz ? [0.14, o.h + 0.12, 0.05] : [0.05, o.h + 0.12, 0.14],
        { color: o.shutter ?? null }));
    }
  }
}

// Entry door (+ optional threshold step). o.base: floor height at the door
// (porch slabs raise it).
function addDoor(parts, o) {
  const base = o.base ?? 0;
  const h = o.h ?? 2.0;
  const dz = o.face[1] === 'z';
  const coord = (proud) => (o.face[0] === '+' ? o.d + proud : -(o.d + proud));
  parts.push(part('box', 'door',
    dz ? [o.u, base + h / 2, coord(0.05)] : [coord(0.05), base + h / 2, o.u],
    dz ? [0.95, h, 0.1] : [0.1, h, 0.95],
    { color: o.color ?? null }));
  if (o.step !== false) {
    const c = coord(0.45);
    parts.push(part('box', 'concrete',
      dz ? [o.u, 0.09, c] : [c, 0.09, o.u],
      dz ? [1.4, 0.18, 0.9] : [0.9, 0.18, 1.4],
      { color: CONCRETE }));
  }
}

// AC compressor: box body + fan shroud ring + dark hub, sitting at height o.y.
function addACUnit(parts, o) {
  const s = o.s ?? 0.65;
  parts.push(part('box', 'metal', [o.x, o.y + s * 0.35, o.z], [s, s * 0.7, s], { color: 0xc3cad0 }));
  parts.push(part('cyl', 'metal', [o.x, o.y + s * 0.7 + 0.04, o.z], [s * 0.62, 0.08, s * 0.62], { color: 0x5f666c }));
  parts.push(part('cyl', 'metal', [o.x, o.y + s * 0.7 + 0.06, o.z], [s * 0.42, 0.04, s * 0.42], { color: 0x22262b }));
}

// Parapet rim on a flat roof; o.top = height of the roof surface.
function addParapet(parts, o) {
  const { w, l, top, color } = o;
  const t = 0.28, h = 0.5;
  parts.push(part('box', 'trim', [0, top + h / 2, l / 2 - t / 2], [w, h, t], { color }));
  parts.push(part('box', 'trim', [0, top + h / 2, -l / 2 + t / 2], [w, h, t], { color }));
  parts.push(part('box', 'trim', [w / 2 - t / 2, top + h / 2, 0], [t, h, l - t * 2], { color }));
  parts.push(part('box', 'trim', [-w / 2 + t / 2, top + h / 2, 0], [t, h, l - t * 2], { color }));
}

// Masonry chimney rising from inside the roof; clears the slope at (cx, cz).
function addChimney(parts, o) {
  const top = o.top;
  parts.push(part('box', 'wall', [o.x, top / 2, o.z], [0.55, top, 0.55], { color: CHIMNEY }));
  parts.push(part('box', 'trim', [o.x, top + 0.07, o.z], [0.72, 0.15, 0.72], { color: 0x6f6259 }));
}

// --- house styles ------------------------------------------------------------------

// Small pitched-roof home: full front porch with posts, shutters, chimney,
// optional roof dormer.
export function createCottage(width, length, seed) {
  const rng = mulberry32(seed);
  const w = width, l = length;
  const h = 2.6 + rng() * 0.5;
  const wall = pickOne(WALLS, rng), roofC = pickOne(ROOFS, rng), trim = pickOne(TRIMS, rng);
  const doorC = pickOne(DOORS, rng), shutterC = pickOne(SHUTTERS, rng);
  const parts = [];
  const litP = 0.22;

  // body + foundation slab
  parts.push(part('box', 'wall', [0, h / 2, 0], [w, h, l], { color: wall }));
  parts.push(part('box', 'concrete', [0, 0.12, 0], [w + 0.25, 0.24, l + 0.25], { color: CONCRETE }));

  // gable roof, ridge along z (the long axis)
  const peak = 1.3 + rng() * 0.7;
  const hw = (w + 0.65) / 2; // roof half-width incl. overhang
  parts.push(part('gable', 'roof', [0, h + peak / 2, 0], [hw * 2, peak, l + 0.65], { color: roofC }));

  // front porch (+z)
  const porchW = Math.min(w * 0.75, 3.4), porchD = 1.35, porchH = 0.38;
  const pz = l / 2 + porchD / 2 - 0.08;
  parts.push(part('box', 'concrete', [0, porchH / 2, pz], [porchW, porchH, porchD], { color: 0xa39d92 }));
  const postH = 2.0;
  for (const sx of [-1, 1]) {
    parts.push(part('box', 'trim', [sx * (porchW / 2 - 0.09), porchH + postH / 2, pz + porchD / 2 - 0.14], [0.13, postH, 0.13], { color: trim }));
    parts.push(part('box', 'trim', [sx * (porchW / 2 - 0.09), porchH + postH / 2, l / 2 + 0.1], [0.11, postH, 0.11], { color: trim }));
  }
  parts.push(part('gable', 'roof', [0, porchH + postH + 0.28, pz + 0.1], [porchW + 0.45, 0.55, porchD + 0.45], { color: roofC }));
  parts.push(part('box', 'concrete', [0, porchH / 4, pz + porchD / 2 + 0.3], [1.35, porchH / 2, 0.6], { color: CONCRETE })); // step

  // door (raised onto the porch) + windows
  addDoor(parts, { face: '+z', u: 0, d: l / 2, base: porchH, color: doorC, step: false });
  const fu = Math.min(porchW / 2 + 0.55, w / 2 - 0.55); // keep front windows on the wall
  addWindow(parts, { face: '+z', u: -fu, y: 1.55, w: 0.7, h: 0.75, d: l / 2, lit: rng() < litP, shutters: rng() < 0.55, frame: trim, shutter: shutterC });
  addWindow(parts, { face: '+z', u: fu, y: 1.55, w: 0.7, h: 0.75, d: l / 2, lit: rng() < litP, shutters: rng() < 0.55, frame: trim, shutter: shutterC });
  for (const sx of [-1, 1]) {
    addWindow(parts, {
      face: sx < 0 ? '-x' : '+x', u: (rng() * 2 - 1) * l * 0.2, y: 1.5, w: 0.65, h: 0.7, d: w / 2,
      lit: rng() < litP, shutters: rng() < 0.4, frame: trim, shutter: shutterC,
    });
  }
  addWindow(parts, { face: '-z', u: (rng() * 2 - 1) * w * 0.22, y: 1.5, w: 0.7, h: 0.7, d: l / 2, lit: rng() < litP, frame: trim });

  if (rng() < 0.65) { // chimney, top clears the roof slope at its x
    const cx = pickOne([-1, 1], rng) * w * 0.26, cz = -l * 0.2;
    addChimney(parts, { x: cx, z: cz, top: h + peak * (1 - Math.abs(cx) / hw) + 0.85 });
  }
  if (rng() < 0.55) { // dormer punched through one roof slope
    const s = pickOne([-1, 1], rng);
    const dxc = s * (hw * 0.42 + 0.14); // nudged out of the slope
    const baseY = h + peak * (1 - Math.abs(dxc) / hw) - 0.4;
    const dw = 0.8, dh = 0.85, dd = 0.8;
    parts.push(part('box', 'wall', [dxc, baseY + dh / 2, 0], [dw, dh, dd], { color: wall }));
    // mini gable, ridge perpendicular to the main ridge
    parts.push(part('gable', 'roof', [dxc, baseY + dh + 0.27, 0], [dw + 0.2, 0.55, dd + 0.15], { rot: Math.PI / 2, color: roofC }));
    addWindow(parts, {
      face: s > 0 ? '+x' : '-x', u: 0, y: baseY + dh / 2 + 0.08,
      d: Math.abs(dxc) + dd / 2, w: 0.45, h: 0.5, lit: rng() < litP, frame: trim,
    });
  }

  return { parts, footprint: { w, l } };
}

// Low, wide suburban home: shallow hip roof, attached garage bay + driveway,
// covered side porch, AC compressors.
export function createRanch(width, length, height, seed) {
  const rng = mulberry32(seed);
  const w = width, l = length, h = height ?? 3.0;
  const wall = pickOne(WALLS, rng), roofC = pickOne(ROOFS, rng), trim = pickOne(TRIMS, rng);
  const doorC = pickOne(DOORS, rng), shutterC = pickOne(SHUTTERS, rng);
  const parts = [];
  const litP = 0.25;

  parts.push(part('box', 'wall', [0, h / 2, 0], [w, h, l], { color: wall }));
  parts.push(part('box', 'concrete', [0, 0.12, 0], [w + 0.25, 0.24, l + 0.25], { color: CONCRETE }));

  // shallow hip roof (unit pyramid scaled)
  const peak = 1.05 + rng() * 0.5;
  parts.push(part('pyramid', 'roof', [0, h + peak / 2, 0], [w + 0.75, peak, l + 0.75], { color: roofC }));

  // garage bay occupying the right-front corner (inside the footprint)
  const gdx = w / 2 - 1.55;
  parts.push(part('box', 'metal', [gdx, 1.2, l / 2 + 0.05], [2.6, 2.3, 0.12], { color: 0xd9d6cf })); // rollup door
  parts.push(part('box', 'concrete', [gdx, 0.08, l / 2 + 0.72], [2.9, 0.16, 1.3], { color: CONCRETE })); // driveway

  // covered porch on the left-front corner
  const px = -(w / 2 - 1.45), porchW = 2.2, porchD = 1.2, porchH = 0.32;
  const pcz = l / 2 + porchD / 2 - 0.08;
  parts.push(part('box', 'concrete', [px, porchH / 2, pcz], [porchW, porchH, porchD], { color: 0xa39d92 }));
  for (const sx of [-1, 1]) {
    parts.push(part('box', 'trim', [px + sx * (porchW / 2 - 0.09), porchH + 0.95, pcz + porchD / 2 - 0.14], [0.12, 1.9, 0.12], { color: trim }));
  }
  parts.push(part('box', 'roof', [px, porchH + 1.98, pcz + 0.08], [porchW + 0.35, 0.12, porchD + 0.35], { color: roofC }));
  addDoor(parts, { face: '+z', u: px, d: l / 2, base: porchH, color: doorC, step: false });
  parts.push(part('box', 'concrete', [px, porchH / 4, l / 2 + porchD + 0.24], [1.3, porchH / 2, 0.55], { color: CONCRETE })); // step

  // windows: one on the free front wall between porch and garage door
  if (gdx - 1.3 - (px + porchW / 2) > 1.4) {
    addWindow(parts, {
      face: '+z', u: (px + porchW / 2 + gdx - 1.3) / 2, y: 1.55, w: 0.75, h: 0.8, d: l / 2,
      lit: rng() < litP, shutters: rng() < 0.5, frame: trim, shutter: shutterC,
    });
  }
  for (const sx of [-1, 1]) { // two per side
    for (const u of [-l * 0.22, l * 0.22]) {
      addWindow(parts, {
        face: sx < 0 ? '-x' : '+x', u: u + (rng() - 0.5) * 0.6, y: 1.5, w: 0.7, h: 0.7, d: w / 2,
        lit: rng() < litP, shutters: rng() < 0.4, frame: trim, shutter: shutterC,
      });
    }
  }
  for (const u of [-w * 0.22, w * 0.22]) { // two at the back
    addWindow(parts, { face: '-z', u, y: 1.5, w: 0.7, h: 0.7, d: l / 2, lit: rng() < litP, frame: trim });
  }

  // AC compressors beside the walls
  addACUnit(parts, { x: w / 2 + 0.45, y: 0, z: -l / 2 + 1.4, s: 0.62 + rng() * 0.12 });
  if (rng() < 0.45) addACUnit(parts, { x: -w / 2 + 1.2, y: 0, z: -l / 2 - 0.55, s: 0.55 + rng() * 0.1 });

  if (rng() < 0.45) {
    addChimney(parts, { x: -w * 0.22, z: -l * 0.18, top: h + peak * 0.6 + 0.7 });
  }

  return { parts, footprint: { w, l } };
}

// Narrow multi-floor brick rowhouse: flat roof + parapet, window grid,
// awning over the entry, rooftop AC.
export function createTownhouse(width, length, height, seed) {
  const rng = mulberry32(seed);
  const w = width, l = length, h = height ?? 6;
  const wall = pickOne(BRICKS, rng), trim = pickOne(TRIMS, rng);
  const doorC = pickOne(DOORS, rng), roofC = pickOne(ROOFS, rng), shutterC = pickOne(SHUTTERS, rng);
  const parts = [];
  const litP = 0.28;

  parts.push(part('box', 'wall', [0, h / 2, 0], [w, h, l], { color: wall }));
  parts.push(part('box', 'concrete', [0, 0.12, 0], [w + 0.2, 0.24, l + 0.2], { color: CONCRETE }));
  parts.push(part('box', 'roof', [0, h + 0.07, 0], [w - 0.05, 0.14, l - 0.05], { color: roofC }));
  addParapet(parts, { w, l, top: h + 0.14, color: trim });

  const floors = Math.max(2, Math.round((h - 2.4) / 2.3));
  // entry: door + step + flat awning
  addDoor(parts, { face: '+z', u: 0, d: l / 2, color: doorC });
  parts.push(part('box', 'trim', [0, 2.5, l / 2 + 0.45], [1.7, 0.1, 0.9], { color: trim }));
  // window grid on the front, scattered columns on the sides
  const cols = Math.max(2, Math.floor(w / 1.9));
  for (let f = 0; f < floors; f++) {
    const y = 1.45 + f * 2.3;
    if (y + 0.5 > h - 0.4) break;
    for (let c = 0; c < cols; c++) {
      const u = (cols === 1) ? 0 : (c / (cols - 1) - 0.5) * (w - 1.2);
      if (Math.abs(u) < 0.9) continue; // keep the door column clear
      addWindow(parts, {
        face: '+z', u, y, w: 0.65, h: 0.85, d: l / 2,
        lit: rng() < litP, shutters: rng() < 0.3, frame: trim, shutter: shutterC,
      });
    }
    for (const sx of [-1, 1]) {
      if (rng() < 0.75) {
        addWindow(parts, {
          face: sx < 0 ? '-x' : '+x', u: (rng() * 2 - 1) * l * 0.22, y, w: 0.6, h: 0.8, d: w / 2,
          lit: rng() < litP, frame: trim,
        });
      }
    }
  }
  // roof: access box + AC
  parts.push(part('box', 'concrete', [w * 0.22, h + 0.14 + 0.95, -l * 0.2], [1.4, 1.9, 1.5], { color: CONCRETE }));
  if (rng() < 0.8) addACUnit(parts, { x: -w * 0.2, y: h + 0.14, z: l * 0.18, s: 0.6 + rng() * 0.15 });

  return { parts, footprint: { w, l } };
}

// Mid-rise block: storefront glass + awning at street level, window rows
// above, parapet, rooftop plant (AC units, access box, antenna).
export function createCommercialBlock(width, length, height, seed) {
  const rng = mulberry32(seed);
  const w = width, l = length, h = height ?? 10;
  const wall = pickOne(COMMERCIAL, rng), trim = pickOne(TRIMS, rng), roofC = pickOne(ROOFS, rng);
  const doorC = pickOne(DOORS, rng), awningC = pickOne(AWNINGS, rng);
  const parts = [];
  const litP = 0.4;

  parts.push(part('box', 'wall', [0, h / 2, 0], [w, h, l], { color: wall }));
  parts.push(part('box', 'roof', [0, h + 0.07, 0], [w - 0.05, 0.14, l - 0.05], { color: roofC }));
  addParapet(parts, { w, l, top: h + 0.14, color: trim });

  // ground-floor storefront: tall glass bays + centered entry door
  const bays = Math.max(2, Math.floor(w / 2.6));
  for (let c = 0; c < bays; c++) {
    const u = (bays === 1) ? 0 : (c / (bays - 1) - 0.5) * (w - 1.6);
    if (Math.abs(u) < 0.85) {
      addDoor(parts, { face: '+z', u, d: l / 2, color: doorC, h: 2.2 });
      continue;
    }
    addWindow(parts, { face: '+z', u, y: 1.55, w: 1.5, h: 2.0, d: l / 2, lit: rng() < litP, frame: trim });
  }
  parts.push(part('box', 'roof', [0, 2.95, l / 2 + 0.5], [Math.min(w * 0.8, 7), 0.14, 1.0], { color: awningC }));

  // upper-floor window rows, front + back; a few on the sides
  const rows = Math.max(1, Math.round((h - 4.2) / 2.6));
  const cols = Math.max(2, Math.floor(w / 2.3));
  for (let f = 0; f < rows; f++) {
    const y = 4.0 + f * 2.6;
    if (y + 0.6 > h - 0.35) break;
    for (const sz of [-1, 1]) {
      for (let c = 0; c < cols; c++) {
        const u = (cols === 1) ? 0 : (c / (cols - 1) - 0.5) * (w - 1.4);
        addWindow(parts, {
          face: sz < 0 ? '-z' : '+z', u, y, w: 1.0, h: 1.2, d: l / 2,
          lit: rng() < litP * 0.6, frame: trim,
        });
      }
    }
    for (const sx of [-1, 1]) {
      addWindow(parts, {
        face: sx < 0 ? '-x' : '+x', u: (rng() * 2 - 1) * l * 0.25, y, w: 0.9, h: 1.2, d: w / 2,
        lit: rng() < litP * 0.5, frame: trim,
      });
    }
  }

  // rooftop plant
  const acN = 1 + ((rng() * 3) | 0);
  for (let k = 0; k < acN; k++) {
    addACUnit(parts, {
      x: (rng() * 2 - 1) * (w / 2 - 1.4), y: h + 0.14, z: (rng() * 2 - 1) * (l / 2 - 1.4),
      s: 0.8 + rng() * 0.35,
    });
  }
  parts.push(part('box', 'concrete', [w * 0.25, h + 0.14 + 1.0, -l * 0.25], [1.6, 2.0, 1.7], { color: CONCRETE }));
  if (rng() < 0.6) {
    parts.push(part('cyl', 'trim',
      [(rng() * 2 - 1) * w * 0.2, h + 0.14 + 1.4, (rng() * 2 - 1) * l * 0.2],
      [0.14, 2.6, 0.14], { color: 0x555b60 })); // antenna
  }

  return { parts, footprint: { w, l } };
}

// Big shed: gable or flat roof, clerestory window band, loading docks with
// rollup doors, roof vents, chimney, storage tank.
export function createIndustrialHouse(width, height, seed, length = width) {
  const rng = mulberry32(seed);
  const w = width, l = length, h = height ?? 9;
  const wall = pickOne(INDUSTRIAL, rng), roofC = pickOne(ROOFS, rng), trim = pickOne(TRIMS, rng);
  const parts = [];
  const litP = 0.12;

  parts.push(part('box', 'wall', [0, h / 2, 0], [w, h, l], { color: wall }));

  // roof: pitched gable ~half the time, otherwise flat with parapet
  let peak = 0;
  if (rng() < 0.5) {
    peak = 2.2 + rng() * 1.6;
    parts.push(part('gable', 'roof', [0, h + peak / 2, 0], [w + 1.0, peak, l + 1.0], { color: roofC }));
  } else {
    parts.push(part('box', 'roof', [0, h + 0.07, 0], [w - 0.05, 0.14, l - 0.05], { color: roofC }));
    addParapet(parts, { w, l, top: h + 0.14, color: trim });
  }
  const roofYAt = (x) => peak
    ? h + peak * (1 - Math.abs(x) / ((w + 1) / 2))
    : h + 0.14;

  // clerestory window band, front + back; scattered on the sides
  const bandY = h * 0.72;
  const nw = Math.max(3, Math.floor(w / 3.4));
  for (const sz of [-1, 1]) {
    for (let c = 0; c < nw; c++) {
      const u = (nw === 1) ? 0 : (c / (nw - 1) - 0.5) * (w - 2.4);
      addWindow(parts, {
        face: sz < 0 ? '-z' : '+z', u, y: bandY, w: 1.35, h: 0.95, d: l / 2,
        lit: rng() < litP, frame: trim,
      });
    }
  }
  for (const sx of [-1, 1]) {
    const ns = Math.max(2, Math.floor(l / 4));
    for (let c = 0; c < ns; c++) {
      if (rng() < 0.4) continue;
      const u = (ns === 1) ? 0 : (c / (ns - 1) - 0.5) * (l - 3);
      addWindow(parts, {
        face: sx < 0 ? '-x' : '+x', u, y: bandY, w: 1.2, h: 0.95, d: w / 2,
        lit: rng() < litP, frame: trim,
      });
    }
  }

  // loading dock(s) with rollup doors on the front
  const docks = 1 + ((rng() * 2) | 0);
  for (let k = 0; k < docks; k++) {
    const u = docks === 1 ? w * 0.15 : (k === 0 ? w * 0.18 : -w * 0.22);
    parts.push(part('box', 'metal', [u, 2.4, l / 2 + 0.07], [2.8, 2.8, 0.16], { color: 0xcdd2d6 })); // rollup door
    parts.push(part('box', 'metal', [u, 3.95, l / 2 + 0.09], [3.05, 0.25, 0.22], { color: 0x6f767c })); // lintel
    parts.push(part('box', 'concrete', [u, 0.5, l / 2 + 0.7], [3.2, 1.0, 1.2], { color: CONCRETE })); // dock slab
    parts.push(part('box', 'concrete', [u, 0.25, l / 2 + 1.4], [1.4, 0.5, 0.45], { color: CONCRETE })); // step
  }

  // rooftop: vents + AC; chimney and storage tank by chance
  const vents = 2 + ((rng() * 3) | 0);
  for (let k = 0; k < vents; k++) {
    const vx = (rng() * 2 - 1) * (w / 2 - 2);
    parts.push(part('cyl', 'metal',
      [vx, roofYAt(vx) + 0.55, (rng() * 2 - 1) * (l / 2 - 2.5)],
      [0.9, 1.1, 0.9], { color: 0x5f666c }));
  }
  {
    const ax = (rng() * 2 - 1) * (w / 2 - 2);
    addACUnit(parts, { x: ax, y: roofYAt(ax), z: (rng() * 2 - 1) * (l / 2 - 2.5), s: 0.9 + rng() * 0.3 });
  }
  if (rng() < 0.5) {
    const chH = h + 6 + rng() * 4;
    parts.push(part('cyl', 'wall', [w * 0.22, chH / 2, -l * 0.18], [1.7, chH, 1.7], { color: 0x7d6a5c }));
    parts.push(part('cyl', 'trim', [w * 0.22, chH + 0.15, -l * 0.18], [2.1, 0.3, 2.1], { color: 0x5f666c }));
  }
  if (rng() < 0.45) {
    const tx = pickOne([-1, 1], rng) * (w / 2 - 2.2), tz = pickOne([-1, 1], rng) * (l / 2 - 2.4);
    parts.push(part('cyl', 'metal', [tx, 1.9, tz], [3.2, 3.8, 3.2], { color: 0xc3cad0 }));
    parts.push(part('cyl', 'metal', [tx, 3.9, tz], [3.5, 0.25, 3.5], { color: 0x9aa2a8 }));
  }

  return { parts, footprint: { w, l } };
}

// --- dispatchers ----------------------------------------------------------------

// Fuel & Charge station (fuel.md F2, player-placed): an apron slab, a canopy
// on four columns over two pump islands, a small shop box behind, and a tall
// price sign. Pure part spec — js/render/stations.js places it at the lot
// position/rotation; the footprint (~19 × 14 m) drives build validation.
export function createGasStation(seed) {
  const rng = mulberry32((seed ^ 0x51ab3f21) >>> 0);
  const parts = [];
  const W = 19, L = 14; // lot extents (x = along the street, z = depth)
  const WALL = pickOne([0xf4f0e6, 0xe8e2d4, 0xdfe4e6], rng);
  const TRIM = 0xf1ece2;
  const ACCENT = pickOne([0xd64541, 0x2e7d4f, 0x3563a8], rng); // brand color

  // apron slab — asphalt forecourt, matching the driveway ribbon and the
  // road surface (stations.js gives the 'asphalt' mat the road texture)
  parts.push(part('box', 'asphalt', [0, 0.06, 0], [W, 0.12, L]));

  // shop box at the back (z = −L/2 + 3.5), flat roof + band + door/windows
  const sw = 10, sl = 5.4, sh = 3.4;
  parts.push(part('box', 'wall', [0, sh / 2, -L / 2 + sl / 2 + 0.6], [sw, sh, sl], { color: WALL }));
  parts.push(part('box', 'trim', [0, sh + 0.16, -L / 2 + sl / 2 + 0.6], [sw + 0.4, 0.32, sl + 0.4], { color: TRIM }));
  parts.push(part('box', 'roof', [0, sh + 0.35, -L / 2 + sl / 2 + 0.6], [sw + 0.8, 0.22, sl + 0.8], { color: ACCENT }));
  parts.push(part('box', 'glass', [-2.6, 1.5, -L / 2 + sl + 0.62], [2.2, 1.6, 0.08]));
  parts.push(part('box', 'glass', [2.6, 1.5, -L / 2 + sl + 0.62], [2.2, 1.6, 0.08]));
  parts.push(part('box', 'door', [0, 1.05, -L / 2 + sl + 0.62], [1.4, 2.1, 0.08]));

  // canopy: 4 columns + a wide flat roof over the pump islands (z = +2)
  const cy = 4.6, cw = 12, cl = 8;
  for (const sx of [-cw / 2 + 0.6, cw / 2 - 0.6]) {
    for (const sz of [-cl / 2 + 0.6, cl / 2 - 0.6]) {
      parts.push(part('cyl', 'metal', [sx, cy / 2, 2 + sz], [0.5, cy, 0.5], { color: 0xc3cad0 }));
    }
  }
  parts.push(part('box', 'roof', [0, cy + 0.35, 2], [cw + 1.6, 0.7, cl + 1.6], { color: ACCENT }));
  parts.push(part('box', 'trim', [0, cy + 0.85, 2], [cw + 1.7, 0.28, cl + 1.7], { color: TRIM }));
  // canopy light strip under the roof
  parts.push(part('box', 'lit', [0, cy, 2], [cw - 2, 0.14, cl - 2]));

  // two pump islands with pumps (red-ish bodies, dark screens)
  for (const sx of [-3, 3]) {
    parts.push(part('box', 'concrete', [sx, 0.2, 2], [1.6, 0.4, 4.6], { color: 0x8f8a80 }));
    parts.push(part('box', 'wall', [sx, 0.95, 2], [0.9, 1.3, 1.1], { color: 0xd64541 }));
    parts.push(part('box', 'glass', [sx, 1.35, 2.58], [0.6, 0.4, 0.06]));
    parts.push(part('box', 'metal', [sx, 0.55, 3.4], [0.2, 1.1, 0.2], { color: 0x2a2f36 })); // hose stand
  }

  // tall price sign near the street edge
  const signX = W / 2 - 1.6;
  parts.push(part('box', 'metal', [signX, 3, L / 2 - 1.4], [0.5, 6, 0.5], { color: 0x8f9aa8 }));
  parts.push(part('box', 'wall', [signX, 6.6, L / 2 - 1.4], [3.2, 2.2, 0.4], { color: WALL }));
  parts.push(part('box', 'lit', [signX, 6.6, L / 2 - 1.14], [2.6, 1.2, 0.1]));

  return { parts, footprint: { w: W, l: L } };
}

// Service Depot (fuel.md F4, player-placed): the tow-truck garage. A wide
// industrial box with two roll-up doors facing the street (the idle truck
// lives "inside" — dispatchTow spawns it at the driveway anchor), a small
// office with a glass door, a roof beacon, and a tall sign. Same pure part
// spec + 19 × 14 m footprint as the station; stations.js places it.
export function createDepot(seed) {
  const rng = mulberry32((seed ^ 0x7c4dd3a9) >>> 0);
  const parts = [];
  const W = 19, L = 14; // lot extents (x = along the street, z = depth)
  const WALL = pickOne([0x9aa2ab, 0xa89e90, 0x8d99a6], rng);   // industrial grays
  const TRIM = 0x6f7880;
  const ACCENT = pickOne([0xe8b93c, 0xd9534f, 0x3563a8], rng); // service livery

  // apron slab — asphalt forecourt + the truck's way in and out
  parts.push(part('box', 'asphalt', [0, 0.06, 0], [W, 0.12, L]));

  // main garage box at the back: 13 wide, 8 deep, 4.6 tall, flat roof
  const gw = 13, gl = 8, gh = 4.6, gz = -L / 2 + gl / 2 + 0.6;
  parts.push(part('box', 'wall', [0, gh / 2, gz], [gw, gh, gl], { color: WALL }));
  parts.push(part('box', 'trim', [0, gh + 0.18, gz], [gw + 0.5, 0.36, gl + 0.5], { color: TRIM }));
  parts.push(part('box', 'roof', [0, gh + 0.42, gz], [gw + 0.9, 0.24, gl + 0.9], { color: ACCENT }));
  // roof beacon — the amber service light, visible across the map
  parts.push(part('box', 'lit', [gw / 2 - 1.4, gh + 1.05, gz + gl / 2 - 1.4], [0.6, 0.5, 0.6]));

  // two roll-up doors on the street face (+z): light panels in dark frames
  for (const dx of [-3.2, 3.2]) {
    parts.push(part('box', 'trim', [dx, gh / 2 - 0.1, gz + gl / 2 + 0.06], [4.2, 4, 0.12], { color: 0x3f464e }));
    parts.push(part('box', 'door', [dx, gh / 2 - 0.1, gz + gl / 2 + 0.16], [3.6, 3.5, 0.1], { color: 0xb8c0c8 }));
    // horizontal door ribs
    for (let r = 0; r < 4; r++) {
      parts.push(part('box', 'trim', [dx, 0.85 + r * 0.85, gz + gl / 2 + 0.23], [3.6, 0.08, 0.06], { color: 0x8d959c }));
    }
  }
  // garage wall stripe (service livery band along the front)
  parts.push(part('box', 'trim', [0, 0.55, gz + gl / 2 + 0.06], [gw, 0.5, 0.1], { color: ACCENT }));

  // small office box on the right side, street-facing glass door
  const ow = 4.6, ol = 4.2, oh = 3;
  parts.push(part('box', 'wall', [W / 2 - ow / 2 - 0.4, oh / 2, -L / 2 + ol / 2 + 0.6], [ow, oh, ol], { color: WALL }));
  parts.push(part('box', 'roof', [W / 2 - ow / 2 - 0.4, oh + 0.18, -L / 2 + ol / 2 + 0.6], [ow + 0.5, 0.2, ol + 0.5], { color: TRIM }));
  parts.push(part('box', 'glass', [W / 2 - ow / 2 - 0.4, 1.1, -L / 2 + ol + 0.62], [1.6, 1.4, 0.08]));
  parts.push(part('box', 'door', [W / 2 - ow - 0.2, 1.05, -L / 2 + ol + 0.62], [1.1, 2.1, 0.08]));

  // tall sign near the street edge (mirrors the station's)
  const signX = -W / 2 + 1.6;
  parts.push(part('box', 'metal', [signX, 3, L / 2 - 1.4], [0.5, 6, 0.5], { color: 0x8f9aa8 }));
  parts.push(part('box', 'wall', [signX, 6.6, L / 2 - 1.4], [3.2, 2.2, 0.4], { color: WALL }));
  parts.push(part('box', 'lit', [signX, 6.6, L / 2 - 1.14], [2.6, 1.2, 0.1]));

  return { parts, footprint: { w: W, l: L } };
}

// Convenience: pick a housing style from the seed (or an explicit style) and
// size it from a width + height. Length is derived so callers only need two
// dimensions.
export function createHouse(width, height, seed, style) {
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const st = style ?? pickOne(['cottage', 'ranch', 'townhouse'], rng);
  const l = width * (1.15 + rng() * 0.5);
  const h = height ?? 3.2;
  if (st === 'cottage') return createCottage(width, l, seed);
  if (st === 'ranch') return createRanch(width, l, h, seed);
  return createTownhouse(width, l, Math.max(h, 5.2), seed);
}

// Generic dispatcher used by the district generator: kind → factory.
export function createBuilding(kind, dims, seed) {
  switch (kind) {
    case 'cottage': return createCottage(dims.w, dims.l, seed);
    case 'ranch': return createRanch(dims.w, dims.l, dims.h, seed);
    case 'townhouse': return createTownhouse(dims.w, dims.l, dims.h, seed);
    case 'commercial': return createCommercialBlock(dims.w, dims.l, dims.h, seed);
    case 'industrial': return createIndustrialHouse(dims.w, dims.h, seed, dims.l);
    default: throw new Error(`unknown building kind: ${kind}`);
  }
}
