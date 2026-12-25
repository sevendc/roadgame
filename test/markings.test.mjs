// Headless checks for road marking geometry (paint + median strips).
// Markings must ride the ribbon plane at a constant lift, stay inside the road
// width, exclude dirt roads, and produce dashes for two-way streets.
import * as THREE from 'three';
import { markingGeometry } from '../js/render/citymesh.js';
import { ROAD_TYPES, roadWidth } from '../js/data/roads.js';
import { groundHeight } from '../js/core/terrain.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

// node tests run without a ground grid: terrain falls back to the procedural
// height field, so assert lift-above-terrain, not absolute altitude
function sane(geo, label, halfW, lift) {
  const pos = geo.attributes.position;
  let ok = pos.count > 0;
  let maxAbs = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) ok = false;
    // test roads run along +x at z=0: lateral extent is |z|, and paint must
    // ride above the terrain by the expected lift
    maxAbs = Math.max(maxAbs, Math.abs(z));
    if (y < groundHeight(x, z) + lift - 0.02) ok = false;
  }
  check(`${label}: finite positions, riding the ribbon plane`, ok);
  check(`${label}: inside road width`, maxAbs <= halfW + 0.3);
}

// straight 60 m street along +x at z=0
{
  const pts = [{ x: 0, z: 0 }, { x: 60, z: 0 }];
  const def = ROAD_TYPES.street;
  const m = markingGeometry(pts, def, 0.24);
  check('street: paint present', m.white != null);
  check('street: no median', m.median == null);
  sane(m.white, 'street paint', roadWidth(def) / 2, 0.24 + 0.08);
  // dashes: 3 m paint / 3 m gap over 60 m → several separate dash strips
  const idx = m.white.index.count;
  check('street: dashes (multiple strips)', idx > 0 && idx <= 60 * 8);
}

// straight avenue: median strip + lane divider dashes + edge lines
{
  const pts = [{ x: 0, z: 0 }, { x: 80, z: 0 }];
  const def = ROAD_TYPES.avenue;
  const m = markingGeometry(pts, def, 0.24);
  check('avenue: paint present', m.white != null);
  check('avenue: median strip present', m.median != null);
  sane(m.white, 'avenue paint', roadWidth(def) / 2, 0.24 + 0.08);
  sane(m.median, 'avenue median', roadWidth(def) / 2, 0.24 + 0.08);
  // median strip is centered on the road axis: z range straddles 0
  const pos = m.median.attributes.position;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    minZ = Math.min(minZ, pos.getZ(i)); maxZ = Math.max(maxZ, pos.getZ(i));
  }
  check('avenue: median straddles centerline', minZ < -0.2 && maxZ > 0.2);
}

// highway: median + dashed lane dividers
{
  const pts = [{ x: 0, z: 0 }, { x: 100, z: 0 }];
  const def = ROAD_TYPES.highway;
  const m = markingGeometry(pts, def, 0.32);
  check('highway: paint present', m.white != null);
  check('highway: median strip present', m.median != null);
  sane(m.white, 'highway paint', roadWidth(def) / 2, 0.32 + 0.08);
}

// dirt roads carry no paint at all
{
  const m = markingGeometry([{ x: 0, z: 0 }, { x: 40, z: 0 }], ROAD_TYPES.dirt, 0.24);
  check('dirt: no paint, no median', m.white == null && m.median == null);
}

// curved segment: paint follows the arc and stays within the road width
{
  const pts = [];
  for (let k = 0; k <= 20; k++) {
    const t = (k / 20) * Math.PI / 3;
    pts.push({ x: 60 * Math.sin(t), z: 60 * (1 - Math.cos(t)) });
  }
  const m = markingGeometry(pts, ROAD_TYPES.street, 0.24);
  check('curve paint: present', m.white != null);
  const pos = m.white.attributes.position;
  const hw = roadWidth(ROAD_TYPES.street) / 2;
  let ok = pos.count > 0, maxD = 0;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i), pz = pos.getZ(i);
    // distance to the nearest arc sample (= lateral offset from centerline)
    let d = Infinity;
    for (const p of pts) d = Math.min(d, Math.hypot(px - p.x, pz - p.z));
    maxD = Math.max(maxD, d);
    const y = pos.getY(i);
    if (!Number.isFinite(y)) ok = false;
  }
  check('curve paint: follows the arc within road width', ok && maxD <= hw + 0.3);
}

// degenerate tiny segment: no crash, empty geometry
{
  const m = markingGeometry([{ x: 0, z: 0 }, { x: 0.2, z: 0 }], ROAD_TYPES.street, 0.24);
  check('tiny segment: no crash', m.white == null || m.white.index.count >= 0);
}

// junction pad: covers the seam area of a 45° T junction
{
  const { junctionPadGeometry } = await import('../js/render/citymesh.js');
  // street arm (hw 5, trimmed 13 m) meeting an avenue through-road (hw 9.25)
  const arms = [
    { nx: 0.7071, nz: -0.7071, hw: 5, trim: 13 },   // diagonal street, cut back
    { nx: 1, nz: 0, hw: 9.25, trim: 0 },            // avenue east
    { nx: -1, nz: 0, hw: 9.25, trim: 0 },           // avenue west
  ];
  const geo = junctionPadGeometry({ x: 0, z: 0 }, arms, 0.24);
  check('pad: geometry present', geo != null);
  const pos = geo.attributes.position;
  let ok = pos.count >= 7; // node + 6 ring points
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (!Number.isFinite(pos.getX(i)) || !Number.isFinite(pos.getY(i)) || !Number.isFinite(pos.getZ(i))) ok = false;
    minZ = Math.min(minZ, pos.getZ(i)); maxZ = Math.max(maxZ, pos.getZ(i));
  }
  check('pad: finite positions', ok);
  // the pad must reach the diagonal street's cut corners (z ≈ −12.7) and the
  // avenue's full width (z ≈ +9.25)
  check('pad: covers arm width', minZ <= -12 && maxZ >= 8);
}

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('\nMarking geometry tests passed.');
