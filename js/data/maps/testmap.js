// Map: "First Town" v6 — G2 one-block seeds. See doc/plan.md §4.3 and
// doc/growth.md §3. Each district STARTS as a single block cell on the
// 40 m lattice (js/core/districts.js): one block of buildings inside a
// ring of locked stub streets, two anchors on the west/east streets, a
// handful of residents. Delivered traffic makes districts grow cell by
// cell (growth engine, js/core/growth.js) — the player builds the roads
// that carry them.
//
// Seeds declare only name/type/color: the starting cells are DRAWN RANDOMLY
// from the buildable lattice (clear of the river, the lake, rim hills and
// the interstate corridor), so every run starts a different city. `?seed=N`
// on the URL pins the layout (tests + reproducible bug reports).
//
// Highway (M1.5 rev.3): a long pre-placed interstate along the east edge
// that runs the FULL length of the map and exits at both ends (portals at
// (260,−620) and (260,620)). It has NO ramps and is NOT connected to any
// district — the player builds every city access. Portals are the only
// source of new cars: portal demand drives visitors in; district residents
// are persistent and circulate/park forever, leaving only via a portal trip.
//
// All street/anchor coordinates derive from the lattice (multiples of 10);
// guarded by the grid-alignment check in test/smoke.mjs.

import { buildFromLines, ensureAnchors, createNetwork } from '../../core/roadgraph.js';
import { setFlatZones } from '../../core/terrain.js';
import { createDistricts } from '../../core/districts.js';

export const TEST_MAP = {
  name: 'First Town',
  budget: 8000,
  // persistent residents seeded per district at boot (never despawn; they
  // circulate, park, and only leave the map via a highway portal trip)
  residentsPerDistrict: 12,
  districtSeeds: [
    { name: 'Housing North', type: 'housing', color: 0xe8c46a },
    { name: 'Housing South', type: 'housing', color: 0xd9a441 },
    { name: 'Commercial', type: 'commercial', color: 0x5fb0a5 },
    { name: 'Industrial', type: 'industrial', color: 0x7a8699 },
  ],
  // G1: demand entries are TYPE TEMPLATES (growth.md §5) — `fromType`/`toType`
  // match districts by type against the runtime registry, so districts that
  // don't exist at map-load are served automatically. `from`/`to` stay
  // concrete for portals. Rate semantics: the rate is the outgoing rate PER
  // SOURCE (portal or district); each source splits it equally among its
  // resolved targets, so totals survive adding new districts of a type.
  // resolveRoutes() in js/core/demand.js does the expansion.
  demand: [
    // --- NEW CARS: only the highway portals spawn traffic (off-map traffic) ---
    // through traffic between the two portals (routes from the start)
    { from: 'Highway North', to: 'Highway South', rate: 0.06, types: { cityCar: 0.45, wagon: 0.2, van: 0.15, boxTruck: 0.2 } },
    { from: 'Highway South', to: 'Highway North', rate: 0.06, types: { cityCar: 0.45, wagon: 0.2, van: 0.15, boxTruck: 0.2 } },
    // visitors: these wait at the portal (with speech bubbles) until the
    // player connects a district of the target type to the highway
    { from: 'Highway North', toType: 'commercial', rate: 0.03, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Highway North', toType: 'housing', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { from: 'Highway North', toType: 'industrial', rate: 0.015, types: { boxTruck: 0.6, heavyTruck: 0.4 } },
    { from: 'Highway South', toType: 'commercial', rate: 0.03, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { from: 'Highway South', toType: 'housing', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },

    // --- RESIDENT TRIPS: existing (parked) cars pick from these, weighted by
    // rate, whenever their rest is over. No car is spawned by these entries —
    // district traffic comes from the persistent residents only.
    { fromType: 'housing', toType: 'commercial', rate: 0.09, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    { fromType: 'commercial', toType: 'housing', rate: 0.18, types: { cityCar: 0.45, wagon: 0.25, ev: 0.2, van: 0.1 } },
    // freight
    { fromType: 'housing', toType: 'industrial', rate: 0.025, types: { boxTruck: 0.5, heavyTruck: 0.5 } },
    { fromType: 'industrial', toType: 'commercial', rate: 0.02, types: { boxTruck: 0.5, van: 0.3, heavyTruck: 0.2 } },
    // ambient: residents circulating inside their own district (around the
    // block) — `self` pairs each district of the type with itself
    { fromType: 'housing', self: true, rate: 0.05, types: { cityCar: 0.6, wagon: 0.2, ev: 0.2 } },
    { fromType: 'commercial', self: true, rate: 0.03, types: { cityCar: 0.5, van: 0.5 } },
    { fromType: 'industrial', self: true, rate: 0.03, types: { boxTruck: 0.4, van: 0.4, cityCar: 0.2 } },
    // leaving town: portal destinations despawn the car on arrival
    { fromType: 'housing', to: 'Highway North', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { fromType: 'housing', to: 'Highway South', rate: 0.02, types: { cityCar: 0.6, wagon: 0.4 } },
    { fromType: 'commercial', to: 'Highway North', rate: 0.015, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { fromType: 'commercial', to: 'Highway South', rate: 0.015, types: { cityCar: 0.5, wagon: 0.25, van: 0.25 } },
    { fromType: 'industrial', to: 'Highway South', rate: 0.015, types: { boxTruck: 0.6, heavyTruck: 0.4 } },
  ],
  lines: [
    // Interstate along the east edge, running the full length of the map and
    // off it at both ends. No ramps: the player builds all city access.
    // (District street stubs are DERIVED from the seeds' cells — see
    // createDistricts().lines())
    line(260, -620, 260, 620, 'highway'),
  ],
  // register extra anchor groups that are not districts (the portals)
  extraAnchors: [
    { name: 'Highway North', anchors: [{ x: 260, z: -620 }] },
    { name: 'Highway South', anchors: [{ x: 260, z: 620 }] },
  ],
};

function line(x1, z1, x2, z2, type, locked = true) {
  return { a: { x: x1, z: z1 }, b: { x: x2, z: z2 }, type, locked };
}

// Build the map's road network (derived district stubs + static lines +
// registered anchors). `districts` defaults to a registry built with the
// map's default rng; callers that already hold one (main.js) pass it in so
// there is a single source of truth for the starting layout.
export function createMapNetwork(districts = createDistricts(TEST_MAP)) {
  const net = createNetwork();
  buildFromLines(net, [...districts.lines, ...TEST_MAP.lines]);
  ensureAnchors(net, [...districts.anchorHolders(), ...(TEST_MAP.extraAnchors ?? [])]);
  setFlatZones(districts.rects());
  return net;
}
