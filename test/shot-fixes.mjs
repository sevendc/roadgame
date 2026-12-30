// ad-hoc screenshots of the 2026-12-28 known-issue fixes (not part of any
// suite). Captures: floating district labels, live build cost preview,
// terrain-seated stations + driveway seam, and growth avoiding station lots.
// Run: node test/shot-fixes.mjs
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
  page.on('console', (msg) => { if (msg.type() === 'error') console.log('CONSOLE ERROR:', msg.text()); });
  page.on('pageerror', (err) => console.log('PAGE ERROR:', err.message));
  page.on('crash', () => console.log('PAGE CRASHED'));
  browser.on('disconnected', () => console.log('BROWSER DISCONNECTED'));
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const lookAt = async (target, pos) => {
    await page.evaluate(({ target, pos }) => {
      const g = window.__game;
      g.controls.target.set(target.x, target.y ?? 0, target.z);
      g.camera.position.set(pos.x, pos.y, pos.z);
      g.controls.update?.();
    }, { target, pos });
    await page.waitForTimeout(400);
  };

  // --- 1. floating district label at the district centre --------------------
  const d0 = await page.evaluate(() => {
    const d = window.__game.districts.list[0];
    return {
      name: d.name,
      cx: (d.rect.minX + d.rect.maxX) / 2,
      cz: (d.rect.minZ + d.rect.maxZ) / 2,
    };
  });
  await lookAt({ x: d0.cx, y: 14, z: d0.cz }, { x: d0.cx - 65, y: 92, z: d0.cz + 115 });
  await page.screenshot({ path: 'test/shots/fix-8-district-label.png' });
  console.log(`saved test/shots/fix-8-district-label.png (${d0.name} centre ${d0.cx},${d0.cz})`);

  // --- 7. live cost preview while drawing a road ---------------------------
  const plan = await page.evaluate(async () => {
    const g = window.__game;
    const { validateSegment } = await import('./js/core/roadgraph.js');
    const { validateAll } = await import('./js/ui/buildtools.js');
    for (const d of g.districts.list) {
      for (const key of g.net.anchors.get(d.name) ?? []) {
        const n = g.graph.nodes.get(key);
        const a = { x: n.x, z: n.z };
        for (const len of [120, 80, 60]) {
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const b = { x: a.x + dx * len, z: a.z + dz * len };
            if (!validateSegment(g.net, a, b, 'street').ok) continue;
            const pts = [];
            for (let s = 0; s <= len; s += 10) pts.push({ x: a.x + dx * s, z: a.z + dz * s });
            if (validateAll(g.net, pts, 'street', g.buildings(), g.districts.rects()).ok) {
              return { a, b, mid: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } };
            }
          }
        }
      }
    }
    return null;
  });
  if (plan) {
    await lookAt({ x: plan.mid.x, y: 0, z: plan.mid.z }, { x: plan.mid.x - 45, y: 95, z: plan.mid.z + 125 });
    const s1 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan.a);
    const s2 = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), plan.b);
    await page.mouse.move(s1.x, s1.y);
    await page.mouse.down();
    await page.mouse.move(s2.x, s2.y, { steps: 10 });
    await page.waitForTimeout(250);
    const costText = await page.evaluate(() => document.getElementById('cost')?.textContent);
    await page.screenshot({ path: 'test/shots/fix-7-cost-preview.png' });
    console.log(`saved test/shots/fix-7-cost-preview.png (cost chip: "${costText}")`);
    // release the left button (commits the previewed road) and end the chain
    await page.mouse.up();
    await page.waitForTimeout(250);
    await page.evaluate(() => window.__game.build.cancel());
    await page.waitForTimeout(150);
  } else {
    console.log('no valid road plan found for cost screenshot');
  }

  // --- 1. growth avoids a gas-station lot ----------------------------------
  // Pick a district seed, place a station in one of its 4-neighbour cells
  // (inside the cell + 10 m street-band footprint), steer the busiest anchor
  // toward that side and fill the meter; growth must annex elsewhere (or bud).
  const gspot = await page.evaluate(async () => {
    const g = window.__game;
    const { canPlaceStation } = await import('./js/core/service.js');
    const { cellFits, parseCell } = await import('./js/core/districts.js');
    for (const d of g.districts.list) {
      const [ci, cj] = [...d.cells][0].split(',').map(Number);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = ci + di, nj = cj + dj;
        if (!cellFits(ni, nj)) continue;
        const x = 20 + 40 * ni + 20, z = 40 * nj + 20;
        const v = canPlaceStation(g.net, x, z, g.buildings());
        if (!v.ok) continue;
        // is this neighbour free of other districts / roads in its interior?
        const d2 = g.districts.list.some((o) => o !== d && [...o.cells].includes(`${ni},${nj}`));
        if (d2) continue;
        return { district: d.name, x, z, cell: `${ni},${nj}`, reason: v.ok };
      }
    }
    return null;
  });
  if (gspot) {
    await lookAt({ x: gspot.x, y: 0, z: gspot.z }, { x: gspot.x - 30, y: 85, z: gspot.z + 100 });
    await page.evaluate(() => {
      document.querySelector('#toolbar button[data-cat="lot"]').click();
      document.querySelector('#lot-cards button[data-tool="fuelStation"]').click();
    });
    const gscr = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), gspot);
    await page.mouse.move(gscr.x, gscr.y);
    await page.waitForTimeout(150);
    await page.mouse.click(gscr.x, gscr.y);
    await page.waitForTimeout(500);

    const before = await page.evaluate((name) => {
      const g = window.__game;
      const d = g.districts.byName.get(name);
      const st = g.service.stations.at(-1);
      g.growth.pauseT.set(name, 0); // don't let a transient jam pause the forced growth
      g.econ.arrivals.set(name, d.growth.need + 100);
      return {
        cells: [...d.cells], stations: g.service.stations.length,
        st: { x: st.x, z: st.z, name: st.name },
        meter: d.growth.meter, need: d.growth.need, growthT: g.growth.t,
      };
    }, gspot.district);
    // wait for a growth tick (every 2 s) + render cascade
    let after = null;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(400);
      after = await page.evaluate((name) => {
        const g = window.__game;
        const d = g.districts.byName.get(name);
        return {
          cells: [...d.cells], stations: g.service.stations.length,
          names: g.districts.list.map((x) => x.name),
          meter: d.growth.meter, pauseT: g.growth.pauseT.get(name),
        };
      }, gspot.district);
      if (after.cells.length > 1 || after.names.length > 4) break;
    }
    console.log(`growth-avoid-station: district=${gspot.district} stationCell=${gspot.cell}`, JSON.stringify({ before, after }));
    const growthOk = after.cells.length > 1 || after.names.length > 4;
    if (!growthOk) console.log('WARNING: growth did not fire');

    // frame the district + station for the screenshot
    const mid = await page.evaluate((name) => {
      const g = window.__game;
      const d = g.districts.byName.get(name);
      const st = g.service.stations.at(-1);
      const cx = (d.rect.minX + d.rect.maxX) / 2, cz = (d.rect.minZ + d.rect.maxZ) / 2;
      return { x: (cx + st.x) / 2, z: (cz + st.z) / 2 };
    }, gspot.district);
    await lookAt({ x: mid.x, y: 6, z: mid.z }, { x: mid.x - 55, y: 85, z: mid.z + 105 });
    await page.screenshot({ path: 'test/shots/fix-1-growth-station.png' });
    console.log(`saved test/shots/fix-1-growth-station.png`);
  } else {
    console.log('no station neighbour spot found for growth screenshot');
  }

  // --- 3/4. station on sloped terrain + driveway seam -----------------------
  // fresh page so the station count/placement is unambiguous
  await page.goto(`http://localhost:${PORT}/?seed=12345`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  const spot = await page.evaluate(async () => {
    const g = window.__game;
    const { canPlaceStation } = await import('./js/core/service.js');
    const { groundHeight, isWater } = await import('./js/core/terrain.js');
    let best = null;
    for (let x = -240; x <= 240; x += 10) {
      for (let z = -240; z <= 240; z += 10) {
        if (!canPlaceStation(g.net, x, z, g.buildings()).ok) continue;
        let minY = Infinity, maxY = -Infinity, wet = false;
        for (const lx of [-9.5, -4.75, 0, 4.75, 9.5]) for (const lz of [-7, 0, 7]) {
          if (isWater(x + lx, z + lz)) wet = true;
          const h = groundHeight(x + lx, z + lz);
          if (h < minY) minY = h;
          if (h > maxY) maxY = h;
        }
        if (wet) continue;
        const slope = maxY - minY;
        if (!best || slope > best.slope) best = { x, z, slope, minY, maxY };
        if (slope > 0.8) return best;
      }
    }
    return best;
  });
  if (spot) {
    await lookAt({ x: spot.x, y: 0, z: spot.z }, { x: spot.x - 30, y: 85, z: spot.z + 100 });
    await page.evaluate(() => {
      document.querySelector('#toolbar button[data-cat="lot"]').click();
      document.querySelector('#lot-cards button[data-tool="fuelStation"]').click();
    });
    const scr = await page.evaluate((p) => window.__game.worldToScreen(p.x, p.z), spot);
    await page.mouse.move(scr.x, scr.y);
    await page.waitForTimeout(150);
    const stationCostText = await page.evaluate(() => document.getElementById('cost')?.textContent);
    await page.screenshot({ path: 'test/shots/fix-7-station-cost.png' });
    console.log(`saved test/shots/fix-7-station-cost.png (cost chip: "${stationCostText}")`);
    await page.mouse.click(scr.x, scr.y);
    await page.waitForTimeout(700);
    const info = await page.evaluate(() => {
      const g = window.__game;
      const st = g.service.stations.at(-1);
      const groups = g.scene.children.filter((o) => o.isGroup && o.userData && o.userData.groundMaxY !== undefined);
      const group = groups[groups.length - 1];
      return {
        count: g.service.stations.length,
        name: st?.name,
        st: st ? { x: st.x, z: st.z, ax: st.anchorPt.x, az: st.anchorPt.z } : null,
        userData: group?.userData,
        pos: group ? { x: group.position.x, y: group.position.y, z: group.position.z } : null,
      };
    });
    console.log('station terrain placement:', JSON.stringify(spot), JSON.stringify(info));
    if (info.st) {
      const dx = info.st.ax - info.st.x, dz = info.st.az - info.st.z;
      const d = Math.hypot(dx, dz) || 1;
      // camera on the driveway side, offset to the right so the junction shows
      const px = info.st.x + (dx / d) * 20 + (dz / d) * 16;
      const pz = info.st.z + (dz / d) * 20 - (dx / d) * 16;
      await lookAt({ x: info.st.x + (dx / d) * 5, y: 2, z: info.st.z + (dz / d) * 5 }, { x: px, y: 24, z: pz });
      await page.screenshot({ path: 'test/shots/fix-3-4-station-terrain.png' });
      console.log('saved test/shots/fix-3-4-station-terrain.png');
    }
  } else {
    console.log('no station placement spot found for terrain screenshot');
  }
  } catch (e) {
    console.error('SCRIPT ERROR:', e?.message ?? e);
    exitCode = 1;
  } finally {
  try {
    await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]);
  } catch { /* ignore */ }
  server.closeAllConnections?.();
  server.close();
}
process.exit(exitCode);
