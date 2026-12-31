// Node test for the congestion heatmap layer's pure parts (js/render/congestion.js).
// Run: node test/congestion.test.mjs
import { createNetwork, buildFromLines, buildGraph } from '../js/core/roadgraph.js';
import { congColor, slicePath, congestionStrips } from '../js/render/congestion.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- color ramp ----------------------------------------------------------------
{
  const g = congColor(0), a = congColor(0.5), r = congColor(1);
  check('free flow is green', g[1] > 0.7 && g[0] < 0.4);
  check('half-jammed is amber', a[0] > 0.9 && a[1] > 0.6 && a[2] < 0.3);
  check('gridlock is red', r[0] > 0.8 && r[1] < 0.3);
  check('ramp gets hotter monotonically (R − G grows)',
    [0.2, 0.6, 0.9].map((c) => { const [r, g] = congColor(c); return r - g; })
      .every((v, i, arr) => i === 0 || v > arr[i - 1]));
  check('out-of-range values clamp', JSON.stringify(congColor(-1)) === JSON.stringify(congColor(0))
    && JSON.stringify(congColor(2)) === JSON.stringify(congColor(1)));
}

// --- slicePath ------------------------------------------------------------------
{
  const pts = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 20, z: 0 }];
  const cum = [0, 10, 20];
  const mid = slicePath(pts, cum, 3, 17);
  check('slice interpolates the exact start', Math.abs(mid[0].x - 3) < 1e-9 && Math.abs(mid[0].z) < 1e-9);
  check('slice interpolates the exact end', Math.abs(mid[mid.length - 1].x - 17) < 1e-9);
  check('slice keeps interior points', mid.some((p) => Math.abs(p.x - 10) < 1e-9));
  check('empty slice for a degenerate range', slicePath(pts, cum, 5, 5).length === 0);
  check('full slice keeps the shape', slicePath(pts, cum, 0, 20).length === 3);
}

// --- strips over a real graph ----------------------------------------------------
{
  const net = createNetwork();
  buildFromLines(net, [
    { a: { x: 0, z: 0 }, b: { x: 300, z: 0 }, type: 'street' },
    { a: { x: 0, z: 0 }, b: { x: 0, z: 300 }, type: 'street' },
  ]);
  const graph = buildGraph(net);
  for (const e of graph.edges.values()) e.cong = 0.5;
  const strips = congestionStrips(graph);
  // 2 segments × 2 directions
  check('one strip per edge direction', strips.length === 4);
  check('strips carry their edge id', strips.every((s) => graph.edges.has(s.edgeId)));
  check('strips carry the live cong', strips.every((s) => s.cong === 0.5));
  check('strips are trimmed inside the junction pads', strips.every((s) => {
    const len = Math.hypot(s.pts[s.pts.length - 1].x - s.pts[0].x, s.pts[s.pts.length - 1].z - s.pts[0].z);
    return len > 5 && len < 300; // shorter than the full edge, longer than the box
  }));
  check('strips ride lane 0 (offset from the centerline)', strips.every((s) =>
    s.pts.every((p) => Math.abs(p.z) > 0.1 || Math.abs(p.x) > 0.1)));
  // a jammed edge reads hot
  for (const e of graph.edges.values()) e.cong = 1;
  check('cong feeds the strip values', congestionStrips(graph)[0].cong === 1);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nCongestion layer tests passed.');
