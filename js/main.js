// Game boot + main loop. Wires network, lane graph, traffic sim, economy,
// demand, rendering and build tools together. See doc/plan.md §9.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { N8AOPass } from 'n8ao';
import { createCamera } from './render/camera.js';
import { createCityScene, rebuildRoads, disposeRoads, createTrees, createBuildings, SKY_HORIZON } from './render/citymesh.js';
import { createVehicleRenderer } from './render/vehicles.js';
import { createStationRenderer } from './render/stations.js';
import { createPusherRenderer } from './render/pushguy.js';
import { createBubbles } from './render/bubbles.js';
import { createInspector } from './ui/inspector.js';
import { createZoneTip } from './ui/zoneTip.js';
import { createHUD } from './ui/hud.js';
import { openDialog } from './ui/dialog.js';
import { createLayers } from './ui/layers.js';
import { clockLabel, phaseGlyph, dayOf, hourOfDay } from './core/daycycle.js';
import { createCongestionLayer } from './render/congestion.js';
import { createFuelLayer } from './render/fuelLayer.js';
import { createDayNight } from './render/daynight.js';
import { createSignals } from './render/signals.js';
import { createBuildTools } from './ui/buildtools.js';
import { createMapNetwork, TEST_MAP } from './data/maps/testmap.js';
import { buildGraph, ensureAnchors } from './core/roadgraph.js';
import { createDistricts } from './core/districts.js';
import { createGrowth, growthTick } from './core/growth.js';
import { setFlatZones } from './core/terrain.js';
import { mulberry32 } from './core/math2d.js';
import { createFleet, trafficStep, repairFleet } from './core/traffic.js';
import { createDemand, demandTick, seedResidents, refreshDemand } from './core/demand.js';
import { createService, serviceTick, serviceFuelArrive, serviceTowArrive, stationHolders, placeStation, placeDepot, removeStation, stationAt, canPlaceStation, STATION_COST, DEPOT_COST } from './core/service.js';
import { createEconomy, tickEconomy, onTrip, incomePerMin, avgTripTime, charge, refund } from './core/economy.js';
import { captureGame, applyGame, encodeSave, decodeSave } from './core/savegame.js';
import { createSettings } from './core/settings.js';
import { createMilestones } from './core/milestones.js';
import { createTutorial, CHAPTERS } from './core/tutorial.js';
import { createAudio } from './ui/audio.js';
import { createPropertiesDialog } from './ui/properties.js';
import { createTutorialUI } from './ui/tutorialui.js';
import { setBumpMaps } from './render/proctex.js';

// --- renderer / scene -------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY_HORIZON);
scene.fog = new THREE.Fog(SKY_HORIZON, 900, 3800);

const hemi = new THREE.HemisphereLight(0xdfeaff, 0x67794f, 0.9);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff3dd, 1.4);
sun.position.set(180, 300, 120);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -450; sun.shadow.camera.right = 450;
sun.shadow.camera.top = 450; sun.shadow.camera.bottom = -450;
sun.shadow.camera.far = 1200;
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 1.0; // kills shadow-acne striping on the ground plane
scene.add(sun);

// --- game state --------------------------------------------------------------
const map = TEST_MAP;
// Save/restore: the autosave lands in localStorage every 10 s and on tab
// hide/close; a full state link (`#s=…`, the "Share" button) carries the
// same payload so a buggy session can be reproduced exactly. Precedence:
// #s= link > localStorage > fresh city. An explicit ?seed=N pins a fresh
// random layout instead (used by tests / reproducible layouts).
const AUTOSAVE_KEY = 'roadgame.save.v1';
const urlSeed = Number(new URLSearchParams(location.search).get('seed')) || 0;
const sharedHash = location.hash.startsWith('#s=') ? decodeURIComponent(location.hash.slice(3)) : null;
let bootSave = null;
if (sharedHash) {
  try { bootSave = await decodeSave(sharedHash); }
  catch (e) { console.warn('shared state link is invalid — starting fresh', e); }
} else if (!urlSeed) {
  try { bootSave = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null'); }
  catch { bootSave = null; }
}
const seed = (urlSeed || bootSave?.seed || ((Date.now() * 2654435761) >>> 0)) >>> 0;
// districts are runtime state on the block lattice (G1, doc/growth.md §3):
// one registry feeds demand, rendering, terrain and build validation
const districts = createDistricts(map, mulberry32(seed));
const net = createMapNetwork(districts);
let graph = buildGraph(net);
const econ = createEconomy(map.budget);
const fleet = createFleet();
const dem = createDemand(map, districts);
// roadside service (fuel.md F2): player-placed Fuel & Charge stations
const service = createService(mulberry32(seed ^ 0x2f1b3a7d));
// towing (fuel.md F3): the municipal fallback tow spawns at the highway
// portals — the demand portal-name set marks them
service.portals = dem.portals;
// growth engine (G2): delivered arrivals make districts annex adjacent cells
const growth = createGrowth(districts, mulberry32(seed ^ 0x9e3779b9));
// restore the saved session (if any) — segments with stable ids, districts,
// economy, demand queue and the whole fleet, before the scene is built
let restored = false;
if (bootSave) {
  restored = applyGame(bootSave, { districts, net, graph, econ, fleet, dem, service });
  if (restored) {
    ensureAnchors(net, [
      ...districts.anchorHolders(),
      ...(map.extraAnchors ?? []),
      ...stationHolders(service), // station driveway splits live in the saved segments
    ]);
    // terrain flats follow the restored cells (createMapNetwork registered
    // the SEED rects; the scene below must sample the restored heights)
    setFlatZones(districts.rects());
    graph = buildGraph(net);
    // budded districts restored from the save (G3) — the boot-time route
    // resolution predates them, so re-expand the templates against the
    // restored registry
    refreshDemand(dem, districts);
    console.log(`restored saved session (seed ${seed}, ${fleet.cars.length} cars, ${net.segments.size} segments)`);
  }
}
// persistent residents: districts are populated from the start; new cars only
// enter via the highway portals (demand model, doc/plan.md §4.2)
if (!restored) seedResidents(dem, net, graph, fleet, map.residentsPerDistrict ?? 12);

const cityFx = createCityScene(scene, districts);
let roads = rebuildRoads(scene, net);
const vehicles = createVehicleRenderer(scene);
const bubbles = createBubbles(scene);
const cam = createCamera(renderer.domElement);
// layer 1 holds the ground grid: main camera sees it, water reflection doesn't
cam.camera.layers.enable(1);

// --- ambient occlusion (screen-space N8AO pass, doc/art-pipeline.md) ---------
// N8AO replaces the plain render call: it draws the scene into its own target,
// computes AO from depth and composites. MSAA doesn't survive the offscreen
// beauty target, so an SMAA pass afterwards keeps the current antialiased look.
const composer = new EffectComposer(renderer);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(window.innerWidth, window.innerHeight);
const aoPass = new N8AOPass(scene, cam.camera, window.innerWidth, window.innerHeight);
aoPass.setQualityMode('Medium'); // 16 AO samples + denoise, temporally stable
aoPass.configuration.aoRadius = 4.5; // world metres: car/house contact scale on a 10 m grid
aoPass.configuration.distanceFalloff = 1.0;
aoPass.configuration.intensity = 4.0; // grounded contacts, still soft (README: 5 = heavy)
// every transparent object here (water, zone overlay, bubbles) has depthWrite
// disabled, so skip N8AO's extra transparency pass and its extra scene renders
aoPass.configuration.transparencyAware = false;
// gammaCorrection stays OFF in the new chain: the OutputPass at the end does
// the sRGB encode (art-pipeline.md §AO allows exactly this pattern), and it is
// also what performs renderer.toneMapping when the ⚙ ACES toggle is on (M5).
aoPass.configuration.gammaCorrection = false;
composer.addPass(aoPass);
const outputPass = new OutputPass();
composer.addPass(outputPass);
const smaaPass = new SMAAPass(window.innerWidth * renderer.getPixelRatio(), window.innerHeight * renderer.getPixelRatio());
composer.addPass(smaaPass);

// AO toggle (settings.md S1): N8AO composites AO over the scene render; the
// sRGB encode / tone mapping lives in outputPass for BOTH chains, so swapping
// aoPass for a plain RenderPass changes nothing else. aoPass is kept alive so
// re-enabling restores its exact tuning. Rare, user-initiated: a one-frame
// hitch is fine.
const FOG_DEFAULT = 3800; // keep in sync with scene.fog below
let plainPasses = null; // lazily created AO-off chain
function setAoEnabled(on) {
  if (on) {
    composer.passes = [aoPass, outputPass, smaaPass];
    return;
  }
  if (!plainPasses) {
    const renderPass = new RenderPass(scene, cam.camera);
    plainPasses = [renderPass, outputPass, smaaPass];
  }
  composer.passes = plainPasses;
}

// --- graphics settings application (settings.md S1 + noisetex.md P4) ----------
// Called on every gfx change (subscribed after createSettings below) and once
// at boot. resScale multiplies the (capped) device pixel ratio.
function applyGfx(g) {
  setAoEnabled(g.ao);
  cityFx.waterFx.setReflections(g.waterRefl);
  // bump maps (P4): normal maps from the recipes, toggleable live (zero cost off)
  setBumpMaps(g.bumpMaps);
  // ACES tone mapping (M5 slice): renderer.toneMapping is read by outputPass —
  // NoToneMapping keeps today's look (opt-in toggle)
  renderer.toneMapping = g.toneMap ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  const pr = Math.min(window.devicePixelRatio, 2) * g.resScale;
  renderer.setPixelRatio(pr);
  composer.setPixelRatio(pr);
  composer.setSize(window.innerWidth, window.innerHeight);
  const far = g.fogDist ?? FOG_DEFAULT;
  scene.fog.near = Math.round(far * (900 / FOG_DEFAULT));
  scene.fog.far = far;
}

// --- save / share ------------------------------------------------------------
// Autosave every 10 s of wall time (and on tab hide/close). The "Share"
// button (topbar) copies a URL carrying the compressed state in its hash —
// anyone opening that link reproduces the exact same city, roads, economy
// and traffic. Debug helpers: __game.saveGame() / clearSave() / saveLink().
function saveGame() {
  if (resetting) return null; // reset in flight — don't re-write the save we just cleared
  const data = captureGame({ seed, districts, net, econ, fleet, dem, service, tech: hud.tech, tutorial: tour, milestones });
  try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data)); }
  catch (e) { console.warn('autosave failed (storage quota?)', e); }
  return data;
}
function clearSave() {
  localStorage.removeItem(AUTOSAVE_KEY);
  hud.toast('Saved session cleared — a fresh city starts on reload', false);
}
async function saveLink() {
  try {
    const hash = await encodeSave(saveGame());
    const link = location.href.split('#')[0] + '#' + hash;
    try {
      await navigator.clipboard.writeText(link);
      hud.toast('State link copied — open it to reproduce this exact game', false);
    } catch {
      // clipboard unavailable (insecure context / no focus): show the link
      // in a dialog with a select-all textarea instead of failing silently
      showShareDialog(link);
    }
  } catch (e) {
    console.error('share failed', e);
    hud.toast('Sharing failed — see the console for details');
  }
}

// fallback dialog: the full state link in a select-all textarea
// (shared dialog shell, js/ui/dialog.js — ui-overhaul.md §8)
function showShareDialog(link) {
  const box = document.createElement('div');
  box.className = 'sharebox';
  box.innerHTML = `
    <div>Copy this link — it restores this exact game state:</div>
    <textarea readonly rows="4"></textarea>
    <button>Copy</button>
    <button class="muted">Close</button>`;
  const ta = box.querySelector('textarea');
  ta.value = link;
  let inst = null;
  box.querySelector('.muted').addEventListener('click', () => inst?.close());
  box.querySelector('button:not(.muted)').addEventListener('click', async (e) => {
    ta.select();
    try { await navigator.clipboard.writeText(link); } catch { document.execCommand('copy'); }
    e.target.textContent = 'Copied ✓';
  });
  inst = openDialog({ id: 'sharemodal', title: 'Share this city', content: box });
  ta.focus();
  ta.select();
}
document.getElementById('sharebtn')?.addEventListener('click', () => { saveLink(); });
window.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
window.addEventListener('beforeunload', () => { saveGame(); });

// --- simulation speed (pause / play / 4× fast-forward) -----------------------
// The HUD buttons (and the Space shortcut) set the time scale: 0 freezes the
// sim (rendering stays alive — camera, water, bubbles), 1 is real time, 4
// fast-forwards. The fixed-step accumulator simply receives scaled time.
let timeScale = 1;
function setTimeScale(s) {
  timeScale = s;
  hud.setSpeed(s);
}

// --- tutorial + tech activation (tutorial.md §2/§7) -----------------------------
// Fresh games (no autosave, no share link) run the guided tour with the tech
// tree GATED — dirt + bulldoze only until the player spends unlock points.
// Restored saves / skipped tours = veteran mode (everything unlocked). Old v3
// saves carry no tech blob → ungated defaults. `?seed=N` boots are the
// test/bug-report pin (plan.md §9) — they must not launch the tour either,
// or every seeded E2E runs into locked tools.
const tourActive = !restored && !sharedHash && !urlSeed;
const techState = bootSave?.tech ?? (tourActive ? { gated: true } : {});
const techBlob = bootSave?.tech ?? null;
const tutorialBlob = bootSave?.tutorial ?? null;
const milestonesBlob = bootSave?.milestones ?? [];

// --- settings + audio (settings.md S2 partial) ---------------------------------
// Audio context starts on the first user gesture (browser autoplay policy);
// music is a looping random track from assets/music/playlist.json at a LOW
// default volume (master 70 % × music 40 %), adjustable live in the ⚙ dialog.
const settings = createSettings();
const audio = createAudio(settings);
audio.arm();
settings.subscribe((s) => applyGfx(s.gfx));
applyGfx(settings.get().gfx); // restore a previous session's tweaks (e.g. AO off)
createPropertiesDialog({ settings, audio });

// --- milestones + guided tour (tutorial.md §3/§5) --------------------------------
// Milestones watch the live sim (one-shot per savegame), grant unlock points;
// the tutorial walks a fresh player through connect → earn → grow. The unlock
// chapters of tutorial.md §6 stay deferred: the unlock toast + tech dialog
// carry them for now.
const milestones = createMilestones({
  fired: milestonesBlob,
  onFire(m) {
    hud.tech.grantPoints(m.points);
    hud.applyGating();
    hud.toast(`🏁 ${m.label} — +${m.points} unlock point`, false);
    // auto-open the tree on the FIRST point only (§4); skipped tours stay quiet
    if (tour.active && hud.tech.points === m.points) hud.openTechDialog();
  },
});
const tour = createTutorial({
  // veterans (restored saves, share links, ?seed pins) get a COMPLETED tour —
  // inactive engine, no panel, no milestone auto-open (tutorial.md §7)
  done: tourActive ? (tutorialBlob?.done ?? []) : CHAPTERS.map((c) => c.id),
  active: tourActive ? (tutorialBlob?.active ?? null) : null,
  onStep: () => tourUi.render(), // every engine transition re-projects the panel
});
const tourUi = createTutorialUI({
  tutorial: tour,
  onSkip() {
    hud.tech.gated = false; // veteran mode: everything unlocks
    hud.applyGating();
    hud.toast('Tour skipped — all tools unlocked', false);
  },
});
tourUi.render();
const grewFlag = { grew: false, budded: false }; // sticky milestone inputs (hooks set)

let build = null;
let inspector = null;
let zoneTip = null; // assigned below; the hud tool callback hides pinned chips
const hud = createHUD((tool) => {
  // building tools take over the left mouse button from the camera
  cam.setBuildMode(tool !== 'select' && tool !== 'bulldoze');
  // a tool switch drops any pending preview/chain/replace pick
  build?.cancel();
  // the inspector and the build tray are mutually exclusive: picking an
  // entity puts the UI in Select mode; choosing a build tool closes the panel
  if (tool !== 'select') inspector?.clear();
  // a pinned touch zone chip belongs to Select mode — drop it with the tool
  zoneTip?.hide();
}, (s) => { timeScale = s; }, () => audio.sfx('toast'), techState); // toast blip + tech gating (tutorial.md §2)
// Pause-menu Reset (the only menu entry for now): wipe the autosave and any
// ?seed= / #s= pin, then reload into a brand-new city. `resetting` keeps the
// beforeunload/visibilitychange autosave from resurrecting the old session
// during the reload.
let resetting = false;
hud.setResetAction(() => {
  resetting = true;
  try { localStorage.removeItem(AUTOSAVE_KEY); } catch { /* storage unavailable */ }
  location.href = location.origin + location.pathname; // drops ?seed= and #s=
});
// Space toggles pause/play (the camera's keyboard set doesn't use it)
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  if (e.target instanceof HTMLElement && ['BUTTON'].includes(e.target.tagName)) e.target.blur(); // space re-triggers buttons otherwise
  e.preventDefault();
  setTimeScale(timeScale === 0 ? 1 : 0);
});

const buildings = createBuildings(scene, districts, net);
const trees = createTrees(scene, net, districts);
// Fuel & Charge stations (player-placed, fuel.md F2)
const stationRenderer = createStationRenderer(scene);
stationRenderer.sync(service.stations, net);
// the push guy (fuel.md owner idea): tiny pedestrian pool for service.pushers
const pusherFx = createPusherRenderer(scene);
// map layers (ui-overhaul.md §7, U6): congestion heat + fuel/service highlights
const congLayer = createCongestionLayer(scene);
const fuelLayer = createFuelLayer(scene);
congLayer.rebuild(graph, net);
// day/night graphics (plan.md M2): the sun/moon arc, sky palette, fog and
// scene lights follow the in-game clock
const dayNight = createDayNight({ sun, hemi, sky: cityFx.sky, scene });
// adaptive traffic-light visuals (plan.md M2): masts + aspect heads at every
// lighted junction, rebuilt with the road network
const signals = createSignals(scene);
signals.rebuild(graph);
// static parked cars: seeded by the session so a restored save renders the
// same parked fleet (cosmetic, but restores should match)
vehicles.setParked(net, mulberry32(seed ^ 0x51ab3f21));

// car inspector: select a car in Select mode → ring marker, route overlay,
// identity panel with a derived licence plate, optional follow camera
inspector = createInspector({
  scene,
  camera: cam.camera,
  domElement: renderer.domElement,
  getState: () => ({ fleet, dem, graph, seed, service, buildings: state.buildings }),
  camRig: cam,
});

// district hover tooltip (G4): growth meter + stalled state when the mouse
// rests on a district's zone patch; touch taps pin it top-center (U4)
zoneTip = createZoneTip({
  camera: cam.camera,
  domElement: renderer.domElement,
  getState: () => ({ districts, growth }),
  pick: cityFx.pickZone,
});

// map layers (U6): 👁 popover wiring the renderer toggles — session-only state
const layers = createLayers({ cityFx, bubbles, congestion: congLayer, fuel: fuelLayer });

// ? keybindings dialog (U6 polish): the full control list in one shell
document.getElementById('helpbtn')?.addEventListener('click', () => {
  const row = (keys, desc) =>
    `<div class="help-row"><span class="help-keys">${keys.map((k) => `<span class="kbd">${k}</span>`).join('')}</span><span class="help-desc">${desc}</span></div>`;
  openDialog({
    id: 'helpdialog',
    title: 'Controls & keybindings',
    content: `
      <div class="help-section">CAMERA</div>
      ${row(['W A S D', 'pan (or arrow keys)'])}
      ${row(['Q / E', 'rotate'])}
      ${row(['R / F', 'tilt'])}
      ${row(['Wheel', 'zoom'])}
      ${row(['Left-drag', 'orbit'])}
      ${row(['Right-drag', 'rotate'])}
      ${row(['Middle / Shift-drag', 'pan'])}
      <div class="help-section">TOOLS</div>
      ${row(['Left-drag', 'build a road · click to chain'])}
      ${row(['Right-click', 'cancel the current step'])}
      ${row(['Backspace', 'undo last chained segment (or Z)'])}
      ${row(['Esc', 'close dialog → exit follow → cancel chain → back to Select'])}
      ${row(['Wheel (curve tool)', 'bend the arc while dragging'])}
      <div class="help-section">SIMULATION & UI</div>
      ${row(['Space', 'pause / play'])}
      ${row(['⏯ / ⏩ buttons', 'pause, 1×, 4×, 8× (top bar)'])}
      ${row(['H', 'hide the UI for screenshots — H or Esc brings it back'])}
      ${row(['👁', 'map layers: zones, labels, bubbles, congestion, fuel'])}
      ${row(['🌱', 'unlock points for road types & lots'])}`,
  });
});

// UI hide / screenshot mode (U6): H toggles all chrome off; Esc or H restores
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && !e.repeat
      && !(e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) {
    const hidden = document.body.classList.toggle('ui-hidden');
    if (hidden) hud.toast('UI hidden — press H (or Esc) to bring it back', false);
  } else if (e.key === 'Escape' && document.body.classList.contains('ui-hidden')) {
    document.body.classList.remove('ui-hidden');
  }
});

const state = {
  net,
  buildings: () => buildings.spots,
  // live district objects (cells + rect) so validateAll can exclude unowned
  // bbox holes of L-shaped districts from the no-build band
  districtRects: () => districts.list,
};

  // network rebuild shared by the build tools and station placement
  function rebuildNetwork() {
    graph = buildGraph(net);
    repairFleet(fleet, graph, net);
    disposeRoads(scene, roads);
    roads = rebuildRoads(scene, net);
    trees.update(net);
    congLayer.rebuild(graph, net); // band topology follows the network
    signals.rebuild(graph); // light masts follow the lighted junctions
  }
  build = createBuildTools({
    scene,
    camera: cam.camera,
    domElement: renderer.domElement,
    getState: () => ({ net, segMeshes: roads.segMeshes, buildings: state.buildings, districtRects: state.districtRects, controls: cam.controls }),
    econ,
    hud,
    // Select-mode left clicks pick cars (inspector.md I1)
    onSelectClick: (e) => inspector.pickAt(e),
    // SFX hooks (settings.md S2): build/replace commit + bulldoze sounds;
    // the dirt commit is the tutorial's "first road" trigger (tutorial.md §6 T2)
    onAction: (kind, type) => {
      audio.sfx(kind === 'bulldoze' ? 'bulldoze' : 'build');
      if (kind === 'build' && type === 'dirt') tour.notify('dirtBuilt');
    },
    // Lot-tool clicks (fuel.md F2/F4): the Fuel & Charge station and — once
    // unlocked by the first station — the Service Depot
    onStationClick: (p, tool) => {
      if (tool === 'depot' && !service.depotUnlocked) {
        hud.toast('The Service Depot unlocks with your first ⛽ Station');
        return;
      }
      const v = canPlaceStation(net, p.x, p.z, state.buildings());
      if (!v.ok) { hud.toast(v.reason); return; }
      const cost = tool === 'depot' ? DEPOT_COST : STATION_COST;
      if (!charge(econ, cost)) { hud.toast('Not enough budget'); return; }
      const st = tool === 'depot'
        ? placeDepot(service, net, p.x, p.z, v.anchorPt)
        : placeStation(service, net, p.x, p.z, v.anchorPt);
      st.bornT = fleet.simT; // service-rate window starts at placement
      hud.setDepotUnlocked(true); // F4: any station unlocks the depot tool
      rebuildNetwork();
      stationRenderer.sync(service.stations, net);
      if (tool === 'depot') {
        hud.toast(`${st.name} built — your tows earn $25 each ($${DEPOT_COST})`, false);
      } else {
        hud.toast(`${st.name} built — drivers can refuel here ($${STATION_COST})`, false);
        if (service.stations.filter((s) => s.kind === 'fuel').length === 1) {
          hud.toast('🔧 Service Depot unlocked — place it to earn tow fees', false);
        }
      }
    },
    // a bulldoze click on a lot removes the station/depot (fuel.md F5, 30%
    // refund); returning true tells the tool the lot — not the road — was dozed
    onStationDoze: (p) => {
      const st = stationAt(service, p.x, p.z);
      if (!st) return false;
      removeStation(service, net, st.id);
      const back = Math.round(st.costPaid * 0.3);
      refund(econ, back);
      rebuildNetwork();
      stationRenderer.sync(service.stations, net);
      hud.toast(`${st.name} demolished — $${back} refunded`, false);
      return true;
    },
    onChange: () => {
      rebuildNetwork();
    },
  });
// the HUD Undo/Done buttons back up Esc/Backspace on touch screens and trackpads
hud.setBuildActions(() => build.undo(), () => build.cancel());
// F4: the Depot tool greys out until the first station was ever placed
hud.setDepotUnlocked(service.depotUnlocked);

// start with the street tool so the first left-drag draws a road
hud.setTool('street');

// debug/testing handle (also used by test/browser.test.mjs)
window.__game = {
  net,
  scene,
  seed,
  districts,
  growth,
  restored,
  buildings: () => buildings.spots,
  get roads() { return roads; },
  get graph() { return graph; },
  fleet,
  econ,
  dem,
  bubbles,
  hud, // U5 tests: toast stack, tech gating hook
  inspector,
  layers, // U6 tests: map-layer toggles
  congLayer,
  fuelLayer,
  dayNight, // graphics cycle state
  signals,
  service,
  stationRenderer,
  rebuildNetwork, // test handle: rebuild graph + renderers after raw net edits
  camera: cam.camera,
  controls: cam.controls,
  cityFx,
  aoPass, // screen-space AO; tune via e.g. __game.aoPass.configuration.intensity
  composer,
  settings, // user preferences store (settings.md); audio bus volumes live-apply
  audio,
  tour, // guided tour engine (tutorial.md); milestones one-shot state rides the save
  milestones,
  THREE,
  build,
  get timeScale() { return timeScale; },
  setTimeScale,
  saveGame,
  clearSave,
  saveLink,
  worldToScreen(x, z) {
    const v = new THREE.Vector3(x, 0, z).project(cam.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    };
  },
};

// --- sim loop ----------------------------------------------------------------
const SIM_DT = 1 / 30; // 30 Hz fixed-step simulation
let accumulator = 0;
let hudT = 0;
let saveT = 0;
let congT = 1; // congestion color refresh fires on the first frame
let lastTrips = null; // arrival-chime detection (see frame loop; null = boot baseline)

const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.25);
  accumulator += dt * timeScale;
  // 4× needs more steps per frame; the stall bail-out scales along
  const maxSteps = 6 * Math.max(1, timeScale);
  let steps = 0;
  while (accumulator >= SIM_DT && steps < maxSteps) {
    stepSim(SIM_DT);
    accumulator -= SIM_DT;
    steps++;
  }
  if (steps === maxSteps) accumulator = 0; // bail out after a stall

  vehicles.sync(fleet, dem.waitingCars);
  bubbles.sync(fleet, dem.waitingCars, fleet.simT);
  pusherFx.sync(service.pushers);
  cam.update(dt);
  inspector.tick(dt);
  cityFx.update(dt, cam.camera);
  dayNight.update(fleet.simT); // sun/sky/lights follow the in-game clock
  // layers (ui-overhaul.md §7): congestion colors track the EMA (0.5 s, like
  // updateCongestion); fuel highlights rebuild lazily when the registry moves
  congT += dt;
  if (congT > 0.5) { congT = 0; congLayer.refresh(graph); }
  fuelLayer.tick(service.stations, net);
  signals.tick(); // light aspects track the live phase state

  hudT += dt;
  if (hudT > 0.2) {
    hudT = 0;
    // arrival chime (settings.md S2): fires when completed trips increased
    // since the last HUD tick; audio.js rate-caps it (a 4× day must not
    // machine-gun chimes)
    if (lastTrips === null) lastTrips = econ.trips; // restored saves start quiet
    else if (econ.trips > lastTrips) {
      audio.sfx('arrival');
      tour.notify('firstArrival'); // tutorial T3 (connect & earn)
    }
    lastTrips = econ.trips;
    // milestones watch the sim every HUD tick (one-shot; tutorial.md §3)
    milestones.update({
      earned: econ.earned,
      fuelEarned: econ.fuelEarned,
      trips: econ.trips,
      stranded: fleet.cars.some((c) => c.mode === 'stranded'),
      grew: grewFlag.grew,
      budded: grewFlag.budded,
    });
    hud.update({
      budget: econ.budget,
      trips: econ.trips,
      avgTrip: avgTripTime(econ),
      cars: fleet.cars.length,
      waiting: dem.waitingCount,
      incomePerMin: incomePerMin(econ),
      clock: { time: clockLabel(fleet.simT), glyph: phaseGlyph(fleet.simT), day: dayOf(fleet.simT), hourPct: hourOfDay(fleet.simT) / 24 },
    });
  }

  // autosave every 10 s of wall time (also on tab hide/close)
  saveT += dt;
  if (saveT >= 10) { saveT = 0; saveGame(); }

  composer.render();
  requestAnimationFrame(frame);
}

function stepSim(dt) {
  tickEconomy(econ, dt);
  // growth may mutate the network (annexed cells add locked streets) — its
  // onGrow hook rebuilds graph/roads/terrain/buildings synchronously;
  // onTick refreshes the growth-meter bars under the district labels
  growthTick(growth, dem, net, graph, fleet, econ, dt, {
    onGrow: (grown) => {
      grewFlag.grew = true;
      tour.notify('firstGrowth'); // tutorial T4 (the city grows)
      onGrow(grown);
    },
    onBud: (budded) => {
      grewFlag.budded = true;
      onBud(budded);
    },
    onTick: () => { cityFx.updateBars(districts); zoneTip.refresh(); },
  }, service.stations);
  demandTick(dem, net, graph, fleet, dt);
  // roadside service (fuel.md F2): low-fuel reroute + refuel completions —
  // runs before trafficStep so a re-routed car drives its new leg this step
  serviceTick(service, fleet, graph, net, econ, dt);
  trafficStep(fleet, graph, dt, {
    onArrive: (car) => { onTrip(econ, car, fleet.simT); },
    // a car arriving at its refuel stop parks there instead of paying a fare
    onFuelArrive: (car, edge, lane) => { serviceFuelArrive(service, fleet, car, edge, lane); },
    // a service vehicle (F3/F4 tow truck) arriving at its contract node: hitch
    // the stranded car or drop the cargo (station curb / portal) — the econ
    // pays the F4 depot tow fee on completed contracts
    onServiceArrive: (car, edge, lane) => { serviceTowArrive(service, fleet, graph, net, econ, car, edge, lane); },
    onBlocked: () => {},
    // stranded-car recovery mode (fuel.md F1/F2): full trickle-charge fail-safe
    // while NO station exists; once one does, a stranded car charges only a
    // limp margin (FUEL_LIMP) and drives to a pump instead. Towing (fuel.md F3)
    // will pass false for cars with a tow already en route.
    fuelRegen: service.stations.length ? 'limp' : true,
  });
}

// one or more districts grew: rebuild everything that derives from the
// district state. ORDER MATTERS: the ground mesh must be re-displaced from
// the updated flat zones BEFORE the road ribbons are rebuilt — they drape
// the registered ground surface, and rebuilding them against the stale grid
// makes the new streets clip through the terrain.
function onGrow(grown) {
  graph = buildGraph(net);
  repairFleet(fleet, graph, net);
  cityFx.refreshDistricts(districts); // terrain flats + ground regen + zone patches
  stationRenderer.refresh(service.stations, net); // re-seat stations on the new ground
  disposeRoads(scene, roads);
  roads = rebuildRoads(scene, net);
  congLayer.rebuild(graph, net); // new streets + new terrain heights
  signals.rebuild(graph); // light masts follow the new junctions
  buildings.rebuild(districts, net);
  trees.refresh();
  vehicles.setParked(net);
  for (const d of grown) hud.toast(`${d.name} grew — new blocks on the map`, false);
}

// a district budded a brand-new one (G3): the same render cascade as onGrow,
// plus demand re-resolution (the type templates now serve the new district —
// its waiting visitors queue at the portals) and a few seeded residents.
// ORDER MATTERS as in onGrow: ground regen before the road ribbons.
function onBud(budded) {
  graph = buildGraph(net);
  repairFleet(fleet, graph, net);
  cityFx.refreshDistricts(districts); // terrain flats + ground regen + zone patches
  stationRenderer.refresh(service.stations, net); // re-seat stations on the new ground
  disposeRoads(scene, roads);
  roads = rebuildRoads(scene, net);
  congLayer.rebuild(graph, net); // new streets + new terrain heights
  signals.rebuild(graph); // light masts follow the new junctions
  buildings.rebuild(districts, net);
  trees.refresh();
  vehicles.setParked(net);
  refreshDemand(dem, districts);
  for (const d of budded) {
    // a handful of residents (2 driving + 2 parked) — the district is alive
    // from its first frame, its meter fills from arrivals like any other
    seedResidents(dem, net, graph, fleet, 4, d.name);
    hud.toast(`${d.name} budded — connect it to start earning trips`, false);
  }
}

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  cam.resize(window.innerWidth, window.innerHeight);
});

hud.toast('Connect Housing ↔ Commercial to start earning trips', false);
requestAnimationFrame(frame);
