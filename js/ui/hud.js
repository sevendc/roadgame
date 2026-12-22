// HUD: top status bar, build toolbar, toasts.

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

  return { update, toast, setTool, get tool() { return tool; } };
}
