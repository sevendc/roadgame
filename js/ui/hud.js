// HUD: top status bar, grouped tool dock, shared road/lot tray, feedback strip,
// Undo/Done buildbar, toasts. UI architecture: doc/ui-overhaul.md.

import {
  ROAD_TYPES_UI, LOT_TYPES_UI,
  createToolState, legacyTool, applyLegacyTool, selectCategory,
  selectRoadType, selectLotType, setDrawMode, toggleReplace, replaceTypeOf,
} from './toolModel.js';
import { createTech, TECH_NODES } from '../core/tech.js';
import { openDialog } from './dialog.js';

// short contextual hint line per active tool (replaces the old wall of text)
const HINTS = {
  select: 'Select a car, station or district · Left-drag: orbit · Right-drag: rotate · Wheel: zoom',
  bulldoze: 'Click a player road or lot to demolish (30% refund) · District roads are locked',
  build: 'Drag to build · Click to chain · Right-click: cancel · Esc: exit',
  curve: 'Drag to build a curve · Scroll: bend the arc · Right-click: cancel · Esc: exit',
  replace: 'Click a road to replace its type (district roads included) · Drag along it to set one-way direction · Esc: exit',
  lot: 'Click a valid spot beside a road to place the lot · Right-click: cancel · Esc: exit',
};

import { assetURL } from '../core/assets.js';

export function createHUD(onToolChange, onSpeedChange, onToast = null, techState = null) {
  const root = document.getElementById('hud');

  // small version badge in the topbar — package.json is the single source of
  // truth; the HTML carries the same fallback text for a no-fetch/first paint
  const versionEl = document.getElementById('version');
  if (versionEl) {
    fetch(assetURL('package.json'))
      .then((r) => (r.ok ? r.json() : null))
      .then((pkg) => { if (pkg?.version) versionEl.textContent = `v${pkg.version}`; })
      .catch(() => { /* keep the HTML fallback */ });
  }

  const stats = {
    budget: document.getElementById('st-budget'),
    trips: document.getElementById('st-trips'),
    avg: document.getElementById('st-avg'),
    cars: document.getElementById('st-cars'),
    wait: document.getElementById('st-wait'),
    income: document.getElementById('st-income'),
    time: document.getElementById('st-time'),
    glyph: document.getElementById('st-glyph'),
    day: document.getElementById('st-day'),
  };
  const toolbar = document.getElementById('toolbar');
  const trayEl = document.getElementById('tool-tray');
  const feedbackEl = document.getElementById('feedback');
  const hintEl = document.getElementById('hint');
  const toastEl = document.getElementById('toast');

  // measured HUD slot heights, consumed by css/ui.css: the mobile inspector
  // bottom-sheets above the tool area and the toast/pause menu clear the
  // wrapping topbar (ui-overhaul.md §4.3, U4)
  const rootStyle = document.documentElement.style;
  const topbarEl = document.getElementById('topbar');
  const toolAreaEl = document.getElementById('tool-area');
  function measureSlots() {
    if (topbarEl) rootStyle.setProperty('--topbar-h', `${topbarEl.offsetHeight}px`);
    if (toolAreaEl) rootStyle.setProperty('--tool-area-h', `${toolAreaEl.offsetHeight}px`);
  }
  if (typeof ResizeObserver !== 'undefined' && topbarEl && toolAreaEl) {
    const slotRO = new ResizeObserver(measureSlots);
    slotRO.observe(topbarEl);
    slotRO.observe(toolAreaEl);
  } else {
    window.addEventListener('resize', measureSlots);
  }
  measureSlots();

  // --- tool state (pure model in js/ui/toolModel.js) --------------------------
  const toolState = createToolState();

  // Undo/Done: always available while a build tool is active.
  let undoFn = null;
  let cancelFn = null;
  const buildbar = document.createElement('div');
  buildbar.id = 'buildbar';
  const undoBtn = document.createElement('button');
  undoBtn.textContent = '↩ Undo';
  undoBtn.title = 'Undo last chained segment';
  undoBtn.addEventListener('click', () => undoFn?.());
  const doneBtn = document.createElement('button');
  doneBtn.textContent = '✓ Done';
  doneBtn.title = 'Finish the road (cancel build mode gesture)';
  doneBtn.classList.add('primary');
  doneBtn.addEventListener('click', () => cancelFn?.());
  buildbar.append(undoBtn, doneBtn);
  (document.getElementById('dock-row') ?? root).appendChild(buildbar);

  // live build-cost chip + validation reason
  const costEl = document.getElementById('cost');
  function setCost(text, over = false) {
    if (!costEl) return;
    if (!text) {
      costEl.textContent = '';
      costEl.classList.remove('show', 'over');
      return;
    }
    costEl.textContent = text;
    costEl.classList.toggle('over', !!over);
    costEl.classList.add('show');
  }

  // --- shared road / lot tray -------------------------------------------------
  const tray = document.createElement('div');
  tray.className = 'tray-inner';

  const roadGroup = document.createElement('div');
  roadGroup.className = 'tray-group';
  roadGroup.id = 'road-tray';
  roadGroup.innerHTML = `
    <div class="tray-head">
      <span class="tray-title" id="tray-title">Build road</span>
      <div class="segmented" id="road-modes" role="group" aria-label="Road drawing mode">
        <button data-mode="straight" title="Straight road segments">Straight</button>
        <button data-mode="curve" title="City street as a circular arc — scroll bends the chord">⌒ Curve</button>
      </div>
    </div>
    <div class="card-row" id="road-cards"></div>
    <div class="tray-foot">
      <button id="replace-toggle" data-action="replace" title="Replace an existing road's type — works on locked district roads too; drag along a road to set a one-way direction">⟳ Replace existing</button>
      <span class="tray-note" id="tray-note">Drag along a road to set one-way direction</span>
    </div>`;
  const roadCards = roadGroup.querySelector('#road-cards');
  for (const rt of ROAD_TYPES_UI) {
    const btn = document.createElement('button');
    btn.className = 'tool-card';
    btn.dataset.tool = rt.key;
    btn.dataset.road = rt.key;
    btn.title = `${rt.label} — $${rt.rate}/m — ${rt.tag}`;
    btn.innerHTML = `<span class="tc-swatch" style="background:${rt.swatch}"></span>`
      + `<span class="tc-name">${rt.label}</span>`
      + `<span class="tc-rate">$${rt.rate}/m</span>`
      + `<span class="tc-tag">${rt.tag}</span>`;
    roadCards.appendChild(btn);
  }

  const lotGroup = document.createElement('div');
  lotGroup.className = 'tray-group';
  lotGroup.id = 'lot-tray';
  lotGroup.innerHTML = `
    <div class="tray-head">
      <span class="tray-title" id="lot-title">Place a lot</span>
      <span class="tray-note">Snaps to the 10 m grid beside a road</span>
    </div>
    <div class="card-row" id="lot-cards"></div>`;
  const lotCards = lotGroup.querySelector('#lot-cards');
  for (const lt of LOT_TYPES_UI) {
    const btn = document.createElement('button');
    btn.className = 'tool-card';
    btn.dataset.tool = lt.key;
    btn.dataset.lot = lt.key;
    if (lt.key === 'depot') btn.id = 'depotbtn';
    btn.title = `${lt.label} — $${lt.rate.toLocaleString()} — ${lt.tag}`;
    btn.innerHTML = `<span class="tc-name">${lt.key === 'fuelStation' ? '⛽ ' : '🔧 '}${lt.label}</span>`
      + `<span class="tc-rate">$${lt.rate.toLocaleString()}</span>`
      + `<span class="tc-tag">${lt.tag}</span>`;
    lotCards.appendChild(btn);
  }
  tray.append(roadGroup, lotGroup);
  trayEl.appendChild(tray);

  const trayTitle = roadGroup.querySelector('#tray-title');
  const replaceToggleEl = roadGroup.querySelector('#replace-toggle');
  const roadModesEl = roadGroup.querySelector('#road-modes');

  // --- tech gating (tutorial.md §2 hook, ui-overhaul §8) ---------------------
  // Gated on fresh games with the tutorial active (main.js passes the state);
  // restored saves / skipped tours = veteran mode (everything unlocked). The
  // predicate is the single source of truth for the road/lot lists. Locked
  // cards stay clickable — the click opens the tech tree focused on that node.
  const tech = createTech(techState ?? {});

  function openTechDialog(focusKey = null) {
    const render = () => {
      const nodes = TECH_NODES.map((n) => {
        const owned = !tech.gated || tech.isUnlocked(n.key);
        const can = tech.canUnlock(n.key) && tech.points >= n.cost;
        const prereq = !owned && !tech.canUnlock(n.key) && n.prereq
          ? TECH_NODES.find((x) => x.key === n.prereq)?.label
          : null;
        const action = owned
          ? `<span class="tech-free">yours</span>`
          : prereq
            ? `<span class="tech-free">needs ${prereq}</span>`
            : `<button class="tech-unlock" data-unlock="${n.key}" ${can ? '' : 'disabled'}>Unlock (1 pt)</button>`;
        return `<div class="tech-node${n.key === focusKey ? ' focus' : ''}" data-key="${n.key}">
          <span class="tech-icon">${n.icon}</span>
          <div class="tech-info"><b>${n.label}</b><span>${n.desc}</span></div>
          ${action}
        </div>`;
      }).join('');
      return `
        <div class="tech-points">Unlock points: <b>${tech.points}</b> — earned from city milestones</div>
        <div class="tech-free">Free from the start: 🟫 Dirt road · ⛔ Bulldoze</div>
        ${nodes}
        <div class="tech-note">Pick a direction — points are scarcer than the tree. Milestones land with the tutorial.</div>`;
    };
    let inst = null;
    const wire = () => {
      for (const b of inst.body.querySelectorAll('button[data-unlock]')) {
        b.addEventListener('click', () => {
          const key = b.dataset.unlock;
          if (tech.unlock(key)) {
            const n = tech.nodeOf(key);
            toast(`${n.label} unlocked — ${n.desc}`, false);
            applyGating();
            inst.body.innerHTML = render();
            wire();
          }
        });
      }
    };
    inst = openDialog({
      id: 'techdialog',
      title: '🌱 Unlocks',
      content: render(),
      onClose: () => { inst = null; },
    });
    wire();
    applyGating(); // reflect the current state on the tray too
  }

  // re-apply the locked state to the tray (gating flag flips / unlocks happen)
  function applyGating() {
    const g = tech.gated;
    const lock = (btn, key) => btn.classList.toggle('locked', g && !tech.isUnlocked(key));
    for (const btn of roadCards.querySelectorAll('button[data-road]')) lock(btn, btn.dataset.road);
    for (const btn of lotCards.querySelectorAll('button[data-lot]')) lock(btn, btn.dataset.lot);
    for (const btn of roadModesEl.querySelectorAll('button[data-mode]')) {
      if (btn.dataset.mode === 'curve') lock(btn, 'curve');
    }
    lock(replaceToggleEl, 'replace');
    const techBtn = document.getElementById('techbtn');
    techBtn?.classList.toggle('has-points', tech.points > 0);
  }

  const techBtnEl = document.getElementById('techbtn');
  techBtnEl?.addEventListener('click', () => openTechDialog());

  // --- tool interactions ------------------------------------------------------
  const setCategory = (cat) => { selectCategory(toolState, cat); syncUI(); };
  const setRoad = (key) => { selectRoadType(toolState, key); syncUI(); };
  const setLot = (key) => { selectLotType(toolState, key); syncUI(); };
  const setMode = (mode) => {
    if (toolState.action === 'replace') return;
    setDrawMode(toolState, mode);
    syncUI();
  };

  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const cat = btn.dataset.cat;
    if (!cat) return;
    if (cat === 'select' || cat === 'bulldoze') setCategory(cat);
    else if (toolState.category === cat) setCategory('select'); // click active category → exit
    else setCategory(cat);
  });
  roadCards.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-road]');
    if (!btn) return;
    if (btn.classList.contains('locked')) { openTechDialog(btn.dataset.road); return; }
    setRoad(btn.dataset.road);
  });
  lotCards.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-lot]');
    if (!btn) return;
    if (btn.classList.contains('locked')) { openTechDialog(btn.dataset.lot); return; }
    setLot(btn.dataset.lot);
  });
  roadModesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    if (btn.classList.contains('locked')) { openTechDialog('curve'); return; }
    setMode(btn.dataset.mode);
  });
  replaceToggleEl.addEventListener('click', () => {
    if (replaceToggleEl.classList.contains('locked')) { openTechDialog('replace'); return; }
    toggleReplace(toolState);
    syncUI();
  });

  function hintFor(tool) {
    if (tool === 'select') return HINTS.select;
    if (tool === 'bulldoze') return HINTS.bulldoze;
    if (tool === 'replace') return HINTS.replace;
    if (tool === 'curve') return HINTS.curve;
    if (tool === 'fuelStation' || tool === 'depot') return HINTS.lot;
    return HINTS.build;
  }

  function syncUI() {
    const t = legacyTool(toolState);
    const cat = toolState.category;
    const tb = t === 'bulldoze' ? 'bulldoze' : t === 'select' ? 'select' : 'build';
    const pressed = (el, on) => el.setAttribute('aria-pressed', on ? 'true' : 'false');

    // dock category highlight
    for (const btn of toolbar.querySelectorAll('button[data-cat]')) {
      const c = btn.dataset.cat;
      const on = c === cat;
      btn.classList.toggle('active', on);
      pressed(btn, on);
    }
    // tray visibility
    trayEl.hidden = !(cat === 'road' || cat === 'lot');
    roadGroup.hidden = cat !== 'road';
    lotGroup.hidden = cat !== 'lot';
    // road cards / modes / replace toggle
    for (const btn of roadCards.querySelectorAll('button[data-road]')) {
      const on = cat === 'road' && toolState.roadType === btn.dataset.road;
      btn.classList.toggle('active', on);
      pressed(btn, on);
    }
    for (const btn of roadModesEl.querySelectorAll('button[data-mode]')) {
      const on = toolState.drawMode === btn.dataset.mode;
      btn.classList.toggle('active', on);
      pressed(btn, on);
      btn.disabled = toolState.action === 'replace';
    }
    replaceToggleEl.classList.toggle('active', toolState.action === 'replace');
    pressed(replaceToggleEl, toolState.action === 'replace');
    trayTitle.textContent = toolState.action === 'replace' ? 'Replace with' : 'Build road';
    // lot cards
    for (const btn of lotCards.querySelectorAll('button[data-lot]')) {
      const on = cat === 'lot' && toolState.lotType === btn.dataset.lot;
      btn.classList.toggle('active', on);
      pressed(btn, on);
    }

    setCost(null);
    hintEl.textContent = hintFor(t);
    document.body.classList.toggle('building', tb === 'build');
    document.body.classList.toggle('replacing', t === 'replace');
    document.body.classList.toggle('tray-open', !trayEl.hidden);
    applyGating();
    onToolChange?.(t);
  }

  // public API kept compatible with buildtools/main/tests
  function setTool(t) {
    applyLegacyTool(toolState, t);
    syncUI();
  }
  function setReplaceType(t) {
    applyLegacyTool(toolState, 'replace');
    selectRoadType(toolState, t);
    syncUI();
  }

  function toast(msg, isError = true) {
    // toast stack (ui-overhaul.md §6, U5): max 3 visible, newest last, events
    // only — live validation still goes through the #feedback cost chip
    const item = document.createElement('div');
    item.className = `toast-item ${isError ? 'error' : 'info'}`;
    item.textContent = msg;
    toastEl.appendChild(item);
    while (toastEl.children.length > 3) toastEl.firstChild.remove();
    requestAnimationFrame(() => item.classList.add('show'));
    setTimeout(() => {
      item.classList.remove('show');
      setTimeout(() => item.remove(), 260);
    }, 2600);
    onToast?.(msg, isError); // SFX hook (settings.md S2): the toast blip
  }

  function update(s) {
    stats.budget.textContent = `$${Math.floor(s.budget).toLocaleString()}`;
    stats.budget.classList.toggle('low', s.budget < 100);
    stats.trips.textContent = s.trips;
    stats.avg.textContent = s.avgTrip > 0 ? `${s.avgTrip.toFixed(0)}s` : '—';
    stats.cars.textContent = s.cars;
    stats.wait.textContent = s.waiting;
    stats.wait.classList.toggle('warn', s.waiting > 0);
    stats.income.textContent = `+$${s.incomePerMin}/min`;
    // in-game clock (plan.md M2): time of day + game day + day-bar cursor
    if (s.clock) {
      stats.time.textContent = s.clock.time;
      stats.glyph.textContent = s.clock.glyph;
      stats.day.textContent = s.clock.day;
      const cursor = document.getElementById('daybar-cursor');
      if (cursor) cursor.style.left = `${(s.clock.hourPct * 100).toFixed(2)}%`;
    }
  }

  function setBuildActions(undo, cancel) {
    undoFn = undo;
    cancelFn = cancel;
  }
  function setResetAction(fn) { resetFn = fn; }

  // F4: the Service Depot tool unlocks with the first Fuel & Charge station
  // (stays unlocked after that). The disabled attribute also greys the button.
  function setDepotUnlocked(unlocked) {
    const btn = document.getElementById('depotbtn');
    if (btn) btn.disabled = !unlocked;
  }

  // --- simulation speed controls ----------------------------------------------
  let speed = 1;
  const timectl = document.getElementById('timectl');
  const pauseMenu = document.getElementById('pausemenu');
  let resetFn = null;
  pauseMenu?.querySelector('#resetbtn')?.addEventListener('click', () => resetFn?.());
  function setSpeed(s) {
    speed = s;
    for (const btn of timectl.querySelectorAll('button[data-speed]')) {
      const on = Number(btn.dataset.speed) === s;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (pauseMenu) pauseMenu.hidden = s !== 0;
    onSpeedChange?.(s);
  }
  timectl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-speed]');
    if (!btn) return;
    setSpeed(Number(btn.dataset.speed));
  });

  // initial UI state (main calls hud.setTool('street') after wiring buildtools)
  syncUI();

  return {
    update, toast, setTool, setCost, setBuildActions, setResetAction, setSpeed,
    setDepotUnlocked, setReplaceType,
    tech, applyGating, openTechDialog,
    get replaceType() { return replaceTypeOf(toolState); },
    get toolState() { return toolState; },
    get tool() { return legacyTool(toolState); },
    get speed() { return speed; },
  };
}
