# Music & SFX Pipeline

How the game's audio assets are produced. Status: **first 4 music tracks
finalized in `assets/music/`; 4 more + procedural SFX in review** — nothing new
is committed until the loop seams / sounds pass an ear check. Last updated:
2026-12-31.
Playback (WebAudio buses + ⚙ dialog, settings.md S2 partial) is wired: music
plays a random looping track at a LOW default volume (master 70 % × music 40 %)
after the first user gesture; slider live-applies via `js/core/settings.js`.

## Direction

Calm, low-contrast, instrumental lo-fi / soft chillhop that fits the muted
low-poly look (doc/plan.md §10): warm keys, light percussion, nothing fighting
the UI or the sim. No vocals anywhere. Tracks must survive endless looping —
that constraint dominates every prompt and processing choice.

## Track list

| id | role | bpm / key | loop |
|---|---|---|---|
| `music-menu` | title/menu — settle-in mood | 80 / A minor | ~87 s (30 bars) |
| `music-morning` | calm focus | 78 / C major | ~89 s (30 bars) |
| `music-midday` | a touch more motion | 88 / D minor | ~90 s (34 bars) |
| `music-evening` | winding down | 72 / G minor | ~87 s (27 bars) |
| `music-choir-dawn` | hopeful morning, distant wordless choir pads | 76 / F major | ~92 s (30 bars) |
| `music-choir-dusk` | golden-hour calm, warm choir hum in the background | 70 / B♭ major | ~89 s (27 bars) |
| `music-breeze` | breezy acoustic-guitar afternoon | 84 / G major | ~89 s (32 bars) |
| `music-nightfall` | quiet night — sparse felt piano + pads | 66 / E minor | ~91 s (26 bars) |

The first four are **finalized** (owner-approved). The bottom four were
generated with the audio-codes LLM on (finals quality) and await the same
review; `finalize` copies them and refreshes `assets/music/playlist.json`,
which is what the game fetches. v1 playlist: one music track picked at random
per session (settings.md §6); clock-keyed crossfade is v2.

## SFX (procedural, not ACE-Step)

ACE-Step proved wrong-tempered for percussive UI one-shots (owner rejected the
attempts), so the four SFX are **synthesized offline** by
`scripts/gen-sfx.mjs` — plain DSP (shaped envelopes, one-pole filters,
feedback smear) → WAV → ffmpeg → OGG Opus 64k, then `finalize` →
`assets/sfx/` + manifest. Deterministic, no model, no server. Playback wiring
(hooks + rate caps in `js/ui/audio.js` `sfx()`; `SFX_MIN_GAP_MS`) lands with
the rest of settings.md S2.

## How it's made

**Model**: ComfyUI's native **ACE-Step 1.5** — `acestep_v1.5_xl_sft_bf16`
(diffusion), DualCLIP `qwen_0.6b` + `qwen_4b` (type `ace`), `ace_1.5_vae`,
euler/simple 50 steps cfg 7 via `ModelSamplingAuraFlow` shift 3, encoder
`cfg_scale 2 / temperature 0.85 / top_p 1`. The `generate_audio_codes` LLM
(better quality, much slower) is **on for committed finals only**, off during
iteration. Workflow template (API format): `art/workflows/acestep15-music.json`,
topology mirroring the proven `audio_ace_step1_5_xl_sft` user workflow.

**`scripts/gen-music.mjs`** drives the ComfyUI HTTP API (`/prompt` →
`/history/{id}` → `/view`, same driver pattern as the retired texture script)
and post-processes with ffmpeg:

- **Music**: generates `(bars + 4)` bars, trims to `bars`, builds the loop from
  bars 2..N−1 plus a **one-bar seam crossfade** (bar N fades out over bar 1
  fading in) so the wrap point never snaps; loudnorm −18 LUFS; OGG Opus 96k
  stereo (~1 MB/track). Opus chosen over MP3 for gapless browser looping
  (Chrome/Firefox target; Safari's OGG-Opus support is the known caveat).
- Raw 320k MP3s land in `review/raw/`; processed previews + a `*-seam.ogg`
  (loop ×3, to hear the seam) land in `review/` with a `review/index.html`
  player. `review/` is gitignored.

## Commands

```bash
node scripts/gen-music.mjs list                        # what exists
node scripts/gen-music.mjs gen --track music-morning   # one track
node scripts/gen-music.mjs gen --codes on              # finals-quality pass
node scripts/gen-music.mjs review                      # rebuild review player
node scripts/gen-music.mjs finalize --track music-menu # approved → assets/ + manifest + playlist.json
node scripts/gen-sfx.mjs                               # procedural SFX set → review/sfx/
node scripts/gen-sfx.mjs finalize                      # approved → assets/sfx/ + manifest
```

`gen` writes **only** into `review/` — nothing touches the repo until
`finalize` (the review gate) copies finals into `assets/music/` / `assets/sfx/`
and appends manifest entries (prompt, model, seed, bpm, processing) to
`art/manifest.json`, so every track stays regenerable. Requires `ffmpeg` on
PATH and the ComfyUI server up (`COMFY_URL` overrides `http://127.0.0.1:8188`).

## Prompts / seed discipline

Same as the texture set: fixed per-asset seeds (202612xx music, 202613xx SFX),
unobtrusive tags ending in `instrumental, no vocals`, no "loop/seamless" words
in prompts (looping is structural — bar-aligned trim + crossfade). Every
generation is recorded in the manifest; a track can be regenerated
deterministically or superseded with a history entry.

## Known risks (settings.md §9)

- Loop seams are the classic generated-music failure — the seam-check preview
  is mandatory listening before finalize.
- ACE-Step at ~90 s can drift from the requested bar grid; the crossfade masks
  small drift, but if a seam pulses, regenerate (new seed) rather than tune.
- SFX from a music model is the shakiest bet — a chime/blip works well,
  percussive taps less so; fallback is the procedural WebAudio stopgap from
  settings.md §6 fallback #2.
