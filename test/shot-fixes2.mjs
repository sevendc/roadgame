// ad-hoc screenshots of the stacked known-issue fixes (not part of any suite):
// #2 district cells with buildings, #11 interstate to the map edge + tunnel,
// #13 mountain silhouettes.
// Run: node test/shot-fixes2.mjs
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
  page.on('crash', () => console.log('PAGE CRASHED'));
  browser.on('disconnected', () => console.log('BROWSER DISCONNECTED'));
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const lookAt = async (target, pos) => {
    await page.evaluate(({ target, pos }) => {
      const g = window.__game;
      g.controls.target.set(target.x, target.y ?? 0, target.z);
      g.camera.position.set(pos.x, pos.y, pos.z);
      g.controls.update?.();
    }, { target, pos });
    await page.waitForTimeout(450);
  };

  // --- #13/#11 overview: mountains + interstate reaching both edges ----------
  await lookAt({ x: 0, y: 0, z: 0 }, { x: -80, y: 680, z: 980 });
  await page.screenshot({ path: 'test/shots/fix-13-mountains-overview.png' });
  console.log('saved test/shots/fix-13-mountains-overview.png');

  // low grazing view toward the sun: sky dome gradient, sun glow/disc, clouds
  // and the mountain ring at the horizon
  await lookAt({ x: 0, y: 0, z: 0 }, { x: 0, y: 22, z: -130 });
  await page.screenshot({ path: 'test/shots/fix-sky.png' });
  console.log('saved test/shots/fix-sky.png');

  // --- #11 tunnel close-ups (north + south) ----------------------------------
  for (const [side, name] of [[-1, 'north'], [1, 'south']]) {
    const gy = await page.evaluate(async (side) => {
      const { groundHeight } = await import('./js/core/terrain.js');
      return groundHeight(260, side * 1294);
    }, side);
    await lookAt(
      { x: 260, y: gy + 5, z: side * 1294 },
      { x: 260 - 55, y: gy + 42, z: side * 1294 - side * 95 },
    );
    await page.screenshot({ path: `test/shots/fix-11-tunnel-${name}.png` });
    console.log(`saved test/shots/fix-11-tunnel-${name}.png (ground y=${gy.toFixed(1)})`);
  }

  // --- #2 grown district: every cell has buildings ---------------------------
  const grownInfo = await page.evaluate(() => {
    const g = window.__game;
    const d = g.districts.byName.get('Industrial');
    g.setTimeScale(4);
    window.__growTimer = setInterval(() => {
      for (const k of g.growth.pauseT.keys()) g.growth.pauseT.set(k, 0);
      g.econ.arrivals.set(d.name, 5000);
    }, 100);
    return { name: d.name, cells: [...d.cells] };
  });
  await page.waitForTimeout(7500);
  const after = await page.evaluate(() => {
    const g = window.__game;
    clearInterval(window.__growTimer);
    g.setTimeScale(1);
    const d = g.districts.byName.get('Industrial');
    const buildings = g.buildings();
    return {
      cells: [...d.cells],
      cellsTotal: g.districts.list.map((x) => `${x.name}:${x.cells.size}`),
      buildings: buildings.length,
    };
  });
  console.log('growth for buildings screenshot:', JSON.stringify({ grownInfo, after }));
  const center = await page.evaluate(() => {
    const d = window.__game.districts.byName.get('Industrial');
    return { x: (d.rect.minX + d.rect.maxX) / 2, z: (d.rect.minZ + d.rect.maxZ) / 2 };
  });
  await lookAt({ x: center.x, y: 8, z: center.z }, { x: center.x - 60, y: 95, z: center.z + 110 });
  await page.screenshot({ path: 'test/shots/fix-2-grown-district.png' });
  console.log('saved test/shots/fix-2-grown-district.png');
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
