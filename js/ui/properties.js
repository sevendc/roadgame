// properties.js — the ⚙ Properties dialog (settings.md §3, S1 + S2 partial): an
// inline DOM template cloned from the Share-modal pattern (no framework).
// GRAPHICS section (preset bundle, AO/reflections toggles, resolution + fog
// sliders) and AUDIO section (master/music/sfx sliders), all live-apply; the
// MUSIC section is the DJ track switcher (audio.js).
//
// Scope guards: the sim keeps running while open; Space/pause hotkeys ignore
// the dialog naturally (main.js's keydown skips INPUT targets and the sliders
// are <input type=range>); pointer events stop at the overlay, never reaching
// buildtools arbitration on the canvas.

import { GFX_PRESETS, applyPreset } from '../core/settings.js';

export function createPropertiesDialog({ settings, audio }) {
  // ⚙ button in the topbar (static markup in index.html, next to ⧉ Share)
  let btn = document.getElementById('settingsbtn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'settingsbtn';
    btn.title = 'Properties — graphics presets & audio volumes';
    btn.textContent = '⚙';
    document.getElementById('timectl')?.appendChild(btn);
  }

  let dialog = null;
  let musicSyncOff = null;
  let gfxSyncOff = null;

  function close() {
    musicSyncOff?.();
    musicSyncOff = null;
    gfxSyncOff?.();
    gfxSyncOff = null;
    dialog?.remove();
    dialog = null;
    btn.classList.remove('active');
  }

  function open() {
    close();
    dialog = document.createElement('div');
    dialog.id = 'propdialog';
    dialog.innerHTML = `
      <div class="propbox">
        <div class="prop-title">Properties <button id="propclose" title="Close (Esc)">✕</button></div>
        <div class="prop-section">GRAPHICS</div>
        <div class="prop-row"><span>Preset</span><span class="prop-chips" id="gfx-presets"></span></div>
        <label class="prop-row"><span>Antialias.</span><span class="prop-chips" id="gfx-ao"></span></label>
        <label class="prop-row"><span>Water refl.</span><span class="prop-chips" id="gfx-refl"></span></label>
        <label class="prop-row"><span>Resolution</span><input type="range" id="gfx-res" min="50" max="200" step="10"><b id="gfx-res-val"></b></label>
        <label class="prop-row"><span>View dist.</span><input type="range" id="gfx-fog" min="200" max="4000" step="100"><b id="gfx-fog-val"></b></label>
        <div class="prop-section">AUDIO</div>
        <label class="prop-row"><span>Master</span><input type="range" id="vol-master" min="0" max="100" step="1"><b id="val-master"></b></label>
        <label class="prop-row"><span>Music</span><input type="range" id="vol-music" min="0" max="100" step="1"><b id="val-music"></b></label>
        <label class="prop-row"><span>SFX</span><input type="range" id="vol-sfx" min="0" max="100" step="1"><b id="val-sfx"></b></label>
        <div class="prop-section">MUSIC</div>
        <div class="prop-now" id="prop-now">—</div>
        <div class="prop-chips" id="prop-tracks"></div>
        <div class="prop-note">Applied live · saved in this browser</div>
      </div>`;
    document.body.appendChild(dialog);

    const cur = settings.get().audio;
    const rows = [
      ['master', 'vol-master', 'val-master'],
      ['music', 'vol-music', 'val-music'],
      ['sfx', 'vol-sfx', 'val-sfx'],
    ];
    for (const [key, inputId, valId] of rows) {
      const input = dialog.querySelector(`#${inputId}`);
      const val = dialog.querySelector(`#${valId}`);
      input.value = String(Math.round(cur[key] * 100));
      val.textContent = `${input.value} %`;
      input.addEventListener('input', () => {
        val.textContent = `${input.value} %`;
        settings.set('audio', { [key]: Number(input.value) / 100 });
      });
    }
    dialog.querySelector('#propclose').addEventListener('click', close);
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); }); // backdrop

    // --- GRAPHICS (settings.md S1): preset bundle + toggles + sliders --------
    // Every control live-applies; a manual change flips the preset to 'custom'
    // (no preset chip highlighted). Preset names: gfx.preset.
    const gfx = () => settings.get().gfx;
    const manualGfx = (patch) => settings.set('gfx', { ...patch, preset: 'custom' });
    const chipBtn = (label, title, cls = '') => {
      const b = document.createElement('button');
      b.className = `chip ${cls}`;
      b.textContent = label;
      b.title = title;
      return b;
    };
    const renderGfx = () => {
      if (!dialog) return;
      const g = gfx();
      const presets = dialog.querySelector('#gfx-presets');
      presets.replaceChildren(...['low', 'medium', 'high'].map((name) => {
        const b = chipBtn(name[0].toUpperCase() + name.slice(1), GFX_PRESETS[name].ao ? 'AO + reflections' : 'fastest');
        b.classList.toggle('active', g.preset === name);
        b.addEventListener('click', () => applyPreset(settings, name));
        return b;
      }));
      // on/off toggle pairs (single chip that flips, shows the current state)
      const aoEl = dialog.querySelector('#gfx-ao');
      const reflEl = dialog.querySelector('#gfx-refl');
      const mkToggle = (el, key, kname, label) => {
        const b = chipBtn(`${key ? '✔' : '✕'} ${label}`, `${label} is ${key ? 'ON' : 'OFF'} — click to turn ${key ? 'off' : 'on'}`, key ? 'active' : '');
        b.addEventListener('click', () => manualGfx({ [kname]: !key }));
        el.replaceChildren(b);
      };
      mkToggle(aoEl, g.ao, 'ao', 'AO');
      mkToggle(reflEl, g.waterRefl, 'waterRefl', 'Reflections');
      // sliders
      const res = dialog.querySelector('#gfx-res');
      const resVal = dialog.querySelector('#gfx-res-val');
      res.value = String(Math.round(g.resScale * 100));
      resVal.textContent = `${res.value} %`;
      const fog = dialog.querySelector('#gfx-fog');
      const fogVal = dialog.querySelector('#gfx-fog-val');
      fog.value = String(g.fogDist ?? 3800);
      fogVal.textContent = `${fog.value} m`;
    };
    // wire slider inputs once (renderGfx re-creates the chips)
    dialog.querySelector('#gfx-res').addEventListener('input', (e) => {
      dialog.querySelector('#gfx-res-val').textContent = `${e.target.value} %`;
      manualGfx({ resScale: Number(e.target.value) / 100 });
    });
    dialog.querySelector('#gfx-fog').addEventListener('input', (e) => {
      dialog.querySelector('#gfx-fog-val').textContent = `${e.target.value} m`;
      manualGfx({ fogDist: Number(e.target.value) });
    });
    renderGfx();
    gfxSyncOff = settings.subscribe(renderGfx);

    // --- MUSIC (the little DJ set): now-playing label + track chips ----------
    const nowEl = dialog.querySelector('#prop-now');
    const chipsEl = dialog.querySelector('#prop-tracks');
    const syncMusic = () => {
      if (!dialog) return;
      const st = audio.music.state();
      if (!st.tracks.length) { nowEl.textContent = 'no music loaded'; chipsEl.replaceChildren(); return; }
      const cur = st.tracks[st.current];
      nowEl.textContent = cur ? `♪ ${cur.title}` : '♪ —';
      chipsEl.replaceChildren(...st.tracks.map((t, i) => {
        const chip = document.createElement('button');
        chip.className = 'chip' + (i === st.current ? ' active' : '');
        chip.textContent = t.title;
        chip.title = `Crossfade to “${t.title}”`;
        chip.addEventListener('click', () => audio.music.play(i));
        return chip;
      }));
    };
    syncMusic();
    musicSyncOff = audio.music.onTrackChange(syncMusic);

    btn.classList.add('active');
  }

  btn.addEventListener('click', () => (dialog ? close() : open()));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog) { e.stopImmediatePropagation(); close(); }
  });

  return { open, close, get isOpen() { return !!dialog; } };
}
