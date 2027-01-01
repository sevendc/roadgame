// milestones.js — unlock-point driver (doc/tutorial.md §3): watches a plain
// snapshot of existing sim state, fires each milestone ONCE, grants points,
// emits onFire (main.js: toast + tech-tree pulse + tutorial advance). Pure
// core: no DOM, no three.js — Node-testable (test/tutorial.test.mjs).
//
// One-shot per savegame: the fired set rides the savegame (toJSON), so a
// restored city never re-awards. Points are intentionally a little scarcer
// than the tree needs — the player picks a direction, not everything.

export const MILESTONES = [
  { id: 'firstConnection', label: 'First connection — a trip paid on arrival', points: 1,
    test: (s) => s.trips >= 1 },
  { id: 'firstEarnings', label: 'First earnings — $500 total income', points: 1,
    test: (s) => s.earned >= 500 },
  { id: 'firstGrowth', label: 'The city grows — a district annexed a block', points: 1,
    test: (s) => s.grew },
  { id: 'firstBud', label: 'First bud — a brand-new district appeared', points: 1,
    test: (s) => s.budded },
  { id: 'firstFuelTrouble', label: 'First fuel trouble — a car ran dry', points: 1,
    test: (s) => s.stranded },
  { id: 'firstRefuelPaid', label: 'First refuel paid — station income', points: 1,
    test: (s) => s.fuelEarned > 0 },
];

export function createMilestones({ fired = [], onFire = () => {} } = {}) {
  const done = new Set(fired);
  return {
    get fired() { return [...done]; },
    /** snapshot: { trips, earned, fuelEarned, stranded, grew, budded } — flags are sticky. */
    update(snapshot) {
      const firedNow = MILESTONES.filter((m) => !done.has(m.id) && m.test(snapshot));
      for (const m of firedNow) {
        done.add(m.id);
        onFire(m);
      }
      return firedNow;
    },
    toJSON() { return [...done]; },
  };
}
