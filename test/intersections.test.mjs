// Node test for adaptive traffic lights (doc/plan.md M2,
// js/core/intersections.js). Run: node test/intersections.test.mjs
import {
  lightEligible, planGroups, initLight, isGreen, updateLight,
  LIGHT_MIN_GREEN, LIGHT_ALL_RED,
} from '../js/core/intersections.js';
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep } from '../js/core/traffic.js';
import { findRoute } from '../js/core/pathfinding.js';
import { DAY_LENGTH, demandMultiplier } from '../js/core/daycycle.js';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
}
const mkFleet = () => { const f = createFleet(); f.simT = 10; return f; };
let theEdges = null;
const drive = (l, seconds, queueFn = null) => {
  const f = mkFleet();
  for (let i = 0; i < seconds * 30; i++) {
    f.simT = 10 + i / 30;
    if (queueFn) queueFn(f, i);
    updateLight(node, f, theEdges);
  }
  return f;
};

// --- eligibility -------------------------------------------------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'avenue' },
    { a: { x: 150, z: -150 }, b: { x: 150, z: 150 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const node = graph.nodes.get('15:0');
  check('avenue × street 4-way is lighted', !!node.light && node.light.groups.length === 2);
  check('each axis groups the two opposing arms',
    node.light.groups.every((g) => g.length === 2));
  const streetOnly = graph.nodes.get('30:0'); // avenue's far end — 1 arm, uncontrolled
  check('dead-end node gets no light', streetOnly.light === null);
}
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },
    { a: { x: 150, z: -150 }, b: { x: 150, z: 150 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  check('street × street crossing stays unlighted', graph.nodes.get('15:0').light === null);
}
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'highway' },
    { a: { x: 150, z: -150 }, b: { x: 150, z: 150 }, type: 'avenue' },
  ]);
  const graph = buildGraph(net);
  check('any highway arm refuses lights (ramp merges stay prio)',
    graph.nodes.get('15:0').light === null);
}
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 500, z: 0 }, type: 'avenue' },
    { a: { x: 300, z: 0 }, b: { x: 300, z: 150 }, type: 'street' }, // T branch off the avenue midpoint
  ]);
  const graph = buildGraph(net);
  // T junction at 30:0 — avenue through (2 arms) + street branch (1 arm), 3 out edges
  const node = graph.nodes.get('30:0');
  check('avenue T-junction is lighted with 2 axes', !!node.light && node.light.groups.length === 2);
}

// --- phase machine ------------------------------------------------------------------
// a fresh light boots into all-red, then serves a demanded axis. Demand is
// faked by pre-building lane buckets (what Phase B would produce).
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 500, z: 0 }, type: 'avenue' },
    { a: { x: 300, z: 0 }, b: { x: 300, z: 150 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  const node = graph.nodes.get('30:0');
  const l = node.light;
  theEdges = graph.edges;
  // identify the two axes: the street branch axis vs the avenue axis
  const isAvenueArm = (id) => graph.edges.get(id).type === 'avenue';
  const ew = l.groups.find((g) => g.every(isAvenueArm));
  const ns = l.groups.find((g) => g !== ew);
  check('axes: the branch is its own axis, the avenue pairs its two directions',
    !!ns && !!ew && ns.length === 1 && ew.length === 2);
  // fake lane buckets: cars waiting on one axis (what Phase B would produce)
  const nsIdx = l.groups.indexOf(ns), ewIdx = l.groups.indexOf(ew);
  const fakeDemand = (axisIdx) => {
    l.groups.forEach((eds, i) => {
      for (const eid of eds) {
        const e = theEdges.get(eid);
        for (const lane of e.lanes) {
          if (i === axisIdx) { lane._mark = f.tick; lane.cars = [{ s: lane.length - 30 }]; }
          else { lane._mark = -1; lane.cars = []; }
        }
      }
    });
  };
  const f = mkFleet();
  f.tick = 1;
  fakeDemand(nsIdx); // demand only on the N-S branch axis
  updateLight(node, f, theEdges);
  // the boot pass applies the whole startup sequence: ends=0 means the
  // all-red clearance is already spent, so the light lands straight on the
  // demanded axis
  check('boots straight onto the demanded axis (instant clearance)', !l.allRed && l.phase === nsIdx);
  check('green arms are green, the crossing axis is red',
    isGreen(node, ns[0]) && !isGreen(node, ew[0]));
  // no demand on green, demand on red → gap-out after MIN_GREEN
  f.simT = 10 + LIGHT_MIN_GREEN + 0.2;
  f.tick = 3;
  fakeDemand(ewIdx);
  l.gapT = 1.6; // the green axis has been empty longer than the gap time
  updateLight(node, f, theEdges);
  check('empty green axis gaps out to all-red', l.allRed);
  f.simT = f.simT + LIGHT_ALL_RED + 0.1;
  f.tick = 4;
  fakeDemand(ewIdx);
  updateLight(node, f, theEdges);
  check('next green serves the other axis (round-robin on demand)', !l.allRed && isGreen(node, ew[0]));
  // green holds while it has demand, up to the adaptive max
  const maxGreen = 10 + 6 * demandMultiplier(f.simT);
  f.simT = f.simT + 0.5;
  f.tick = 5;
  fakeDemand(ewIdx);
  updateLight(node, f, theEdges);
  check('green with demand does not gap out early', !l.allRed);
  f.simT = f.simT + maxGreen;
  f.tick = 6;
  fakeDemand(ewIdx);
  updateLight(node, f, theEdges);
  check('green ends at the adaptive max window', l.allRed);
}

// --- full-sim integration: both axes get served, nothing deadlocks ------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 500, z: 0 }, type: 'avenue' },
    { a: { x: 300, z: -150 }, b: { x: 300, z: 150 }, type: 'street' }, // 4-way at 30:0
  ]);
  const graph = buildGraph(net);
  const fleet = createFleet();
  const mk = (route, s) => ({
    id: fleet.nextId++, type: 'cityCar',
    veh: { length: 4.2, accel: 2.2, brake: 3.4, maxSpeed: 12, range: Infinity },
    color: '#888', route, edgeIdx: 0, edgeId: route[0], laneIdx: 0, mode: 'lane',
    s, v: 0, spawnT: 0, freeFlowTime: 30, originNode: '0:0', destNode: '30:0',
    crossNode: null, movFrom: null, movKey: null, conn: null, nextEdgeId: null,
    nextLaneIdx: 0, container: null, parkEdgeId: null, parkNode: null,
    parkUntil: 0, parkRetries: 0, fuel: 1, x: 0, z: 0, hx: 1, hz: 0,
  });
  // through routes across the lighted junction, found by the real pathfinder
  const route = (fromKey, toKey) => {
    const r = findRoute(graph, { maxSpeed: 12, dirtPenalty: 1 }, fromKey, toKey);
    return r.edges;
  };
  const ewEdge = [...graph.edges.values()].find((e) => e.from === '0:0' && e.to === '30:0');
  const nsEdge = [...graph.edges.values()].find((e) => e.from === '30:-15' && e.to === '30:0');
  const ewRoute = route('0:0', '30:15');   // west → junction → north branch
  const nsRoute = route('30:-15', '50:0'); // south → junction → avenue east
  for (let i = 0; i < 5; i++) fleet.cars.push(mk(ewRoute, 40 - i * 8));
  for (let i = 0; i < 5; i++) fleet.cars.push(mk(nsRoute, 40 - i * 8));
  check('integration setup: through routes found', ewRoute.length > 1 && nsRoute.length > 1);
  let stalled = 0, stallT = 0;
  for (let i = 0; i < 60 * 30; i++) {
    trafficStep(fleet, graph, 1 / 30, {});
    const moving = fleet.cars.filter((c) => c.v > 0.5).length;
    if (fleet.cars.length && moving < fleet.cars.length * 0.05) { stallT += 1 / 30; }
    else stallT = 0;
    if (stallT > 20) { stalled = 1; break; } // no global freeze allowed
  }
  check('both axes flow through the light (no freeze in 60 s)', !stalled);
  check('cars remain sane (no NaN)', fleet.cars.every((c) => Number.isFinite(c.s) && Number.isFinite(c.v)));
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAdaptive traffic light tests passed.');
