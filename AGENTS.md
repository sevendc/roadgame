# AGENTS.md

Static-web traffic sim / road-building game: plain JS ES modules + three.js. **No build step, no bundler, no lint/typecheck config.** Design doc: `doc/plan.md` (status + decisions live there; `doc/growth.md` = next milestone).

## Commands

```bash
npm test               # Node tests: node test/smoke.mjs && node test/curve.test.mjs && node test/buildtool.test.mjs
node test/stress.mjs   # 20 sim-minutes of load testing — slow, run only when touching sim/perf code
npm run test:browser   # headless Chromium E2E (playwright); spins up its own static server on an ephemeral port
npx serve .            # dev server — ES modules need http://, opening index.html via file:// fails
                       #   double-click play: node scripts/export-standalone.mjs → roadgame-standalone.html (doc/standalone.md)
```

- `npm test` needs `npm install` first — `three` is a real dependency and
  `test/buildtool.test.mjs` imports it directly. `npm run test:browser` also
  needs playwright Chromium (`npx playwright install chromium`) — browsers
  are not in devDependencies.
- `test/debug-*.mjs`, `test/diag*.mjs`, `test/shot-*.mjs` are ad-hoc scripts, not part of any suite.

## Architecture

- `js/core/` — pure simulation (roadgraph, pathfinding, traffic, demand, economy, math2d, terrain). **Must stay three.js-free**: Node tests import these directly.
- `js/render/`, `js/ui/` — browser-only (three.js, DOM). `js/data/` — road/vehicle definitions and `maps/testmap.js` (the only map, also used by Node tests). `js/main.js` — boot + game loop wiring.
- three.js loads via CDN **importmap in `index.html`** (`three@0.170.0`), not from node_modules. If you bump the three version, update the importmap and `package.json` together.

## Hard constraints

- **10 m grid:** build grid `CELL = 10` (`math2d.js`). All map lines/anchors in `testmap.js` must be multiples of 10 — `test/smoke.mjs` asserts grid alignment of locked map vertices (a misaligned-lattice bug shipped once).
- Curved roads: straight chord + wheel-while-dragging bends into a sampled circular arc (`arcPoints()` in `math2d.js`); the committed segment is an ordinary polyline so lanes/IDM/pathfinding need no special cases. Dirt roads stay straight.
- Z-fighting on road ribbons is solved in `citymesh.js` without depth tricks — don't reintroduce `polygonOffset`/per-segment lifts; both were tried and reverted (see `doc/plan.md`).
- Texture regeneration: `node scripts/gen-textures.mjs --force` requires a local ComfyUI server; see `doc/art-pipeline.md`.
