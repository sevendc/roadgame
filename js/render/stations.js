// Fuel & Charge station renderer (fuel.md F2): builds a THREE.Group per
// player-placed station from the pure part spec in houses.js
// (createGasStation), plus a small label sprite. Stations are rare (a few
// per map), so plain meshes per part are fine — no instancing pools needed.

import * as THREE from 'three';
import { groundHeight } from '../core/terrain.js';
import { createGasStation } from './houses.js';

const LABEL_SCALE = 7;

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
    scene.add(g);
    return g;
  }

  // add/remove to match the live registry
  function sync(stations) {
    const live = new Set(stations.map((s) => s.id));
    for (const [id, g] of groups) {
      if (live.has(id)) continue;
      scene.remove(g);
      groups.delete(id);
    }
    for (const st of stations) {
      if (!groups.has(st.id)) groups.set(st.id, build(st));
    }
  }

  function clear() {
    for (const [, g] of groups) scene.remove(g);
    groups.clear();
  }

  return { sync, clear, get count() { return groups.size; } };
}
