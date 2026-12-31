// Driver speech bubbles (M1.5): small floating billboards above cars.
//  - destination bubble: shown above WAITING cars (unrouted demand parked at a
//    district exit) — the icon is the district type the driver wants to reach.
//    A car with a path never shows one (routed cars stay quiet).
//  - frustration bubble: a car crawling in traffic pops an angry bubble
//    (sim state set in traffic.js Phase D).
// Rendered as a small pool of THREE.Sprites with pre-drawn canvas textures —
// no per-car DOM, rate/cap limits keep a jam from becoming a wall of icons.

import * as THREE from 'three';
import { groundHeight } from '../core/terrain.js';

const MAX_BUBBLES = 26;      // global cap on simultaneous bubbles
const HEIGHT_ABOVE_GROUND = 3.4;

// map a demand destination name to a bubble icon kind — used as a FALLBACK
// only; waiting cars carry their resolved `toType` from the demand registry
// (G1: no name substrings in the sim, see doc/growth.md §5)
export function kindForDest(name) {
  if (!name) return null;
  if (name.includes('Housing')) return 'housing';
  if (name.includes('Commercial')) return 'commercial';
  if (name.includes('Industrial')) return 'industrial';
  if (name.includes('Shopping')) return 'shopping';
  if (name.includes('Highway')) return 'highway';
  return null;
}

// --- texture drawing ----------------------------------------------------------

function drawBubbleIcon(ctx, kind, cx, cy) {
  const ink = '#23292f';
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (kind === 'housing') {
    // little house: warm roof + body
    ctx.fillStyle = '#c9803e';
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy - 4);
    ctx.lineTo(cx, cy - 22);
    ctx.lineTo(cx + 22, cy - 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e8d9b8';
    ctx.fillRect(cx - 16, cy - 4, 32, 22);
    ctx.strokeRect(cx - 16, cy - 4, 32, 22);
    ctx.fillStyle = ink;
    ctx.fillRect(cx - 4, cy + 4, 8, 14);
  } else if (kind === 'commercial') {
    // teal coin with a $
    ctx.fillStyle = '#5fb0a5';
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('$', cx, cy + 1);
  } else if (kind === 'industrial') {
    // factory: sawtooth roof + chimneys
    ctx.fillStyle = '#7a8699';
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy + 18);
    ctx.lineTo(cx - 22, cy - 2);
    ctx.lineTo(cx - 10, cy - 10);
    ctx.lineTo(cx - 10, cy - 2);
    ctx.lineTo(cx + 2, cy - 10);
    ctx.lineTo(cx + 2, cy - 2);
    ctx.lineTo(cx + 14, cy - 10);
    ctx.lineTo(cx + 14, cy - 2);
    ctx.lineTo(cx + 22, cy - 6);
    ctx.lineTo(cx + 22, cy + 18);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.fillRect(cx - 20, cy - 20, 6, 12);
    ctx.fillRect(cx - 8, cy - 24, 6, 14);
  } else if (kind === 'shopping') {
    // shopping bag
    ctx.fillStyle = '#b05fb0';
    ctx.beginPath();
    ctx.moveTo(cx - 15, cy - 8);
    ctx.lineTo(cx + 15, cy - 8);
    ctx.lineTo(cx + 19, cy + 20);
    ctx.lineTo(cx - 19, cy + 20);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - 8, 8, Math.PI, 0);
    ctx.stroke();
  } else if (kind === 'highway') {
    // road shield with an up arrow: heading out of town
    ctx.fillStyle = '#3d5a3f';
    ctx.beginPath();
    ctx.moveTo(cx - 20, cy - 18);
    ctx.lineTo(cx + 20, cy - 18);
    ctx.lineTo(cx + 20, cy + 10);
    ctx.lineTo(cx, cy + 22);
    ctx.lineTo(cx - 20, cy + 10);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.fillStyle = '#f2f4f6';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 12);
    ctx.lineTo(cx + 10, cy - 2);
    ctx.lineTo(cx + 4, cy - 2);
    ctx.lineTo(cx + 4, cy + 10);
    ctx.lineTo(cx - 4, cy + 10);
    ctx.lineTo(cx - 4, cy - 2);
    ctx.lineTo(cx - 10, cy - 2);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'angry') {
    // frustration: red exclamation + steam puffs
    ctx.fillStyle = '#d64541';
    ctx.fillRect(cx - 5, cy - 18, 10, 26);
    ctx.beginPath();
    ctx.arc(cx, cy + 16, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d64541';
    for (const [dx, r] of [[-16, 6], [16, 6]]) {
      ctx.beginPath();
      ctx.arc(cx + dx, cy - 18, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (kind === 'fuel') {
    // low fuel: a fuel pump with a low gauge needle
    ctx.fillStyle = '#c9803e';
    ctx.fillRect(cx - 16, cy - 12, 22, 32); // pump body
    ctx.strokeStyle = ink;
    ctx.strokeRect(cx - 16, cy - 12, 22, 32);
    ctx.fillStyle = '#2a3f52'; // gauge window
    ctx.fillRect(cx - 11, cy - 7, 12, 10);
    ctx.strokeStyle = '#ff4a3a'; // needle pointing low
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy - 2);
    ctx.lineTo(cx + 0.5, cy - 5);
    ctx.stroke();
    // hose + nozzle
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx + 6, cy - 2);
    ctx.quadraticCurveTo(cx + 20, cy - 2, cx + 20, cy + 6);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.fillRect(cx + 16, cy + 6, 8, 12);
    ctx.fillStyle = '#ff4a3a'; // the low-fuel warning
    ctx.font = 'bold 15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('E', cx + 14, cy + 16);
  } else if (kind === 'broken') {
    // out of fuel / broken down: a sad car front + a red wrench
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4;
    ctx.strokeRect(cx - 20, cy - 2, 40, 14); // body
    ctx.fillStyle = '#9aa7b2';
    ctx.fillRect(cx - 14, cy - 12, 28, 10); // roof
    ctx.strokeRect(cx - 14, cy - 12, 28, 10);
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(cx - 10, cy + 14, 5, 0, Math.PI * 2);
    ctx.arc(cx + 10, cy + 14, 5, 0, Math.PI * 2);
    ctx.fill();
    // steam from the hood + wrench
    ctx.strokeStyle = '#9aa7b2';
    ctx.beginPath();
    ctx.arc(cx - 6, cy - 20, 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#d64541';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + 14, cy - 22);
    ctx.lineTo(cx + 24, cy - 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 11, cy - 24, 4.5, 0.4, 2.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 27, cy - 8, 4.5, 3.5, 5.7);
    ctx.stroke();
  }
}

function bubbleTexture(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 118;
  const ctx = canvas.getContext('2d');
  const angry = kind === 'angry';
  // bubble body
  ctx.beginPath();
  roundRect(ctx, 6, 4, 116, 82, 18);
  ctx.fillStyle = angry ? 'rgba(255,245,240,0.95)' : 'rgba(252,252,250,0.94)';
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = angry ? '#d64541' : '#23292f';
  ctx.stroke();
  // tail
  ctx.beginPath();
  ctx.moveTo(52, 84);
  ctx.lineTo(76, 84);
  ctx.lineTo(64, 108);
  ctx.closePath();
  ctx.fillStyle = angry ? 'rgba(255,245,240,0.95)' : 'rgba(252,252,250,0.94)';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(52, 85.8);
  ctx.lineTo(64, 108);
  ctx.lineTo(76, 85.8);
  ctx.lineTo(76, 84);
  ctx.lineTo(52, 84);
  ctx.closePath();
  ctx.stroke();
  // fill the seam between body and tail
  ctx.fillStyle = angry ? 'rgba(255,245,240,1)' : 'rgba(252,252,250,1)';
  ctx.fillRect(52, 78, 24, 8);
  drawBubbleIcon(ctx, kind, 64, 45);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// --- sprite pool ---------------------------------------------------------------

export function createBubbles(scene) {
  const textures = new Map();
  const pool = [];
  for (let i = 0; i < MAX_BUBBLES; i++) {
    const material = new THREE.SpriteMaterial({ transparent: true, depthWrite: false, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 999;
    sprite.visible = false;
    sprite.center.set(0.5, 0); // anchor at the tail tip
    scene.add(sprite);
    pool.push({ sprite, material, kind: null, x: 0, y: 0, z: 0, t0: 0, on: false, scale: 0, phase: i * 1.7 });
  }

  let lastT = 0;
  let enabled = true; // layers toggle (ui-overhaul.md §7): off = pool fully hidden

  function setEnabled(on) {
    enabled = !!on;
    if (enabled) return;
    for (const s of pool) { s.on = false; s.sprite.visible = false; }
  }

  // desired: [{ kind, x, y, z }] — greedy-match to sprites of the same kind
  // that are already nearby, so bubbles don't teleport between cars
  function assign(desired, simT) {
    const free = [...pool];
    for (const d of desired) {
      let best = null, bd = Infinity;
      for (const s of free) {
        if (!s.on || s.kind !== d.kind) continue;
        const dd = (s.x - d.x) ** 2 + (s.z - d.z) ** 2;
        if (dd < bd) { bd = dd; best = s; }
      }
      if (best && bd < 400) { // 20 m: keep showing "my" bubble
        setTarget(best, d, simT);
        free.splice(free.indexOf(best), 1);
        d._matched = true;
      }
    }
    for (const d of desired) {
      if (d._matched) continue;
      // prefer fully idle sprites, then steal the oldest extra active one
      const s = free.find((p) => !p.on) ?? free[0];
      if (!s) break;
      setTarget(s, d, simT);
      free.splice(free.indexOf(s), 1);
    }
    // anything still free this frame fades out
    for (const s of free) s.on = false;
    for (const d of desired) delete d._matched;
  }

  function setTarget(s, d, simT) {
    if (!s.on || s.kind !== d.kind) {
      if (!textures.has(d.kind)) textures.set(d.kind, bubbleTexture(d.kind));
      s.material.map = textures.get(d.kind);
      s.kind = d.kind;
      if (!s.on) s.t0 = simT; // pop-in timer only restarts for new bubbles
    }
    s.on = true;
    s.x = d.x; s.y = d.y; s.z = d.z;
  }

  function sync(fleet, waitingCars, simT) {
    if (!enabled) { for (const s of pool) { s.on = false; s.sprite.visible = false; } return; }
    const dt = Math.max(0, Math.min(0.25, simT - lastT));
    lastT = simT;

    // collect desired bubbles; anger first (priority under the global cap)
    const desired = [];
    for (const car of fleet.cars) {
      if (car.bubble && car.mode !== 'parked' && simT < car.bubble.until) {
        desired.push({
          kind: car.bubble.kind,
          x: car.x, z: car.z,
          y: groundHeight(car.x, car.z) + HEIGHT_ABOVE_GROUND,
        });
      }
    }
    for (const w of waitingCars) {
      const kind = w.toType ?? kindForDest(w.to);
      if (kind) {
        desired.push({ kind, x: w.x, z: w.z, y: groundHeight(w.x, w.z) + HEIGHT_ABOVE_GROUND });
      }
    }
    desired.length = Math.min(desired.length, MAX_BUBBLES);
    assign(desired, simT);

    // animate + write matrices
    for (const s of pool) {
      const target = s.on ? 1 : 0;
      s.scale += (target - s.scale) * Math.min(1, dt * 9);
      if (s.on && simT - s.t0 > 0.02) s.scale = Math.max(s.scale, Math.min(1, (simT - s.t0) / 0.18));
      if (!s.on && s.scale < 0.04) {
        s.sprite.visible = false;
        continue;
      }
      const pop = 1 + 0.25 * Math.max(0, 1 - (simT - s.t0) / 0.18) * (s.on ? 1 : 0);
      const W = 6.4, H = 5.9;
      s.sprite.visible = true;
      s.sprite.scale.set(W * s.scale * pop, H * s.scale * pop, 1);
      s.sprite.position.set(s.x, s.y + Math.sin(simT * 2.6 + s.phase) * 0.25, s.z);
    }
  }

  return { sync, setEnabled, activeCount: () => pool.filter((s) => s.sprite.visible).length };
}
