# Procedural Texture Factory — seed-based noise, defined tonemaps, bump maps

> Every bitmap texture in the game is replaced by a **recipe**: a stack of seeded
> noise ops (fBm, warp, Worley, pattern lines) run through a **defined tonemap**
> (a color ramp + gamma/contrast per material). Same seed ⇒ same pixels, every
> time, generated at boot in the browser — no PNG assets, no ComfyUI for
> textures. The height channel comes out of the same evaluation, giving every
> material a **bump map** for free.

Status: **P1 + P2 + P3 + P4 done (2027-01-01)** — noise core, recipes + Node
baker (owner-approved bake), runtime swap (all PNGs deleted, `gen-textures.mjs`
retired, ComfyUI kept for music only), bump maps + ACES tone mapping toggle
(M5 slice). Decisions below were confirmed with the project owner; revisit only
if play-testing disagrees. Prior-art survey:
[research-procedural-textures.md](research-procedural-textures.md).

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| Where generated | **Core engine + both adapters** — one pure Node-testable engine (`js/core/`); browser adapter bakes CanvasTextures at boot, Node adapter bakes PNGs for offline eyeballing/regression |
| Seeds | **Fixed default seed per recipe** (game looks identical every boot; `?seed=N` bug reports stay reproducible) + **`?texseed=N`** URL override for variation |
| ComfyUI fate | **Retired for textures** — the PNG set + `scripts/gen-textures.mjs` are deleted and art-pipeline.md rewritten. ComfyUI **stays for future music** (settings.md S3) |
| Scope | **Full set + M5 slice** — replaces the current textures, and adds bump/normal maps + tone mapping upgrades (plan.md M5's first three bullets land here) |
| Noise dependency | **`simplex-noise` (npm, MIT, 4D)** seeded from our own `mulberry32`; fBm/ridged/warp/Worley-on-torus/tonemaps are our own wrappers. Bump requires **package.json + index.html importmap together** (same discipline as three bumps) |

## 2. What exists to build on

- **`mulberry32(seed)` in `math2d.js`** — the one PRNG; noise derives its
  permutation tables from it. Two ad-hoc 2D value-noise fns exist already
  (`terrain.js vnoise`, `citymesh.js vnoise2 edgeWobble`) — see risk §1.
- **`loadTexture(file, rx, ry, mirrored)` in `citymesh.js`** — the single choke
  point most textures flow through (wrapping + color space); asphalt is also
  loaded directly in `stations.js`. Swapping its *source* to a generated canvas
  touches no consumer call sites.
- **Texture consumers**: ground grass (raw + MirroredRepeat today), road
  ribbons (world-affine UVs — see §4), cliff on mountains, facade on building
  walls, station apron. `dirt.png` and `water.png` are already unused.
- **`scripts/gen-textures.mjs`** — the seam-crossfade machinery gets replaced by
  torus sampling (survey §2); `pngjs` stays as the Node baker's PNG writer.
- **Z-fighting doctrine** (plan.md M1.6 rev.3): ribbons use world-affine UVs
  `(u=(x+z)/7, v=(x−z)/7)` — a texture sampled through those must wrap
  seamlessly *anywhere on the plane*, which is exactly what torus sampling
  guarantees (no MirroredRepeat crutch, no visible tiling seam).

## 3. Architecture

```
js/core/noise.js        pure: seeded 4D simplex wrapper + TILEABLE sampling on
                        the 4D torus, fBm, ridged, domain warp, tileable Worley,
                        pattern helpers (bands/lines/grids), tonemap (ramp stops
                        + gamma/contrast/gain), height→normal (sobel)
js/core/texrecipes.js   pure: the RECIPES — per texture name: op stack, height
                        channel, tonemap, size, tiling scale. DATA ONLY.
js/core/noisetex.js     pure: render(recipe, seed, size) → { color, height,
                        normal } as Uint8Arrays. Deterministic, Node-testable.
js/render/proctex.js    browser adapter: Uint8Array → OffscreenCanvas/canvas →
                        THREE.CanvasTexture (SRGBColorSpace, wrapping per
                        recipe) — async boot generation in idle slices
scripts/gen-proctextures.mjs  Node adapter: same recipes → PNG (pngjs) for
                        offline parity checks + regression baselines
```

- **Recipes are data** (texgen.js's op-stack shape): e.g.
  `grass = [ warp(fbm(4 oct, f 0.35)), tonemap([stops], γ) ]`,
  `cliff = [ bands(sin + warp), tonemap ]`,
  `gravel = [ worley(speckle) + fbm(low amp), tonemap(hi contrast) ]`.
  "Random and not so random patterns": pure-noise recipes (grass, asphalt) sit
  next to structured ones (facade panel lines, cliff strata).
- **Bump maps**: every recipe's height channel ships with the color map;
  materials gain `bumpMap`/`normalMap` + a `normalScale` knob (settings.md S1
  toggle, off = zero cost).
- **Tone mapping boundary**: recipe tonemaps shape *texture color* (the
  "defined tonemaps"); renderer-level ACES/exposure (M5) is a separate renderer
  setting — the two stack, they don't merge.

## 4. The recipes (draft, replacing art-pipeline.md's table)

| Recipe | Replaces | Ops (draft) | Tonemap |
|---|---|---|---|
| `grass` | grass.png (ground) | domain-warped fBm, 2 scale layers | sage→olive→yellow-green stops, low contrast |
| `asphalt` | asphalt.png (roads, station apron) | fine speckle + low-amp fBm wear patches | charcoal ramp, very low contrast |
| `gravel` | gravel.png (dirt roads + skirts) | tileable Worley speckle + subtle fBm | tan ramp, boosted contrast — **now truly seamless; the MirroredRepeat workaround dies** |
| `cliff` | cliff.png (mountains) | horizontal strata: warped sine bands + ridged fBm | gray-blue ramp |
| `facade` | facade.png (walls) | plaster fBm + faint vertical panel lines (pattern op) | near-white plaster ramp |
| — | dirt.png | **dropped** (already unused) | — |
| — | water.png | **dropped** (superseded by the water shader) | — |
| `cliffSnow` (bonus) | art-pipeline "future idea" | cliff recipe + white top-blend tonemap | free once the engine exists |

## 5. Savegame / tests

- **No savegame impact** — textures are visuals, not state. `?texseed` is a
  URL param like `?seed`, ignored by the sim.
- **Node tests** (`test/noisetex.test.mjs`, wired into `npm test`):
  - determinism: same seed ⇒ byte-equal buffers; different seed ⇒ different;
  - **tiling exactness**: column 0 vs column W of every recipe ≈ identical
    (torus guarantee), same for rows;
  - recipe sanity: mean/σ inside per-recipe bands (catches a broken tonemap
    going flat or clipping);
  - `loadTexture` swap: tool lists/material creation unaffected (regression of
    the gating pattern used in tutorial.md §8 risk 1).
- **Browser E2E**: boot generates all recipes with zero console errors and no
  PNG requests for `assets/textures/*`; screenshot diff against the baked
  reference PNGs within a tolerance.

## 6. Milestones

- **P1 — noise core** (`js/core/noise.js` + tests): 4D simplex via
  `simplex-noise` (importmap + package.json), torus-tilable sampling, fBm,
  ridged, warp, tileable Worley, tonemap, height→normal. *Useful standalone.*
- **P2 — recipes + Node baker**: `texrecipes.js` + `noisetex.js` +
  `scripts/gen-proctextures.mjs`; bake side-by-side against the current PNG set
  and tune until each recipe reads at least as good (this is the art judgment
  gate — see risk §3).
- **P3 — runtime swap**: `proctex.js` boot generation replaces every
  `TextureLoader` path (citymesh `loadTexture`, stations.js); delete
  `assets/textures/*`, `gen-textures.mjs` and rewrite `art-pipeline.md` around
  the engine (keeping ComfyUI documented **only** for future music,
  settings.md §6).
- **P4 — bump maps + tone mapping (M5 slice)**: wire height→normal into road/
  ground/wall materials with a settings toggle; ACES-style tone mapping +
  exposure in the renderer (settings.md S1 presets); specular tuning follows in
  M5 proper.

## 7. Risks / open questions

1. **Don't touch the existing terrain noise.** `terrain.js vnoise` and
   `citymesh.js vnoise2` shape hand-tuned terrain (flat play bands, rim hills)
   and the gravel edge wobble; swapping their implementation could poke roads
   through hills and invalidate tuned screenshots. **v1 leaves both alone**
   (duplication accepted, recorded here); a later refactor moves them verbatim
   behind byte-equality assertions.
2. **Boot cost**: 5 recipes × 512²+ on the main thread — measure; mitigation is
   idle-sliced generation + smaller sizes with linear filtering. A worker path
   is the fallback (still same engine, pure arrays).
3. **Art parity risk**: procedural albedo can read "mathy" (octave banding,
   lattice artifacts). P2's side-by-side bake is the decision point — the old
   PNGs stay on disk until P3 passes judgment.
4. **Color-space discipline**: CanvasTexture must set the same
   `SRGBColorSpace`/wrapping the old `loadTexture` did, or the whole look
   shifts subtly; assert in E2E via pixel probe.
5. **Importmap/dependency bump discipline**: adding `simplex-noise` means
   package.json **and** the index.html importmap in one commit (AGENTS.md rule).
6. **Cross-engine float drift** in `cos`/`sin` (torus mapping): Node tests own
   byte-equality; browsers are treated as visually equal, never byte-asserted.
7. **Doc ripple**: settings.md §2 references the ComfyUI driver in
   `gen-textures.mjs` — after P3 that bullet must point at the new music
   driver (the HTTP-API driver code is preserved in git history / to be revived
   for `gen-music.mjs`).
