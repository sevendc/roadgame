// One-off visual check of junction rendering: builds T junctions (perpendicular,
// width-mismatched), an avenue corner, and a 45° oblique crossing with real
// mouse events, saves close-up screenshots to test/shots/.
// Run: node test/shot-junctions.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8938;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
mkdirSync(join(ROOT, 'test', 'shots'), { recursive: true });

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(1000);

function aim(x, z, height = 80, back = 90) {
  return page.evaluate(([x, z, h, b]) => {
    const g = window.__game;
    g.controls.target.set(x, 0, z);
    g.camera.position.set(x, h, z + b);
    g.controls.update();
  }, [x, z, height, back]);
}
async function shot(name) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(ROOT, 'test', 'shots', name) });
  console.log('saved', name);
}
async function drag(x1, z1, x2, z2) {
  const s1 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x1, z1]);
  const s2 = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x2, z2]);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  await page.mouse.move((s1.x + s2.x) / 2, (s1.y + s2.y) / 2);
  await page.mouse.move(s2.x, s2.y);
  await page.mouse.up();
}
async function click(x, z) {
  const s = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x, z]);
  await page.mouse.click(s.x, s.y);
}

// empty corridor between districts; aim first so clicks land center-screen
await aim(10, 165, 150, 140);

// 1. player avenue through-road (drag), then street T-arms into it
await page.click('[data-tool="avenue"]');
await drag(-30, 150, 90, 150);
await page.click('[data-tool="street"]');
await drag(30, 150, 30, 90);   // perpendicular street T into the avenue
await drag(70, 150, 70, 105);  // second T arm

// 2. avenue corner (drag two chained segments, different width at corner)
await page.click('[data-tool="avenue"]');
await click(-10, 210);
await click(50, 210);
await click(50, 150);

// 3. 45° oblique street crossing an avenue
await page.click('[data-tool="street"]');
await drag(-20, 185, 40, 245); // diagonal (45°) street crossing the avenue corner region
await page.click('[data-tool="select"]');

await aim(30, 175, 90, 110);
await shot('junctions-overview.png');
await aim(30, 148, 42, 2);
await shot('junctions-topdown.png');
await aim(50, 130, 45, 55);
await shot('junctions-t-close.png');
await aim(20, 200, 45, 55);
await shot('junctions-corner-close.png');
await aim(-5, 225, 45, 55);
await shot('junctions-oblique-close.png');

console.log('page errors:', errors.length ? errors : 'none');
await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
