// ad-hoc U6 screenshots: layers popover + congestion heatmap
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

// wait for real traffic, then jam an edge so the heat reads
await page.waitForTimeout(6000);
await page.evaluate(() => {
  const g = window.__game;
  g.layers.set('congestion', true);
  // force visible heat on a few edges near the center (visual check only)
  let i = 0;
  for (const e of g.graph.edges.values()) {
    if (/^(0|-1|-2|-3)/.test(e.from) && i++ % 3 === 0) e.cong = 0.4 + 0.6 * Math.random();
  }
  g.congLayer.refresh(g.graph);
});
await page.waitForTimeout(500);
await page.screenshot({ path: 'test/shots/u6-congestion.png' });
console.log('saved test/shots/u6-congestion.png');

// popover open (over the congestion view)
await page.click('#layersbtn');
await page.waitForTimeout(300);
await page.screenshot({ path: 'test/shots/u6-layers-popover.png' });
console.log('saved test/shots/u6-layers-popover.png');

// help dialog
await page.keyboard.press('Escape');
await page.click('#helpbtn');
await page.waitForSelector('#helpdialog', { timeout: 3000 });
await page.waitForTimeout(300);
await page.screenshot({ path: 'test/shots/u6-help.png' });
console.log('saved test/shots/u6-help.png');

await browser.close();
server.closeAllConnections?.();
server.close();
