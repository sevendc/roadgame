// layers.js — map layers / "info views" (doc/ui-overhaul.md §7, U6): a topbar
// 👁 button + popover of toggles. Session-only state (savegame doctrine: render
// side re-derives, nothing persisted). Each toggle maps to a renderer hook:
//   zones       → cityFx.setZonesVisible
//   labels      → cityFx.setLabelsVisible (name plates + growth bars, one canvas)
//   bubbles     → bubbles.setEnabled
//   congestion  → congestion layer (js/render/congestion.js)
//   fuel        → fuel layer (js/render/fuelLayer.js)

export const LAYER_DEFS = [
  { key: 'zones', icon: '🟩', label: 'District zones', hint: 'translucent cell patches' },
  { key: 'labels', icon: '🏷', label: 'Labels & growth bars', hint: 'name plates over each district' },
  { key: 'bubbles', icon: '💬', label: 'Demand bubbles', hint: 'destination / frustration icons' },
  { key: 'congestion', icon: '🔥', label: 'Traffic congestion', hint: 'road heat from live speeds' },
  { key: 'fuel', icon: '⛽', label: 'Fuel & service', hint: 'station + depot lot highlights' },
];

export function createLayers({ cityFx, bubbles, congestion, fuel } = {}) {
  const state = { zones: true, labels: true, bubbles: true, congestion: false, fuel: false };

  const btn = document.getElementById('layersbtn');
  let popover = null;

  function apply(key) {
    const on = state[key];
    if (key === 'zones') cityFx?.setZonesVisible(on);
    else if (key === 'labels') cityFx?.setLabelsVisible(on);
    else if (key === 'bubbles') bubbles?.setEnabled(on);
    else if (key === 'congestion') congestion?.setVisible(on);
    else if (key === 'fuel') fuel?.setEnabled(on);
  }

  function applyAll() { for (const d of LAYER_DEFS) apply(d.key); }

  function renderRows() {
    for (const d of LAYER_DEFS) {
      const row = popover?.querySelector(`.layer-row[data-layer="${d.key}"]`);
      if (!row) continue;
      row.querySelector('.layer-state').textContent = state[d.key] ? 'ON' : 'OFF';
      row.classList.toggle('on', state[d.key]);
      row.setAttribute('aria-pressed', state[d.key] ? 'true' : 'false');
    }
  }

  function open() {
    if (popover) return;
    popover = document.createElement('div');
    popover.id = 'layers-popover';
    popover.className = 'hud-panel';
    popover.setAttribute('role', 'group');
    popover.setAttribute('aria-label', 'Map layers');
    popover.innerHTML = `
      <div class="layers-title">MAP LAYERS</div>
      ${LAYER_DEFS.map((d) => `
        <button class="layer-row" data-layer="${d.key}" aria-pressed="false"
                title="${d.label} — ${d.hint}">
          <span class="layer-icon">${d.icon}</span>
          <span class="layer-label">${d.label}<i>${d.hint}</i></span>
          <span class="layer-state"></span>
        </button>`).join('')}`;
    document.getElementById('hud').appendChild(popover);
    for (const row of popover.querySelectorAll('.layer-row')) {
      row.addEventListener('click', () => toggle(row.dataset.layer));
    }
    renderRows();
    btn?.classList.add('active');
    // click-outside closes (the button itself is handled by its own toggle)
    window.addEventListener('pointerdown', onOutside, true);
  }

  function onOutside(e) {
    if (!popover) return;
    if (popover.contains(e.target) || btn?.contains(e.target)) return;
    close();
  }

  function close() {
    if (!popover) return;
    popover.remove();
    popover = null;
    btn?.classList.remove('active');
    window.removeEventListener('pointerdown', onOutside, true);
  }

  function set(key, on) {
    if (!(key in state)) return false;
    state[key] = !!on;
    apply(key);
    renderRows();
    return true;
  }
  function toggle(key) { return set(key, !state[key]); }

  btn?.addEventListener('click', () => (popover ? close() : open()));
  // Esc closes the popover first (buildtools' Esc then sees nothing pending)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popover) {
      e.stopImmediatePropagation();
      close();
    }
  }, true);

  applyAll();

  return { state, set, toggle, applyGating: applyAll, close, get isOpen() { return !!popover; } };
}
