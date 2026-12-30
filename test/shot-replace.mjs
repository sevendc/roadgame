// Ad-hoc browser check + screenshots for the Replace tool (not part of any
// suite): hover cost preview on a locked district road, drag alongside it to
// turn it into a one-way.
// Run: node test/shot-replace.mjs  (output in gitignored test/shots/)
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
  try { const data = await readFile(file); res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' }); res.end(data); }
  catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => { console.log('PAGE ERROR:', e.message); exitCode = 1; });
  page.on('console', (m) => { if (m.type() === 'error') { console.log('CONSOLE ERROR:', m.text()); exitCode = 1; } });
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  const target = await page.evaluate(async () => {
    const g = window.__game;
    const { samplePath, pathLength } = await import('./js/core/math2d.js');
    // pick the longest locked district street
    const seg = [...g.net.segments.values()]
      .filter((s) => s.locked && s.type === 'street')
      .sort((a, b) => pathLength(b.pts) - pathLength(a.pts))[0];
    if (!seg) return null;
    const cum = [0];
    for (let i = 1; i < seg.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(seg.pts[i].x - seg.pts[i - 1].x, seg.pts[i].z - seg.pts[i - 1].z));
    const total = cum.at(-1);
    const p25 = samplePath(seg.pts, cum, total * 0.25);
    const p75 = samplePath(seg.pts, cum, total * 0.75);
    const mid = samplePath(seg.pts, cum, total * 0.5);
    return { id: seg.id, p25: { x: p25.x, z: p25.z }, p75: { x: p75.x, z: p75.z }, mid: { x: mid.x, z: mid.z }, len: total };
  });
  if (!target) throw new Error('no locked street segment found');
  console.log('target district segment:', JSON.stringify(target));

  // aim the camera at the segment midpoint
  await page.evaluate((t) => {
    const g = window.__game;
    g.controls.target.set(t.mid.x, 0, t.mid.z);
    g.camera.position.set(t.mid.x - 35, 70, t.mid.z + 80);
    g.controls.update?.();
  }, target);
  await page.waitForTimeout(400);

  await page.evaluate(() => {
    document.querySelector('#road-cards button[data-tool="oneway"]').click();
    document.querySelector('#replace-toggle').click();
  });
  await page.waitForTimeout(200);
  const ui = await page.evaluate(() => ({
    activeTool: document.getElementById('replace-toggle').classList.contains('active'),
    replacing: document.body.classList.contains('replacing'),
    barVisible: getComputedStyle(document.getElementById('tool-tray')).display,
    replaceType: document.querySelector('#road-cards button.active')?.dataset.road,
    hint: document.getElementById('hint').textContent,
  }));
  console.log('replace UI:', JSON.stringify(ui));

  const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), target.p25);
  const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), target.p75);
  await page.mouse.move(s1.x, s1.y);
  await page.waitForTimeout(300);
  const cost = await page.evaluate(() => document.getElementById('cost')?.textContent);
  console.log('hover cost chip:', JSON.stringify(cost));
  await page.screenshot({ path: 'test/shots/replace-preview.png' });

  await page.mouse.down();
  await page.mouse.move(s2.x, s2.y, { steps: 2 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(500);

  const after = await page.evaluate((id) => {
    const g = window.__game;
    const oldGone = !g.net.segments.has(id);
    const seg = [...g.net.segments.values()].find((s) => s.locked && s.type === 'oneway');
    const edges = seg ? [...g.graph.edges.values()].filter((e) => e.segId === seg.id) : [];
    return {
      oldIdStillExists: !oldGone,
      newId: seg?.id,
      type: seg?.type,
      locked: seg?.locked,
      pts0: seg?.pts[0],
      ptsLast: seg?.pts.at(-1),
      edges: edges.map((e) => ({ id: e.id, dir: e.dir, from: e.from, to: e.to })),
      budget: g.econ.budget,
      toast: document.getElementById('toast')?.textContent,
    };
  }, target.id);
  console.log('after replace:', JSON.stringify(after));
  if (!after || after.type !== 'oneway' || !after.locked) exitCode = 1;
  if (after.edges.length !== 1 || after.edges[0].dir !== 0) exitCode = 1;
  await page.screenshot({ path: 'test/shots/replace-committed.png' });
  console.log('saved test/shots/replace-preview.png + test/shots/replace-committed.png');
} catch (e) {
  console.error('SCRIPT ERROR:', e?.message ?? e);
  exitCode = 1;
} finally {
  try { await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ }
  server.closeAllConnections?.();
  server.close();
}
process.exit(exitCode);
