// Vehicle rendering: modular, part-based, fully instanced.
//
// js/render/cars.js (pure JS, seeded) describes each vehicle as a list of
// primitive parts; this file merges ALL parts of ALL vehicles — moving, parked
// and waiting — into a handful of InstancedMesh pools keyed by
// (geometry, material). Every frame, each vehicle writes one instance slot per
// part (world matrix = car transform × part transform), so the whole fleet
// costs ~10 draw calls and zero per-car Mesh objects.
//
// Vehicle variants are keyed by (type, seed): fleet cars seed from their id,
// parked/waiting cars from their position — both stable frame to frame.

import * as THREE from 'three';
import { VEHICLE_TYPES } from '../data/vehicles.js';
import { groundHeight } from '../core/terrain.js';
import { samplePath, pathCum, mulberry32 } from '../core/math2d.js';
import { ROAD_TYPES, roadWidth, laneOffset } from '../data/roads.js';
import { createVehicle } from './cars.js';

const MAX_VEHICLES = 1800; // safety cap on vehicles rendered per frame
// flatbed top height of the tow truck (matches the bed part in cars.js:
// wheelR 0.42 + bed 0.55 + plank half 0.08)
const BED_TOP = 1.05;

// road crest at a position: sample the ground across the car's width so cars
// ride the same embankment crest the road ribbon uses (+ road lift 0.22)
function crestY(x, z, hx, hz, half) {
  const px = -hz, pz = hx; // perpendicular to heading
  return Math.max(
    groundHeight(x, z),
    groundHeight(x + px * half, z + pz * half),
    groundHeight(x - px * half, z - pz * half)
  ) + 0.22;
}

// --- pooled geometry / materials -------------------------------------------------

// unit wheel: cylinder with its axis rotated onto x (axle direction), so a
// wheel part's size is [width, diameter, diameter]
function wheelGeometry() {
  const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
  g.rotateZ(Math.PI / 2);
  return g;
}

const PART_DEFS = {
  'box:body': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cap: 7200, cast: true },
  'box:accent': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0xffffff }), tint: true, cap: 5400, cast: true },
  'box:glass': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0x1c232b }), tint: false, cap: 5400, cast: true },
  'box:tire': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0x15181c }), tint: false, cap: 4000, cast: true },
  'box:trim': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0x2a2f36 }), tint: false, cap: 14000, cast: true },
  'box:light': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0xfff0c8, emissive: 0xffd77a, emissiveIntensity: 0.7 }), tint: false, cap: 9000, cast: false },
  'box:tail': { geo: 'box', mat: () => new THREE.MeshLambertMaterial({ color: 0x8a1f1a, emissive: 0xff3b30, emissiveIntensity: 0.45 }), tint: false, cap: 9000, cast: false },
  'wheel:tire': { geo: 'wheel', mat: () => new THREE.MeshLambertMaterial({ color: 0x15181c }), tint: false, cap: 14000, cast: true },
  'cyl:trim': { geo: 'cyl', mat: () => new THREE.MeshLambertMaterial({ color: 0x2a2f36 }), tint: false, cap: 5400, cast: true },
};

// --- renderer ----------------------------------------------------------------------

export function createVehicleRenderer(scene) {
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    wheel: wheelGeometry(),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  };

  // one dynamic InstancedMesh per (part kind, material); moving, parked and
  // waiting vehicles all share these pools
  const pools = new Map();
  for (const [key, def] of Object.entries(PART_DEFS)) {
    const mesh = new THREE.InstancedMesh(geos[def.geo], def.mat(), def.cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.castShadow = def.cast;
    mesh.frustumCulled = false;
    scene.add(mesh);
    pools.set(key, { mesh, tint: def.tint, written: 0 });
  }

  // spec cache: (type, seed) → part list (variants depend only on these)
  let specCache = new Map();
  function specFor(type, seed) {
    const key = `${type}:${seed}`;
    let spec = specCache.get(key);
    if (!spec) {
      if (specCache.size > 2000) specCache = new Map();
      spec = createVehicle(type, seed).parts;
      specCache.set(key, spec);
    }
    return spec;
  }

  // stable per-vehicle seeds
  const seedForId = (id) => Math.imul((id | 0) + 0x9e37, 0x9e3779b9) >>> 0;
  function seedForPos(type, x, z) {
    let h = 0;
    for (let i = 0; i < type.length; i++) h = Math.imul(h ^ type.charCodeAt(i), 0x27d4eb2d) >>> 0;
    return (h ^ Math.imul(Math.round(x * 2) | 0, 0x9e3779b1) ^ Math.imul(Math.round(z * 2) | 0, 0x85ebca6b)) >>> 0;
  }

  // static parked cars along locked district streets
  let staticParked = [];
  function setParked(net, seedRand = Math.random) {
    staticParked = [];
    for (const seg of net.segments.values()) {
      if (!seg.locked) continue;
      const def = ROAD_TYPES[seg.type];
      const cum = pathCum(seg.pts);
      for (let s = 12; s < cum.at(-1) - 12; s += 22 + seedRand() * 14) {
        if (seedRand() > 0.55) continue;
        const r = samplePath(seg.pts, cum, s);
        // park on the right edge of the road
        const off = def.median / 2 + def.lanesPerDir * def.laneW + 1.3;
        const px = r.x + (-r.tz) * off, pz = r.z + (r.tx) * off;
        const types = ['cityCar', 'cityCar', 'wagon', 'ev', 'van', 'boxTruck'];
        const typeKey = types[(seedRand() * types.length) | 0];
        const v = VEHICLE_TYPES[typeKey];
        staticParked.push({
          type: typeKey,
          color: v.colors[(seedRand() * v.colors.length) | 0],
          x: px, z: pz, angle: Math.atan2(r.tx, r.tz),
        });
      }
    }
  }

  // write one vehicle's parts into the pools
  const carM = new THREE.Matrix4();
  const localM = new THREE.Matrix4();
  const worldM = new THREE.Matrix4();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const AXIS_Y = new THREE.Vector3(0, 1, 0);
  const tmpColor = new THREE.Color();
  const partColor = new THREE.Color();

  function writeVehicle(v) {
    const y = crestY(v.x, v.z, v.hx, v.hz, v.half) + (v.yOff ?? 0);
    carM.makeRotationY(v.angle);
    carM.setPosition(v.x, y, v.z);
    tmpColor.setHex(v.color);
    for (const part of specFor(v.type, v.seed)) {
      const pool = pools.get(`${part.kind}:${part.mat}`);
      if (!pool || pool.written >= pool.mesh.instanceMatrix.count) continue;
      const slot = pool.written++;
      localM.compose(
        tmpPos.set(part.pos[0], part.pos[1], part.pos[2]),
        tmpQuat.setFromAxisAngle(AXIS_Y, part.rot ?? 0),
        tmpScale.set(part.size[0], part.size[1], part.size[2]),
      );
      worldM.multiplyMatrices(carM, localM);
      pool.mesh.setMatrixAt(slot, worldM);
      if (pool.tint) {
        pool.mesh.setColorAt(slot, part.color != null ? partColor.setHex(part.color) : tmpColor);
      }
    }
  }

  function writeAll(list) {
    for (const [, p] of pools) p.written = 0;
    const n = Math.min(list.length, MAX_VEHICLES);
    for (let i = 0; i < n; i++) writeVehicle(list[i]);
    for (const [, p] of pools) {
      p.mesh.count = p.written;
      p.mesh.instanceMatrix.needsUpdate = true;
      if (p.tint && p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
    }
  }

  function sync(fleet, waitingCars = []) {
    const list = [];
    for (const car of fleet.cars) {
      list.push({
        type: car.type, color: car.color,
        x: car.x, z: car.z, angle: Math.atan2(car.hx, car.hz),
        hx: car.hx, hz: car.hz, half: Math.max(3, car.veh.width),
        seed: seedForId(car.id),
      });
      // hitched customer car (F3 tow): extra slot write on the flatbed —
      // behind the cab, raised to the bed top, facing the truck's heading
      const cargo = car.service?.cargo;
      if (cargo) {
        const lz = -car.veh.length * 0.17;
        list.push({
          type: cargo.type, color: cargo.color,
          x: car.x + lz * car.hx, z: car.z + lz * car.hz,
          angle: Math.atan2(car.hx, car.hz),
          hx: car.hx, hz: car.hz, half: Math.max(3, cargo.veh.width),
          seed: seedForId(cargo.id),
          yOff: BED_TOP - 0.22, // crestY adds the road lift; the bed sits on top
        });
      }
    }
    const pushStatic = (p) => {
      const v = VEHICLE_TYPES[p.type];
      list.push({
        type: p.type, color: p.color,
        x: p.x, z: p.z, angle: p.angle,
        hx: Math.sin(p.angle), hz: Math.cos(p.angle), half: 2.5,
        seed: seedForPos(p.type, p.x, p.z),
      });
    };
    for (const w of waitingCars) pushStatic(w);
    for (const p of staticParked) pushStatic(p);
    writeAll(list);
  }

  return { sync, setParked };
}
