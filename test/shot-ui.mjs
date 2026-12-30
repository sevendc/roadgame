// ad-hoc UI-overhaul screenshots (not part of any suite; doc/ui-overhaul.md).
// Captures desktop road tray, replace mode, car inspector, and mobile layout.
// Run: node test/shot-ui.mjs  (output in gitignored test/shots/)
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
  page.setDefaultTimeout(60000);
  page.on('console', (m) => { if (m.type() === 'error') { console.log('CONSOLE ERROR:', m.text()); exitCode = 1; } });
  page.on('pageerror', (e) => { console.log('PAGE ERROR:', e.message); exitCode = 1; });
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  const click = (sel) => page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`missing ${sel}`);
    el.click();
  }, sel);

  // make the default road tray show the Avenue selection (nice showcase)
  await click('#road-cards button[data-tool="avenue"]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test/shots/ui-desktop-roads.png' });
  console.log('saved test/shots/ui-desktop-roads.png');

  // Replace mode with the shared road cards (target One-way)
  await click('#road-cards button[data-tool="oneway"]');
  await click('#replace-toggle');
  await page.waitForTimeout(300);
  const tray = await page.evaluate(() => ({
    title: document.getElementById('tray-title')?.textContent,
    selectedCard: document.querySelector('#road-cards button.active')?.dataset.road,
  }));
  console.log('replace tray:', JSON.stringify(tray));
  if (tray.title !== 'Replace with' || tray.selectedCard !== 'oneway') exitCode = 1;
  await page.screenshot({ path: 'test/shots/ui-desktop-replace.png' });
  console.log('saved test/shots/ui-desktop-replace.png');

  // Select tool + car inspector (pick through the real inspector pickAt)
  await click('#toolbar button[data-tool="select"]');
  await page.evaluate(() => window.__game.setTimeScale(0));
  await page.waitForTimeout(300);
  const picked = await page.evaluate(() => {
    const g = window.__game;
    const c = g.fleet.cars.find((x) => x.mode === 'lane');
    if (!c) return null;
    const scr = g.worldToScreen(c.x, c.z);
    g.inspector.pickAt({ clientX: scr.x, clientY: scr.y });
    return { sel: g.inspector.selection?.kind ?? null, id: c.id };
  });
  console.log('inspector pick:', JSON.stringify(picked));
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'test/shots/ui-desktop-inspector.png', timeout: 60000 });
  console.log('saved test/shots/ui-desktop-inspector.png');
  await page.close();

  // mobile portrait layout
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mobile.setDefaultTimeout(60000);
  mobile.on('pageerror', (e) => { console.log('MOBILE PAGE ERROR:', e.message); exitCode = 1; });
  await mobile.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await mobile.waitForTimeout(3000);
  await mobile.screenshot({ path: 'test/shots/ui-mobile-roads.png', timeout: 60000 });
  console.log('saved test/shots/ui-mobile-roads.png');
} catch (e) {
  console.error('SCRIPT ERROR:', e?.message ?? e);
  exitCode = 1;
} finally {
  try { await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ }
  server.closeAllConnections?.();
  server.close();
}
process.exit(exitCode);
