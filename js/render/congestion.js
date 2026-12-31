// congestion.js — traffic heatmap layer (doc/ui-overhaul.md §7, U6): one
// translucent band per EDGE DIRECTION riding lane 0 of each edge, vertex-colored
// green → amber → red by the edge's live congestion EMA (traffic.js
// updateCongestion, 0 = free flow, 1 = stopped traffic).
//
// Topology (band geometry) rebuilds only with the network (rebuildNetwork /
// onGrow / onBud); the per-strip COLORS refresh in place every 0.5 s — no
// geometry churn while the layer is on.
import * as THREE from 'three';
import { roadSurfaceY } from './citymesh.js';

// pure color ramp, Node-testable: 0 = free-flow green, 0.5 = amber, 1 = red
export function congColor(c) {
  const t = Math.min(1, Math.max(0, c));
  const a = t < 0.5 ? [0.30, 0.78, 0.35] : [0.98, 0.78, 0.20];
  const b = t < 0.5 ? [0.98, 0.78, 0.20] : [0.88, 0.22, 0.16];
  const u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

// slice a cum-indexed polyline between two arc-lengths, interpolating the
// end points exactly onto the boundaries (pure, Node-testable)
export function slicePath(pts, cum, s0, s1) {
  if (!pts?.length || pts.length < 2 || s1 <= s0) return [];
  const at = (s) => {
    if (s <= cum[0]) return { x: pts[0].x, z: pts[0].z };
    for (let i = 1; i < pts.length; i++) {
      if (cum[i] >= s) {
        const c0 = cum[i - 1], c1 = cum[i];
        const t = c1 > c0 ? (s - c0) / (c1 - c0) : 0;
        return {
          x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
          z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t,
        };
      }
    }
    return { x: pts[pts.length - 1].x, z: pts[pts.length - 1].z };
  };
  const out = [at(s0)];
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] <= s0) continue;
    if (cum[i] >= s1) break;
    out.push({ x: pts[i].x, z: pts[i].z });
  }
  out.push(at(s1));
  return out;
}

// pure: one band polyline per edge direction (lane 0, trimmed to the open
// road between the junction pads) with its congestion value
export function congestionStrips(graph) {
  const strips = [];
  for (const e of graph.edges.values()) {
    const lane = e.lanes[0];
    if (!lane?.pts || lane.pts.length < 2) continue;
    const s0 = e.padFrom ?? 0;
    const s1 = lane.length - (e.padTo ?? 0);
    if (s1 - s0 < 5) continue; // the whole edge is junction box — nothing to color
    const pts = slicePath(lane.pts, lane.cum, s0, s1);
    if (pts.length < 2) continue;
    strips.push({ edgeId: e.id, pts, cong: Math.min(1, Math.max(0, e.cong ?? 0)) });
  }
  return strips;
}

const BAND_W = 2.6;    // one lane wide — per-direction, not full-road
const BAND_LIFT = 0.1; // above the ribbon + its paint

export function createCongestionLayer(scene) {
  const group = new THREE.Group();
  group.userData.layer = 'congestion';
  group.visible = false; // layer default: off (ui-overhaul.md §7)
  scene.add(group);

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.85,
    depthWrite: false, side: THREE.DoubleSide,
  });
  let mesh = null;
  let strips = []; // [{ edgeId, pts, cong, vStart, vCount }]
  let builtGraph = null;

  function rebuild(graph, net) {
    builtGraph = graph;
    if (mesh) { group.remove(mesh); mesh.geometry.dispose(); mesh = null; }
    const lift = (segId) => ((!!net?.segments.get(segId)?.locked) ? 0.32 : 0.24) + BAND_LIFT;

    const positions = [];
    const colors = [];
    const indices = [];
    strips = congestionStrips(graph);
    const built = [];
    for (const s of strips) {
      const segId = graph.edges.get(s.edgeId)?.segId ?? '';
      const l = lift(segId);
      const vStart = positions.length / 3;
      for (let i = 0; i < s.pts.length; i++) {
        const p = s.pts[i];
        const q = s.pts[Math.min(i + 1, s.pts.length - 1)];
        const r = s.pts[Math.max(i - 1, 0)];
        let tx = q.x - r.x, tz = q.z - r.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const nx = -tz, nz = tx; // across-road normal
        const y = roadSurfaceY(p.x, p.z, nx, nz, BAND_W / 2) + l;
        positions.push(p.x + nx * (BAND_W / 2), y, p.z + nz * (BAND_W / 2));
        positions.push(p.x - nx * (BAND_W / 2), y, p.z - nz * (BAND_W / 2));
      }
      for (let i = 0; i < s.pts.length - 1; i++) {
        const a = vStart + i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      const c = congColor(s.cong);
      for (let i = 0; i < s.pts.length * 2; i++) colors.push(c[0], c[1], c[2]);
      built.push({ edgeId: s.edgeId, pts: s.pts, cong: s.cong, vStart, vCount: s.pts.length * 2 });
    }
    strips = built;
    if (!positions.length) { builtGraph = null; return; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(indices);
    mesh = new THREE.Mesh(geo, material);
    mesh.userData.layer = 'congestion';
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  // color-only refresh (cheap): re-read each edge's live cong, rewrite colors
  function refresh(graph) {
    if (!mesh || graph !== builtGraph) return;
    const colAttr = mesh.geometry.getAttribute('color');
    for (const s of strips) {
      const c = congColor(s.cong = Math.min(1, Math.max(0, graph.edges.get(s.edgeId)?.cong ?? s.cong)));
      for (let i = 0; i < s.vCount; i++) colAttr.setXYZ(s.vStart + i, c[0], c[1], c[2]);
    }
    colAttr.needsUpdate = true;
  }

  function setVisible(on) { group.visible = !!on; }

  return { rebuild, refresh, setVisible, get built() { return strips.length; } };
}
