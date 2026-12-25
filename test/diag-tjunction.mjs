// Diag 4: build with wide camera, then straight-down close-up + pixel scan.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8942;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  try {
    const data = await readFile(normalize(join(ROOT, p)));
    res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
await page.waitForTimeout(800);

function aim(x, z, h, b) {
  return page.evaluate(([x, z, h, b]) => {
    const g = window.__game;
    g.controls.target.set(x, 0, z);
    g.camera.position.set(x, h, z + b);
    g.controls.update();
  }, [x, z, h, b]);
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

await aim(30, 130, 120, 110);
await page.click('[data-tool="avenue"]');
await drag(-30, 150, 90, 150);
await page.click('[data-tool="street"]');
await drag(30, 150, 30, 90);

// now move overhead for the close-up
await aim(30, 146, 40, 0.5);
await page.waitForTimeout(400);
const shotPath = join(ROOT, 'test', 'shots', 'diag-t-topdown.png');
await page.screenshot({ path: shotPath });

const rows = await page.evaluate(() => {
  const g = window.__game;
  const out = {};
  for (const z of [160, 156, 152, 150, 148, 146, 144, 142, 140.75, 139, 136, 132, 128, 124, 120]) {
    out[String(z)] = Math.round(g.worldToScreen(30, z).y);
  }
  return out;
});
console.log('rows for x=30:', JSON.stringify(rows));

const png = PNG.sync.read(await readFile(shotPath));
const isGrass = (r, g2, b) => g2 > r && g2 > b + 10 && g2 > 70;
const isDark = (r, g2, b) => r < 80 && g2 < 80 && b < 90;
function scan(col, label) {
  const runs = [];
  let cur = null;
  for (let y = 0; y < png.height; y++) {
    const i = (png.width * y + col) * 4;
    const c = [png.data[i], png.data[i + 1], png.data[i + 2]];
    const k = isGrass(...c) ? 'G' : isDark(...c) ? 'D' : 'o';
    if (!cur || cur.k !== k) { cur = { k, y0: y, y1: y }; runs.push(cur); } else cur.y1 = y;
  }
  console.log(`${label}:`, runs.filter((r) => r.y1 - r.y0 > 2).map((r) => `${r.k}:${r.y0}-${r.y1}`).join(' '));
}
const cols = await page.evaluate(() => {
  const g = window.__game;
  return { c25: Math.round(g.worldToScreen(25, 146).x), c30: Math.round(g.worldToScreen(30, 146).x), c35: Math.round(g.worldToScreen(35, 146).x) };
});
scan(cols.c30, 'street axis (x=30)');
scan(cols.c25, 'street west edge (x=25)');
scan(cols.c35, 'street east edge (x=35)');

await browser.close();
server.close();
