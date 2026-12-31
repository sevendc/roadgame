// Fuel & Charge station + Service Depot renderer (fuel.md F2/F4): builds a
// THREE.Group per player-placed lot from the pure part specs in houses.js
// (createGasStation / createDepot), plus a small label sprite. Lots are rare
// (a few per map), so plain meshes per part are fine — no instancing pools.

import * as THREE from 'three';
import { groundHeight } from '../core/terrain.js';
import { projectPointPath } from '../core/math2d.js';
import { assetURL } from '../core/assets.js';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { createGasStation, createDepot } from './houses.js';
import { ribbonGeometry } from './citymesh.js';

const LABEL_SCALE = 7;
const LOT_W = 19, LOT_L = 14;
const PLINTH_MAT = new THREE.MeshLambertMaterial({ color: 0x8f8a80 });

// asphalt textures for the lot: same source as the road ribbons. The apron
// box needs a higher repeat (BoxGeometry UVs span 0..1 per face); the
// driveway ribbon uses world-affine UVs — repeat 1, same tiling as roads.
const TEX_APRON = (() => {
  const tex = new THREE.TextureLoader().load(assetURL('assets/textures/asphalt.png'));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
})();
const TEX_DRIVE = (() => {
  const tex = new THREE.TextureLoader().load(assetURL('assets/textures/asphalt.png'));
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
  labelRoundRect(ctx, 4, 4, 248, 56, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(53, 224, 255, 0.5)';
  ctx.lineWidth = 2.5;
  labelRoundRect(ctx, 4, 4, 248, 56, 12);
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

function labelRoundRect(ctx, x, y, w, h, r) {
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
  const groups = new Map(); // station id → { group, drive }
  let specCache = null;

  // part spec per lot kind (depots share the same renderer; fuel.md F4)
  function specFor(kind) {
    if (!specCache) specCache = { fuel: createGasStation(1), depot: createDepot(1) };
    return specCache[kind === 'depot' ? 'depot' : 'fuel'];
  }
  // the label icon: pump for stations, wrench for the depot
  const ICON = { fuel: '⛽', depot: '🔧' };

  // the road the driveway splits (nearest segment to the driveway anchor)
  function roadAt(net, pt) {
    if (!net || !pt) return null;
    let best = null;
    for (const seg of net.segments.values()) {
      const r = projectPointPath(pt, seg.pts);
      if (!best || r.d < best.d) best = { d: r.d, seg };
    }
    return best && best.d < 1.5 ? best.seg : null;
  }

  function build(st, net) {
    const spec = specFor(st.kind);
    const g = new THREE.Group();
    // face the driveway (the anchor point on the road)
    const angle = Math.atan2(st.anchorPt.x - st.x, st.anchorPt.z - st.z);
    // sample the terrain across the whole lot footprint and seat the apron on
    // the HIGHEST ground under it (a single center sample let the lot bury
    // itself in a slope or hang over the downhill side). The foundation plinth
    // below fills the gap down to the lowest corner.
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let maxY = -Infinity, minY = Infinity;
    for (const lx of [-LOT_W / 2, -LOT_W / 4, 0, LOT_W / 4, LOT_W / 2]) {
      for (const lz of [-LOT_L / 2, 0, LOT_L / 2]) {
        const wx = st.x + lx * cos + lz * sin;
        const wz = st.z - lx * sin + lz * cos;
        const h = groundHeight(wx, wz);
        if (h > maxY) maxY = h;
        if (h < minY) minY = h;
      }
    }
    // apron top is local y = 0.12 → world maxY + 0.24, flush with the road lift
    const baseY = maxY + 0.12;
    g.position.set(st.x, baseY, st.z);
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
    // foundation plinth: fills from the apron down past the lowest terrain
    // sample so a sloped site never shows a floating slab
    const plinthTop = 0.11;
    const plinthBottom = minY - 0.6 - baseY;
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(LOT_W - 0.04, plinthTop - plinthBottom, LOT_L - 0.04),
      PLINTH_MAT,
    );
    plinth.position.set(0, (plinthTop + plinthBottom) / 2, 0);
    plinth.receiveShadow = true;
    g.add(plinth);
    const label = makeLabel(`${ICON[st.kind] ?? '⛽'} ${st.name}`);
    label.position.set(0, 9.5, 0);
    g.add(label);
    // paved driveway: an asphalt ribbon from the lot front to the road
    // centerline (world coords — added to the scene unrotated). It matches
    // the adjacent road's width and lift and uses the same world-affine UVs +
    // over-unity tint, so the overlap at the junction is coplanar-identical
    // (no overhang and no visible seam; doc/plan.md z-fighting doctrine).
    const road = roadAt(net, st.anchorPt);
    const driveW = Math.min(LOT_W, road ? roadWidth(ROAD_TYPES[road.type]) : 10);
    const driveLift = road?.locked ? 0.32 : 0.24;
    const dx = st.anchorPt.x - st.x, dz = st.anchorPt.z - st.z;
    const d = Math.hypot(dx, dz) || 1;
    const front = { x: st.x + (dx / d) * 6.4, z: st.z + (dz / d) * 6.4 };
    const driveMat = new THREE.MeshLambertMaterial({
      map: TEX_DRIVE,
      color: new THREE.Color(2.0, 2.05, 2.1),
      side: THREE.DoubleSide,
    });
    const drive = new THREE.Mesh(
      ribbonGeometry([front, { x: st.anchorPt.x, z: st.anchorPt.z }], driveW, driveLift),
      driveMat,
    );
    // expose the derived placement for debugging/tests
    g.userData = { groundMinY: minY, groundMaxY: maxY, roadWidth: driveW, lift: driveLift };
    scene.add(drive);
    scene.add(g);
    return { group: g, drive };
  }

  function dispose(r) {
    scene.remove(r.group);
    r.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material && o.material !== PLINTH_MAT) o.material.dispose();
    });
    scene.remove(r.drive);
    r.drive.geometry.dispose();
    r.drive.material.dispose();
  }

  // add/remove to match the live registry
  function sync(stations, net = null) {
    const live = new Set(stations.map((s) => s.id));
    for (const [id, r] of groups) {
      if (live.has(id)) continue;
      dispose(r);
      groups.delete(id);
    }
    for (const st of stations) {
      if (!groups.has(st.id)) groups.set(st.id, build(st, net));
    }
  }

  function clear() {
    for (const [, r] of groups) dispose(r);
    groups.clear();
  }

  // rebuild every station after the terrain changed (district growth
  // re-displaces the ground; stale station heights made lots clip or float)
  function refresh(stations, net = null) {
    clear();
    sync(stations, net);
  }

  return { sync, clear, refresh, get count() { return groups.size; } };
}
