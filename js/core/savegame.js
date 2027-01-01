// Savegame: capture/restore the full game state for localStorage autosave.
// Pure JS (no three.js), Node-testable: test/savegame.test.mjs.
//
// What is saved: the network as raw segments (ids preserved → the lane
// graph built afterwards reproduces identical edge ids, so saved car routes
// stay valid), districts as cell sets + growth meters, the economy, the
// demand waiting queue, and every car as plain data (derived references are
// rebuilt: veh from the type key, the junction connector via getConn, the
// container re-sorted per step, crossNode via its node key).
// What is NOT saved: render-side state (zones/buildings/trees re-derive
// from districts+net), static parked cars (cosmetic, re-rolled seeded).
//
// Storage: localStorage on the page origin (http://localhost or file://);
// writing local FILES would need the File System Access API + a permission
// prompt — export/import buttons can come later if wanted.

import { restoreSegments, buildGraph } from './roadgraph.js';
import { getConn } from './traffic.js';
import { makeDistrict, TYPE_COLORS, rectFromCells, deriveAnchors } from './districts.js';
import { STATION_COST } from './service.js';
import { VEHICLE_TYPES } from '../data/vehicles.js';

export const SAVE_KEY = 'roadgame.save.v1';
// v2: pre-fix saves could contain broken growth streets (the border-gap bug
// built roads through other districts and duplicates) — restoring them
// faithfully reproduced the damage, so the version bump discards old saves.
// v3: budded districts (G3) are saved with their type/color so applyGame can
// recreate districts that didn't exist at map-load — older saves discarded.
// v4: adds tech / tutorial / milestones blobs (tutorial.md §7) — purely
// additive, v3 saves restore fine (gating off, tour not started).
const SAVE_VERSION = 4;

// car fields that are derived references, rebuilt on restore:
// veh from the type key, container re-sorted per step, and the junction
// connector re-derived via getConn (it holds the container's car lists —
// cyclic, and a pure function of the lane graph)
const CAR_SKIP = new Set(['veh', 'container', 'conn']);

export function captureGame({ seed, districts, net, econ, fleet, dem, service = null, tech = null, tutorial = null, milestones = null }) {
  return {
    v: SAVE_VERSION,
    seed,
    simT: fleet.simT,
    nextId: fleet.nextId,
    segments: [...net.segments.values()].map((s) => ({
      id: s.id, pts: s.pts, type: s.type, locked: s.locked, costPaid: s.costPaid ?? 0,
    })),
    districts: districts.list.map((d) => ({
      name: d.name, type: d.type, color: d.color,
      cells: [...d.cells], meter: d.growth.meter, need: d.growth.need,
    })),
    // player-placed Fuel & Charge stations + Service Depots (fuel.md F2/F4):
    // id/name/lot position
    // + the driveway anchor point, so applyGame can re-register the anchors
    stations: service
      ? service.stations.map((s) => ({ id: s.id, name: s.name, kind: s.kind, x: s.x, z: s.z, anchorPt: s.anchorPt, costPaid: s.costPaid, served: s.served ?? 0, earned: s.earned ?? 0, bornT: s.bornT ?? 0, log: s.log ?? [], ready: s.kind === 'depot' ? (s.ready ?? 1) : undefined }))
      : [],
    // F4: the depot unlock is permanent once earned (survives station bulldozes)
    depotUnlocked: service?.depotUnlocked ?? false,
    econ: {
      budget: econ.budget, spent: econ.spent, earned: econ.earned,
      trips: econ.trips, tripTimeSum: econ.tripTimeSum, simT: econ.simT,
      fuelEarned: econ.fuelEarned ?? 0,
      towEarned: econ.towEarned ?? 0,
      arrivals: [...econ.arrivals], nodeArrivals: [...econ.nodeArrivals],
    },
    cars: fleet.cars.map((c) => {
      const o = {};
      for (const k in c) {
        if (CAR_SKIP.has(k)) continue;
        o[k] = k === 'crossNode' ? (c.crossNode?.key ?? null) : c[k];
      }
      return o;
    }),
    dem: {
      waiting: dem.waiting.map((w) => ({ ...w })),
      retryT: dem.retryT,
      unserved: dem.unserved,
    },
    // tutorial.md §7: tech tree, tour progress and one-shot milestones
    tech: tech ? tech.toJSON() : null,
    tutorial: tutorial ? tutorial.toJSON() : null,
    milestones: milestones ? milestones.toJSON() : null,
  };
}

// Overlay a captured (or JSON-round-tripped) save onto live game objects.
// Call AFTER createMapNetwork but BEFORE the scene is built and BEFORE
// seedResidents (the saved fleet replaces the freshly seeded one); the
// caller then re-registers anchors (districts' are re-derived here, portals
// come from the map) and rebuilds the lane graph.
export function applyGame(save, { districts, net, graph, econ, fleet, dem, service = null }) {
  // v4 = current; v3 accepted as legacy (no tech/tutorial/milestones blobs —
  // the caller restores those with defaults: gating off, tour not started)
  if (!save || (save.v !== SAVE_VERSION && save.v !== 3)) return false;

  restoreSegments(net, save.segments ?? []);

  for (const sd of save.districts ?? []) {
    let d = districts.byName.get(sd.name);
    if (!d) {
      // a district budded in the saved session (G3) — recreate it from the
      // saved type/color, then carry on with the standard field restore
      if (!sd.type) continue;
      d = makeDistrict(sd.name, sd.type,
        sd.color ?? TYPE_COLORS[sd.type] ?? 0xcccccc, sd.cells ?? []);
      districts.list.push(d);
      districts.byName.set(d.name, d);
    }
    d.cells = new Set(sd.cells);
    d.growth.meter = sd.meter ?? 0;
    d.growth.need = sd.need ?? d.growth.need;
    d.rect = rectFromCells([...d.cells]);
    d.anchors = deriveAnchors(d.cells);
  }

  if (save.econ) {
    econ.budget = save.econ.budget ?? econ.budget;
    econ.spent = save.econ.spent ?? 0;
    econ.earned = save.econ.earned ?? 0;
    econ.trips = save.econ.trips ?? 0;
    econ.tripTimeSum = save.econ.tripTimeSum ?? 0;
    econ.simT = save.econ.simT ?? 0;
    econ.fuelEarned = save.econ.fuelEarned ?? 0;
    econ.towEarned = save.econ.towEarned ?? 0;
    econ.arrivals = new Map(save.econ.arrivals ?? []);
    econ.nodeArrivals = new Map(save.econ.nodeArrivals ?? []);
  }

  // player-placed stations (fuel.md F2): restore the registry; the driveway
  // anchors are re-registered by the caller (ensureAnchors with
  // stationHolders) once the segments — including the driveway splits — are
  // back in the net
  if (service && save.stations?.length) {
    service.stations = save.stations.map((s) => ({
      id: s.id, name: s.name, kind: s.kind ?? 'fuel',
      x: s.x, z: s.z, anchorPt: { x: s.anchorPt.x, z: s.anchorPt.z },
      costPaid: s.costPaid ?? STATION_COST,
      served: s.served ?? 0, earned: s.earned ?? 0,
      bornT: s.bornT ?? 0, log: s.log ?? [],
      // depots: the garage count restores as saved (a truck out on a contract
      // stays out — the dispatch re-derives nothing here)
      ready: (s.kind ?? 'fuel') === 'depot' ? (s.ready ?? 1) : undefined,
    }));
    service.nextId = Math.max(service.nextId, ...service.stations.map((s) => s.id + 1));
  }
  if (service) {
    // pre-F4 saves carry no flag: if the restored city already has a fuel
    // station, the depot unlock was earned — grant it on restore
    service.depotUnlocked = save.depotUnlocked
      ?? service.stations.some((s) => (s.kind ?? 'fuel') === 'fuel');
  }

  // the graph passed in was built BEFORE the saved segments were restored —
  // rebuild from the live network so mid-crossing cars on player-built roads
  // find their edges/connector (otherwise they were silently dropped on load)
  const liveGraph = buildGraph(net);
  fleet.cars.length = 0;
  fleet.byId.clear();
  for (const c of save.cars ?? []) {
    const car = { ...c };
    const veh = VEHICLE_TYPES[car.type];
    if (!veh) continue;
    car.veh = veh;
    car.container = null;
    // pre-fuel saves (v3 without the fuel field) start with a full tank
    car.fuel = c.fuel ?? 1;
    // mid-crossing cars: re-derive the connector from the (id-stable) graph
    if (car.mode === 'conn') {
      const conn = getConn(liveGraph, car.edgeId, car.laneIdx, car.nextEdgeId, car.nextLaneIdx);
      if (!conn) continue; // junction vanished — drop the car (cannot happen with stable ids)
      car.conn = conn;
    }
    const nodeKey = car.crossNode;
    car.crossNode = nodeKey ? (liveGraph.nodes.get(nodeKey) ?? null) : null;
    fleet.cars.push(car);
    fleet.byId.set(car.id, car);
  }
  if (save.nextId != null) fleet.nextId = Math.max(save.nextId, fleet.nextId);
  fleet.simT = save.simT ?? 0;

  if (save.dem) {
    dem.waiting = (save.dem.waiting ?? []).map((w) => ({ ...w }));
    dem.retryT = save.dem.retryT ?? 1;
    dem.unserved = save.dem.unserved ?? 0;
  }
  return true;
}

// --- state-link codec --------------------------------------------------------
// A save is carried in the URL hash as `#s=…`: gzip-compressed base64url
// when CompressionStream exists (keeps links a fraction of the raw JSON),
// plain base64url of the JSON otherwise.
function bytesToB64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - str.length % 4) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function encodeSave(save) {
  const json = JSON.stringify(save);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const buf = await new Response(
        new Blob([json]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer();
      return 's=z' + bytesToB64url(new Uint8Array(buf));
    } catch { /* fall through to the plain codec */ }
  }
  return 's=.' + bytesToB64url(new TextEncoder().encode(json));
}

export async function decodeSave(encoded) {
  const body = encoded.replace(/^#?s=/, '');
  if (body.startsWith('z')) {
    const text = await new Response(
      new Blob([b64urlToBytes(body.slice(1))]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).text();
    return JSON.parse(text);
  }
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(body.replace(/^\./, ''))));
}
