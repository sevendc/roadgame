// Node tests for the modular building factory (js/render/houses.js — pure JS,
// no three.js). Run: node test/houses.test.mjs

import {
  createCottage, createRanch, createTownhouse,
  createCommercialBlock, createIndustrialHouse,
  createHouse, createBuilding,
} from '../js/render/houses.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const KINDS = new Set(['box', 'pyramid', 'gable', 'cyl']);
const MATS = new Set(['wall', 'trim', 'roof', 'glass', 'lit', 'metal', 'door', 'concrete']);

function specOk(name, spec, dims) {
  let ok = !!spec && Array.isArray(spec.parts) && spec.parts.length > 0
    && spec.footprint && spec.footprint.w > 0 && spec.footprint.l > 0;
  for (const p of spec?.parts ?? []) {
    if (!KINDS.has(p.kind) || !MATS.has(p.mat)
      || p.pos?.length !== 3 || p.size?.length !== 3
      || p.size.some((v) => !(v > 0))
      || p.pos.some((v) => !Number.isFinite(v))) { ok = false; break; }
  }
  check(`${name}: valid spec (${spec?.parts?.length ?? 0} parts)`, ok);
  check(`${name}: footprint matches requested dims`,
    Math.abs(spec.footprint.w - dims.w) < 1e-9 && Math.abs(spec.footprint.l - dims.l) < 1e-9);
}

function countMat(spec, ...mats) {
  return spec.parts.filter((p) => mats.includes(p.mat)).length;
}

// --- 1. determinism ---------------------------------------------------------
{
  const a = createCottage(5, 6.5, 1234);
  const b = createCottage(5, 6.5, 1234);
  check('same seed ⇒ identical spec', JSON.stringify(a) === JSON.stringify(b));

  let differ = 0;
  for (let s = 0; s < 20; s++) {
    if (JSON.stringify(createCottage(5, 6.5, s)) !== JSON.stringify(createCottage(5, 6.5, s + 100))) differ++;
  }
  check('different seeds ⇒ different specs (20/20)', differ === 20);
}

// --- 2. every factory produces a well-formed building -------------------------
{
  specOk('cottage', createCottage(5, 6.5, 7), { w: 5, l: 6.5 });
  specOk('ranch', createRanch(6.5, 9, 3.2, 8), { w: 6.5, l: 9 });
  specOk('townhouse', createTownhouse(5.5, 6.5, 7.4, 9), { w: 5.5, l: 6.5 });
  specOk('commercial', createCommercialBlock(14, 12, 12, 11), { w: 14, l: 12 });
  specOk('industrial', createIndustrialHouse(20, 9, 12, 18), { w: 20, l: 18 });

  // window presence everywhere (glass or lit panes)
  check('cottage has windows', countMat(createCottage(5, 6.5, 3), 'glass', 'lit') >= 6);
  check('ranch has windows', countMat(createRanch(6.5, 9, 3.2, 4), 'glass', 'lit') >= 6);
  check('townhouse has windows', countMat(createTownhouse(5.5, 6.5, 7.4, 5), 'glass', 'lit') >= 6);
  check('commercial has storefront + rows', countMat(createCommercialBlock(14, 12, 12, 6), 'glass', 'lit') >= 8);
  check('industrial has clerestory band', countMat(createIndustrialHouse(20, 9, 2, 18), 'glass', 'lit') >= 6);

  // some windows are lit (emissive pool) across a neighborhood's worth of seeds
  let litHomes = 0;
  for (let s = 0; s < 20; s++) {
    if (countMat(createCottage(5, 6.5, s), 'lit') > 0) litHomes++;
  }
  check('some cottages have lit windows', litHomes > 0);
}

// --- 3. parameterized variety from the same factory ---------------------------
{
  // roofs come in both styles across seeds (cottage gable vs ranch pyramid are
  // fixed; industrial flips between gable and flat across seeds)
  let gable = 0, flat = 0;
  for (let s = 0; s < 40; s++) {
    const hasGable = createIndustrialHouse(20, 9, s, 18).parts.some((p) => p.kind === 'gable');
    if (hasGable) gable++; else flat++;
  }
  check('industrial: both roof styles occur across seeds', gable > 5 && flat > 5);

  // bigger height ⇒ more townhouse floors ⇒ more windows
  const low = countMat(createTownhouse(5.5, 6.5, 5.4, 42), 'glass', 'lit');
  const high = countMat(createTownhouse(5.5, 6.5, 8.6, 42), 'glass', 'lit');
  check('taller townhouse ⇒ more windows', high > low);

  // width drives window columns on the commercial block
  const narrow = countMat(createCommercialBlock(10, 10, 10, 42), 'glass', 'lit');
  const wide = countMat(createCommercialBlock(17, 10, 10, 42), 'glass', 'lit');
  check('wider block ⇒ more windows', wide > narrow);

  // roof equipment is seed-random; it varies and always includes some vents
  let minEq = Infinity, maxEq = 0;
  for (let s = 0; s < 30; s++) {
    const spec = createIndustrialHouse(20, 9, s, 18);
    const roofGear = spec.parts.filter((p) => p.mat === 'metal' && p.pos[1] > 9).length;
    minEq = Math.min(minEq, roofGear); maxEq = Math.max(maxEq, roofGear);
  }
  check('industrial roof equipment present and seed-varied', minEq >= 3 && maxEq > minEq);
}

// --- 4. dispatchers ----------------------------------------------------------
{
  const styles = new Set();
  for (let s = 0; s < 30; s++) {
    const spec = createHouse(5.5, 3.4, s);
    if (!spec.parts.length || !(spec.footprint.l > 5.5)) { styles.add('BAD'); break; }
    // detect style by signature: ranch has a garage rollup (metal at ground), townhouse is tall+brick
    styles.add(spec.parts.some((p) => p.mat === 'metal' && p.pos[1] < 2 && p.size[1] < 0.1) ? 'driveway' : 'ok');
  }
  check('createHouse returns valid specs for many seeds', !styles.has('BAD'));

  const byKind = createBuilding('cottage', { w: 5, l: 6 }, 1);
  check('createBuilding dispatches cottage', byKind.parts.length > 0);
  let threw = false;
  try { createBuilding('igloo', {}, 1); } catch { threw = true; }
  check('createBuilding rejects unknown kind', threw);
}

console.log(failures ? `\n${failures} FAILURES` : '\nall houses tests passed');
process.exit(failures ? 1 : 0);
