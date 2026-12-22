// Build tools: road drawing (hybrid snap, straight or curved), bulldoze,
// previews. Mouse-driven. M1.5: while dragging, the mouse wheel bends the
// chord into a circular arc (wheel zoom is suspended for the duration).

import * as THREE from 'three';
import { CELL, dist, arcPoints, projectPointPath, segSegIntersect } from '../core/math2d.js';
import { validatePath, addSegment, removeSegment, splitSegment, resolveConnection, commitPath } from '../core/roadgraph.js';
import { isWater, height } from '../core/terrain.js';
import { charge, refund } from '../core/economy.js';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { ribbonGeometry } from '../render/citymesh.js';

// full build validation: topology + terrain + buildings + district interiors.
// pts is the polyline to build (2 points = straight, more = curve samples).
function validateAll(net, pts, type, buildings, districtRects) {
  const v = validatePath(net, pts, type);
  if (!v.ok) return v;
  for (const p of pts) {
    if (isWater(p.x, p.z)) return { ok: false, reason: 'Cannot build on water' };
    if (height(p.x, p.z) > 9) return { ok: false, reason: 'Slope too steep to build here' };
    for (const r of districtRects) {
      // 16 m band inside each district edge stays buildable (anchors live there);
      // deeper inside is off-limits
      if (p.x > r.minX + 16 && p.x < r.maxX - 16 && p.z > r.minZ + 16 && p.z < r.maxZ - 16) {
        return { ok: false, reason: "Can't build inside districts" };
      }
    }
    for (const o of buildings) {
      if (dist(p.x, p.z, o.x, o.z) < o.r) return { ok: false, reason: 'Blocked by buildings' };
    }
  }
  return v;
}

const SNAP_DIST = 9;      // snap radius for nodes/segments/grid points
const DIRS = 8;           // 45° direction snapping
const MAX_BEND = 0.45;    // max bulge as a fraction of chord length
const BEND_STEP = 6;      // meters of bulge per wheel notch

export function createBuildTools({ scene, camera, domElement, getState, econ, hud, onChange }) {
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const pointer = new THREE.Vector2();

  // preview meshes
  const previewMat = new THREE.MeshBasicMaterial({ color: 0x7fd0ff, transparent: true, opacity: 0.55, depthWrite: false });
  let preview = null; // Mesh
  let snapMarker = new THREE.Mesh(
    new THREE.RingGeometry(1.2, 1.8, 24),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false })
  );
  snapMarker.rotation.x = -Math.PI / 2;
  snapMarker.position.y = 0.15;
  snapMarker.visible = false;
  scene.add(snapMarker);

  let dragging = false;
  let startPt = null;
  let bend = 0;         // current curve bulge in meters (signed, right = +)
  let lastValid = null;

  function groundPoint(e) {
    const rect = domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(groundPlane, hit) ? { x: hit.x, z: hit.z } : null;
  }

  // snap a raw point to: existing node > point on existing segment > grid point
  function snapPoint(p, { preferSeg = true } = {}) {
    const { net } = getState();
    // kill float dust so half-cell boundaries round consistently
    p = { x: Math.round(p.x * 1000) / 1000, z: Math.round(p.z * 1000) / 1000 };
    let bestNode = null;
    for (const node of net.nodes.values()) {
      const d = dist(p.x, p.z, node.x, node.z);
      if (d < SNAP_DIST && (!bestNode || d < bestNode.d)) {
        bestNode = { d, x: node.x, z: node.z, node: node.key };
      }
    }
    let bestSeg = null;
    if (preferSeg) {
      for (const seg of net.segments.values()) {
        const r = projectPointPath(p, seg.pts);
        if (r.d < SNAP_DIST && (!bestSeg || r.d < bestSeg.d)) {
          bestSeg = { d: r.d, x: r.x, z: r.z, onSeg: seg.id };
        }
      }
    }
    let best;
    if (bestNode && bestSeg) {
      // junction intent: clicking a crossing should start AT the node, not on
      // one of its streets a few decimeters away
      best = bestNode.d < 1.5 ? bestNode
        : (bestSeg.d < bestNode.d * 0.95 ? bestSeg : bestNode);
    } else {
      best = bestNode ?? bestSeg;
    }
    // grid point fallback — only to close tiny gaps (it must never steal the
    // endpoint of a deliberate drag: constrainEnd already keeps lattice lengths)
    const GRID_SNAP_MAX = 2.0;
    const gr = (v) => Math.sign(v) * Math.round(Math.abs(v) / CELL) * CELL;
    const gx = gr(p.x), gz = gr(p.z);
    const dg = Math.hypot(p.x - gx, p.z - gz);
    if (dg < GRID_SNAP_MAX && (!best || dg < best.d)) {
      best = { d: dg, x: gx, z: gz };
    }
    return best ?? { d: Infinity, x: p.x, z: p.z };
  }

  // constrain the free end to 45° direction steps and cell-multiple lengths
  function constrainEnd(start, raw) {
    const dx = raw.x - start.x, dz = raw.z - start.z;
    const len = Math.hypot(dx, dz);
    const ang = Math.round(Math.atan2(dz, dx) / ((Math.PI * 2) / DIRS)) * ((Math.PI * 2) / DIRS);
    const snappedLen = Math.max(CELL, Math.round(len / CELL) * CELL);
    return {
      x: start.x + Math.cos(ang) * snappedLen,
      z: start.z + Math.sin(ang) * snappedLen,
    };
  }

  function clearPreview() {
    if (preview) { scene.remove(preview); preview.geometry.dispose(); preview = null; }
  }

  function showPreview(pts, type, affordable) {
    clearPreview();
    const geo = ribbonGeometry(pts, roadWidth(ROAD_TYPES[type]), 0.3);
    previewMat.color.setHex(affordable ? 0x7fd0ff : 0xff5a4f);
    preview = new THREE.Mesh(geo, previewMat);
    scene.add(preview);
  }

  function onDown(e) {
    if (e.button !== 0) return;
    const tool = hud.tool;
    if (tool === 'select') return;
    const p = groundPoint(e);
    if (!p) return;
    if (tool === 'bulldoze') {
      doze(p);
      return;
    }
    const snap = snapPoint(p);
    startPt = { x: snap.x, z: snap.z };
    dragging = true;
    bend = 0;
    lastValid = null;
    // the wheel now bends the road instead of zooming
    getState().controls.enableZoom = false;
    // keep receiving move/up events even if the cursor leaves the canvas
    domElement.setPointerCapture?.(e.pointerId);
  }

  // turn the constrained chord (possibly bent) into the polyline to build and
  // validate it; returns the last valid state or null
  function evaluatePath(rawEnd) {
    // snap the endpoint onto nearby nodes/segments so connections close cleanly
    const snap = snapPoint(rawEnd);
    const end = snap.d < SNAP_DIST ? { x: snap.x, z: snap.z } : rawEnd;
    if (dist(startPt.x, startPt.z, end.x, end.z) < CELL * 0.4) { clearPreview(); return null; }
    let pts;
    if (Math.abs(bend) >= 0.75) {
      pts = arcPoints(startPt, end, bend) ?? [startPt, end];
    } else {
      // resolve collinear meeting (trim overshoots into district roads)
      const r = resolveConnection(getState().net, startPt, end);
      if (!r) { clearPreview(); return null; }
      pts = [r.a, r.b];
    }
    const v = validateAll(getState().net, pts, hud.tool, getState().buildings(), getState().districtRects());
    const affordable = v.ok && v.cost <= econ.budget;
    showPreview(pts, hud.tool, affordable);
    return { pts, type: hud.tool, bend, v };
  }

  function onMove(e) {
    const p = groundPoint(e);
    if (!p) return;
    if (!dragging) {
      // idle snap indicator
      const tool = hud.tool;
      if (tool !== 'select' && tool !== 'bulldoze') {
        const snap = snapPoint(p);
        snapMarker.position.set(snap.x, 0.15, snap.z);
        snapMarker.visible = true;
      } else {
        snapMarker.visible = false;
      }
      return;
    }
    const raw = constrainEnd(startPt, p);
    lastValid = evaluatePath(raw);
  }

  function onUp(e) {
    if (!dragging) return;
    dragging = false;
    getState().controls.enableZoom = true;
    domElement.releasePointerCapture?.(e.pointerId);
    clearPreview();
    if (!lastValid) return;
    const { pts, type, v } = lastValid;
    lastValid = null;
    if (!v.ok) { hud.toast(v.reason); return; }
    if (!charge(econ, v.cost)) { hud.toast('Not enough budget'); return; }

    // auto-split at proper crossings: pre-split existing segments against the path
    const res = commitPath(getState().net, pts, type, v.cost);
    if (res.error || !res.ids.length) {
      refund(econ, v.cost);
      hud.toast(res.error ?? 'Could not place road');
      return;
    }
    onChange();
  }

  function doze(p) {
    const { net, segMeshes } = getState();
    // pick the nearest segment within a reasonable grab distance
    let bestId = null, bestD = 8;
    for (const seg of net.segments.values()) {
      const r = projectPointPath(p, seg.pts);
      if (r.d < bestD) { bestD = r.d; bestId = seg.id; }
    }
    if (bestId == null) return;
    const seg = net.segments.get(bestId);
    if (seg.locked) { hud.toast('District roads cannot be removed'); return; }
    removeSegment(net, bestId);
    refund(econ, Math.round(seg.costPaid * 0.3));
    onChange();
  }

  // mouse wheel bends the road while dragging (zoom is suspended in onDown)
  function onWheel(e) {
    if (!dragging) return;
    e.preventDefault();
    const raw = constrainEnd(startPt, lastGround ?? startPt);
    const L = Math.hypot(raw.x - startPt.x, raw.z - startPt.z);
    const maxBend = L * MAX_BEND;
    bend = Math.max(-maxBend, Math.min(maxBend, bend + (e.deltaY < 0 ? BEND_STEP : -BEND_STEP)));
    lastValid = evaluatePath(raw);
  }

  // ground coords for the wheel update: reuse the last pointermove position
  let lastGround = null;

  domElement.addEventListener('pointerdown', onDown);
  domElement.addEventListener('pointermove', (e) => { lastGround = groundPoint(e); onMove(e); });
  domElement.addEventListener('pointerup', onUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });

  return {};
}
