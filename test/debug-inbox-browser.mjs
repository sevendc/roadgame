// Ad-hoc browser diagnostic: catch cars standing still INSIDE a junction box
// in the real game loop, and dump their full state to identify the mechanism.
// Builds extra streets for load, then polls window.__game for stopped cars
// within the pad of a controlled node.
// Run: node test/debug-inbox-browser.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (err) => console.error('pageerror:', err.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);

  // build extra streets to add load + junctions (player-style)
  for (const [[x1, z1], [x2, z2]] of [
    [[-60, -120], [20, -120]],   // Housing North anchor eastward
    [[20, -120], [20, -40]],     // south into the corridor, crossing it
  ]) {
    const a = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x1, z1]);
    const b = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x2, z2]);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
  }

  const seen = new Map(); // car.id -> seconds stopped inside a box
  const RUN_S = 240;
  for (let i = 0; i < RUN_S * 2; i++) {
    const stopped = await page.evaluate(() => {
      const g = window.__game;
      const graph = g.graph;
      const out = [];
      for (const c of g.fleet.cars) {
        if (c.mode === 'parked' || c.v >= 0.3) continue;
        // nearest controlled traffic-graph node within 10 m
        let nodeInfo = null;
        for (const n of graph.nodes.values()) {
          if (!n.controlled) continue;
          const d2 = (n.x - c.x) ** 2 + (n.z - c.z) ** 2;
          if (d2 < 10 * 10) {
            const slots = [...n.crossing.entries()].map(([id, mov]) => {
              const h = g.fleet.byId.get(id);
              return `#${id}:${mov}(mode=${h?.mode},v=${h?.v?.toFixed(1)})`;
            });
            nodeInfo = { key: n.key, d: +Math.sqrt(d2).toFixed(1), crossings: slots };
            break;
          }
        }
        if (!nodeInfo) continue;
        const edge = c.edgeId ? graph.edges.get(c.edgeId) : null;
        const lane = edge?.lanes[c.laneIdx];
        const nextEdge = c.nextEdgeId ? graph.edges.get(c.nextEdgeId) : null;
        // who stands on the exit lane near its start?
        let exitOcc = [];
        if (nextEdge) {
          for (const o of g.fleet.cars) {
            if (o === c) continue;
            if (o.mode === 'lane' && o.edgeId === c.nextEdgeId) exitOcc.push(`#${o.id}L${o.laneIdx}s${o.s.toFixed(0)}v${o.v.toFixed(1)}`);
            if (o.mode === 'conn' && o.nextEdgeId === c.nextEdgeId) exitOcc.push(`#${o.id}conn`);
          }
        }
        out.push({
          id: c.id, type: c.type, mode: c.mode, v: +c.v.toFixed(2),
          edgeId: c.edgeId, s: c.s?.toFixed(1), laneLen: lane ? +lane.length.toFixed(1) : null,
          distToStop: lane ? +((lane.length - (edge.stopOff ?? 3)) - c.s).toFixed(1) : null,
          movKey: c.movKey ?? '-', slot: !!c.crossNode,
          nextEdgeId: c.nextEdgeId ?? '-', nextLane: c.nextLaneIdx ?? '-',
          landS: c.conn ? +(c.s - c.conn.length).toFixed(1) : null,
          connLen: c.conn ? +c.conn.length.toFixed(1) : null,
          exitOcc: exitOcc.slice(0, 4),
          node: nodeInfo,
        });
      }
      return out;
    }).catch((e) => { console.error('eval fail', e.message); return []; });

    for (const c of stopped) {
      const t = (seen.get(c.id) ?? 0) + 0.5;
      seen.set(c.id, t);
      if (t > 2) console.log(`[in-box stop ${(i * 0.5).toFixed(0)}s] ${JSON.stringify(c)}`);
    }
    for (const id of seen.keys()) if (!stopped.find((c) => c.id === id)) seen.delete(id);
    await page.waitForTimeout(500);
  }
  console.log('polling done');
} finally {
  await browser.close();
  server.close();
}
