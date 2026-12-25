// Sweep: draw many interaction topologies against a through street in an empty
// corridor; after each draw, verify a junction node actually connects them.
// Run: node test/diag-connect-sweep.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8944;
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
  await page.waitForTimeout(60);
}
async function click(x, z) {
  const s = await page.evaluate(([x, z]) => window.__game.worldToScreen(x, z), [x, z]);
  await page.mouse.click(s.x, s.y);
  await page.waitForTimeout(60);
}
async function esc() {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(60);
}
// junction node at (x,z) (±1 m) joined by >= n segments?
async function nodeAt(x, z, n) {
  return page.evaluate(([x, z, n]) => {
    const g = window.__game;
    for (const node of g.net.nodes.values()) {
      if (Math.abs(node.x - x) < 1 && Math.abs(node.z - z) < 1) return node.segs.size >= n;
    }
    return false;
  }, [x, z, n]);
}

await aim(40, 250, 130, 90);
await page.click('[data-tool="street"]');
await drag(-20, 250, 100, 250);   // baseline through road (player street)

let failures = 0;
function check(name, ok, extra = '') {
  if (ok) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
}

// 1. perpendicular stub ends 10 m short of the centerline
await drag(0, 220, 0, 240);
check('1. perpendicular 10m stub connects', await nodeAt(0, 250, 2));

// 2. perpendicular stub ends 20 m short (2 cells)
await drag(30, 220, 30, 230);
check('2. perpendicular 20m stub connects', await nodeAt(30, 250, 2));

// 3. 45° drag pointed at the road (pointer near the road) — end quantizes to
// the grid then ray-extends onto the road's centerline
await drag(60, 220, 75, 240);
check('3. 45° drag pointed at road connects', await nodeAt(90, 250, 2));

// 4. stub from the other side
await drag(0, 280, 0, 260);
check('4. stub from north connects', await nodeAt(0, 250, 4));

// 5. chain click ending 10 m short of the road
await esc();
await click(100, 290);
await click(100, 270);
check('5. chain-click stub connects', await nodeAt(100, 250, 2));

// 6. full crossing (control — must already work)
await esc();
await drag(50, 200, 50, 300);
check('6. straight crossing splits through road', await nodeAt(50, 250, 4));

// 7. stub ends 10 m short of a LOCKED district road (industrial dirt, x=20 ends at z=30)
await aim(20, 50, 110, 70);
await drag(20, 60, 20, 40);
check('7. stub connects into locked district road', await nodeAt(20, 30, 2));

// 8. drag STARTING 10 m short of the through road, extending away
await aim(40, 250, 130, 90);
await esc();
await drag(70, 260, 70, 280);
check('8. drag start near road connects', await nodeAt(70, 250, 2));

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL CONNECT');
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
