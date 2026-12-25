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

// --- chain drawing (click → click → click) ------------------------------------
// click at A starts a chain (no road yet), click at B commits A→B and re-anchors,
// click at C commits B→C, Backspace undoes the last chained segment in full.
hud.tool = 'street';
const before = { segs: net.segments.size, budget: econ.budget };
dispatch('pointerdown', screenOf(-80, 60));
dispatch('pointerup', screenOf(-80, 60)); // click, no drag → chain anchor
check('chain start commits nothing', net.segments.size === before.segs);

dispatch('pointerdown', screenOf(-40, 60));
dispatch('pointerup', screenOf(-40, 60)); // chain advance A→B (40 m street = $320)
check('chain click commits segment', net.segments.size === before.segs + 1);
check('chain click charges budget', econ.budget === before.budget - 320);

dispatch('pointerdown', screenOf(-40, 20));
dispatch('pointerup', screenOf(-40, 20)); // chain advance B→C
check('chained second segment', net.segments.size === before.segs + 2);

dispatch('keydown', { key: 'Backspace' });
check('backspace undoes last chain segment', net.segments.size === before.segs + 1);
check('backspace refunds in full', econ.budget === before.budget - 320);

dispatch('keydown', { key: 'Escape' });
// after Esc a new click starts a FRESH chain: nothing is committed from the
// old anchor, and this click itself builds nothing
dispatch('pointerdown', screenOf(-40, -20));
dispatch('pointerup', screenOf(-40, -20));
check('esc ends chain (fresh anchor only)', net.segments.size === before.segs + 1 && econ.budget === before.budget - 320);

// drag after a chain click still draws a fresh segment from its own start point
dispatch('pointerdown', screenOf(0, 60));
dispatch('pointermove', screenOf(40, 60));
dispatch('pointerup', screenOf(40, 60));
check('drag still works mid-chain-mode', net.segments.size === before.segs + 2);

// --- right-click cancels building ----------------------------------------------
// right-click cancels building ----------------------------------------------
// (clear the chain left over from the drag above, then start a fresh one)
dispatch('keydown', { key: 'Escape' });
const rcBefore = { segs: net.segments.size, budget: econ.budget };
dispatch('pointerdown', screenOf(-80, 100));
dispatch('pointerup', screenOf(-80, 100)); // chain anchor
dispatch('pointerdown', { ...screenOf(-40, 100), button: 2 });
dispatch('pointerup', { ...screenOf(-40, 100), button: 2 }); // right-click → cancel
dispatch('pointerdown', screenOf(0, 100));
dispatch('pointerup', screenOf(0, 100)); // fresh anchor only — old chain is gone
check('right-click cancels chain (nothing built)', net.segments.size === rcBefore.segs && econ.budget === rcBefore.budget);

// right-click during a drag aborts the drag: the later left pointerup is a no-op
dispatch('pointerdown', screenOf(-80, 140));
dispatch('pointermove', screenOf(-40, 140)); // becomes a drag
dispatch('pointerdown', { ...screenOf(-40, 140), button: 2 });
dispatch('pointerup', { ...screenOf(-40, 140), button: 2 }); // cancel mid-drag
dispatch('pointerup', screenOf(-40, 140)); // stale left up — must not commit
check('right-click cancels active drag', net.segments.size === rcBefore.segs && econ.budget === rcBefore.budget);

// --- ribbon spacing: no roads on top of / alongside each other ------------------
hud.tool = 'avenue';
dispatch('pointerdown', screenOf(-30, 150));
dispatch('pointermove', screenOf(50, 150));
dispatch('pointerup', screenOf(50, 150)); // existing avenue at z=150
const rsBefore = { segs: net.segments.size, budget: econ.budget };

// a parallel avenue 10 m away: ribbons would overlap → rejected, no charge
lastToast = '';
dispatch('pointerdown', screenOf(-30, 140));
dispatch('pointermove', screenOf(50, 140));
dispatch('pointerup', screenOf(50, 140));
check('parallel avenue rejected', net.segments.size === rsBefore.segs && econ.budget === rsBefore.budget);
check('overlap toast shown', lastToast === 'Overlaps an existing road');

// a street crossing the avenue at 90° is still fine — commit splits the avenue
hud.tool = 'street';
lastToast = '';
dispatch('pointerdown', screenOf(10, 120));
dispatch('pointermove', screenOf(10, 180));
dispatch('pointerup', screenOf(10, 180));
check('crossing street allowed', net.segments.size === rsBefore.segs + 3); // street split at junction + avenue split
check('crossing charged street cost', econ.budget === rsBefore.budget - 480);

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('\nBuild tool flow tests passed.');
