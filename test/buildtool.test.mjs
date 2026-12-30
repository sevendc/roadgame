// Headless test of the build tool pointer flow (real three.js math, fake DOM events).
// Simulates: select Street tool → pointerdown → drag → pointerup → road committed.
import * as THREE from 'three';
import { createBuildTools, validateAll } from '../js/ui/buildtools.js';
import { createNetwork, addSegment, nearMissExtend, commitPath } from '../js/core/roadgraph.js';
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
const econ = createEconomy(50000); // roomy: the curve-tool arcs at the end spend ~$1200 more
const hud = {
  tool: 'street',
  toast: (msg) => { lastToast = msg; },
  setCost: (text, over = false) => { lastCost = { text, over }; },
};
let lastToast = '';
let lastCost = { text: null, over: false };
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
check('live cost preview shows the pending segment cost', lastCost.text === '$320' && !lastCost.over);
dispatch('pointermove', screenOf(30, 20));
dispatch('pointermove', screenOf(40, 20));
check('live cost preview updates as the road grows', lastCost.text === '$640');
dispatch('pointerup', screenOf(40, 20));

check('segment committed', net.segments.size === segBefore + 1);
check('budget charged 640', econ.budget === budgetBefore - 640);
check('onChange fired', changed === 1);
check('cost preview clears after commit', lastCost.text === null);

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

// --- near-miss connect: stub ending one lattice cell short of a road ------------
// Drags end on lattice points, so releasing a drag one cell short of a road it
// was aimed at used to leave a dead stub with a grass gap and no junction.
{
  const n2 = createNetwork();
  addSegment(n2, { pts: [{ x: 0, z: 0 }, { x: 90, z: 0 }], type: 'street', costPaid: 0 });
  const round = (p) => ({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100 });
  // perpendicular stub ends 10 m short → grows onto the road's centerline
  const e1 = round(nearMissExtend(n2, { x: 30, z: -40 }, { x: 30, z: -10 }));
  check('near-miss: perpendicular stub grows to centerline', e1.x === 30 && e1.z === 0);
  // parallel road beside the stub end never steals it
  const e2 = round(nearMissExtend(n2, { x: 20, z: -20 }, { x: 60, z: -20 }));
  check('near-miss: parallel road does not steal the end', e2.x === 60 && e2.z === -20);
  // 45° approach: one lattice cell short = ~14.1 m along the ray (still ≤ 1.5 cells)
  const e3 = round(nearMissExtend(n2, { x: -4.1421, z: -24.1421 }, { x: 10, z: -10 }));
  check('near-miss: 45° stub grows to centerline', e3.x === 20 && e3.z === 0);
  // a road more than 1.5 cells ahead does not yank the end
  const e4 = round(nearMissExtend(n2, { x: 60, z: -70 }, { x: 60, z: -40 }));
  check('near-miss: far road leaves the end alone', e4.x === 60 && e4.z === -40);
  // an end already touching the road is left as-is
  const e5 = round(nearMissExtend(n2, { x: 30, z: -40 }, { x: 30, z: 0 }));
  check('near-miss: touching end unchanged', e5.x === 30 && e5.z === 0);
  // two-cell miss (20 m) also connects (cap 2.5 cells)
  const e6 = round(nearMissExtend(n2, { x: 50, z: -60 }, { x: 50, z: -20 }));
  check('near-miss: two-cell stub grows to centerline', e6.x === 50 && e6.z === 0);
  // three-cell miss (30 m) reads as a deliberate stub and stays put
  const e8 = round(nearMissExtend(n2, { x: 70, z: -90 }, { x: 70, z: -30 }));
  check('near-miss: three-cell stub stays put', e8.x === 70 && e8.z === -30);
  // start-side: same helper on the backward ray grows the start back onto a road
  const e7 = round(nearMissExtend(n2, { x: 80, z: 30 }, { x: 80, z: 10 }));
  check('near-miss: start side grows back to centerline', e7.x === 80 && e7.z === 0);
}

// pointer-flow: dragging a stub one cell short of the avenue now connects as a T
hud.tool = 'street';
{
  const nmBefore = { segs: net.segments.size, budget: econ.budget };
  dispatch('pointerdown', screenOf(30, 120));
  dispatch('pointermove', screenOf(30, 140));
  dispatch('pointerup', screenOf(30, 140)); // ends 10 m short of the avenue (z=150)
  check('near-miss stub connects (+stub +avenue split)', net.segments.size === nmBefore.segs + 2);
  check('near-miss stub charged 30 m street', econ.budget === nmBefore.budget - 240);
  const node = [...net.nodes.values()].find((n) => n.x === 30 && n.z === 150);
  check('near-miss T node formed with 3 arms', node && node.segs.size === 3);
}

// --- curve tool mode (M7, known issue #9): curve is its OWN tool ---------------
// Only ⌒ Curve road bends — a wheel event during a straight-tool draw/chain
// does nothing (the wheel stays with the camera); the curve tool commits a
// sampled arc, in both the drag and the chain flow.
dispatch('keydown', { key: 'Escape' }); // end any chain left over from earlier
const wheelEv = () => ({ deltaY: -240, deltaMode: 0, preventDefault() {} });
{
  // street chain + wheel → the commit is a straight 2-point segment
  hud.tool = 'street';
  dispatch('pointerdown', screenOf(-80, -60));
  dispatch('pointerup', screenOf(-80, -60)); // chain anchor
  dispatch('wheel', wheelEv());
  dispatch('pointerdown', screenOf(-40, -60));
  dispatch('pointerup', screenOf(-40, -60));
  const straight = [...net.segments.values()].at(-1);
  check('straight tools ignore the wheel (no bend)', straight.pts.length === 2);

  // curve chain: wheel bends the pending chord, the next click commits an arc
  hud.tool = 'curve';
  dispatch('pointerdown', screenOf(40, -60));
  dispatch('pointerup', screenOf(40, -60)); // chain anchor
  dispatch('wheel', wheelEv());             // clamped to −120 px ⇒ +7.2 m bulge
  dispatch('pointerdown', screenOf(80, -60));
  dispatch('pointerup', screenOf(80, -60));
  const arc = [...net.segments.values()].at(-1);
  check('curve chain commits a sampled arc', arc.pts.length > 10);
  check('arc costs more than its chord (longer polyline)', arc.costPaid > 320);
  check('curve tool builds the standard street type', arc.type === 'street');

  // curve drag: a wheel event DURING the drag bends, release keeps the bend
  dispatch('pointerdown', screenOf(0, -100));
  dispatch('pointermove', screenOf(60, -100));
  dispatch('wheel', wheelEv());
  dispatch('pointermove', screenOf(60, -100)); // re-preview with the bend applied
  dispatch('pointerup', screenOf(60, -100));
  const dragArc = [...net.segments.values()].at(-1);
  check('curve drag + mid-drag wheel commits an arc', dragArc.pts.length > 10);

  // straight drag + wheel stays straight
  hud.tool = 'street';
  dispatch('pointerdown', screenOf(0, -140));
  dispatch('pointermove', screenOf(60, -140));
  dispatch('wheel', wheelEv());
  dispatch('pointermove', screenOf(60, -140));
  dispatch('pointerup', screenOf(60, -140));
  const straightDrag = [...net.segments.values()].at(-1);
  check('straight drag ignores the wheel', straightDrag.pts.length === 2);
}
dispatch('keydown', { key: 'Escape' });

// --- district no-build band uses OWNED cells, not the bbox -----------------------
// An L-shaped district's bounding box includes an unowned notch cell; roads
// must still be buildable in that empty cell and up to the inner ring streets.
{
  const n3 = createNetwork();
  const lShape = { cells: new Set(['0,0', '0,1', '-1,0']), rect: { minX: -30, minZ: -10, maxX: 70, maxZ: 90 } };
  // unowned notch cell (-1,1): x[-20,20], z[40,80] → interior must be buildable
  const notch = validateAll(n3, [{ x: -10, z: 50 }, { x: -10, z: 70 }], 'street', [], [lShape]);
  check('road inside an unowned bbox hole is allowed', notch.ok);
  // owned cell (0,0): x[20,60], z[0,40] → deep interior stays off-limits
  const owned = validateAll(n3, [{ x: 30, z: 20 }, { x: 50, z: 20 }], 'street', [], [lShape]);
  check('road inside an owned cell is still blocked',
    !owned.ok && /inside districts/.test(owned.reason));
  // legacy rect form still applies the 16 m inset
  const legacy = validateAll(n3, [{ x: -10, z: 20 }, { x: 10, z: 20 }], 'street', [], [lShape.rect]);
  check('legacy rect form still blocks the 16 m inset',
    !legacy.ok && /inside districts/.test(legacy.reason));
  const legacyOk = validateAll(n3, [{ x: -25, z: 20 }, { x: -15, z: 20 }], 'street', [], [lShape.rect]);
  check('legacy rect form keeps the outer band buildable', legacyOk.ok);
}

// --- Esc with no active chain leaves construction mode ---------------------------
{
  let switchedTo = null;
  hud.setTool = (t) => { switchedTo = t; hud.tool = t; };
  hud.tool = 'street';
  dispatch('keydown', { key: 'Escape' });
  check('Esc with no chain switches the tool back to select', switchedTo === 'select');
}

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('\nBuild tool flow tests passed.');
