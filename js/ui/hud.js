// HUD: top status bar, build toolbar, Undo/Done buildbar, toasts.

// hint line differs between mouse/trackpad and touch screens
const DESKTOP_HINT = '1) Pick a road type  2) Left-drag to build, or click-click-click to chain a road · Curve tool: scroll bends the arc · Shift+drag: pan · Right-drag: rotate · Right-click: cancel · Backspace: undo';
const TOUCH_HINT = '1) Pick a road type  2) Drag: build road · Tap-tap-tap: chain · Pinch: zoom + pan · Select tool: orbit';
const DESKTOP_REPLACE_HINT = 'Replace: click a road to change its type (district roads included) · Drag along it to set a one-way direction · Esc: exit';
const TOUCH_REPLACE_HINT = 'Replace: tap a road to change its type · Drag along it to set a one-way direction · Done: exit';

export function createHUD(onToolChange, onSpeedChange) {
  const root = document.getElementById('hud');

  // small version badge in the topbar — package.json is the single source of
  // truth; the HTML carries the same fallback text for a no-fetch/first paint
  const versionEl = document.getElementById('version');
  if (versionEl) {
    fetch(new URL('../../package.json', import.meta.url))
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
  };
  const toolbar = document.getElementById('toolbar');
  const toastEl = document.getElementById('toast');

  // Undo/Done: the touch (and trackpad) equivalent of Backspace/Esc — visible
  // whenever a road tool is active. Wired later via setBuildActions.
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
  root.appendChild(buildbar);

  // live build-cost chip: shown while a road/station preview is active
  // (buildtools calls setCost with the evaluated cost or the validation reason)
  const costEl = document.createElement('div');
  costEl.id = 'cost';
  root.appendChild(costEl);
  function setCost(text, over = false) {
    if (!text) {
      costEl.textContent = '';
      costEl.classList.remove('show', 'over');
      return;
    }
    costEl.textContent = text;
    costEl.classList.toggle('over', !!over);
    costEl.classList.add('show');
  }

  // Replace-tool target picker: visible while the Replace tool is active. The
  // actual road-type keys live here; buildtools reads hud.replaceType.
  let replaceType = 'oneway';
  const replacebar = document.createElement('div');
  replacebar.id = 'replacebar';
  const rbTitle = document.createElement('div');
  rbTitle.className = 'rb-title';
  rbTitle.textContent = 'Replace with';
  replacebar.appendChild(rbTitle);
  for (const [key, label] of [['dirt', 'Dirt'], ['street', 'Street'], ['avenue', 'Avenue'], ['highway', 'Highway'], ['oneway', '→ One-way']]) {
    const btn = document.createElement('button');
    btn.dataset.replace = key;
    btn.textContent = label;
    replacebar.appendChild(btn);
  }
  root.appendChild(replacebar);
  function setReplaceType(t) {
    replaceType = t;
    for (const btn of replacebar.querySelectorAll('button[data-replace]')) {
      btn.classList.toggle('active', btn.dataset.replace === t);
    }
  }
  replacebar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-replace]');
    if (btn) setReplaceType(btn.dataset.replace);
  });
  setReplaceType(replaceType);

  const hintEl = document.getElementById('hint');
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const baseHint = coarsePointer ? TOUCH_HINT : DESKTOP_HINT;
  hintEl.textContent = baseHint;

  let tool = 'select';
  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tool]');
    if (!btn) return;
    const t = btn.dataset.tool;
    // clicking the active construction tool again turns construction off
    // (same as Select) — a quick way out without hunting for Select
    if (t === tool && t !== 'select' && t !== 'bulldoze') setTool('select');
    else setTool(t);
  });

  function setTool(t) {
    tool = t;
    setCost(null);
    for (const btn of toolbar.querySelectorAll('button[data-tool]')) {
      btn.classList.toggle('active', btn.dataset.tool === t);
    }
    document.body.classList.toggle('building', t !== 'select' && t !== 'bulldoze');
    document.body.classList.toggle('replacing', t === 'replace');
    hintEl.textContent = t === 'replace'
      ? (coarsePointer ? TOUCH_REPLACE_HINT : DESKTOP_REPLACE_HINT)
      : baseHint;
    onToolChange?.(t);
  }

  let toastTimer = null;
  function toast(msg, isError = true) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('error', isError);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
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
  }

  function setBuildActions(undo, cancel) {
    undoFn = undo;
    cancelFn = cancel;
  }
  function setResetAction(fn) { resetFn = fn; }

  // F4: the Service Depot tool unlocks with the first Fuel & Charge station
  // (stays unlocked after that). The disabled attribute also greys the button.
  function setDepotUnlocked(unlocked) {
    const btn = toolbar.querySelector('#depotbtn');
    if (btn) btn.disabled = !unlocked;
  }

  // --- simulation speed controls (pause / play / 4× fast-forward) -----------
  // Buttons live in the topbar; the active button tracks the current speed.
  // setSpeed is also called from the keyboard shortcut (Space toggles pause).
  let speed = 1;
  const timectl = document.getElementById('timectl');
  // pause menu (minimal): visible while the sim is frozen; its single Reset
  // action is registered by main.js — it needs save/boot access
  const pauseMenu = document.getElementById('pausemenu');
  let resetFn = null;
  pauseMenu?.querySelector('#resetbtn')?.addEventListener('click', () => resetFn?.());
  function setSpeed(s) {
    speed = s;
    for (const btn of timectl.querySelectorAll('button[data-speed]')) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === s);
    }
    if (pauseMenu) pauseMenu.hidden = s !== 0;
    onSpeedChange?.(s);
  }
  timectl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-speed]');
    if (!btn) return;
    setSpeed(Number(btn.dataset.speed));
  });

  return { update, toast, setTool, setCost, setBuildActions, setResetAction, setSpeed, setDepotUnlocked, setReplaceType, get replaceType() { return replaceType; }, get tool() { return tool; }, get speed() { return speed; } };
}
