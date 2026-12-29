// Vehicle type definitions. See doc/plan.md §5.
// Speeds/accel in m/s and m/s². length/width in meters. fare = base payout per completed trip.
// dirtPenalty: multiplier on pathfinding cost per dirt-road edge (how much the vehicle avoids dirt).
// range: meters of driving on a full tank (fuel.md F1) — fuel drains with
// distance driven, so bigger vehicles with longer ranges refuel less often
// but pay more when they do (fees land with F2).

export const VEHICLE_TYPES = {
  cityCar: {
    key: 'cityCar', range: 2400, name: 'City car', length: 3.8, width: 1.7, h: 1.25, rideY: 0.75,
    maxSpeed: 15.3, accel: 2.4, brake: 2.4, fare: 12, dirtPenalty: 2,
    colors: [0xd9534f, 0x4f8ed9, 0xe8e6e1, 0x8a8f94],
  },
  wagon: {
    key: 'wagon', range: 2400, name: 'Station wagon', length: 4.7, width: 1.8, h: 1.5, rideY: 0.85,
    maxSpeed: 13.9, accel: 1.9, brake: 2.2, fare: 14, dirtPenalty: 2.5,
    colors: [0x6a4f8f, 0x3f7d5a, 0xc9c2b4],
  },
  ev: {
    key: 'ev', range: 1900, name: 'Electric car', length: 4.0, width: 1.75, h: 1.35, rideY: 0.78,
    maxSpeed: 16.7, accel: 3.4, brake: 2.6, fare: 13, dirtPenalty: 2,
    colors: [0x2ec4b6, 0xf4f4f4],
  },
  van: {
    key: 'van', range: 2800, name: 'Delivery van', length: 5.4, width: 2.0, h: 2.1, rideY: 1.15,
    maxSpeed: 13.9, accel: 1.6, brake: 2.0, fare: 18, dirtPenalty: 3,
    colors: [0xf2f2f2, 0xd9a441],
  },
  boxTruck: {
    key: 'boxTruck', range: 3200, name: 'Box truck', length: 7.5, width: 2.3, h: 2.6, rideY: 1.4,
    maxSpeed: 12.5, accel: 1.1, brake: 1.8, fare: 30, dirtPenalty: 6,
    colors: [0xb8b2a6, 0x5c78a8],
  },
  heavyTruck: {
    key: 'heavyTruck', range: 3200, name: 'Heavy truck', length: 12, width: 2.5, h: 3.0, rideY: 1.6,
    maxSpeed: 11.1, accel: 0.8, brake: 1.6, fare: 55, dirtPenalty: 10,
    colors: [0x8a3d3d, 0x3d5a8a],
  },
  towTruck: {
    // service vehicle (fuel.md F3): runs the municipal tow. No fare, and the
    // fuel drain skips service cars — the huge range is the belt-and-braces
    // second line of defense against stranding a tow itself.
    key: 'towTruck', range: 1e9, name: 'Tow truck', length: 6.2, width: 2.2, h: 2.2, rideY: 1.3,
    maxSpeed: 12.5, accel: 1.4, brake: 2.2, fare: 0, dirtPenalty: 3,
    colors: [0xe8b93c, 0xd9534f],
  },
};

export function pickVehicleType(weights, rand = Math.random) {
  let total = 0;
  for (const k in weights) total += weights[k];
  let r = rand() * total;
  for (const k in weights) {
    r -= weights[k];
    if (r <= 0) return k;
  }
  return Object.keys(weights)[0];
}

// Licence plate for a car, DERIVED from its id (+ the session seed for the
// region letters): no stored state, and since savegame.js preserves car.id
// across reloads and share links, the same car keeps the same plate forever.
// Format 'RG 4821·KE' (≤ 10 chars); letters skip I/O/Q (plate convention).
export function plateFor(id, seed = 0) {
  const h = (Math.imul((id | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(seed | 0, 0xc2b2ae35)) >>> 0;
  const digits = String(1000 + (h % 9000));
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const l1 = L[(h >>> 14) % L.length];
  const l2 = L[(h >>> 21) % L.length];
  return `RG ${digits}·${l1}${l2}`;
}
