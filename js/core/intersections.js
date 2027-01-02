// intersections.js — adaptive traffic lights (doc/plan.md M2, §6.4:
// "arterial crosses anything → traffic lights with adaptive cycle timers").
//
// A controlled junction gets lights when it has at least one AVENUE arm and
// no HIGHWAY arm: avenue crossings are where signals belong, while highway
// junctions keep the never-yield priority rules (ramp merges must stay prio
// and the interstate must not stop for side streets). Street×street
// crossings stay on the conflict-grant rules ("low traffic × low traffic").
//
// The light gates the GRANT, it does not replace the conflict machinery:
// while an arm is green its cars still claim slots via canJoin (permissive
// lefts yield to opposing through movements), exitSpaceOk stays mandatory,
// and all slot-safeguard releases keep running. All the light adds is
// scheduling: the arms are grouped into near-collinear AXES (opposing
// directions share a phase), the controller rotates green windows between
// axes with demand-driven gap-out/extension, and an all-red clearance
// interval separates phases so the box drains before conflicting greens.
//
// State lives on the graph node (`node.light`) and is re-derived on every
// buildGraph — grants re-request after rebuilds, so nothing else needs to
// survive. Pure JS, Node-testable.
import { demandMultiplier } from './daycycle.js';

export const LIGHT_MIN_GREEN = 3;   // s — no thrashing between axes
export const LIGHT_ALL_RED = 1.2;   // s — clearance between phases
export const LIGHT_GAP_T = 1.5;     // s — green axis empty this long → gap out
const LIGHT_QUEUE_DEPTH = 50;       // m — approaching cars counted as demand

// does this junction get lights? (controlled, 3+ approach arms, an avenue
// arm, no highway arm)
export function lightEligible(node, edges) {
  if (!node.controlled || node.out.length < 3) return false;
  const arms = inArms(node, edges);
  if (arms.length < 3) return false;
  let arterial = false;
  for (const e of arms) {
    if (e.type === 'highway') return false;
    if (e.type === 'avenue') arterial = true;
  }
  return arterial;
}

// the junction's APPROACH arms: edges whose TO is this node (the grant gate
// checks the car's current edge — an in-edge — so the plan must be in-edges)
export function inArms(node, edges) {
  const arms = [];
  for (const e of edges.values()) {
    if (e.to === node.key) arms.push(e);
  }
  return arms;
}

// group the junction's approach arms into near-collinear AXES — opposing
// directions share a green phase (permissive lefts still conflict-check)
export function planGroups(node, edges) {
  const arms = [];
  for (const e of inArms(node, edges)) {
    const lane = e.lanes[0];
    if (!lane || lane.pts.length < 2) continue;
    const pts = lane.pts;
    const p2 = pts[pts.length - 1], p1 = pts[pts.length - 2];
    const dx = p2.x - p1.x, dz = p2.z - p1.z;
    const l = Math.hypot(dx, dz) || 1;
    arms.push({ id: e.id, dx: dx / l, dz: dz / l });
  }
  const axes = [];
  for (const arm of arms) {
    let g = axes.find((a) => Math.abs(arm.dx * a.x + arm.dz * a.z) > 0.9);
    if (!g) { g = { x: arm.dx, z: arm.dz, edges: [] }; axes.push(g); }
    g.edges.push(arm.id);
  }
  return axes.map((a) => a.edges);
}

// qualify + initialize the light state on a graph node (called from
// buildGraph for every controlled node, and re-run on every rebuild)
export function initLight(node, edges) {
  if (!lightEligible(node, edges)) { node.light = null; return; }
  const groups = planGroups(node, edges);
  node.light = {
    groups,           // axis → in-edge ids that share a green
    phase: 0,         // green axis index
    allRed: true,     // boot into clearance → picks a demanded axis after
    ends: 0,          // simT when the current interval ends
    started: 0,       // simT when the current green began
    queues: groups.map(() => 0), // per-axis approaching-car demand
    gapT: 0,          // how long the green axis has been empty
  };
}

// is this in-edge's arm allowed to claim a slot right now?
// Unlighted junctions (node.light == null) are always "green" — legacy rules.
export function isGreen(node, edgeId) {
  const l = node.light;
  if (!l) return true;
  if (l.allRed) return false;
  return (l.groups[l.phase] ?? []).includes(edgeId);
}

// per-axis demand: cars on the axis's in-edges within QUEUE_DEPTH of the
// stop line (queued + approaching platoons), read from the live lane buckets
function measureQueues(l, fleet, edges) {
  l.queues = l.groups.map((edgeIds) => {
    let n = 0;
    for (const eid of edgeIds) {
      const e = edges.get(eid);
      if (!e) continue;
      for (const lane of e.lanes) {
        if (lane._mark !== fleet.tick) continue; // stale bucket = empty
        for (const c of lane.cars) {
          if (c.s > lane.length - LIGHT_QUEUE_DEPTH) n++;
        }
      }
    }
    return n;
  });
}

// advance the phase state machine (called on a ~0.25 s accumulator pass)
export function updateLight(node, fleet, edges) {
  const l = node.light;
  if (!l) return;
  measureQueues(l, fleet, edges);
  const simT = fleet.simT;
  // adaptive cycle timers (§6.4): rush hour stretches the green window
  const maxGreen = 10 + 6 * demandMultiplier(simT);

  if (l.allRed) {
    if (simT >= l.ends) {
      // next green: the next axis WITH demand, else round-robin
      const n = l.groups.length;
      let p = l.phase;
      for (let k = 1; k <= n; k++) {
        const cand = (l.phase + k) % n;
        if (l.queues[cand] > 0 || k === n) { p = cand; break; }
      }
      l.phase = p;
      l.allRed = false;
      l.started = simT;
      l.ends = simT + maxGreen;
      l.gapT = 0;
    }
    return;
  }

  const elapsed = simT - l.started;
  const greenQ = l.queues[l.phase] ?? 0;
  const redQ = l.queues.reduce((a, q, i) => (i === l.phase ? a : a + q), 0);
  l.gapT = greenQ === 0 ? l.gapT : 0;
  if (elapsed >= maxGreen
      || (elapsed >= LIGHT_MIN_GREEN && l.gapT >= LIGHT_GAP_T && (redQ > 0 || greenQ === 0))) {
    l.allRed = true;
    l.ends = simT + LIGHT_ALL_RED;
  }
}
