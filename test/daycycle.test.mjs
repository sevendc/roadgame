// Node test for the in-game clock + rush-hour curve (doc/plan.md M2,
// js/core/daycycle.js). Run: node test/daycycle.test.mjs
import { createNetwork, buildFromLines, buildGraph, ensureAnchors, addSegment, validateSegment } from '../js/core/roadgraph.js';
import { DAY_LENGTH, hourOfDay, dayOf, clockLabel, phaseGlyph, demandMultiplier, scaledRest } from '../js/core/daycycle.js';
import { createDemand, demandTick } from '../js/core/demand.js';
import { createFleet, trafficStep } from '../js/core/traffic.js';
import { createEconomy } from '../js/core/economy.js';
import { createDistricts } from '../js/core/districts.js';
import { createMapNetwork, TEST_MAP } from '../js/data/maps/testmap.js';
import { mulberry32 } from '../js/core/math2d.js';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
}

// --- clock basics -----------------------------------------------------------------
{
  check('a fresh game reads 07:00 on day 1', clockLabel(0) === '07:00' && dayOf(0) === 1);
  check('one day later reads 07:00 on day 2',
    clockLabel(DAY_LENGTH) === '07:00' && dayOf(DAY_LENGTH) === 2);
  check('hourOfDay wraps at 24', hourOfDay(DAY_LENGTH * 1.5) === hourOfDay(DAY_LENGTH * 0.5));
  check('label format is zero-padded HH:MM', /^0[0-9]:[0-5]\d$/.test(clockLabel(0)));
  check('glyph: sun in the day, moon at night',
    phaseGlyph((9 / 24) * DAY_LENGTH - (7 / 24) * DAY_LENGTH) === '☀'
      && phaseGlyph((23 / 24) * DAY_LENGTH - (7 / 24) * DAY_LENGTH) === '☾');
}

// --- the rush-hour curve ------------------------------------------------------------
{
  // simT for a given clock hour: simT = (h - 7) / 24 * DAY_LENGTH (mod day)
  const at = (h) => ((h - 7 + 24) % 24) / 24 * DAY_LENGTH;
  const mPeak = demandMultiplier(at(8));
  const mEvening = demandMultiplier(at(17.5));
  const mNight = demandMultiplier(at(3.5));
  const mMidday = demandMultiplier(at(12));
  check('morning rush peaks ≈1.8× at 08:00', mPeak > 1.75 && mPeak < 1.85, mPeak.toFixed(3));
  check('evening rush peaks ≈1.7× at 17:30', mEvening > 1.65 && mEvening < 1.75, mEvening.toFixed(3));
  check('night trough ≈0.3× at 03:30', mNight > 0.25 && mNight < 0.35, mNight.toFixed(3));
  check('midday baseline ≈1.0×', Math.abs(mMidday - 1) < 0.01, mMidday.toFixed(3));
  check('never below 0.15 or above 2', [0, DAY_LENGTH / 4, DAY_LENGTH / 2]
    .concat([0, 60, 120, 240, 360]).every((t) => demandMultiplier(t) >= 0.15 && demandMultiplier(t) <= 2));
  // continuity + periodicity over two days (slope of the steepest bump is
  // ≈0.4/game-hour by construction — assert no worse jumps than that)
  let maxSlope = 0;
  for (let t = 0; t < DAY_LENGTH * 2; t += DAY_LENGTH / 96) {
    maxSlope = Math.max(maxSlope, Math.abs(demandMultiplier(t + DAY_LENGTH / 96) - demandMultiplier(t)) / 0.25);
  }
  check('curve is continuous (slope < 0.6 per game-hour)', maxSlope < 0.6, maxSlope.toFixed(3));
  check('curve is periodic across days',
    Math.abs(demandMultiplier(at(8) + DAY_LENGTH) - mPeak) < 1e-9);
  // rests scale inversely: peak hours shorten rests
  check('scaledRest: rush hour shortens rests vs the night trough',
    scaledRest(at(8), 30) < scaledRest(at(3.5), 30) / 3);
}

// --- integration: portal spawn attempts follow the curve --------------------------
{
  // deterministic mini world: a portal with NO connection — every portal
  // spawn attempt then queues as waiting demand, so `waiting.length` counts
  // ATTEMPTS exactly (no portal-throughput cap confounding the ratio). The
  // 20 s window is one game-hour wide, centered on the flat part of each
  // phase. Math.random is stubbed with a fixed LCG so both runs are
  // deterministic (demand.js rolls stagger/anchor/park rng every tick).
  const mini = {
    extraAnchors: [{ name: 'Portal', anchors: [{ x: 500, z: 20 }] }],
    districtSeeds: [
      { name: 'D1', type: 'housing', color: 0xe8c46a, cells: [[8, 0]] },
    ],
    demand: [
      { from: 'Portal', toType: 'housing', rate: 1.0, types: { cityCar: 1 } },
    ],
    lines: [{ a: { x: 400, z: 20 }, b: { x: 600, z: 20 }, type: 'highway', locked: true }],
  };
  const reg = createDistricts(mini);
  const net = createNetwork();
  buildFromLines(net, [...reg.lines, ...mini.lines]);
  ensureAnchors(net, [...reg.anchorHolders(), ...mini.extraAnchors]);
  const graph = buildGraph(net); // no connector: portal→D1 unroutable

  const realRandom = Math.random;
  let rngState = 0x2f6e2b1;
  Math.random = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  const RUN = 20; // 20 sim-s = one game-hour, centered on the phase
  const attemptsRun = (centerHour) => {
    const f2 = createFleet();
    const d2 = createDemand(mini, reg);
    const start = ((centerHour - 7 + 24) % 24) / 24 * DAY_LENGTH - RUN / 2;
    for (let i = 0; i < RUN * 30; i++) {
      f2.simT = start + i / 30; // the multiplier follows the phase window
      demandTick(d2, net, graph, f2, 1 / 30);
    }
    return d2.waiting.length; // one waiting entry per spawn attempt
  };

  const peak = attemptsRun(8);        // morning rush
  const midday = attemptsRun(12);     // baseline
  const night = attemptsRun(3.5);     // trough
  Math.random = realRandom;
  console.log(`    (attempts per game-hour: rush=${peak}, midday=${midday}, night=${night})`);
  check('rush hour demand ≈ 1.8× baseline, night ≈ 0.3–0.5×',
    peak > midday * 1.5 && night < midday * 0.7 && peak > night * 3,
    `rush=${peak} midday=${midday} night=${night}`);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nDay-cycle tests passed.');
