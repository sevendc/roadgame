// One-off visual check of the N8AO screen-space ambient occlusion pass:
// screenshots the default view with AO combined, AO-only, and AO disabled,
// then prints mean luminance per image so a silent failure (all-black output,
// double gamma correction) is obvious. Run: node test/diag-ao.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 8933;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, r));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  // aim close over the Housing South district: house/road contacts = real AO
  await page.evaluate(() => {
    const controls = window.__game.controls;
    controls.target.set(-100, 2, 100);
    window.__game.camera.position.set(-60, 45, 170);
    controls.update();
  });
  await page.waitForTimeout(1500);

  const shots = ['Combined', 'AO', 'No AO'];
  for (const mode of shots) {
    await page.evaluate((m) => {
      window.__game.aoPass.setDisplayMode(m);
    }, mode);
    await page.waitForTimeout(600);
    const file = `test/shots/ao-${mode.replace(' ', '-').toLowerCase()}.png`;
    await page.screenshot({ path: file });

    const png = PNG.sync.read(await readFile(join(ROOT, file)));
    let sum = 0;
    for (let i = 0; i < png.width * png.height; i++) {
      const o = i * 4;
      sum += 0.299 * png.data[o] + 0.587 * png.data[o + 1] + 0.114 * png.data[o + 2];
    }
    const mean = sum / (png.width * png.height);
    console.log(`  ${mode.padEnd(8)} mean luminance ${mean.toFixed(1)}  (${file})`);
  }

  // AO-only should be bright overall (white = unoccluded), Combined slightly
  // darker than No AO, and nothing should be near-black (silent pass failure)
  console.log('  (expect: AO clearly brighter than the other two, Combined a bit darker than No AO)');

  if (errors.length) {
    console.log('  BROWSER ERRORS:');
    for (const e of errors) console.log('    ' + e);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
}
