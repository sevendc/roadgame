// One-off visual check of road paint/medians + the chain-draw flow:
// aims the camera at locked streets, the interstate, and freshly built
// player roads (drag + chained clicks), saves screenshots to test/shots/.
// Run: node test/shot-roads.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8934;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png',
};
mkdirSync(join(ROOT, 'test', 'shots'), { recursive: true });

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(1200);

function aim(x, z, height = 190, back = 150) {
  return page.evaluate(([x, z, h, b]) => {
    const g = window.__game;
    g.controls.target.set(x, 0, z);
    g.camera.position.set(x, h, z + b);
    g.controls.update();
  }, [x, z, height, back]);
}
async function shot(name) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(ROOT, 'test', 'shots', name) });
  console.log('saved', name);
}
// world → screen → mouse drag on the canvas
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

// 1. locked commercial street grid (street paint: dashes + edge lines)
await aim(110, 0, 150, 130);
await shot('roads-street-grid.png');

// 2. interstate (highway: median strip + lane dashes + edge lines)
await aim(260, -40, 170, 190);
await shot('roads-highway.png');

// 3. player avenue via drag, then chained clicks to extend it twice.
// Aim at the build area FIRST so the drag/click screen coords land near the
// center (the left-edge toolbar otherwise swallows the pointerdown).
await aim(10, 165, 150, 140);
async function toastLog(tag) {
  const t = await page.evaluate(() => document.getElementById('toast').textContent);
  if (t) console.log(`toast[${tag}]:`, t);
}
await page.click('[data-tool="avenue"]');
await drag(-30, 130, 50, 130);
await toastLog('drag');
const afterDrag = await page.evaluate(() => {
  const types = {};
  for (const s of window.__game.net.segments.values()) types[s.type] = (types[s.type] ?? 0) + 1;
  return types;
});
console.log('after drag:', JSON.stringify(afterDrag));
await click(110, 130);          // chained extension 1 (east)
await click(110, 190);          // chained extension 2 (turns north)
await toastLog('chain');
await page.click('[data-tool="select"]');
await aim(60, 165, 170, 150);
await shot('roads-avenue-chain.png');
await aim(80, 130, 55, 65);
await shot('roads-avenue-close.png');

// chain stats for the log
const info = await page.evaluate(() => {
  const net = window.__game.net;
  const types = {};
  for (const s of net.segments.values()) types[s.type] = (types[s.type] ?? 0) + 1;
  return { segments: net.segments.size, types };
});
console.log('network after build:', JSON.stringify(info));
console.log('page errors:', errors.length ? errors : 'none');

await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
