// dialog.js — the shared modal shell (doc/ui-overhaul.md §8, U5): one backdrop,
// one dialog at a time, Esc / ✕ / click-backdrop to close, basic focus trap,
// hotkey isolation (capture-phase keydown is swallowed while a dialog is open,
// so buildtools/inspector/pause hotkeys never fire underneath).
//
// Consumers keep their element ids (sharemodal / propdialog / techdialog) —
// the id lands on the backdrop, descendant selectors in css/ui.css keep working.

// single active dialog (doc §4.3: only one modal at a time)
let active = null;

export function openDialog({ id = '', title = '', className = '', content = null, onClose = null }) {
  if (active) active.close(); // supersede: the old onClose still runs (cleanup)
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  if (id) backdrop.id = id;

  const box = document.createElement('div');
  box.className = `dialog ${className}`.trim();
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  if (title) box.setAttribute('aria-label', title);
  box.innerHTML = `
    <div class="dialog-head">
      <span class="dialog-title"></span>
      <button class="dialog-close" title="Close (Esc)" aria-label="Close dialog">✕</button>
    </div>
    <div class="dialog-body"></div>`;
  box.querySelector('.dialog-title').textContent = title;
  const body = box.querySelector('.dialog-body');
  if (typeof content === 'string') body.innerHTML = content;
  else if (content) body.appendChild(content);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  let closed = false;
  function close() {
    if (closed) return; // idempotent (onClose must run exactly once)
    closed = true;
    window.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    active = null;
    prevFocus?.focus?.();
    onClose?.();
  }

  function focusables() {
    return [...box.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')]
      .filter((el) => !el.disabled && el.tabIndex !== -1 && el.offsetParent !== null);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation(); // buildtools/inspector/pause hotkeys are window-bubble listeners
      close();
      return;
    }
    if (e.key === 'Tab') {
      // keep focus inside the dialog
      const f = focusables();
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0];
      const last = f[f.length - 1];
      if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return; // let Tab move freely inside
    }
    // swallow every other hotkey (Space pause, Backspace undo, tool keys)
    e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', onKey, true);

  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
  box.querySelector('.dialog-close').addEventListener('click', close);

  const inst = { el: backdrop, body, close };
  active = inst;

  // initial focus: first focusable (the ✕ at worst)
  const f = focusables();
  (f[0] ?? box).focus?.();

  return inst;
}

export function closeDialog() { active?.close(); }
export function activeDialog() { return active; }
