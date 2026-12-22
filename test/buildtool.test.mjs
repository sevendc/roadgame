// Headless test of the build tool pointer flow (real three.js math, fake DOM events).
// Simulates: select Street tool → pointerdown → drag → pointerup → road committed.
import * as THREE from 'three';
import { createBuildTools } from '../js/ui/buildtools.js';
import { createNetwork } from '../js/core/roadgraph.js';
import { createEconomy } from '../js/core/economy.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- stubs -------------------------------------------------------------------
const listeners = new Map();
const domElement = {
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  },
  setPointerCapture() {},
  releasePointerCapture() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
};
function dispatch(type, ev) {
  for (const fn of listeners.get(type) ?? []) fn(ev);
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 800 / 600, 1, 4000);
camera.position.set(0, 240, 320);
camera.lookAt(0, 0, 40);
camera.updateProjectionMatrix();
camera.updateMatrixWorld();

const net = createNetwork();
let changed = 0;
const econ = createEconomy(5000);
const hud = { tool: 'street', toast: (msg) => { lastToast = msg; } };
let lastToast = '';
createBuildTools({
  scene, camera, domElement,
  getState: () => ({ net, segMeshes: new Map(), buildings: () => [], districtRects: () => [], controls: { enableZoom: true } }),
  econ, hud,
  onChange: () => { changed++; },
});

// project a world ground point to fake screen coords
function screenOf(x, z) {
  const v = new THREE.Vector3(x, 0, z).project(camera);
  return {
    clientX: (v.x * 0.5 + 0.5) * 800,
    clientY: (-v.y * 0.5 + 0.5) * 600,
    button: 0,
  };
}

const segBefore = net.segments.size;
const budgetBefore = econ.budget;

// drag from (-40,20) to (40,20)
dispatch('pointerdown', screenOf(-40, 20));
dispatch('pointermove', screenOf(0, 20));
dispatch('pointermove', screenOf(30, 20));
dispatch('pointermove', screenOf(40, 20));
dispatch('pointerup', screenOf(40, 20));

check('segment committed', net.segments.size === segBefore + 1);
check('budget charged 640', econ.budget === budgetBefore - 640);
check('onChange fired', changed === 1);

// drawing the exact same line again is rejected ("road already here"), no charge
const segMid = net.segments.size;
lastToast = '';
dispatch('pointerdown', screenOf(-40, 20));
dispatch('pointermove', screenOf(0, 20));
dispatch('pointermove', screenOf(40, 20));
dispatch('pointerup', screenOf(40, 20));
check('duplicate draw rejected', net.segments.size === segMid && econ.budget === budgetBefore - 640);
check('duplicate toast shown', lastToast === 'Road already here');

// extend from the new road's endpoint: (40,20) → (40,-20) — split/junction merge
dispatch('pointerdown', screenOf(40, 20));
dispatch('pointermove', screenOf(40, -20));
dispatch('pointerup', screenOf(40, -20));
check('extension committed', net.segments.size === segMid + 1);

// bulldoze: click the segment we built
hud.tool = 'bulldoze';
lastToast = '';
const refundBudget = econ.budget;
dispatch('pointerdown', screenOf(0, 20)); // mid corridor
check('bulldoze removes + refunds', net.segments.size === segMid && econ.budget > refundBudget);
check('no district-lock toast', lastToast === '');

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('\nBuild tool flow tests passed.');
