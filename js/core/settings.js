// settings.js — persistent user preferences (settings.md S2 partial): audio
// volumes now; the gfx keys ship in the store already (neutral defaults) so
// settings.md S1 can wire them without a migration, but nothing reads them yet.
// Pure core module: no DOM, no three.js — storage is injected so Node tests can
// round-trip it. Run: node test/settings.test.mjs
//
// Shape (settings.md §4, locked): { gfx: {...}, audio: { master, music, sfx } }
// Volume semantics: 0..1 linear gains; music defaults LOW (~40 %) on purpose —
// background music should sit under the sim, not over it.

export const STORAGE_KEY = 'roadgame.settings.v1';

export const DEFAULTS = {
  gfx: {
    preset: 'high', // today's look: AO on, reflections on, full res (settings.md sketch says Medium; the shipped default is what the game actually looks like — see settings.md §3 note)
    ao: true,          // N8AO postpass (on today)
    waterRefl: true,   // planar mirror pass (on today)
    resScale: 1,       // devicePixelRatio multiplier
    fogDist: null,     // null = renderer default (3800 m)
    bumpMaps: true,    // procedural normal maps (noisetex.md P4; off = zero cost)
    toneMap: false,    // ACES tone mapping via OutputPass — opt-in (M5 slice; changes the whole look)
  },
  audio: {
    master: 0.7,
    music: 0.4, // low by design (settings.md §1)
    sfx: 0.8,
  },
};

// Preset bundles (settings.md §3): each applies its keys, then individual
// toggles override (and flip `preset` to 'custom'). Medium/High leave the
// fog at the renderer default. toneMap stays off in every preset — it changes
// the entire look and is opt-in (M5 slice).
export const GFX_PRESETS = {
  low: { ao: false, waterRefl: false, resScale: 0.75, fogDist: 1600, bumpMaps: false },
  medium: { ao: true, waterRefl: false, resScale: 1, fogDist: null, bumpMaps: true },
  high: { ao: true, waterRefl: true, resScale: 1, fogDist: null, bumpMaps: true },
};

export function applyPreset(settingsStore, name) {
  const bundle = GFX_PRESETS[name];
  if (!bundle) return settingsStore.get();
  return settingsStore.set('gfx', { ...bundle, preset: name });
}

const BOUNDS = {
  gfx: { resScale: [0.5, 2], fogDist: [200, 4000] },
  audio: { master: [0, 1], music: [0, 1], sfx: [0, 1] },
};

export function createSettings({ storage } = {}) {
  const mem = new Map();
  const store = storage ?? {
    getItem: (k) => (typeof localStorage !== 'undefined' ? localStorage.getItem(k) : mem.get(k) ?? null),
    setItem: (k, v) => { if (typeof localStorage !== 'undefined') localStorage.setItem(k, v); else mem.set(k, v); },
  };

  const listeners = new Set();

  function clamp(section, patch) {
    const out = { ...patch };
    for (const [k, [lo, hi]] of Object.entries(BOUNDS[section] ?? {})) {
      if (typeof out[k] === 'number') out[k] = Math.min(hi, Math.max(lo, out[k]));
    }
    return out;
  }

  function load() {
    const state = structuredClone(DEFAULTS);
    let saved = null;
    try { saved = JSON.parse(store.getItem(STORAGE_KEY) ?? 'null'); } catch { saved = null; }
    if (saved && typeof saved === 'object') {
      for (const section of Object.keys(state)) {
        if (saved[section] && typeof saved[section] === 'object') {
          Object.assign(state[section], saved[section]);
          // re-clamp loaded values (a tweak from a future version may exceed bounds)
          Object.assign(state[section], clamp(section, state[section]));
        }
      }
    }
    return state;
  }

  let state = load();

  function persist() {
    try { store.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch { /* storage unavailable (quota/private mode): session-only settings */ }
  }

  return {
    /** Deep-ish copy — callers must not mutate; go through set(). */
    get: () => JSON.parse(JSON.stringify(state)),
    /** set('audio', { music: 0.5 }) — merges + clamps + persists + notifies. */
    set(section, patch) {
      if (!(section in state) || typeof patch !== 'object') return state;
      state[section] = { ...state[section], ...clamp(section, patch) };
      persist();
      for (const fn of listeners) fn(state);
      return state;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
