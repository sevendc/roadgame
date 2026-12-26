# Art Pipeline

How the game's visuals are produced. Status: **v1 in place** · Last updated: 2026-12-21

## Direction

Low-poly minimalist (doc/plan.md §10): readable above, muted palette, flat shading.
Textures are **supporting actors** — subtle, low-contrast, tileable. They break up
large flat surfaces (terrain, water, rock) without fighting the flat-color style.
Vehicles and junctions stay pure flat color for readability.

## Texture set (generated with local ComfyUI)

All 1024×1024, SDXL base (`sd_xl_base_1_0.safetensors`), DPM++ 2M / Karras, 22 steps,
CFG 6, fixed random seed per texture. Generated via the ComfyUI HTTP API
(`/prompt` → `/history/{id}` → `/view`), then made seamless by half-offsetting the
image and crossfading the seam cross (28% falloff) — see `scripts/gen-textures.mjs`.

| File              | Used on                | Look |
|-------------------|------------------------|------|
| `assets/textures/grass.png`   | terrain ground   | flat muted sage green, soft mottling |
| `assets/textures/asphalt.png` | street/avenue/highway ribbons | dark charcoal, faint wear |
| `assets/textures/dirt.png`    | (unused — kept for reference) | dry light-brown dirt; superseded by gravel (blend bands killed its grain) |
| `assets/textures/gravel.png`  | dirt road ribbons + embankment skirts | muted tan gritty gravel; raw output, contrast-boosted 1.9×, mirrored-repeat tiling. Dirt-road edges are **wobbled** (deterministic world-position noise in `citymesh.js`, fading to straight within 6 m of junction cuts) and **alpha-feathered** (~1.2 m fade band, shader-injected) so the gravel dissolves into the graded shoulder instead of ending on a line |
| `assets/textures/water.png`   | (unused — kept for reference) | calm teal, soft ripple bands; superseded by shader water |
| `assets/textures/cliff.png`   | background mountains | gray-blue faceted rock |
| `assets/textures/facade.png`  | 3D building bodies | near-white plaster, faint paneling |

Raw (unblended) outputs are kept in `assets/textures/raw/` for re-tiling tweaks.
Regenerate with `node scripts/gen-textures.mjs --force`.

## Procedural scenery (no textures, plain geometry)

- **Terrain**: displaced plane (25 m grid) following `js/core/terrain.js` — seeded value
  noise, gentle undulation in the play band, hard-flattened inside district rects
  (30 m falloff), rim hills rising toward the map edge, carved river channel + lake
  below water level (y = −1.5).
- **Water**: single full-map plane at water level; visible only where terrain dips
  below it. Custom shader (`js/render/water.js`): GPU sine-wave vertex animation +
  procedural ripple normals, fresnel transparency (see-through looking down), sun
  glitter, and a real planar reflection via a mirror-camera render target.
- **Trees**: instanced trunks + canopies (two canopy types), deterministically scattered
  on land outside districts/roads; hidden automatically when a road is built over them.
- **Mountains**: ~26 displaced cones at radius 1300–1900 with cliff texture; fog does
  the depth blending.
- **Buildings**: per-district procedural blocks — housing = pitched-roof houses
  (pyramid roofs, warm tints), commercial = tall flat-roof boxes, industrial = big
  sheds + chimneys. All instanced, all inside locked districts.
- **Parked cars**: instanced cars parked along district streets (static); ambient
  in-district demand makes cars circulate between a district's own anchors.

## Adding a new texture

1. Add an entry to `TEXTURES` in `scripts/gen-textures.mjs` (prompt + name; optional
   `negative` override, `contrast` boost, or `mirror` for raw + MirroredRepeatWrapping).
2. Run `node scripts/gen-textures.mjs`.
3. Load it in `js/render/citymesh.js` (`loadTexture` helper handles wrapping/color space).
4. Keep contrast LOW — if a texture reads as "noisy" from the default camera, regenerate
   with a stronger "very low contrast" prompt. If it instead reads as a flat color
   (the dirt texture's failure mode), either boost `contrast` in the script or switch
   the consumer to mirrored-repeat tiling of the raw output like the gravel texture.

## Future ideas (not started)

- Vertex-color blending between grass/dirt near roads (soft shoulders)
- Snow-cap variant of cliff for far peaks
- Night-time emissive windows on buildings
- Baked ambient-occlusion for district blocks
