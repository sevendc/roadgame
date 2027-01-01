// tutorial.js — the guided tour engine (doc/tutorial.md §5, v1 scope): an
// ordered chapter list, one active chapter at a time, completed by a *trigger
// condition* (never a timer) or the Next button. Pure core: no DOM, no
// three.js — Node-testable (test/tutorial.test.mjs). The DOM projection
// (bottom-center dialog, Next / Skip) lives in js/ui/tutorialui.js.
//
// v1 chapters (T1–T4 + freeplay of tutorial.md §6; the branching unlock
// chapters T5/T7 stay deferred — the unlock toast + tech dialog carry them):
//   welcome    → Next
//   firstRoad  → a dirt segment is committed
//   connect    → the first trip pays (arrival)
//   growth     → the first district annexes a block
//   freeplay   → Next (recap; tour complete)
//
// State { done, active } rides the savegame (tutorial.md §7); skipping the
// tour = veteran mode (everything unlocked, tour never returns).

export const CHAPTERS = [
  {
    id: 'welcome',
    text: 'Welcome to Road Planner! Districts are waiting for traffic — cars pay on arrival, and paid arrivals make the city grow. Drag to orbit, wheel to zoom, right-drag to pan. The bubbles over the map show where cars want to go.',
  },
  {
    id: 'firstRoad',
    text: 'Draw your first road: the Dirt road tool is free — drag from a district\'s street outward, or between two districts. Left-click chains segments, right-click/Esc cancels, Backspace undoes. Watch the budget counter while you drag.',
    trigger: 'dirtBuilt',
  },
  {
    id: 'connect',
    text: 'Now connect: link two district seeds (or a seed to the interstate) so cars can actually drive between them. The waiting bubbles empty as routes appear — every arrival pays.',
    trigger: 'firstArrival',
  },
  {
    id: 'growth',
    text: 'The city is alive: arrivals fill a district\'s growth meter (the bar under its name). Full meter = the district annexes a new block — connect the new streets\' anchors too.',
    trigger: 'firstGrowth',
  },
  {
    id: 'freeplay',
    text: 'That\'s the loop: connect → earn → grow → connect the new parts. Milestones grant unlock points — spend them in the 🌱 tree for streets, curves and the Fuel & Charge station. Watch for jams (frustration bubbles) and upgrade dirt → street → avenue. Good luck!',
  },
];

export function createTutorial({ done = [], active = null, onStep = () => {} } = {}) {
  const doneSet = new Set(done);
  let current = active ?? nextUndone();

  function nextUndone() {
    return CHAPTERS.find((c) => !doneSet.has(c.id))?.id ?? null;
  }

  function complete(id) {
    if (!current || current !== id) return false;
    doneSet.add(id);
    current = nextUndone();
    onStep(current, currentChapter());
    return true;
  }

  function currentChapter() {
    return current ? CHAPTERS.find((c) => c.id === current) ?? null : null;
  }

  return {
    get active() { return current; },
    get done() { return [...doneSet]; },
    get tourDone() { return current === null && doneSet.size >= CHAPTERS.length; },
    currentChapter,

    /** notify(event): completes the active chapter when its trigger matches. */
    notify(event) {
      const ch = currentChapter();
      if (ch && ch.trigger === event) complete(ch.id);
    },
    /** Next button (manual completion of trigger-less chapters). */
    next() {
      const ch = currentChapter();
      if (ch) complete(ch.id);
    },
    /** Skip tour = veteran mode: everything done, never returns. */
    skipAll() {
      for (const c of CHAPTERS) doneSet.add(c.id);
      current = null;
      onStep(null, null);
    },
    toJSON() {
      return { done: [...doneSet], active: current };
    },
  };
}
