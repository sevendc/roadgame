// Route overlay (inspector.md I2): the selected car's remaining route drawn
// on the road as a thin bright ribbon + a destination pin. Rides the road
// surface at a CONSTANT lift above it (the z-fighting doctrine: untextured
// solid color, no depth tricks — see doc/plan.md road dressing rev.3).

import * as THREE from 'three';

export const ROUTE_LIFT = 0.45; // above the ribbon plane and the +0.08 paint layer
const WIDTH = 1.1; // ribbon width (m)

export function createRouteOverlay(scene) {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x35e0ff, transparent: true, opacity: 0.85, depthWrite: false,
  });
  let line = null;
  let pin = null;

  // thin ribbon strip along a polyline of {x, y, z}: two vertices per sample,
  // offset ±WIDTH/2 perpendicular to the local tangent (in the ground plane)
  function ribbonGeo(pts) {
    if (pts.length < 2) return null;
    const n = pts.length;
    const pos = new Float32Array(n * 2 * 3);
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const q = pts[Math.min(i + 1, n - 1)];
      const r = pts[Math.max(i - 1, 0)];
      let tx = q.x - r.x, tz = q.z - r.z;
      const d = Math.hypot(tx, tz) || 1;
      tx /= d; tz /= d;
      const ox = -tz * (WIDTH / 2), oz = tx * (WIDTH / 2);
      pos[(i * 2) * 3] = p.x + ox;
      pos[(i * 2) * 3 + 1] = p.y + ROUTE_LIFT;
      pos[(i * 2) * 3 + 2] = p.z + oz;
      pos[(i * 2 + 1) * 3] = p.x - ox;
      pos[(i * 2 + 1) * 3 + 1] = p.y + ROUTE_LIFT;
      pos[(i * 2 + 1) * 3 + 2] = p.z - oz;
    }
    const idx = [];
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    return geo;
  }

  function setPin(x, y, z) {
    if (!pin) {
      pin = new THREE.Group();
      const pole = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 3.4, 0.16),
        new THREE.MeshBasicMaterial({ color: 0x35e0ff }),
      );
      pole.position.y = 1.7;
      const flag = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.85, 0.08),
        new THREE.MeshBasicMaterial({ color: 0x35e0ff, transparent: true, opacity: 0.9 }),
      );
      flag.position.set(0.83, 2.9, 0);
      pin.add(pole, flag);
      scene.add(pin);
    }
    pin.position.set(x, y, z);
    pin.visible = true;
  }

  // pts: array of {x, y, z} from routepath.routePts, or null to hide
  function set(pts) {
    if (line) { scene.remove(line); line.geometry.dispose(); line = null; }
    if (!pts || pts.length < 2) { if (pin) pin.visible = false; return; }
    const geo = ribbonGeo(pts);
    if (!geo) { if (pin) pin.visible = false; return; }
    line = new THREE.Mesh(geo, mat);
    line.frustumCulled = false;
    scene.add(line);
    const last = pts[pts.length - 1];
    setPin(last.x, last.y, last.z);
  }

  function dispose() {
    if (line) { scene.remove(line); line.geometry.dispose(); line = null; }
    if (pin) { scene.remove(pin); pin = null; }
  }

  return { set, dispose };
}
