// Ad-hoc diagnostic: how long do cars stand still INSIDE the junction box
// (mode 'conn')? The intersection-parking fix bounds slot holds, but a car
// holding at the connector end waiting for exit space can still sit there.
// Run: node test/debug-inbox-stop.mjs

import { createNetwork, buildFromLines, ensureAnchors, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, findLeader, chooseEntryLane } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { createEconomy, onTrip } from '../js/core/economy.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';
import { createDistricts } from '../js/core/districts.js';

const districts = createDistricts(TEST_MAP);
const net = createNetwork();
buildFromLines(net, TEST_MAP.lines);
ensureAnchors(net, [...districts.anchorHolders(), ...(TEST_MAP.extraAnchors ?? [])]);
const graph = buildGraph(net);

const fleet = createFleet();
const econ = createEconomy(TEST_MAP.budget);
const dem = createDemand(TEST_MAP);
seedResidents(dem, net, graph, fleet, 40);

const SIM_MIN = 12;
const steps = Math.round(SIM_MIN * 60 * 30);
const dt = 1 / 30;
const boxT = new Map(); // car.id -> continuous stopped-in-box seconds
let worst = 0, worstInfo = '', inBoxStops2 = 0, inBoxStops5 = 0, totalInBoxTicks = 0;

const landingBlocked = (nextEdgeId, laneIdx, landS, carLen) => {
  const edge = graph.edges.get(nextEdgeId);
  if (!edge || !edge.lanes[laneIdx]) return true;
  for (const c of fleet.cars) {
    if (c === null || c.mode === 'parked') continue;
    if (c.mode === 'lane' && c.edgeId === nextEdgeId && c.laneIdx === laneIdx) {
      const rear = c.s - c.veh.length;
      const front = c.s + c.veh.length;
      if (landS + carLen > rear && landS - carLen < front) return true;
    }
    if (c.mode === 'conn' && c.nextEdgeId === nextEdgeId && c.nextLaneIdx === laneIdx) return true;
  }
  return false;
};

for (let i = 0; i < steps; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, { onArrive: (c) => { onTrip(econ, c, fleet.simT); } });

  for (const c of fleet.cars) {
    if (c.mode !== 'conn' || c.v >= 0.3) { boxT.delete(c.id); continue; }
    totalInBoxTicks++;
    boxT.set(c.id, (boxT.get(c.id) ?? 0) + dt);
    const t = boxT.get(c.id);
    if (t > 2 && !c._flag2) { c._flag2 = true; inBoxStops2++; }
    if (t > 5 && !c._flag5) { c._flag5 = true; inBoxStops5++; }
    if (t > worst) {
      worst = t;
      const exitEdge = graph.edges.get(c.nextEdgeId);
      worstInfo = `car#${c.id} ${c.type} mov=${c.movKey ?? '-'} slot=${!!c.crossNode} ` +
        `exit=${c.nextEdgeId} (len=${exitEdge?.length.toFixed(0)}, to=${exitEdge?.to ?? '-'}) ` +
        `s=${c.s.toFixed(1)}/${c.conn?.length?.toFixed(1)} landBlocked=${landingBlocked(c.nextEdgeId, c.nextLaneIdx, c.s - (c.conn?.length ?? 0), c.veh.length)}`;
    }
    if (t > 6 && !c._dumped) {
      c._dumped = true;
      console.log(`  [in-box stop] t=${fleet.simT.toFixed(1)} car#${c.id} stopped ${t.toFixed(1)}s: ` +
        `mov=${c.movKey} slot=${c.crossNode ?? 'released'} next=${c.nextEdgeId} lane=${c.nextLaneIdx} landS=${(c.s - c.conn.length).toFixed(1)}`);
      const lead = findLeader(fleet, c, graph);
      console.log(`    findLeader gap=${lead.gap === Infinity ? 'Inf' : lead.gap.toFixed(1)} leader=${lead.leader ? `#${lead.leader.id} mode=${lead.leader.mode} edge=${lead.leader.edgeId ?? lead.leader.nextEdgeId} s=${lead.leader.s?.toFixed(1)} v=${lead.leader.v?.toFixed(2)}` : 'none'}`);
      // what occupies the exit lane near its start?
      const exit = graph.edges.get(c.nextEdgeId);
      let occ = [];
      for (const o of fleet.cars) {
        if (o.mode === 'lane' && o.edgeId === c.nextEdgeId) occ.push(`#${o.id} lane${o.laneIdx} s=${o.s.toFixed(1)} v=${o.v.toFixed(2)}`);
        if (o.mode === 'conn' && o.nextEdgeId === c.nextEdgeId && o !== c) occ.push(`#${o.id} conn-inbound`);
      }
      console.log(`    exit ${c.nextEdgeId} (len=${exit?.length.toFixed(1)} to=${exit?.to}): ${occ.length ? occ.join(' | ') : 'empty'}`);
    }
  }
}

console.log(`simulated ${SIM_MIN} sim-min, trips=${econ.trips}, fleet=${fleet.cars.length}`);
console.log(`longest continuous stopped-in-box: ${worst.toFixed(1)}s — ${worstInfo}`);
console.log(`in-box stops >2s: ${inBoxStops2}, >5s: ${inBoxStops5}, total stopped-in-box car-seconds: ${(totalInBoxTicks * dt).toFixed(0)}`);
console.log(`NaN state: ${fleet.cars.some((c) => !Number.isFinite(c.x + c.z + c.s + c.v))}`);
