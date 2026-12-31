// diag-building-pick.mjs — why doesn't the building pick open the panel?
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ogg': 'audio/ogg' };
const server = createServer((req, res) => {
  let p = req.url.split('?')[0].split('#')[0];
  if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR:', (e.stack ?? e.message).slice(0, 600)));
page.on('console', (m) => { if (m.type() === 'error') console.log('[err]', m.text().slice(0, 150)); });
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__game?.net, null, { timeout: 15000 });
await page.evaluate(() => window.__game.setTimeScale(0));
await page.click('#toolbar button[data-tool="select"]');
await page.waitForTimeout(200);

const probe = await page.evaluate(() => {
  const cars = window.__game.fleet.cars;
  const list = window.__game.buildings();
  const clearB = list.find((b) => cars.every((c) => Math.hypot(c.x - b.x, c.z - b.z) > 9));
  const b = clearB ?? list[0];
  const s = window.__game.worldToScreen(b.x, b.z);
  return { x: b.x, z: b.z, kind: b.kind, ex: b.ex, ez: b.ez, screen: s, carNear: cars.filter((c) => Math.hypot(c.x - b.x, c.z - b.z) < 15).length, total: list.length, tool: window.__game.build?.hud?.tool ?? 'n/a' };
});
console.log('probe:', JSON.stringify(probe));
await page.mouse.click(probe.screen.x, probe.screen.y);
await page.waitForTimeout(400);
const state = await page.evaluate(() => {
  const p = document.getElementById('inspector');
  return { hidden: p?.hidden ?? 'no-panel', text: (p?.textContent ?? '').slice(0, 160) };
});
console.log('after click:', JSON.stringify(state, null, 2));
await page.mouse.click(60, 60); // ground deselect — the suspected error path
await page.waitForTimeout(600);
console.log('after ground click, panel hidden:', await page.evaluate(() => document.getElementById('inspector').hidden));
await browser.close();
server.close();
