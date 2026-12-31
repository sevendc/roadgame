// fuelLayer.js — Fuel & service highlight layer (doc/ui-overhaul.md §7, U6):
// a soft oriented quad over every station/depot lot footprint (amber for fuel,
// teal for the depot). Rebuilds lazily in tick() whenever the station registry
// changes — no wiring churn in main.js beyond one call per frame.
import * as THREE from 'three';
import { roadSurfaceY } from './citymesh.js';
import { lotBasis, FOOT_EX, FOOT_EZ } from '../core/service.js';

const COLORS = { fuel: 0xffb44d, depot: 0x35e0ff }; // warn amber / inspect teal

export function createFuelLayer(scene) {
  const group = new THREE.Group();
  group.userData.layer = 'fuel';
  group.visible = false; // layer default: off (ui-overhaul.md §7)
  scene.add(group);

  const geos = [];

  function rebuild(stations, net) {
    for (const g of geos) { group.remove(g); g.geometry.dispose(); g.material.dispose(); }
    geos.length = 0;
    for (const st of stations ?? []) {
      const b = lotBasis(st);
      const hw = FOOT_EX - 1.5; // inset: inside the lot, not over its border
      const hl = FOOT_EZ - 1.5;
      const geo = new THREE.PlaneGeometry(hw * 2, hl * 2);
      geo.rotateX(-Math.PI / 2);
      const p = geo.attributes.position;
      const rot = Math.atan2(b.zz, b.zx); // basis rotation about +y
      for (let i = 0; i < p.count; i++) {
        const lx = p.getX(i), lz = p.getZ(i);
        // local (lx, lz) → world via the lot basis
        const wx = st.x + b.xx * lx + b.zx * lz;
        const wz = st.z + b.xz * lx + b.zz * lz;
        const across = Math.hypot(b.xx, b.xz) || 1;
        const nx = b.xx / across, nz = b.xz / across;
        p.setX(i, wx);
        p.setZ(i, wz);
        p.setY(i, roadSurfaceY(wx, wz, nx, nz, hw) + 0.12);
      }
      geo.computeVertexNormals();
      const mat = new THREE.MeshBasicMaterial({
        color: COLORS[st.kind] ?? COLORS.fuel,
        transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide,
      });
      const quad = new THREE.Mesh(geo, mat);
      quad.userData.layer = 'fuel';
      quad.userData.stationId = st.id;
      group.add(quad);
      geos.push(quad);
    }
    applyVisible();
  }

  let enabled = false;
  let lastKey = '';
  function tick(stations, net) {
    const key = (stations ?? []).map((s) => `${s.id}@${Math.round(s.x)},${Math.round(s.z)}`).join('|');
    if (key !== lastKey) { lastKey = key; rebuild(stations, net); }
  }

  function applyVisible() { group.visible = enabled && geos.length > 0; }
  function setEnabled(on) { enabled = !!on; applyVisible(); }

  return { rebuild, tick, setEnabled, get count() { return geos.length; } };
}
