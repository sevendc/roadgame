// ad-hoc: replicate the laneChanges gates with prints to find the blocker
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, findLeader } from '../js/core/traffic.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
const SIM = { S0: 2.0, LC_CD: 4 };
console.log('SIM.LC_CD =', SIM.LC_CD);

const net = createNetwork();
buildFromLines(net, [{ a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' }]);
const graph = buildGraph(net);
const edge = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
console.log('edge id', edge.id, 'lanes', edge.lanes.length, 'speed', edge.speed, 'padTo', edge.padTo);
const fleet = createFleet();
const veh = VEHICLE_TYPES.cityCar;
console.log('veh.maxSpeed', veh.maxSpeed, 'len', veh.length);
const wall = [];
for (let i = 0; i < 6; i++) {
  const c = { id: fleet.nextId++, type: 'cityCar', veh, color: '#888', route: [edge.id], edgeIdx: 0, edgeId: edge.id, laneIdx: 0, mode: 'lane', s: 100 + i * 8, v: 0, spawnT: 0, freeFlowTime: 30, originNode: '0:0', destNode: '30:0', crossNode: null, movFrom: null, movKey: null, conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null, parkEdgeId: null, parkNode: null, parkUntil: 0, parkRetries: 0, fuel: 1, x: 0, z: 0, hx: 1, hz: 0 };
  wall.push(c); fleet.cars.push(c);
}
const car = spawnCar(fleet, graph, 'cityCar', [edge.id], 30, '0:0', '30:0');
car.laneIdx = 0; car.s = 50; car.v = 10;
for (let i = 0; i < 30 * 12; i++) {
  trafficStep(fleet, graph, 1 / 30, {});
  for (const c of wall) { c.v = 0; c.s = Math.min(c.s, edge.lanes[0].length - 40); }
  if (i === 300) { // t=10s: car is stopped behind the wall — print every gate
    const lead = findLeader(fleet, car, graph);
    console.log('--- gates at t=10 ---');
    console.log('mode', car.mode, 'crossNode', !!car.crossNode);
    console.log('cooldown:', fleet.simT - (car.laneChangeT ?? -99), '> 4?', fleet.simT - (car.laneChangeT ?? -99) >= SIM.LC_CD);
    const vLim = Math.min(car.veh.maxSpeed, edge.speed);
    console.log('v', car.v.toFixed(2), '<= vLim*0.6', (vLim * 0.6).toFixed(2), '?', car.v <= vLim * 0.6);
    console.log('lead.gap', lead.gap === Infinity ? 'inf' : lead.gap.toFixed(2), '<= max(S0+4, v*0.9)', Math.max(SIM.S0 + 4, car.v * 0.9).toFixed(2), '?', lead.gap <= Math.max(SIM.S0 + 4, car.v * 0.9));
    const lane = edge.lanes[car.laneIdx];
    console.log('s', car.s, '<= lane.length - padTo - 6 =', (lane.length - (edge.padTo ?? 0) - 6));
    for (let li = 0; li < edge.lanes.length; li++) {
      if (li === car.laneIdx) continue;
      const target = edge.lanes[li];
      let gapA = Infinity, gapB = Infinity;
      for (const o of fleet.cars) {
        if (o === car) continue;
        const body = car.veh.length * 0.5;
        if (o.mode === 'lane' && o.edgeId === edge.id && o.laneIdx === li) {
          const d = o.s - car.s;
          if (d >= -body && d < gapA) gapA = d;
          if (d <= body && d > gapB) gapB = d;
        } else if (o.mode === 'conn' && o.nextEdgeId === edge.id && o.nextLaneIdx === li) {
          const d = (edge.padFrom ?? 0) - car.s;
          if (d >= -body && d < gapA) gapA = d;
        }
      }
      if (gapA === Infinity) gapA = target.length - car.s;
      console.log(`lane ${li}: gapA=${gapA === Infinity ? 'inf' : gapA.toFixed(1)} gapB=${gapB === Infinity ? 'inf' : gapB.toFixed(1)} room=${gapA > car.veh.length + SIM.S0 + car.v * 1.2} back=${gapB > 6}`);
    }
    break;
  }
  if (car.laneIdx === 1) { console.log('CHANGED at step', i); break; }
}
