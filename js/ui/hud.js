// HUD: top status bar, build toolbar, Undo/Done buildbar, toasts.

// hint line differs between mouse/trackpad and touch screens
const DESKTOP_HINT = '1) Pick a road type  2) Left-drag to build, or click-click-click to chain a road · Wheel: bend into a curve · Shift+drag: pan · Right-drag: rotate · Right-click: cancel · Backspace: undo';
const TOUCH_HINT = '1) Pick a road type  2) Drag: build road · Tap-tap-tap: chain · Pinch: zoom + pan · Select tool: orbit';

export function createHUD(onToolChange) {
  const root = document.getElementById('hud');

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

  const hintEl = document.getElementById('hint');
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  hintEl.textContent = coarsePointer ? TOUCH_HINT : DESKTOP_HINT;

  let tool = 'select';
  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tool]');
    if (!btn) return;
    setTool(btn.dataset.tool);
  });

  function setTool(t) {
    tool = t;
    for (const btn of toolbar.querySelectorAll('button[data-tool]')) {
      btn.classList.toggle('active', btn.dataset.tool === t);
    }
    document.body.classList.toggle('building', t !== 'select' && t !== 'bulldoze');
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

  return { update, toast, setTool, setBuildActions, get tool() { return tool; } };
}
