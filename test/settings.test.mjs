// Node tests for the settings store (settings.md S2 partial): defaults are
// low-key (music 40 %), set() merges + clamps + persists, a change event
// fires with the merged state, and a corrupted/partial localStorage entry
// loads without throwing. Run: node test/settings.test.mjs

import { createSettings, DEFAULTS, STORAGE_KEY, applyPreset } from '../js/core/settings.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// fake storage: same surface as localStorage
function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    _map: m,
  };
}

// defaults + shape --------------------------------------------------------------
{
  const s = createSettings({ storage: fakeStorage() });
  const v = s.get();
  check('defaults: audio sections exist', !!(v.audio && v.gfx));
  check('defaults: master 0.7', v.audio.master === 0.7);
  check('defaults: music low (0.4)', v.audio.music === 0.4);
  check('defaults: sfx 0.8', v.audio.sfx === 0.8);
  check('defaults: gfx preset high (today\u2019s look: AO + reflections on)', v.gfx.preset === 'high');
  const a = s.get(), b = s.get();
  check('get() returns a copy, not the live state', a !== b && a.audio !== b.audio);
}

// set(): merge + clamp + notify ---------------------------------------------------
{
  const s = createSettings({ storage: fakeStorage() });
  let seen = null;
  s.subscribe((state) => { seen = state; });
  s.set('audio', { music: 0.9 });
  check('set merges one key, keeps others', s.get().audio.master === 0.7 && s.get().audio.music === 0.9);
  check('change event delivered merged state', seen && seen.audio.music === 0.9);
  s.set('audio', { master: 5 });
  check('set clamps out-of-range values', s.get().audio.master === 1);
  s.set('audio', { music: -2 });
  check('set clamps below zero', s.get().audio.music === 0);
  const off = s.subscribe(() => { throw new Error('should not fire after unsubscribe'); });
  off();
  s.set('audio', { music: 0.2 });
  check('unsubscribe works', true);
  const before = JSON.stringify(s.get());
  s.set('nonsense', { x: 1 });
  check('unknown section is a no-op', JSON.stringify(s.get()) === before);
}

// persistence round-trip ----------------------------------------------------------
{
  const store = fakeStorage();
  const s1 = createSettings({ storage: store });
  s1.set('audio', { music: 0.15, sfx: 0.5 });
  check('persisted under the locked key', store._map.has(STORAGE_KEY));
  const s2 = createSettings({ storage: store });
  const v = s2.get();
  check('round-trip restores volumes', v.audio.music === 0.15 && v.audio.sfx === 0.5 && v.audio.master === 0.7);
}

// corrupted / partial storage -------------------------------------------------------
{
  const store = fakeStorage();
  store.setItem(STORAGE_KEY, '{not json');
  const s = createSettings({ storage: store });
  check('corrupt storage falls back to defaults', s.get().audio.music === 0.4);

  store._map.clear();
  store.setItem(STORAGE_KEY, JSON.stringify({ audio: { music: 0.6 } }));
  const s2 = createSettings({ storage: store });
  const v = s2.get();
  check('partial storage merges over defaults', v.audio.music === 0.6 && v.audio.master === 0.7 && v.gfx.preset === 'high');

  store._map.clear();
  store.setItem(STORAGE_KEY, JSON.stringify({ audio: { music: 42 } }));
  const s3 = createSettings({ storage: store });
  check('out-of-range stored values are re-clamped on load', s3.get().audio.music === 1);
}

// graphics presets (S1) -----------------------------------------------------------
{
  const s = createSettings({ storage: fakeStorage() });
  applyPreset(s, 'low');
  let g = s.get().gfx;
  check('preset low: ao+refl off, 75% res, short fog', !g.ao && !g.waterRefl && g.resScale === 0.75 && g.fogDist === 1600 && g.preset === 'low');
  check('preset low leaves audio untouched', s.get().audio.music === 0.4);
  applyPreset(s, 'high');
  g = s.get().gfx;
  check('preset high: ao+refl on, full res, default fog', g.ao && g.waterRefl && g.resScale === 1 && g.fogDist === null && g.preset === 'high');
  s.set('gfx', { ao: false, preset: 'custom' });
  check('manual toggle flips preset to custom', s.get().gfx.preset === 'custom' && !s.get().gfx.ao && s.get().gfx.waterRefl);
  const before = JSON.stringify(s.get());
  applyPreset(s, 'bogus');
  check('unknown preset is a no-op', JSON.stringify(s.get()) === before);
}

if (failures) { console.error(`\n${failures} FAILURE(S)`); process.exit(1); }
console.log('\nsettings tests passed');
