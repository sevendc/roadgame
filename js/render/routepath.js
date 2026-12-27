// Route path extraction (inspector.md I2): walk a car's REMAINING route —
// from its own arc position on its current lane, through every remaining
// edge's lane geometry, to the destination node — as a polyline of
// { x, y, z } samples for the route overlay to render.
//
// Pure JS (no three.js), Node-testable: test/inspector.test.mjs. The y of
// each sample comes from an injected sampler `yAt(x, z, tx, tz)` (the render
// side passes the road-surface sampler); tests pass a stub.

import { samplePath } from '../core/math2d.js';

export function routePts(graph, car, yAt = null) {
  if (car.mode !== 'lane' && car.mode !== 'conn') return null;
  if (!car.route || car.edgeIdx >= car.route.length) return null;

  // remaining edges from the car's current position onward
  const edges = [];
  for (let i = car.edgeIdx; i < car.route.length; i++) {
    const e = graph.edges.get(car.route[i]);
    if (!e) return null;
    edges.push(e);
  }
  if (!edges.length) return null;

  const pts = [];
  const push = (x, z, tx, tz) => pts.push({ x, z, y: yAt ? yAt(x, z, tx, tz) : 0 });

  // current lane: start at the car's own arc position (it may be on any lane)
  const first = edges[0];
  const firstLane = first.lanes[Math.min(car.laneIdx, first.lanes.length - 1)];
  const s0 = Math.max(0, Math.min(car.s, firstLane.length - 0.01));
  const r0 = samplePath(firstLane.pts, firstLane.cum, s0);
  push(r0.x, r0.z, r0.tx, r0.tz);
  for (let k = 1; k < firstLane.pts.length; k++) {
    const p = firstLane.pts[k];
    const q = firstLane.pts[k - 1];
    const d = Math.hypot(p.x - q.x, p.z - q.z) || 1;
    push(p.x, p.z, (p.x - q.x) / d, (p.z - q.z) / d);
  }

  // remaining edges: their default (rightmost) lane
  for (let i = 1; i < edges.length; i++) {
    const lane = edges[i].lanes[0];
    for (let k = 1; k < lane.pts.length; k++) {
      const p = lane.pts[k];
      const q = lane.pts[k - 1];
      const d = Math.hypot(p.x - q.x, p.z - q.z) || 1;
      push(p.x, p.z, (p.x - q.x) / d, (p.z - q.z) / d);
    }
  }
  return pts;
}
