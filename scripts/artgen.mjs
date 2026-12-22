#!/usr/bin/env node
// artgen.mjs — regen driver for the local ComfyUI art pipeline.
// See doc/art-pipeline.md.
//
// Usage:
//   node scripts/artgen.mjs <asset-id> [<asset-id> ...]
//   node scripts/artgen.mjs all-textures
//   node scripts/artgen.mjs tex-asphalt-worn --seed 42
//
// Talks to the local ComfyUI HTTP API (no deps, Node 18+):
//   POST /prompt  -> queue the workflow
//   GET  /history -> poll until done
//   GET  /view    -> download result into art/raw/ (+ copy to game-ready path)

import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = path.join(ROOT, 'art');
const COMFY = process.env.COMFY_URL || 'http://127.0.0.1:8188';
const CLIENT = 'artgen';
const POLL_MS = 2000;
const POLL_MAX = 600; // 20 min per asset

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[artgen]', ...a);
const die = (msg) => { console.error('[artgen] ERROR:', msg); process.exit(1); };

// ---- args ------------------------------------------------------------------
const argv = process.argv.slice(2);
const seedOverride = (() => {
  const i = argv.indexOf('--seed');
  if (i === -1) return null;
  const v = Number(argv[i + 1]);
  argv.splice(i, 2);
  return Number.isFinite(v) ? Math.trunc(v) >>> 0 : null;
})();

const manifestPath = path.join(ART, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

let ids = argv;
if (ids.length === 0) die('usage: node scripts/artgen.mjs <asset-id|all-textures> [--seed N]');
if (ids.length === 1 && ids[0] === 'all-textures') {
  ids = manifest.assets.filter((a) => a.type === 'texture').map((a) => a.id);
}

// ---- helpers ----------------------------------------------------------------
async function comfyUp() {
  let res;
  try { res = await fetch(`${COMFY}/system_stats`); } catch { return false; }
  return res.ok;
}

// Substitute {{TOKEN}} placeholders in the workflow template.
// A string that is exactly one token gets the typed value; mixed strings get
// the value interpolated as text.
function buildGraph(entry) {
  const wf = JSON.parse(readFileSync(path.join(ART, entry.workflow), 'utf8'));
  // ComfyUI requires every top-level entry to be a node object; drop comments etc.
  for (const k of Object.keys(wf)) {
    const n = wf[k];
    if (!n || typeof n !== 'object' || !n.inputs) delete wf[k];
  }
  const vars = {
    MODEL: entry.model,
    UPSCALE_MODEL: entry.upscale?.model ?? '',
    PROMPT: entry.prompt,
    NEG: entry.negative,
    SEED: seedOverride ?? entry.seed,
    STEPS: entry.params.steps,
    CFG: entry.params.cfg,
    SAMPLER: entry.params.sampler,
    SCHEDULER: entry.params.scheduler,
    W: entry.params.width,
    H: entry.params.height,
    OUT: entry.upscale?.out_size ?? entry.params.width,
    OUT2: (entry.upscale?.out_size ?? entry.params.width) * 2,
    MW: 64, // seam-cross strip width (px) for the offset+inpaint tiling workflow
    MX: (entry.params.width - 64) / 2,
    HW: entry.params.width / 2, // half-size crops for the wrapped offset
    SEED2: (seedOverride ?? entry.seed) * 16807 % 2147483647, // derived seed for the inpaint pass
    ID: entry.id,
  };
  const tokenRe = /\{\{(\w+)\}\}/g;
  for (const node of Object.values(wf)) {
    if (!node || typeof node !== 'object' || !node.inputs) continue; // doc/comment entries
    for (const [k, v] of Object.entries(node.inputs)) {
      if (typeof v === 'string') {
        const whole = v.match(/^\{\{(\w+)\}\}$/);
        if (whole) {
          const val = vars[whole[1]];
          if (val === undefined) die(`unknown token ${whole[1]} (node input ${k})`);
          node.inputs[k] = val;
        } else {
          node.inputs[k] = v.replace(tokenRe, (_, t) => {
            if (vars[t] === undefined) die(`unknown token ${t} (node input ${k})`);
            return String(vars[t]);
          });
        }
      }
    }
  }
  return wf;
}

async function queueGraph(graph) {
  const res = await fetch(`${COMFY}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: CLIENT }),
  });
  const text = await res.text();
  if (!res.ok) {
    writeFileSync(path.join(ART, 'last-rejected-graph.json'), JSON.stringify(graph, null, 2));
    die(`/prompt rejected (HTTP ${res.status}): ${text.slice(0, 800)}\n  (graph dumped to art/last-rejected-graph.json)`);
  }
  let body;
  try { body = JSON.parse(text); } catch { die(`/prompt returned non-JSON response: ${text.slice(0, 300)}`); }
  if (body.node_errors && Object.keys(body.node_errors).length) {
    die(`node errors: ${JSON.stringify(body.node_errors).slice(0, 800)}`);
  }
  return body.prompt_id;
}

async function waitResult(promptId) {
  for (let i = 0; i < POLL_MAX; i++) {
    await sleep(POLL_MS);
    const h = await (await fetch(`${COMFY}/history/${promptId}`)).json();
    const entry = h[promptId];
    if (!entry) continue;
    const st = entry.status?.status_str;
    if (st === 'error') die(`execution failed — see ComfyUI console (prompt ${promptId})`);
    if (st === 'success' && entry.outputs) return entry.outputs;
  }
  die(`timed out waiting for ${promptId}`);
}

async function downloadImage(img, outPath) {
  const url = `${COMFY}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder)}&type=${encodeURIComponent(img.type)}`;
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
  writeFileSync(outPath, buf);
  return buf.length;
}

// ---- per-asset run ------------------------------------------------------------
async function runAsset(entry) {
  log(`== ${entry.id} ==`);
  if (!(await comfyUp())) die(`ComfyUI not reachable at ${COMFY}`);

  const graph = buildGraph(entry);
  const t0 = Date.now();
  const promptId = await queueGraph(graph);
  log(`queued ${promptId}`);

  const outputs = await waitResult(promptId);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  mkdirSync(path.join(ART, 'raw'), { recursive: true });
  mkdirSync(path.join(ART, path.dirname(entry.processed)), { recursive: true });

  let rawPath = null;
  for (const nodeOut of Object.values(outputs)) {
    for (const img of nodeOut.images ?? []) {
      const suffix = img.subfolder.includes('tilecheck') ? 'tilecheck'
        : img.subfolder.includes('phase1') ? 'phase1' : null;
      const file = suffix ? `${entry.id}-${suffix}.png` : `${entry.id}.png`;
      const dest = path.join(ART, 'raw', file);
      const bytes = await downloadImage(img, dest);
      if (!suffix) {
        rawPath = path.join('raw', file);
        copyFileSync(dest, path.join(ART, entry.processed));
        log(`saved ${file} (${(bytes / 1024).toFixed(0)} kB) -> ${entry.processed}`);
      } else {
        log(`saved ${suffix}: ${file}`);
      }
    }
  }
  if (!rawPath) die('no main output found in history');

  // stamp manifest (seed override recorded, so the entry stays reproducible)
  const today = new Date().toISOString().slice(0, 10);
  if (seedOverride !== null) entry.seed = seedOverride;
  if (entry.raw && entry.raw !== rawPath) entry.history.push({ raw: entry.raw, date: entry.date });
  entry.raw = rawPath;
  entry.date = today;
  if (entry.status === 'draft') entry.status = 'candidate';
  if (!entry.notes) entry.notes = `generated in ${elapsed}s`;
  else entry.notes += `; regen ${today} in ${elapsed}s`;

  log(`done in ${elapsed}s\n`);
}

for (const id of ids) {
  const entry = manifest.assets.find((a) => a.id === id);
  if (!entry) die(`unknown asset id '${id}' (see art/manifest.json)`);
  await runAsset(entry);
}

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
log(`manifest updated: ${path.relative(ROOT, manifestPath)}`);
