# Research — procedural / generated texture systems (surveyed 2026-12-29)

> Input for [noisetex.md](noisetex.md): replace every bitmap texture with
> seed-based noise + defined tonemaps, generated deterministically at runtime
> (browser) and offline (Node). This survey looks at existing systems first —
> libraries, tools and the standard algorithm vocabulary — so the game builds on
> proven patterns instead of inventing its own.

## 1. The standard recipe vocabulary (all systems below agree on it)

| Ingredient | What it does | Use in this game |
|---|---|---|
| **Value / simplex noise** | smooth pseudo-random field, seeded | the base signal of every texture |
| **fBm** (fractal Brownian motion) | sum of octaves at doubling frequency, halving gain (4–6 octaves; diminishing returns past ~8) | soft mottling: grass, asphalt wear, plaster |
| **Ridged multifractal** | `1 − |noise|` shaped octaves | strata/rock, chipped edges |
| **Domain warping** | `f(p) = fbm(p + a·fbm(p))` — noise distorted by noise | organic meadow patches, marble/strata swirl |
| **Worley / cellular** | distance-to-nearest-feature-point field | gravel speckle, cell/paver patterns |
| **Pattern ops** | explicit non-random structures (lines, grids, stripes) | facade panel lines, cliff strata ("not so random patterns") |
| **Tonemap / gradient map** | height field → color ramp (stops + gamma/contrast/gain) | the "defined tonemaps": one ramp per material, low-contrast per art direction |
| **Height → normal** | sobel of the height channel → normal map | bump maps (plan.md M5) |

## 2. Seamless tiling — the 4D-torus trick

The current pipeline makes PNGs seamless by **half-offsetting + crossfading the
seam** (`gen-textures.mjs`), and gravel needs a MirroredRepeat workaround because
the blend bands averaged its grain away. The standard modern solution is better:

- Map 2D texture coords `(u, v)` onto a **4D torus**: `x = cos(2πu), y = sin(2πu),
  z = cos(2πv), w = sin(2πv)` and sample **4D noise** at `(x, y, z, w)`.
- Because the sample path is closed, the field is **exactly continuous across
  the wrap** — seamless by construction, no crossfade, no averaged grain, and it
  composes with fBm/warp/Worley evaluated on the same torus.
- Used identically in browser tools (webmemo texture-generator), Rust engines
  (bevy_symbios_texture, which notes multi-core CPU bake + toroidal 4D mapping),
  online generators (Mint, PixelForge "Tiling (4D torus)") and GLSL recipe
  collections (tuxalin).

Caveat recorded for the plan: `cos`/`sin` may differ across JS engines in the
last bits — Node byte-equality tests are reliable; cross-browser **byte**
equality is not guaranteed (visual parity is).

## 3. Existing systems surveyed

| System | What it is | Take |
|---|---|---|
| **[mrdoob/texgen.js](https://github.com/mrdoob/texgen.js)** | tiny JS texture generator (three.js ecosystem): composable op stack (`TG.Noise`, `TG.SinX/Y`, bricks…), seeded, `.toCanvas()` | Steal the **op-stack API shape** (recipes as small composable op lists, not node graphs). Library itself is 2015-era: no fBm/warp/Worley set, stale maintenance |
| **[TexGen (tonym128)](https://tonym128.github.io/texgen)** | modern JS: Noise/FBM/Voronoi built-ins, bake to PNG/DataURL at any resolution or run realtime | Confirms the "pure engine + two adapters (bake / realtime)" split we want |
| **[texgen-raub](https://github.com/raub/texgen-raub)** | three.js-only generator: user supplies fragment-shader GLSL | GPU path is interesting later (shader-based materials), but violates the pure-Node-testable-core doctrine; not for v1 |
| **[webmemo texture-generator](https://github.com/webmemo-code/texture-generator)** | browser generator, seamless tiling via **4D simplex on a torus** | Algorithm source for the torus mapping; UI is a tool, not a library |
| **[bevy_symbios_texture](https://github.com/TheJanusStream/bevy_symbios_texture)** (Rust) | algorithmic albedo/normal/emissive on CPU, no asset files, multi-core, toroidal 4D | The architecture mirror of our target (engine generates maps at load); validates "no asset files" as a real shipped approach |
| **[tuxalin procedural-tileable-shaders](https://github.com/tuxalin/procedural-tileable-shaders)** | GLSL collection: cellular, fBm, voronoi, **domain warping 1D→4D** | Recipe reference for the exact warp/cellular formulas |
| **[godot4dnoise](https://github.com/jfulponi/godot4dnoise)** | 4D Perlin/Value/Voronoi + fractal controls + domain warp as an API | Good API-shape reference: `noiseType, frequency, octaves, lacunarity, gain, warp` knobs |
| **[simplex-noise (npm)](https://www.npmjs.com/package/simplex-noise)** | tiny MIT JS noise lib: `createNoise2D/3D/4D`, seeded via a PRNG (alea/mulberry32) | **Adopt as the one dependency** — tested 4D simplex, seeds from our own `mulberry32`; needs package.json **and** index.html importmap entries (same discipline as three bumps) |
| **FastNoiseLite / Godot built-in** | popular C#/etc noise (3D max, no 4D torus path) | Not adopted: no 4D, wrong language |
| Online generators (Mint, texturize.app, PixelForge) | hosted recipe UIs | Recipe inspiration only (their methodology pages document the octaves/warp/normal-map conventions used above) |
| **Inigo Quilez's articles** | canonical write-ups of value noise, fBm, domain warping | Algorithm ground truth for formulas |

## 4. What we steal / deliberately don't

**Steal:**
- Recipes as **declarative op stacks** (texgen.js shape) — pure data, Node-testable, savegame/link-safe.
- **4D-torus sampling** for every tileable texture — kills the seam-crossfade step and the MirroredRepeat gravel workaround.
- The **engine + adapters split** (TexGen tonym128 / bevy_symbios): one pure core, a browser CanvasTexture adapter and a Node PNG baker.
- The recipe vocabulary (§1) so each texture is documented as a list of ops + a tonemap, not a prompt.
- Height channel → **normal map** for free at generation time (feeds plan.md M5 bump maps).

**Don't steal:**
- Node-graph editors (Material Maker, TextureLab, Substance) — interactive tools, not embeddable pure JS; our recipes are code.
- Fragment-shader generation (texgen-raub path) for v1 — CPU arrays are Node-testable and the texture set is small; GPU-path can come later.
- Image-based texture *synthesis* (quilting from an exemplar) — heavyweight, and we have no exemplars we need to match.
- More than one noise dependency: `simplex-noise` only, everything else hand-rolled wrappers (fBm, ridged, warp, Worley-on-torus, tonemaps).

## 5. Risks the survey flags for the plan

1. **Consolidating the two existing ad-hoc noise fns** (`terrain.js vnoise`,
   `citymesh.js vnoise2`) must not change terrain heights — the map's flat
   bands are hand-tuned against them (see noisetex.md risk §1).
2. **Torus mapping uses cos/sin** — cross-engine float drift; test byte-equality
   in Node only, treat browsers as visually-equal.
3. Procedural albedo can read "mathy" (visible octave bands, lattice
   artifacts) — the tonemap layer (low contrast, per-material ramps) is where
   the art direction lives; bake side-by-side against the current PNGs before
   swapping.
