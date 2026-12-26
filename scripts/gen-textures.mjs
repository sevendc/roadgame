// Art pipeline: generate tileable textures with the LOCAL ComfyUI (http://127.0.0.1:8188),
// then make them seamless via offset + seam blending (pngjs).
// Run: node scripts/gen-textures.mjs [--force]
// Output: assets/textures/<name>.png (+ raw unblended in assets/textures/raw/)

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { PNG } from 'pngjs';

const COMFY = 'http://127.0.0.1:8188';
const CKPT = 'sd_xl_base_1_0.safetensors';
const SIZE = 1024;
const STEPS = 22;
const FORCE = process.argv.includes('--force');

const NEGATIVE = 'photo, photorealistic, high contrast, harsh shadows, text, watermark, letters, people, vehicles, buildings, cobblestone, stones, pebbles, cracks, shattered, glass shards, relief bumps, 3d depth, border, frame, vignette, blurry, seams, tiling artifacts';

const TEXTURES = [
  {
    name: 'grass',
    prompt: 'flat matte green grass ground texture for a stylized game, soft irregular meadow patches of olive green, sage green and light yellow-green, gentle tonal variation clearly visible but calm and low contrast, no stones, no cracks, no blades, no bumps, uniform lighting, flat top-down orthographic view, clean minimal stylized game art',
  },
  {
    name: 'asphalt',
    prompt: 'flat matte dark charcoal gray asphalt texture, smooth even surface, very faint lighter wear patches, extremely low contrast, no cracks, no stones, no bumps, uniform lighting, flat top-down orthographic view, clean minimal stylized game art',
  },
  {
    name: 'dirt',
    prompt: 'flat matte dry light brown packed dirt ground texture, smooth even surface with faint soft tonal patches, very low contrast, no stones, no pebbles, no cracks, uniform lighting, flat top-down orthographic view, clean minimal stylized game art',
  },
  {
    name: 'gravel',
    prompt: 'flat matte compacted gravel road surface texture, fine evenly spread gritty speckle grain, muted tan and light brown tones, soft irregular tonal patches, no distinct individual pebbles, uniform lighting, flat top-down orthographic view, clean minimal stylized game art',
    contrast: 1.9, // raw output is nearly flat — boost grain so it survives the 7 m road tiling
    mirror: true, // use MirroredRepeatWrapping on the raw output (blend bands killed the grain)
    negative: 'photo, photorealistic, high contrast, harsh shadows, text, watermark, letters, people, vehicles, buildings, large stones, boulders, cracks, shattered, glass shards, relief bumps, 3d depth, border, frame, vignette, blurry, seams, tiling artifacts',
  },
  {
    name: 'water',
    prompt: 'flat stylized calm water surface texture, almost uniform muted teal blue-green color, extremely subtle soft tonal shifts, very low contrast, no visible wave lines, no ripples, no patterns, uniform lighting, flat top-down orthographic view, clean minimal stylized game art',
  },
  {
    name: 'cliff',
    prompt: 'flat stylized rock cliff face texture, muted gray blue, smooth matte surface with soft horizontal strata bands, low contrast, no shards, no cracks, no glass, uniform lighting, flat orthographic view, clean minimal stylized game art',
  },
  {
    name: 'facade',
    prompt: 'flat matte off-white plaster wall texture, smooth surface, extremely subtle stucco grain, a few faint thin vertical panel lines, very low contrast, no stones, no bricks, no cobblestone, uniform lighting, clean minimal stylized game art',
  },
];

// --- ComfyUI API helpers -----------------------------------------------------

async function postPrompt(workflow) {
  const res = await fetch(`${COMFY}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: 'roadgame-textures' }),
  });
  if (!res.ok) throw new Error(`POST /prompt ${res.status}: ${await res.text()}`);
  return (await res.json()).prompt_id;
}

async function waitForImage(promptId, timeoutMs = 600000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(`${COMFY}/history/${promptId}`);
    const hist = await res.json();
    const entry = hist[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === 'error') throw new Error('ComfyUI reported an error for ' + promptId);
    const outputs = entry.outputs ?? {};
    for (const nodeId in outputs) {
      const imgs = outputs[nodeId].images;
      if (imgs?.length) return imgs[0]; // { filename, subfolder, type }
    }
  }
  throw new Error('timed out waiting for ' + promptId);
}

async function fetchImage(img) {
  const url = `${COMFY}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder ?? '')}&type=${encodeURIComponent(img.type ?? 'output')}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET /view ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function buildWorkflow(tex, seed) {
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: CKPT } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: tex.prompt, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: tex.negative ?? NEGATIVE, clip: ['1', 1] } },
    '4': { class_type: 'EmptySD3LatentImage', inputs: { width: SIZE, height: SIZE, batch_size: 1 } },
    '5': {
      class_type: 'KSampler', inputs: {
        seed, steps: STEPS, cfg: 6.0, sampler_name: 'dpmpp_2m', scheduler: 'karras',
        denoise: 1.0, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: `roadgame_${tex.name}`, images: ['6', 0] } },
  };
}

// --- seamless tiling: half-offset + seam crossfade ----------------------------

function makeTileable(buf, blendFrac = 0.28, contrast = 1) {
  const png = PNG.sync.read(buf);
  const { width: W, height: H, data: src } = png;
  const out = Buffer.from(src);

  // optional per-texture contrast: scale each channel's deviation from its own
  // mean (keeps hue, boosts both value and chroma variation)
  if (contrast !== 1) {
    const sums = [0, 0, 0], n = W * H;
    for (let i = 0; i < n; i++) {
      sums[0] += src[i * 4]; sums[1] += src[i * 4 + 1]; sums[2] += src[i * 4 + 2];
    }
    const mean = sums.map((s) => s / n);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        src[i * 4 + c] = Math.max(0, Math.min(255, Math.round(mean[c] + (src[i * 4 + c] - mean[c]) * contrast)));
      }
    }
  }

  const smooth = (t) => t * t * (3 - 2 * t);
  // weight: 1 on the cross seams (x = 0 or y = 0 after offset), fading to 0 over blendFrac
  const weight = (dx, dy) => {
    const wx = 1 - smooth(Math.min(1, dx / (W * blendFrac)));
    const wy = 1 - smooth(Math.min(1, dy / (H * blendFrac)));
    return Math.max(wx, wy);
  };
  // shifted sample
  const S = (x, y) => {
    const sx = (x + (W >> 1)) % W, sy = (y + (H >> 1)) % H;
    const i = (sy * W + sx) * 4;
    return [src[i], src[i + 1], src[i + 2]];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const w = weight(x, y);
      if (w <= 0) continue;
      const s = S(x, y);
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        out[i + c] = Math.round(src[i + c] * (1 - w) + s[c] * w);
      }
    }
  }
  const pngOut = new PNG({ width: W, height: H });
  out.copy(pngOut.data);
  return PNG.sync.write(pngOut);
}

// --- main ---------------------------------------------------------------------

mkdirSync('assets/textures/raw', { recursive: true });
for (const tex of TEXTURES) {
  const outPath = `assets/textures/${tex.name}.png`;
  if (existsSync(outPath) && !FORCE) {
    console.log(`skip ${tex.name} (exists)`);
    continue;
  }
  const seed = Math.floor(Math.random() * 1e9);
  process.stdout.write(`generating ${tex.name} (seed ${seed})... `);
  const promptId = await postPrompt(buildWorkflow(tex, seed));
  const img = await waitForImage(promptId);
  const raw = await fetchImage(img);
  writeFileSync(`assets/textures/raw/${tex.name}.png`, raw);
  const tiled = tex.mirror
    ? makeTileable(raw, 0, tex.contrast ?? 1) // mirrored wrap in three.js: no blend bands, just contrast
    : makeTileable(raw, 0.28, tex.contrast ?? 1);
  writeFileSync(outPath, tiled);
  console.log(`ok (${(raw.length / 1024).toFixed(0)} KB raw)`);
}
console.log('done.');
