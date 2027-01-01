// tech.js — the tech-tree core (doc/tutorial.md §2/§4, M1): plain progression
// state the UI reads, no DOM, no sim. `{ points, unlocked, chosenOrder }` is
// the savegame shape (the savegame bump lands with the tutorial milestone —
// until then nothing mutates the state in normal play).
//
// Gating: `gated = true` locks the tools listed below; the flag defaults OFF
// and turns on only when the tutorial is active (tutorial.md §2), so existing
// tests/play are unaffected. Node tests run with gating off.
//
// Ladder (prereqs are the spine only — the player picks a direction):
//   dirt, bulldoze          free, yours from the start
//   street                  1 pt
//   curve / avenue / oneway / replace   1 pt, needs street
//   highway                 1 pt, needs avenue
//   fuelStation             1 pt, independent branch
//   depot                   NOT tech-gated (unlocks with the first station, F4)

export const TECH_FREE = ['dirt', 'bulldoze'];

export const TECH_NODES = [
  { key: 'street', icon: '🛣', label: 'City street', desc: '$8/m · 1+1 standard lanes', cost: 1, prereq: null },
  { key: 'curve', icon: '⌒', label: 'Curve bends', desc: 'bend street arcs while dragging', cost: 1, prereq: 'street' },
  { key: 'avenue', icon: '🛣', label: 'Avenue', desc: '$20/m · 2+2 fast lanes', cost: 1, prereq: 'street' },
  { key: 'oneway', icon: '➡', label: 'One-way street', desc: '$5/m · single-lane flow', cost: 1, prereq: 'street' },
  { key: 'replace', icon: '⟳', label: 'Replace road', desc: "change a road's type in place", cost: 1, prereq: 'street' },
  { key: 'highway', icon: '🛣', label: 'Highway', desc: '$50/m · no junctions, needs ramps', cost: 1, prereq: 'avenue' },
  { key: 'fuelStation', icon: '⛽', label: 'Fuel & Charge', desc: '$1,500 · stranded cars refuel here', cost: 1, prereq: null },
];

export function createTech({ gated = false, points = 0, unlocked = [], chosenOrder = [] } = {}) {
  const state = {
    gated,
    points,
    unlocked: new Set([...TECH_FREE, ...unlocked]),
    chosenOrder: [...chosenOrder],
  };

  function nodeOf(key) { return TECH_NODES.find((n) => n.key === key) ?? null; }

  return {
    get gated() { return state.gated; },
    set gated(v) { state.gated = !!v; },
    get points() { return state.points; },
    get chosenOrder() { return [...state.chosenOrder]; },
    nodeOf,

    // the single predicate road lists/buildtools read (tutorial.md §2)
    isUnlocked(key) { return !state.gated || state.unlocked.has(key); },

    canUnlock(key) {
      const n = nodeOf(key);
      if (!n || state.unlocked.has(key)) return false;
      return !n.prereq || state.unlocked.has(n.prereq);
    },

    unlock(key) {
      const n = nodeOf(key);
      if (!this.canUnlock(key) || state.points < n.cost) return false;
      state.points -= n.cost;
      state.unlocked.add(key);
      state.chosenOrder.push(key);
      return true;
    },

    grantPoints(n) { state.points += Math.max(0, n | 0); },

    toJSON() {
      return {
        gated: state.gated,
        points: state.points,
        unlocked: [...state.unlocked],
        chosenOrder: [...state.chosenOrder],
      };
    },
  };
}

// restore from a savegame's tech blob (missing fields → defaults; gated is
// part of the blob — a gated fresh game that reloads stays gated)
export function techFromJSON(data) {
  const d = data ?? {};
  return createTech({
    gated: !!d.gated,
    points: Number.isFinite(d.points) ? d.points : 0,
    unlocked: Array.isArray(d.unlocked) ? d.unlocked.filter((k) => TECH_NODES.some((n) => n.key === k)) : [],
    chosenOrder: Array.isArray(d.chosenOrder) ? [...d.chosenOrder] : [],
  });
}
