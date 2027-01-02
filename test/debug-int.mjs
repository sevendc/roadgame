// ad-hoc: trace the integration stall (4-way avenue × street with platoons)
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, findLeader } from '../js/core/traffic.js';
import { findRoute } from '../js/core/pathfinding.js';
import { isGreen } from '../js/core/intersections.js';

const net = createNetwork();
buildFromLines(net, [
  { a: { x: 0, z: 0 }, b: { x: 500, z: 0 }, type: 'avenue' },
  { a: { x: 300, z: -150 }, b: { x: 300, z: 150 }, type: 'street' },
]);
const graph = buildGraph(net);
const node = graph.nodes.get('30:0');
console.log('groups:', JSON.stringify(node.light.groups), 'axes:', node.light.groups.map((g) => g.map((id) => {
  const e = graph.edges.get(id);
  return `${e.from}→${e.to}`;
}).join('|')));

const fleet = createFleet();
const mk = (route, s) => ({
  id: fleet.nextId++, type: 'cityCar',
  veh: { length: 4.2, accel: 2.2, brake: 3.4, maxSpeed: 12, range: 1 },
  color: '#888', route, edgeIdx: 0, edgeId: route[0], laneIdx: 0, mode: 'lane',
  s, v: 0, spawnT: 0, freeFlowTime: 30, originNode: '0:0', destNode: '30:0',
  crossNode: null, movFrom: null, movKey: null, conn: null, nextEdgeId: null,
  nextLaneIdx: 0, container: null, parkEdgeId: null, parkNode: null,
  parkUntil: 0, parkRetries: 0, fuel: 1, x: 0, z: 0, hx: 1, hz: 0,
});
const ewRoute = findRoute(graph, { maxSpeed: 12, dirtPenalty: 1 }, '0:0', '30:15').edges;
const nsRoute = findRoute(graph, { maxSpeed: 12, dirtPenalty: 1 }, '30:-15', '50:0').edges;
for (let i = 0; i < 5; i++) fleet.cars.push(mk(ewRoute, 40 - i * 8));
for (let i = 0; i < 5; i++) fleet.cars.push(mk(nsRoute, 40 - i * 8));

for (let i = 0; i < 60 * 30; i++) {
  trafficStep(fleet, graph, 1 / 30, {});
  if (i < 60 && i % 10 === 9) {
    const l = node.light;
    for (const c of fleet.cars) {
      const lead = c.mode === 'lane' ? findLeader(fleet, c, graph) : { gap: Infinity, dV: 0 };
      console.log(`t=${((i + 1) / 30).toFixed(1)} car#${c.id} ${c.mode} ${c.edgeId}${c.mode === 'conn' ? `→${c.nextEdgeId} connNull=${c.conn == null}` : ''} s=${c.s.toFixed(1)} v=${c.v.toFixed(2)} gap=${lead.gap === Infinity ? 'inf' : lead.gap.toFixed(1)} cross=${!!c.crossNode} green=${isGreen(node, c.edgeId)}`);
    }
  }
  const moving = fleet.cars.filter((c) => c.v > 0.5).length;
  if (i > 120 && moving === 0) { console.log(`ALL STOPPED at t=${(i / 30).toFixed(1)}s`); break; }
}
