// Ad-hoc diagnostic: the Share button (clipboard path) and the save version
// bump (old v1 saves are rejected on restore).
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
const ORIGIN = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('pageerror:', e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console[' + m.type() + ']:', m.text()); });
await page.goto(ORIGIN + '/', { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

// 1. the share button copies a decodable state link
await page.evaluate(() => window.__game.saveGame());
await page.click('#sharebtn');
await page.waitForTimeout(400);
const probe = await page.evaluate(() => ({
  modal: !!document.getElementById('sharemodal'),
  taLen: document.querySelector('#sharemodal textarea')?.value.length ?? 0,
  clipboardAPI: !!navigator.clipboard,
  toast: document.getElementById('toast')?.textContent ?? '',
}));
console.log('after click:', JSON.stringify(probe));
let clip = '';
if (probe.taLen > 0) {
  // fallback dialog path: click its Copy button, then read the clipboard
  await page.click('#sharemodal button:not(.muted)');
  await page.waitForTimeout(200);
}
try { clip = await page.evaluate(() => navigator.clipboard.readText()); } catch (e) { console.log('clipboard read failed:', e.message.split('\n')[0]); }
console.log('clipboard len:', clip.length, clip ? clip.slice(0, 50) : '(empty)');
if (clip) {
  const decoded = await page.evaluate(async (h) => {
    const { decodeSave } = await import('./js/core/savegame.js');
    const s = await decodeSave(h.split('#')[1]);
    return { v: s.v, segments: s.segments.length, cars: s.cars.length, seed: s.seed };
  }, clip);
  console.log('decoded shared state:', JSON.stringify(decoded));
  console.log('SHARE OK:', clip.includes('#s=') && decoded.v === 2 && decoded.segments > 0 ? 'yes' : 'NO');
}

// 2. old-version saves are rejected by applyGame (a v1 entry would also be
//    overwritten by the beforeunload autosave on reload, so assert directly)
const v1Rejected = await page.evaluate(async () => {
  const { applyGame } = await import('./js/core/savegame.js');
  return applyGame({ v: 1, segments: [], cars: [] }, { districts: window.__game.districts, net: window.__game.net, graph: window.__game.graph, econ: window.__game.econ, fleet: window.__game.fleet, dem: window.__game.dem });
});
console.log('v1 save rejected by applyGame:', v1Rejected === false ? 'yes' : 'NO');

// 3. a v2 save restores
await page.evaluate(() => window.__game.saveGame());
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
const r2 = await page.evaluate(() => ({ restored: window.__game.restored, segs: window.__game.net.segments.size }));
console.log('v2 save restored:', r2.restored === true && r2.segs > 30 ? `yes (segs=${r2.segs})` : 'NO');
await browser.close(); server.close();
