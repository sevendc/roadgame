// Map: "First Town" v4 — several smaller districts. See doc/plan.md §4.3.
// Housing North + Housing South (west), Commercial (east), Industrial (center).
// The center industrial blocks straight corridors — routes must weave around it.
//
// Highway (M1.5 rev.3): a long pre-placed interstate along the east edge that
// runs the FULL length of the map and exits at both ends (portals at
// (260,−620) and (260,620), well beyond the districts and the flat play band).
// It has NO ramps and is NOT connected to any district — the player builds
// every city access. Portals are the only source of new cars: portal demand
// drives visitors in; district residents are persistent and circulate/park
// forever, leaving only via a portal trip.
//
// M1.5: every line/anchor coordinate is a multiple of CELL (10 m) — the build
// grid lattice. Guarded by the grid-alignment check in test/smoke.mjs.
// All district areas sit on terrain flattened to y=0 (see js/core/terrain.js).

import { buildFromLines, ensureAnchors, createNetwork } from '../../core/roadgraph.js';
import { setFlatZones } from '../../core/terrain.js';

function line(x1, z1, x2, z2, type, locked = true) {
  return { a: { x: x1, z: z1 }, b: { x: x2, z: z2 }, type, locked };
}

export const TEST_MAP = {
  name: 'First Town',
  budget: 8000,
  // persistent residents seeded per district at boot (never despawn; they
  // circulate, park, and only leave the map via a highway portal trip)
  residentsPerDistrict: 12,
  districts: [
    {
      name: 'Housing North', color: 0xe8c46a,
      rect: { minX: -150, minZ: -170, maxX: -50, maxZ: -80 },
      anchors: [{ x: -60, z: -120 }, { x: -100, z: -80 }, { x: -140, z: -120 }],
    },
    {
      name: 'Housing South', color: 0xd9a441,
      rect: { minX: -150, minZ: 80, maxX: -50, maxZ: 170 },
      anchors: [{ x: -60, z: 120 }, { x: -100, z: 80 }, { x: -140, z: 120 }],
    },
    {
      name: 'Commercial', color: 0x5fb0a5,
      rect: { minX: 70, minZ: -80, maxX: 160, maxZ: 80 },
      anchors: [{ x: 80, z: -40 }, { x: 160, z: -40 }, { x: 160, z: 40 }, { x: 80, z: 40 }],
    },
    {
      name: 'Industrial', color: 0x7a8699,
      rect: { minX: -40, minZ: -50, maxX: 40, maxZ: 30 },
      anchors: [{ x: 20, z: -40 }, { x: -20, z: -40 }, { x: 20, z: 20 }, { x: -20, z: 20 }],
    },
  ],
  demand: [
    // --- NEW CARS: only the highway portals spawn traffic (off-map traffic) ---
    // through traffic between the two portals (routes from the start)
    { from: 'Highway North', to: 'Highway South', rate: 0.06, types: { cityCar: 0.45, wagon: 0.2, van: 0.15, boxTruck: 0.2 } },
    { from: 'Highway South', to: 'Highway North', rate: 0.06, types: { cityCar: 0.45, wagon: 0.2, van: 0.15, boxTruck: 0.2 } },
    // visitors: these wait at the portal (with speech bubbles) until the
    // player connects the target district to the highway
    { from: 'Highway North', to: 'Commercial', rate: 0.03, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Highway North', to: 'Housing North', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { from: 'Highway North', to: 'Industrial', rate: 0.015, types: { boxTruck: 0.6, heavyTruck: 0.4 } },
    { from: 'Highway South', to: 'Commercial', rate: 0.03, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Highway South', to: 'Housing South', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },

    // --- RESIDENT TRIPS: existing (parked) cars pick from these, weighted by
    // rate, whenever their rest is over. No car is spawned by these entries —
    // district traffic comes from the persistent residents only.
    { from: 'Housing North', to: 'Commercial', rate: 0.09, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    { from: 'Commercial', to: 'Housing North', rate: 0.09, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    { from: 'Housing South', to: 'Commercial', rate: 0.09, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    { from: 'Commercial', to: 'Housing South', rate: 0.09, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    // freight
    { from: 'Housing North', to: 'Industrial', rate: 0.025, types: { boxTruck: 0.5, heavyTruck: 0.5 } },
    { from: 'Industrial', to: 'Commercial', rate: 0.02, types: { boxTruck: 0.5, van: 0.3, heavyTruck: 0.2 } },
    // ambient: residents circulating inside their own district (around the block)
    { from: 'Housing North', to: 'Housing North', rate: 0.05, types: { cityCar: 0.6, wagon: 0.2, ev: 0.2 } },
    { from: 'Housing South', to: 'Housing South', rate: 0.05, types: { cityCar: 0.6, wagon: 0.2, ev: 0.2 } },
    { from: 'Commercial', to: 'Commercial', rate: 0.03, types: { cityCar: 0.5, van: 0.5 } },
    { from: 'Industrial', to: 'Industrial', rate: 0.03, types: { boxTruck: 0.4, van: 0.4, cityCar: 0.2 } },
    // leaving town: portal destinations despawn the car on arrival
    { from: 'Housing North', to: 'Highway North', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { from: 'Housing South', to: 'Highway South', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { from: 'Commercial', to: 'Highway North', rate: 0.015, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Commercial', to: 'Highway South', rate: 0.015, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Industrial', to: 'Highway South', rate: 0.015, types: { boxTruck: 0.6, heavyTruck: 0.4 } },
  ],
  lines: [
    // Housing North: street grid
    line(-140, -170, -140, -80, 'street'),
    line(-100, -170, -100, -80, 'street'),
    line(-60, -170, -60, -80, 'street'),
    line(-150, -160, -50, -160, 'street'),
    line(-150, -120, -50, -120, 'street'),
    line(-150, -80, -50, -80, 'street'),
    // Housing South: street grid
    line(-140, 80, -140, 170, 'street'),
    line(-100, 80, -100, 170, 'street'),
    line(-60, 80, -60, 170, 'street'),
    line(-150, 80, -50, 80, 'street'),
    line(-150, 120, -50, 120, 'street'),
    line(-150, 160, -50, 160, 'street'),
    // Commercial: street grid
    line(80, -80, 80, 80, 'street'),
    line(120, -80, 120, 80, 'street'),
    line(160, -80, 160, 80, 'street'),
    line(70, -80, 160, -80, 'street'),
    line(70, -40, 160, -40, 'street'),
    line(70, 0, 160, 0, 'street'),
    line(70, 40, 160, 40, 'street'),
    line(70, 80, 160, 80, 'street'),
    // Industrial: compact dirt grid in the center
    line(-20, -50, -20, 30, 'dirt'),
    line(20, -50, 20, 30, 'dirt'),
    line(-40, -40, 40, -40, 'dirt'),
    line(-40, -10, 40, -10, 'dirt'),
    line(-40, 20, 40, 20, 'dirt'),
    // Interstate along the east edge, running the full length of the map and
    // off it at both ends. No ramps: the player builds all city access.
    line(260, -620, 260, 620, 'highway'),
  ],
  // register extra anchor groups that are not districts (the portals)
  extraAnchors: [
    { name: 'Highway North', anchors: [{ x: 260, z: -620 }] },
    { name: 'Highway South', anchors: [{ x: 260, z: 620 }] },
  ],
};

// Build the map's road network (locked district roads + registered anchors)
export function createMapNetwork() {
  const net = createNetwork();
  buildFromLines(net, TEST_MAP.lines);
  ensureAnchors(net, [...TEST_MAP.districts, ...(TEST_MAP.extraAnchors ?? [])]);
  setFlatZones(TEST_MAP.districts.map((d) => d.rect));
  return net;
}
