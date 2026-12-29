// The push guy (fuel.md owner idea, F3.5): a tiny hi-vis pedestrian who walks
// to a stranded car and pushes it to the nearest station. Pure render — the
// sim state lives in service.pushers (plain data, advanced by serviceTick);
// this file just draws a small pool of plain meshes (pushers are rare).
import * as THREE from 'three';
import { groundHeight } from '../core/terrain.js';

const MAX_PUSHERS = 4; // more stranded cars than that queue visibly on gates

export function createPusherRenderer(scene) {
  const vest = new THREE.MeshLambertMaterial({ color: 0xff8c1a });
  const skin = new THREE.MeshLambertMaterial({ color: 0xd9a066 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x2a2f36 });
  const guys = [];
  for (let i = 0; i < MAX_PUSHERS; i++) {
    const g = new THREE.Group();
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.62, 0.26), vest);
    torso.position.y = 0.95;
    torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), skin);
    head.position.y = 1.42;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.62, 0.22), dark);
    legs.position.y = 0.32;
    g.add(torso, head, legs);
    g.visible = false;
    scene.add(g);
    guys.push(g);
  }
  function sync(pushers = []) {
    for (let i = 0; i < guys.length; i++) {
      const p = pushers[i];
      const g = guys[i];
      if (!p) { g.visible = false; continue; }
      g.visible = true;
      g.position.set(p.x, groundHeight(p.x, p.z), p.z);
      g.rotation.y = Math.atan2(p.hx, p.hz);
    }
  }
  return { sync };
}
