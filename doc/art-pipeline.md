# Art Pipeline

How the game's visuals are produced. Status: **P1–P4 done (2027-01-01) — all
textures are procedural (noisetex.md); ComfyUI is retired for textures and
stays only for future music ([music.md](music.md))** · Last updated: 2027-01-01.

## Direction

Low-poly minimalist (doc/plan.md §10): readable above, muted palette, flat
shading. Textures are **supporting actors** — subtle, low-contrast, tileable.
Vehicles and junctions stay pure flat color for readability.

## Procedural textures (the whole story now)

Every bitmap texture is a **recipe** — seeded noise ops through a defined
tonemap, rendered at boot in the browser. See
[noisetex.md](noisetex.md) for the engine architecture, the recipe table, and
the milestone record. Quick reference:

- `js/core/noise.js` — seeded 4D simplex + torus-tilable sampling, fBm,
  ridged, warp, tileable Worley, patterns, tonemaps, height→normal
- `js/core/texrecipes.js` — the recipes (grass, asphalt, gravel, cliff,
  facade, cliffSnow bonus) — data only
- `js/core/noisetex.js` — pure renderer: `render(recipe, seed)` →
  color + height + normal
- `js/render/proctex.js` — browser adapter: idle-sliced boot bake →
  CanvasTexture; bump-map toggle registry (`setBump`, `setBumpMaps`)
- `scripts/gen-proctextures.mjs` — Node baker → `art/proctex/*.png`
  (offline eyeballing / regression baselines; the game never loads them)
- `test/noisetex.test.mjs` — determinism, full-period torus tiling, mean/σ
  bands, normal-map contract

Seeds are fixed per recipe (identical look every boot; `?seed=N` bug reports
are pixel-stable); `?texseed=N` overrides for variation. Bump maps ride every
recipe's height channel, toggleable in ⚙ (off = zero cost); ACES tone mapping
is an opt-in ⚙ toggle (M5 slice, default off).

## Procedural scenery (no textures, plain geometry)

- **Terrain**: displaced plane (25 m grid) following `js/core/terrain.js` — seeded value
  noise, gentle undulation in the play band, hard-flattened inside district rects
  (30 m falloff), rim hills rising toward the map edge, carved river channel + lake
  below water level (y = −1.5). **`terrain.js vnoise` and `citymesh.js vnoise2`
  are intentionally NOT part of the texture engine** (noisetex.md risk §1) —
  they shape hand-tuned terrain and stay untouched.
- **Water**: single full-map plane at water level; visible only where terrain dips
  below it. Custom shader (`js/render/water.js`): GPU sine-wave vertex animation +
  procedural ripple normals, fresnel transparency (see-through looking down), sun
  glitter, and a real planar reflection via a mirror-camera render target
  (⚙ toggle skips the mirror pass entirely).
- **Trees**: instanced trunks + canopies (two canopy types), deterministically scattered
  on land outside districts/roads; hidden automatically when a road is built over them.
- **Mountains**: ~26 displaced cones at radius 1300–1900 with the `cliff` recipe.
- **Buildings**: per-district procedural blocks — housing = pitched-roof houses
  (pyramid roofs, warm tints), commercial = tall flat-roof boxes, industrial = big
  sheds + chimneys. All instanced, all inside locked districts.
- **Parked cars**: instanced cars parked along district streets (static); ambient
  in-district demand makes cars circulate between a district's own anchors.

## Ambient occlusion (screen-space N8AO, Dec 2026)

Contact shading comes from a screen-space AO postpass, not baked data:

- `js/main.js` wires an `EffectComposer` with `N8AOPass` (from the `n8ao` package via
  the importmap in `index.html`, pinned to 2.1.2 alongside `postprocessing@6.36.7`
  which it needs resolvable) → `OutputPass` → `SMAAPass`. N8AO renders the scene into its
  own offscreen target, so hardware MSAA no longer applies — SMAA restores the
  antialiased look. **N8AO's `gammaCorrection` is OFF**: the OutputPass owns the
  sRGB encode (and the tone mapping when the ⚙ ACES toggle is on) — the AO-off
  chain swaps N8AO for a plain `RenderPass`, keeping everything else identical.
- Tuning lives in `main.js` (`aoRadius` 4.5 m to match car/house contact scale on
  the 10 m grid, `intensity` 4.0) and is exposed at runtime as
  `window.__game.aoPass.configuration` for live tweaking. Quality mode: `Medium`.
- `transparencyAware` is off: every transparent object (water, zone overlay, speech
  bubbles) already has `depthWrite: false`, so they contribute no occlusion and we
  skip N8AO's extra alpha render pass — which would otherwise re-run the water
  mirror pass an extra time per frame.
- No geometry, material, or depth settings were touched: the z-fighting doctrine
  (geometric trim + world-affine UVs + constant lift, doc/plan.md rev.3) is untouched.

## Future ideas (not started)

- Specular highlights (roughness/metalness: sun glint on asphalt, glass, paint) — M5 proper
- Volumetric fog + drifting cloud layer — M5 proper
- Snow caps on far peaks driven by world height (the `cliffSnow` recipe is a stopgap)
