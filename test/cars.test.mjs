// Node tests for the modular vehicle factory (js/render/cars.js — pure JS,
// no three.js). Run: node test/cars.test.mjs

import { createVehicle } from '../js/render/cars.js';
import { VEHICLE_TYPES } from '../js/data/vehicles.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

const KINDS = new Set(['box', 'cyl', 'wheel']);
const MATS = new Set(['body', 'accent', 'glass', 'tire', 'trim', 'light', 'tail']);
const TYPES = Object.keys(VEHICLE_TYPES);

function validParts(type, seed) {
  const { parts } = createVehicle(type, seed);
  const v = VEHICLE_TYPES[type];
  let ok = parts.length > 0;
  for (const p of parts) {
    if (!KINDS.has(p.kind) || !MATS.has(p.mat)
      || p.pos?.length !== 3 || p.size?.length !== 3
      || p.size.some((s) => !(s > 0))
      || p.pos.some((s) => !Number.isFinite(s))) { ok = false; break; }
    // body stays within footprint bounds (small overhangs allowed for mirrors)
    if (Math.abs(p.pos[0]) > v.width / 2 + 0.16 || Math.abs(p.pos[2]) > v.length / 2 + 0.06) { ok = false; break; }
  }
  return { parts, ok };
}

// --- 1. determinism ------------------------------------------------------------
{
  const a = createVehicle('cityCar', 42);
  const b = createVehicle('cityCar', 42);
  check('same type+seed ⇒ identical spec', JSON.stringify(a) === JSON.stringify(b));

  // variant rolls are binary (~32 combos), so two of many seeds may collide;
  // require most seeds to differ from their far-apart neighbor instead
  let differ = 0;
  for (let s = 0; s < 20; s++) {
    if (JSON.stringify(createVehicle('cityCar', s)) !== JSON.stringify(createVehicle('cityCar', s + 1000))) differ++;
  }
  check('different seeds ⇒ mostly different specs (≥17/20)', differ >= 17);
}

// --- 2. every type produces a well-formed vehicle ---------------------------------
{
  for (const type of TYPES) {
    const { parts, ok } = validParts(type, 7);
    check(`${type}: valid spec (${parts.length} parts)`, ok);

    const wheels = parts.filter((p) => p.kind === 'wheel');
    const minWheels = type === 'heavyTruck' ? 8 : 4;
    check(`${type}: ≥${minWheels} wheels`, wheels.length >= minWheels);
    check(`${type}: wheels touch the ground`, wheels.every((p) => Math.abs(p.pos[1] - p.size[1] / 2) < 1e-9));

    const lights = parts.filter((p) => p.mat === 'light');
    const tails = parts.filter((p) => p.mat === 'tail');
    check(`${type}: headlights at the front`, lights.length >= 2 && lights.every((p) => p.pos[2] > 0));
    check(`${type}: taillights at the rear`, tails.length >= 2 && tails.every((p) => p.pos[2] < 0));

    check(`${type}: has glass`, parts.some((p) => p.mat === 'glass'));
    check(`${type}: has painted body`, parts.some((p) => p.mat === 'body' && p.color == null));
  }

  let threw = false;
  try { createVehicle('hovercraft', 1); } catch { threw = true; }
  check('unknown type throws', threw);
}

// --- 3. per-type signatures ---------------------------------------------------------
{
  const heavy = createVehicle('heavyTruck', 5).parts;
  const trailer = heavy.filter((p) => p.kind === 'box' && p.mat === 'accent' && p.pos[2] < 0);
  const cab = heavy.filter((p) => p.kind === 'box' && p.mat === 'body');
  check('heavyTruck: trailer box behind the cab', trailer.length === 1
    && cab.some((c) => c.size[2] < trailer[0].size[2])
    && trailer[0].color != null);
  check('heavyTruck: exhaust stacks', heavy.some((p) => p.kind === 'cyl'));

  const box = createVehicle('boxTruck', 5).parts;
  const cargo = box.filter((p) => p.kind === 'box' && p.mat === 'accent');
  check('boxTruck: cargo box with own color', cargo.some((p) => p.color != null && p.size[2] > 4));
  check('boxTruck: ≥6 wheels (3 axles)', box.filter((p) => p.kind === 'wheel').length >= 6);

  const van = createVehicle('van', 5).parts;
  check('van: windshield on the front face', van.some((p) => p.mat === 'glass' && p.pos[2] > 2));

  const ev = createVehicle('ev', 3).parts;
  check('ev: full-width light bar', ev.some((p) => p.mat === 'light' && p.size[0] > 1));

  const tow = createVehicle('towTruck', 5).parts;
  const bed = tow.filter((p) => p.kind === 'box' && p.mat === 'accent' && p.pos[2] < 0);
  const towCab = tow.filter((p) => p.kind === 'box' && p.mat === 'body');
  check('towTruck: flat bed behind the cab (hitched car sits there)', bed.length === 1
    && towCab.some((c) => c.pos[2] > bed[0].pos[2]) && bed[0].pos[1] > 0.8);
  check('towTruck: amber light bar + bed beacons',
    tow.filter((p) => p.mat === 'light').length >= 3);
  check('towTruck: ≥6 wheels (3 axles)', tow.filter((p) => p.kind === 'wheel').length >= 6);
}

// --- 4. seeded variety ----------------------------------------------------------------
{
  // cityCar options across seeds: some have roof racks, spoilers, taxi signs,
  // antennas, stripes — at least 3 distinct feature signatures in 24 seeds
  const signatures = new Set();
  for (let s = 0; s < 24; s++) {
    const parts = createVehicle('cityCar', s).parts;
    const sig = [
      parts.some((p) => p.kind === 'box' && p.mat === 'trim' && p.pos[1] > 1.1 && p.pos[2] < 0), // spoiler/rack
      parts.some((p) => p.kind === 'cyl'), // antenna
      parts.some((p) => p.kind === 'box' && p.mat === 'accent'), // stripe/taxi
    ].join('');
    signatures.add(sig);
  }
  check('cityCar: ≥3 distinct feature signatures across seeds', signatures.size >= 3);

  // wagons: rooftop cargo box appears on some seeds
  let roofBoxes = 0;
  for (let s = 0; s < 24; s++) {
    if (createVehicle('wagon', s).parts.some((p) => p.mat === 'accent' && p.pos[1] > 1.3)) roofBoxes++;
  }
  check('wagon: cargo roof box on some seeds', roofBoxes > 0 && roofBoxes < 24);
}

console.log(failures ? `\n${failures} FAILURES` : '\nall cars tests passed');
process.exit(failures ? 1 : 0);
