// Car inspector (doc/inspector.md): click a car in Select mode → a ring marker,
// a route overlay on the road and a DOM panel with the car's identity
// (derived licence plate), type, state and trip data. Optional Follow toggle
// hands the camera to the car until any manual camera gesture cancels it.
//
// Everything is DERIVED from the live car object — the car gains no
// inspector-specific state (plateFor(id, seed) is a pure function; the
// savegame already preserves car.id, so plates are stable across reloads).

import * as THREE from 'three';
import { plateFor, VEHICLE_TYPES } from '../data/vehicles.js';
import { ROAD_TYPES, roadWidth } from '../data/roads.js';
import { roadSurfaceY } from '../render/citymesh.js';
import { routePts } from '../render/routepath.js';
import { createRouteOverlay } from '../render/routemesh.js';
import { groundHeight } from '../core/terrain.js';
import { stationLoad, serviceRate, SLOTS } from '../core/service.js';
import { buildingStats } from '../core/buildingStats.js';

const ACCENT = 0x35e0ff;
const PANEL_HZ = 10;      // panel DOM refresh (per second)
const OVERLAY_HZ = 4;     // route overlay rebuild (per second)

export function createInspector({ scene, camera, domElement, getState, camRig }) {
  const overlay = createRouteOverlay(scene);

  // selection ring under the selected car
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(2.1, 2.8, 32),
    new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.85, depthWrite: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);

  // building selection mark (inspector.md I5): a footprint-sized rectangle
  // (the car ring is the wrong shape) — translucent fill + accent outline,
  // rotated to the building's orientation, riding the flattened district ground
  const markFill = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.12, depthWrite: false }),
  );
  const markOutline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 0, -0.5),
      new THREE.Vector3(0.5, 0, 0.5), new THREE.Vector3(-0.5, 0, 0.5),
    ]),
    new THREE.LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.9 }),
  );
  const bmark = new THREE.Group();
  bmark.add(markFill, markOutline);
  bmark.visible = false;
  scene.add(bmark);

  function placeBuildingMark(b) {
    const pad = 0.9; // m of outline air around the footprint
    markFill.scale.set(b.w + pad, 1, b.l + pad);
    markOutline.scale.set(b.w + pad, 1, b.l + pad);
    bmark.position.set(b.x, groundHeight(b.x, b.z) + 0.15, b.z);
    bmark.rotation.y = b.rot;
    bmark.visible = true;
  }

  // --- selection state ---------------------------------------------------------
  // { kind: 'car', id } | { kind: 'waiting', entry } | { kind: 'station', id }
  // | { kind: 'building', entry } | null
  let sel = null;
  let following = false;
  let panelT = 0;
  let overlayT = 0;

  function resolve() {
    if (!sel) return null;
    const st = getState();
    if (sel.kind === 'car') {
      const car = st.fleet.byId.get(sel.id);
      if (!car) { clear(false); return null; }
      return car;
    }
    if (sel.kind === 'station') {
      const station = st.service.stations.find((s) => s.id === sel.id);
      if (!station) { clear(false); return null; } // bulldozed
      return station;
    }
    if (sel.kind === 'building') {
      // growth rebuilds the layout — identity is by reference in the live list
      const list = st.buildings?.() ?? [];
      if (!list.includes(sel.entry)) { clear(false); return null; }
      return sel.entry;
    }
    if (!st.dem.waiting.includes(sel.entry)) { clear(false); return null; }
    return sel.entry;
  }

  function select(next) {
    clear(false);
    sel = next;
    panel.hidden = false;
    panelT = 1; // refresh immediately
    if (next.kind === 'building') placeBuildingMark(next.entry);
    refreshPanel(resolve());
  }

  // clear the selection; notify=false keeps follow out of it (internal calls
  // during resolve() must not fight the follow getter)
  function clear(stopFollow = true) {
    sel = null;
    ring.visible = false;
    bmark.visible = false;
    overlay.set(null);
    panel.hidden = true;
    if (stopFollow && following) unfollow();
  }

  function pickAt(e) {
    const st = getState();
    const rect = domElement.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const halfH = rect.height / 2;
    const tanF = Math.tan((camera.fov * Math.PI) / 360);
    const v = new THREE.Vector3();
    let best = null;
    let bestD = Infinity;
    const consider = (x, z, ref) => {
      v.set(x, 0, z);
      const d3 = camera.position.distanceTo(v);
      if (d3 < 1) return;
      // grab sphere ≈ 3.2 m around the car, in pixels at its depth,
      // clamped so far-away clicks still work and close clicks stay precise
      const grab = Math.min(Math.max((3.2 * halfH) / (d3 * tanF), 10), 60);
      v.project(camera);
      const sx = (v.x * 0.5 + 0.5) * rect.width;
      const sy = (-v.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - px, sy - py);
      if (d <= grab && d < bestD) { bestD = d; best = ref; }
    };
    for (const car of st.fleet.cars) consider(car.x, car.z, { kind: 'car', id: car.id });
    for (const w of st.dem.waiting) if (w.vis) consider(w.vis.x, w.vis.z, { kind: 'waiting', entry: w });
    // stations last (cars win a contest at the same pixel distance): a bigger
    // grab sphere since the lot is large — a click anywhere near the pumps
    // selects the station
    for (const s of st.service.stations) {
      v.set(s.x, 0, s.z);
      const d3 = camera.position.distanceTo(v);
      if (d3 < 1) continue;
      const grab = Math.min(Math.max((9 * halfH) / (d3 * tanF), 14), 120);
      v.project(camera);
      const sx = (v.x * 0.5 + 0.5) * rect.width;
      const sy = (-v.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - px, sy - py);
      if (d <= grab && d < bestD) { bestD = d; best = { kind: 'station', id: s.id }; }
    }
    if (best) select(best);
    else pickBuilding(px, py, rect); // buildings only when no car is in grab radius (I5)
  }

  // Building pick fallback (inspector.md I5, plan.md M6): cast the click ray
  // onto the (flattened) district ground and take the building whose rotated
  // footprint contains the point. Iterating the ray/ground height twice keeps
  // the pick honest on mildly undulating terrain — districts are flattened, so
  // this converges immediately in practice.
  function pickBuilding(px, py, rect) {
    const st = getState();
    const list = st.buildings?.() ?? [];
    if (!list.length) { clear(); return; }
    const nx = (px / rect.width) * 2 - 1;
    const ny = -(py / rect.height) * 2 + 1;
    const dir = new THREE.Vector3(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
    // ray: camera.position + t*dir; solve for y = h iteratively (start at 0)
    let y = 0;
    let point = null;
    for (let it = 0; it < 3; it++) {
      const t = dir.y !== 0 ? (y - camera.position.y) / dir.y : -1;
      if (t <= 0) { clear(); return; }
      point = new THREE.Vector3(
        camera.position.x + dir.x * t,
        y,
        camera.position.z + dir.z * t,
      );
      const h = groundHeight(point.x, point.z);
      if (Math.abs(h - y) < 0.05) break;
      y = h;
    }
    for (const b of list) {
      const dx = point.x - b.x, dz = point.z - b.z;
      const c = Math.cos(b.rot), s = Math.sin(b.rot);
      // inverse of the layout transform (x' = x c + z s, z' = −x s + z c)
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) <= b.ex && Math.abs(lz) <= b.ez) {
        select({ kind: 'building', entry: b });
        return;
      }
    }
    clear(); // empty ground click = deselect (same rule as cars)
  }

  // --- follow (I3) ---------------------------------------------------------------
  function followGetter() {
    const c = resolve();
    if (!c || sel.kind !== 'car') return null;
    return { x: c.x, y: 0, z: c.z };
  }
  function unfollow() {
    following = false;
    camRig.clearFollow(false);
    followBtn.classList.remove('active');
  }
  function toggleFollow() {
    if (following) { unfollow(); return; }
    if (!sel || sel.kind !== 'car') return;
    following = true;
    followBtn.classList.add('active');
    camRig.setFollow(followGetter, () => { following = false; followBtn.classList.remove('active'); });
  }

  // --- panel ---------------------------------------------------------------------
  const panel = document.createElement('div');
  panel.id = 'inspector';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Inspector');
  panel.innerHTML = `
    <div class="insp-head">
      <span class="insp-plate"></span>
      <button class="insp-follow" title="Follow this car with the camera">⟳ Follow</button>
      <button class="insp-close" title="Close (Esc)" aria-label="Close inspector">×</button>
    </div>
    <div class="insp-type"></div>
    <div class="insp-state"></div>
    <div class="insp-fuel"></div>
    <div class="insp-route"></div>
    <div class="insp-trip"></div>`;
  document.getElementById('hud').appendChild(panel);
  const plateEl = panel.querySelector('.insp-plate');
  const typeEl = panel.querySelector('.insp-type');
  const stateEl = panel.querySelector('.insp-state');
  const fuelEl = panel.querySelector('.insp-fuel');
  const routeEl = panel.querySelector('.insp-route');
  const tripEl = panel.querySelector('.insp-trip');
  const followBtn = panel.querySelector('.insp-follow');
  followBtn.addEventListener('click', toggleFollow);
  panel.querySelector('.insp-close').addEventListener('click', () => clear());

  // Esc exits follow first (keeps the selection); a second Esc closes the
  // panel. Clicking empty ground / × / a new click also deselects (see pickAt
  // + buildtools' select-mode hook).
  const keyTarget = typeof window !== 'undefined' ? window : domElement;
  keyTarget.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (following) unfollow();
    else if (sel) clear();
  });

  const fmtTime = (s) => {
    if (!Number.isFinite(s) || s <= 0) return '—';
    const m = Math.floor(s / 60);
    const ss = Math.round(s % 60);
    return m > 0 ? `${m}:${String(ss).padStart(2, '0')}` : `${ss}s`;
  };
  const colorHex = (c) => `#${(c ?? 0x888888).toString(16).padStart(6, '0')}`;

  function refreshPanel(obj) {
    if (!obj) return;
    const st = getState();
    followBtn.style.display = ''; // the station branch hides it (no follow)
    if (sel.kind === 'station') {
      followBtn.style.display = 'none';
      const s = obj;
      const rate = serviceRate(s, st.fleet.simT);
      if (s.kind === 'depot') {
        // F4: the Service Depot — tows served / tow fees earned / trucks in
        plateEl.textContent = `🔧 ${s.name}`;
        typeEl.innerHTML = 'Service Depot';
        stateEl.textContent = `Tows served: ${s.served} · money made: $${s.earned}`;
        fuelEl.textContent = `Rate: ${rate.toFixed(1)} tows/h · trucks ready: ${s.ready ?? 0}/1`;
        routeEl.textContent = `Open for ${fmtTime(st.fleet.simT - (s.bornT || st.fleet.simT))}`;
        tripEl.textContent = '';
        return;
      }
      const load = stationLoad(st.service, s, st.fleet);
      plateEl.textContent = `⛽ ${s.name}`;
      typeEl.innerHTML = 'Fuel &amp; Charge station';
      stateEl.textContent = `Customers served: ${s.served} · money made: $${s.earned}`;
      fuelEl.textContent = `Rate: ${rate.toFixed(1)} customers/h · pumps busy: ${load}/${SLOTS}`;
      routeEl.textContent = `Open for ${fmtTime(st.fleet.simT - (s.bornT || st.fleet.simT))}`;
      tripEl.textContent = '';
      return;
    }
    if (sel.kind === 'building') {
      // M6: flavor stats derived deterministically from the placement seed —
      // survives growth rebuilds, no live sim state
      followBtn.style.display = 'none';
      const b = obj;
      const st2 = buildingStats(b);
      const icon = b.kind === 'housing' ? '🏠' : b.kind === 'commercial' ? '🏢' : '🏭';
      plateEl.textContent = `${icon} ${st2.name}`;
      typeEl.innerHTML = `${st2.kind[0].toUpperCase() + st2.kind.slice(1)} · ${b.districtName}`;
      stateEl.textContent = st2.residents > 0
        ? `Residents: ${st2.residents}`
        : `Jobs: ${st2.jobs}`;
      fuelEl.textContent = `${st2.floors} floor${st2.floors > 1 ? 's' : ''} · built ${st2.builtYear} · ${st2.area} m²`;
      routeEl.textContent = `Footprint ${b.w.toFixed(1)} × ${b.l.toFixed(1)} m`;
      tripEl.textContent = '';
      return;
    }
    if (sel.kind === 'waiting') {
      const w = obj;
      plateEl.textContent = 'WANTS IN';
      typeEl.innerHTML = `<i class="swatch" style="background:${colorHex(VEHICLE_TYPES[w.typeKey]?.colors?.[0])}"></i>${VEHICLE_TYPES[w.typeKey]?.name ?? 'Car'}`;
      stateEl.textContent = `Waiting at ${w.from} → ${w.to}`;
      fuelEl.textContent = '';
      routeEl.textContent = 'Portal visitor — no route yet';
      tripEl.textContent = '';
      return;
    }
    const car = obj;
    const veh = VEHICLE_TYPES[car.type];
    plateEl.textContent = plateFor(car.id, st.seed);
    typeEl.innerHTML = `<i class="swatch" style="background:${colorHex(car.color)}"></i>${veh?.name ?? car.type}`;
    const driving = car.mode === 'lane' || car.mode === 'conn';
    if (driving) {
      const edge = st.graph.edges.get(car.edgeId);
      const limit = edge ? Math.round(edge.speed * 3.6) : null;
      stateEl.textContent = `Driving · ${Math.round(car.v * 3.6)}${limit ? ` / ${limit}` : ''} km/h`;
    } else if (car.mode === 'refuel') {
      const station = st.service.stations.find((s) => s.id === car.fuelStop);
      stateEl.textContent = station ? `Refueling at ${station.name}` : 'Leaving the station';
    } else if (car.mode === 'parked') {
      stateEl.textContent = `Parked in ${car.destDistrict ?? '—'}`;
    } else if (car.mode === 'stranded') {
      stateEl.textContent = 'Out of fuel — stranded';
    } else {
      stateEl.textContent = 'Idle';
    }
    // fuel gauge lands with fuel.md F1 — show the placeholder until then
    fuelEl.textContent = typeof car.fuel === 'number'
      ? `Fuel ${Math.round(car.fuel * 100)} %`
      : 'Fuel —';
    const from = car.originDistrict ?? '—';
    const to = car.destDistrict ?? '—';
    routeEl.textContent = `${from} → ${to}`;
    if (driving) {
      tripEl.textContent = `Trip ${fmtTime(st.fleet.simT - car.spawnT)} · free-flow ${fmtTime(car.freeFlowTime)}`;
    } else {
      tripEl.textContent = '';
    }
  }

  // --- per-frame tick --------------------------------------------------------------
  function tick(dt) {
    const obj = resolve();
    if (!obj) return;
    const st = getState();

    // ring follows the car (rides just above the road ribbon); for a station
    // it sits at the lot center, scaled up to the lot size. Buildings use the
    // footprint mark instead (placed once at select time) — no per-frame work.
    if (sel.kind === 'building') return;
    const isCar = sel.kind === 'car';
    const x = isCar ? obj.x : (sel.kind === 'station' ? obj.x : obj.vis.x);
    const z = isCar ? obj.z : (sel.kind === 'station' ? obj.z : obj.vis.z);
    ring.scale.setScalar(sel.kind === 'station' ? 3.2 : 1);
    ring.position.set(x, groundHeight(x, z) + 0.34, z);
    ring.visible = true;

    // route overlay: rebuild on a timer while the car is driving
    overlayT -= dt;
    if (overlayT <= 0) {
      overlayT = 1 / OVERLAY_HZ;
      if (isCar && obj.mode === 'lane') {
        const pts = routePts(st.graph, obj, (px, pz, tx, tz, edge, cx, cz) => {
          // ground crest across the FULL road width, centered on the road
          // centerline — the same surface the road ribbon is built from, so
          // the overlay rides above the ribbon and never dips under terrain
          const def = ROAD_TYPES[edge.type];
          const hw = def ? roadWidth(def) / 2 : 7;
          return roadSurfaceY(cx, cz, -tz, tx, hw);
        });
        overlay.set(pts);
      } else if (!isCar || obj.mode !== 'conn') {
        overlay.set(null); // parked / waiting / station: no route to draw
      }
    }

    // panel at 10 Hz
    panelT -= dt;
    if (panelT <= 0) {
      panelT = 1 / PANEL_HZ;
      refreshPanel(obj);
    }
  }

  return { pickAt, tick, clear, get selection() { return sel; }, get following() { return following; } };
}
