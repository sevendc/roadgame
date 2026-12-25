// Ad-hoc (not part of any suite): verifies the touch + trackpad control scheme
// from doc/plan.md §6 in a real browser:
//   - phone emulation (hasTouch): tap-chain, pinch zoom while chaining (no
//     accidental anchors), one-finger drag build, Undo/Done buttons, select-mode orbit
//   - desktop emulation: Shift+left-drag pans (trackpad pan), draws nothing
// Run: node test/debug-touch.mjs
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
  if (!file.startsWith(normalize(ROOT))) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name} ${detail}`); failed++; }
}

const browser = await chromium.launch();
const errors = [];

try {
  // ---------- phone ----------
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const cdp = await page.context().newCDPSession(page);

  const segs = () => page.evaluate(() => window.__game.net.segments.size);
  // screen coords must be recomputed after any camera move (pinch/pan zooms)
  const screenOf = (x, z) => page.evaluate((p) => window.__game.worldToScreen(p[0], p[1]), [x, z]);

  // event trace for debugging touch flow (set TOUCH_TRACE=1 to enable)
  if (process.env.TOUCH_TRACE) {
    page.on('console', (m) => { if (m.type() === 'info') console.log('    [ev]', m.text()); });
    await page.evaluate(() => {
      const c = document.querySelector('#app canvas');
      for (const t of ['pointerdown', 'pointerup', 'pointercancel']) {
        c.addEventListener(t, (e) => console.info(`${t} id=${e.pointerId} type=${e.pointerType} btn=${e.button} ${e.clientX | 0},${e.clientY | 0}`));
      }
    });
  }

  check('touch hint text shown', await page.evaluate(() => document.getElementById('hint').textContent.includes('Pinch')));
  check('buildbar visible in build mode', await page.evaluate(() => getComputedStyle(document.getElementById('buildbar')).display !== 'none'));
  check('build mode: one-finger touch handed to build tools', await page.evaluate(() => window.__game.controls.touches.ONE === null));

  const chainState = () => page.evaluate(() => {
    const d = window.__game.build?.debug;
    return d ? { chain: d.chain, dragging: d.dragging, pending: d.pending } : null;
  });
  const toast = () => page.evaluate(() => document.getElementById('toast').textContent);

  // empty area near the Housing South anchor (same geometry the browser test builds)
  const a = await screenOf(-60, 120);

  // tap 1: chain anchor — nothing committed
  await page.touchscreen.tap(a.x, a.y);
  await page.waitForTimeout(150);
  const segsAfterTap1 = await segs();
  check('tap 1 starts a chain', !!(await chainState())?.chain, JSON.stringify(await chainState()));
  const distBefore = await page.evaluate(() => window.__game.camera.position.distanceTo(window.__game.controls.target));

  // pinch while chain pending: camera zooms, no anchor commits
  const pinch = async (spreadFrom, spreadTo) => {
    const cx = 195, cy = 420;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: cx - spreadFrom / 2, y: cy, id: 0 }, { x: cx + spreadFrom / 2, y: cy, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
      { x: cx - spreadTo / 2, y: cy, id: 0 }, { x: cx + spreadTo / 2, y: cy, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await pinch(60, 108);
  await page.waitForTimeout(250);
  const distAfter = await page.evaluate(() => window.__game.camera.position.distanceTo(window.__game.controls.target));
  check('pinch zooms while chain pending', Math.abs(distAfter - distBefore) > 1, `${distBefore.toFixed(1)} → ${distAfter.toFixed(1)}`);
  check('pinch commits no accidental anchor/segment', (await segs()) === segsAfterTap1);
  check('pinch preserves the pending chain', !!(await chainState())?.chain, JSON.stringify(await chainState()));

  // restore a known camera pose (the pinch view may put later targets behind
  // the camera; the other debug/shot scripts drive controls the same way)
  await page.evaluate(() => {
    const g = window.__game;
    g.controls.target.set(-20, 0, 120);
    g.camera.position.set(-120, 300, 320);
    g.controls.update();
  });
  await page.waitForTimeout(150);

  // tap 2: commits the chained segment, re-anchors
  const b = await screenOf(20, 120);
  const budget0 = await page.evaluate(() => window.__game.econ.budget);
  await page.touchscreen.tap(b.x, b.y);
  await page.waitForTimeout(150);
  let budget1, budget2;
  {
    const st = await chainState();
    budget1 = await page.evaluate(() => window.__game.econ.budget);
    check('tap-tap chain commits a segment', budget1 < budget0 && st.chain.stack.length === 1,
      `budget ${budget0}→${budget1} state=${JSON.stringify(st)} toast="${await toast()}"`);
  }

  // tap 3: another chained segment, 40 m from wherever the chain now sits
  const anchor2 = (await chainState()).chain.anchor;
  const c = await screenOf(anchor2.x, anchor2.z + 40);
  budget1 = await page.evaluate(() => window.__game.econ.budget);
  await page.touchscreen.tap(c.x, c.y);
  await page.waitForTimeout(150);
  {
    const st = await chainState();
    budget2 = await page.evaluate(() => window.__game.econ.budget);
    check('third tap commits chained segment', budget2 < budget1 && st.chain.stack.length === 2,
      `budget ${budget1}→${budget2} state=${JSON.stringify(st)} toast="${await toast()}"`);
  }

  // one-finger drag from the new anchor: draws a fresh segment, camera must not move
  const anchor3 = (await chainState()).chain.anchor;
  const camBefore = await page.evaluate(() => window.__game.camera.position.toArray().map((v) => v.toFixed(2)).join(','));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y, id: 0 }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x + i * 12, y: c.y, id: 0 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(250);
  {
    const st = await chainState();
    const budget3 = await page.evaluate(() => window.__game.econ.budget);
    check('one-finger drag commits a segment', budget3 < budget2 && st.chain.stack.length === 2 && st.chain.anchor.x !== anchor3.x,
      `budget ${budget2}→${budget3} anchor ${anchor3.x},${anchor3.z}→${st.chain.anchor.x},${st.chain.anchor.z} toast="${await toast()}"`);
  }
  const camAfter = await page.evaluate(() => window.__game.camera.position.toArray().map((v) => v.toFixed(2)).join(','));
  check('camera did not move during touch draw', camBefore === camAfter, `${camBefore} → ${camAfter}`);

  // Undo button removes the last CHAINED (click) segment with refund
  const budgetBeforeUndo = await page.evaluate(() => window.__game.econ.budget);
  await page.evaluate(() => document.querySelector('#buildbar button').click());
  await page.waitForTimeout(150);
  {
    const st = await chainState();
    const budget4 = await page.evaluate(() => window.__game.econ.budget);
    check('HUD Undo removes last chained segment', budget4 > budgetBeforeUndo && st.chain.stack.length === 1,
      `budget ${budgetBeforeUndo}→${budget4} state=${JSON.stringify(st)}`);
  }
  const budgetAfterUndo = await page.evaluate(() => window.__game.econ.budget);

  // Done button ends the chain: the next tap starts a FRESH anchor, commits nothing
  await page.evaluate(() => document.querySelectorAll('#buildbar button')[1].click());
  await page.waitForTimeout(150);
  check('Done ends the chain', !((await chainState())?.chain), JSON.stringify(await chainState()));
  const a2 = await screenOf(20, 40);
  await page.touchscreen.tap(a2.x, a2.y);
  await page.waitForTimeout(150);
  {
    const st = await chainState();
    const budget5 = await page.evaluate(() => window.__game.econ.budget);
    check('Done ends chain (next tap = fresh anchor only)', budget5 >= budgetAfterUndo - 100 && !!st.chain && st.chain.stack.length === 0,
      `budget ${budgetAfterUndo}→${budget5} state=${JSON.stringify(st)} toast="${await toast()}"`);
  }

  // select tool: one-finger drag orbits the camera
  await page.evaluate(() => window.__game && document.querySelector('#toolbar button[data-tool="select"]').click());
  await page.waitForTimeout(150);
  check('select mode: one-finger touch orbits', await page.evaluate(() => window.__game.controls.touches.ONE === 0));
  check('select mode hides buildbar', await page.evaluate(() => getComputedStyle(document.getElementById('buildbar')).display === 'none'));
  const targetBefore = await page.evaluate(() => window.__game.controls.target.toArray().join(','));
  const camBeforeSel = await page.evaluate(() => window.__game.camera.position.toArray().join(','));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 400, id: 0 }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200 + i * 10, y: 400 + i * 5, id: 0 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(250);
  const camAfterSel = await page.evaluate(() => window.__game.camera.position.toArray().join(','));
  check('one-finger drag orbits in select mode', camBeforeSel !== camAfterSel);
  check('select-mode drag builds nothing', (await page.evaluate(() => window.__game.econ.budget)) >= budgetAfterUndo - 100, `toast="${await toast()}"`);
  await page.close();

  // ---------- desktop: Shift+left-drag pan (trackpad) ----------
  const dpage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  dpage.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  await dpage.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
  await dpage.waitForTimeout(2000);
  const segs0 = await dpage.evaluate(() => window.__game.net.segments.size);
  const target0 = await dpage.evaluate(() => window.__game.controls.target.toArray().join(','));
  // street tool is active; Shift+drag must pan and NOT draw
  await dpage.keyboard.down('Shift');
  await dpage.mouse.move(300, 400);
  await dpage.mouse.down();
  await dpage.mouse.move(360, 430, { steps: 6 });
  await dpage.mouse.up();
  await dpage.keyboard.up('Shift');
  await dpage.waitForTimeout(200);
  const target1 = await dpage.evaluate(() => window.__game.controls.target.toArray().join(','));
  check('desktop: Shift+drag pans the camera', target0 !== target1, `${target0} → ${target1}`);
  check('desktop: Shift+drag draws nothing', (await dpage.evaluate(() => window.__game.net.segments.size)) === segs0);
  // mouse hint text on desktop
  check('desktop hint text shown', await dpage.evaluate(() => document.getElementById('hint').textContent.includes('Shift+drag')));
  await dpage.close();
} finally {
  await browser.close();
  server.close();
}

if (failed || errors.length) {
  console.error(`\n${failed} failure(s)`);
  if (errors.length) errors.forEach((e) => console.error('  ', e));
  process.exit(1);
}
console.log('\nTouch/trackpad control checks passed.');
