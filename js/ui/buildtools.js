// Build tools: road drawing, bulldoze, previews. Pointer-driven (mouse, trackpad
// and touch — see doc/plan.md §6).
//
// Drawing model (OpenLoco/Simutrans hybrid, see doc/research-road-systems.md §3):
//  - Left-DRAG draws a single segment (unchanged classic flow).
//  - Left-CLICK anchors a chain point; every further click commits a segment
//    from the previous anchor and re-anchors there, so a whole multi-segment
//    road is one continuous gesture. Esc ends the chain, Backspace undoes the
//    last chained segment (full refund), clicking the anchor again ends it.
//    On touch the HUD Undo/Done buttons do the same job.
//  - Curve is its OWN tool mode (M7, known issue #9): only ⌒ Curve road
//    bends — mouse wheel / trackpad two-finger scroll while dragging or while
//    a chain is pending bends the chord into a circular arc. Deltas are
//    scaled by pixel distance (not per-event steps) so a notched wheel and a
//    smooth trackpad both give gradual control; zoom stays suspended on mouse
//    for the curve tool only, and straight tools keep wheel = camera zoom.
//    NOT on touch — there, pinch is the only zoom while chaining.
//  - A successful drag commit also re-anchors a chain at its end, so
//    drag → click → click continues the same road.
//
// Touch rules: a second finger is ALWAYS a camera gesture (pinch zoom/pan) —
// it never starts a road, never commits an anchor, and while a one-finger
// drawing drag is active the camera gesture is suppressed entirely so the
// road follows the drawing finger only.

import * as THREE from 'three';
import { CELL, dist, arcPoints, projectPointPath, segSegIntersect, pathLength } from '../core/math2d.js';
import { cellRect, parseCell } from '../core/districts.js';
import { validatePath, addSegment, removeSegment, splitSegment, resolveConnection, nearMissExtend, commitPath, replaceSegmentType } from '../core/roadgraph.js';
import { isWater, height, groundHeight } from '../core/terrain.js';
import { charge, refund } from '../core/economy.js';
import { canPlaceStation, STATION_COST, DEPOT_COST } from '../core/service.js';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { ribbonGeometry, ROUGH_AMP } from '../render/citymesh.js';

// full build validation: topology + terrain + buildings + district interiors.
// pts is the polyline to build (2 points = straight, more = curve samples).
// full build validation for sampled points: locked crossings (already in
// `pts` via validatePath), water/steepness, district no-build band and
// building obstacles. Exported for tests/tooling.
export function validateAll(net, pts, type, buildings, districtRects) {
  const v = validatePath(net, pts, type);
  if (!v.ok) return v;
  // districtRects may be derived district rects (cell bbox + 10 m street pad,
  // legacy callers/tests) OR live district objects with a `cells` set.
  // For multi-cell districts the bbox can include UNOWNED cells (L-shapes) —
  // build validation must only forbid the owned cells, otherwise the empty
  // land between arms of a grown district blocks roads to its inner streets.
  const bannedRects = [];
  for (const d of districtRects) {
    if (d?.cells) {
      for (const key of d.cells) {
        const { i, j } = parseCell(key);
        const c = cellRect(i, j);
        // 6 m inside each owned cell edge stays buildable (ring street +
        // apron); deeper inside is off-limits
        bannedRects.push({ minX: c.minX + 6, minZ: c.minZ + 6, maxX: c.maxX - 6, maxZ: c.maxZ - 6 });
      }
    } else if (d) {
      // legacy rect form: 16 m inset = 6 m inside the cell once the 10 m
      // street pad is accounted for
      bannedRects.push({ minX: d.minX + 16, minZ: d.minZ + 16, maxX: d.maxX - 16, maxZ: d.maxZ - 16 });
    }
  }
  for (const p of pts) {
    if (isWater(p.x, p.z)) return { ok: false, reason: 'Cannot build on water' };
    if (height(p.x, p.z) > 9) return { ok: false, reason: 'Slope too steep to build here' };
    for (const r of bannedRects) {
      if (p.x > r.minX && p.x < r.maxX && p.z > r.minZ && p.z < r.maxZ) {
        return { ok: false, reason: "Can't build inside districts" };
      }
    }
    for (const o of buildings) {
      // obstacle = the building's axis-aligned footprint (+ small margin);
      // coarse circle fallback for registries without rect extents
      if (o.ex !== undefined) {
        if (Math.abs(p.x - o.x) < o.ex + 1.2 && Math.abs(p.z - o.z) < o.ez + 1.2) {
          return { ok: false, reason: 'Blocked by buildings' };
        }
      } else if (dist(p.x, p.z, o.x, o.z) < o.r) {
        return { ok: false, reason: 'Blocked by buildings' };
      }
    }
  }
  return v;
}

const SNAP_DIST = 9;      // snap radius for nodes/segments/grid points
const DIRS = 8;           // 45° direction snapping
const MAX_BEND = 0.45;    // max bulge as a fraction of chord length
const BEND_STEP = 6;      // meters of bulge per 100 px of scroll (≈ one wheel notch)
const CLICK_PX = 8;       // screen-space threshold that separates a click from a drag

// M7 (owner idea 2026-12-29, known issue #9): curve drawing is its own tool
// mode, not a hidden wheel modifier on every road tool. The curve tool builds
// the standard street type; straight tools never bend and keep the wheel for
// the camera.
const roadTypeOf = (t) => (t === 'curve' ? 'street' : t);

export function createBuildTools({ scene, camera, domElement, getState, econ, hud, onChange, onSelectClick = null, onStationClick = null, onStationDoze = null, onAction = null }) {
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
  // chain anchor: filled disc so it reads differently from the hover snap ring
  let anchorMarker = new THREE.Mesh(
    new THREE.CircleGeometry(1.5, 24),
    new THREE.MeshBasicMaterial({ color: 0x8ee6a1, transparent: true, opacity: 0.95, depthWrite: false })
  );
  anchorMarker.rotation.x = -Math.PI / 2;
  anchorMarker.position.y = 0.15;
  anchorMarker.visible = false;
  scene.add(anchorMarker);

  // lot placement preview (fuel.md F2/F4): a translucent lot footprint,
  // green where the validation passes, red where it fails. Used by the
  // station tool AND the depot tool (same lot family, same validation).
  const stationPreview = new THREE.Mesh(
    new THREE.BoxGeometry(19, 0.5, 14),
    new THREE.MeshBasicMaterial({ color: 0x8ee6a1, transparent: true, opacity: 0.4, depthWrite: false }),
  );
  stationPreview.visible = false;
  scene.add(stationPreview);

  // one-way preview arrow (M7/known issue #10): a flat painted triangle at the
  // pending road's midpoint pointing along the draw direction — same paint
  // language as the committed road's chevrons, readable from every camera angle
  const oneWayArrow = new THREE.Mesh(
    (() => {
      const g = new THREE.BufferGeometry();
      // triangle pointing +z in local space, lying in the ground plane
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        0, 0, 4.5, -1.8, 0, -1.8, 1.8, 0, -1.8,
      ], 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1], 2));
      g.setIndex([0, 2, 1]); // up-facing winding (front side seen from above)
      g.computeVertexNormals();
      return g;
    })(),
    new THREE.MeshBasicMaterial({ color: 0xeceadf, transparent: true, opacity: 0.85, depthWrite: false }),
  );
  oneWayArrow.visible = false;
  scene.add(oneWayArrow);
  function showOneWayArrow(pts, visible) {
    if (!visible || !pts || pts.length < 2) { oneWayArrow.visible = false; return; }
    // midpoint of the path length, pointing along the local tangent
    let total = 0;
    const lens = [];
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      lens.push(l); total += l;
    }
    let half = total / 2, mi = 0;
    while (mi < lens.length - 1 && half > lens[mi]) { half -= lens[mi]; mi++; }
    const a = pts[mi], b = pts[mi + 1];
    const dx = (b.x - a.x) / lens[mi], dz = (b.z - a.z) / lens[mi];
    const mx = a.x + dx * half, mz = a.z + dz * half;
    oneWayArrow.position.set(mx, groundHeight(mx, mz) + 0.4, mz);
    // geometry points +z; yaw rotates +z onto (dx, dz)
    oneWayArrow.rotation.set(0, Math.atan2(dx, dz), 0);
    oneWayArrow.visible = true;
  }

  let dragging = false;
  let startPt = null;
  let bend = 0;         // current curve bulge in meters (signed, right = +)
  let lastValid = null;
  let pending = null;   // { sx, sy, snap } — left button down, drag-vs-click undecided
  let chain = null;     // { anchor, tool, stack: [{ segId, cost, start }] } | null
  let rightDown = null; // { x, y } — right button down, click-vs-pan undecided
  let replacePick = null;   // { segId, start: {x,z}, cur: {x,z} } while pressing on a road
  let replaceHoverId = null; // segment under the cursor in Replace mode

  // --- touch bookkeeping ---------------------------------------------------------
  // Touch pointers must coexist with OrbitControls' pinch gestures: the first
  // finger builds, every further finger belongs to the camera, and a gesture
  // that ever had two fingers down never commits an anchor.
  const isTouch = (e) => e.pointerType === 'touch';
  const touches = new Set(); // pointerIds of currently down touch pointers
  let buildPointer = null;   // touch pointer that owns the current build gesture
  let multiTouch = false;    // 2+ fingers were down during the current gesture
  let gestureTouch = false;  // the gesture that started the chain came from touch
  let touchDrag = false;     // a touch drag is active → camera 2-finger suppressed

  function setZoomSuspended(suspend, force = false) {
    // On touch, zoom is never suspended: pinch (OrbitControls DOLLY_PAN) is the
    // only zoom while a chain is pending. Mouse/trackpad wheel must stay
    // suspended so the scroll bends the road instead of zooming.
    if (!force && gestureTouch) return;
    getState().controls.enableZoom = !suspend;
  }

  // while a one-finger touch drag draws a road, two-finger camera gestures are
  // off so the road end tracks the drawing finger only
  function setTouchCameraLock(lock) {
    const controls = getState().controls;
    if (controls.touches) controls.touches.TWO = lock ? null : THREE.TOUCH.DOLLY_PAN;
    touchDrag = lock;
  }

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

  // strict 10 m lattice point (the station tool: lots place on the grid,
  // never free)
  function gridSnap(p) {
    return { x: Math.round(p.x / CELL) * CELL, z: Math.round(p.z / CELL) * CELL };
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
    oneWayArrow.visible = false;
    hud.setCost?.(null);
  }

  function showPreview(pts, type, affordable) {
    clearPreview();
    const geo = ribbonGeometry(pts, roadWidth(ROAD_TYPES[type]), 0.3, 7, type === 'dirt' ? ROUGH_AMP : 0);
    previewMat.color.setHex(affordable ? 0x7fd0ff : 0xff5a4f);
    preview = new THREE.Mesh(geo, previewMat);
    scene.add(preview);
    // one-way: the arrow says which way traffic will flow (draw direction)
    showOneWayArrow(pts, ROAD_TYPES[type]?.oneway);
  }

  // live cost feedback for the pending road: the segment's own cost, the
  // running chain total (already-committed chain segments + this one), or the
  // validation reason when the preview is blocked
  function updatePathCost(ev) {
    const v = ev?.v;
    if (!v) { hud.setCost?.(null); return; }
    if (!v.ok) { hud.setCost?.(v.reason ?? 'Cannot build here', true); return; }
    const affordable = v.cost <= econ.budget;
    const chainCost = chain ? chain.stack.reduce((sum, s) => sum + s.cost, 0) : 0;
    let text = `$${v.cost.toLocaleString()}`;
    if (chainCost > 0) text += ` · total $${(chainCost + v.cost).toLocaleString()}`;
    if (!affordable) text += ' · over budget';
    hud.setCost?.(text, !affordable);
  }

  // live cost chip for the lot tools (station $1500 / depot $2000)
  function lotCost() { return hud.tool === 'depot' ? DEPOT_COST : STATION_COST; }

  function updateStationCost(v) {
    const cost = lotCost();
    const affordable = v.ok && cost <= econ.budget;
    const text = `$${cost.toLocaleString()}`;
    if (!v.ok) { hud.setCost?.(`${text} · ${v.reason}`, true); return; }
    hud.setCost?.(affordable ? text : `${text} · over budget`, !affordable);
  }

  // --- Replace tool (change an existing road's type, incl. locked district roads)
  const replacementType = () => hud.replaceType ?? 'oneway';

  function nearestSegment(p, maxD = 10) {
    const { net } = getState();
    let best = null;
    for (const seg of net.segments.values()) {
      const r = projectPointPath(p, seg.pts);
      if (r.d < maxD && (!best || r.d < best.d)) best = { d: r.d, seg };
    }
    return best?.seg ?? null;
  }

  function replacementCost(seg, newType) {
    if (seg.type === newType) return 0;
    const oldRate = ROAD_TYPES[seg.type]?.costPerM ?? 0;
    const newRate = ROAD_TYPES[newType]?.costPerM ?? 0;
    return Math.max(0, Math.round(pathLength(seg.pts) * (newRate - oldRate)));
  }

  // one-way direction from the drag vector projected on the segment (a→b);
  // a plain click keeps the segment's own orientation
  function replacementReverse(seg, pick) {
    if (replacementType() !== 'oneway' || !pick) return false;
    const dx = pick.cur.x - pick.start.x, dz = pick.cur.z - pick.start.z;
    if (Math.hypot(dx, dz) < 4) return false;
    const ax = seg.pts.at(-1).x - seg.pts[0].x, az = seg.pts.at(-1).z - seg.pts[0].z;
    return dx * ax + dz * az < 0;
  }

  function updateReplacePreview() {
    const { net } = getState();
    const segId = replacePick?.segId ?? replaceHoverId;
    const seg = segId != null ? net.segments.get(segId) : null;
    if (!seg) { clearPreview(); return; }
    const type = replacementType();
    const def = ROAD_TYPES[type];
    if (!def) { clearPreview(); return; }
    const reverse = replacementReverse(seg, replacePick);
    const same = seg.type === type && !reverse;
    const cost = replacementCost(seg, type);
    const affordable = cost <= econ.budget;
    const pts = reverse ? seg.pts.slice().reverse() : seg.pts;
    showPreview(pts, type, affordable);
    if (same) {
      hud.setCost?.(`Already ${def.name}`, false);
    } else {
      const oldName = ROAD_TYPES[seg.type]?.name ?? seg.type;
      let text = `${oldName} → ${def.name} · $${cost.toLocaleString()}`;
      if (!affordable) text += ' · over budget';
      hud.setCost?.(text, !affordable);
    }
    // the one-way preview arrow inside showPreview uses the preview polyline's
    // own direction; reverse pts above so the arrow matches the drag direction
  }

  function commitReplace(pick) {
    const { net } = getState();
    const seg = net.segments.get(pick.segId);
    if (!seg) { clearPreview(); return; }
    const type = replacementType();
    const def = ROAD_TYPES[type];
    if (!def) { clearPreview(); return; }
    const reverse = replacementReverse(seg, pick);
    if (seg.type === type && !reverse) {
      hud.toast?.(`Already ${def.name}`, false);
      clearPreview();
      return;
    }
    const cost = replacementCost(seg, type);
    if (!charge(econ, cost)) { hud.toast('Not enough budget'); clearPreview(); return; }
    const res = replaceSegmentType(net, seg.id, type, {
      reverse,
      costPaid: (seg.costPaid ?? 0) + cost,
    });
    if (!res) {
      refund(econ, cost);
      hud.toast('Could not replace road');
      clearPreview();
      return;
    }
    onChange();
    onAction?.('build', type); // SFX hook (settings.md S2) — replace is a build action
    clearPreview();
    hud.toast?.(`Road replaced with ${def.name}${seg.locked ? '' : ` ($${cost.toLocaleString()})`}`, false);
  }

  function setAnchorMarker(p) {
    anchorMarker.position.set(p.x, 0.15, p.z);
    anchorMarker.visible = true;
  }

  // --- chain state -------------------------------------------------------------

  function setChain(anchor) {
    chain = { anchor, tool: hud.tool, stack: chain ? chain.stack : [] };
    hud.setCost?.(null);
    setAnchorMarker(anchor);
    // only the curve tool bends: its wheel is the bulge control, everything
    // else keeps wheel = camera zoom
    setZoomSuspended(hud.tool === 'curve');
  }

  function reAnchor(p) {
    chain.anchor = { x: p.x, z: p.z };
    setAnchorMarker(p);
  }

  function endChain() {
    if (!chain) return;
    chain = null;
    anchorMarker.visible = false;
    clearPreview();
    setZoomSuspended(false, true);
  }

  // right-click / Esc / Done button / pointercancel: back out of whatever
  // build state is active
  function cancelBuild() {
    pending = null;
    buildPointer = null;
    replacePick = null;
    replaceHoverId = null;
    if (touchDrag) setTouchCameraLock(false);
    if (dragging) {
      dragging = false;
      lastValid = null;
    }
    clearPreview();
    if (chain) endChain();
    else setZoomSuspended(false, true);
  }

  // --- path evaluation / commit -------------------------------------------------

  // turn a constrained chord (possibly bent) into the polyline to build and
  // validate it; returns the last valid state or null
  function evaluatePath(start, rawEnd, bendVal) {
    // snap the endpoint onto nearby nodes/segments so connections close cleanly
    const snap = snapPoint(rawEnd);
    let end = snap.d < SNAP_DIST ? { x: snap.x, z: snap.z } : rawEnd;
    const net = getState().net;
    // near-miss connect at BOTH ends: a lattice-rounded end (or a free-hand
    // start) up to ~2.5 cells short of a road it was aimed at grows onto that
    // road's centerline, so every draw either crosses or T-connects — Mini
    // Motorways' lesson that starting a draw is the hard problem. Parallel
    // roads never cross the ray, so deliberate parallel builds stay put.
    if (!snap.node && !snap.onSeg) end = nearMissExtend(net, start, end);
    let sta = start;
    const startSnap = snapPoint(start);
    if (!startSnap.node && !startSnap.onSeg) sta = nearMissExtend(net, end, sta);
    if (dist(sta.x, sta.z, end.x, end.z) < CELL * 0.4) { clearPreview(); return null; }
    let pts;
    if (Math.abs(bendVal) >= 0.75) {
      pts = arcPoints(sta, end, bendVal) ?? [sta, end];
    } else {
      // resolve collinear meeting (trim overshoots into district roads)
      const r = resolveConnection(net, sta, end);
      if (!r) { clearPreview(); return null; }
      pts = [r.a, r.b];
    }
    const v = validateAll(getState().net, pts, roadTypeOf(hud.tool), getState().buildings(), getState().districtRects());
    const affordable = v.ok && v.cost <= econ.budget;
    showPreview(pts, roadTypeOf(hud.tool), affordable);
    updatePathCost({ v });
    return { pts, type: roadTypeOf(hud.tool), bend: bendVal, v };
  }

  // validate + charge + commit an evaluated path. Returns the commitPath
  // result on success, null otherwise.
  function tryCommit(ev) {
    if (!ev) return null;
    if (!ev.v.ok) { hud.toast(ev.v.reason); return null; }
    if (!charge(econ, ev.v.cost)) { hud.toast('Not enough budget'); return null; }
    // auto-split at proper crossings: pre-split existing segments against the path
    const res = commitPath(getState().net, ev.pts, ev.type, ev.v.cost);
    if (res.error || !res.ids.length) {
      refund(econ, ev.v.cost);
      hud.toast(res.error ?? 'Could not place road');
      return null;
    }
    onChange();
    onAction?.('build', ev.type); // SFX hook (settings.md S2) + tutorial trigger
    return res;
  }

  // --- input handlers ------------------------------------------------------------

  function onDown(e) {
    // secondary finger: always a camera gesture (pinch), never a build action
    if (isTouch(e)) {
      if (touches.has(e.pointerId)) return;
      touches.add(e.pointerId);
      if (touches.size > 1) { multiTouch = true; return; }
      buildPointer = e.pointerId;
      gestureTouch = true;
    } else {
      gestureTouch = false;
    }
    // Shift+left-drag is the trackpad pan gesture — camera owns it
    if (e.shiftKey && !isTouch(e)) return;
    if (e.button === 2) {
      // right button: remember position so a right-CLICK (not a pan drag)
      // can cancel the pending/active build below
      rightDown = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.button !== 0) return;
    const tool = hud.tool;
    if (tool === 'select') {
      endChain();
      // Select mode: a left click picks a car (or deselects on empty ground)
      if (onSelectClick) onSelectClick(e);
      return;
    }
    if (tool === 'fuelStation' || tool === 'depot') {
      // click-to-place: validation + charge + registry happen in main.js.
      // Lots snap to the 10 m lattice — no free placement.
      endChain();
      stationPreview.visible = false;
      hud.setCost?.(null);
      const p = groundPoint(e);
      if (p && onStationClick) onStationClick(gridSnap(p), tool);
      return;
    }
    if (tool === 'bulldoze') { endChain(); doze(groundPoint(e)); return; }
    if (tool === 'replace') {
      // pick the road under the pointer; direction (for one-way) can be set
      // by dragging along the road before releasing
      endChain();
      replacePick = null;
      const p = groundPoint(e);
      if (p) {
        const seg = nearestSegment(p);
        if (seg) replacePick = { segId: seg.id, start: p, cur: p };
      }
      if (replacePick) {
        updateReplacePreview();
        domElement.setPointerCapture?.(e.pointerId);
      }
      return;
    }
    replacePick = null;
    replaceHoverId = null;
    if (chain && chain.tool !== tool) endChain(); // switched road type → chain is stale
    const p = groundPoint(e);
    if (!p) return;
    // don't commit to drag-or-click yet: a click advances/starts the chain,
    // a drag past CLICK_PX starts a fresh segment from this point
    pending = { sx: e.clientX, sy: e.clientY, snap: snapPoint(p) };
    // keep receiving move/up events even if the cursor leaves the canvas
    domElement.setPointerCapture?.(e.pointerId);
  }

  function onMove(e) {
    // a second finger must not move the road the first finger is drawing
    if (isTouch(e) && buildPointer != null && e.pointerId !== buildPointer) return;
    const p = groundPoint(e);
    if (!p) return;
    if (hud.tool === 'replace') {
      snapMarker.visible = false;
      stationPreview.visible = false;
      if (replacePick) {
        replacePick.cur = p;
        updateReplacePreview();
      } else {
        const seg = nearestSegment(p);
        replaceHoverId = seg?.id ?? null;
        if (seg) updateReplacePreview();
        else clearPreview();
      }
      return;
    }
    if (dragging) {
      const raw = constrainEnd(startPt, p);
      lastValid = evaluatePath(startPt, raw, bend);
      return;
    }
    if (pending && !multiTouch && (e.buttons === undefined || (e.buttons & 1))) {
      // drag begins only once the pointer clearly moved — before that it might
      // still be a chain click (OpenLoco's tool-down/tool-drag split)
      if (Math.hypot(e.clientX - pending.sx, e.clientY - pending.sy) > CLICK_PX) {
        startPt = pending.snap; // a drag always starts a fresh road at the down point
        pending = null;
        dragging = true;
        bend = 0;
        lastValid = null;
        // only the curve tool's wheel bends the road — straight tools keep
        // wheel = zoom, so nothing to suspend there
        setZoomSuspended(hud.tool === 'curve');
        if (isTouch(e)) setTouchCameraLock(true);
        const raw = constrainEnd(startPt, p);
        lastValid = evaluatePath(startPt, raw, bend);
      }
      return;
    }
    // idle: chain preview, or just the hover snap indicator
    const tool = hud.tool;
    if (tool === 'fuelStation' || tool === 'depot') {
      clearPreview();
      snapMarker.visible = false;
      // ghost lot footprint on the 10 m lattice, tinted by the live validation
      const gp = gridSnap(p);
      const v = canPlaceStation(getState().net, gp.x, gp.z, getState().buildings());
      stationPreview.material.color.setHex(v.ok ? 0x8ee6a1 : 0xff5a4f);
      stationPreview.position.set(gp.x, groundHeight(gp.x, gp.z) + 0.25, gp.z);
      stationPreview.visible = true;
      updateStationCost(v);
      return;
    }
    stationPreview.visible = false;
    if (chain && chain.tool === tool) {
      const raw = constrainEnd(chain.anchor, p);
      evaluatePath(chain.anchor, raw, bend); // preview only; commit happens on click
    } else {
      clearPreview();
      if (tool !== 'select' && tool !== 'bulldoze') {
        const snap = snapPoint(p);
        snapMarker.position.set(snap.x, 0.15, snap.z);
        snapMarker.visible = true;
      } else {
        snapMarker.visible = false;
      }
    }
  }

  function onUp(e) {
    domElement.releasePointerCapture?.(e.pointerId);
    if (e.button === 2) {
      // right-click (no pan drag) cancels the build state: active drag,
      // pending click, and any chain — Mini Motorways' "back out" gesture
      const wasDown = rightDown;
      rightDown = null;
      if (wasDown && Math.hypot(e.clientX - wasDown.x, e.clientY - wasDown.y) < CLICK_PX) {
        cancelBuild();
      }
      return;
    }
    if (e.button !== 0) return;
    if (hud.tool === 'replace') {
      const pick = replacePick;
      replacePick = null;
      replaceHoverId = null;
      if (pick) commitReplace(pick);
      return;
    }
    // try/finally so touch flags always reset once the last finger lifts —
    // including the paths that return early below
    try {
      if (isTouch(e)) {
        const wasMulti = multiTouch;
        touches.delete(e.pointerId);
        // a secondary finger lifting never commits anything
        if (buildPointer != null && e.pointerId !== buildPointer) return;
        buildPointer = null;
        // a gesture that ever had two fingers down never places an anchor
        // (an active drag is exempt: it was already a deliberate draw)
        if (wasMulti && !dragging) { pending = null; return; }
      }
      if (touchDrag) setTouchCameraLock(false);
      if (dragging) {
        dragging = false;
        clearPreview();
        const lv = lastValid;
        lastValid = null;
        const res = tryCommit(lv);
        if (res) {
          // the road continues: re-anchor (or start) a chain at the new endpoint
          if (chain) reAnchor({ x: lv.pts.at(-1).x, z: lv.pts.at(-1).z });
          else setChain({ x: lv.pts.at(-1).x, z: lv.pts.at(-1).z });
        }
        if (!chain) setZoomSuspended(false, true);
        return;
      }
      const pend = pending;
      pending = null;
      if (!pend) return;
      const p = groundPoint(e);
      if (!p) return;
      const snap = snapPoint(p);
      if (chain && chain.tool === hud.tool) {
        if (dist(snap.x, snap.z, chain.anchor.x, chain.anchor.z) < 0.6) { endChain(); return; }
        const raw = constrainEnd(chain.anchor, snap);
        const ev = evaluatePath(chain.anchor, raw, bend);
        clearPreview();
        const start = chain.anchor;
        const res = tryCommit(ev);
        if (res) {
          chain.stack.push({ ids: res.ids, cost: ev.v.cost, start });
          reAnchor({ x: ev.pts.at(-1).x, z: ev.pts.at(-1).z });
          bend = 0;
        }
      } else {
        // first click starts a chain at the snapped point
        setChain({ x: snap.x, z: snap.z });
        hud.toast(chainHintText(), false);
      }
    } finally {
      if (touches.size === 0) { multiTouch = false; gestureTouch = false; }
    }
  }

  function doze(p) {
    // a doze click on a station lot removes the station (main.js refunds +
    // rebuilds) — the road under the lot is left alone
    if (onStationDoze?.(p)) return;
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
    onAction?.('bulldoze'); // SFX hook (settings.md S2)
  }

  // mouse wheel / trackpad scroll bends the pending road (drag or chain) — but
  // ONLY for the curve tool (M7: curve is its own mode; straight tools never
  // bend, so the wheel stays with the camera zoom there). Zoom is suspended
  // for mouse curve gestures (setZoomSuspended). Deltas are scaled by pixel
  // distance so a smooth trackpad bends gradually instead of jumping a full
  // step per tiny scroll event; a notched wheel notch (~100 px) bends the same
  // 6 m as before. Per-event clamp keeps a momentum flick from teleporting the
  // bulge to its limit.
  const BEND_PER_PX = BEND_STEP / 100;
  function onWheel(e) {
    if (hud.tool !== 'curve') return; // straight tools: zoom falls through to the camera
    const start = dragging ? startPt : (chain ? chain.anchor : null);
    if (!start) return;
    e.preventDefault();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;       // lines → px
    else if (e.deltaMode === 2) dy *= 100; // pages → px
    dy = Math.max(-120, Math.min(120, dy));
    const raw = constrainEnd(start, lastGround ?? start);
    const L = Math.hypot(raw.x - start.x, raw.z - start.z);
    const maxBend = L * MAX_BEND;
    bend = Math.max(-maxBend, Math.min(maxBend, bend - dy * BEND_PER_PX));
    const ev = evaluatePath(start, raw, bend);
    if (dragging) lastValid = ev;
  }

  // keyboard: Esc ends the chain (or leaves build mode when no chain is
  // active), Backspace undoes the last chained segment
  const keyTarget = (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    ? window : domElement;
  keyTarget.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault?.();
      if (dragging || pending) { cancelBuild(); return; }
      if (chain) { endChain(); return; }
      if (hud.tool !== 'select' && hud.tool !== 'bulldoze') {
        clearPreview();
        hud.setTool?.('select');
      }
      return;
    }
    if (!chain) return;
    if (e.key === 'Backspace' || e.key === 'z' || e.key === 'Z') {
      e.preventDefault?.();
      chainUndo();
    }
  });

  function chainUndo() {
    const last = chain.stack.pop();
    if (!last) { endChain(); return; }
    const { net } = getState();
    // the pieces may have been split further by later edits; remove what's left
    for (const id of last.ids) {
      const seg = net.segments.get(id);
      if (seg && !seg.locked) removeSegment(net, id);
    }
    refund(econ, last.cost); // undo, not demolition — full refund
    onChange();
    reAnchor(last.start);
    bend = 0;
    if (lastGround) {
      const raw = constrainEnd(chain.anchor, lastGround);
      evaluatePath(chain.anchor, raw, bend);
    }
  }

  // touch: a canceled pointer (browser takes over, e.g. edge swipe) backs out
  function onPointerCancel(e) {
    if (!isTouch(e)) return;
    touches.delete(e.pointerId);
    if (buildPointer != null && e.pointerId !== buildPointer) return;
    cancelBuild();
    if (touches.size === 0) { multiTouch = false; gestureTouch = false; }
  }

  // ground coords for the wheel update: reuse the last pointermove position
  let lastGround = null;

  domElement.addEventListener('pointerdown', onDown);
  domElement.addEventListener('pointermove', (e) => {
    // don't let a secondary finger move the wheel-bend reference point
    if (!isTouch(e) || buildPointer == null || e.pointerId === buildPointer) {
      lastGround = groundPoint(e);
    }
    onMove(e);
  });
  domElement.addEventListener('pointerup', onUp);
  domElement.addEventListener('pointercancel', onPointerCancel);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  // right-click cancels the build tool — don't let the browser menu through
  domElement.addEventListener('contextmenu', (e) => e.preventDefault());

  // chain hint, per tool and input family (touch has no Esc/wheel/Backspace)
  const coarsePointer = typeof matchMedia === 'function'
    && matchMedia('(pointer: coarse)').matches;
  const chainHintText = () => (coarsePointer
    ? 'Tap to continue the road · Done ends it · Pinch zooms'
    : hud.tool === 'curve'
      ? 'Click to continue the arc · Wheel bends it · Esc finishes · Backspace undoes'
      : 'Click to continue the road · Esc finishes · Backspace undoes');

  return {
    // HUD Undo/Done buttons (also the touch path for Esc / Backspace)
    cancel: cancelBuild,
    undo: chainUndo,
    // test/debug visibility (test/debug-touch.mjs): live build-tool state
    debug: {
      get chain() { return chain; },
      get dragging() { return dragging; },
      get pending() { return pending; },
      get replacePick() { return replacePick; },
      get replaceHoverId() { return replaceHoverId; },
    },
  };
}
