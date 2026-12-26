// Ad-hoc diagnostic: growth-meter bars + forced growth under gridlock.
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

const probe = () => page.evaluate(() => {
  const out = [];
  window.__game.scene.traverse((o) => {
    const c = o.material?.map?.image;
    if (o.isSprite && c && c.height === 13) {
      const d = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data;
      out.push([d[0], d[1], d[2], d[3]]);
    }
  });
  return { bars: out, sprites: (() => { let n = 0; window.__game.scene.traverse((o) => { if (o.isSprite) n++; }); return n; })() };
});
console.log('sprites/bar-probe at boot:', JSON.stringify(await probe()));
await page.evaluate(() => { for (const d of window.__game.districts.list) d.growth.meter = d.growth.need; window.__game.cityFx.updateBars(window.__game.districts); });
console.log('after meter=need:', JSON.stringify((await probe()).bars));

// forced growth + pauseT state
const g = await page.evaluate(() => {
  window.__game.econ.arrivals.set('Commercial', 999);
  return { pauseT: [...window.__game.growth.pauseT?.entries() ?? []], cells: window.__game.districts.byName.get('Commercial').cells.size };
});
console.log('growth pauseT:', JSON.stringify(g));
await page.waitForTimeout(4500);
console.log('after 4.5s:', JSON.stringify(await page.evaluate(() => ({ cells: window.__game.districts.byName.get('Commercial').cells.size, pauseT: [...window.__game.growth.pauseT.entries()] }))));
await browser.close(); server.close();
