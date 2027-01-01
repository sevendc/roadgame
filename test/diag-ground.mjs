import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ogg': 'audio/ogg' };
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
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__game?.net, null, { timeout: 15000 });
await page.waitForTimeout(4000);
const probe = await page.evaluate(() => {
  const g = window.__game;
  const ground = g.scene.children.find((o) => o.isMesh && o.material?.map?.isCanvasTexture && o.geometry?.parameters?.width === 3200);
  if (!ground) return 'ground not found';
  const ctx = ground.material.map.image.getContext('2d');
  const d = ctx.getImageData(0, 0, 512, 512).data;
  // sample a grid of pixels, compute min/max per channel across the texture
  const min = [255, 255, 255], max = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4 * 97) {
    for (let ch = 0; ch < 3; ch++) {
      min[ch] = Math.min(min[ch], d[i + ch]);
      max[ch] = Math.max(max[ch], d[i + ch]);
    }
  }
  return { min, max, placeholderIs: [140, 148, 104] };
});
console.log(JSON.stringify(probe));
await browser.close();
server.close();
