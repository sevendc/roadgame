#!/usr/bin/env node
// gen-music.mjs — generate background music + UI SFX with the local ComfyUI
// (ACE-Step 1.5) and turn them into game-ready seamless loops.
// See doc/settings.md §6 and doc/music.md.
//
// Usage:
//   node scripts/gen-music.mjs list
//   node scripts/gen-music.mjs gen [--track <id>] [--codes on|off] [--seed N] [--model turbo|xl]
//   node scripts/gen-music.mjs review                (rebuild review/index.html)
//   node scripts/gen-music.mjs finalize [--track <id>]   (after approval: copy to assets/ + manifest)
//
// Talks to the local ComfyUI HTTP API (no deps, Node 18+):
//   POST /prompt -> queue the workflow
//   GET  /history/{id} -> poll until done
//   GET  /view -> download the 320k MP3 raw output
// Post-processing uses ffmpeg (PATH): bar-trim + seam crossfade + loudnorm,
// encoded to OGG Opus for the game.
//
// Review gate: `gen` writes ONLY into review/ (gitignored). Nothing lands in
// assets/ or the manifest until `finalize` is run after listening/approval.

import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW = path.join(ROOT, 'review');
const RAWDIR = path.join(REVIEW, 'raw');
const COMFY = process.env.COMFY_URL || 'http://127.0.0.1:8188';
const CLIENT = 'gen-music';
const WF = path.join(ROOT, 'art', 'workflows', 'acestep15-music.json');
const POLL_MS = 3000;
const POLL_MAX = 60 * 30 * 1000; // 30 min per asset (codes-LLM + XL can be slow)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[gen-music]', ...a);
const die = (msg) => { console.error('[gen-music] ERROR:', msg); process.exit(1); };

// ---- track / sfx definitions -------------------------------------------------
// Music: loop = (bars-1) bars at bpm in 4/4; generated (bars+4) bars, last bar
//        crossfaded over the first. Seeds chosen so every track is deterministic.
const TRACKS = [
  {
    id: 'music-menu', kind: 'music', title: 'Settle In', bpm: 80, bars: 30, keyscale: 'A minor', seed: 20261201,
    tags: 'calm instrumental lofi hip hop, warm rhodes electric piano chords, gentle brushed drum groove, soft vinyl texture, mellow walking bass, inviting and unhurried, minimal arrangement, instrumental, no vocals',
  },
  {
    id: 'music-morning', kind: 'music', title: 'Morning Calm', bpm: 78, bars: 30, keyscale: 'C major', seed: 20261202,
    tags: 'gentle instrumental lofi, soft electric piano chords, light swung drums, warm sub bass, airy optimistic morning feel, sparse and easygoing, instrumental, no vocals',
  },
  {
    id: 'music-midday', kind: 'music', title: 'Midday Bustle', bpm: 88, bars: 34, keyscale: 'D minor', seed: 20261203,
    tags: 'mellow instrumental chillhop, jazzy electric piano, laid-back boom bap drums, melodic bassline, subtle marimba accents, comfortable daytime bustle, instrumental, no vocals',
  },
  {
    id: 'music-evening', kind: 'music', title: 'Evening Dusk', bpm: 72, bars: 27, keyscale: 'G minor', seed: 20261204,
    tags: 'slow warm instrumental lofi, dusky synth pads, mellow clean guitar melody, soft brushed drums, relaxed dusk atmosphere, introspective and calm, instrumental, no vocals',
  },
  {
    id: 'music-choir-dawn', kind: 'music', title: 'Choir Dawn', bpm: 76, bars: 30, keyscale: 'F major', seed: 20261205,
    tags: 'gentle instrumental lofi, soft felt piano chords, light brushed drums, warm bass, distant ethereal wordless choir pads low in the background, hopeful morning glow, instrumental lead, no lead vocals, no words',
    lyrics: '[Instrumental — no lead vocals]\n[Choir — soft wordless aahs, distant, low in the mix, throughout]\n',
  },
  {
    id: 'music-choir-dusk', kind: 'music', title: 'Choir Dusk', bpm: 70, bars: 27, keyscale: 'Bb major', seed: 20261206,
    tags: 'slow warm instrumental lofi, dusky pads, mellow electric piano, soft brushed drums, distant warm wordless choir humming in the background, peaceful golden-hour dusk, instrumental lead, no lead vocals, no words',
    lyrics: '[Instrumental — no lead vocals]\n[Choir — soft wordless hummed pads, distant, low in the mix, throughout]\n',
  },
  {
    id: 'music-breeze', kind: 'music', title: 'Breeze', bpm: 84, bars: 32, keyscale: 'G major', seed: 20261207,
    tags: 'light instrumental lofi, fingerpicked acoustic guitar melody, soft shaker and rimshot groove, warm upright bass, breezy easygoing afternoon, instrumental, no vocals',
  },
  {
    id: 'music-nightfall', kind: 'music', title: 'Nightfall', bpm: 66, bars: 26, keyscale: 'E minor', seed: 20261208,
    tags: 'calm instrumental ambient lofi, sparse felt piano notes, deep soft pads, minimal gentle percussion, quiet nighttime stillness, spacious, instrumental, no vocals',
  },
];

const barSec = (bpm) => 240 / bpm; // 4/4
const loopSec = (t) => (t.bars - 1) * barSec(t.bpm);
const genSec = (t) => (t.kind === 'music' ? (t.bars + 4) * barSec(t.bpm) : t.duration + 2);

// ---- args ---------------------------------------------------------------------
const argv = process.argv.slice(2);
const cmd = argv.shift();
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i === -1) return def;
  argv.splice(i, 1);
  return argv[i] !== undefined ? argv.splice(i, 1)[0] : true;
};
if (!cmd) die(`usage: node scripts/gen-music.mjs <list|gen|review|finalize> [options]`);

const sel = opt('--track', 'all');
const CODES = opt('--codes', 'off') !== 'off';
const seedOverride = (() => { const v = opt('--seed', null); return v == null ? null : Number(v); })();
const modelSel = opt('--model', 'xl');
const MODEL = modelSel === 'turbo' ? 'acestep_v1.5_turbo.safetensors' : 'acestep_v1.5_xl_sft_bf16.safetensors';
const STEPS = modelSel === 'turbo' ? 28 : 50;

const targets = sel === 'all' ? TRACKS : TRACKS.filter((t) => t.id === sel);
if (targets.length === 0) die(`unknown track '${sel}' — see: node scripts/gen-music.mjs list`);

// ---- ffmpeg helpers -----------------------------------------------------------
function runFfmpeg(args, what) {
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'buffer' });
  if (r.status !== 0) die(`ffmpeg ${what} failed:\n${r.stderr?.toString() || '(no stderr)'}`);
}
function probeDuration(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
  const d = parseFloat((r.stdout || '').trim());
  return Number.isFinite(d) ? d : 0;
}

// ---- comfy helpers ------------------------------------------------------------
async function comfyUp() {
  let res;
  try { res = await fetch(`${COMFY}/system_stats`); } catch { return false; }
  return res.ok;
}
function substitute(obj, tokens) {
  if (typeof obj === 'string') {
    const exact = obj.match(/^\{\{(\w+)\}\}$/);
    if (exact && exact[1] in tokens) return tokens[exact[1]];
    return obj.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in tokens ? String(tokens[k]) : `{{${k}}}`));
  }
  if (Array.isArray(obj)) return obj.map((v) => substitute(v, tokens));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = substitute(v, tokens);
    return out;
  }
  return obj;
}

async function generate(track, opts) {
  if (!(await comfyUp())) die(`ComfyUI not reachable at ${COMFY}`);
  const seed = opts.seed ?? track.seed;
  const seconds = genSec(track);
  const tokens = {
    MODEL, TAGS: track.tags, LYRICS: track.lyrics ?? '', SEED: seed,
    BPM: track.bpm, DURATION: seconds, SECONDS: seconds,
    KEYSCALE: track.keyscale, CODES: opts.codes, STEPS, NAME: track.id,
  };
  const graph = substitute(JSON.parse(readFileSync(WF, 'utf8')), tokens);
  delete graph.$comment;

  const res = await fetch(`${COMFY}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: CLIENT }),
  });
  if (!res.ok) die(`queue failed: ${res.status} ${await res.text()}`);
  const { prompt_id: promptId } = await res.json();
  log(`${track.id}: queued ${promptId} (seed ${seed}, ${seconds.toFixed(1)}s audio, model ${MODEL}, codes ${opts.codes ? 'on' : 'off'})`);

  const started = Date.now();
  for (;;) {
    if (Date.now() - started > POLL_MAX) die(`${track.id}: timed out after 30 min`);
    await sleep(POLL_MS);
    const h = await fetch(`${COMFY}/history/${promptId}`);
    const hist = (await h.json())[promptId];
    if (!hist) { process.stdout.write('.'); continue; }
    if (hist.status?.status_str === 'error') die(`${track.id}: ComfyUI error:\n${JSON.stringify(hist.status, null, 2)}`);
    const outNode = hist.outputs?.['10'];
    const entry = outNode?.audio?.[0] ?? outNode?.images?.[0];
    if (!entry) continue;

    const view = await fetch(`${COMFY}/view?filename=${encodeURIComponent(entry.filename)}&subfolder=${encodeURIComponent(entry.subfolder)}&type=${entry.type}`);
    if (!view.ok) die(`${track.id}: download failed: ${view.status}`);
    const rawPath = path.join(RAWDIR, `${track.id}-raw.mp3`);
    writeFileSync(rawPath, Buffer.from(await view.arrayBuffer()));
    log(`${track.id}: raw downloaded (${(((Date.now() - started) / 1000) | 0)}s) -> ${path.relative(ROOT, rawPath)}`);
    return { rawPath, seed };
  }
}

// ---- post-processing -----------------------------------------------------------
function postMusic(track, rawPath, outOgg) {
  const bar = barSec(track.bpm);
  const N = track.bars;
  const d = bar; // crossfade = one bar
  const genTrim = N * bar; // usable material: bars 1..N of (N+4) generated
  // Loop = bars 2..N-1, then a seam bar blending bar N (fade out) with bar 1
  // (fade in). When looped, the seam bar ends exactly where bar 2 begins.
  const fc = [
    `[0:a]aresample=48000:resampler=soxr,atrim=0:${genTrim.toFixed(4)},asetpts=PTS-STARTPTS,asplit=3[m][h][t]`,
    `[m]atrim=${bar.toFixed(4)}:${((N - 1) * bar).toFixed(4)},asetpts=PTS-STARTPTS[mid]`,
    `[h]atrim=0:${bar.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${d.toFixed(4)}:curve=tri[hi]`,
    `[t]atrim=${((N - 1) * bar).toFixed(4)}:${(N * bar).toFixed(4)},asetpts=PTS-STARTPTS,afade=t=out:st=0:d=${d.toFixed(4)}:curve=tri[lo]`,
    `[hi][lo]amix=inputs=2:duration=first:normalize=0[seam]`,
    `[mid][seam]concat=n=2:v=0:a=1,loudnorm=I=-18:TP=-2:LRA=11[out]`,
  ].join(';');
  runFfmpeg(['-i', rawPath, '-filter_complex', fc, '-map', '[out]', '-ar', '48000', '-c:a', 'libopus', '-b:a', '96k', outOgg], track.id);
  // seam check preview: the loop played 3x back to back
  runFfmpeg(['-stream_loop', '2', '-i', outOgg, '-ar', '48000', '-c:a', 'libopus', '-b:a', '96k', outOgg.replace('.ogg', '-seam.ogg')], `${track.id} seamcheck`);
}

// ---- review page -----------------------------------------------------------------
function buildReview() {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rows = TRACKS.map((t) => {
    const meta = existsSync(path.join(REVIEW, `${t.id}.meta.json`)) ? JSON.parse(readFileSync(path.join(REVIEW, `${t.id}.meta.json`), 'utf8')) : null;
    const files = existsSync(path.join(REVIEW, `${t.id}.ogg`)) || null;
    if (!files) return '';
    const loop = t.kind === 'music' ? (loopSec(t)).toFixed(1) : 'n/a';
    return `<section class="${t.kind}">
  <h3>${t.id} <small>${meta ? `seed ${meta.seed} · ${t.bpm} bpm · ${t.keyscale} · loop ${loop}s · ${meta.model.replace('.safetensors', '')} · codes ${meta.codes ? 'on' : 'off'}` : ''}</small></h3>
  <p class="tags">${esc(t.tags)}</p>
  <p><audio controls loop src="${t.id}.ogg"></audio>
     ${t.kind === 'music' ? `<audio controls src="${t.id}-seam.ogg" title="seam check: 3 consecutive loops"></audio><span class="hint">↑ 3× back-to-back — listen for the seam</span>` : ''}</p>
</section>`;
  }).join('\n');
  writeFileSync(path.join(REVIEW, 'index.html'), `<!doctype html>
<meta charset="utf-8"><title>gen-music review</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; max-width: 860px; margin: 2rem auto; padding: 0 1rem; color: #222; background: #fafafa; }
  h1 { font-size: 1.3rem; } h3 { margin: 0 0 .3rem; } h3 small { font-weight: 400; color: #777; }
  section { background: #fff; border: 1px solid #e2e2e2; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  section.music { border-left: 4px solid #3f789e; } section.sfx { border-left: 4px solid #b8863f; }
  .tags { color: #555; font-size: .85rem; margin: .2rem 0 .6rem; }
  .hint { color: #999; font-size: .8rem; margin-left: .5rem; }
  audio { width: min(400px, 100%); }
</style>
<h1>gen-music review — ${new Date().toISOString().slice(0, 10)}</h1>
<p>Music = 1-bar seam crossfade, loudnorm −18 LUFS, OGG Opus 96k. SFX = peak −20 LUFS, Opus 64k.<br>
Approve → <code>node scripts/gen-music.mjs finalize</code> copies into assets/ + manifest.</p>
${rows}`);
  log(`review page -> ${path.relative(ROOT, path.join(REVIEW, 'index.html'))}`);
}

// ---- commands -------------------------------------------------------------------
if (cmd === 'list') {
  for (const t of TRACKS) {
    const extra = t.kind === 'music' ? `${t.bars} bars -> ${(loopSec(t)).toFixed(1)}s loop, gen ${(genSec(t)).toFixed(1)}s` : `${t.duration}s one-shot`;
    console.log(`${t.id.padEnd(15)} ${t.kind.padEnd(5)} ${t.bpm}bpm ${t.keyscale.padEnd(8)} ${extra}`);
  }
} else if (cmd === 'gen') {
  mkdirSync(RAWDIR, { recursive: true });
  mkdirSync(REVIEW, { recursive: true });
  for (const t of targets) {
    const { rawPath, seed } = await generate(t, { codes: CODES, seed: seedOverride });
    const out = path.join(REVIEW, `${t.id}.ogg`);
    if (t.kind !== 'music') die('SFX moved to scripts/gen-sfx.mjs (procedural)');
    postMusic(t, rawPath, out);
    writeFileSync(path.join(REVIEW, `${t.id}.meta.json`), JSON.stringify({
      id: t.id, seed, model: MODEL, codes: CODES, steps: STEPS,
      bpm: t.bpm, bars: t.bars ?? null, keyscale: t.keyscale, workflow: 'workflows/acestep15-music.json',
      raw: path.relative(ROOT, rawPath), processed: path.relative(ROOT, out), date: new Date().toISOString().slice(0, 10),
    }, null, 2));
    log(`${t.id}: done -> ${path.relative(ROOT, out)}`);
  }
  buildReview();
} else if (cmd === 'review') {
  buildReview();
} else if (cmd === 'finalize') {
  const manifestPath = path.join(ROOT, 'art', 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const t of targets) {
    const metaPath = path.join(REVIEW, `${t.id}.meta.json`);
    if (!existsSync(metaPath)) die(`${t.id}: no review output — run gen first`);
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const destDir = path.join(ROOT, 'assets', t.kind);
    mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, `${t.id.replace(/^(music|sfx)-/, '')}.ogg`);
    copyFileSync(path.join(REVIEW, `${t.id}.ogg`), dest);
    manifest.assets = manifest.assets.filter((a) => a.id !== t.id);
    manifest.assets.push({
      id: t.id, type: t.kind, tags: t.tags,
      model: meta.model, workflow: meta.workflow, seed: meta.seed,
      params: {
        bpm: t.bpm, timesignature: '4', keyscale: t.keyscale,
        bars: t.bars ?? null, loop_seconds: +(loopSec(t)).toFixed(2), steps: meta.steps, cfg: 7, shift: 3,
        encoder_cfg_scale: 2, temperature: 0.85, codes: meta.codes,
        processing: t.kind === 'music' ? 'bar-trim + 1-bar seam crossfade + loudnorm -18 LUFS' : 'silence-trim + loudnorm -20 LUFS + 80ms fade-out',
      },
      raw: meta.raw, processed: path.relative(ROOT, dest), status: 'final',
      date: meta.date, notes: 'reviewed by ear before finalize',
    });
    log(`${t.id}: -> ${path.relative(ROOT, dest)}`);
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  // refresh the game-facing playlist (audio.js fetches this; missing file = silence)
  const titleOf = (id) => TRACKS.find((t) => t.id === id)?.title ?? id.replace(/^music-/, '').replace(/-/g, ' ');
  const playlist = manifest.assets.filter((a) => a.type === 'music')
    .map((a) => ({ id: a.id, title: titleOf(a.id), file: `assets/music/${path.basename(a.processed)}` }));
  writeFileSync(path.join(ROOT, 'assets', 'music', 'playlist.json'), JSON.stringify(playlist, null, 2) + '\n');
  log(`playlist -> assets/music/playlist.json (${playlist.length} tracks)`);
} else die(`unknown command '${cmd}'`);
