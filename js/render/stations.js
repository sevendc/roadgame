// Fuel & Charge station renderer (fuel.md F2): builds a THREE.Group per
// player-placed station from the pure part spec in houses.js
// (createGasStation), plus a small label sprite. Stations are rare (a few
// per map), so plain meshes per part are fine — no instancing pools needed.

import * as THREE from 'three';
import { groundHeight } from '../core/terrain.js';
import { createGasStation } from './houses.js';
import { ribbonGeometry } from './citymesh.js';

const LABEL_SCALE = 7;

// asphalt textures for the lot: same source as the road ribbons. The apron
// box needs a higher repeat (BoxGeometry UVs span 0..1 per face); the
// driveway ribbon uses world-affine UVs — repeat 1, same tiling as roads.
const TEX_APRON = (() => {
  const tex = new THREE.TextureLoader().load('assets/textures/asphalt.png');
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
})();
const TEX_DRIVE = (() => {
  const tex = new THREE.TextureLoader().load('assets/textures/asphalt.png');
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
})();

function makeLabel(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(16, 22, 28, 0.85)';
  roundRect(ctx, 4, 4, 248, 56, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(53, 224, 255, 0.5)';
  ctx.lineWidth = 2.5;
  roundRect(ctx, 4, 4, 248, 56, 12);
  ctx.stroke();
  ctx.fillStyle = '#e8f6fa';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sprite.scale.set(LABEL_SCALE, LABEL_SCALE / 4, 1);
  return sprite;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// material per spec mat key (subset the station uses)
const MATS = {
  wall: () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
  trim: () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
  roof: () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
  glass: () => new THREE.MeshLambertMaterial({ color: 0x1c232b }),
  lit: () => new THREE.MeshLambertMaterial({ color: 0xfff0c8, emissive: 0xffd77a, emissiveIntensity: 0.7 }),
  metal: () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
  door: () => new THREE.MeshLambertMaterial({ color: 0x6b4a35 }),
  concrete: () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
  // the asphalt texture is very dark — over-unity tint like the road ribbons
  asphalt: () => new THREE.MeshLambertMaterial({ map: TEX_APRON, color: new THREE.Color(2.0, 2.05, 2.1) }),
};

export function createStationRenderer(scene) {
  const groups = new Map(); // station id → THREE.Group
  let specCache = null;

  function build(st) {
    if (!specCache) specCache = createGasStation(1); // stations look alike (v1)
    const spec = specCache;
    const g = new THREE.Group();
    const gy = groundHeight(st.x, st.z);
    // face the driveway (the anchor point on the road)
    const angle = Math.atan2(st.anchorPt.x - st.x, st.anchorPt.z - st.z);
    g.position.set(st.x, gy, st.z);
    g.rotation.y = angle;
    const geos = new Map(); // (w,h,d) → geometry, so identical parts share
    for (const part of spec.parts) {
      const key = `${part.kind}:${part.size.join(',')}`;
      let geo = geos.get(key);
      if (!geo) {
        // cylinders stand vertical (columns); boxes are plain
        geo = part.kind === 'cyl'
          ? new THREE.CylinderGeometry(0.5, 0.5, 1, 10)
          : new THREE.BoxGeometry(1, 1, 1);
        geos.set(key, geo);
      }
      const mat = (MATS[part.mat] ?? MATS.wall)();
      if (part.color != null) mat.color.setHex(part.color);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(part.pos[0], part.pos[1], part.pos[2]);
      m.scale.set(part.size[0], part.size[1], part.size[2]);
      if (part.rot) m.rotation.y = part.rot;
      m.castShadow = true;
      g.add(m);
    }
    const label = makeLabel(`⛽ ${st.name}`);
    label.position.set(0, 9.5, 0);
    g.add(label);
    // paved driveway: an asphalt ribbon from the lot front to the road
    // centerline (world coords — added to the scene unrotated). The road
    // ribbon (higher lift) hides the centerline overlap and the apron hides
    // the lot-side seam; same constant-lift discipline as everything else,
    // no per-piece jitter (doc/plan.md z-fighting doctrine).
    const dx = st.anchorPt.x - st.x, dz = st.anchorPt.z - st.z;
    const d = Math.hypot(dx, dz) || 1;
    const front = { x: st.x + (dx / d) * 6.4, z: st.z + (dz / d) * 6.4 };
    const drive = new THREE.Mesh(
      ribbonGeometry([front, { x: st.anchorPt.x, z: st.anchorPt.z }], 19, 0.06),
      new THREE.MeshLambertMaterial({ map: TEX_DRIVE, side: THREE.DoubleSide }),
    );
    scene.add(drive);
    scene.add(g);
    return { group: g, drive };
  }

  // add/remove to match the live registry
  function sync(stations) {
    const live = new Set(stations.map((s) => s.id));
    for (const [id, r] of groups) {
      if (live.has(id)) continue;
      scene.remove(r.group);
      scene.remove(r.drive);
      r.drive.geometry.dispose();
      r.drive.material.dispose();
      groups.delete(id);
    }
    for (const st of stations) {
      if (!groups.has(st.id)) groups.set(st.id, build(st));
    }
  }

  function clear() {
    for (const [, r] of groups) {
      scene.remove(r.group);
      scene.remove(r.drive);
      r.drive.geometry.dispose();
      r.drive.material.dispose();
    }
    groups.clear();
  }

  return { sync, clear, get count() { return groups.size; } };
}
