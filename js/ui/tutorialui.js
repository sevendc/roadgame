// tutorialui.js — the DOM projection of the guided tour (doc/tutorial.md §5):
// a small non-modal dialog at the top-center with the chapter text and
// Next / Skip. The sim never pauses (plan.md §2 doctrine); the panel must not
// intercept canvas events (pointer-events none except the buttons).
//
// Pure engine lives in js/core/tutorial.js; this module only renders.

export function createTutorialUI({ tutorial, onSkip }) {
  // the chapter card slot is static markup in index.html ("tutorial chapter
  // card slot"); create a fallback only if it's missing
  let el = document.getElementById('tutorial');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tutorial';
    document.getElementById('hud')?.appendChild(el);
  }
  el.hidden = true;
  el.innerHTML = `
    <div class="tut-inner">
      <div class="tut-step"></div>
      <div class="tut-text"></div>
      <div class="tut-actions">
        <button class="tut-next">Next</button>
        <button class="tut-skip" title="Skip the tour — everything unlocks (veteran mode)">Skip tour</button>
      </div>
    </div>`;

  const stepEl = el.querySelector('.tut-step');
  const textEl = el.querySelector('.tut-text');
  const nextBtn = el.querySelector('.tut-next');
  const skipBtn = el.querySelector('.tut-skip');
  nextBtn.addEventListener('click', () => tutorial.next());
  skipBtn.addEventListener('click', () => {
    tutorial.skipAll();
    onSkip?.();
  });

  function render() {
    const ch = tutorial.currentChapter();
    if (!tutorial.active || !ch) {
      el.hidden = true;
      return;
    }
    const idx = tutorial.done.length + 1;
    stepEl.textContent = `Tutorial ${idx}`;
    textEl.textContent = ch.text;
    nextBtn.style.display = ch.trigger ? 'none' : ''; // trigger chapters wait for conditions
    el.hidden = false;
  }

  return { render, get hidden() { return el.hidden; } };
}
