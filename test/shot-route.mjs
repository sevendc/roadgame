// ad-hoc screenshot (not part of any suite): the selected car's route overlay
// on a long straight road over undulating terrain.
// Run: node test/shot-route.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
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

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (msg) => { if (msg.type() === 'error') console.log('CONSOLE ERROR:', msg.text()); });
  page.on('pageerror', (err) => console.log('PAGE ERROR:', err.message));
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const plan = await page.evaluate(async () => {
    const g = window.__game;
    const { validateSegment } = await import('./js/core/roadgraph.js');
    const { validateAll } = await import('./js/ui/buildtools.js');
    for (const d of g.districts.list) {
      for (const key of g.net.anchors.get(d.name) ?? []) {
        const n = g.graph.nodes.get(key);
        const a = { x: n.x, z: n.z };
        for (const len of [160, 120, 80]) {
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const b = { x: a.x + dx * len, z: a.z + dz * len };
            if (!validateSegment(g.net, a, b, 'street').ok) continue;
            const pts = [];
            for (let s = 0; s <= len; s += 10) pts.push({ x: a.x + dx * s, z: a.z + dz * s });
            if (validateAll(g.net, pts, 'street', g.buildings(), g.districts.rects()).ok) {
              return {
                a, b, len,
                mid: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 },
                dir: { x: dx, z: dz },
              };
            }
          }
        }
      }
    }
    return null;
  });
  if (!plan) throw new Error('no valid build plan found');

  // build the road with the default camera (the valid plan was computed for it)
  const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan.a);
  const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan.b);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  await page.mouse.move(s2.x, s2.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__game.build.cancel());

  // now aim the camera at the middle of the new road, low enough to see terrain follow
  const px = -plan.dir.z, pz = plan.dir.x;
  await page.evaluate(({ plan, px, pz }) => {
    const g = window.__game;
    g.controls.target.set(plan.mid.x, 2, plan.mid.z);
    g.camera.position.set(plan.mid.x + px * 55 - plan.dir.x * 25, 34, plan.mid.z + pz * 55 - plan.dir.z * 25);
    g.controls.update?.();
  }, { plan, px, pz });
  await page.waitForTimeout(350);

  // spawn a car on the freshly built edge and select it via the inspector
  const spawned = await page.evaluate(async (plan) => {
    const g = window.__game;
    const { spawnCar } = await import('./js/core/traffic.js');
    const unlocked = [...g.net.segments.values()].filter((s) => !s.locked).sort((a, b) => b.id - a.id);
    const seg = unlocked[0];
    if (!seg) return { error: 'no unlocked segment', unlocked: 0 };
    const edge = [...g.graph.edges.values()].find((e) => e.segId === seg.id && e.dir === 0)
      ?? [...g.graph.edges.values()].find((e) => e.segId === seg.id);
    if (!edge) return { error: 'no edge', segId: seg.id };
    // clear cars sitting on the entry of the new edge so spawnCar isn't blocked
    g.fleet.cars = g.fleet.cars.filter((c) => !(c.mode === 'lane' && c.edgeId === edge.id && c.s < 20));
    g.fleet.byId = new Map(g.fleet.cars.map((c) => [c.id, c]));
    const car = spawnCar(g.fleet, g.graph, 'cityCar', [edge.id], 10, edge.from, edge.to);
    if (!car) return { error: 'spawnCar null', edge: edge.id };
    car.s = edge.length * 0.25;
    const r = edge.lanes[car.laneIdx];
    const { samplePath } = await import('./js/core/math2d.js');
    const p = samplePath(r.pts, r.cum, car.s);
    car.x = p.x; car.z = p.z; car.hx = p.tx; car.hz = p.tz;
    return { id: car.id, x: car.x, z: car.z, edgeId: edge.id, type: edge.type, from: edge.from, to: edge.to, len: edge.length };
  }, plan);
  console.log('spawned car:', JSON.stringify(spawned));
  if (!spawned || spawned.error) throw new Error('could not spawn car on new edge');
  // freeze, then select the car through the real inspector pick
  const scr = await page.evaluate((id) => {
    const g = window.__game;
    g.setTimeScale(0);
    const c = g.fleet.byId.get(id);
    return window.__game.worldToScreen(c.x, c.z);
  }, spawned.id);
  await page.evaluate((p) => window.__game.inspector.pickAt({ clientX: p.x, clientY: p.y }), scr);
  await page.waitForTimeout(600); // overlay tick (4 Hz)
  const sel = await page.evaluate(() => {
    const g = window.__game;
    const s = g.inspector.selection;
    const c = s?.kind === 'car' ? g.fleet.byId.get(s.id) : null;
    return { sel: s?.kind ?? null, id: s?.id ?? null, mode: c?.mode ?? null, routeLen: c?.route?.length ?? 0 };
  });
  console.log('inspector selection:', JSON.stringify(sel));
  if (sel.sel !== 'car') exitCode = 1;
  await page.screenshot({ path: 'test/shots/fix-route-terrain.png' });
  console.log('saved test/shots/fix-route-terrain.png');
} catch (e) {
  console.error('SCRIPT ERROR:', e?.message ?? e);
  exitCode = 1;
} finally {
  try {
    await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);
  } catch { /* ignore */ }
  server.closeAllConnections?.();
  server.close();
}
process.exit(exitCode);
