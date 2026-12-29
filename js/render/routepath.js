// Route path extraction (inspector.md I2): walk a car's REMAINING route —
// from its own arc position on its current lane, through every remaining
// edge's lane geometry, to the destination node — as a polyline of
// { x, y, z } samples for the route overlay to render.
//
// Pure JS (no three.js), Node-testable: test/inspector.test.mjs. The y of
// each sample comes from an injected sampler `yAt(x, z, tx, tz, edge, cx, cz)`
// (the render side passes the road-surface sampler with the lane point and
// the road centerline); tests pass a stub.

import { samplePath } from '../core/math2d.js';
import { ROAD_TYPES, laneOffset } from '../data/roads.js';

// Sampled every 4 m along the lane: a straight road is a 2-point polyline in
// the graph, but its rendered ribbon is densified every 6 m and follows the
// terrain. Sampling only the graph vertices drew a straight 3D chord that
// dived under hills between them.
export const ROUTE_SAMPLE_STEP = 4;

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
  // lane point + tangent, plus the road centerline (lane offset removed) so
  // the renderer can evaluate the road surface exactly like the ribbon does
  const push = (x, z, tx, tz, edge, li) => {
    const def = ROAD_TYPES[edge.type];
    const off = def ? laneOffset(def, li) : 0;
    const cx = x + tz * off, cz = z - tx * off; // right normal = (-tz, tx)
    pts.push({ x, z, y: yAt ? yAt(x, z, tx, tz, edge, cx, cz) : 0 });
  };

  const appendLane = (lane, edge, li, fromS) => {
    const start = Math.max(0, Math.min(fromS, lane.length));
    if (lane.length - start < 1e-4) {
      const r = samplePath(lane.pts, lane.cum, start);
      push(r.x, r.z, r.tx, r.tz, edge, li);
      return;
    }
    for (let s = start; s < lane.length - 1e-4; s += ROUTE_SAMPLE_STEP) {
      const r = samplePath(lane.pts, lane.cum, s);
      push(r.x, r.z, r.tx, r.tz, edge, li);
    }
    const rEnd = samplePath(lane.pts, lane.cum, lane.length);
    push(rEnd.x, rEnd.z, rEnd.tx, rEnd.tz, edge, li);
  };

  // current lane: start at the car's own arc position (it may be on any lane)
  const first = edges[0];
  const firstLi = Math.min(car.laneIdx, first.lanes.length - 1);
  const firstLane = first.lanes[firstLi];
  appendLane(firstLane, first, firstLi, Math.max(0, Math.min(car.s, firstLane.length - 0.01)));

  // remaining edges: their default (rightmost) lane
  for (let i = 1; i < edges.length; i++) {
    appendLane(edges[i].lanes[0], edges[i], 0, 0);
  }
  return pts;
}
