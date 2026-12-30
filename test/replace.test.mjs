// Node tests for the Replace tool / road-type replacement (incl. locked
// district roads → one-way). Covers the pure roadgraph API, car remapping via
// repairFleet, and the build-tool pointer flow with a fake DOM.
// Run: node test/replace.test.mjs

import * as THREE from 'three';
import { createNetwork, commitPath, buildGraph, replaceSegmentType, addSegment } from '../js/core/roadgraph.js';
import { createFleet, trafficStep, spawnCar, repairFleet } from '../js/core/traffic.js';
import { findRoute } from '../js/core/pathfinding.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';
import { createMapNetwork } from '../js/data/maps/testmap.js';
import { createEconomy } from '../js/core/economy.js';
import { createBuildTools } from '../js/ui/buildtools.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- 1. replaceSegmentType: core semantics --------------------------------------
{
  const net = createNetwork();
  commitPath(net, [{ x: 0, z: 0 }, { x: 80, z: 0 }], 'street', 640);
  const seg = [...net.segments.values()][0];
  const oldId = seg.id;
  const a0 = { x: seg.pts[0].x, z: seg.pts[0].z };
  const b0 = { x: seg.pts.at(-1).x, z: seg.pts.at(-1).z };

  const same = replaceSegmentType(net, oldId, 'street');
  check('replacing with the same type is a no-op (same id, unchanged flag)',
    same?.unchanged === true && same.id === oldId && net.segments.size === 1);

  const r1 = replaceSegmentType(net, oldId, 'oneway');
  check('replace returns the new segment id and old id/type',
    r1 && r1.id !== oldId && r1.oldId === oldId && r1.oldType === 'street');
  check('old segment is gone, new one exists', !net.segments.has(oldId) && net.segments.has(r1.id));
  const ns = net.segments.get(r1.id);
  check('new segment keeps geometry and locked flag',
    ns.type === 'oneway' && ns.locked === false
    && Math.abs(ns.pts[0].x - a0.x) < 1e-9 && Math.abs(ns.pts.at(-1).x - b0.x) < 1e-9);
  const g1 = buildGraph(net);
  check('one-way graph has only dir 0 edge', g1.edges.size === 1
    && g1.edges.has(`${r1.id}#0`) && !g1.edges.has(`${r1.id}#1`));
  check('lineage recorded with no flip', net.lineage.get(oldId)?.[0]?.id === r1.id
    && net.lineage.get(oldId)?.[0]?.flip === false);

  const r2 = replaceSegmentType(net, r1.id, 'oneway', { reverse: true });
  check('reversing a one-way replaces it and flips lineage',
    r2 && r2.id !== r1.id && net.lineage.get(r1.id)?.[0]?.flip === true);
  const ns2 = net.segments.get(r2.id);
  check('reversed segment endpoints swapped',
    Math.abs(ns2.pts[0].x - b0.x) < 1e-9 && Math.abs(ns2.pts.at(-1).x - a0.x) < 1e-9);
  const g2 = buildGraph(net);
  const e2 = [...g2.edges.values()][0];
  check('reversed one-way edge runs old b → old a', e2
    && g2.nodes.get(e2.from).x === b0.x && g2.nodes.get(e2.to).x === a0.x);

  const r3 = replaceSegmentType(net, r2.id, 'avenue', { costPaid: 2000 });
  check('replacing with a wider type works and keeps paid cost',
    r3 && net.segments.get(r3.id).type === 'avenue' && net.segments.get(r3.id).costPaid === 2000);
  check('avenue graph has 2 lanes per direction', buildGraph(net).edges.size === 2
    && [...buildGraph(net).edges.values()][0].lanes.length === 2);

  check('unknown type returns null and leaves the network intact',
    replaceSegmentType(net, r3.id, 'teleporter') === null && net.segments.has(r3.id));
}

// --- 2. locked district roads are editable via replace --------------------------
{
  const net = createMapNetwork();
  const locked = [...net.segments.values()].find((s) => s.locked && s.type === 'street');
  check('test setup: found a locked district street', !!locked);
  const pts0 = locked.pts.map((p) => ({ x: p.x, z: p.z }));
  const res = replaceSegmentType(net, locked.id, 'oneway', { reverse: false });
  check('district road replaced with one-way', !!res && res.seg.type === 'oneway');
  check('district road stays locked (still not bulldozable)', res?.seg.locked === true);
  const ns = net.segments.get(res.id);
  check('district road geometry preserved',
    ns.pts.length === pts0.length
    && Math.abs(ns.pts[0].x - pts0[0].x) < 1e-9 && Math.abs(ns.pts.at(-1).x - pts0.at(-1).x) < 1e-9);
  const g = buildGraph(net);
  check('converted district road builds only its forward lane edge',
    g.edges.has(`${res.id}#0`) && !g.edges.has(`${res.id}#1`));
}

// --- 3. repairFleet remaps cars and parked cars across a replacement -------------
{
  const net = createNetwork();
  commitPath(net, [{ x: 0, z: 0 }, { x: 80, z: 0 }], 'street', 640);
  commitPath(net, [{ x: 80, z: 0 }, { x: 160, z: 0 }], 'street', 640);
  let graph = buildGraph(net);
  const seg1 = [...net.segments.values()].find((s) => s.pts.at(-1).x === 80);
  const nodes = [...graph.nodes.values()];
  const west = nodes.find((n) => n.x === 0), east = nodes.find((n) => n.x === 160);
  const route = findRoute(graph, VEHICLE_TYPES.cityCar, west.key, east.key);
  check('test setup: route across both segments', !!route && route.edges.length === 2);
  const fleet = createFleet();
  const car = spawnCar(fleet, graph, 'cityCar', route.edges, route.freeFlowTime, west.key, east.key);
  // advance the car onto the first segment (mid-lane)
  const firstEdge = graph.edges.get(route.edges[0]);
  car.s = firstEdge.lanes[0].length * 0.4;
  for (let i = 0; i < 3; i++) trafficStep(fleet, graph, 1 / 30);
  check('test setup: car is on the first street segment', car.edgeId === firstEdge.id);
  // a parked resident on the same segment (parkEdgeId uses edge ids)
  const parked = {
    id: fleet.nextId++, type: 'cityCar', veh: VEHICLE_TYPES.cityCar, color: 0,
    route: [], edgeIdx: 0, edgeId: firstEdge.id, laneIdx: 0,
    mode: 'parked', s: 0, v: 0, spawnT: 0, freeFlowTime: 0,
    originNode: west.key, destNode: west.key, crossNode: null, movFrom: null, movKey: null,
    conn: null, nextEdgeId: null, nextLaneIdx: 0, container: null,
    parkEdgeId: firstEdge.id, parkNode: west.key, parkUntil: 0, parkRetries: 0, fuel: 1,
    x: 20, z: 2.8, hx: 1, hz: 0,
  };
  fleet.cars.push(parked);
  fleet.byId.set(parked.id, parked);

  const res = replaceSegmentType(net, seg1.id, 'oneway', { reverse: false });
  graph = buildGraph(net);
  repairFleet(fleet, graph, net);
  const stillCar = fleet.byId.get(car.id);
  const stillParked = fleet.byId.get(parked.id);
  check('driving car survived the replacement', !!stillCar);
  check('driving car remapped to the new segment edge',
    stillCar?.edgeId === `${res.id}#0`);
  check('driving car route remapped to the new segment ids',
    stillCar?.route?.every((id) => id.startsWith(`${res.id}#`) || !id.startsWith(`${seg1.id}#`)));
  check('parked car survived the replacement and remapped its park edge',
    !!stillParked && stillParked.parkEdgeId === `${res.id}#0`);

  // the remapped car keeps driving and reaches its destination
  let arrived = 0;
  for (let i = 0; i < 1200 && !arrived; i++) {
    trafficStep(fleet, graph, 1 / 30, { onArrive: (c) => { if (c.id === car.id) arrived++; } });
  }
  check('remapped car completes its trip', arrived === 1);
}

// --- 4. build-tool pointer flow: hover cost → drag-to-replace ------------------
{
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
  const dispatch = (type, ev) => { for (const fn of listeners.get(type) ?? []) fn(ev); };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 800 / 600, 1, 4000);
  camera.position.set(0, 240, 320);
  camera.lookAt(0, 0, 40);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const screenOf = (x, z) => {
    const v = new THREE.Vector3(x, 0, z).project(camera);
    return { clientX: (v.x * 0.5 + 0.5) * 800, clientY: (-v.y * 0.5 + 0.5) * 600, button: 0 };
  };
  const net = createNetwork();
  commitPath(net, [{ x: -40, z: 20 }, { x: 40, z: 20 }], 'street', 640);
  const seg = [...net.segments.values()][0];
  const econ = createEconomy(5000);
  let lastCost = null;
  let changed = 0;
  const hud = {
    tool: 'replace', replaceType: 'oneway',
    toast: () => {},
    setCost: (text, over = false) => { lastCost = { text, over }; },
  };
  createBuildTools({
    scene, camera, domElement,
    getState: () => ({ net, segMeshes: new Map(), buildings: () => [], districtRects: () => [], controls: { enableZoom: true } }),
    econ, hud,
    onChange: () => { changed++; },
  });

  const mid = screenOf(0, 20);
  dispatch('pointermove', { ...mid, buttons: 0 });
  check('hovering a road shows the replacement + cost', !!lastCost?.text
    && lastCost.text.includes('City street → One-way street') && lastCost.text.includes('$0'));

  const drag = (from, to) => {
    dispatch('pointerdown', screenOf(from, 20));
    dispatch('pointermove', screenOf(to, 20));
    dispatch('pointerup', screenOf(to, 20));
  };
  drag(-30, 30); // drag left-to-right = segment a→b direction
  let ns = [...net.segments.values()][0];
  check('replace drag converts the segment to one-way',
    net.segments.size === 1 && ns.type === 'oneway' && changed === 1);
  check('one-way keeps the segment direction (no reversal)',
    ns.pts[0].x === -40 && ns.pts.at(-1).x === 40);
  check('replacement cost is simulated (street → one-way = $0)', econ.budget === 5000);

  // dragging the opposite way reverses the one-way
  drag(30, -30);
  ns = [...net.segments.values()][0];
  check('drag opposite the segment orientation reverses the one-way',
    ns.type === 'oneway' && ns.pts[0].x === 40 && ns.pts.at(-1).x === -40);

  // replacing with a more expensive type charges the difference (street vs avenue)
  hud.replaceType = 'avenue';
  drag(-30, 30);
  ns = [...net.segments.values()][0];
  check('avenue replacement costs the price difference ($20 − $5 = $15/m × 80 m = $1200)',
    ns.type === 'avenue' && econ.budget === 5000 - 1200);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll replace tests passed.');
process.exit(failures ? 1 : 0);
