// texrecipes.js — the RECIPES (noisetex.md P2): per texture name, an op stack
// + height channel + tonemap + size/tiling. DATA ONLY — no rendering code; the
// interpreter lives in noisetex.js render(). Both adapters (browser boot bake,
// scripts/gen-proctextures.mjs Node bake) run the exact same data, so the
// offline PNGs are what the game shows (byte-parity owned by the Node tests).
//
// Op layer: { type, ...params, amp, blend } — evaluated to a [-1,1] field,
// scaled by amp and blended into the accumulated height by `blend`
// ('add' | 'max' | 'mul'). Types: fbm, ridged, worley, bands, lines.
//
// Colors: muted low-contrast ramps per art-pipeline.md's direction ("textures
// are supporting actors"). Contrast stays LOW for grass/asphalt; gravel keeps
// its boosted-contrast grain.

export const RECIPES = {
  // ground grass: half-tile patches (freq 2) that SURVIVE mip averaging at the
  // default camera (5 m per repeat tile — higher freqs average out flat), plus
  // closer-scale detail for near views
  grass: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'fbm', freq: 2, octaves: 4, gain: 0.55, warp: 0.3, amp: 1.0, blend: 'add' },
      { type: 'fbm', freq: 5, octaves: 3, gain: 0.5, warp: 0.2, amp: 0.6, blend: 'add' },
      { type: 'fbm', freq: 12, octaves: 2, gain: 0.5, amp: 0.3, blend: 'add' },
    ],
    tonemap: {
      contrast: 1.35,
      stops: [
        [0.0, [78, 108, 52]],    // deep grass green
        [0.4, [112, 146, 72]],   // grass green
        [0.75, [140, 172, 92]],  // light green
        [1.0, [162, 190, 110]],  // dry light green highlight
      ],
    },
    mean: [80, 180], // sanity band (per channel mean) for the test suite
    sigma: [0, 48],
  },

  // road asphalt: fine speckle + low-amp wear patches, charcoal ramp
  asphalt: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'worley', cells: 48, amp: 0.45, blend: 'add' },  // fine grain
      { type: 'fbm', freq: 6, octaves: 3, gain: 0.55, amp: 0.4, blend: 'add' }, // wear
      { type: 'fbm', freq: 24, octaves: 2, gain: 0.5, amp: 0.2, blend: 'add' }, // speckle
    ],
    tonemap: {
      contrast: 0.8,
      stops: [
        [0.0, [38, 40, 44]],     // charcoal shadow
        [0.5, [48, 50, 54]],     // charcoal
        [1.0, [64, 66, 70]],     // faint wear highlight
      ],
    },
    mean: [30, 90],
    sigma: [0, 30],
  },

  // dirt/gravel roads + embankment skirts: angular Worley clasts (warped +
  // sharpened, two scales) over an fBm dirt body — boosted contrast, truly
  // seamless (the MirroredRepeat workaround dies with the PNG set)
  gravel: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'worley', cells: 10, edge: true, warp: 0.22, power: 1.1, amp: 0.85, blend: 'add' }, // stones + cracks
      { type: 'fbm', freq: 9, octaves: 4, gain: 0.5, amp: 0.5, blend: 'add' },        // dirt body
      { type: 'worley', cells: 32, warp: 0.15, power: 1.5, amp: 0.16, blend: 'add' },  // fine clast grit
      { type: 'fbm', freq: 26, octaves: 2, gain: 0.5, amp: 0.18, blend: 'add' },       // grain
    ],
    tonemap: {
      contrast: 1.2,
      stops: [
        [0.0, [118, 106, 88]],  // dark tan
        [0.45, [146, 132, 108]], // tan
        [1.0, [178, 164, 138]], // light grit
      ],
    },
    mean: [90, 200],
    sigma: [0, 55],
  },

  // background mountains: horizontal strata — warped sine bands + ridged fBm
  cliff: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'bands', freq: 11, warpAmp: 0.05, warpFreq: 4, amp: 0.55, blend: 'add' },
      { type: 'ridged', freq: 6, octaves: 4, gain: 0.5, amp: 0.5, blend: 'add' },
      { type: 'fbm', freq: 16, octaves: 3, gain: 0.5, amp: 0.2, blend: 'add' },
    ],
    tonemap: {
      contrast: 1.0,
      stops: [
        [0.0, [86, 96, 108]],   // gray-blue shadow
        [0.5, [112, 122, 132]], // gray-blue rock
        [1.0, [146, 152, 158]], // sun-lit facet
      ],
    },
    mean: [70, 170],
    sigma: [0, 45],
  },

  // building walls: plaster fBm + faint vertical panel lines
  facade: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'fbm', freq: 5, octaves: 4, gain: 0.55, amp: 0.5, blend: 'add' },  // plaster
      { type: 'lines', count: 6, softness: 0.09, amp: 0.22, blend: 'add' },      // panel seams
      { type: 'fbm', freq: 20, octaves: 2, gain: 0.5, amp: 0.15, blend: 'add' }, // grain
    ],
    tonemap: {
      contrast: 0.7,
      stops: [
        [0.0, [196, 196, 190]], // plaster shadow
        [0.55, [216, 214, 206]], // near-white plaster
        [1.0, [232, 230, 222]],
      ],
    },
    mean: [150, 245],
    sigma: [0, 35],
  },

  // bonus (art-pipeline future idea): patchy snow on ridged rock — snow sits
  // on the crests via the tonemap threshold (bands would give zebra stripes;
  // the real snow-line is world-height and waits for a shader)
  cliffSnow: {
    size: 512,
    wrap: 'repeat',
    layers: [
      { type: 'ridged', freq: 5, octaves: 4, gain: 0.5, amp: 0.7, blend: 'add' },
      { type: 'fbm', freq: 13, octaves: 3, gain: 0.5, amp: 0.3, blend: 'add' },
    ],
    tonemap: {
      contrast: 1.0,
      stops: [
        [0.0, [78, 88, 100]],    // rock shadow
        [0.5, [110, 118, 128]],  // gray-blue rock
        [0.78, [140, 146, 152]], // high rock
        [0.86, [226, 230, 236]], // snow patches on the crests
        [1.0, [244, 246, 250]],
      ],
    },
    mean: [80, 200],
    sigma: [0, 60],
  },
};
