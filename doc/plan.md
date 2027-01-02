# Road Planner — Traffic Simulator Game Plan

> A static-web traffic simulation game built with three.js and plain JavaScript.
> Build roads on a budget, connect districts, and keep the city moving.

Status: **M1 + M1.5 + M1.6 + M2/G1–G3 + FUEL/F1–F4 + F3 towing + M6 building
inspector done** · Last updated: 2026-12-31

> Next up: **feature work first, balance after** — the G4 feedback/balance
> pass is deferred until the planned features are in (GUI rework M7,
> graphics overhaul M5, building inspector M6, settings & audio).
> Design + milestones in [growth.md](growth.md).
> Cross-game research on road systems: [research-road-systems.md](research-road-systems.md).
> Fuel & Towing plan is COMPLETE through F4 (F5 = balance/readability pass):
> gas stations, EV charging, per-car fuel, tow trucks, the push guy, and the
> Service Depot: [fuel.md](fuel.md). Owner idea (2026-12-28): if a
> car runs dry and no service comes, a little guy walks over and **pushes the
> car to the nearest gas station** (fuel.md §F3).
> Companion UI plan: **Car Inspector** — select a car, route overlay, plate,
> follow cam: [inspector.md](inspector.md).
> Feature plan: **Raised Roads & Bridges** — stepped deck levels, flyover
> crossings, ramps + pillars: [bridges.md](bridges.md).
> Feature plan: **Settings & Audio** — ⚙ properties dialog, graphics presets,
> sound/music volumes, background music via the art pipeline:
> [settings.md](settings.md).
> Feature plan: **Graphics Quality Overhaul** — noise-based textures, bump
> maps, tone mapping, specular highlights, volumetric fog + clouds; every
> effect individually toggleable (plan.md M5, lands with settings.md S1).
> Feature plan: **Building Inspector** — select buildings in districts,
> flavor stats panel (residents etc.): inspector.md I5.
> Feature plan: **GUI Rework** — explicit tool modes (curve as its own
> tool), grouped tool palette, consistent cost feedback, per-tool hints
> (plan.md M7, owner idea 2026-12-29, scope draft) — full plan:
> [ui-overhaul.md](ui-overhaul.md).
> Feature plan: **Tutorial & Tech Tree** — guided tour of the normal map
> (dirt roads first), milestone-driven unlock points spent in a small
> tech tree (street/curve/avenue/highway/station), chapter dialogs teach
> each unlocked tool: [tutorial.md](tutorial.md).
> Feature plan: **Procedural Texture Factory** — every PNG replaced by
> seed-based noise recipes + defined tonemaps, generated at boot; bump maps
> + tone mapping (M5 slice) included; ComfyUI retired for textures, kept for
> future music: [noisetex.md](noisetex.md) (prior art:
> [research-procedural-textures.md](research-procedural-textures.md)).

## Known issues (reported 2026-12-28 · triaged 2026-12-29)

From the latest play session. **Triage 2026-12-29: items 1–4, 7, 8, 11 and 13
were already fixed** in PRs #5/#6 (commits `317212e`, `229fb3d`, `956e273`)
— the list below was stale. Still open:

**Traffic (traffic.js / fleet):** — **both fixed 2026-12-29**
5. ~~Cars still disappear sometimes~~ — root-caused: `repairFleet` (which runs
   on EVERY network edit — growth, build, bulldoze, station) dropped
   mid-junction cars whose edge vanished (the lineage remap gate required
   lane mode), and the last-resort re-route demanded the whole fresh route
   include the snapped edge (it usually didn't) or stay within 25 m.
   Fixed: conn cars remap like lane cars, the nearest lane within 40 m that
   can still REACH the destination is used, and every despawn now records a
   reason in `fleet.despawnLog` (diagnostics: `test/diag-traffic.mjs`).
6. ~~Cars do a little "dance" in intersections~~ — same root: the old
   `repairFleet` force-converted every mid-junction car back to its departed
   lane's end, so each growth/build event teleported crossing cars backward
   into the junction throat to re-run the crossing. Fixed: a conn car whose
   both edges survive a rebuild stays exactly where it is (the connector
   regenerates identically from the same lane endpoints).

**UI (ui/):**
9. ~~Curve road drawing is not really working~~ — **fixed 2026-12-29**:
   curve drawing is now its own explicit tool mode (⌒ Curve road,
   plan.md M7 first slice) instead of a wheel modifier on every road
   tool; straight tools keep the wheel for the camera.

**Feature requests:**
10. ~~One-way roads (1–2 lanes etc.)~~ — **done 2026-12-29 (first slice)**:
    the → One-way road type builds a single-lane street whose lane-graph
    edge exists only in the draw direction — pathfinding, junctions and
    parking all respect it for free; painted chevrons + a preview arrow
    show the flow. Lane variants (2-lane one-ways) can extend the same
    mechanism later.
12. Water looks weird and is low detail — the reflection-shader water
    (js/render/water.js) has existed since the first commit; the owner
    still finds it unconvincing. A deeper pass (waves near shore, better
    reflection blur/tint) can ride along with the M5 graphics overhaul.

**Fixed (records):**
- [x] 1 · Districts grew over gas stations — growth/bud cells now skip any
      cell whose 10 m street-band footprint overlaps a station lot
      (`317212e`, test/growth.test.mjs §station).
- [x] 2 · Empty district lots (cells with buildings but zero placed) —
      building layout moved to per-OWNED-CELL candidates
      (`229fb3d`, test/buildings.test.mjs).
- [x] 3 · Gas pump driveway/asphalt seams — driveways match the adjacent
      road's width/lift/material (`317212e`).
- [x] 4 · Stations clipped through terrain — lots seat on the highest
      sampled ground with a foundation plinth and refresh after
      terrain re-displacement (`317212e`).
- [x] 7 · No cost feedback — live cost chip while drawing/chaining roads
      and previewing stations, incl. over-budget + validation reason
      (`317212e`).
- [x] 8 · District name plate + growth bar now float mid-air at the
      district centre (`317212e`).
- [x] 11 · Interstate runs to the map edge into tunnel portals (`229fb3d`).
- [x] 13 · Mountain cones replaced with irregular multi-peak meshes +
      procedural sky dome (`229fb3d`, `956e273`).

## Tester feedback (reported 2026-12-30)

- **Fixed: cars “couldn’t turn right” / U-turns circling the intersection.**
  Lane-to-lane connectors previously ran from the lane endpoint at the node
  CENTER, so a right turn connected the wrong corners of the box and curved
  ~250° around the junction; straight-through movements (same endpoint) curled
  forward/back on themselves. Edges now carry `padTo`/`padFrom` (intersection
  half-extent along the arm, from the existing pad computation); transitions
  begin at the intersection boundary and connectors span boundary →
  boundary. Straight = straight line, left = quarter arc, right = tight quarter
  arc around the near corner. `test/turns.test.mjs` asserts connector geometry
  and monotonic straight/right-turn trajectories; stress + traffic diagnostics
  stay clean.
- **Fixed: “sometimes you cannot draw a road to a district — the district
  border blocks it.”** The no-build band was tested against each district’s
  bounding `rect`; for a grown L-shaped district that bbox includes UNOWNED
  cells, so empty land inside the bbox (and its inner ring streets) read as
  “inside districts”. `validateAll` now accepts live district objects and
  tests only their owned cells (legacy rect inputs keep the 16 m inset);
  `main.js` passes `districts.list`. `test/buildtool.test.mjs` covers the
  bbox hole vs owned cell.
- **Fixed: easier way out of construction mode.** Clicking the active road
  tool again returns to Select; Esc with no active chain (and no drag pending)
  also returns to Select. Backspace/chain Undo unchanged.
- **Fixed (2026-12-30): converting district roads to one-way.** New ⟳ Replace
  tool (see the Replace tool record below) can change any segment's type,
  including locked district roads, and drag direction sets the one-way flow.
- **Deferred (feature work):**
  - Building click list / disable construction when selecting a building, and
    showing building “areas of effect” — the building inspector (M6) does not
    exist yet; needs a design for building stats/influence radii.
  - Gating Replace behind a tech-tree unlock — the tutorial/tech-tree module
    (`doc/tutorial.md`) is still planned; the tool currently ships unlocked.

## Implementation status

- **M0 done** — index.html + three.js scene, orbit camera, grid ground, test map
  (`js/data/maps/testmap.js`) with 3 districts + locked internal roads, road build/demolish
  tool with hybrid snapping (45° directions, endpoints snap to roads/grid, auto T-splits
  and crossing junctions).
- **M1 done** — lane graph (`roadgraph.js`), A* routing with vehicle cost profiles
  (`pathfinding.js`), IDM car-following + conflict-based junction control (`traffic.js`),
  demand generation (`demand.js`), trip economy (`economy.js`). Verified in Node
  (`test/smoke.mjs`, `test/stress.mjs`: 0.47 trips/s throughput, 84k sim-steps/s, no
  overlaps/NaN over 20 sim-minutes).
- Deferred from M0: road upgrade flow (moved to M3).

### M1.5 — live with the first prototype (done 2026-12-22)

Decision (2026-12-21): **do not start M2 yet.** The first prototype is playable but
needs more time in the oven. Play-test it, fix the rough edges below, and add the
feedback features that make the sim *readable* — only then build more systems on top.
All four M1.5 issues shipped:

1. **District roads are not on the grid (bug).** Map lines/anchors in `testmap.js` used a
   5 m lattice (odd multiples of 5: −55, −85, −125, …) while the build grid is
   `CELL = 10` m (`math2d.js`), so player roads snapped to a different lattice than
   locked district roads and connections looked misaligned. Fix shipped: `testmap.js`
   v3 rewrites every line/anchor to multiples of 10, and a regression test
   (`test/smoke.mjs` #4) asserts all locked map vertices + anchors are grid-aligned.
2. **Curved roads.** Shipped: drag a straight chord, then roll the mouse wheel while
   dragging to bend it into a circular arc (zoom is suspended for the drag; wheel up =
   bulge right, down = left, clamped to ±0.45·chord). The committed segment is an
   ordinary sampled-arc polyline, so lanes/IDM/pathfinding/rendering all carry over
   unchanged. Implementation: `arcPoints()` in `math2d.js`, `validatePath()` +
   `commitPath()` (crossing splits, locked-road rejection) in `roadgraph.js`,
   bend UI in `buildtools.js`. Dirt roads stay straight. Tests: `test/curve.test.mjs`.
3. **Highway with live traffic.** Shipped (rev. 2026-12-22): the test map has a long
   pre-placed interstate along the east edge (`x=260`) that runs the **full length of
   the map** and exits at both ends — portals at `(260,−620)` / `(260,620)`, far beyond
   the districts and the flat play band, registered as `Highway North` / `Highway South`
   anchor groups. It has **no ramps and no district connections**: the player builds
   every city access (Commercial's east edge is ~100 m from the interstate). The NE
   lake sits at `(420,240)` in `terrain.js`, clear of the corridor. The map was
   flattened for it: the flat play band widened to 240/260 m and rim hills lowered to
   a gentle ≤24 m rise over 420 m (`terrain.js` `rimFactor`/`hillH`). Through traffic
   flows portal→portal from the first frame; portal→district demand queues at the
   portal (waiting cars + bubbles) until the player connects it.
4. **Driver speech bubbles.** Shipped (`render/bubbles.js`, sprite pool with
   pre-drawn canvas textures, global cap 26):
   - **Destination bubble** — unrouted demand materializes as a visible *waiting
     car* parked at its origin (portal or district exit; `demand.js`
     `waitingCars`); it shows an icon bubble of what it wants (housing /
     commercial / industrial / shopping / highway exit). The moment a route
     exists, the car starts driving and the bubble disappears — routed cars stay
     quiet. Waiting cars also render as real parked cars (`vehicles.js` reads
     `dem.waitingCars`).
   - **Frustration bubble** — a car crawling below ~35% of its desired speed for
     >2.5 s pops an angry bubble (`traffic.js` Phase D), rate-limited to ~1 per car
     per 8 s, max 2.4 s display.
5. **Persistent residents, portal-only spawning** (added later on 2026-12-22).
   The car lifecycle was reworked per the §4.2 model: districts are seeded with
   permanent residents (`seedResidents`), parked cars re-roll trips from their
   district's demand matrix in `demand.js` `parkedPhase` (the old Phase-0
   return-home logic in `traffic.js` became the no-demand fallback), and only
   portal-destination trips despawn (cars leave the map through the highway).

**Z-fighting fix (2026-12-22, rev. 3 — final approach):** once everything sat exactly

### M1.6 — road drawing + road dressing (done 2026-12-23)

Motivated by the cross-game survey in [research-road-systems.md](research-road-systems.md)
(OpenTTD, Simutrans, OpenLoco, SimCity, CS1/CS2, Citybound, Mini Motorways, SUMO,
traffic-simulation.de). The polyline/lane model itself is in the same family as
SC4 paths / Citybound lane bundles — the gaps were build UX and road dressing.

**1. Chain drawing (`buildtools.js`)** — OpenLoco/Simutrans hybrid placement:
- Left-**drag** still draws a single segment (classic flow, unchanged).
- Left-**click** anchors a chain point (green disc marker); each further click
  commits a segment from the previous anchor and re-anchors there, so a whole
  multi-segment road is one gesture. **Esc** or clicking the anchor ends the
  chain; **Backspace** undoes the last chained segment (full refund, re-anchors
  at its start). A successful drag commit also re-anchors the chain at its end,
  so drag → click → click continues the same road.
- Wheel-bend works while dragging AND while a chain is active (zoom stays
  suspended for the duration in both).
- **Right-click cancels building** (2026-12-23): a right-CLICK (distinguished
  from right-drag pan by an 8 px threshold) aborts the active drag, the pending
  click, and any chain. Esc keeps working for the chain. Also restored proper
  mouse-button filtering in `onDown`/`onUp` (the chain rewrite had dropped the
  button check, which would have made right-drag panning commit roads).
- Drag-vs-click is split by an 8 px screen-space threshold on pointermove —
  OpenLoco's "tool-down vs tool-drag" pattern.
- Tests: chain start/advance/undo/Esc/fresh-anchor + drag coexistence in
  `test/buildtool.test.mjs`; verified with real mouse events in `test/shot-roads.mjs`.

**2. Road dressing (`citymesh.js`)** — geometry-built markings, no textures:
- Streets: dashed white center line + solid white edge lines.
- Avenues: pale-concrete median strip + dashed lane dividers per direction +
  edge lines. Highways: grass median (2 m) + longer dashes + edge lines.
- Dirt roads carry no paint.
- Follows the z-fighting doctrine: markings ride a **constant +0.08 m lift**
  above the ribbon plane (same separation as the locked/player groups), use the
  same junction trims as the ribbon (junction squares stay bare), and are
  UNTEXTURED solid colors — any residual coplanar overlap renders identical
  fragments, so it cannot flicker.
- One merged BufferGeometry per segment for all white paint (+1 mesh for the
  median); marking materials are module-level and excluded from disposal.
- First attempt had mirrored winding → faces pointed down → front-face culled
  (paint invisible from above). Column order must match `ribbonGeometry`
  (even index = +normal side); caught via headless scene probe + screenshots
  (`test/debug-paint.mjs`, `test/shot-roads.mjs`).
- Tests: `test/markings.test.mjs` (wired into `npm test`) — paint presence per
  type, median placement, ride-the-ribbon-plane height, in-road-width extents,
  curve-following, dirt exclusion.

**3. Connected junctions (2026-12-23) — two gap causes found and fixed:**- **Terrain bulge occlusion.** Downward raycasts proved the terrain mesh's
  bilinear surface can poke *above* the road ribbon (up to ~0.17 m where the
  ribbon sampled the crest as max-of-3 points): at grazing camera angles the
  terrain occluded the road near junction seams, reading as grass gaps even
  though the ribbon boxes touched. Fix: `roadSurfaceY` now samples the ground
  densely across the road rectangle (7 lateral × 3 along) — ribbons, skirts,
  paint, and cars all ride the same dense crest.
- **Trim wedge gaps.** An arm's end is cut perpendicular to its own tangent,
  but the through road's edge line runs along the through road's direction —
  except at perpendicular+equal-width junctions the cut leaves triangular
  grass wedges (clearly visible at 45° contacts). Fix: **junction pads** —
  at every node where an arm is trimmed, a flat fan polygon (node → arm
  cross-section corners at their cut positions) covers the junction area at
  the max piece lift, with the widest piece's material (world-affine UVs +
  DoubleSide, same doctrine as ribbons; lane graph untouched). Verified with
  raycast probes (`test/debug-bulge.mjs`, `test/debug-gaps.mjs`) and junction
  screenshots (`test/shot-junctions.mjs`).

**4. Ribbon-spacing rule (2026-12-23) — no roads on top of / alongside each other:**
The old overlap check was a point-sampling heuristic (70 % of points within
2.5 m of a road) that let parallel ribbons overlap. New rule in
`roadgraph.js` (`validateRibbonSpacing`): sample the candidate every 2 m and
reject any contiguous span where the two ribbons would overlap
(centerline distance < (w₁+w₂)/2 − 0.4) unless the span is a legitimate
JUNCTION CONTACT:
- a **proper crossing** (commit splits both into a junction), span ≤ 1.5×(w₁+w₂)
- an **endpoint touch** (T junction; collinear touch = continuation → absorb), same cap
On the 45° lattice every real junction contact is ≤ ~(w₁+w₂)/sin 45°, so the
cap rejects hugging-parallel draws and shallow curve grazes while keeping all
perpendicular/45° crossings and T-arms buildable. Tests: parallel avenue
rejected + toast, 90° crossing still splits and commits (`test/buildtool.test.mjs`).

Not stolen from the survey (deliberate): tile-only roads (loses freeform arcs),
never-recompute routing (Simutrans), congestion-blind routing (W&R:S), and
exposing internal graph structure in the build UI (Citybound's postmortem).
The junction/lane redesign (connections as build-time data, lead-car-only
conflict checks) stays as future work — see research doc §4.

**Z-fighting fix (2026-12-22, rev. 3 — final approach):** once everything sat exactly
on the 10 m lattice, split ribbon pieces overlapped in a small square around every
junction node and flickered. Two earlier attempts were reverted (per-segment
`polygonOffset` — its slope term occludes cars at grazing angles; per-segment lift
jitter — it breaks fragment identity and shimmers at distance). The final approach
in `citymesh.js` needs no depth tricks:
- **Geometric junction trimming (`endTrims`/`trimAtNode`/`trimPolyline`)**: at every
  node exactly ONE road stays continuous (the widest passing through; ties broken
  by smallest piece id) and every other piece's ribbon is pulled back to that
  road's edge along its own tangent (oblique junctions handled). Ribbons abut
  instead of overlapping — no coplanar quads at junctions at all. Skirts trim
  further (+3 m) so embankment bands stay clear. Rendering-only: `net.pts` and
  the lane graph are untouched.
- **World-affine UVs** on ribbons and skirts (`u = (x+z)/7, v = (x−z)/7` per
  vertex): any remaining coplanar overlap of same-material road renders
  identical fragments — flicker is impossible regardless of depth ordering, at
  any distance.
- **Constant lift per group** (`locked 0.32 / player 0.24`, no jitter): locked/
  player seams resolve in the locked road's favor; skirts sit 20 cm under the
  ribbon plane and their outer edge tucks 12 cm under the terrain surface, so
  skirt/ribbon and skirt/terrain boundaries stay out of depth-epsilon range.
Verified with a headless static-scene multi-frame pixel diff (fleet + demand
frozen): junction close-up 0.000 % changed, and every remaining diff traces to
the animated water shader (river/lake), not roads.

**Gravel texture + ragged road edges (2026-12-26):** dirt roads now render a
generated `gravel.png` (raw output, contrast-boosted 1.9×, MirroredRepeat — the
seam-blend crossfade averages the grain away, see `doc/art-pipeline.md`), and
their edges wobble: each ribbon/skirt edge is displaced laterally by a
deterministic 2D value noise sampled from WORLD positions (`edgeWobble` in
`citymesh.js`), so ribbon and skirt share the exact same inner edge (no seam)
and repeated rebuilds are stable. Two invariants kept intact:
- **Wobble fades to 0 within 6 m of every ribbon end** — ends stay straight
  cross-sections, so `trimAtNode`/`trimPolyline` junction cuts and the pads
  still meet exactly, and split pieces of one road stay continuous at nodes.
- **The wobble is render-only** — `net.pts`, the lane graph and the 10 m grid
  alignment are untouched; `roadSurfaceY` crest sampling still covers the full
  un-wobbled width, so a ±0.55 m edge swing can never bury an edge.
- **Alpha-feathered edges**: rough ribbons get 4 columns per row — the road edge
  plus a ~1.2 m feather band beyond it, carrying an `aT` vertex attribute (0 at
  the edge, 1 at the band's outer boundary) that a Lambert `onBeforeCompile`
  patch turns into a smoothstep alpha fade (`transparent`, depthWrite stays on).
  The band's outer boundary is always exactly alpha 0 (no visible polygon edge),
  its width is noise-modulated for a patchy fade, and it is draped onto the
  skirt slope so it never floats. Pads keep the plain opaque material (no `aT`).
  Rough ribbons set `renderOrder = -1` so the translucent district zone overlays
  tint them like opaque roads instead of racing them in the transparent sort.

**5. District buildings — modular seeded factory (2026-12-25):** replaced the old
monolithic `createBuildings` (3 box kinds + pyramids + chimneys) with a modular
building factory:
- `js/render/houses.js` — **pure JS (no three.js)**, Node-testable
  (`test/houses.test.mjs`, wired into `npm test`). Each `create*()` returns a
  building SPEC in local space: a list of primitive parts
  (`box | pyramid | gable | cyl` × material keys) + a footprint. Same
  `(params, seed)` ⇒ same building; seed varies roof style, window mix, lit
  windows, porches, chimneys, dormers, AC units, shutters, storefronts, roof
  clutter. Styles: `createCottage`, `createRanch`, `createTownhouse`,
  `createCommercialBlock`, `createIndustrialHouse(w, h, seed, l)`; dispatchers
  `createHouse` (seed-picked style) and `createBuilding(kind, dims, seed)`.
- `citymesh.js` merges all parts into `InstancedMesh` pools keyed by
  (geometry, material) — ~16 draw calls for ~2 000 parts. Unit geometries
  shared; the gable roof is a custom non-indexed flat-shaded BufferGeometry.
- **Placement is footprint-aware**: a spot is rejected if the building's
  axis-aligned footprint (grown by `roadWidth/2 + 0.4`) intersects any street
  segment (Liang–Barsky slab test). Invariant: no building overlaps a road
  ribbon, so roads along existing streets (or their extensions) always stay
  buildable — the old center-point clearance let large obstacle circles cross
  streets and (by seed luck) blocked tested player roads.
- Build validation (`buildtools.js`) now tests obstacles as their footprint
  rectangle (+1.2 m margin) instead of a fat circle; spots carry
  `{ x, z, ex, ez, r }` (r kept as a coarse fallback).
- Determinism: `mulberry32` moved to `js/core/math2d.js` (shared by terrain,
  trees, buildings). Per-building seed is hashed from its position + district,
  so placement is stable given the same map/network.

**6. Vehicles — modular seeded factory (2026-12-25):** same architecture as the
building factory, applied to the fleet:
- `js/render/cars.js` — **pure JS (no three.js)**, Node-testable
  (`test/cars.test.mjs`, wired into `npm test`). `createVehicle(type, seed)`
  returns a part list in local space (`box | cyl | wheel` × material keys);
  proportions derive from `VEHICLE_TYPES` (length/width/h) so gameplay
  footprints stay authoritative. Same `(type, seed)` ⇒ same vehicle.
- `js/render/vehicles.js` rewritten: ALL vehicles (moving, parked at
  destinations, waiting demand, static parked) share ~9 dynamic
  `InstancedMesh` pools keyed by (geometry, material). Per frame each vehicle
  writes one slot per part (world matrix = car transform × part transform,
  cached spec per `(type, seed)`): the whole fleet is ~10 draw calls with
  zero per-car Mesh objects. API unchanged: `{ sync, setParked }`.
- Detail per car: real wheels (4–10, per-axle layout), glass greenhouses with
  roofs, bumpers, mirrors, emissive headlights/taillights; heavy trucks are
  now cab + separate trailer (own color, rear doors, landing gear, mudflaps,
  marker lights, exhaust stacks), box trucks have cab + cargo box + 3 axles.
- Seed-driven variants: roof racks, spoilers, sunroofs, taxi signs, antennas,
  paint stripes / liveries, rooftop cargo boxes, trailer colors + brand
  panels, two-tone vans, EV light bar. Fleet cars seed from `car.id`, parked
  and waiting cars from their position — stable frame to frame.

### M2/G1 — Districts become runtime state (done 2026-12-26)

### Fuel/F1 — fuel in the tank (done 2026-12-27)

Every car carries `fuel ∈ [0,1]` drained by **distance driven** (Phase C:
`fuel -= ds / veh.range`; idling and braking are free). `VEHICLE_TYPES` gain
`range` (cityCar/wagon 2400 m, ev 1900, van 2800, boxTruck/heavyTruck 3200).

- **Low-fuel bubble** (`traffic.js` Phase D): below `FUEL_LOW = 0.25` a driving
  car pops a `'fuel'` pump bubble, rate-limited by the same 8 s per-car
  cooldown as the angry bubble — the visible "driver decided it's a problem"
  signal (owner request).
- **Stranding**: at empty (checked in Phase A), `strandCar` mirrors `parkCar`'s
  shoulder geometry at the car's own arc position — mode `'stranded'`, off the
  lane (`laneOffset + 1.6`), short of the junction pad, lane container freed so
  followers just drive past. The `'broken'` bubble (new icon in `bubbles.js`)
  stays visible, refreshed every ~4 s staggered by `car.id` so a mass
  breakdown can't eat the 26-sprite pool. Route/trip fields (`destNode`,
  `route`, `originDistrict`/`destDistrict`, `exitTrip`) are untouched.
- **Regen fail-safe** (owner decision — a stationless map must stay playable):
  the Phase D tail trickle-charges stranded cars `+dt / FUEL_REGEN_S(240 s)`;
  at full, `unstrandCar` re-enters the lane at the car's own arc position
  (spot-clearness check, mirrors `pullOut`) and continues the stored route
  tail — mid-trip zone fields are NOT rewritten (no new departure, fare zone
  intact), and a network change while stranded falls back to a fresh
  `findRoute`. `hooks.fuelRegen === false` disables the whole pass — F2
  (stations) will pass it.
- **Bookkeeping**: new `'stranded'` mode is skipped by Phases A/B/C/D driving
  logic and by `parkedPhase` (demand.js untouched — it filters on
  `mode === 'parked'`); `repairFleet` treats stranded cars like parked ones
  (spot-edge survival check via `parkEdgeId`). `spawnCar`, `seedResidents`
  and `applyGame` all set `fuel: 1` (pre-fuel saves restore full tanks).
- **Inspector tie-in**: the panel's fuel row shows the real percentage now;
  the state line reads "Out of fuel — stranded".
- **Tests**: `test/fuel.test.mjs` (wired into `npm test`); browser E2E §12
  strands the whole fleet, asserts shoulder geometry + broken bubbles, and
  drives the wake path via the regen condition.

### Fuel/F2 — Fuel & Charge station (done 2026-12-27)

Player-placed dual station (`js/core/service.js`, `js/render/stations.js`):

- **Placement**: a `⛽ Station` tool in the toolbar (buildtools gains a
  click-to-place tool family: ghost lot footprint hover preview tinted by the
  live validation, right-click/Esc cancels). `canPlaceStation` requires street
  frontage (lot center ≤ ~22 m from a road centerline, ≥ road half-width +
  1.5 m off it, ≥ 6 m from a node so the driveway anchor can split the
  interior), buildable land (water/steep), and no building-obstacle overlap.
  Cost $1 500 through `charge()`; the station registry is new saved state
  (capture/apply + `stationHolders` re-registration on restore).
- **No new lane-graph concepts**: `placeStation` splits the adjacent road at
  the driveway point via the normal `ensureAnchors` path and registers the
  anchor group `Fuel & Charge <n>` — cars route to that node and refuel on
  the adjacent shoulder (the v1 simplification from fuel.md §5: capacity is
  soft, 3 concurrent refuels; over-capacity arrivals queue on the shoulder).
- **The service tick** (`serviceTick`, runs after demandTick, before
  trafficStep): low-fuel cars (fuel < 0.25, no stop yet, ~2 s per-car cadence)
  reroute to the nearest reachable station with a free slot — the original
  destination parked in `car.refuelDestNode`; refuel completions pay the flat
  fee (`REFUEL_FEE`: $10 car/wagon, $6 EV, $14 van, $18 boxTruck, $24 heavy —
  through the new `economy.earn(econ, amt, 'fuel')` counter), fill the tank,
  and resume the interrupted trip from the shoulder (`resumeRoute` keeps the
  mid-trip zone fields — same trip, the delay eats the speed bonus).
- **Arrival hook split** (traffic.js Phase A): `car.fuelStop` arrivals go to
  `hooks.onFuelArrive` — the car parks via the now-exported `parkCar` with
  its slot timer (8 s gas / 16 s EV) owned by the service tick;
  `parkedPhase` skips fuelStop/refuel cars (no resident re-roll).
- **Render**: `createGasStation(seed)` part spec in houses.js (apron, canopy
  on 4 columns, 2 pump islands, shop, price sign, deterministic) placed by a
  small dedicated renderer (plain meshes — stations are rare) facing its
  driveway + a "⛽ Fuel & Charge n" label sprite. Inspector panel: "Refueling
  at …" state, live fuel %.
- **Regen gate timing** (revised): the F1 trickle stays ON through F2 — with
  stations but no tow trucks (F3), a stranded car must still recover; the
  gate (`hooks.fuelRegen === false`) flips when towing lands.
- **Tests**: `test/service.test.mjs` wired into `npm test`; browser E2E §13
  (real placement click → registry/split/budget/anchor assertions, then a
  forced-low car drives reroute → park → fee → resume at 4× sim speed).

### Fuel/F2.5 — open station, grid lots, limp regen (done 2026-12-28)

Owner-requested revision of the F2/F1 behavior (fuel.md §F2.5):

- **Cars drive INTO the lot** (was: parked on the roadside shoulder beside
  the station). On arrival the car leaves the lane into mode `'refuel'` —
  a short tweened driveway path (road → lot front → pump slot, `smoothPath`
  corners, `LOT_SPEED` crawl) owned end-to-end by the service tick
  (`serviceFuelArrive` / `advanceLot` in service.js; pump slot poses come
  from `slotPose(st, i)` on the lot's local frame — two pump slots beside the
  islands + a center-aisle waiting spot). The slot timer starts at the pump;
  after the slot the car pays the fee, backs out along the same path, and
  `resumeRoute` re-enters the lane. traffic.js Phase A/B/C/D + `repairFleet`
  skip the mode; `car.lot` is plain data (savegame-safe).
- **Lots snap to the 10 m lattice** (`gridSnap` in buildtools.js — hover
  ghost + click both snapped; no free placement).
- **Regen revision**: with a station on the map, main.js passes
  `fuelRegen: 'limp'` — stranded cars charge only `FUEL_LIMP = 0.15`
  (traffic.js), then wake and limp to a pump (stranding again en route is
  fine: each limp cycle covers ~290–360 m toward the station). The full
  4-minute fail-safe stays the default only for stationless maps;
  `fuelRegen === false` is reserved for F3 (a tow en route). This is what
  makes station visits actually happen — before it, stranded cars refilled
  in place and never drove to the station.
- **Tests**: fuel.test.mjs §5b (limp cap, early wake, trip preservation);
  service.test.mjs §5/§6 rewritten for the drive-in flow (pump-slot pose +
  off-road assertions); browser E2E §13 close-up screenshot at the pump.

### Fuel/F2.6 — asphalt lot, bulldoze, station stats (done 2026-12-28)

Owner-requested follow-ups (fuel.md §F2.6):

- **Paved lot**: the apron uses the road asphalt texture (`asphalt` mat in
  houses.js spec + stations.js materials), and `stations.js` adds a 19 m-wide
  driveway ribbon from the lot front to the road centerline
  (`ribbonGeometry`, world coords, hidden-under-road overlap, apron-hidden
  seam — no z-fighting discipline violations). Cars now visibly drive from
  asphalt to asphalt.
- **Bulldozing**: `removeStation` / `stationAt` in service.js; the bulldoze
  tool checks the lot first via `onStationDoze` (main.js: registry + anchor
  cleared, 30% refund, rebuild + renderer sync). Fleet recovery: lot cars
  finish their out-tween; en-route cars park at the empty curb and are
  resumed fee-less by the service tick (its parked-completion branch now
  also handles parked cars with `refuelDestNode` but no station).
- **Selectable stations with service stats**: per-station `served` / `earned`
  / served-timestamp `log`; `serviceRate` = rolling customers/hour over the
  last 10 sim-minutes. The inspector picks stations (larger grab sphere,
  cars first), scales the ring to the lot, hides Follow, and shows served /
  earned / customers-per-hour / pumps busy / open-since. Stats survive the
  savegame round-trip.
- **Tests**: service.test.mjs §1 asphalt mat, §5 stat counters + rate, §7
  stat round-trip, new §8 bulldoze (registry/anchor/refund/fleet recovery);
  browser E2E §13 adds the select-station panel check and a real-bulldoze
  click (refund + registry + renderer cleared, shot 11c).

### Fuel/F3 — towing + the push guy (done 2026-12-28)

Stranded cars are collected by the **municipal fallback tow** (no depot yet —
F4 adds the persistent depot fleet); when the tow **cannot reach** the car
(no portal route — the way to the highway blocked or nonexistent), the
**push guy** walks it to the nearest station instead (fuel.md F3.5, owner
idea):

- **`towTruck`** (`js/data/vehicles.js` + `cars.js` factory: cab, flat tilt
  bed, amber light bar + beacons; fare 0, the fuel drain skips service
  cars). The hitched customer car renders ON the flatbed — `vehicles.js`
  adds extra instance writes at the truck's pose + bed offset
  (`car.service.cargo` snapshot rides along).
- **Arrival hook split** (traffic.js Phase A): `car.service →
  hooks.onServiceArrive` / `car.fuelStop → hooks.onFuelArrive` / else
  `hooks.onArrive`. Phase A now iterates a SNAPSHOT of the fleet — the tow's
  hitch despawns the stranded car at a lower index, and without the snapshot
  the reverse loop re-processed the shifted truck twice in one pass (hitch +
  drop fired in the same tick).
- **Contract flow** (`service.js` §towing): the serviceTick scan dispatches
  the nearest-portal tow to ungated stranded cars (10 s retry cadence);
  the truck drives to the car's node, hitches (the car object despawns into
  `cargo`, keeping the ORIGINAL trip — a pending refuel destination wins),
  then delivers: nearest reachable **station** (the car re-enters as a
  parked refuel-stop car → fee → tank full → original trip resumes) or, when
  none is reachable, the nearest **portal** (despawn, no fare). The truck
  despawns at the drop either way.
- **Per-car regen gate**: `car.towEnRoute` gates the fuel-regen pass off for
  towed cars (the trickle would wake them mid-contract); the broken-bubble
  refresh moved out of the regen gate so towed cars keep theirs. Unreachable
  cars are never gated — the dispatch just fails and the F1/F2.5 fail-safe
  keeps applying until the network heals (fuel.md §8.5).
- **The push guy (F3.5, owner idea)**: when `dispatchTow` finds no portal
  route, `dispatchPusher` sends a pedestrian from the nearest station — he
  walks the shoulder path in reverse (`PUSH_SPEED` 1.6 m/s), then pushes the
  car along the shoulder (offset polylines built from the lane graph, never
  in the lane, `PUSH_CRAWL` 1.0 m/s) to the station curb, where
  `serviceFuelArrive` takes over (drive-in → fee → original trip). Free
  service; the guy lives in `service.pushers` (plain data) and renders via
  `js/render/pushguy.js`. The scan's contract validation lifts stale
  tow/push gates (despawned truck, vanished pusher, reloaded save).
- **main.js**: `service.portals = dem.portals` (the dispatch needs the
  highway portal names) + the `onServiceArrive` wiring +
  `pusherFx.sync(service.pushers)` in the render loop.
- **Tests**: `test/service.test.mjs` §9 (strand → tow → hitch → station drop
  → served → fee → original trip resumed), §10 (no station → portal drop,
  both despawn), §11 (unreachable strand: no dispatch, no gate, fail-safe
  wake intact), §12 (tow-unreachable → push guy walks → pushes along the
  shoulder → drive-in → fee → original trip resumed) + §12b (stale gate
  lifted and re-dispatched); `test/cars.test.mjs` towTruck specs; browser
  E2E §12b (builds a highway connector in-page, strands a car, asserts the
  dispatch + gate) and deflaked §6/§10/§13 (waiting-demand poll, explicit
  save before the reload, station-reachable fuel car).

### Fuel/F4 — the Service Depot (done 2026-12-29)

Owner request ("garages for the service trucks"): the player-owned tow
business. Depots share the station registry (`kind: 'depot'`, same placement
tool family, same 19 × 14 lot + driveway anchor registration), so bulldozing,
growth-overlap checks, savegame capture and rendering all carry over:

- **`placeDepot`** (`js/core/service.js`): cost `DEPOT_COST` $2 000, name
  "Service Depot n", `ready: 1` — the garage holds ONE truck as plain data
  (no live idle vehicle to render; the closed roll-up doors read as "the
  truck is inside"). Refuel routing (`nearestStation`) and tow drop selection
  skip depots — a depot has no pumps and is never a delivery point.
- **Unlock rule**: `service.depotUnlocked` flips on the FIRST fuel-station
  placement and stays earned (bulldozing the station doesn't re-lock it);
  captured/restored by the savegame. The HUD greys the 🔧 Depot button until
  then (`hud.setDepotUnlocked`); clicking it while locked toasts the rule.
- **Dispatch** (`dispatchTow`): depots with a ready truck go FIRST (nearest
  first, `findRoute` from the depot's driveway anchor; a car stranded on the
  edge ending at that anchor spawns the truck straight into the edge — same
  "already at the anchor" precedent as the drop selection), the municipal
  portal tow stays the fallback and earns nothing. The contract decrements
  `ready`; `dropCargo` restores it (fresh truck inside again) and pays
  `TOW_FEE` $25 through the new `economy.earn(econ, amt, 'tow')` counter
  (`econ.towEarned`, savegame-persisted). Depot trucks that drop at a portal
  earn the fee too — the contract completed.
- **Render**: `createDepot(seed)` in houses.js (industrial garage box, two
  roll-up doors facing the street with ribbed panels, livery stripe, office
  with glass door, amber roof beacon, tall sign) — stations.js builds it from
  the same lot pipeline with a 🔧 label.
- **Inspector**: the station panel branches on kind — tows served, money
  made, rolling tows/hour and trucks ready (0/1 while out on a contract).
- **Tests**: `test/service.test.mjs` §1 (depot factory), §13 (placement,
  unlock rule, nearestStation skips depots), §14 (depot dispatch → garage
  empty → station drop → $25 tow income → ready restored → refuel chain),
  §15 (empty garage → municipal fallback earns nothing), §16 (savegame
  round-trip incl. the mid-contract empty garage); `serviceTowArrive` gained
  the `econ` param (tow fees are paid at the drop).

### M2/G2 — The growth engine + one-block map (done 2026-12-26)

The prerequisite refactor from [growth.md](growth.md) (design decisions live
there; details below are the G1 implementation record):

- **`js/core/districts.js` (new, pure JS, `test/districts.test.mjs`)** —
  block lattice + registry. Cell `(i, j)` spans `x [20+40i, 60+40i) ×
  z [40j, 40j+40)`: lattice lines at **x ≡ 20 (mod 40), z ≡ 0 (mod 40)** —
  the origin is chosen so the map's district grids tile street-line to
  street-line (housing streets at −140/−100/−60 × −160/−120/−80). Districts
  hold `cells` (lattice keys), a **derived `rect`** (`bbox(cells)` + 10 m
  street half-width), derived `anchors`, and the growth meter
  (`need = 15 + 8·cells`). `map.districts` → **`districtSeeds`**.
- **Map reworked to the lattice (testmap v5):** Commercial's verticals moved
  20 m west (80/120/160 → 60/100/140) and Industrial's dirt grid respaced
  from 30 m to the 40 m pitch (z −40/−10/20 → −40/0/40, district grows 20 m
  south) so **all four districts tile the lattice** — the growth engine can
  extend streets that actually connect to existing ones. After the shift,
  `rect` is fully derived (no grandfathered rects) and every anchor provably
  stays outside the buildtools 16 m no-build band (asserted in the tests).
- **Type-based demand (growth.md §5):** map demand entries are TYPE
  TEMPLATES (`fromType`/`toType` match districts by type; `from`/`to` stay
  concrete for portals; `self: true` = ambient self-loop).
  `resolveRoutes(templates, districts, portals)` (demand.js, exported) expands
  them into concrete routes against the live registry. **Rate semantics: the
  template rate is the outgoing rate PER SOURCE, split equally among its
  resolved targets** — portal spawn totals (the only source of new cars) are
  preserved exactly; resident-side totals rise where today only one district
  of a type had an entry (freight 0.025 → 0.05, housing leaving-town
  0.04 → 0.08) because every district of the type now emits the template
  rate. Waiting cars + routes carry `toType` so bubbles icon without name
  substrings (`kindForDest` is now a fallback only; buildings render from
  `d.type` — shopping dresses commercial-style until M3).

### M2/G3 — Budding new districts (done 2026-12-27)

A district that cannot annex (12-cell cap or walled in) no longer just pins
its meter — the pressure **buds a brand-new district** nearby
(`js/core/growth.js`):

- **Spiral site search** (`findBudSite`): rings of lattice cells around the
  parent, r = 2..6 (the same 1-cell buffer rule as annexation — a seed's ring
  streets must never share a lattice line with another district's ring);
  a candidate must be buildable land (`cellFits`) and road-free in its
  interior; road-free ring footprint first, ring-junctioning-player-roads
  cells as the fallback. First ring with a candidate wins, rng picks within.
- **Type by demand pressure** (`budType`, growth.md §4): score =
  waiting demand targeting the type + inbound TEMPLATES rates (rate ×
  sources of `fromType`) − districts already of that type (weights 2 / 60 /
  10). Templates — not resolved routes — so a type with zero districts still
  scores. Strictly positive scores only; ties break by the seeded rng. On
  the testmap this buds Commercial (+5.6), then Housing (+4), then stops —
  pressure-driven, not a fixed order.
- **seedDistrict**: `makeDistrict` (new shared factory in `districts.js`,
  also used by boot + savegame) + the normal locked-ring `growInto` path +
  `ensureAnchors`; name = type + compass direction from the parent
  ('Commercial North-East'), uniquified with a numeric suffix (names key
  `net.anchors`). Parent's meter discharges to 0.
- **Demand re-resolution** (`demand.js` `refreshDemand`): re-expands the
  stored type templates against the live registry after a bud — portal
  demand automatically targets the new district, whose waiting visitors
  queue at the portals with bubbles (the "connect me" signal). Timers of
  known from→to pairs are preserved; brand-new routes start at t = 0 so the
  first visitors appear immediately instead of up to 1/rate s later.
  `seedResidents(dem, net, graph, fleet, 4, name)` seeds the bud (2 driving
  + 2 parked).
- **Savegame v3** (`SAVE_VERSION` bump): districts are saved with
  `type`/`color` and `applyGame` recreates unknown names — budded districts
  survive reloads and share links. main.js re-resolves demand after a
  restore. Render cascade `hooks.onBud` mirrors `onGrow` (graph, repair,
  terrain/zones/roads/buildings/trees, parked cars) + toast.
- **Caps**: `MAX_DISTRICTS = 12` per map (growth.md §3.3) — budding stops at
  the cap and the meter pins; `growth.maxDistricts`/`growth.budRings` are
  test-tunable fields.
- **Tests**: `test/growth.test.mjs` (52 checks): cap→bud, landlocked-with-
  pressure buds outside the walls, landlocked-unpressured pins, type scoring
  order (comparative rates), strictly-positive rule, portal auto-target +
  t=0 refresh, district cap, same-seed determinism of the bud.
  `test/savegame.test.mjs` §2b round-trips a bud. Browser E2E §9b: walls a
  district via real addSegments, forces the meter, asserts the bud, the
  re-resolved portal routes and the waiting bubbles; §10 asserts the bud
  survives the autosave reload. *(Test-infra: the headless renderer died
  after minutes of software WebGL in this environment — the suite now runs
  full Chromium (`channel: 'chromium'`, `--disable-dev-shm-usage`) and polls
  for sim events instead of fixed wall-clock waits.)*

**Play-test revision (2026-12-28, owner feedback):** growth no longer
marches toward the busiest anchor — `chooseCell` is shape-weighted (compact
blobs; 1×3 / L-shapes allowed, strips unlikely) and `findBudSite` spawns
buds at a random site ≥ 5 lattice cells (200 m) from EVERY district,
relaxing stepwise when crowded. Details + checklist in
[growth.md](growth.md) "Play-test revisions"; `test/growth.test.mjs` §12/§13.



- **`js/core/growth.js` (new, pure JS, `test/growth.test.mjs`)** — every 2 s
  per district: drain `econ.arrivals` into the growth meter
  (`need = 15 + 8·cells`, filled only by cross-boundary arrivals — ambient
  self-loops never grow a district), and grow when full:
  - **Annex**: a 4-adjacent unowned cell that passes `cellFits` (buildable
    land: not water/river/steep/corridor) and the **no-roads rule** (the
    cell's interior, shrunk by the widest road half-width, must be clear —
    the city deforms around the player network instead of deleting it).
    Preference goes to the side of the busiest anchor (via
    `econ.nodeArrivals`), tie-broken by the seeded rng.
  - **Streets**: the annexed cell's border gaps are computed per lattice
    line (existing coverage subtracted, so shared edges and coincidental
    streets aren't duplicated) and added through the normal locked
    `buildFromLines` path.
  - **Anchors**: re-derived (west/east outer streets at row centres) and
    re-registered via `ensureAnchors`; `rect` re-derived; `need` re-scaled.
  - **Caps**: 12 cells/district; growth pauses while >30 % of the
    district's fleet crawls (`car.stuckT`, sustained 2+ ticks; banked
    arrivals survive the pause); landlocked districts pin their meter.
- **Determinism**: `createGrowth(districts, rng)` takes an injected rng; the
  Node test replays the full growth sequence deterministically.
- **Render cascade**: growth mutates the registry + network in the sim, then
  `hooks.onGrow` fires once per tick; `main.js` rebuilds graph, terrain +
  ground mesh + flat zones (`citymesh.refreshDistricts` — **before** the
  roads: ribbons drape the registered ground surface, so rebuilding them
  against the stale grid made new streets clip through the terrain),
  buildings (`createBuildings(...).rebuild`), tree heights, parked cars, and
  toasts ("Housing North grew — new blocks on the map"). Building placement
  is now seeded per position, so rebuilds re-place the same buildings and
  only ADD new ones in the annexed cells. *(Fix 2026-12-26: `refreshDistricts`
  must flag `position.needsUpdate` after re-displacing the ground — the CPU
  attribute moved but the GPU kept rendering the OLD terrain, so everything
  sampling the new heights clipped; a reload "fixed" it because the fresh
  boot builds ground and consumers consistently.)*
- **Growth buffer** *(2026-12-26)*: a candidate cell is never annexed within
  1 cell (chebyshev) of another district — adjacent growth would lay ring
  streets onto the neighbour's lattice lines and connect the two networks
  for free (see §3.2). Buffered districts divert and keep growing elsewhere.
- **Border-gap clamp + crossing pre-split** *(2026-12-26, root-caused via
  `test/debug-growthrepro.mjs` + `debug-growthaudit.mjs`)*: the gap walk
  clamps every covered interval into the border span — previously a covered
  interval lying beyond the span (another district's street further along
  the same lattice line) spawned monster gaps that built "random roads"
  straight through unowned land toward other districts, plus piles of
  duplicate coincident segments. Growth lines are also pre-split at
  crossings with existing segments (`splitLinesAtExisting`), so a fallback
  growth street crossing a player road forms a real junction instead of
  silently overlapping it. Audits after 5 forced growth rounds (31 cells):
  0 duplicates, 0 over-long streets, 0 road vertices buried in terrain.
- **One-block map (`testmap.js` v6)**: seeds declare only `name/type/color`;
  starting cells are drawn randomly from the buildable lattice each session,
  kept **≥ 4 cells (160 m) apart between cell centres** (euclidean,
  `MIN_SEED_DIST` — rings stay ≥ 120 m apart and never touch corners), so
  every run starts a different city with room to connect the seeds.
  `?seed=N` pins the layout (tests + bug reports). Streets per seed: a
  derived 4-line ring around the cell; anchors: 2, on the west/east ring
  streets at row centres. Node smoke §3 runs the connect-and-earn flow on
  an explicit deterministic mini-map; §3b asserts the real map's isolated
  city (ambient loops + waiting portal visitors).
- **Browser E2E**: build drags are planned at runtime from the live
  registry (in-page import of `validateSegment` + the now-exported
  `buildtools.validateAll`), and forced arrivals exercise the whole growth
  cascade headlessly (cell annexed, streets built, render rebuilt, zero
  console errors).

### One-way roads — first slice (done 2026-12-29, known issue #10)
- **`→ One-way` road type** ($5/m, single 3.5 m lane, 9.4 m ribbon,
  street speed): `buildGraph` emits only the draw-direction lane edge, so
  pathfinding, junction conflicts and parking respect the restriction for
  free — no route can ever drive against it.
- **Graph completeness fix**: the lane graph now instantiates EVERY network
  node, even without outgoing edges (a one-way's far node has none —
  `findRoute`'s target lookup silently missed it; also now the far node
  exists as a legal arrival point).
- **`edge.stopOffFrom`**: traffic's junction-clear check read the reverse
  twin's stop offset (missing on one-ways); each edge now carries its own
  from-node pad extent — identical values for two-way roads.
- **Readability**: painted chevrons every ~14 m along the lane (new
  triangle path in `stripsToGeometry`, auto up-facing winding), no center
  line; a floating arrow at the pending road's midpoint shows the flow
  BEFORE commit.
- **Tests**: `test/oneway.test.mjs` (graph shape, route both ways, a car
  end-to-end, T-junction turn rules, validation, chevron paint); wired
  into `npm test`.

### Replace tool — road-type upgrades, incl. district roads → one-way (done 2026-12-30)
- **Core API** (`roadgraph.js` `replaceSegmentType(net, id, newType, { reverse, costPaid })`):
  replaces a segment's road type while keeping its geometry, endpoints and
  locked flag. Creates a fresh segment id and records `net.lineage` (with a
  `flip` flag when the polyline is reversed) so `repairFleet` remaps driving
  cars, parked cars' `parkEdgeId`, and the remaining route; cars whose
  direction no longer exists are re-routed by the existing fallback.
  `repairFleet` also fixed lineage lookups with numeric vs string segment ids.
- **UI** (`index.html`, `hud.js`, `buildtools.js`): new ⟳ Replace tool with a
  target picker (`Dirt / Street / Avenue / Highway / → One-way`, default
  One-way). Hovering a road highlights the segment and shows
  `Old type → New type · $cost` in the cost chip. Clicking replaces the segment;
  dragging along it sets the one-way direction (drag opposite the segment
  orientation reverses it). Locked district roads are editable (and stay
  locked, so they still can't be bulldozed). Upgrade cost = the positive price
  difference (`max(0, newRate − oldRate) × length`), matching §7's "upgrades
  (difference)"; district street → one-way is therefore $0, while one-way →
  avenue costs $15/m.
- **Tests** (`test/replace.test.mjs`, wired into `npm test`): core replace
  semantics + reversal + invalid type, locked district road conversion keeps
  `locked`, `repairFleet` remaps a driving car, a parked car and completes the
  trip, and the fake-DOM buildtool flow verifies hover cost, drag-to-replace
  and reverse-drag. Ad-hoc browser check `test/shot-replace.mjs` screenshots the
  preview and committed chevrons.
- **Future hook**: the Replace tool can be gated behind the planned tutorial /
  tech tree (`doc/tutorial.md`) by checking a `tech.isUnlocked('replace')`
  predicate in `hud.setTool`/buildtools; no gating exists yet.

### Traffic stability — cars disappearing + the junction dance (done 2026-12-29, known issues #5/#6)
Both bugs shared one root: `repairFleet` runs on every network edit (growth
events fire every few minutes per district, plus every build/doze/station),
and it mishandled cars mid-junction.
- **The dance**: the old conn-car branch force-converted every connector-mode
  car back to `s = lane.length` — a backward teleport into the junction
  throat, re-running the crossing on every rebuild.
- **The disappearances**: the lineage remap gate required `mode === 'lane'`,
  so a conn car whose edge vanished skipped remapping entirely; the
  last-resort re-route additionally required the whole fresh route to
  contain the snapped edge (usually false) and a 25 m radius (a demolished
  road's own continuation sits ~30 m away).
- **Fixes**: conn cars with both edges surviving stay exactly where they are
  (connectors regenerate identically from the same lane endpoints);
  vanished-edge conn cars land forward on the surviving next edge or pull
  back with a freshly re-routed tail; the re-route picks the nearest lane
  within 40 m that can still reach the destination; every despawn records a
  reason (`fleet.despawnLog`) — `'exit-trip'` is the only legit normal-play
  reason.
- **Tests**: `test/repair.test.mjs` (5 scenarios: rebuild continuity,
  departed-edge removal, landing-edge removal, removed-road lane car,
  despawn-reason logging) + `test/diag-traffic.mjs` (600 s sim with
  player-like edits every 10 s: 0 s-regressions, 0 teleports, 0 NaN,
  only `exit-trip` despawns). Stress run clean (nan=0).

### Stall-triggered rerouting — deadlock queues dissolve themselves (done 2026-12-31)
Observed deadlock: a street fills up, several trucks queued at its junction
want to U-turn back out, the U-turn's exit street is also full
(`exitSpaceOk` keeps refusing) and the whole arm freezes — everyone waits
forever while the "!" bubbles stack up.
- `reconsiderRoutes` alone couldn't fix this: it only switches when the
  alternative is >20% cheaper *on paper*, and the per-edge congestion EMA
  (0.85/0.15 smoothing) registers a sudden jam only slowly.
- **Fix**: `replanStuck` (traffic.js, runs every 1 s, budget 4 cars/pass). A
  car stalled ≥4 s at a junction line (`lineWaitT`/`slotWaitT`) or crawling
  ≥6 s anywhere (`stuckT`, queue spilled past the stop line) re-plans its
  remaining route with the maneuver it cannot execute passed to `findRoute`
  as `opts.avoid` (soft penalty ×16 — it must exceed the widest tolerance
  below, or A* returns the avoided edge itself): a genuinely different way
  around the jam wins even if the detour is longer. Tiered acceptance: a
  short stall accepts a detour up to ×4 worse; still stuck after 15 s (a real
  deadlock, e.g. the U-turn's exit street is full) any way around wins, up to
  ×12 worse. At a true dead end the only route still reuses the blocked edge
  — the plan is kept and the queue must drain physically (no teleporting).
  Per-car cooldown 8 s prevents oscillation; `reconsiderRoutes` skips cars
  replanned in the last 20 s so a fresh detour isn't second-guessed back into
  the jam on paper costs; adopting a replan resets the wait timers.
- **Tests**: smoke §7b (stalled car re-routes around a jammed maneuver,
  unstalled car doesn't, cooldown holds, dead-end U-turn plan is kept).

### Highway slot deadlock — prio grants must respect exit space (done 2027-01-01)
User bug report: the interstate jammed solid nose-to-tail in BOTH directions
(75 cars at 0.6 m/s) while one-way cross streets queued at its junctions.
Reproduced headlessly from the shared state link (`test/debug-highway.mjs`
+ `debug-salvage*.mjs` — the link's gzip stream was corrupted in transit,
so the network/districts were salvaged and the fleet rebuilt from demand;
the jam re-emerges after ~20 sim-minutes of load).
- **Root cause**: the highway `prio` grant skipped *both* the conflict check
  AND `exitSpaceOk` — a highway car could claim a crossing slot whose landing
  edge was a full 1-lane one-way street, then sit at the junction box holding
  that slot (observed: 99 s+ of `slotWaitT`) while `tryTransition` refused the
  landing. The crossing slot serializes its whole start arm, so the queue
  behind it (also highway traffic) could never be granted — the interstate
  filled up in both directions.
- The dedicated safety valve made it worse: the "lost exit space → release
  the slot after 2 s" exit-hold release was gated `edge.type !== 'highway'`,
  i.e. exactly the granted-and-stuck highway car could never release.
- `replanStuck` couldn't help the frozen cars: they held slots
  (`crossNode` set) and were skipped.
- **Fixes** (traffic.js): (1) `exitSpaceOk` is now mandatory for EVERY grant —
  highway prio still skips the conflict check (through movements merge
  freely), but never claims a slot into a full edge; (2) the exit-hold
  release applies to highway edges too. Effect: a highway car facing a full
  exit queues at its own stop line as a normal line-queuer (slot-free, so
  the arm isn't serialized and `replanStuck` can act on it), and the exit
  one-way grid meters the highway instead of deadlocking it. Verified on the
  40-min repro: highway back to 11 m/s with cong 0.69 (was 0.6 m/s / 0.98),
  zero global stalls; the remaining queues are ordinary moving congestion.
- **Tests**: `test/highway.test.mjs` (npm test): no grant while the exit is
  full → no arm serialization; exit cleared → grant + crossing completes;
  a granted highway car whose exit space is lost releases its slot after 2 s.
- Also labeled the tow-truck despawns in `fleet.despawnLog`
  (tow-hitched / tow-delivered / tow-contract-void / tow-unreachable) — the
  `unspecified` noise in the repro log was the municipal tow cycle.

### Lane changes — multi-lane edges actually get used (done 2027-01-01)
Follow-up to the highway fix: cars queued in ONE lane of a 2-lane highway
while the adjacent lane stayed empty for the whole edge. Two causes, both
fixed in traffic.js:
- **Entry funnelling**: the lane pickers' tie-breaks ("most room at the
  start" / "fewest cars near the start") kept the FIRST lane on a tie, so
  whenever the queue tail was downstream of the entry both lanes looked
  equally free and every entering car took lane 0. Both tie-breaks now
  break randomly (and `pickLane` looks 30 m deep instead of 20).
- **No mid-edge lane changes**: cars never moved over. New `laneChanges`
  pass (before Phase B): an impeded car (slow + leader closer than a
  comfortable stop) scans adjacent lanes from the LIVE fleet — bumper gaps
  ahead/behind, connector landings counted as occupants — and moves over
  when the target lane is clearly freer (gap > 2× current + 4, no one
  within 6 m behind, room for its speed). 4 s per-car cooldown prevents
  weaving; skipped while holding a junction slot, near the box, or on the
  final approach. All inputs are live scans because container buckets are
  stale pre-Phase-B (`findLeader`'s `_mark` convention would see them as
  empty).
- Effect on the 40-min repro: the fleet stabilizes (~85 cars, ≤8 transient
  stuck vs 196/79 before) and the interstate drains through both lanes.
- **Tests**: `test/lanechange.test.mjs` (npm test): impeded car moves over
  and gets past a lane-0 wall; entry picks spread over equal lanes.

---

## 1. Elevator Pitch

The map is already there: districts (housing, industrial, commercial, shopping) with their
own locked road networks, plus highways. The player is the traffic engineer. Using a
budget, you draw the connecting roads — cheap dirt roads, city streets, boulevards, or
highways. Every car is individually simulated; it spawns in its home district with a
destination district and must actually drive there. Cars pay you when they arrive.
Good roads → fast trips → more money → more ambitious road network. Bad design → gridlock.

---

## 2. Core Gameplay Loop

```
┌─────────────────────────────────────────────────────────────┐
│                                                             │
│  1. OBSERVE        Inspect the map, district origins &      │
│                    destinations, demand indicators          │
│                          │                                  │
│                          ▼                                  │
│  2. BUILD          Draw road segments with the road tool    │
│                    (choose road type). Budget decreases.    │
│                          │                                  │
│                          ▼                                  │
│  3. SIMULATE       Cars spawn per district demand, pick     │
│                    destinations, pathfind, drive.           │
│                          │                                  │
│                          ▼                                  │
│  4. EARN           Completed trips pay out. Bonuses for     │
│                    low congestion / short travel times.     │
│                          │                                  │
│                          ▼                                  │
│  5. OPTIMIZE       Watch for jams, upgrade dirt→street→     │
│                    boulevard→highway, add bypasses.         │
│                          │                                  │
│              ┌───────────┴───────────┐                      │
│              ▼                       ▼                      │
│        Objectives met            Budget spent /             │
│        → next map / stars        traffic failing →          │
│                                  rebuild or reroute         │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

The loop is deliberately continuous: the sim never pauses, so the player can rewatch
traffic flow at any moment and react. Building is allowed mid-simulation.

### The moment-to-moment feel

- Camera is mostly elevated/angled city view (Mini Motorways / Cities in Motion feel).
- Cars are visible as small colored low-poly meshes; congestion is readable at a glance.
- Cars talk: unrouted cars show a destination bubble, gridlocked cars grumble — the
  map explains itself without reading numbers (see M1.5 item 4).
- Hovering a road segment shows live stats: cars/min, avg speed, utilization %.
- Clicking a car follows it on its journey (nice-to-have, v2).

---

## 3. Road Types

| Road            | Cost/tile | Max speed | Lanes              | Capacity | Notes                                   |
|-----------------|-----------|-----------|--------------------|----------|-----------------------------------------|
| Dirt road       | $20       | 40 km/h   | 1+1 (narrow)       | Low      | Trucks slow heavily, dust particles v2  |
| City street     | $80       | 50 km/h   | 1+1                | Medium   | Full intersection support               |
| Avenue/boulevard| $200      | 70 km/h   | 2+2 (median)       | High     | Buffered turn lanes at intersections    |
| Highway         | $500      | 120 km/h  | 2+2+shoulder       | Very high| **No intersections** — on/off ramps only|
| One-way street  | $50       | 50 km/h   | 1 (single dir)     | Medium   | **Done (M7 slice, 2026-12-29)** — flows the draw direction only |

Rules:

- Roads snap to a coarse grid (hybrid mode): freehand drawing, vertices snap to grid
  points; segments are restricted to 45°/90° angles. This keeps lane logic tractable
  while roads don't feel fully rigid.
- **Curved segments (M1.5):** street/avenue/highway segments may be drawn as circular
  arcs — same snapping rules for endpoints, the chord bends into a smooth curve.
  Dirt roads stay straight (visual + scope reasons, revisit later).
- Connecting two roads of different types is allowed (dirt can connect to highway *only*
  via a ramp cell that costs extra — cheap dirt must never short-circuit a highway).
- Upgrading an existing segment costs the difference and briefly shows a construction
  cone state (cars slow through it). Demolishing refunds a fraction (e.g. 30%).
- District-internal road networks are **locked**: visible, pathfindable by cars, but not
  buildable/editable by the player.

---

## 4. Districts & Maps

### 4.1 Districts (fixed by map, not editable)

| District   | Spawns                          | Attracts                              |
|------------|---------------------------------|---------------------------------------|
| Housing    | Commuters, families (wagons)    | Few                                   |
| Industrial | Shift workers, heavy trucks     | Trucks, freight destinations          |
| Commercial | Workers, customers              | Mid-day traffic peak                  |
| Shopping   | Shoppers                        | Evening/weekend peak, delivery vans   |
| Highway hub| Pass-through traffic            | Long-distance trips between far edges |

Each district:

- Has an existing internal road network (locked).
- Has defined **entry/exit anchor points** on its boundary where player roads may connect.
- Has a demand profile: rate + mix of car spawns over the in-game clock.

### 4.2 Demand model

**M1.5 rev.2 — portal-only spawning, persistent residents:**

- The highway portals (off-map, at the ends of the interstate) are the **only
  source of new cars**. Portal demand entries spawn traffic that drives in;
  while the target district isn't connected the demand queues as a visible
  waiting car with a destination bubble at the portal.
- Every district is seeded with **persistent residents** at boot
  (`residentsPerDistrict`). They never despawn while in a district: a parked
  car wakes up after a rest and picks its next trip from the demand entries
  originating in the district it is currently in (weighted by rate). Unroutable
  choices are re-rolled after a short wait, so cut-off districts keep a churn
  of ambient loops instead of going dead.
- A resident trip **to a portal** despawns the car on arrival — leaving town is
  the only way cars disappear. Inflow (portal spawns) and outflow (residents
  choosing portal trips) balance the population; the player's connections
  decide both.
- Trip types: portal through-traffic (portal→portal), visitors (portal→district),
  commuters/freight between districts, ambient intra-district loops, and
  residents leaving via a portal. Destination is weighted (housing→industrial in
  the morning etc. once rush-hour curves land in M2), giving the map a visible
  daily *rhythm*.
- Consequence for the map format: `demand` entries with `from: 'Highway …'` are
  *spawn sources*; entries with a district `from` are *resident trip options*
  (no spawning).

### 4.3 Map structure

Each map = one static JSON asset:

```
map = {
  terrain: { grid size, elevation hints, water/blocked cells },
  districts: [ { type, polygon area, anchor points, locked road network } ],
  highways: [ pre-placed highway corridors ],
  budget: starting money,
  objectives: [ ... ],
  par: { build cost target, avg commute target, ... }
}
```

Map ideas (in rough difficulty order):

1. **First Town** — 2 housing + 1 commercial, one broken connection, tutorial map.
2. **Rush Hour Valley** — housing on one side, industrial on the other, one highway
   corridor: teaches peak load and upgrade timing.
3. **Factory Belt** — heavy truck traffic, weight-limited dirt roads, teaches road choice.
4. **Twin Cities** — two city clusters, one shared highway, teaches ramps & flow split.
5. **The Ring** — big shopping/commercial core ringed by housing, teaches radial design.

---

## 5. Vehicles

All types are always available; the *mix* depends on the trip's origin/destination.

| Vehicle        | Length | Max speed  | Accel | Behavior quirks                        |
|----------------|--------|------------|-------|----------------------------------------|
| City car       | S      | 55 km/h    | High  | Nimble, changes "lanes" eagerly        |
| Station wagon  | M      | 50 km/h    | Med   | Family commuter, morning-heavy         |
| Electric car   | S      | 60 km/h    | Very  | Quick off the line, silent (v2: sound) |
| Delivery van   | M      | 50 km/h    | Med   | Stops at shopping/commercial briefly   |
| Box truck      | L      | 45 km/h    | Low   | Avoids dirt roads when possible        |
| Heavy truck    | XL     | 40 km/h    | Low   | Slow on inclines & dirt, long braking  |

- Vehicle stats affect pathfinding cost, not just visuals: a truck pays a high penalty
  per dirt-road tile, so it detours to paved routes if one exists — this makes road-type
  choice *matter* beyond speed.
- Braking distance and length affect jam formation; heavy trucks are the classic
  jam-seed on cheap roads.

---

## 6. Traffic Simulation (lane-level)

This is the heart of the game. Design pillars: **deterministic-ish, readable, cheap
enough for 300–800 active cars on a mid laptop.**

### 6.1 Road graph

- The world compiles all road segments into a **directed lane graph**:
  - Each road segment owns lanes as parallel, directed edges with offsets from center.
  - Direction rule: right-hand traffic; on two-lane roads lanes are center + offset;
    avenues/highways get a real median.
- Nodes = lane endpoints; connections at intersections are computed from geometry
  (turn links with priority rules) plus generated ramps for highways.

### 6.2 Pathfinding

- Vehicles run A* over the lane graph with a **vehicle-specific cost function**:
  `cost = time estimate + type penalties (dirt, ramps, merges) + congestion estimate`.
- Trips are computed once at spawn, then re-evaluated when the car hits unexpected
  congestion (cheap periodic re-check, a few cars per tick).

### 6.3 Car motion (no physics engine — kinematic model)

- Car state: position along lane (arc-length param), speed, target speed.
- **Intelligent Driver Model (IDM)**-style car following: each car reacts to the car
  ahead in its lane; lane distance + next-link check handles queues across intersections.
- Spawning respects capacity: if the district exit is jammed, trips queue (spillover
  visible as backed-up district streets — great feedback for the player).

### 6.4 Intersections (automatic control)

- Conflict-point based: compute the intersecting pairs of turning paths.
- **Junction slot safeguards (2026-12-25):** a crossing slot (inEdge→outEdge
  reservation) must never be held by a car that is not actually crossing, or it
  serializes its whole start arm and deadlocks the queue behind it. Rules in
  `traffic.js`: a slot is released when the holder stops before the box
  (immediately if far from the line or exit space was lost, after 3 s queued at
  the line), when it lands and its rear has not cleared the node within 4 s, and
  after 8 s if it is ever stopped *inside* the box (landing spot stolen by
  spillback — rare). A starvation guard gives a car that has stood at a stop
  line 6 s an 8 s priority window over conflicting grants (windowed, single
  holder per node), so an opposing platoon cannot freeze a side street — the
  pre-fix symptom was cars standing parked at junctions indefinitely.
- **Stop lines sit outside the box (2026-12-26):** the visual bug "car parked in
  the middle of an intersection" had three compounding causes, all fixed:
  1. The stop line was a fixed 3 m before the junction *center*, but the bare
     asphalt pad reaches ~5 m (road half-width) along each arm — stopped cars
     stood inside the pad. `buildGraph` now computes a per-edge `stopOff`:
     pad extent = max over crossing arms of `halfWidth / |sin θ|` (same
     geometry as the paint trim in citymesh.js) + 2 m margin, clamped to ⅓ of
     the arm. Park/shoulder positions (`parkCar`, `parkSpot`, `pullOut`) use
     the same bound so parked cars and waking residents never sit in the box.
  2. Cars blew through the line at full speed and hard-stopped past it (the
     stop-line gap clamps at 0.05 m, and IDM decel ≈ accel is too slow from
     10+ m/s). Non-granted city cars now follow a speed envelope near
     controlled nodes: never faster than `√(2·accel·distToStop) + 0.5`, so
     they can always stop at the line. Granted cars and highway traffic are
     exempt (committed to crossing / never yield).
  3. A granted car whose exit space vanished mid-approach used to be revoked
     (stranding it past the line, unable to reverse) — now it holds at the
     line keeping its slot, but only ≤2 s (`exitHoldT`): the hold oscillates
     with the draining exit queue, which resets v-based stall timers and used
     to pin the slot for 30 s+. Past the line a car is committed and keeps
     its slot; arrival parking and shoulder spots also respect `stopOff`.
  Verified with `test/debug-inbox-stop.mjs` (headless: stopped-in-box car
  seconds ≈ 0) and `test/debug-inbox-browser.mjs` (real game loop: stopped
  cars near junctions all stand ≥3 m outside the pad, at the stop line).
- Controller selection, automatic per local topology:
  - Low traffic × low traffic → uncontrolled (priority-to-right).
  - Arterial crosses anything → traffic lights with adaptive cycle timers.
  - 3+ arms of arterial roads or heavy left-turn demand → roundabout template.
  - **Shipped 2027-01-02 (M2):** lights at controlled junctions with an
    avenue arm and no highway arm (`js/core/intersections.js`); axes =
    near-collinear approach pairs, demand-driven gap-out + adaptive max
    green (10 + 6·demandMultiplier), all-red clearance between phases; the
    light gates the grant while all conflict/slot/exit-space machinery
    stays active. Highway junctions keep the prio rules; roundabouts
    remain a v2 template. Visuals in `js/render/signals.js`.
- No player placement in v1 (this keeps the interface simple); automatic selection can
  become "suggest then allow override" in v2.

### 6.5 Performance strategy

- Flat typed arrays for car state (SoA layout), one `update(dt)` pass.
- Spatial hash for neighbor lookups (car-ahead is per-lane, so mostly free).
- LOD: cars >X distance from camera skip mesh updates, use instanced meshes
  (`THREE.InstancedMesh`) — one draw call per vehicle body type.
- Fixed timestep sim (e.g. 10 Hz) decoupled from render; render interpolates.

---

## 7. Economy

- **Income:** each completed *inter-district* trip pays `base fare × vehicle factor × speed bonus`.
  - Only trips that cross a zone boundary earn money: district → different district, or via a highway portal. Intra-district ambient trips complete normally (they still count in trips/avg trip time) but pay nothing — otherwise a connected map earns income with zero player-built roads (the map ships pre-connected).
  - Implementation: `car.originDistrict` / `car.destDistrict` are zone names (portals count as their own zone), set by `demand.js` at every trip start; `onTrip` pays only when they differ.
  - Speed bonus: compare actual trip time vs. free-flow estimate for that route.
- **Costs:** building (per segment), upgrades (difference), demolition refund 30%.
- **Interest/loans:** none in v1 — keep the economy legible.
- HUD: budget, income/min graph (last 60s), trips completed, avg trip time, congestion index.

---

## 8. Objectives & Progression

Score-goal maps, star ratings (1–3 stars) per objective, e.g.:

- "Serve N successful commutes" 
- "Keep average housing→industrial commute under T minutes"
- "Keep congestion index below C during rush hour"
- "Connect all districts" (always the base objective)

Stars unlock the next map; a map select screen shows earned stars. No fail state —
a gridlocked map is just... a badly designed city, and the player rebuilds.

---

## 9. Tech Architecture

Static web page, **no build step**, plain JS ES modules, three.js from CDN.

```
roadgame/
├── index.html
├── css/
│   └── ui.css                 # HUD, menus (plain CSS, no framework)
├── js/
│   ├── main.js                # boot: renderer, scene, clock, game loop
│   ├── core/
│   │   ├── grid.js            # snapping, hybrid road rasterization
│   │   ├── roadgraph.js       # lane graph build, node/edge queries
│   │   ├── pathfinding.js     # A* + vehicle cost profiles
│   │   ├── traffic.js         # car fleet update (IDM, lanes, links)
│   │   ├── intersections.js   # conflict points, lights/roundabout logic
│   │   ├── economy.js         # budget, fares, stats
│   │   ├── demand.js          # trip generation per district clock
│   │   └── objectives.js      # goal tracking, stars
│   ├── render/
│   │   ├── citymesh.js        # roads, sidewalks, district zones (instanced)
│   │   ├── vehicles.js        # InstancedMesh car pools + LOD
│   │   └── camera.js          # orbit/pan/zoom controls
│   ├── ui/
│   │   ├── hud.js             # budget, stats, graphs
│   │   ├── buildtools.js      # road tool UX: hover, drag, preview, cost
│   │   └── inspector.js       # click road/car → stats panel
│   └── data/
│       ├── roads.js           # road type definitions (table above)
│       ├── vehicles.js        # vehicle stat definitions
│       └── maps/*.js          # map assets (JSON-ish modules)
├── art/                        # generated assets + registry (see art-pipeline.md)
│   ├── manifest.json           # asset registry: prompt, model, workflow, seed
│   ├── workflows/              # ComfyUI workflow exports (API format)
│   ├── raw/                    # untouched generator output
│   ├── textures/               # game-ready tileable textures
│   └── icons/                  # game-ready alpha icons
└── doc/
    ├── plan.md                # this file
    ├── art-pipeline.md        # local ComfyUI texture/icon generation pipeline
    └── (later: architecture.md, sim-model.md, map-format.md)
```

Key decisions:

- **Modules not classes-everywhere:** plain functions + data objects, per the project's
  style requirement. State lives in a few plain objects passed around explicitly.
- **Three.js via import map** (`esm` CDN build) so no bundler is needed.
- **Sim/render separation:** `traffic.js` knows nothing about three.js. Renders read
  car state arrays. This also enables a future headless mode for testing.
- **Determinism:** seeded RNG for demand spawns; same seed + same roads = same traffic
  (makes bug reports and tuning reproducible).
- **Input:** (updated 2026-12-25 for trackpad + touch) pointer-driven, one scheme for
  mouse, trackpad and touch:
  - Desktop mouse: left-drag builds (click-drag along snapped path) or click-click-click
    chains; wheel zoom (suspended while drawing/chaining — wheel bends the arc);
    right-drag orbit; middle-drag pan; Shift+left-drag pan (trackpad-friendly);
    right-click cancels; Esc/Backspace end/undo the chain.
  - Mac trackpad: two-finger scroll zooms; two-finger scroll while drawing/chaining
    bends the road (deltas scaled by pixel distance, `BEND_STEP` per 100 px, per-event
    clamp, so smooth scrolls bend gradually); Shift+drag pans (no middle button exists);
    pinch (ctrl+wheel) zooms via OrbitControls.
  - Touch: one finger orbits in Select mode, draws/taps-chains in build mode;
    pinch = zoom + pan always; a second finger is NEVER a build action and a gesture
    that ever had two fingers down never commits an anchor; while a one-finger drag
    draws, two-finger camera gestures are suppressed (`touches.TWO = null`) so the road
    tracks the drawing finger; zoom stays enabled on touch so pinch works mid-chain.
    HUD Undo/Done buttons (visible while a road tool is active) stand in for
    Backspace/Esc/right-click; hint text swaps per `matchMedia('(pointer: coarse)')`.
  - Keyboard: WASD / arrow keys pan the camera along the ground plane in the
    view direction; Q/E orbit around the target; R/F raise/lower the camera
    (polar angle, same min/max clamps as the mouse). Pan speed scales with the
    orbit distance so it stays usable at every zoom level. Implemented in
    `camera.js`, polled per frame via `update(dt)`.
  - OrbitControls mapping lives in `camera.js` (`mouseButtons` + `touches`,
    `setBuildMode` also flips `touches.ONE`); touch-vs-build arbitration lives in
    `buildtools.js`. Canvas CSS is `touch-action: none`; viewport meta blocks page zoom.
  - **Simulation speed** (2026-12-26): topbar ⏸ / ▶ / ⏩4× / ⏩8× buttons (HUD `#timectl`)
    and a Space shortcut toggle pause/play. `main.js` scales the fixed-step
    accumulator's input (`dt × timeScale`); the per-frame step cap and stall
    bail-out scale with it. Pausing freezes the sim but leaves rendering
    (camera, water, bubbles) alive; building while paused is allowed.
  - **Autosave + share link** (2026-12-26, `js/core/savegame.js`): the full
    session (segments with stable ids → identical lane-graph edge ids, so
    car routes survive; districts as cells + growth meters; economy; demand
    queue; the whole fleet with mid-crossing connectors re-derived via
    `getConn`) is saved to **localStorage every 10 s** and on tab hide/close,
    and restored on reload (`#s=…` state links take precedence; an explicit
    `?seed=N` forces a fresh layout for tests). The topbar **⧉ Share** button
    copies a URL whose hash carries the gzip-compressed state — open it to
    reproduce the exact city for bug reports. Writing local *files* would
    need the File System Access API + a permission prompt (Chromium-only);
    export/import buttons can come later.

### Data flow per frame

```
input → buildtools (commit segment) → grid → roadgraph rebuild (dirty region only)
demand (10 Hz) → spawn queue → traffic (10 Hz fixed step)
traffic → economy (trip completions) → objectives → hud
traffic state → citymesh/vehicles (interpolated every frame)
```

---

## 10. Visual Direction

- Low-poly minimalist: flat colors, soft shadows, optional detail textures
  (baked, from the local ComfyUI pipeline — see [art-pipeline.md](art-pipeline.md)).
  Textures multiply over district colors so the flat, readable look stays intact;
  the game never depends on ComfyUI at runtime.
- Districts readable by color at a glance (housing = warm yellow, industrial = slate,
  commercial = teal, shopping = magenta/purple).
- Cars = tiny boxes with windshield accent; type readable by silhouette/length.
- Light fog + slight color shift for time-of-day (the in-game clock affects sun angle).
- Contact shading via a screen-space ambient-occlusion postpass (N8AO + SMAA in
  `main.js`, decisions in [art-pipeline.md](art-pipeline.md)) — chose the postpass
  over baked vertex AO so the z-fighting doctrine (§road dressing rev.3) and the
  instanced-pool architecture stay untouched.

---

## 11. Milestones

### M0 — Playable skeleton
- [ ] index.html + three.js scene, camera controls, grid ground
- [ ] Load a test map with 2 districts + locked roads
- [ ] Build tool: draw/upgrade/demolish snapped segments with cost preview

### M1 — Roads are real
- [ ] Lane graph construction from player + district roads
- [ ] Pathfinding with vehicle cost profiles
- [ ] IDM car following, spawn at district anchors

### M1.5 — Live with the prototype (done)
- [x] Grid-align all map data: testmap v3 on the 10 m lattice + Node assertion
  (`test/smoke.mjs` #4) that map vertices/anchors stay grid-aligned
- [x] Curved road segments (wheel-bend while dragging), `arcPoints`/`validatePath`/
  `commitPath`, crossing splits + locked-road rejection, `test/curve.test.mjs`
- [x] Pre-placed long interstate running off the map at both ends, portals as
  the only car source; NO district connections (player builds all access)
- [x] Persistent residents: districts seeded at boot, parked cars re-roll trips
  from the district demand matrix, portal trips despawn on arrival
- [x] Speech bubbles: destination bubble above visible waiting cars, frustration
  bubble for cars crawling in traffic; per-car cooldown + global cap (26)
- [x] Play-test pass: browser test extended (curve commit via real wheel events,
  bubble visibility), all suites green

### M2 — The city lives
- [x] Growth: growing districts per [growth.md](growth.md) — G1 (lattice +
      registry + type demand), G2 (growth engine, one-block map) and
      G3 (budding) done; **G4 (feedback/balance) deferred until after the
      feature milestones below** — the balance pass tunes the finished
      feature set, not a moving target
- [x] Demand generation + in-game clock + rush hour curve (done 2027-01-02)
      `js/core/daycycle.js` (pure, Node-tested): 1 game day = 480 sim-s
      (8 min at 1×, 1 min at 8×), a fresh game starts 07:00 (CLOCK_OFFSET),
      the clock derives from fleet.simT — the savegame's top-level `simT` —
      so saves/restores need no format change. `demandMultiplier(simT)` is a
      smooth circular-bump curve over the 24 h ring: morning rush ≈1.8× at
      08:00, evening ≈1.7× at 17:30, night trough ≈0.3× at 03:30, midday 1×.
      Wiring: demand.js scales the portal spawn cadence by it (`r.t -=
      dt*mult`) and divides resident rest times by it (`scaledRest`, incl.
      traffic.js parkCar); the topbar clock chip (glyph ☀/☾ + HH:MM +
      Day N) mirrors fleet.simT via hud.update. Deterministic f(simT),
      tested in `test/daycycle.test.mjs` (curve shape/continuity/periodicity
      + a deterministic `Math.random`-stubbed integration: portal spawn
      attempts per game-hour run 35/20/6 for rush/midday/night). The E2E
      asserts the chip mirrors the live sim clock and advances at 8×.
      **Graphics follow the cycle** (done 2027-01-02, `js/render/daynight.js`):
      the sun (moon at night) visibly rides a 62°-apex arc across the sky —
      east at dawn, south at noon, west at dusk — via the sky shader's
      uSunDir/uSunColor uniforms (the moon is the same disc with a pale
      tint). The dome palette, fog color and scene lights follow keyframed
      sky colors (night blues → pre-dawn violet → sunrise amber → noon →
      sunset red → dusk), the hemisphere light dims/cools at night and the
      directional light warms at low sun; the light's position keeps a
      minimum elevation so dawn shadows stay usable while the visible disc
      kisses the horizon. A **day progress bar** in the clock chip shows the
      full 24 h with colored bands (navy night, amber morning-rush peak,
      midday blue, red evening-rush peak) and a white cursor at the current
      time — the rush hours read at a glance. Pure helpers (`sunArc`,
      `skyPalette`, `lightState`, `sunTint`) are Node-tested
      (`test/daynight.test.mjs`); the E2E checks the bar cursor and the
      light position move with the clock.
- [x] Intersections: priority rules → adaptive lights (done 2027-01-02)
      `js/core/intersections.js` (pure, Node-tested) implements §6.4's
      "arterial crosses anything → traffic lights with adaptive cycle
      timers": a controlled junction qualifies when it has an avenue arm and
      no highway arm (street×street stays on conflict-grant rules; highway
      junctions keep the never-yield prio so ramp merges and the interstate
      are untouched). The junction's approach arms group into near-collinear
      AXES (opposing directions share a green); the controller rotates green
      windows between axes with an all-red clearance between phases, and the
      timing is demand-adaptive: per-axis queues (cars within 50 m of the
      stop line, read from the live lane buckets on a 0.25 s pass) drive
      gap-out (green axis empty ≥1.5 s while another axis waits) and
      demanded-axis selection, the green window caps at an adaptive max
      (10 + 6·demandMultiplier — rush hour stretches cycles). The light
      gates the GRANT only: green arms claim slots exactly as before
      (permissive lefts still conflict-check), exitSpaceOk stays mandatory,
      all slot-safeguard releases keep running, committed crossers ride
      through phase changes, and the starvation guard stands down on
      lighted nodes (the cycle is the fairness mechanism). State lives on
      the graph node, re-derived on every rebuild. Visuals:
      `js/render/signals.js` — a mast + single-aspect head per approach arm
      at the stop-line's right corner, emissive color tracking the live
      phase (green/amber-in-clearance/red), rebuilt with the road network.
      Tests: `test/intersections.test.mjs` (eligibility incl. highway-arm
      refusal, axis grouping, the full phase machine, a two-platoon
      full-sim no-freeze run); the E2E builds an avenue×street junction via
      commitPath and asserts signal heads appear and their aspects change
      with the phases. Visual reference: `test/shots/u-signals-day.png`.
- [x] Economy payouts, HUD stats

### Fuel & Service (planned — see [fuel.md](fuel.md))
- [ ] Per-car fuel, Fuel & Charge stations, low-fuel reroute, towing + Service Depot
      (F1–F5 in fuel.md; starts after G3)

### Settings & Audio (planned — see [settings.md](settings.md))
- [x] ⚙ Properties dialog: graphics presets/toggles + audio volumes, settings
      store (S1–S3 in settings.md — **done 2026-12-31**, incl. music via the
      ComfyUI ACE-Step pipeline and the DJ track switcher; see
      [settings.md](settings.md) + [music.md](music.md))

### M3 — Game
- [ ] Objectives, stars, map select
- [ ] 3 real maps, vehicle type mix per district
- [ ] Upgrade flow, polish pass on readability
  (highway + ramps moved forward to M1.5)

### M4 — Feel
- [ ] Car-follow camera, inspector panels, income graph
- [ ] Performance pass (600+ cars), time-of-day lighting
- [ ] Art pass (optional): first texture/icon batch via [art-pipeline.md](art-pipeline.md)

### M5 — Graphics quality overhaul (planned — owner idea 2026-12-28)
Raise the visual floor across the board. **Every effect individually
toggleable** in the ⚙ dialog (settings.md S1 knobs + presets — off means
zero rendering cost, toggles live-apply). The engine already owns texture
generation and the composer, so most of this is renderer/material work:

- [x] **Noise-based textures** — procedural (value/simplex) noise albedo for
      terrain, asphalt, roofs, facades; no external asset dependency —
      **landed as its own feature chain: [noisetex.md](noisetex.md)** (seed
      recipes + tonemaps, replaces the ComfyUI PNG pipeline entirely)
- [x] **Bump maps** — normal/height maps on the textured surfaces above
      *(done via noisetex.md P4 — every recipe ships a normal map; ⚙ toggle,
      off = zero cost)*
- [x] **Tone mapping** — ACES-style tone mapping + exposure control *(P4: renderer.toneMapping read by the composer's OutputPass, ⚙ opt-in toggle, default off — exposure slider can follow)*
- [ ] **Specular highlights** — roughness/metalness on roads, water, roofs (sun glint on asphalt, station glass, car paint)
- [ ] **Volumetric fog** — distance + height fog in the composer
- [ ] **Volumetric clouds** — drifting cloud layer; may double as the fix
      for the known-issue ugly mountain cones (shadow the skyline)

### M6 — Building inspector (done 2026-12-31)
Select the buildings inside districts: ground-plane ray pick with the
car-first grab rule, footprint rectangle selection mark, panel reusing the car
inspector shell. Flavor stats — residents/jobs, floors, built-year, name —
derive deterministically from the building's placement seed (`js/core/
buildingStats.js`, `test/buildingStats.test.mjs`); growth rebuilds keep every
building's identity. Implementation record: [inspector.md](inspector.md) I5.
Deferred from the tester feedback: building "areas of effect" (needs an
influence-radius design) — tracked as I5 v2.

### M7 — GUI rework (planned — owner idea 2026-12-29 · scope draft, confirm with owner)
Rework the tool/HUD layer as one coherent pass instead of piecemeal
additions — the toolbar grew tool-by-tool (roads, station, depot,
bulldoze) and the interaction grammar is inconsistent (curve is a wheel
modifier, not a tool; known issue #9). Full design and phased implementation
plan (with Cities: Skylines research notes): **[ui-overhaul.md](ui-overhaul.md)**.
Candidate scope:

- [x] **Explicit tool modes** — straight / curve / dirt as separate
      buttons (curve stops being a wheel-bend modifier on the straight
      tool); one active tool at a time with a shared cancel/undo grammar
      *(done 2026-12-29: ⌒ Curve road builds the street type as an arc;
      only the curve tool bends, straight tools keep wheel = camera
      zoom)*
- [ ] **Tool palette grouping** — roads (street/dirt/avenue/highway/curve/
      one-way), lots (station/depot), actions (select/bulldoze) in visually
      distinct groups; touch layout keeps the single bottom row
- [ ] **Road-type picker extension points** — the palette work above is
      the landing spot for lane variants (2-lane one-ways extend the
      one-way mechanism that shipped 2026-12-29)
- [ ] **Feedback consistency** — every tool surfaces its cost + validity
      the same way the road cost chip does today (buildtools setCost
      path generalized)
- [ ] **Hint line rework** — the bottom hint is a wall of text; split
      per-tool contextual hints

Anything broader than the tool layer (panels, topbar) needs owner input
before planning. G4's hover tooltip (`js/ui/zoneTip.js`) already follows
the new pattern: derived state + a self-contained DOM chip.

---

## 12. Explicitly Out of Scope (v1)

- Player-placed traffic lights/roundabouts (auto only)
- Pedestrians, bikes, buses, parking
- Terrain editing, water, bridges/tunnels
- Save games (session-only persistence via URL hash, maybe)
- Multiplayer, mod support

---

## 13. Open Questions (to resolve during prototyping)

1. Grid cell size vs. block feel — 8 m? 10 m? affects everything downstream.
2. How visible should "locked" district roads be vs. player roads (color? texture?)
3. Do cars despawn if their trip becomes impossible (demolished connection), and how
   is that communicated to the player?
4. ~~Curved roads: single circular arc per segment enough?~~ **Resolved (M1.5):** yes —
   one circular arc per segment is enough for now (clamped to ±0.45·chord); revisit
   spline chains if real map design ever needs sweeping bends.
5. ~~Highway ramp junctions: special node type?~~ **Partially resolved (M1.5):** plain
   controlled nodes with highway-priority movements work well enough; a dedicated
   merge/weave model can wait until real congestion shows up on ramps.
6. Rush-hour multiplier tuning — how brutal should peak load be?
7. Roundabout: build as a special node type or as an auto-generated loop of lanes?
