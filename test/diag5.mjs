// diag5: identify which mesh causes road patches/smear/gaps by toggling
// object visibility + shadows and re-shooting the same views.
// Run: node test/diag5.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8938;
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
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (err) => console.log('[pageerror]', err.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  const setView = ([cx, cz, dist, elevDeg]) => page.evaluate(([cx, cz, dist, elevDeg]) => {
    const { camera, controls } = window.__game;
    const elev = (elevDeg * Math.PI) / 180;
    controls.target.set(cx, 0, cz);
    camera.position.set(cx, dist * Math.sin(elev), cz + dist * Math.cos(elev));
    controls.update();
  }, [cx, cz, dist, elevDeg]);

  // toggle helpers: skirts = road meshes without userData.segId; zones = the
  // translucent district patches; shadows via receiveShadow/castShadow sweep
  const toggles = {
    base: null,
    noZones: 'zones',
    noSkirts: 'skirts',
    noShadows: 'shadows',
    noBuildings: 'buildings',
  };
  const apply = (mode) => page.evaluate((mode) => {
    const { camera } = window.__game;
    const scene = camera.parent ?? null;
    // scene graph: find by traversal from any object — use renderer? Simpler:
    // walk THREE.Scene via the game's cityFx group's parent chain is fragile;
    // instead search all scenes through camera? camera isn't in the scene.
    // __game.cityFx has scene children; use its .parent
    const root = window.__game.scene; // the Scene
    const zones = [], skirts = [], buildings = [];
    root.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      if (o.material?.transparent && o.material?.opacity === 0.3) zones.push(o);
      else if (o.isMesh && !o.isInstancedMesh && o.userData.segId === undefined && o.material?.map) skirts.push(o);
      if (o.isInstancedMesh) buildings.push(o);
    });
    const set = (arr, v) => arr.forEach((o) => { o.visible = v; });
    if (mode === 'zones') set(zones, false);
    if (mode === 'skirts') set(skirts, false);
    if (mode === 'shadows') root.traverse((o) => {
      if (o.isMesh || o.isInstancedMesh) { o.receiveShadow = false; o.castShadow = false; }
    });
    if (mode === 'buildings') set(buildings, false);
    return { zones: zones.length, skirts: skirts.length, buildings: buildings.length };
  }, mode);

  for (const [name, mode] of Object.entries(toggles)) {
    if (mode) {
      // fresh page state per toggle to avoid compounding
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(2000);
      const counts = await apply(mode);
      console.log(name, JSON.stringify(counts));
    }
    await setView([-140, -80, 90, 40]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag5-corner-${name}.png` });
    await setView([-100, -120, 600, 30]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag5-far-${name}.png` });
    await setView([-100, -120, 150, 30]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test/shots/diag5-mid-${name}.png` });
    console.log('shot set', name);
  }
} finally {
  await browser.close();
  server.close();
}
