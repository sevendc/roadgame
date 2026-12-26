// Ad-hoc diagnostic: audit the network after forced district growths.
//  - segment audit: any street longer than a ring span
//  - terrain audit: ribbon geometry vs the registered ground surface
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
  try { const data = await readFile(file); res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' }); res.end(data); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('pageerror:', e.message));
await page.goto(`http://localhost:${server.address().port}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

// expose a helper in-page: ground height from the terrain module
await page.evaluate(async () => {
  const { groundHeight } = await import('./js/core/terrain.js');
  window.__game.groundHeightAt = (x, z) => groundHeight(x, z);
});

const audit = () => page.evaluate(() => {
  const g = window.__game;
  const segs = [...g.net.segments.values()];
  const long = [];
  for (const s of segs) {
    const len = Math.hypot(s.pts.at(-1).x - s.pts[0].x, s.pts.at(-1).z - s.pts[0].z);
    if (len > 75) long.push({ id: s.id, len: Math.round(len), a: s.pts[0], b: s.pts.at(-1) });
  }
  // terrain burial probe: ONLY the road meshes (ribbons ride their footprint's
  // crest, so a vertex far BELOW the terrain surface = clipping)
  let buried = 0, worst = 0, worstInfo = '';
  const v = new g.THREE.Vector3();
  const meshes = [...(g.roads?.segMeshes ?? [])];
  for (const mesh of meshes) {
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) continue;
    mesh.updateWorldMatrix(true, false);
    for (let i = 0; i < pos.count; i += 3) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const gh = g.groundHeightAt(v.x, v.z);
      const d = gh - v.y; // >0 = terrain above the road = buried
      if (d > 0.15) buried++;
      if (d > worst) { worst = d; worstInfo = `${v.x.toFixed(1)},${v.z.toFixed(1)} y=${v.y.toFixed(2)} ground=${gh.toFixed(2)} burial=${d.toFixed(2)}`; }
    }
  }
  // coincident duplicates: same endpoints seen twice
  const seen = new Map();
  const dupes = [];
  for (const s of segs) {
    const k = `${s.pts[0].x},${s.pts[0].z}|${s.pts.at(-1).x},${s.pts.at(-1).z}`;
    if (seen.has(k)) dupes.push({ ids: [seen.get(k), s.id] });
    else seen.set(k, s.id);
  }
  return {
    segments: segs.length,
    meshes: meshes.length,
    buried, worst: Number(worst.toFixed(3)), worstInfo,
    long, dupes,
    cells: g.districts.list.map((d) => `${d.name.split(' ')[0]}:[${[...d.cells].join(' ')}]`),
  };
});

for (let round = 0; round < 5; round++) {
  await page.evaluate(() => {
    for (const k of window.__game.growth.pauseT.keys()) window.__game.growth.pauseT.set(k, 0);
    window.__game.econ.arrivals.clear();
    for (const d of window.__game.districts.list) d.growth.meter = d.growth.need;
    for (const n of ['Housing North', 'Housing South', 'Commercial', 'Industrial']) window.__game.econ.arrivals.set(n, 999);
  });
  await page.waitForTimeout(3500);
  const a = await audit();
  console.log(`round ${round}: segments=${a.segments} | roadMeshes=${a.meshes} | dupes=${a.dupes.length} | buried=${a.buried} worst=${a.worst} (${a.worstInfo})`);
  console.log('   cells:', a.cells.join(' | '));
  if (a.long.length) console.log('   LONG:', JSON.stringify(a.long));
  if (a.dupes.length) console.log('   DUPES:', JSON.stringify(a.dupes.slice(0, 6)));
  await page.screenshot({ path: `test/shots/audit-${round}.png` });
}
await browser.close(); server.close();
