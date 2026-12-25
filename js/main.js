// Game boot + main loop. Wires network, lane graph, traffic sim, economy,
// demand, rendering and build tools together. See doc/plan.md §9.

import * as THREE from 'three';
import { createCamera } from './render/camera.js';
import { createCityScene, rebuildRoads, disposeRoads, createTrees, createBuildings } from './render/citymesh.js';
import { createVehicleRenderer } from './render/vehicles.js';
import { createBubbles } from './render/bubbles.js';
import { createHUD } from './ui/hud.js';
import { createBuildTools } from './ui/buildtools.js';
import { createMapNetwork, TEST_MAP } from './data/maps/testmap.js';
import { buildGraph } from './core/roadgraph.js';
import { createFleet, trafficStep, repairFleet } from './core/traffic.js';
import { createDemand, demandTick, seedResidents } from './core/demand.js';
import { createEconomy, tickEconomy, onTrip, incomePerMin, avgTripTime } from './core/economy.js';

// --- renderer / scene -------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbcd7e8);
scene.fog = new THREE.Fog(0xbcd7e8, 900, 3300);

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
const net = createMapNetwork();
let graph = buildGraph(net);
const econ = createEconomy(map.budget);
const fleet = createFleet();
const dem = createDemand(map);
// persistent residents: districts are populated from the start; new cars only
// enter via the highway portals (demand model, doc/plan.md §4.2)
seedResidents(dem, net, graph, fleet, map.residentsPerDistrict ?? 12);

const cityFx = createCityScene(scene, map);
let roads = rebuildRoads(scene, net);
const vehicles = createVehicleRenderer(scene);
const bubbles = createBubbles(scene);
const cam = createCamera(renderer.domElement);
// layer 1 holds the ground grid: main camera sees it, water reflection doesn't
cam.camera.layers.enable(1);

const hud = createHUD((tool) => {
  // building tools take over the left mouse button from the camera
  cam.setBuildMode(tool !== 'select' && tool !== 'bulldoze');
});

const buildings = createBuildings(scene, map, net);
const trees = createTrees(scene, net, map);
vehicles.setParked(net);

const state = {
  net,
  buildings: () => buildings.spots,
  districtRects: () => map.districts.map((d) => d.rect),
};

const build = createBuildTools({
  scene,
  camera: cam.camera,
  domElement: renderer.domElement,
  getState: () => ({ net, segMeshes: roads.segMeshes, buildings: state.buildings, districtRects: state.districtRects, controls: cam.controls }),
  econ,
  hud,
  onChange: () => {
    graph = buildGraph(net);
    repairFleet(fleet, graph, net);
    disposeRoads(scene, roads);
    roads = rebuildRoads(scene, net);
    trees.update(net);
  },
});
// the HUD Undo/Done buttons back up Esc/Backspace on touch screens and trackpads
hud.setBuildActions(() => build.undo(), () => build.cancel());

// start with the street tool so the first left-drag draws a road
hud.setTool('street');

// debug/testing handle (also used by test/browser.test.mjs)
window.__game = {
  net,
  scene,
  get graph() { return graph; },
  fleet,
  econ,
  dem,
  bubbles,
  camera: cam.camera,
  controls: cam.controls,
  cityFx,
  THREE,
  build,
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

const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.25);
  accumulator += dt;
  let steps = 0;
  while (accumulator >= SIM_DT && steps < 6) {
    stepSim(SIM_DT);
    accumulator -= SIM_DT;
    steps++;
  }
  if (steps === 6) accumulator = 0; // bail out after a stall

  vehicles.sync(fleet, dem.waitingCars);
  bubbles.sync(fleet, dem.waitingCars, fleet.simT);
  cam.update();
  cityFx.update(dt);

  hudT += dt;
  if (hudT > 0.2) {
    hudT = 0;
    hud.update({
      budget: econ.budget,
      trips: econ.trips,
      avgTrip: avgTripTime(econ),
      cars: fleet.cars.length,
      waiting: dem.waitingCount,
      incomePerMin: incomePerMin(econ),
    });
  }

  renderer.render(scene, cam.camera);
  requestAnimationFrame(frame);
}

function stepSim(dt) {
  tickEconomy(econ, dt);
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, {
    onArrive: (car) => { onTrip(econ, car, fleet.simT); },
    onBlocked: () => {},
  });
}

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  cam.resize(window.innerWidth, window.innerHeight);
});

hud.toast('Connect Housing ↔ Commercial to start earning trips', false);
requestAnimationFrame(frame);
