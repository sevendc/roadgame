// Vehicle rendering: one InstancedMesh pair (body + cabin) per vehicle type.
// Reads live positions from the fleet; no per-car Mesh objects.
// Also renders static parked cars along district streets.

import * as THREE from 'three';
import { VEHICLE_TYPES } from '../data/vehicles.js';
import { groundHeight } from '../core/terrain.js';
import { samplePath, pathCum } from '../core/math2d.js';
import { ROAD_TYPES, roadWidth, laneOffset } from '../data/roads.js';

const MAX_PER_TYPE = 140;
const PARKED_PER_TYPE = 120;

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

// road crest at a car's position
function carRoadY(car) {
  return crestY(car.x, car.z, car.hx, car.hz, Math.max(3, car.veh.width));
}

export function createVehicleRenderer(scene) {
  const pools = new Map(); // typeKey -> { body, cabin, parkedBody, parkedCabin }
  const tmpMat = new THREE.Matrix4();
  const tmpColor = new THREE.Color();

  for (const key in VEHICLE_TYPES) {
    const v = VEHICLE_TYPES[key];
    // body: box (length along z)
    const bodyGeo = new THREE.BoxGeometry(v.width, v.h * 0.62, v.length);
    bodyGeo.translate(0, v.rideY + v.h * 0.31, 0);
    const body = new THREE.InstancedMesh(bodyGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_PER_TYPE);
    body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    body.castShadow = true;
    body.count = 0;
    body.frustumCulled = false;
    scene.add(body);

    // cabin: smaller dark box on top, offset toward the front
    const cabLen = v.length * (key === 'heavyTruck' || key === 'boxTruck' ? 0.3 : 0.55);
    const cabGeo = new THREE.BoxGeometry(v.width * 0.86, v.h * 0.4, cabLen);
    const frontOff = key === 'heavyTruck' || key === 'boxTruck' ? v.length * 0.3 : -v.length * 0.05;
    cabGeo.translate(0, v.rideY + v.h * 0.62 + v.h * 0.2, frontOff);
    const cabin = new THREE.InstancedMesh(cabGeo, new THREE.MeshLambertMaterial({ color: 0x22282e }), MAX_PER_TYPE);
    cabin.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cabin.count = 0;
    cabin.frustumCulled = false;
    scene.add(cabin);

    // parked variants (static, own buffers)
    const parkedBody = new THREE.InstancedMesh(bodyGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), PARKED_PER_TYPE);
    parkedBody.castShadow = true;
    parkedBody.count = 0;
    parkedBody.frustumCulled = false;
    const parkedCabin = new THREE.InstancedMesh(cabGeo, cabin.material, PARKED_PER_TYPE);
    parkedCabin.count = 0;
    parkedCabin.frustumCulled = false;
    scene.add(parkedBody, parkedCabin);

    pools.set(key, { body, cabin, parkedBody, parkedCabin });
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
    syncParked([]);
  }

  // compose parked matrices: map-parked cars + fleet cars resting at destinations
  function syncParked(fleetParked) {
    const counts = new Map();
    const all = [...staticParked, ...fleetParked];
    for (const [, p] of pools) { p.parkedBody.count = 0; p.parkedCabin.count = 0; }
    for (const car of all) {
      const pool = pools.get(car.type);
      if (!pool) continue;
      const i = counts.get(car.type) ?? 0;
      if (i >= PARKED_PER_TYPE) continue;
      counts.set(car.type, i + 1);
      tmpMat.makeRotationY(car.angle);
      const hx = Math.sin(car.angle), hz = Math.cos(car.angle);
      tmpMat.setPosition(car.x, crestY(car.x, car.z, hx, hz, 2.5), car.z);
      pool.parkedBody.setMatrixAt(i, tmpMat);
      pool.parkedCabin.setMatrixAt(i, tmpMat);
      tmpColor.setHex(car.color);
      pool.parkedBody.setColorAt(i, tmpColor);
    }
    for (const [key, p] of pools) {
      const n = counts.get(key) ?? 0;
      p.parkedBody.count = n;
      p.parkedCabin.count = n;
      p.parkedBody.instanceMatrix.needsUpdate = true;
      p.parkedCabin.instanceMatrix.needsUpdate = true;
      if (p.parkedBody.instanceColor) p.parkedBody.instanceColor.needsUpdate = true;
    }
  }

  function sync(fleet, waitingCars = []) {
    const counts = new Map();
    for (const [, p] of pools) { p.body.count = 0; p.cabin.count = 0; }
    const parkedFleet = [];
    for (const car of fleet.cars) {
      if (car.mode === 'parked') { parkedFleet.push(car); continue; }
      const pool = pools.get(car.type);
      if (!pool) continue;
      let i = counts.get(car.type) ?? 0;
      if (i >= MAX_PER_TYPE) continue;
      counts.set(car.type, i + 1);
      const rotY = Math.atan2(car.hx, car.hz);
      tmpMat.makeRotationY(rotY);
      tmpMat.setPosition(car.x, carRoadY(car), car.z); // on the road surface
      pool.body.setMatrixAt(i, tmpMat);
      pool.cabin.setMatrixAt(i, tmpMat);
      tmpColor.setHex(car.color);
      pool.body.setColorAt(i, tmpColor);
    }
    for (const [key, p] of pools) {
      const n = counts.get(key) ?? 0;
      p.body.count = n;
      p.cabin.count = n;
      p.body.instanceMatrix.needsUpdate = true;
      p.cabin.instanceMatrix.needsUpdate = true;
      if (p.body.instanceColor) p.body.instanceColor.needsUpdate = true;
    }
    // waiting demand (unrouted trips) is drawn as parked cars at the district
    // exits — the bubble renderer marks them with their destination
    syncParked([...parkedFleet, ...waitingCars]);
  }

  return { sync, setParked };
}
