// daycycle.js — the in-game clock + rush-hour curve (doc/plan.md M2).
// 1 game day = DAY_LENGTH sim-seconds (8 min at 1×; 1 real minute at 8×).
// The clock derives from fleet.simT — the savegame's top-level `simT` field —
// so it survives saves/restores with no format change. A fresh game starts at
// 07:00 (dawn, with the morning rush approaching) via CLOCK_OFFSET.
//
// The demand multiplier is a smooth function of the time of day: circular
// cosine bumps on the 24 h ring — morning rush ≈1.8× at 08:00, evening rush
// ≈1.7× at 17:30, night trough ≈0.3× at 03:30, midday ≈1×. demand.js scales
// its portal spawn cadence by it and divides resident rest times by it
// (scaledRest), so the city visibly swells and calms with the day.

export const DAY_LENGTH = 480;   // sim-seconds per game day
export const HOURS_PER_DAY = 24;
const CLOCK_OFFSET = (7 / 24) * DAY_LENGTH; // simT 0 reads 07:00

// time of day in hours [0, 24)
export function hourOfDay(simT) {
  const t = simT + CLOCK_OFFSET;
  return ((t % DAY_LENGTH) / DAY_LENGTH) * HOURS_PER_DAY;
}

// 1-based game day
export function dayOf(simT) {
  return Math.floor((simT + CLOCK_OFFSET) / DAY_LENGTH) + 1;
}

// "08:24" style label
export function clockLabel(simT) {
  const h = hourOfDay(simT);
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// glyph for the phase of day
export function phaseGlyph(simT) {
  const h = hourOfDay(simT);
  return h >= 6.5 && h < 19.5 ? '☀' : '☾';
}

// demand multiplier over the day (deterministic f(simT))
export function demandMultiplier(simT) {
  const h = hourOfDay(simT);
  const bump = (center, width, amp) => {
    let d = Math.abs(h - center);
    d = Math.min(d, HOURS_PER_DAY - d);
    if (d >= width) return 1;
    return 1 + amp * 0.5 * (1 + Math.cos((d / width) * Math.PI));
  };
  const morning = bump(8, 2.5, 0.8);     // 1.8× at 08:00
  const evening = bump(17.5, 2.5, 0.7);  // 1.7× at 17:30
  const night = bump(3.5, 2.0, -0.7);    // 0.3× at 03:30
  return Math.max(0.15, Math.min(2, morning * evening * night));
}

// scale a rest/park duration by the current demand (busy hours = shorter
// rests, quiet hours = longer ones)
export function scaledRest(simT, seconds) {
  return seconds / demandMultiplier(simT);
}
