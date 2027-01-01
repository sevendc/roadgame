// Node tests for the tutorial + milestone core (doc/tutorial.md §3/§5/§7):
// milestone one-shot semantics, point granting + spending, tour progression
// (triggers + skip = veteran mode), and the savegame round-trip of the tech /
// tutorial / milestones blobs. Run: node test/tutorial.test.mjs

import { createMilestones, MILESTONES } from '../js/core/milestones.js';
import { createTutorial, CHAPTERS } from '../js/core/tutorial.js';
import { createTech, techFromJSON } from '../js/core/tech.js';
import { captureGame, applyGame } from '../js/core/savegame.js';
import { createNetwork, buildFromLines } from '../js/core/roadgraph.js';
import { createDistricts } from '../js/core/districts.js';
import { createEconomy } from '../js/core/economy.js';
import { createFleet } from '../js/core/traffic.js';
import { createDemand } from '../js/core/demand.js';
import { mulberry32 } from '../js/core/math2d.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// milestones: one-shot + grant ----------------------------------------------------
{
  const fired = [];
  const m = createMilestones({ onFire: (x) => fired.push(x.id) });
  m.update({ trips: 0, earned: 0, fuelEarned: 0, stranded: false, grew: false, budded: false });
  check('no milestones on an empty snapshot', fired.length === 0);
  m.update({ trips: 3, earned: 600, fuelEarned: 0, stranded: false, grew: false, budded: false });
  check('connection + earnings fire once each', fired.length === 2 && fired.includes('firstConnection') && fired.includes('firstEarnings'));
  m.update({ trips: 9, earned: 900, fuelEarned: 0, stranded: false, grew: false, budded: false });
  check('one-shot: no refire on later snapshots', fired.length === 2);
  m.update({ trips: 9, earned: 900, fuelEarned: 5, stranded: true, grew: true, budded: true });
  check('fuel trouble + growth + bud fire together', fired.length === 6 && fired.includes('firstRefuelPaid') && fired.includes('firstFuelTrouble') && fired.includes('firstGrowth') && fired.includes('firstBud'));
  check('restore from toJSON: fired set survives', createMilestones({ fired: m.toJSON() }).fired.length === 6);
  check('every milestone has a label + points', MILESTONES.every((x) => x.label && x.points >= 1));
}

// tech: points gate unlocks (spend + prereq) ---------------------------------------
{
  const t = createTech({ gated: true });
  check('gated tech starts with dirt only', t.isUnlocked('dirt') && !t.isUnlocked('street'));
  t.grantPoints(1);
  check('canUnlock respects prereqs', t.canUnlock('street') && !t.canUnlock('avenue'));
  check('unlock spends the point', t.unlock('street') && t.points === 0 && t.isUnlocked('street'));
  t.grantPoints(1);
  check('avenue needs street (now ok)', t.canUnlock('avenue') && t.unlock('avenue'));
  check('toJSON/restore round-trip', (() => {
    const t2 = techFromJSON(t.toJSON());
    return t2.points === t.points && t2.isUnlocked('avenue') && !t2.isUnlocked('curve');
  })());
}

// tour progression ------------------------------------------------------------------
{
  const t = createTutorial();
  check('tour starts at welcome', t.active === 'welcome' && t.currentChapter().id === 'welcome');
  t.next();
  check('Next completes the trigger-less chapter', t.active === 'firstRoad');
  t.notify('dirtBuilt');
  check('trigger completes firstRoad → connect', t.active === 'connect');
  t.notify('dirtBuilt'); // wrong event: no advance
  check('unmatched triggers do not advance', t.active === 'connect');
  t.notify('firstArrival');
  check('arrival trigger advances to growth', t.active === 'growth');
  t.notify('firstGrowth');
  check('growth trigger advances to freeplay', t.active === 'freeplay');
  t.next();
  check('tour complete', t.tourDone && t.active === null);
  const t2 = createTutorial({ done: t.done, active: t.active });
  check('restored finished tour stays done', t2.tourDone);
  const t3 = createTutorial();
  t3.skipAll();
  check('skip = veteran mode (tourDone, nothing active)', t3.tourDone);
  check('chapter ids are unique', new Set(CHAPTERS.map((c) => c.id)).size === CHAPTERS.length);
}

// savegame round-trip (v4 blobs; v3 legacy accepted) --------------------------------
{
  const map = {
    districtSeeds: [{ name: 'H', type: 'housing', color: 1, cells: [[0, 0]] }],
    budget: 1000,
  };
  const reg = createDistricts(map, mulberry32(1));
  const net = createNetwork();
  buildFromLines(net, reg.lines);
  const tech = createTech({ gated: true });
  tech.grantPoints(1);
  tech.unlock('street');
  const tour = createTutorial();
  tour.next();
  tour.notify('dirtBuilt');
  const ms = createMilestones();
  ms.update({ trips: 1, earned: 0, fuelEarned: 0, stranded: false, grew: false, budded: false });
  const save = captureGame({
    seed: 7, districts: reg, net,
    econ: createEconomy(map.budget), fleet: createFleet(), dem: createDemand(map, reg),
    tech, tutorial: tour, milestones: ms,
  });
  check('save carries the blobs', save.v === 4 && save.tech.unlocked.includes('street') && save.tutorial.done.includes('firstRoad') && save.milestones.includes('firstConnection'));
  // JSON round-trip (like localStorage) + restore into fresh objects
  const rt = JSON.parse(JSON.stringify(save));
  check('v4 accepted by applyGame', (() => {
    const reg2 = createDistricts(map, mulberry32(1));
    const net2 = createMapLike(reg2);
    return applyGame(rt, { districts: reg2, net: net2, graph: null, econ: createEconomy(map.budget), fleet: createFleet(), dem: createDemand(map, reg2) }) === true;
  })());
  const tech2 = techFromJSON(rt.tech);
  check('tech restores from the save blob (gated included)', tech2.isUnlocked('street') && tech2.points === 0 && tech2.gated === true && !tech2.isUnlocked('curve'));
  const tour2 = createTutorial(rt.tutorial);
  check('tour resumes mid-way', tour2.active === 'connect' && tour2.done.includes('welcome'));
  const ms2 = createMilestones({ fired: rt.milestones });
  ms2.update({ trips: 5, earned: 0, fuelEarned: 0, stranded: false, grew: false, budded: false });
  check('milestones do not re-fire after restore', ms2.fired.length === 1 && !ms2.fired.includes('firstEarnings'));
  // v3 legacy: no blobs → defaults
  const v3 = { ...rt, v: 3, tech: undefined, tutorial: undefined, milestones: undefined };
  check('v3 saves restore (legacy path)', (() => {
    const reg3 = createDistricts(map, mulberry32(1));
    const net3 = createMapLike(reg3);
    return applyGame(v3, { districts: reg3, net: net3, graph: null, econ: createEconomy(map.budget), fleet: createFleet(), dem: createDemand(map, reg3) }) === true;
  })());
}

// tiny helper: registry lines → network (same setup the buildings test uses)
function createMapLike(reg) {
  const net = createNetwork();
  buildFromLines(net, reg.lines);
  return net;
}

if (failures) { console.error(`\n${failures} FAILURE(S)`); process.exit(1); }
console.log('\ntutorial tests passed');
