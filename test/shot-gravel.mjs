// One-off visual check: dirt/gravel road texture on the industrial grid.
// Run: node test/shot-gravel.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8935;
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

// industrial dirt grid: overview + closer grazing angle (texture legibility test)
await aim(0, -10, 160, 130);
await shot('gravel-grid.png');
await aim(0, -25, 40, 45);
await shot('gravel-close.png');
await aim(0, -22, 16, 14);
await shot('gravel-zoom.png');
await aim(-20, -22, 8, 9);
await shot('gravel-macro.png');

// player-built dirt road: preview ghost then committed segment with rough edges
await aim(30, 60, 120, 100);
await page.click('[data-tool="dirt"]');
await drag(30, 60, 30, 120);
await shot('gravel-preview-built.png');
await page.click('[data-tool="select"]');

console.log('page errors:', errors.length ? errors : 'none');

await browser.close();
server.close();
process.exit(errors.length ? 1 : 0);
