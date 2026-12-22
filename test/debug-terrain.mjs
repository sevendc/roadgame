// Debug: probe terrain heights as seen in the browser.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8934;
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
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const probe = await page.evaluate(() => {
  const g = window.__game;
  // find the ground mesh (largest geometry in the scene) — walk via a quick global
  // we exposed only net/fleet/econ; use the waterMat trick: not available.
  // Instead: report heights at a grid via fetch of the terrain module through an
  // injected import (module URL relative works on the served origin).
  return null;
});
// simpler: import the terrain module inside the page context
const heights = await page.evaluate(async () => {
  const t = await import('/js/core/terrain.js');
  const pts = [];
  for (const [x, z] of [[0, 0], [100, 0], [-100, 0], [0, 100], [0, -100], [300, 300], [-300, -300], [235, 175], [-210, 0], [600, 600], [-600, 600]]) {
    pts.push([x, z, +t.height(x, z).toFixed(2), t.isWater(x, z)]);
  }
  return pts;
});
console.log('height probes (x, z, h, isWater):');
for (const p of heights) console.log('  ', p.join('\t'));

// ground geometry y-range from the live scene: expose via three devtools hook
const groundRange = await page.evaluate(async () => {
  const THREE = (await import('/js/three-shim.js')).default ?? null;
  return null;
});
await browser.close();
server.close();
