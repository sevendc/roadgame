// Modular, seeded vehicle factory — pure JS (no three.js), Node-testable
// (test/cars.test.mjs). Same architecture as houses.js: every create*() returns
// a part list in LOCAL space so one shared instancing assembler can draw the
// whole fleet.
//
// LOCAL space: origin = car center at road-contact level, y up, +z = FORWARD
// (matches the sim's heading convention: atan2(hx, hz) is the Y-rotation).
// A part is a primitive descriptor:
//   { kind: 'box' | 'cyl' | 'wheel',
//     mat:  'body' | 'accent' | 'glass' | 'tire' | 'trim' | 'light' | 'tail',
//     pos:  [x, y, z] — part CENTER,
//     size: [sx, sy, sz] — full extents; 'wheel' = [width, diameter, diameter]
//           (axis along x), 'cyl' = [diameter, height, diameter],
//     rot:  extra Y-rotation (default 0), color: hex tint | null }
//
// Material semantics (resolved by the renderer):
//   body   — tinted per car (the car's paint color)
//   accent — tinted per car (cargo boxes, liveries, roof boxes; own color)
//   glass / tire / trim — fixed dark
//   light / tail — emissive (headlights / taillights)
//
// Same (type, seed) ⇒ same vehicle. Different seeds vary roof racks, spoilers,
// sunroofs, liveries, taxi signs, antennas, trailer colors, marker lights...

import { VEHICLE_TYPES } from '../data/vehicles.js';
import { mulberry32, clamp } from '../core/math2d.js';

const pickFrom = (arr, rng) => arr[(rng() * arr.length) | 0];

function carPart(kind, mat, pos, size, opts = {}) {
  return { kind, mat, pos, size, rot: opts.rot ?? 0, color: opts.color ?? null };
}

// --- shared detail builders ----------------------------------------------------

// Wheels for a set of axle z-positions. Two wheels per axle, tucked just
// inside the body sides; wheel width/height derive from the wheel radius.
function addWheels(parts, { w, wheelR, wheelW, axles }) {
  const x = w / 2 - wheelW * 0.35;
  for (const az of axles) {
    for (const sx of [-1, 1]) {
      parts.push(carPart('wheel', 'tire', [sx * x, wheelR, az], [wheelW, wheelR * 2, wheelR * 2]));
    }
  }
}

// Headlights (+z) and taillights (-z).
function addLights(parts, { w, y, zF, zR, hx = 0.26, hy = 0.11 }) {
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'light', [sx * (w / 2 - hx), y, zF], [hx * 0.85, hy, 0.06]));
    parts.push(carPart('box', 'tail', [sx * (w / 2 - 0.2), y, zR], [0.18, hy, 0.05]));
  }
}

// Front + rear bumpers.
function addBumpers(parts, { w, y, zF, zR, hB = 0.12 }) {
  parts.push(carPart('box', 'trim', [0, y, zF], [w * 0.98, hB, 0.12]));
  parts.push(carPart('box', 'trim', [0, y, zR], [w * 0.98, hB, 0.12]));
}

// Side mirrors at the cabin's front corners.
function addMirrors(parts, { w, y, z, mw = 0.1 }) {
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * (w / 2 + 0.05), y, z], [mw, 0.07, 0.06]));
  }
}

// Roof rack: two rails + one cross bar.
function addRoofRack(parts, { w, y, z, len }) {
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * w * 0.3, y + 0.03, z], [0.05, 0.06, len]));
  }
  parts.push(carPart('box', 'trim', [0, y + 0.04, z + len * 0.32], [w * 0.66, 0.05, 0.06]));
}

// --- car shapes ------------------------------------------------------------------
// Layout constants derive from the sim's vehicle dimensions (length/width/h)
// so proportions stay in sync with gameplay footprint.

// Sedan/coupe silhouette: shared by cityCar and ev.
function createSedan(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = clamp(h * 0.24, 0.28, 0.4);
  const parts = [];
  const wb = l * 0.62;

  addWheels(parts, { w, wheelR, wheelW: 0.22, axles: [wb / 2, -wb / 2] });
  // lower hull + hood deck
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.17, 0], [w, h * 0.34, l * 0.97]));
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.36, 0], [w * 0.98, h * 0.06, l * 0.92]));
  // greenhouse + roof
  const cabZ = -l * 0.03;
  parts.push(carPart('box', 'glass', [0, wheelR + h * 0.5, cabZ], [w * 0.82, h * 0.28, l * 0.44]));
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.66, cabZ - l * 0.02], [w * 0.78, h * 0.05, l * 0.34]));
  addLights(parts, { w, y: wheelR + h * 0.14, zF: l / 2 - 0.03, zR: -l / 2 + 0.03 });
  addBumpers(parts, { w, y: wheelR + 0.04, zF: l / 2 - 0.02, zR: -l / 2 + 0.02 });
  addMirrors(parts, { w, y: wheelR + h * 0.4, z: cabZ + l * 0.2 });

  const top = wheelR + h * 0.685;
  if (typeKey === 'ev') {
    // EV touches: full-width light bar, teal stripe, sunroof more common
    parts.push(carPart('box', 'light', [0, wheelR + h * 0.3, l / 2 - 0.02], [w * 0.78, 0.05, 0.04]));
    if (rng() < 0.6) {
      for (const sx of [-1, 1]) {
        parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.011), wheelR + h * 0.2, 0], [0.02, h * 0.07, l * 0.9], { color: 0x2ec4b6 }));
      }
    }
    if (rng() < 0.5) parts.push(carPart('box', 'glass', [0, top + 0.01, cabZ - l * 0.02], [w * 0.45, 0.02, l * 0.14]));
  } else {
    // classic car options: paint stripe, roof rack, taxi sign, spoiler, antenna
    if (rng() < 0.3) {
      for (const sx of [-1, 1]) {
        parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.011), wheelR + h * 0.2, 0], [0.02, h * 0.08, l * 0.9], { color: 0xf2f2f2 }));
      }
    }
    if (rng() < 0.25) addRoofRack(parts, { w, y: top, z: cabZ, len: l * 0.3 });
    if (rng() < 0.12) parts.push(carPart('box', 'accent', [0, top + 0.09, cabZ - l * 0.02], [0.5, 0.16, 0.2], { color: 0xe8b93c })); // taxi sign
    if (rng() < 0.2) {
      parts.push(carPart('box', 'trim', [0, wheelR + h * 0.52, -l / 2 + 0.14], [w * 0.7, h * 0.05, 0.14]));
      for (const sx of [-1, 1]) {
        parts.push(carPart('box', 'trim', [sx * w * 0.26, wheelR + h * 0.44, -l / 2 + 0.16], [0.04, h * 0.08, 0.06]));
      }
    }
    if (rng() < 0.4) parts.push(carPart('cyl', 'trim', [-w * 0.3, top + 0.16, -l * 0.4], [0.02, 0.3, 0.02]));
  }

  return { parts };
}

// Long-roof: extended greenhouse, roof rails / cargo box.
function createWagon(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = clamp(h * 0.24, 0.3, 0.44);
  const parts = [];
  const wb = l * 0.6;

  addWheels(parts, { w, wheelR, wheelW: 0.24, axles: [wb / 2, -wb / 2] });
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.17, 0], [w, h * 0.34, l * 0.97]));
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.36, 0], [w * 0.98, h * 0.06, l * 0.94]));
  // long greenhouse reaching the rear hatch
  parts.push(carPart('box', 'glass', [0, wheelR + h * 0.5, -l * 0.13], [w * 0.84, h * 0.3, l * 0.6]));
  parts.push(carPart('box', 'body', [0, wheelR + h * 0.67, -l * 0.15], [w * 0.8, h * 0.05, l * 0.52]));
  addLights(parts, { w, y: wheelR + h * 0.14, zF: l / 2 - 0.03, zR: -l / 2 + 0.03 });
  addBumpers(parts, { w, y: wheelR + 0.04, zF: l / 2 - 0.02, zR: -l / 2 + 0.02 });
  addMirrors(parts, { w, y: wheelR + h * 0.4, z: l * 0.14 });

  const top = wheelR + h * 0.695;
  if (rng() < 0.7) addRoofRack(parts, { w, y: top, z: -l * 0.12, len: l * 0.42 });
  if (rng() < 0.35) { // rooftop cargo box
    parts.push(carPart('box', 'accent', [0, top + 0.12, -l * 0.08], [w * 0.5, h * 0.13, l * 0.3], { color: pickFrom(CARGO, rng) }));
  }
  if (rng() < 0.3) {
    for (const sx of [-1, 1]) {
      parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.011), wheelR + h * 0.2, 0], [0.02, h * 0.07, l * 0.9], { color: pickFrom(ACCENTS, rng) }));
    }
  }
  return { parts };
}

// One-box delivery van: big windshield, side cab windows, rear doors.
function createVan(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = clamp(h * 0.2, 0.32, 0.45);
  const parts = [];
  const wb = l * 0.58;

  addWheels(parts, { w, wheelR, wheelW: 0.26, axles: [wb / 2, -wb / 2] });
  // one-box body
  parts.push(carPart('box', 'body', [0, wheelR * 0.9 + h * 0.4, 0], [w, h * 0.8, l * 0.98]));
  // windshield + cab side windows
  parts.push(carPart('box', 'glass', [0, wheelR + h * 0.52, l / 2 - 0.26], [w * 0.88, h * 0.26, 0.08]));
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'glass', [sx * (w / 2 + 0.02), wheelR + h * 0.48, l * 0.24], [0.05, h * 0.2, l * 0.13]));
  }
  // cab / cargo separation line + rear door seams
  parts.push(carPart('box', 'trim', [0, wheelR + h * 0.28, l * 0.14], [w + 0.02, 0.03, 0.05]));
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * w * 0.13, wheelR + h * 0.4, -l / 2 + 0.01], [0.03, h * 0.56, 0.04]));
  }
  addLights(parts, { w, y: wheelR + h * 0.18, zF: l / 2 - 0.03, zR: -l / 2 + 0.03, hx: 0.3 });
  addBumpers(parts, { w, y: wheelR + 0.05, zF: l / 2 - 0.02, zR: -l / 2 + 0.02, hB: 0.16 });

  const top = wheelR * 0.9 + h * 0.8;
  if (rng() < 0.4) { // two-tone lower band
    parts.push(carPart('box', 'accent', [0, wheelR + h * 0.13, 0], [w + 0.02, h * 0.14, l * 0.98], { color: pickFrom(ACCENTS, rng) }));
  }
  if (rng() < 0.4) parts.push(carPart('cyl', 'trim', [-l * 0.02, top + 0.06, -l * 0.15], [0.45, 0.12, 0.45])); // roof fan
  if (rng() < 0.35) addRoofRack(parts, { w, y: top, z: -l * 0.18, len: l * 0.4 });
  if (rng() < 0.25) { // company livery panel on the cargo side
    for (const sx of [-1, 1]) {
      parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.012), wheelR + h * 0.45, -l * 0.08], [0.02, h * 0.3, l * 0.3], { color: pickFrom(ACCENTS, rng) }));
    }
  }
  return { parts };
}

// Cab + separate cargo box, three axles.
function createBoxTruck(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = 0.42;
  const parts = [];
  const wheelW = 0.3;

  addWheels(parts, { w, wheelR, wheelW, axles: [l * 0.33, -l * 0.2, -l * 0.36] });
  // cab
  const cabZ = l / 2 - 0.85;
  parts.push(carPart('box', 'body', [0, wheelR + 0.75, cabZ], [w, 1.35, 1.7]));
  parts.push(carPart('box', 'glass', [0, wheelR + 1.02, l / 2 - 0.12], [w * 0.86, 0.5, 0.08]));
  addMirrors(parts, { w, y: wheelR + 1.0, z: l / 2 - 0.55, mw: 0.12 });
  // cargo box (own color, slightly wider than the cab)
  const boxLen = l * 0.64;
  const boxZ = -l * 0.16;
  const boxColor = pickFrom(CARGO, rng);
  parts.push(carPart('box', 'accent', [0, wheelR + 1.42, boxZ], [w + 0.12, 1.9, boxLen], { color: boxColor }));
  // rear door seams + tail lights on the box rear
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * (w + 0.12) * 0.16, wheelR + 1.42, boxZ - boxLen / 2 - 0.02], [0.04, 1.7, 0.05]));
    parts.push(carPart('box', 'tail', [sx * (w / 2 - 0.25), wheelR + 0.9, boxZ - boxLen / 2 - 0.02], [0.16, 0.1, 0.04]));
  }
  // lower side guard rail along the box
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * (w / 2 + 0.06), wheelR + 0.12, boxZ], [0.04, 0.16, boxLen * 0.9]));
  }
  // marker lights across the box top front edge
  for (const k of [-1, 0, 1]) {
    parts.push(carPart('box', 'light', [k * (w / 2 - 0.3), wheelR + 2.4, boxZ + boxLen / 2 + 0.02], [0.1, 0.06, 0.04]));
  }
  addBumpers(parts, { w, y: wheelR + 0.05, zF: l / 2 - 0.02, zR: boxZ - boxLen / 2 - 0.04, hB: 0.16 });

  if (rng() < 0.35) { // box top hatch / liftgate detail
    parts.push(carPart('box', 'trim', [0, wheelR + 2.38, boxZ - boxLen / 4], [w * 0.5, 0.06, boxLen * 0.3]));
  }
  if (rng() < 0.3) { // logo panel on the box side
    for (const sx of [-1, 1]) {
      parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.075), wheelR + 1.6, boxZ + boxLen * 0.15], [0.02, 0.7, w * 0.5], { color: pickFrom(ACCENTS, rng) }));
    }
  }
  return { parts };
}

// Semi: tractor cab + long trailer, many wheels, exhaust stacks, mudflaps.
function createHeavyTruck(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = 0.45;
  const parts = [];
  const wheelW = 0.3;

  addWheels(parts, { w, wheelR, wheelW, axles: [l * 0.32, -l * 0.03, -l * 0.34, -l * 0.44] });
  // tractor cab
  const cabZ = l / 2 - 1.05;
  parts.push(carPart('box', 'body', [0, wheelR + 0.85, cabZ], [w, 1.7, 2.1]));
  parts.push(carPart('box', 'glass', [0, wheelR + 1.15, l / 2 - 0.08], [w * 0.88, 0.55, 0.08]));
  parts.push(carPart('box', 'trim', [0, wheelR + 0.5, l / 2 - 0.03], [w * 0.7, 0.5, 0.08])); // grill
  // roof deflector
  parts.push(carPart('box', 'body', [0, wheelR + 1.95, cabZ], [w * 0.94, 0.5, 1.5]));
  // exhaust stacks
  for (const sx of [-1, 1]) {
    parts.push(carPart('cyl', 'trim', [sx * w * 0.44, wheelR + 0.85, cabZ - 1.15], [0.12, 1.7, 0.12]));
  }
  addMirrors(parts, { w, y: wheelR + 1.1, z: l / 2 - 0.6, mw: 0.12 });
  // trailer (own color)
  const trLen = l * 0.7;
  const trZ = -l * 0.13;
  const trColor = rng() < 0.3 ? pickFrom(BRANDS, rng) : pickFrom(CARGO, rng);
  parts.push(carPart('box', 'accent', [0, wheelR + 1.6, trZ], [w + 0.08, 2.4, trLen], { color: trColor }));
  // trailer underside rail + landing gear
  parts.push(carPart('box', 'trim', [0, wheelR + 0.32, trZ], [w * 0.9, 0.15, trLen * 0.96]));
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * w * 0.25, wheelR * 0.85, l * 0.1], [0.1, 0.5, 0.12]));
  }
  // rear doors + rear bumper + mudflaps
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'trim', [sx * (w + 0.08) * 0.18, wheelR + 1.6, trZ - trLen / 2 - 0.02], [0.05, 2.1, 0.06]));
  }
  parts.push(carPart('box', 'trim', [0, wheelR + 0.06, trZ - trLen / 2 - 0.05], [w * 0.95, 0.18, 0.14]));
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'tire', [sx * (w / 2 - 0.2), wheelR * 0.55, trZ - trLen / 2 - 0.12], [0.24, 0.5, 0.04]));
  }
  // marker lights: amber on the trailer front top, red on the rear top
  for (const k of [-1, 0, 1]) {
    parts.push(carPart('box', 'light', [k * (w / 2 - 0.3), wheelR + 2.85, trZ + trLen / 2 + 0.02], [0.09, 0.06, 0.04]));
    parts.push(carPart('box', 'tail', [k * (w / 2 - 0.3), wheelR + 2.85, trZ - trLen / 2 - 0.03], [0.09, 0.06, 0.04]));
  }
  addLights(parts, { w, y: wheelR + 0.3, zF: l / 2 - 0.02, zR: -l / 2 + 0.02, hx: 0.3, hy: 0.14 });

  if (rng() < 0.4) { // brand logo panel on the trailer side
    for (const sx of [-1, 1]) {
      parts.push(carPart('box', 'accent', [sx * (w / 2 + 0.055), wheelR + 1.9, trZ + trLen * 0.2], [0.02, 0.6, 1.1], { color: pickFrom(ACCENTS, rng) }));
    }
  }
  return { parts };
}

// Tow truck (fuel.md F3): service cab + flat tilt bed, amber light bar and
// beacons. The hitched customer car renders on the bed (vehicles.js adds an
// extra slot write at the bed pose).
function createTowTruck(typeKey, seed) {
  const v = VEHICLE_TYPES[typeKey];
  const rng = mulberry32(seed);
  const l = v.length, w = v.width, h = v.h;
  const wheelR = 0.42;
  const wheelW = 0.3;
  const parts = [];

  addWheels(parts, { w, wheelR, wheelW, axles: [l * 0.3, -l * 0.25, -l * 0.38] });
  // cab (front)
  const cabZ = l / 2 - 0.9;
  parts.push(carPart('box', 'body', [0, wheelR + 0.8, cabZ], [w, 1.5, 1.8]));
  parts.push(carPart('box', 'glass', [0, wheelR + 1.08, l / 2 - 0.12], [w * 0.86, 0.5, 0.08]));
  addMirrors(parts, { w, y: wheelR + 1.05, z: l / 2 - 0.55, mw: 0.12 });
  // flat tilt bed (dark steel, slightly narrower than the cab)
  const bedLen = l * 0.55;
  const bedZ = -l * 0.17;
  const bedY = wheelR + 0.55;
  parts.push(carPart('box', 'accent', [0, bedY, bedZ], [w * 0.96, 0.16, bedLen], { color: 0x3a3f46 }));
  for (const sx of [-1, 1]) { // bed side rails
    parts.push(carPart('box', 'trim', [sx * (w * 0.48 + 0.02), bedY + 0.11, bedZ], [0.05, 0.22, bedLen * 0.96]));
  }
  // under-bed chassis + rear step
  parts.push(carPart('box', 'trim', [0, wheelR + 0.25, bedZ], [w * 0.8, 0.2, bedLen * 0.9]));
  parts.push(carPart('box', 'trim', [0, wheelR + 0.08, bedZ - bedLen / 2 - 0.06], [w * 0.9, 0.14, 0.12]));
  // amber light bar across the cab roof + bed beacons
  parts.push(carPart('box', 'light', [0, wheelR + 1.62, cabZ], [w * 0.8, 0.12, 0.2]));
  for (const sx of [-1, 1]) {
    parts.push(carPart('box', 'light', [sx * w * 0.3, bedY + 0.28, bedZ + bedLen / 2 - 0.1], [0.09, 0.09, 0.09]));
  }
  addLights(parts, { w, y: wheelR + 0.3, zF: l / 2 - 0.02, zR: bedZ - bedLen / 2 - 0.04, hx: 0.3 });
  addBumpers(parts, { w, y: wheelR + 0.05, zF: l / 2 - 0.02, zR: bedZ - bedLen / 2 - 0.05, hB: 0.16 });

  if (rng() < 0.5) { // winch / tool rack behind the cab
    parts.push(carPart('box', 'trim', [0, bedY + 0.2, bedZ + bedLen / 2 - 0.15], [w * 0.6, 0.24, 0.18]));
  }
  if (rng() < 0.4) { // company stripe along the bed rail
    for (const sx of [-1, 1]) {
      parts.push(carPart('box', 'accent', [sx * (w * 0.48 + 0.035), bedY + 0.02, bedZ], [0.02, 0.1, bedLen * 0.9], { color: pickFrom(ACCENTS, rng) }));
    }
  }
  return { parts };
}

// --- palettes (accents / cargo / trailer liveries) ---------------------------------

const ACCENTS = [0xf2f2f2, 0x22262b, 0xd9534f, 0x4f8ed9, 0xe8b93c, 0x2ec4b6, 0x6a4f8f];
const CARGO = [0xdcdcd6, 0xc9c4ba, 0xb8b2a6, 0x9fb3c4, 0xd9a441];
const BRANDS = [0x4f8ed9, 0xd9534f, 0xe8b93c, 0x3f7d5a, 0x6a4f8f];

// --- dispatch ----------------------------------------------------------------------

const FACTORIES = {
  cityCar: createSedan,
  ev: createSedan,
  wagon: createWagon,
  van: createVan,
  boxTruck: createBoxTruck,
  heavyTruck: createHeavyTruck,
  towTruck: createTowTruck,
};

// Build one vehicle: same (type, seed) ⇒ same part list.
export function createVehicle(typeKey, seed) {
  const f = FACTORIES[typeKey];
  if (!f) throw new Error(`unknown vehicle type: ${typeKey}`);
  return f(typeKey, seed);
}
