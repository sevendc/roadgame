// A* pathfinding over the lane graph, with per-vehicle cost profiles.
// Pure JS. See doc/plan.md §6.2.

// Route = list of directed edge ids. Cost = travel time estimate, scaled by
// vehicle penalties (trucks hate dirt roads). freeFlowTime = ideal trip time.
// opts.avoid: Set of edge ids the route should steer around (a car stuck at a
// junction re-plans with the maneuver it cannot execute in here, so a genuinely
// different way around wins). opts.avoidPenalty: cost multiplier for those
// edges (soft avoidance — a true dead end still routes through, just priced).
// The penalty must exceed replanStuck's widest acceptance tolerance, or A*
// returns the avoided edge itself for long detours.
export function findRoute(graph, veh, fromKey, toKey, opts = {}) {
  if (fromKey === toKey) return null;
  const target = graph.nodes.get(toKey);
  if (!target) return null;

  const gScore = new Map();   // edgeId -> cost so far
  const prev = new Map();     // edgeId -> previous edgeId
  const open = [];            // simple priority queue (small graphs)

  const avoid = opts.avoid ?? null;
  const avoidPenalty = opts.avoidPenalty ?? 16;
  const h = (edge) => {
    const node = graph.nodes.get(edge.to);
    return Math.hypot(node.x - target.x, node.z - target.z) / veh.maxSpeed;
  };
  const edgeCost = (edge) => {
    const v0 = Math.min(edge.speed, veh.maxSpeed);
    // congestion pricing: jammed edges cost several times their free-flow time
    // (0 = free flow, 1 = stopped traffic). Jitter splits near-equal alternatives.
    const cong = edge.cong ?? 0;
    let c = (edge.length / v0) * (1 + cong * 4);
    if (edge.type === 'dirt') c *= veh.dirtPenalty;
    if (avoid && avoid.has(edge.id)) c *= avoidPenalty;
    c *= 0.92 + Math.random() * 0.16;
    return c;
  };

  const startNode = graph.nodes.get(fromKey);
  if (!startNode) return null;

  const relax = (id, g, fromId) => {
    if (gScore.has(id) && gScore.get(id) <= g) return;
    gScore.set(id, g);
    if (fromId) prev.set(id, fromId);
    open.push({ id, g, f: g + h(graph.edges.get(id)) });
  };

  for (const eid of startNode.out) relax(eid, edgeCost(graph.edges.get(eid)), null);

  let guard = 0;
  while (open.length && guard++ < 20000) {
    // pop lowest f
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    const cur = open.splice(bi, 1)[0];
    const edge = graph.edges.get(cur.id);
    if (edge.to === toKey) {
      // reconstruct
      const route = [];
      let e = cur.id;
      while (e) { route.unshift(e); e = prev.get(e); }
      let freeFlowTime = 0;
      for (const eid of route) {
        const ed = graph.edges.get(eid);
        freeFlowTime += ed.length / Math.min(ed.speed, veh.maxSpeed);
      }
      return { edges: route, freeFlowTime };
    }
    const node = graph.nodes.get(edge.to);
    const outIds = node.out;
    // dead-end / single-road node: allow a U-turn (same segment, other direction)
    const onlySameSeg = outIds.every((oid) => graph.edges.get(oid).segId === edge.segId);
    for (const oid of outIds) {
      const e2 = graph.edges.get(oid);
      if (e2.segId === edge.segId) {
        if (!onlySameSeg || e2.dir === edge.dir) continue; // no U-turn except at dead ends
        relax(oid, cur.g + 12 + edgeCost(e2), cur.id); // U-turn penalty
      } else {
        relax(oid, cur.g + edgeCost(e2), cur.id);
      }
    }
  }
  return null;
}
