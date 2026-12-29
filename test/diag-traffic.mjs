// Ad-hoc diagnostic (not part of any suite): long sim with player-like network
// edits every ~40 s, measuring the two play-test bugs:
//   #5 cars disappearing  → despawn reasons (fleet.despawnLog) + NaN state
//   #6 the junction dance → position regressions (s decreasing inside the same
//      container, which normal IDM flow never does) and backward x/z jumps
// Run: node test/diag-traffic.mjs
import { createMapNetwork } from '../js/data/maps/testmap.js';
import { buildGraph, addSegment, removeSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, repairFleet } from '../js/core/traffic.js';
import { createDemand, demandTick } from '../js/core/demand.js';
import { createEconomy, onTrip } from '../js/core/economy.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';

const net = createMapNetwork();
addSegment(net, { pts: [{ x: -40, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 640 });
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand(TEST_MAP);
const econ = createEconomy(TEST_MAP.budget);
const dt = 1 / 30;

const stats = {
  despawnReasons: new Map(),
  jumps: 0,            // s regression inside the same container (> 0.5 m)
  backJumps: 0,        // x/z teleport backward relative to heading (> 3 m)
  nan: 0,
  maxBack: 0,
};
const lastPos = new Map(); // carId -> { key, s, x, z }

// player-like edits: add a street stub, then remove SOME player street
const playerSegs = () => [...net.segments.values()].filter((s) => !s.locked && !s.costPaid);
function doEdit(i) {
  if (i % 3 === 2) {
    // harsh case: remove a road that traffic is driving on right now
    const busy = [...net.segments.values()].filter((s) => !s.locked)
      .map((s) => ({ s, cars: fleet.cars.filter((c) => c.edgeId.startsWith(`${s.id}#`) || (c.nextEdgeId ?? '').startsWith(`${s.id}#`)).length }))
      .sort((a, b) => b.cars - a.cars)[0];
    if (busy && busy.cars > 0) removeSegment(net, busy.s.id);
  } else if (i % 3 === 0) {
    // build: alternate spots so splits/absorbs actually happen
    const spots = [
      [{ x: 30, z: 90 }, { x: 30, z: 20 }],
      [{ x: -30, z: 90 }, { x: -40, z: 60 }],
      [{ x: 40, z: -20 }, { x: -40, z: -20 }],
      [{ x: -40, z: 60 }, { x: 40, z: 60 }],
    ];
    const [a, b] = spots[(i / 3) % spots.length];
    try { addSegment(net, { pts: [a, b], type: 'street', costPaid: 400 }); } catch { /* invalid — fine */ }
  } else {
    const segs = playerSegs();
    if (segs.length) removeSegment(net, segs[segs.length - 1].id);
  }
  graph = buildGraph(net);
  const connBefore = fleet.cars.filter((c) => c.mode === 'conn')
    .map((c) => ({ id: c.id, s: Math.round(c.s), len: Math.round(c.conn?.length ?? 0) }));
  repairFleet(fleet, graph, net);
  if (connBefore.length) {
    for (const cb of connBefore) {
      const c = fleet.byId.get(cb.id);
      const after = c ? `${c.mode} s=${Math.round(c.s)} edge=${c.edgeId}` : 'DESPAWNED';
      console.log(`    edit: conn car #${cb.id} was s=${cb.s}/${cb.len} → now ${after}`);
    }
  }
}

const N = 600 * 30; // 600 sim-seconds
for (let i = 0; i < N; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, { onArrive: (c) => onTrip(econ, c, fleet.simT) });
  // player edits every 10 s (growth events are comparably frequent)
  if (i > 60 * 30 && i % (10 * 30) === 0) doEdit((i / (10 * 30)) | 0);
  // observations
  if (i % 15 === 0) { // twice per sim second
    for (const c of fleet.cars) {
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.s)) { stats.nan++; continue; }
      const prev = lastPos.get(c.id);
      if (prev && prev.key === c.edgeId && c.s < prev.s - 0.5) stats.jumps++;
      if (prev && c.mode === 'lane') {
        const back = (c.x - prev.x) * c.hx + (c.z - prev.z) * c.hz; // along-heading progress
        if (back < -3) { stats.backJumps++; stats.maxBack = Math.max(stats.maxBack, -back); }
      }
      lastPos.set(c.id, { key: c.edgeId, s: c.s, x: c.x, z: c.z });
    }
  }
  if (i % (30 * 30) === 0) {
    for (const d of fleet.despawnLog?.splice(0) ?? []) {
      stats.despawnReasons.set(d.reason, (stats.despawnReasons.get(d.reason) ?? 0) + 1);
    }
  }
}
for (const d of fleet.despawnLog?.splice(0) ?? []) {
  stats.despawnReasons.set(d.reason, (stats.despawnReasons.get(d.reason) ?? 0) + 1);
}

console.log(`sim ${N / 30 | 0}s, edits every 40s, fleet=${fleet.cars.length}`);
console.log('despawn reasons:', [...stats.despawnReasons.entries()].map(([r, n]) => `${r}=${n}`).join(', ') || '(none)');
console.log(`s-regressions inside a container: ${stats.jumps}`);
console.log(`backward teleports > 3 m along heading: ${stats.backJumps} (max ${stats.maxBack.toFixed(1)} m)`);
console.log(`NaN states: ${stats.nan}`);
