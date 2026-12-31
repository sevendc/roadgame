// Node test for the tech-tree core (doc/tutorial.md §2/§4, js/core/tech.js).
// Run: node test/tech.test.mjs
import { createTech, techFromJSON, TECH_NODES, TECH_FREE } from '../js/core/tech.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// --- gating off (the normal-play / Node-test default) --------------------------
{
  const t = createTech();
  check('gating defaults OFF', t.gated === false);
  check('gating off: everything is unlocked', TECH_NODES.every((n) => t.isUnlocked(n.key)));
  check('points start at zero', t.points === 0);
  check('free tools are always yours', TECH_FREE.every((k) => t.isUnlocked(k)));
}

// --- gating on: the lock semantics ---------------------------------------------
{
  const t = createTech({ gated: true });
  check('gated: street locked', !t.isUnlocked('street'));
  check('gated: dirt stays free', t.isUnlocked('dirt'));
  check('gated: bulldoze stays free', t.isUnlocked('bulldoze'));
  check('gated: cannot unlock without points', t.unlock('street') === false);
  t.grantPoints(1);
  check('unlock consumes the point', t.unlock('street') === true && t.points === 0);
  check('unlocked tool is now usable', t.isUnlocked('street'));
  check('chosen order records the pick', t.chosenOrder.length === 1 && t.chosenOrder[0] === 'street');
}

// --- prereqs are the ladder's spine only ---------------------------------------
{
  const t = createTech({ gated: true });
  t.grantPoints(5);
  check('avenue needs street first', t.unlock('avenue') === false);
  check('highway needs avenue (transitively street)', t.unlock('highway') === false);
  check('curve needs street', t.unlock('curve') === false);
  check('station is an independent branch', t.unlock('fuelStation') === true);
  t.unlock('street');
  check('after street: avenue unlocks', t.unlock('avenue') === true);
  check('after avenue: highway unlocks', t.unlock('highway') === true);
  check('curve still available as a parallel pick', t.unlock('curve') === true);
  check('unlocking twice is rejected', t.unlock('street') === false);
  check('scarcity: 5 points cannot buy everything', t.points < 2);
}

// --- savegame shape round-trip ---------------------------------------------------
{
  const t = createTech({ gated: true });
  t.grantPoints(3);
  t.unlock('street');
  t.unlock('fuelStation');
  const blob = JSON.parse(JSON.stringify(t.toJSON()));
  const t2 = techFromJSON(blob);
  check('round-trip keeps points', t2.points === t.points);
  check('round-trip keeps unlocks', t2.isUnlocked('street') && t2.isUnlocked('fuelStation'));
  check('round-trip keeps the chosen order', JSON.stringify(t2.chosenOrder) === JSON.stringify(t.chosenOrder));
  const t3 = techFromJSON(null); // pre-tutorial save: no tech blob
  check('missing blob restores with defaults', t3.points === 0 && !t3.gated);
  // unknown keys are dropped, known ones survive — check under gating so
  // isUnlocked actually consults the set
  const t4 = techFromJSON({ points: 2, unlocked: ['street', 'bogus-key'] });
  t4.gated = true;
  check('bogus key is dropped on restore', t4.isUnlocked('bogus-key') === false);
  check('known key survives the restore', t4.isUnlocked('street') === true);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nTech tree tests passed.');
