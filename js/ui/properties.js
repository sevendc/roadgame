// properties.js — the ⚙ Properties dialog (settings.md §3, S2 partial): an
// inline DOM template cloned from the Share-modal pattern (no framework).
// AUDIO section now (master/music/sfx sliders, live-apply); the GRAPHICS
// section lands with settings.md S1 — the settings store already carries the
// gfx keys, so this grows without a migration.
//
// Scope guards: the sim keeps running while open; Space/pause hotkeys ignore
// the dialog naturally (main.js's keydown skips INPUT targets and the sliders
// are <input type=range>); pointer events stop at the overlay, never reaching
// buildtools arbitration on the canvas.

export function createPropertiesDialog({ settings, audio }) {
  // ⚙ button in the topbar (static markup in index.html, next to ⧉ Share)
  let btn = document.getElementById('settingsbtn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'settingsbtn';
    btn.title = 'Properties — audio volumes (graphics presets arrive in S1)';
    btn.textContent = '⚙';
    document.getElementById('timectl')?.appendChild(btn);
  }

  let dialog = null;
  let musicSyncOff = null;

  function close() {
    musicSyncOff?.();
    musicSyncOff = null;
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
