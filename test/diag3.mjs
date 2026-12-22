// Diagnostic 3: inspect a mid-conn stopped car's leader chain and the node state.
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { buildGraph, addSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, repairFleet, getConn } from '../js/core/traffic.js';
import { createDemand, demandTick } from '../js/core/demand.js';

const net = createMapNetwork();
addSegment(net, { pts: [{ x: -40, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 640 });
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand(TEST_MAP);
const dt = 1 / 30;

for (let i = 0; i < 700 * 30; i++) {
  demandTick(dem, net, graph, fleet, dt);
  trafficStep(fleet, graph, dt, {});
  if (i === 300 * 30) {
    addSegment(net, { pts: [{ x: 30, z: 90 }, { x: 30, z: 20 }], type: 'street', costPaid: 640 });
    addSegment(net, { pts: [{ x: 30, z: 20 }, { x: 40, z: 20 }], type: 'street', costPaid: 80 });
    addSegment(net, { pts: [{ x: -30, z: 90 }, { x: -40, z: 60 }], type: 'street', costPaid: 200 });
    graph = buildGraph(net);
    repairFleet(fleet, graph);
  }
}

// find a stopped conn-mode car
let target = null;
for (const c of fleet.cars) {
  if (c.mode === 'conn' && c.v < 0.2) { target = c; break; }
}
if (!target) { console.log('no stopped conn car'); process.exit(0); }
console.log(`target car${target.id} conn s=${target.s.toFixed(2)} of len=${target.conn.length.toFixed(2)} v=${target.v.toFixed(2)} mov=${target.movKey} nextEdge=${target.nextEdgeId}`);
for (let j = 0; j < 8; j++) {
  // leader chain: conn then next lane
  const conn = target.conn;
  const nextEdge = graph.edges.get(target.nextEdgeId);
  const lane2 = nextEdge?.lanes[target.nextLaneIdx];
  console.log(` tick ${j}: s=${target.s.toFixed(2)} v=${target.v.toFixed(3)}`);
  console.log(`   conn cars: [${conn.cars.map((c) => `${c.id}@${c.s.toFixed(1)}v${c.v.toFixed(1)}`).join(', ')}]`);
  if (lane2) {
    console.log(`   next edge ${nextEdge.id} (len ${nextEdge.length.toFixed(0)}) lane cars: [${lane2.cars.map((c) => `${c.id}@${c.s.toFixed(1)}v${c.v.toFixed(1)} routeIdx${c.edgeIdx}/${c.route.length}`).join(', ')}]`);
    const node2 = graph.nodes.get(nextEdge.to);
    const crossingStr = node2 ? Array.from(node2.crossing.entries()).map((en) => en[0] + ':' + en[1]).join('; ') : '-';
    console.log('   next node ' + nextEdge.to + ' controlled=' + node2?.controlled + ' crossing=[' + crossingStr + ']');
    for (const [cid, mov] of node2?.crossing ?? []) {
      const cc = fleet.byId.get(cid);
      if (cc) console.log(`     crossing car${cid} ${mov} mode=${cc.mode} edge=${cc.edgeId} s=${cc.s.toFixed(1)} v=${cc.v.toFixed(2)} routeIdx=${cc.edgeIdx}/${cc.route.length}`);
      else console.log(`     crossing car${cid} GONE`);
    }
  }
  trafficStep(fleet, graph, dt, {});
  // ghost check: every car referenced in containers must exist in fleet
  const ghosts = [];
  for (const [, e] of graph.edges) {
    for (const lane of e.lanes) {
      for (const c of lane.cars) {
        if (!fleet.byId.has(c.id)) ghosts.push(`edge ${e.id} car${c.id} s=${c.s.toFixed(1)} v=${c.v.toFixed(2)}`);
      }
    }
  }
  if (ghosts.length) {
    console.log(' GHOSTS:', ghosts.join(' | '));
    console.log(' car146 in fleet.cars?', fleet.cars.some((c) => c.id === 146), '| byId has 146?', fleet.byId.has(146));
    // duplicate ids in fleet.cars?
    const seen = new Map();
    for (const c of fleet.cars) seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    for (const [id, n] of seen) if (n > 1) console.log(' DUPLICATE id', id, 'x' + n);
  }
}
