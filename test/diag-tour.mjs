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
page.on('pageerror', (e) => console.log('PAGEERROR:', e.message.slice(0, 200)));
page.on('console', (m) => { if (m.text().startsWith('[tut]')) console.log('CONSOLE:', m.text()); });
await page.goto(`http://127.0.0.1:${port}/?seed=12345`);
await page.waitForFunction(() => window.__game?.net, null, { timeout: 15000 });
await page.waitForTimeout(1000);
const early = await page.evaluate(() => ({
  hidden: document.getElementById('tutorial')?.hidden,
  text: document.querySelector('#tutorial .tut-text')?.textContent?.slice(0, 60),
  gated: window.__game.hud.tech.gated,
  tourActive: window.__game.tour?.active,
  tourChapter: window.__game.tour?.currentChapter()?.id,
}));
console.log('early:', JSON.stringify(early));
await page.waitForTimeout(2500);
const late = await page.evaluate(() => {
  window.__tourUi.render();
  return {
    hiddenAfterRerender: document.getElementById('tutorial').hidden,
    hidden: document.getElementById('tutorial')?.hidden,
    text: document.querySelector('#tutorial .tut-text')?.textContent?.slice(0, 60),
    gated: window.__game.hud.tech.gated,
    lockedCards: document.querySelectorAll('#road-cards .tool-card.locked').length,
  };
});
console.log('late:', JSON.stringify(late));
await browser.close();
server.close();
