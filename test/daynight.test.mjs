// Node test for the day/night graphics cycle (js/render/daynight.js).
// All helpers take CLOCK HOURS (0..24), not simT.
// Run: node test/daynight.test.mjs
import {
  daylightFraction, sunArc, skyPalette, lightState, sunTint,
} from '../js/render/daynight.js';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
}

const at = (h) => ((h - 7 + 24) % 24) / 24 * DAY_LENGTH; // simT for clock hour h

// --- sun arc ----------------------------------------------------------------------
{
  const noon = sunArc(13);
  check('sun is high at 13:00 (elevation ≈62°)', noon.y > 0.86 && noon.y < 0.95, noon.y.toFixed(3));
  check('sun culminates in the south (+z) at noon', noon.z > 0.3);
  const morn = sunArc(8);
  const eve = sunArc(18);
  check('sun rises in the east (+x) and sets in the west (−x)',
    morn.x > 0.5 && eve.x < -0.5, `${morn.x.toFixed(2)} / ${eve.x.toFixed(2)}`);
  const mag = (d) => Math.hypot(d.x, d.y, d.z);
  check('sun direction is a unit vector all day',
    [6.6, 8, 13, 18, 19.4].every((h) => Math.abs(mag(sunArc(h)) - 1) < 1e-6));
  check('night has a moon arc (unit vector, above horizon at midnight±)',
    Math.abs(mag(sunArc(0)) - 1) < 1e-6 && sunArc(0).y > 0.2);
  check('daylightFraction: null at night, 0 at sunrise, 1 at sunset',
    daylightFraction(3) === null && daylightFraction(6.5) === 0
      && Math.abs(daylightFraction(19.5) - 1) < 1e-9);
}

// --- sky palette --------------------------------------------------------------------
{
  const noon = skyPalette(13);
  const night = skyPalette(0);
  const dawn = skyPalette(7);
  const lum = (c) => c[0] + c[1] + c[2];
  check('noon sky is bright, night sky is dark', lum(noon.horizon) > 1.4 && lum(night.horizon) < 0.6);
  check('dawn horizon is warm (red ≥ green ≥ blue)',
    dawn.horizon[0] > dawn.horizon[1] && dawn.horizon[1] > dawn.horizon[2], JSON.stringify(dawn.horizon));
  const noon2 = skyPalette(13 + 24); // same clock hour next day
  check('palette is periodic across days',
    Math.abs(noon2.horizon[0] - noon.horizon[0]) < 1e-9);
  // the dawn/dusk transitions are intentionally quick (~2 h) — the check
  // guards against DISCONTINUITIES, which would swing the full ramp at once
  let maxStep = 0;
  for (let h = 0; h < 24; h += 0.25) {
    const a = skyPalette(h), b = skyPalette(h + 0.25);
    maxStep = Math.max(maxStep, Math.abs(lum(a.horizon) - lum(b.horizon)));
  }
  check('palette is continuous (horizon step < 0.25 per 15 game-min)',
    maxStep < 0.25, maxStep.toFixed(3));
}

// --- light state ---------------------------------------------------------------------
{
  const noon = lightState(13);
  const night = lightState(0);
  const dawn = lightState(7);
  check('noon sun bright, warm-white', noon.sun.intensity > 1.3);
  check('night switches to the moon (dim, cool)', night.moon && night.sun.intensity < 0.5
    && night.sun.color[2] > night.sun.color[0]);
  check('dawn sun is warm and dimmer than noon',
    dawn.sun.intensity < noon.sun.intensity && dawn.sun.color[0] === 1
      && dawn.sun.color[2] < noon.sun.color[2]);
  check('hemi dims at night', night.hemi < noon.hemi);
  check('sun tint is warm at dawn, pale moon at night',
    sunTint(7)[0] === 1 && sunTint(7)[2] < 0.6
      && sunTint(0)[2] > 0.9);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nDay/night graphics tests passed.');
