// Ad-hoc diagnostic: do cars stand still at junctions for a long time?
// Tracks, per car, continuous stopped time (v < 0.05) while within 15 m of a
// controlled node (approach, inside the box, or just past it), plus how long a
// car keeps a junction slot while not moving. Run: node test/debug-intersection-parking.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, findLeader } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { createEconomy, onTrip } from '../js/core/economy.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';
import { createDistricts } from '../js/core/districts.js';

const districts = createDistricts(TEST_MAP);
const net = createNetwork();
buildFromLines(net, TEST_MAP.lines);
ensureAnchors(net, [...districts.anchorHolders(), ...(TEST_MAP.extraAnchors ?? [])]);
const graph = buildGraph(net);

// controlled node positions for distance checks
const ctrl = [];
for (const n of graph.nodes.values()) {
  if (n.controlled) ctrl.push({ x: n.x, z: n.z, node: n });
}

const fleet = createFleet();
const econ = createEconomy(TEST_MAP.budget);
const dem = createDemand(TEST_MAP);
seedResidents(dem, net, graph, fleet, 40);

const SIM_MIN = 12; // sim-minutes of load
const steps = Math.round(SIM_MIN * 60 * 30);
const dt = 1 / 30;
const stopT = new Map(); // car.id -> { t: stopped seconds near a junction, slotT: stopped while holding a slot }
let worst = 0, worstInfo = '', worstSlot = 0, slotOffenders = 0, jams = 0;

let followId = 0, followTicks = 0;
for (let i = 0; i < steps; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, { onArrive: (c) => { onTrip(econ, c, fleet.simT); } });
  // pick a frozen car to follow: stopped near a junction, close to the stop line
  if (!followId) {
    for (const c of fleet.cars) {
      if (c.mode !== 'lane' || c.v >= 0.1) continue;
      const edge = graph.edges.get(c.edgeId);
      const lane = edge?.lanes[c.laneIdx];
      if (!lane) continue;
      const distToStop = (lane.length - (edge.stopOff ?? 3)) - c.s;
      if (distToStop > 4) continue;
      const node = graph.nodes.get(edge.to);
      if (!node?.controlled) continue;
      const near = ctrl.some((p) => (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 15 * 15);
      if (!near) continue;
      c._frozenT = (c._frozenT ?? 0) + dt;
      if (c._frozenT > 3) { followId = c.id; followTicks = 600; break; }
    }
  }
  if (followId && fleet.byId.has(followId)) {
    const c = fleet.byId.get(followId);
    const lead = findLeader(fleet, c, graph);
    const edge = graph.edges.get(c.edgeId);
    const node = edge ? graph.nodes.get(edge.to) : null;
    if (c.v > 0.5) { console.log(`  [follow] car#${c.id} UNFROZE at t=${fleet.simT.toFixed(1)} after ${600 - followTicks} ticks`); followId = 0; continue; }
    if (followTicks % 30 === 0) {
      console.log(`  [follow] t=${fleet.simT.toFixed(1)} id=${c.id} v=${c.v.toFixed(3)} slot=${c.movKey ?? '-'} nc=${node ? node.crossing.size : '?'} ` +
        `gap=${lead.gap === Infinity ? 'Inf' : lead.gap.toFixed(1)} ldr=${lead.leader ? `#${lead.leader.id}/${lead.leader.mode}/v${lead.leader.v.toFixed(1)}` : '-'}`);
      if (node) for (const [id, mov] of node.crossing) {
        const h = fleet.byId.get(id);
        console.log(`    slot ${mov} holder=#${id} mode=${h?.mode} v=${h?.v?.toFixed(2)} s=${h?.s?.toFixed(1)} edge=${h?.edgeId ?? h?.nextEdgeId ?? '-'}`);
      }
      // replicate exitSpaceOk for the car's intended exit
      const nextId = c.route[c.edgeIdx + 1];
      let exitLaneRear = Infinity, exitConnCar = 0;
      for (const o of fleet.cars) {
        if (o.mode === 'lane' && o.edgeId === nextId) exitLaneRear = Math.min(exitLaneRear, o.s - o.veh.length);
        if (o.mode === 'conn' && o.nextEdgeId === nextId) exitConnCar++;
      }
      console.log(`    exit=${nextId} laneRear=${exitLaneRear === Infinity ? 'empty' : exitLaneRear.toFixed(1)} connCars=${exitConnCar}`);
    }
    followTicks--;
    if (followTicks <= 0) followId = 0;
  }
  for (const c of fleet.cars) {
    if (c.mode === 'parked') { stopT.delete(c.id); continue; }
    const near = ctrl.some((p) => (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 15 * 15);
    let rec = stopT.get(c.id);
    if (c.v < 0.05 && near) {
      if (!rec) { rec = { t: 0, slotT: 0, where: '' }; stopT.set(c.id, rec); }
      rec.t += dt;
      if (c.crossNode) rec.slotT += dt;
      rec.where = c.mode === 'conn' ? 'in-box' : (c.crossNode ? 'holding-slot' : 'queued');
      if (rec.t > 10 && !rec.dumped && rec.where !== 'queued') {
        rec.dumped = true;
        const edge = graph.edges.get(c.edgeId);
        const lane = edge?.lanes[c.laneIdx];
        const node = edge ? graph.nodes.get(edge.to) : null;
        const distToStop = lane ? (lane.length - (edge.stopOff ?? 3)) - c.s : -1;
        const nextId = c.route[c.edgeIdx + 1];
        const exitEdge = graph.edges.get(nextId);
        let exitRear = Infinity;
        if (exitEdge) for (const o of fleet.cars) {
          if (o.mode === 'lane' && o.edgeId === nextId) exitRear = Math.min(exitRear, o.s - o.veh.length);
        }
        console.log(`  [slow stop] car#${c.id} t=${rec.t.toFixed(1)}s type=${c.type} mode=${c.mode} distToStop=${distToStop.toFixed(1)} ` +
          `slot=${c.movKey ?? '-'} nodeCrossings=${node ? node.crossing.size : '?'} ` +
          `exit=${nextId} exitRear=${exitRear === Infinity ? 'empty' : exitRear.toFixed(1)} (need >=6)`);
        // leader analysis: nearest car ahead in the same lane, and cars on any
        // connector leaving our lane (the junction crossing path)
        let laneLeader = null;
        if (lane) for (const o of fleet.cars) {
          if (o !== c && o.mode === 'lane' && o.edgeId === c.edgeId && o.laneIdx === c.laneIdx && o.s > c.s) {
            if (!laneLeader || o.s < laneLeader.s) laneLeader = o;
          }
        }
        console.log(`    sameLaneLeader=${laneLeader ? `#${laneLeader.id} s=${laneLeader.s.toFixed(1)} v=${laneLeader.v.toFixed(2)} mode=${laneLeader.mode} slot=${laneLeader.movKey ?? '-'}` : 'none'}`);
        const lead = findLeader(fleet, c, graph);
        console.log(`    findLeader: gap=${lead.gap === Infinity ? 'Inf' : lead.gap.toFixed(2)} dV=${lead.dV.toFixed(2)} ` +
          `leader=${lead.leader ? `#${lead.leader.id} mode=${lead.leader.mode} edge=${lead.leader.edgeId ?? lead.leader.nextEdgeId} lane=${lead.leader.laneIdx ?? lead.leader.nextLaneIdx} s=${lead.leader.s.toFixed(1)} v=${lead.leader.v.toFixed(2)}` : 'none'}`);
        followId = c.id; followTicks = 120;
        for (const [key, conn] of graph.conns ?? []) {
          if (!key.startsWith(`${c.edgeId}|${c.laneIdx}>`) || conn._mark !== fleet.tick || !conn.cars.length) continue;
          for (const o of conn.cars) {
            console.log(`    conn ${key}: car#${o.id} s=${o.s.toFixed(1)} v=${o.v.toFixed(2)} next=${o.nextEdgeId}`);
          }
        }
        if (node) for (const [id, mov] of node.crossing) {
          const holder = fleet.byId.get(id);
          console.log(`    slot ${id}: ${mov} holderMode=${holder?.mode} v=${holder?.v?.toFixed(2)} s=${holder?.s?.toFixed(1)} stoppedT=${holder ? (stopT.get(holder.id)?.t ?? 0).toFixed(1) : '?'}`);
        }
      }
    } else {
      if (rec) {
        if (rec.t > 3) jams++;
        if (rec.t > worst) { worst = rec.t; worstInfo = `${rec.where} (${c.mode}, slot=${!!c.crossNode}, v=${c.v.toFixed(2)})`; }
        if (rec.slotT > 5) slotOffenders++;
        stopT.delete(c.id);
      }
    }
    if (c.crossNode && c.v < 0.05) {
      // slot held while stopped — measure the worst continuous hold
      const s = (c._slotHoldT = (c._slotHoldT ?? 0) + dt);
      if (s > worstSlot) worstSlot = s;
    } else c._slotHoldT = 0;
  }
}

console.log(`simulated ${SIM_MIN} sim-min, trips=${econ.trips}, fleet=${fleet.cars.length}, waiting=${dem.waitingCount}`);
console.log(`longest continuous stop near a junction: ${worst.toFixed(1)}s — ${worstInfo}`);
console.log(`stops >3s near junctions: ${jams}`);
console.log(`longest slot hold while stopped: ${worstSlot.toFixed(1)}s; holds >5s: ${slotOffenders}`);
console.log(`NaN state: ${fleet.cars.some((c) => !Number.isFinite(c.x + c.z + c.s + c.v))}`);
