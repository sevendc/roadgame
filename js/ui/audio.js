// audio.js — WebAudio engine (settings.md §5, browser-only): the context is
// created/resumed on the first user gesture (browsers block autoplay), a
// master gain feeds music + sfx bus gains, and bus volumes bind to the settings
// store (live, no polling). Background music is a looping AudioBufferSourceNode
// playing a random track from assets/music/playlist.json.
//
// Contract (settings.md §6): the game runs fine with ZERO music/sfx files —
// every fetch/decode failure is a silent no-op with a console note, never an
// error thrown into the sim.
//
// SFX playback: one-shot buffers from assets/sfx/, rate-capped per event type
// so a 4×-speed day cannot machine-gun chimes. Hooks stay sim-free: callers
// (main.js, S2 wiring) call sfx.play('toast') etc. on user-visible events only.

import { assetURL } from '../core/assets.js';

const SFX_MIN_GAP_MS = {
  build: 90, bulldoze: 120, toast: 250, arrival: 400,
};

export function createAudio(settings) {
  let ctx = null;
  let masterGain = null;
  let musicGain = null;
  let sfxGain = null;
  let armed = false;
  let inited = false;
  const sfxBuffers = new Map(); // name -> AudioBuffer
  const sfxPending = new Map(); // name -> in-flight fetch (dedupe)
  const sfxLastPlayed = new Map();

  function volumes() {
    const a = settings.get().audio;
    return { master: a.master, music: a.master * a.music, sfx: a.master * a.sfx };
  }

  function applyVolumes() {
    if (!ctx) return; // pre-init changes just wait for init
    const v = volumes();
    const t = ctx.currentTime;
    masterGain.gain.setTargetAtTime(v.master, t, 0.05);
    musicGain.gain.setTargetAtTime(v.music, t, 0.05);
    sfxGain.gain.setTargetAtTime(v.sfx, t, 0.02);
  }

  // ---- music (settings.md §6 + owner's "little DJ set") -----------------------
  // Session starts on a random looping track; the ⚙ dialog's MUSIC section can
  // switch to any track with a short crossfade. All tracks are prefetched in
  // the background after the first start so DJ switches are instant. Every
  // failure is a silent no-op — the game runs fine with zero music files.
  const musicBuffers = new Map(); // file -> AudioBuffer (or null = known missing)
  const musicPending = new Map(); // file -> in-flight load (dedupe)
  let musicTracks = []; // [{ id, title, file }]
  let musicCurrent = -1;
  let musicSource = null;
  let musicSrcGain = null;
  const trackListeners = new Set();

  const titleFor = (t) => t.title ?? t.id.replace(/^music-/, '').replace(/-/g, ' ');

  async function loadMusicBuffer(file) {
    if (musicBuffers.has(file)) return musicBuffers.get(file);
    if (!musicPending.has(file)) {
      musicPending.set(file, (async () => {
        try {
          const buf = await fetch(assetURL(file)).then((r) => {
            if (!r.ok) throw new Error(r.status);
            return r.arrayBuffer();
          });
          const decoded = await ctx.decodeAudioData(buf);
          musicBuffers.set(file, decoded);
          return decoded;
        } catch (e) {
          console.info(`[audio] track '${file}' unavailable:`, e?.message ?? e);
          musicBuffers.set(file, null); // cache the negative: don't retry forever
          return null;
        } finally {
          musicPending.delete(file);
        }
      })());
    }
    return musicPending.get(file);
  }

  function stopMusicSource(fadeSec) {
    if (!musicSource) return;
    const src = musicSource, gain = musicSrcGain;
    if (ctx) gain.gain.setTargetAtTime(0, ctx.currentTime, fadeSec / 3);
    setTimeout(() => { try { src.stop(); src.disconnect(); gain.disconnect(); } catch { /* already gone */ } }, fadeSec * 1000);
    musicSource = null;
    musicSrcGain = null;
  }

  async function playTrack(i, { fadeIn = 1.4 } = {}) {
    if (!ctx) init(); // clicking a chip IS a user gesture — safe to start here
    const t = musicTracks[i];
    if (!t || !ctx) return;
    const buf = await loadMusicBuffer(t.file);
    if (!buf) return;
    stopMusicSource(fadeIn);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0; // fade in
    src.connect(gain);
    gain.connect(musicGain);
    src.start();
    gain.gain.setTargetAtTime(1, ctx.currentTime, fadeIn / 3);
    musicSource = src;
    musicSrcGain = gain;
    musicCurrent = i;
    console.info(`[audio] music: ${t.id}`);
    for (const fn of trackListeners) fn(musicState());
  }

  async function startMusic() {
    try {
      const res = await fetch(assetURL('assets/music/playlist.json'));
      if (!res.ok) return console.info('[audio] no music playlist — playing silent');
      const playlist = await res.json();
      if (!playlist.length) return;
      musicTracks = playlist.map((t) => ({ ...t, title: titleFor(t) }));
      await playTrack(Math.floor(Math.random() * musicTracks.length));
      // prefetch the rest in the background so DJ switches are instant
      for (const t of musicTracks) loadMusicBuffer(t.file);
    } catch (e) {
      console.info('[audio] music unavailable (fine by design):', e?.message ?? e);
    }
  }

  function musicState() {
    return { tracks: musicTracks.map((t) => ({ id: t.id, title: t.title })), current: musicCurrent };
  }

  // ---- sfx --------------------------------------------------------------------
  async function loadSfx(name) {
    if (sfxBuffers.has(name)) return sfxBuffers.get(name);
    if (!sfxPending.has(name)) {
      sfxPending.set(name, (async () => {
        try {
          const buf = await fetch(assetURL(`assets/sfx/${name}.ogg`)).then((r) => {
            if (!r.ok) throw new Error(r.status);
            return r.arrayBuffer();
          });
          const decoded = await ctx.decodeAudioData(buf);
          sfxBuffers.set(name, decoded);
          return decoded;
        } catch (e) {
          console.info(`[audio] sfx '${name}' unavailable:`, e?.message ?? e);
          return null; // cached negative result: don't refetch forever
        } finally {
          sfxPending.delete(name);
        }
      })());
    }
    return sfxPending.get(name);
  }

  function sfx(name) {
    if (!ctx || ctx.state !== 'running') return;
    const now = performance.now();
    const last = sfxLastPlayed.get(name) ?? -Infinity;
    if (now - last < (SFX_MIN_GAP_MS[name] ?? 90)) return; // rate cap
    loadSfx(name).then((buffer) => {
      if (!buffer) return;
      sfxLastPlayed.set(name, performance.now());
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(sfxGain);
      src.start();
    });
  }

  // ---- lifecycle ----------------------------------------------------------------
  function init() {
    if (inited) { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    masterGain = ctx.createGain();
    musicGain = ctx.createGain();
    sfxGain = ctx.createGain();
    musicGain.connect(masterGain);
    sfxGain.connect(masterGain);
    masterGain.connect(ctx.destination);
    inited = true;
    applyVolumes();
    settings.subscribe(applyVolumes);
    startMusic();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  // Autoplay policy: arm on the first user gesture (any pointerdown or key).
  // init() is idempotent, so both listeners can be once-only.
  function arm() {
    if (armed) return;
    armed = true;
    window.addEventListener('pointerdown', init, { once: true, capture: true });
    window.addEventListener('keydown', init, { once: true, capture: true });
  }

  return {
    init,
    arm,
    sfx,
    // the ⚙ dialog's DJ section: track list + switching + change subscription
    music: {
      state: musicState,
      play: (i) => playTrack(i),
      onTrackChange: (fn) => { trackListeners.add(fn); return () => trackListeners.delete(fn); },
    },
    get inited() { return inited; },
  };
}
