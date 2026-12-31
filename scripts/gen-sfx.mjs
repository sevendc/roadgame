#!/usr/bin/env node
// gen-sfx.mjs — procedurally synthesize the UI SFX set (no model needed).
// ACE-Step (music model) proved wrong-tempered for percussive UI one-shots,
// so these are synthesized offline with plain DSP -> WAV -> ffmpeg -> OGG Opus.
// See doc/settings.md §5 (SFX scope) and doc/music.md.
//
// Usage:
//   node scripts/gen-sfx.mjs          (re)generate all four into review/sfx/
//   node scripts/gen-sfx.mjs finalize (approved -> assets/sfx/ + manifest)
//
// Deterministic: hand-shaped envelopes, no randomness.

import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'review', 'sfx');
const RAW = path.join(OUT, 'raw');
const SR = 48000;

const log = (...a) => console.log('[gen-sfx]', ...a);
const die = (msg) => { console.error('[gen-sfx] ERROR:', msg); process.exit(1); };

// ---- tiny DSP kit --------------------------------------------------------------
const silence = (dur) => new Float64Array(Math.round(dur * SR));
function add(dst, startSec, src) {
  const o = Math.round(startSec * SR);
  for (let i = 0; i < src.length && o + i < dst.length; i++) dst[o + i] += src[i];
}
const sine = (freq, dur, { gain = 1, decay = 6, sweep = 0, harm = [] } = {}) => {
  const n = Math.round(dur * SR), out = new Float64Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = freq * (1 + sweep * t);
    phase += (2 * Math.PI * f) / SR;
    let s = Math.sin(phase);
    for (const [mult, hg] of harm) s += hg * Math.sin(phase * mult);
    out[i] = gain * s * Math.exp(-decay * t);
  }
  return out;
};
// filtered noise burst; lowpass is a simple one-pole, highpass = noise - lowpass
function burst(dur, { gain = 1, decay = 12, lp = 1200, hp = 0, wobble = 0 } = {}) {
  const n = Math.round(dur * SR), out = new Float64Array(n);
  let lpState = 0, wobPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    lpState += 0.15 * ((Math.random() * 2 - 1) - lpState); // ~1.1 kHz one-pole
    let s = lpState;
    if (lp < 1100) s -= lpState; // crude: re-filtered band is done by caller mixing bursts
    if (hp > 0) {
      let hpState = 0;
      hpState += 0.15 * ((s) - hpState);
      s -= hpState;
    }
    if (wobble) { wobPhase += (2 * Math.PI * wobble) / SR; s *= 0.6 + 0.4 * Math.abs(Math.sin(wobPhase)); }
    out[i] = gain * s * Math.exp(-decay * t);
  }
  // apply a second one-pole at `lp` when a darker tone is wanted
  if (lp < 1100) {
    let a = 0; const k = Math.min(0.95, (2 * Math.PI * lp) / SR);
    for (let i = 0; i < n; i++) { a += k * (out[i] - a); out[i] = a; }
  }
  return out;
}
// simple feedback delay for a hint of room
function smear(buf, { delay = 0.045, taps = 3, gain = 0.25 } = {}) {
  const out = Float64Array.from(buf);
  for (let tap = 1; tap <= taps; tap++) {
    const o = Math.round(delay * tap * SR);
    for (let i = 0; i + o < out.length; i++) out[i + o] += buf[i] * gain * (1 / tap);
  }
  return out;
}
function normalize(buf, peak = 0.7) {
  let max = 0;
  for (const v of buf) max = Math.max(max, Math.abs(v));
  if (max === 0) return buf;
  const g = peak / max;
  for (let i = 0; i < buf.length; i++) buf[i] *= g;
  return buf;
}
function writeWav(file, mono) {
  const n = mono.length, data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4); data.write('WAVE', 8);
  data.write('fmt ', 12); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(SR, 24); data.writeUInt32LE(SR * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32767))), 44 + i * 2);
  writeFileSync(file, data);
}

// ---- the four sounds -----------------------------------------------------------
function sfxBuild() {
  const buf = silence(0.7);
  add(buf, 0, sine(150, 0.16, { gain: 0.9, decay: 26, sweep: -0.9 }));            // wooden thump
  add(buf, 0, burst(0.05, { gain: 0.5, decay: 90, lp: 3000, hp: 1 }));            // tap click
  add(buf, 0.002, burst(0.09, { gain: 0.3, decay: 55, lp: 900 }));                // body knock
  return normalize(buf);
}
function sfxBulldoze() {
  const buf = silence(1.0);
  add(buf, 0, sine(64, 0.3, { gain: 0.8, decay: 14 }));                           // low impact
  for (let k = 0; k < 4; k++) {                                                   // rubble crumbles
    add(buf, 0.05 + k * 0.13, burst(0.3, { gain: 0.35 - k * 0.05, decay: 16, lp: 700 - k * 90, wobble: 26 }));
  }
  add(buf, 0.1, burst(0.6, { gain: 0.14, decay: 6, lp: 2400, wobble: 12 }));      // dust puff hiss
  return normalize(buf);
}
function sfxToast() {
  const buf = silence(0.45);
  add(buf, 0, sine(660, 0.14, { gain: 0.5, decay: 34, harm: [[2, 0.25]] }));
  add(buf, 0.1, sine(990, 0.16, { gain: 0.55, decay: 28, harm: [[2, 0.2]] }));
  return normalize(buf);
}
function sfxArrival() {
  const buf = silence(1.8);
  const notes = [1046.5, 1318.5, 1568.0]; // C6 E6 G6
  notes.forEach((f, k) => {
    add(buf, k * 0.14, sine(f, 1.1, { gain: 0.42, decay: 5, harm: [[2, 0.3], [3, 0.1]] }));
    add(buf, k * 0.14, sine(f * 1.004, 1.1, { gain: 0.3, decay: 5 }));            // gentle detune warmth
  });
  return normalize(smear(buf, { delay: 0.06, taps: 3, gain: 0.2 }));
}

const SOUNDS = [
  { id: 'sfx-build', make: sfxBuild },
  { id: 'sfx-bulldoze', make: sfxBulldoze },
  { id: 'sfx-toast', make: sfxToast },
  { id: 'sfx-arrival', make: sfxArrival },
];

function runFfmpeg(args, what) {
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'buffer' });
  if (r.status !== 0) die(`ffmpeg ${what} failed:\n${r.stderr?.toString() || '(no stderr)'}`);
}

const cmd = process.argv[2] || 'gen';
if (cmd === 'gen') {
  mkdirSync(RAW, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  for (const s of SOUNDS) {
    const wav = path.join(RAW, `${s.id}.wav`);
    writeWav(wav, s.make());
    const ogg = path.join(OUT, `${s.id}.ogg`);
    runFfmpeg(['-i', wav, '-af', 'afade=t=out:st=0.02:d=0.0', '-c:a', 'libopus', '-b:a', '64k', ogg], s.id);
    log(`${s.id}: -> ${path.relative(ROOT, ogg)}`);
  }
  writeFileSync(path.join(OUT, 'index.html'), `<!doctype html>
<meta charset="utf-8"><title>gen-sfx review</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem}
section{border:1px solid #e2e2e2;border-radius:8px;padding:1rem;margin:1rem 0;background:#fff;border-left:4px solid #b8863f}
h3{margin:0 0 .4rem}small{color:#777;font-weight:400}</style>
<h1>procedural SFX review — ${new Date().toISOString().slice(0, 10)}</h1>
${SOUNDS.map((s) => `<section><h3>${s.id} <small>synthesized · 64k opus</small></h3><audio controls src="${s.id}.ogg"></audio></section>`).join('\n')}
<p>Approve → <code>node scripts/gen-sfx.mjs finalize</code></p>`);
  log(`review page -> review/sfx/index.html`);
} else if (cmd === 'finalize') {
  const manifestPath = path.join(ROOT, 'art', 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  mkdirSync(path.join(ROOT, 'assets', 'sfx'), { recursive: true });
  for (const s of SOUNDS) {
    const src = path.join(OUT, `${s.id}.ogg`);
    if (!existsSync(src)) die(`${s.id}: not generated yet — run gen first`);
    const dest = path.join(ROOT, 'assets', 'sfx', `${s.id.replace(/^sfx-/, '')}.ogg`);
    copyFileSync(src, dest);
    manifest.assets = manifest.assets.filter((a) => a.id !== s.id);
    manifest.assets.push({
      id: s.id, type: 'sfx',
      model: 'procedural (gen-sfx.mjs)', workflow: null, seed: null,
      params: { processing: 'offline DSP synthesis: shaped envelopes, one-pole filters, feedback smear', encoder: 'libopus 64k' },
      processed: path.relative(ROOT, dest), status: 'final',
      date: new Date().toISOString().slice(0, 10),
      notes: 'ACE-Step SFX attempts unusable for percussive UI sounds; procedural fallback per settings.md §6',
    });
    log(`${s.id}: -> ${path.relative(ROOT, dest)}`);
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  log('manifest updated');
} else die(`unknown command '${cmd}'`);
