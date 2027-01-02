// signals.js — traffic-light visuals for the adaptive lights (plan.md M2,
// js/core/intersections.js): one mast per approach arm at a lighted junction,
// standing at the right-hand corner of the stop line with a single-aspect
// head whose emissive color tracks the arm's live state (green / amber during
// clearance / red). Rebuilt with the road network (rebuildNetwork/onGrow/
// onBud), ticked every frame — heads read the node's light state directly,
// so no timing logic lives here.
import * as THREE from 'three';
import { roadSurfaceY } from './citymesh.js';
import { laneOffset, ROAD_TYPES } from '../data/roads.js';
import { isGreen } from '../core/intersections.js';

const ASP = {
  green: 0x39d353,
  amber: 0xffc23d,
  red: 0xff5148,
};
const POLE_H = 4.4;

export function createSignals(scene) {
  const group = new THREE.Group();
  scene.add(group);
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, POLE_H, 6);
  const poleMat = new THREE.MeshLambertMaterial({ color: 0x2e353c });
  const headGeo = new THREE.BoxGeometry(0.62, 1.15, 0.5);
  let heads = []; // { node, edgeId, head, pole }
  let poles = [];

  function rebuild(graph) {
    for (const h of heads) {
      group.remove(h.head);
      h.head.material.dispose();
    }
    for (const p of poles) group.remove(p);
    heads = [];
    poles = [];
    for (const node of graph.nodes.values()) {
      if (!node.light) continue;
      for (const eid of node.light.groups.flat()) {
        const e = graph.edges.get(eid);
        const lane = e?.lanes[0];
        if (!lane || lane.pts.length < 2) continue;
        // stop-line point + travel tangent (pointing toward the junction)
        const pts = lane.pts;
        const p = pts[pts.length - 1], q = pts[pts.length - 2];
        let tx = p.x - q.x, tz = p.z - q.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        // right-hand side of the approach, just outside the road edge
        const def = ROAD_TYPES[e.type];
        const off = Math.abs(laneOffset(def, e.lanes.length - 1)) + 2.2;
        const rx = -tz, rz = tx;
        const px = p.x + rx * off, pz = p.z + rz * off;
        const gy = roadSurfaceY(px, pz, tx, tz, 2);
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.set(px, gy + POLE_H / 2 - 0.1, pz);
        group.add(pole);
        poles.push(pole);
        const head = new THREE.Mesh(headGeo, new THREE.MeshStandardMaterial({
          color: 0x1a1f24, emissive: ASP.red, emissiveIntensity: 0.9,
          roughness: 0.5, metalness: 0.2,
        }));
        head.position.set(px, gy + POLE_H - 0.9, pz);
        head.rotation.y = Math.atan2(-tx, -tz); // face back up the approach
        group.add(head);
        heads.push({ node, edgeId: eid, head });
      }
    }
  }

  // aspect colors track the live light state — no timing logic here
  function tick() {
    for (const h of heads) {
      const l = h.node.light;
      const state = !l || l.allRed ? 'amber' : (isGreen(h.node, h.edgeId) ? 'green' : 'red');
      h.head.material.emissive.setHex(ASP[state]);
      h.head.material.color.setHex(ASP[state]);
    }
  }

  // test/E2E readout: current aspect hex per head
  function states() { return heads.map((h) => ({ edgeId: h.edgeId, hex: h.head.material.emissive.getHex() })); }

  return { rebuild, tick, states, get count() { return heads.length; } };
}
