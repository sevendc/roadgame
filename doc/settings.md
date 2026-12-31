# Settings & Audio — properties dialog, graphics toggles, sound + music

> A ⚙ Properties button in the topbar opens a small dialog: graphics presets and
> toggles, and volume sliders for master, sound effects and music. The game has
> no audio at all today — this plan includes the audio engine it will need, and
> a background-music pipeline that rides the existing ComfyUI art pipeline.

Status: **S1 + S2 + S3 done (music + DJ switching included)** ·
Created 2026-12-27, updated 2026-12-31. Decisions below were confirmed with the
project owner; revisit only if play-testing disagrees. The whole chain shipped:
`js/core/settings.js` + `js/ui/audio.js` + `js/ui/properties.js` (graphics
presets/toggles live-apply, audio buses, SFX event hooks, background music,
DJ track switcher). Remaining nice-to-haves live in M5/noisetex (tone mapping,
specular/bump knobs) and v2 music (clock crossfade — needs the M2 in-game
clock). Music assets: see [music.md](music.md) (8 tracks + playlist).
Deviation from §3's sketch: the default preset is **High** (the shipped look),
not Medium — Medium's "reflections off" would change today's visuals on first
click for no reason.
Music generation depends on a **local ComfyUI server being available** — the
plan degrades gracefully when it isn't (§6).

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| Entry point | **⚙ button in the topbar** (next to ⧉ Share); × / Esc closes; the sim keeps running while the dialog is open |
| Persistence | **localStorage, per browser, separate from the savegame** — share links carry the city, never the player's preferences |
| Audio scope | **Three buses: Master / Music / SFX** with 0–100 % sliders; music defaults low (~40 %) |
| Music source | **Generated offline via the ComfyUI pipeline** into `assets/music/` — never a runtime dependency; the game runs fine with zero music files |
| Graphics scope | **Presets (Low/Medium/High) + a few exposed toggles** (AO, water reflections, resolution scale) — not a full graphics menu |
| SFX scope | **Sim-event hooks only** (build, bulldoze, toast, arrival chime) — no engine/road-noise modeling in v1 |

## 2. What exists to build on

- **No settings or audio code exists yet** — nothing in `js/ui/` or `js/core/`
  touches `localStorage` for preferences, WebAudio, or renderer quality.
- **Dialog pattern**: the Share modal is an inline DOM template built in
  `main.js` with `css/ui.css` styling (`#sharemodal`) — the properties dialog
  clones that pattern (`#propdialog`), no framework.
- **Topbar markup**: `index.html` `#topbar` already hosts `#timectl` buttons
  and `#sharebtn`; the ⚙ button is one more sibling, styled by the same rules.
- **Persistence pattern**: `js/core/savegame.js` already does localStorage
  save/restore under a namespaced key; the settings store follows the same
  shape (pure core module + storage adapter).
- **Graphics knobs are real and already runtime-tweakable**:
  - N8AO postpass: on/off + radius/intensity via the EffectComposer pass
    (`window.__game.aoPass.configuration`, quality mode Medium today).
  - Water: the planar mirror reflection is a second render pass every frame —
    the single most expensive optional effect in the scene (`js/render/water.js`).
  - Resolution scale: `renderer.setPixelRatio` (today it follows devicePixelRatio).
  - Fog distance (`scene.fog`) doubles as a cheap draw-distance lever.
- **Hook pattern**: `main.js` exposes game hooks (`hooks.onGrow` fired by the
  growth engine) — the same one-shot hook list is where SFX events hang off.
- **ComfyUI driver**: `scripts/gen-textures.mjs` already speaks the ComfyUI
  HTTP API (`/prompt` → `/history/{id}` → `/view`) and writes an asset
  manifest per [art-pipeline.md](art-pipeline.md) — music generation reuses
  the driver, not the texture prompts. *(Note: the texture script is being
  retired by [noisetex.md](noisetex.md) — revive its ComfyUI HTTP driver
  from git history for `gen-music.mjs`.)*

## 3. The dialog (`js/ui/properties.js`, new)

```
┌────────────────────────────────────┐
│ Properties                       ✕ │
│                                    │
│ GRAPHICS                           │
│ Preset        [Low][Medium][High]  │   ← applies a bundle, then individual
│ Antialiasing  [on/off]  (AO pass)  │      toggles override it
│ Water refl.   [on/off]  (mirror)   │
│ Resolution    [50–200 %] slider    │   ← pixel-ratio scale
│ View distance [near ———●— far]     │   ← fog distance
│                                    │
│ AUDIO                              │
│ Master  ▓▓▓▓▓▓▓░░░ 70 %            │
│ Music   ▓▓▓░░░░░░░ 40 %            │
│ SFX     ▓▓▓▓▓▓▓▓░░ 80 %            │
│                                    │
│ (applied live — no OK/Cancel)      │
└────────────────────────────────────┘
```

- **Live application**: every control writes through to the engine immediately
  (no apply/cancel round-trip). Presets just set the toggles underneath them.
- Keyboard shortcuts (Space = pause etc.) are suppressed while the dialog is
  open; pointer events on the dialog must not reach `buildtools` arbitration
  (same isolation the Share modal already needs).
- **Preset bundles** (each explains itself in a `title`):
  - *Low* — AO off, reflections off, resolution 75 %, short fog.
  - *Medium* — AO on, reflections off, resolution 100 % (today's look).
  - *High* — AO on, reflections on, resolution 100 %.
- Pure logic (defaults, clamping, preset bundles, migration of old/missing
  keys) lives in **`js/core/settings.js`** — Node-testable like
  `savegame.js`; the DOM dialog is a thin projection of the store.

## 4. Settings store (`js/core/settings.js`, new)

- Shape: `{ gfx: { preset, ao, waterRefl, resScale, fogDist }, audio: { master, music, sfx } }`.
- `get()/set(patch)` with change events so `main.js`, `properties.js` and
  `audio.js` all subscribe instead of polling.
- Persists to a **separate localStorage key** from the savegame, on every
  change (cheap, avoids losing tweaks on a crash).
- Share links / `?seed=N` ignore settings entirely (decision above). Tests:
  defaults, clamp, preset application, round-trip through a fake storage
  (`test/settings.test.mjs`, wired into `npm test`).

## 5. Audio engine (`js/ui/audio.js`, new, browser-only)

- **WebAudio graph**: `AudioContext` → master `GainNode` → { music gain,
  sfx gain }. Bus volumes bind to the settings store; master affects both.
- **Autoplay policy**: the context is created/resumed on the first user
  gesture (the ⚙ button click or any pointer-down) — browsers block audio
  before that. Until then the game is silently fine.
- **SFX via hooks**: one-shot buffer playback from `hooks` events
  (build commit, bulldoze, toast, trip-arrival chime). Rates capped per event
  type (a 4× speed day must not machine-gun arrival chimes). Buffers loaded
  from `assets/sfx/` (same manifest discipline as textures; can start as a
  couple of tiny generated WAVs).
- No sim changes: `traffic.js`/`demand.js` know nothing about audio — hooks
  only. Music playback is a looping `AudioBufferSourceNode` per track with
  the music bus gain; track choice can key off the in-game clock later (v2).

## 6. Background music via the ComfyUI pipeline

The art pipeline's contract is **generation happens offline with a local
ComfyUI; the game only ever loads finished assets**. Music keeps that
contract exactly.

- **`scripts/gen-music.mjs`** (new, mirrors `gen-textures.mjs`): drives the
  ComfyUI HTTP API with a text-to-music workflow (e.g. an ACE-Step /
  Stable-Audio-style workflow exported to `art/workflows/`), saves raw output
  to `assets/music/raw/`, then makes **game-ready seamless loops** in
  `assets/music/`: trim to whole bars at the loop length, short crossfade,
  encode (OGG), and append a manifest entry (prompt, model, workflow, seed,
  bpm, duration) per [art-pipeline.md](art-pipeline.md).
- **Track list v1**: 2–3 calm ambient loops (morning calm / midday bustle /
  evening), each 1–2 min. v1 picks one at random per session; v2 crossfades
  by the in-game clock (§10 time-of-day).
- **No local ComfyUI right now — that's fine by design.** The engine (S2)
  ships before any music exists and simply plays silence with the slider
  doing nothing visible. Two fallback options if generation stays
  unavailable, in order:
  1. Generate the tracks on a machine that has ComfyUI and commit the
     finished OGGs (assets are the deliverable, not the server).
  2. A tiny procedural WebAudio ambient pad (slow filtered chords, no
     assets) as a stopgap — only if the game needs *something* audible.
- Prompt/seed discipline as with textures: low-contrast, unobtrusive,
  loopable, no vocals; keep every generation in the manifest so a track can
  be regenerated or replaced deterministically.

## 7. Integration notes

- `main.js` wires: settings store → renderer/AO/water/fog on change;
  audio engine init on first gesture; `properties.js` gets the same hooks
  objects the Share modal uses.
- The dialog is the only new DOM surface; `css/ui.css` gains `#propdialog`
  styled from the `#sharemodal` rules.
- Performance care: toggling AO rebuilds the composer pass chain; toggling
  water reflections swaps the water shader path (no mirror render target).
  Both are rare, user-initiated events — a one-frame hitch is acceptable,
  but verify at 8× with traffic up.
- **Nothing touches the z-fighting doctrine or render architecture** — these
  are renderer-level flags and gains, not scene graph changes.

## 8. Milestones

### S1 — Properties dialog + graphics settings
- [x] `js/core/settings.js` (defaults, clamp, presets, storage round-trip)
      + `test/settings.test.mjs`
- [x] ⚙ topbar button + `#propdialog` DOM (`properties.js`), live-apply,
      hotkey/pointer isolation, Esc/× close
- [x] Graphics knobs wired: AO toggle (pass-chain rebuild: N8AO ↔ RenderPass +
      OutputPass — keeps sRGB encode), water reflections (mirror pass skipped +
      uniforms zeroed, no shader recompile), resolution scale, fog distance;
      presets (low/medium/high, manual changes flip to `custom`).
      *(Tone mapping/exposure, specular + bump-map quality, volumetric fog +
      clouds remain open — they land with M5/noisetex.)*
- [x] Browser E2E: open dialog, flip toggles → renderer state changes with
      zero console errors; settings survive a reload (test/browser.test.mjs §15)

### S2 — Audio engine + SFX
- [x] `js/ui/audio.js`: context on first gesture, buses, volume binding
- [x] `js/core/settings.js` + ⚙ dialog with the three volume sliders
- [x] First SFX set (build commit, bulldoze, toast, arrival chime) with
      per-event rate caps — assets synthesized by `scripts/gen-sfx.mjs`
      (procedural DSP; ACE-Step attempts rejected by the owner), hooks:
      buildtools `onAction`, hud `onToast`, trip-arrival detection in the
      frame loop
- [x] Browser E2E: no errors with the context blocked (headless CI); audible
      assertion isn't possible headless — seam/seamlessness checked by ear

### S3 — Background music (pipeline-dependent)
- [x] `scripts/gen-music.mjs` + exported ComfyUI music workflow + manifest
      (`art/workflows/acestep15-music.json`, ACE-Step 1.5; see [music.md](music.md))
- [x] 4 seamless loops encoded into `assets/music/` + `playlist.json`
      (seam check passed by ear; 4 more candidates in review)
- [x] Playlist logic in `audio.js` (random pick v1, clock crossfade v2);
      engine verified silent-and-correct with no music files present

## 9. Risks / open questions

1. **Autoplay policy edge cases**: if the first gesture is a build drag,
   the context resume must not swallow pointer events — resume is async and
   side-effect-free, but verify.
2. **Loop seams** are the classic generated-music failure — trimming to bar
   boundaries + crossfade is mandatory; listen on headphones before shipping.
3. **Music-generation model availability** in ComfyUI is uncertain (audio
   nodes are newer than SDXL); the pipeline doc should record which workflow
   actually works, same as the texture set does.
4. **AO toggle + composer**: removing N8AO from the chain must keep SMAA
   functional (it needs the composer intact) — wire the pass chain rebuild
   carefully, not just `pass.enabled`.
5. Volume UX: per-bus meters (level indicators) would be nice-to-have; skip
   in v1, sliders only.
6. Should graphics settings live in share links for bug reproducibility
   (frame-diff tests)? Current decision: no — visual bug reports come with
   the `?seed=N` layout, and preset affects pixels, not sim state.
