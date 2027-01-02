// daynight.js — the day/night graphics cycle (plan.md M2 companion to
// core/daycycle.js): the sun (and at night the moon) visibly crosses the sky,
// the sky-dome palette, fog and scene lights follow the time of day, and the
// world reads as dawn → noon → dusk → night.
//
// Pure helpers (sunArc / skyPalette / lightState) are Node-testable; the
// createDayNight controller applies them to the live three.js objects once
// per frame from main.js. The moon is the same sky-shader sun disc with a
// pale tint on the mirrored night arc, and the directional light switches to
// a low cool "moonlight" so the night city stays readable.
import * as THREE from 'three';
import { hourOfDay } from '../core/daycycle.js';

const DAY_START = 6.5;   // sunrise (matches core/daycycle.js phaseGlyph)
const DAY_END = 19.5;    // sunset
const DAY_SPAN = DAY_END - DAY_START;

// daylight fraction f ∈ [0,1] across the sun's arc, or null at night
export function daylightFraction(hour) {
  if (hour >= DAY_START && hour <= DAY_END) return (hour - DAY_START) / DAY_SPAN;
  return null;
}

// direction (unit vector) of the sun/moon on its sky arc: rises in the east
// (+x), culminates in the south (+z) at 62°, sets in the west (−x)
export function sunArc(hour) {
  const f = daylightFraction(hour);
  const nightF = f === null
    ? (((hour - DAY_END + 24) % 24) / (24 - DAY_SPAN))
    : f;
  const az = nightF * Math.PI;              // east → south → west
  const elev = Math.sin(nightF * Math.PI) * (62 * Math.PI / 180);
  const r = Math.cos(elev);
  return { x: Math.cos(az) * r, y: Math.sin(elev), z: Math.sin(az) * r };
}

// sky-dome palette keyframes over the 24 h ring:
// [hour, horizon, mid, zenith, ground] as 0xRRGGBB ints
const SKY_KEYS = [
  [0, 0x1c2940, 0x101c38, 0x060e22, 0x232c38],   // deep night
  [4.5, 0x1c2940, 0x101c38, 0x060e22, 0x232c38],
  [5.5, 0x4a3f5c, 0x28345a, 0x121f46, 0x373c48], // pre-dawn violet
  [7.2, 0xf0a468, 0x6a7fb0, 0x2f4d8e, 0x7a7a68], // sunrise glow
  [9, 0xc9d9ec, 0x7aa8d8, 0x3a6aae, 0x93a67e],   // morning
  [13, 0xa9cbe8, 0x6fa6d8, 0x2d5f9e, 0x9fb07e],  // noon (the classic look)
  [16.5, 0xc0cfe4, 0x6fa0d0, 0x35609e, 0x9aa47c],
  [18.8, 0xf2955a, 0x7a6aa8, 0x3a4480, 0x8a7a62],// sunset glow
  [20.4, 0x8a5a72, 0x3a3a68, 0x1c2a52, 0x4a444f],// dusk violet
  [22, 0x1c2940, 0x101c38, 0x060e22, 0x232c38],
  [24, 0x1c2940, 0x101c38, 0x060e22, 0x232c38],
];

function smoothstep(t) { return t * t * (3 - 2 * t); }

// interpolated sky palette at an hour: { horizon, mid, zenith, ground }
// as [r, g, b] floats in 0..1 (linear space — THREE.Colors applied sRGB-wise
// by the caller via new THREE.Color().setRGB(..., SRGBColorSpace)? the dome
// shader works in the renderer's output space, so plain components are fine)
export function skyPalette(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < SKY_KEYS.length - 2 && SKY_KEYS[i + 1][0] <= h) i++;
  const a = SKY_KEYS[i], b = SKY_KEYS[i + 1];
  const t = smoothstep(Math.min(1, Math.max(0, (h - a[0]) / (b[0] - a[0]))));
  const mix = (x, y) => x + (y - x) * t;
  const out = {};
  for (const [ki, key] of [[1, 'horizon'], [2, 'mid'], [3, 'zenith'], [4, 'ground']]) {
    const ca = a[ki], cb = b[ki];
    out[key] = [
      mix(((ca >> 16) & 255) / 255, ((cb >> 16) & 255) / 255),
      mix(((ca >> 8) & 255) / 255, ((cb >> 8) & 255) / 255),
      mix((ca & 255) / 255, (cb & 255) / 255),
    ];
  }
  return out;
}

// light state at an hour: { sun: {intensity, color:[r,g,b]}, hemi, moon }
// — the directional light runs the sun by day and the moon at night
export function lightState(hour) {
  const f = daylightFraction(hour);
  if (f !== null) {
    const elev = Math.sin(f * Math.PI); // 0..1 across the day
    // deep orange at low sun, neutral at noon
    const warm = 1 - Math.min(1, elev * 2.2);
    const color = [
      1,
      0.93 - warm * 0.28,
      0.84 - warm * 0.52,
    ];
    return { sun: { intensity: 0.25 + elev * 1.15, color }, hemi: 0.5 + elev * 0.4, moon: false };
  }
  return { sun: { intensity: 0.28, color: [0.58, 0.7, 0.95] }, hemi: 0.3, moon: true };
}

// sun/moon tint drawn by the sky shader (the halo + disc)
export function sunTint(hour) {
  const f = daylightFraction(hour);
  if (f !== null) {
    const warm = 1 - Math.min(1, Math.sin(f * Math.PI) * 2.2);
    return [1, 0.96 - warm * 0.25, 0.84 - warm * 0.4];
  }
  return [0.81, 0.85, 0.98]; // pale moon
}

export function createDayNight({ sun, hemi, sky, scene }) {
  const state = { hour: null, moon: null };
  const uSunDir = sky?.material?.uniforms?.uSunDir?.value;
  const uSunColor = sky?.material?.uniforms?.uSunColor?.value;
  const uHorizon = sky?.material?.uniforms?.uHorizon?.value;
  const uMid = sky?.material?.uniforms?.uMid?.value;
  const uZenith = sky?.material?.uniforms?.uZenith?.value;
  const uGround = sky?.material?.uniforms?.uGround?.value;
  const tmp = new THREE.Vector3();

  function update(simT) {
    const hour = hourOfDay(simT);
    if (hour === state.hour) return; // the clock moves 1 game-min per 2 sim-s
    state.hour = hour;

    const dir = sunArc(hour);
    const pal = skyPalette(hour);
    const ls = lightState(hour);
    const tint = sunTint(hour);

    // sky dome: palette + the visible sun/moon disc
    if (uHorizon) uHorizon.setRGB(pal.horizon[0], pal.horizon[1], pal.horizon[2]);
    if (uMid) uMid.setRGB(pal.mid[0], pal.mid[1], pal.mid[2]);
    if (uZenith) uZenith.setRGB(pal.zenith[0], pal.zenith[1], pal.zenith[2]);
    if (uGround) uGround.setRGB(pal.ground[0], pal.ground[1], pal.ground[2]);
    if (uSunDir) uSunDir.set(dir.x, dir.y, dir.z);
    if (uSunColor) uSunColor.setRGB(tint[0], tint[1], tint[2]);

    // the directional light rides the same arc; its position keeps a minimum
    // elevation so dawn/dusk shadows stay usable while the VISIBLE disc still
    // kisses the horizon
    const posElev = Math.max(dir.y, 0.18);
    tmp.set(dir.x, 0, dir.z).normalize().multiplyScalar(500 * Math.cos(Math.asin(Math.min(1, posElev))));
    sun.position.set(tmp.x, 500 * posElev, tmp.z);
    sun.intensity = ls.sun.intensity;
    sun.color.setRGB(ls.sun.color[0], ls.sun.color[1], ls.sun.color[2]);

    hemi.intensity = ls.hemi;
    // the hemisphere light cools and dims with the sky (night = moonlit blue)
    hemi.color.setRGB(
      0.87 - (1 - ls.hemi) * 0.55,
      0.92 - (1 - ls.hemi) * 0.45,
      1.0,
    );

    // fog follows the sky horizon (the dome and the fog share one color by design)
    if (scene.fog) scene.fog.color.setRGB(pal.horizon[0], pal.horizon[1], pal.horizon[2]);

    state.moon = ls.moon;
  }

  update(0); // apply the boot state immediately
  return { update, state, get isNight() { return !!state.moon; } };
}
