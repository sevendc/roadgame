// Ad-hoc diagnostic (not part of any suite): reproduce the user's jammed-highway
// deadlock from the shared #s= state link, run the sim headlessly, and dump
// what every stopped car is waiting for (slot? exit space? route?). Also lists
// segment types to answer "is a one-way involved?".
// Run: node test/debug-highway.mjs
// The #s= payload from the bug report was corrupted in transit (gzip checksum
// fails mid-stream) — the intact part (network/districts/stations/econ) was
// salvaged to test/salvage-save.json by debug-salvage3.mjs. The fleet is
// rebuilt from demand: the jam is structural (network + demand), not car state.
import { readFileSync } from 'node:fs';
import { applyGame } from '../js/core/savegame.js';
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { createDistricts } from '../js/core/districts.js';
import { buildGraph, ensureAnchors } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, repairFleet } from '../js/core/traffic.js';
import { createDemand, demandTick, refreshDemand, seedResidents } from '../js/core/demand.js';
import { createEconomy, onTrip } from '../js/core/economy.js';
import { createService, serviceTick, serviceFuelArrive, serviceTowArrive } from '../js/core/service.js';
import { createGrowth, growthTick } from '../js/core/growth.js';
import { mulberry32 } from '../js/core/math2d.js';

const save = JSON.parse(readFileSync(new URL('./salvage-save.json', import.meta.url), 'utf8'));
console.log(`salvaged save: seed=${save.seed}, segments=${save.segments?.length}, v=${save.v}`);

// boot the world exactly like main.js does for a #s= link
const seed = save.seed >>> 0;
const districts = createDistricts(TEST_MAP, mulberry32(seed));
const net = createMapNetwork(districts);
let graph = buildGraph(net);
const econ = createEconomy(TEST_MAP.budget);
const fleet = createFleet();
const dem = createDemand(TEST_MAP, districts);
const service = createService(mulberry32(seed ^ 0x2f1b3a7d));
service.portals = dem.portals;
const growth = createGrowth(districts, mulberry32(seed ^ 0x9e3779b9));

const restored = applyGame(save, { districts, net, graph, econ, fleet, dem, service });
if (!restored) { console.error('applyGame failed'); process.exit(1); }
ensureAnchors(net, [...districts.anchorHolders(), ...(TEST_MAP.extraAnchors ?? [])]);
graph = buildGraph(net);
refreshDemand(dem, districts);

// segment inventory (answers the one-way question)
console.log('\n--- segments by type ---');
const byType = new Map();
for (const s of net.segments.values()) {
  const k = s.type;
  byType.set(k, (byType.get(k) ?? 0) + 1);
}
console.log([...byType.entries()].map(([k, n]) => `${k}: ${n}`).join(' · '));
const oneways = [...net.segments.values()].filter((s) => s.type === 'oneway');
console.log(`oneway segments: ${oneways.length}`);
for (const s of oneways) {
  const pts = s.pts.map((p) => `(${Math.round(p.x)},${Math.round(p.z)})`).join('→');
  console.log(`  ${s.id} locked=${!!s.locked} ${pts}`);
}

// sim loop (mirror of main.js stepSim, minus rendering)
function stepSim(dt) {
  growthTick(growth, dem, net, graph, fleet, econ, dt, {
    onGrow: () => { graph = buildGraph(net); repairFleet(fleet, graph, net); },
    onBud: () => { graph = buildGraph(net); repairFleet(fleet, graph, net); refreshDemand(dem, districts); },
  }, service.stations);
  demandTick(dem, net, graph, fleet, dt);
  serviceTick(service, fleet, graph, net, econ, dt);
  trafficStep(fleet, graph, dt, {
    onArrive: (car) => onTrip(econ, car, fleet.simT),
    onFuelArrive: (car, edge, lane) => serviceFuelArrive(service, fleet, car, edge, lane),
    onServiceArrive: (car, edge, lane) => serviceTowArrive(service, fleet, graph, net, econ, car, edge, lane),
    onBlocked: () => {},
    fuelRegen: service.stations.length ? 'limp' : true,
  });
}

const dt = 1 / 30;
const RUN_S = 2400; // simulate 40 sim-minutes (the saved city was ~48 min in)
const SAMPLE_S = 120;
// deadlock detector: if fewer than 10% of the fleet moves for 15 straight
// sim-seconds, dump the conflict analysis once
let stallT = 0, dumped = false, samples = 0;
for (let i = 0; i < RUN_S * 30; i++) {
  stepSim(dt);
  const moving = fleet.cars.filter((c) => c.v > 0.5).length;
  if (fleet.cars.length > 30 && moving < fleet.cars.length * 0.1) stallT += dt;
  else stallT = 0;
  if (stallT > 15 && !dumped) {
    dumped = true;
    console.log(`\n=== GLOBAL STALL at t=${Math.round(fleet.simT)}s (moving=${moving}/${fleet.cars.length}) — dumping conflict ===`);
    dumpConflict();
  }
  if (i % (SAMPLE_S * 30) === SAMPLE_S * 30 - 1) {
    samples++;
    const stopped = fleet.cars.filter((c) => c.v < 0.3 && (c.stuckT ?? 0) > 2).length;
    const hw = [...graph.edges.values()].filter((e) => e.type === 'highway')
      .map((e) => `${e.id}:${e.lanes.reduce((a, l) => a + l.cars.length, 0)}c`).join(' ');
    console.log(`t=${Math.round(fleet.simT)}s fleet=${fleet.cars.length} moving=${moving} stuck=${stopped} trips=${econ.trips} hw[${hw}]`);
  }
}

function dumpConflict() {
  const stopped = fleet.cars.filter((c) => c.v < 0.3 && (c.stuckT ?? 0) > 1.5);
  console.log(`stopped cars: ${stopped.length}`);
  // group by what they're waiting for
  const waits = new Map();
  for (const c of stopped) {
    const e = graph.edges.get(c.edgeId);
    const next = c.route[c.edgeIdx + 1];
    const key = c.mode === 'conn' ? `conn→${c.nextEdgeId}`
      : c.crossNode ? `slot ${c.movKey} @${e?.to}`
      : next ? `line for ${next} @${e?.to}`
      : `end @${e?.id}`;
    const list = waits.get(key) ?? [];
    list.push(c);
    waits.set(key, list);
  }
  const sorted = [...waits.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [key, list] of sorted.slice(0, 12)) {
    const types = {};
    for (const c of list) types[c.type] = (types[c.type] ?? 0) + 1;
    console.log(`  ${list.length}× ${key} [${Object.entries(types).map(([t, n]) => `${t}:${n}`).join(' ')}]`);
  }
  // exit-space status of the most-blocked next edges
  const edgeDemand = new Map();
  for (const c of stopped) {
    const next = c.route?.[c.edgeIdx + 1];
    if (next) edgeDemand.set(next, (edgeDemand.get(next) ?? 0) + 1);
  }
  console.log('  most-wanted exit edges:');
  for (const [eid, n] of [...edgeDemand.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    const e = graph.edges.get(eid);
    const occupancy = e?.lanes.reduce((a, l) => a + l.cars.length, 0) ?? -1;
    const seg = net.segments.get(e?.segId);
    console.log(`    ${eid} (${seg?.type ?? '?'}) wanted by ${n} · occupancy=${occupancy} cong=${(e?.cong ?? 0).toFixed(2)}`);
  }
  // junction crossing holders
  console.log('  crossing holders:');
  for (const n of graph.nodes.values()) {
    if (n.crossing?.size) console.log(`    ${n.key}: ${[...n.crossing.values()].join(', ')}`);
  }
}

// --- diagnosis -------------------------------------------------------------------
const stopped = fleet.cars.filter((c) => c.v < 0.3 && (c.stuckT ?? 0) > 2);
const moving = fleet.cars.length - stopped.length;
console.log(`\n--- after ${RUN_S}s of sim ---`);
console.log(`fleet=${fleet.cars.length} moving=${moving} stopped>2s=${stopped.length} trips=${econ.trips}`);

console.log('\n--- highway edges (count, avg speed) ---');
for (const e of graph.edges.values()) {
  if (e.type !== 'highway') continue;
  const n = e.lanes.reduce((a, l) => a + l.cars.length, 0);
  const v = e.lanes.reduce((a, l) => a + l.cars.reduce((b, c) => b + c.v, 0), 0) / Math.max(n, 1);
  console.log(`  ${e.id} ${e.from}->${e.to} cars=${n} avgV=${v.toFixed(1)} cong=${(e.cong ?? 0).toFixed(2)}`);
}

console.log('\n--- stopped cars: what are they waiting for? ---');
for (const c of [...stopped].sort((a, b) => (b.stuckT ?? 0) - (a.stuckT ?? 0)).slice(0, 25)) {
  const e = graph.edges.get(c.edgeId);
  const next = c.route[c.edgeIdx + 1];
  const nextE = next ? graph.edges.get(next) : null;
  const where = c.mode === 'conn' ? `conn->${c.nextEdgeId}` : `s=${Math.round(c.s)}/${Math.round(e?.length ?? 0)}`;
  const why = [];
  if (c.crossNode) why.push(`holds ${c.movKey ?? '?'} slotWait=${(c.slotWaitT ?? 0).toFixed(1)} exitHold=${(c.exitHoldT ?? 0).toFixed(1)}`);
  if (c.lineWaitT > 0.5) why.push(`lineWait=${(c.lineWaitT ?? 0).toFixed(1)} prio=${!!c.priorityUntil}`);
  console.log(`  car#${c.id} ${c.type} @${e?.id ?? '?'} ${where} stuckT=${(c.stuckT ?? 0).toFixed(1)}`
    + ` next=${next ?? 'END'}${nextE ? `(${nextE.type})` : ''}${why.length ? ' · ' + why.join(' · ') : ' · no slot, no line wait (leader-blocked?)'}`);
}

console.log('\n--- junction crossing state ---');
for (const n of graph.nodes.values()) {
  if (n.crossing?.size) {
    console.log(`  node ${n.key ?? '?'} holders=${[...n.crossing.entries()].map(([id, mv]) => `${id}:${mv}`).join(', ')}`);
  }
}

console.log('\n--- despawn log tail ---');
for (const d of (fleet.despawnLog ?? []).slice(-8)) console.log(`  t=${d.t} car#${d.id} ${d.reason}`);
