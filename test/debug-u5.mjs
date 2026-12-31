// ad-hoc U5 screenshots: tech dialog, pause pill, toast stack
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try { res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(await readFile(file)); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

// pause pill
await page.evaluate(() => window.__game.setTimeScale(0));
await page.waitForTimeout(300);
await page.screenshot({ path: 'test/shots/u5-pause-pill.png' });
await page.evaluate(() => window.__game.setTimeScale(1));

// toast stack (3 items, mixed variants)
await page.evaluate(() => {
  const h = window.__game.hud;
  h.toast('Housing North grew — new blocks on the map', false);
  h.toast('Not enough budget', true);
  h.toast('Industrial budded — connect it to start earning trips', false);
});
await page.waitForTimeout(400);
await page.screenshot({ path: 'test/shots/u5-toast-stack.png' });

// tech dialog with a lock + focus
await page.evaluate(() => {
  const t = window.__game.hud.tech;
  t.gated = true;
  t.grantPoints(2);
  window.__game.hud.applyGating();
});
await page.evaluate(() => document.querySelector('#toolbar button[data-tool="select"]')?.click());
await page.evaluate(() => document.querySelector('#toolbar button[data-cat="road"]')?.click());
await page.waitForTimeout(200);
await page.click('#road-cards button[data-road="avenue"]');
await page.waitForSelector('#techdialog', { timeout: 3000 });
await page.waitForTimeout(300);
await page.screenshot({ path: 'test/shots/u5-tech-dialog.png' });

// properties in the shared shell
await page.keyboard.press('Escape');
await page.click('#settingsbtn');
await page.waitForSelector('#propdialog', { timeout: 3000 });
await page.waitForTimeout(300);
await page.screenshot({ path: 'test/shots/u5-properties-dialog.png' });

await browser.close();
server.closeAllConnections?.();
server.close();
console.log('U5 screenshots saved');
