# Car Inspector — selection, route overlay, identity plate

> Click any car and get to know it: a made-up licence plate, its type, its fuel,
> where it's going and exactly how it plans to get there — the remaining route
> drawn on the road. A Follow toggle hands the camera to the car for its whole
> journey. The map stops being anonymous traffic; every car is a character.

Status: **I1 + I2 + I3 done 2026-12-27; I4 pending (lands with fuel.md F1–F3)** ·
Created 2026-12-27. Decisions below were
confirmed with the project owner; revisit only if play-testing disagrees.
Pairs with the fuel feature [fuel.md](fuel.md): the fuel bar and the
refueling/stranded/tow states come from that milestone chain (I4 below).

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| Route overlay | **Remaining route only** — drawn from the car's current position to its destination (exactly what it will still drive) |
| Camera follow | **Include a Follow toggle** in the panel — re-aims the orbit camera at the car every frame; any manual pan/orbit cancels it |
| Panel scope | **One car, rich panel** — plate, type, fuel, origin→destination, speed, trip state, tow status; road hover-stats stay out of v1 (already sketched in plan.md §2, later extension) |

## 2. What exists to build on

- **No inspector code yet** — `js/ui/inspector.js` is only a placeholder in the
  plan's tree; `select` is currently just the non-building camera mode.
- **Lane geometry is ready**: graph edges carry per-lane point paths
  (`roadgraph.js` buildGraph L418, `offsetPath(base, laneOffset(...))`), and
  `car.route` is a plain `edgeId` array with `car.edgeIdx` — the overlay is a
  geometry walk, no sim changes.
- **Picking**: the fleet renders through ~9 InstancedMesh pools
  (`render/vehicles.js`), so instance→car mapping is indirect. With ≤ ~350
  active cars (+ waiting), **CPU screen-space picking** is the cheap, robust
  choice: project every car's `{x, z}` to screen on click, take the nearest
  within a ~24 px radius. No raycast/instanceId plumbing needed.
- **Car identity is already stable**: `savegame.js` preserves `car.id` across
  reloads and share links, so a plate **derived from `car.id`** never changes
  under a car — no new saved state.
- **Label sprite tech** (`citymesh.js makeDistrictLabel` / `bubbles.js`) for the
  selected-car marker; DOM + `css/ui.css` for the panel (same pattern as HUD).

## 3. The panel (`js/ui/inspector.js`, new)

Opened on click in select mode (also works on waiting demand cars and parked
residents — they're people too). Deselect by clicking empty ground, the × button,
or starting a build.

```
┌─────────────────────────────┐
│ RG 4821 ·KE              ✕  │   ← plate (derived), Follow [⟳] toggle
│ Electric car                │   ← VEHICLE_TYPES.name (+ a type chip)
│ Fuel ▓▓▓▓▓▓░░░░ 63 %        │   ← fuel bar (I4; "—" before fuel F1 ships)
│ Driving · 41 / 50 km/h      │   ← state + speed vs the edge's limit
│ Housing North → Industrial  │   ← originDistrict → destDistrict
│ Trip 1:24 · free-flow 1:05  │   ← actual vs spawnT free-flow estimate
│ on Elm St (player street)   │   ← current road type/name if available
└─────────────────────────────┘
```

- State lines cover the fuel/towing lifecycle: `Driving / Parked / Waiting to
  enter / Low fuel → rerouting / Refueling at Fuel & Charge 2 / Stranded —
  waiting for tow / On tow truck → Fuel & Charge 2`. Before fuel.md ships only
  the first three exist; the panel degrades gracefully.
- Updates at ~10 Hz (same cadence as the HUD tick), DOM-only — no render churn.
- Pure data projection: the panel reads the car object; the car gains **no**
  inspector-specific fields except none at all — everything is derived
  (`plateFor(car.id)`, speed = `car.v`, trip time = `fleet.simT − car.spawnT`).

## 4. Licence plate

- **Derived, not stored**: `plateFor(car.id, mapSeed)` — pure function in
  `js/data/vehicles.js` (Node-testable), e.g. `RG·<4 digits> <2 letters>` with
  letters biased to the vehicle type's "home district" flavor if cheap, else
  plain deterministic hash. Same id ⇒ same plate, forever, across reloads and
  share links — and zero savegame work.
- Format tuned to stay readable at panel size (~10 chars max). The plate also
  appears in the **selected-car marker** (small label sprite above the car,
  reusing the label-canvas tech) so you can confirm you're following the right
  car in a crowd.

## 5. Route overlay (`js/render/routemesh.js`, new)

- One `THREE.Line`-style (or thin ribbon) geometry rebuilt from the **remaining**
  route: `car.route.slice(car.edgeIdx)` edges walked as `edge.pts` (already lane-
  offset lane geometry), starting at the car's current `{x, z}` pose.
- Rides the road surface at the **constant lift** the z-fighting doctrine
  prescribes for paint (+0.08 m, untextured solid color) — never per-segment
  lifts or depth tricks. Bright accent color (e.g. cyan) that doesn't collide
  with district/paint hues.
- Rebuild triggers (one car, cheap): route mutated by
  `reconsiderRoutes`/repair (compare route length + id checksum), edge change
  (trim head), or selection change. A small **destination pin** (flag/pole
  sprite) marks `destNode`.
- Waiting/stranded cars: no route → no line; the panel explains why
  (unroutable destination bubble icon already shows why demand can't route).

## 6. Follow toggle

- Panel button sets a follow target; each frame `main.js` recenters the orbit
  camera target on the car's `{x, z}` (optionally lerped) — `camera.js` gains a
  `setFollow(getter)` / `clearFollow()` around its existing OrbitControls wiring.
- **Any manual pan/orbit/zoom-drag cancels follow** (pointer-down on canvas
  while following, except the panel's own toggles). Esc exits follow but keeps
  the selection. Despawned cars (portal exit / towed off-map) drop the follow
  and keep the panel closed.
- While following, the selected-car ring marker keeps the car findable.

## 7. Integration notes

- **Picking lives in `inspector.js`** (`pickCar(fleet, dem, camera, ndc)`), wired
  from `buildtools`' select-mode click path (it already owns pointer
  arbitration — add a "select-mode click" branch, not a new tool).
- **Highlight marker**: flat ring/disc mesh under the car, moved each frame from
  the car pose (`render side only`; a `rings` pool of 1–2 suffices: selected +
  maybe followed are the same car in v1).
- **Towed cars** (fuel.md F3): a hitched car is a despawned snapshot — the panel
  of the *truck* shows "Towing RG 4821 → …", and the towed car's plate is
  resolvable from `truck.service.cargo`; clicking the truck opens that view.
- **RepairFleet/route churn**: the overlay rebuilds from live `car.route`, so
  player edits and growth re-routes update automatically; no hooks needed.
- Performance: one geometry rebuild ≤ ~1 per frame worst case, ~20 pts per
  edge × ~30 edges max — negligible. Panel is one DOM update per 100 ms.

## 8. Milestones

### I1 — Selection + panel + plate *(done 2026-12-27)*
- [x] `plateFor(id, seed)` in `js/data/vehicles.js` + `test/inspector.test.mjs`
      (format `RG 4821·KE`, determinism, ~distinctness over 3 000 ids, id
      round-trip stability)
- [x] CPU screen-space picking (`inspector.js pickAt`): grab sphere ≈ 3.2 m
      around each car converted to pixels at its depth (clamped 10–60 px) —
      zoom-independent; picks moving, parked and waiting (portal-queue) cars.
      **Picking lives in Select mode** (buildtools' `onSelectClick` hook);
      road tools keep their chain-click behavior.
- [x] Selection ring marker (flat ring riding the road crest) + panel DOM
      (`#inspector`, right side) with plate / type+color swatch / state+speed
      vs edge limit / fuel placeholder ('—' until fuel.md F1) /
      origin→destination / trip time vs free-flow, refreshed at 10 Hz
- [x] Browser E2E §11: real mouse click on a driving car (tool switched to
      Select first — the game boots with the street tool) opens the panel
      with the correct plate/type/state, overlay in the scene, Follow works,
      close clears selection + follow

### I2 — Route overlay *(done 2026-12-27)*
- [x] `js/render/routepath.js` (pure, Node-testable): walk of the REMAINING
      route — from the car's own arc position on its current lane, through
      each remaining edge's lane geometry, to the destination node; y from an
      injected sampler
- [x] `js/render/routemesh.js`: thin ribbon (+ destination pin flag) riding
      the road surface via `roadSurfaceY` at a CONSTANT +0.45 lift above it —
      above the paint layer, untextured, no depth tricks (z-fighting doctrine)
- [x] Rebuild at 4 Hz while the car drives (route re-routes and edge advances
      show within a quarter second); hidden when parked/waiting; kept through
      junction-crossing ('conn') frames. Node test covers the walk (start on
      the car's lane, ends at the destination node, unknown edge ⇒ null)
- [ ] Hover/road-stats are NOT in scope (later extension of the same panel)

### I3 — Follow toggle *(done 2026-12-27)*
- [x] `camera.js` follow mode: `setFollow(getter, onEnd)` glides the orbit
      target onto the car each frame (orbit angle + zoom preserved); any
      manual camera gesture (OrbitControls 'start', WASD/QERF keys) cancels it
      and notifies the panel button; a despawned car drops follow
- [x] Esc exits follow but keeps the selection (inspector keydown; buildtools'
      chain-Esc is unaffected)
- [x] Browser E2E: follow glides the orbit target onto the car (< 12 m), and
      the close button clears selection + follow

### I4 — Fuel & service states (lands with fuel.md F1–F3)
- [ ] Fuel bar; Low fuel → rerouting / Refueling at … / Stranded / Tow states
- [ ] Truck panel shows "Towing <plate> → <station|portal>"

### I5 — Building inspector (owner idea 2026-12-28, plan.md M6 — **done 2026-12-31**)
- [x] Pick on district buildings — cars first (existing nearest-in-24px rule),
      buildings only when no car is in grab radius; the click ray is marched
      onto the (flattened) district ground and the hit tested against the
      rotated footprint (`pickBuilding` in inspector.js)
- [x] Panel (reuses the car panel shell): icon + derived name (e.g. "🏠 Hazel
      Homestead"), kind · district, **residents** (housing) / jobs (commercial
      + industrial), floors · built-year · m² — flavor stats from
      `js/core/buildingStats.js`, derived deterministically from the building's
      placement seed (survives G2 rebuilds; Node-tested in
      `test/buildingStats.test.mjs`)
- [x] Selection feedback: footprint-sized rectangle mark (translucent fill +
      accent outline, rotated to the building) — the car ring is the wrong
      shape. Buildings are excluded from the per-frame ring tick (no live sim
      state to follow).
- Layout entries (`buildingLayout.js`) now carry `kind, districtName, seed,
  w, l, h, rot` alongside the geometry; `spots` (the obstacle registry) rides
  the same fields — build validation ignores the extras.

## 9. Risks / open questions

1. **Pick radius vs click-to-deselect**: with dense traffic the nearest-in-24px
   rule may grab the wrong car at low zoom — tune radius by zoom level.
2. **Route line vs paint markings** share the ribbon plane — must stay on the
   untextured constant-lift doctrine or it will shimmer (test at grazing angle).
3. **Panel churn while following** (state changes fast at 8× speed) — keep the
   10 Hz cap; don't update DOM per frame.
4. **Waiting-car picking** overlaps bubbles visually (bubble is the click target
   today for nothing) — make sure bubble sprites don't block pointer events
   (they're scene sprites, so they don't — but verify the pick ignores them).
5. Plate flavor: keep it deterministic and short; avoid looking like a real
   jurisdiction's plate format.
