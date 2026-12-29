# Fuel & Towing — feature plan

> Cars carry fuel. Gas goes up, EVs charge at the same dual "Fuel & Charge" station.
> A car that runs dry strands on the roadside until a tow truck moves it — to a
> station if one exists, otherwise off the map via the highway. Stations cost
> budget and earn refuel fees; a Service Depot (unlocked by the first station)
> earns a flat fee per tow. The player stops being only a traffic engineer —
> they also run the roadside service business.

Status: **F1–F3.5 done 2026-12-28, F4 (Service Depot) done 2026-12-29, F5 open** · Created 2026-12-27. Decisions below were
confirmed with the project owner; revisit only if play-testing disagrees.
Repo survey that grounded the integration notes: plan.md §M-records +
`js/core` sources (traffic.js / demand.js / economy.js / roadgraph.js /
savegame.js / buildtools.js).

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| One or two station buildings? | **One dual building** — "Fuel & Charge" station serves gas cars AND EVs |
| What happens when a car runs dry? | It **stops in place, then pulls over to the roadside shoulder like a parked car** (never blocks the lane) and shows a broken-car bubble until towed |
| How do drivers refuel? | **Low-fuel reroute**: below the threshold a driving car re-routes to the nearest reachable station; if none exists it keeps driving until dry → stranded |
| Tow income | **Depot tows earn a flat fee per completed tow**; highway-spawned fallback tows earn the player nothing (municipal service) |
| Station income | Refuel/charge fees belong to the player who built the station, regardless of who towed the car there |
| Building availability | Fuel & Charge station placeable from the start; **Service Depot unlocks after the first station is placed** |
| Map with NO stations at all | **F1 fail-safe**: stranded cars trickle-charge back to full over ~4 sim-minutes and resume their trip — the game must not accumulate dead cars before the service economy exists. **Revised (2026-12-28, owner request): with a station on the map** the trickle only charges a *limp margin* (`FUEL_LIMP = 0.15`, traffic.js) — just enough to reach a pump; the car wakes early and the service tick reroutes it to the station. The full fail-safe stays only for stationless maps; `hooks.fuelRegen === false` is reserved for cars with a tow en route (F3) |

## 2. The loop

```
car drives ──► fuel drains (distance-based) ──► fuel < 25%?
                                                  │
                              station exists &    ▼ yes
                              reachable ──► reroute to nearest station
                                  │              park at a pump slot, pay fee,
                                  │ no           refuel (8–16 s), resume trip
                                  ▼
                          keep driving ──► fuel = 0 ──► pull over, broken bubble
                                                             │
                                        depot truck OR highway fallback tow
                                              │                    │
                                        tow to station       tow to nearest portal
                                        → refuel → resume    → both despawn
                                        → depot flat fee     → no fee
```

Player economics: build cost is the sink; refuel fees + tow fees are the income.
Stranding is also an implicit cost — the car's trip never completes, so its fare
is lost, and the tow traffic adds wear to the network.

## 3. Fuel model

- Every driving car carries `car.fuel` ∈ [0, 1], drained where `s` advances in
  `traffic.js`: `fuel -= ds / range` (parked/stranded cars don't drain).
- `range` (meters of driving on a full tank) is a new field on `VEHICLE_TYPES`
  (starting values, tune in F5):

  | type | range | notes |
  |---|---|---|
  | cityCar | 2400 | |
  | wagon | 2400 | |
  | ev | 1900 | drains ~15% slower (efficiency), charges ~2× slower at the station |
  | van | 2800 | |
  | boxTruck | 3200 | refuel fee higher |
  | heavyTruck | 3200 | highest fee, biggest disruption when stranded |

  Map trips are ~0.3–1.4 km, so a full tank ≈ 1–2 trips: refuel stops are a
  regular, visible part of traffic, not a rare event.
- **Low-fuel check** (every ~1 s in the service tick over driving cars):
  `fuel < 0.25` and no `car.fuelStop` → pick the nearest station by route cost
  whose anchor is reachable; insert the stop (§5). Unreachable/none → keep
  driving; re-check periodically in case the player builds/connects a station
  before the tank runs dry.
- Fuel empties mid-drive → **stranded** (§4). Low-fuel rerouting reuses the
  manual route-splice precedent of `repairFleet` (traffic.js L773–798): replace
  the remaining route with `findRoute(car edge → station anchor)`, remember the
  original `destNode`, restore the onward route after refueling.

## 4. Stranded cars

- Mode `'stranded'`: the car walks the last meters to the **shoulder of its
  current edge** using the `parkCar` offset geometry (`laneOffset + 1.6`,
  outside the stop-line bound `stopOff`), and stays there indefinitely — no
  `parkUntil`. If no shoulder space is free it keeps creeping in lane until one
  frees up (rare; acceptable).
- **F1 fail-safe (no stations yet)**: the traffic step trickle-charges
  stranded cars `+dt / 240 s` of sim time; at full tank the car re-enters its
  lane at its own arc position (mirroring `pullOut`, but keeping the mid-trip
  zone fields) and continues the stored route tail. **Revised 2026-12-28
  (owner request): once a station exists on the map, main.js passes
  `fuelRegen: 'limp'`** — the trickle only charges up to `FUEL_LIMP = 0.15`
  (traffic.js, ~290–360 m of range), then wakes the car; the service tick
  reroutes it to the station and it limps there (if the trip is longer than
  the margin, it strands again and limp-charges again — slow progress toward
  the pump, never a free refill). The full fail-safe remains the default only
  while NO station exists; `fuelRegen === false` is reserved for F3 (a tow en
  route). The bubble stays on the whole time.
- Bubble kind `'broken'` (new canvas icon, wrench/gas-can) while stranded;
  `'fuel'` (pump icon) while rerouting on low fuel. Same `car.bubble =
  { kind, until }` mechanism as frustration bubbles.
- The car is skipped by `parkedPhase` trip re-rolling while stranded or
  refueling (`car.fuelStop` / mode checks in `demand.js`).
- Stranded cars are removed only by a tow (§6): to a station (refuel → resume
  original trip) or, when no station exists at all, to the nearest portal
  (trip ends, no fare, car + truck despawn).

## 5. Fuel & Charge station (player building)

- **Placement tool** — a new buildtools mode (tool `fuelStation` in the HUD
  toolbar; add to the `cam.setBuildMode` predicate alongside road tools).
  Click → validate → `charge(econ, COST)` → register + render. **Placement
  snaps to the 10 m lattice** (`gridSnap` in buildtools.js, 2026-12-28 owner
  request — lots sit on the grid, no free placement). Validation
  follows `validateAll`'s pattern: buildable land (`isWater`, slope, outside
  the highway corridor), not on a road, not overlapping building obstacles
  (`buildings.spots` rect test), **within ~14 m of a road centerline** (the
  station must have street frontage), flat-ish ground (or inside a flat zone).
- **Routability without new lane graph** — on placement, the station
  registers itself like a district: split the adjacent segment at the driveway
  point and register an anchor group `Fuel & Charge <n>` via the existing
  `ensureAnchors` mechanism (`net.anchors`). Cars route to that node and refuel
  at the adjacent shoulder — no driveway lane graph, no off-road driving.
  *Verify* that the mid-street split node behaves as a pass-through
  continuation in junction control (no crossing arms → no stop line).
- **Refueling**: the station owns N = 3 slot poses near its anchor — two pump
  slots beside the islands ON the lot (local x = ±5.2, nose toward the shop)
  plus a center-aisle waiting spot (**revised 2026-12-28**: the open
  forecourt is the stage — cars leave the lane, drive into the lot along a
  short tweened driveway path, and visibly park at a pump). An arriving car
  takes a free slot and switches to mode `'refuel'` (`car.lot` holds the
  path/slot/phase, owned by the service tick); the slot timer starts when it
  reaches the pump. After the slot time (gas ~8 s, EV ~16 s) the car pays the
  fee, fuel = 1, backs out along the same path, and re-routes to its original
  destination via `pullOut`-style `resumeRoute` + fresh route tail.
- **Fees** (starting values, tune in F5): car/wagon $10, van $14, boxTruck $18,
  heavyTruck $24, EV $6. Counted into new `econ` counters (`fuelEarned`,
  `towEarned`) + `econ.events` entries so the income graph can split sources later.
- Rendered as a new pure-JS factory in `houses.js` (`createGasStation(seed)`:
  canopy, pump islands, shop box, price sign) — per the header contract there,
  the renderer needs no changes. A small label sprite ("⛽ Fuel & Charge",
  `makeDistrictLabel` tech) marks it on the map. A short cosmetic driveway
  patch connects the lot to the road; the pump slots are drawn on the lot side
  of the shoulder.

## 6. Towing & the Service Depot

- **Tow truck vehicle** — new `VEHICLE_TYPES.towTruck` (truck chassis +
  flatbed; no fare, ignores fuel) + a `cars.js` factory (flatbed, light bar,
  amber beacons). It drives the normal lane graph with A* routes like any car.
- **Service cars live in the main fleet** with `car.service =
  { role: 'tow', state, targetCarId, cargo }`; arrival dispatch in
  `trafficStep` Phase A splits three ways:
  `car.service → hooks.onServiceArrive` / `car.fuelStop → hooks.onFuelArrive` /
  else the existing `hooks.onArrive` (fare + park). This keeps service logic
  out of the IDM/junction code entirely.
- **Hitching** = the stranded car object despawns and its snapshot rides in
  `truck.service.cargo`; `vehicles.js` renders it as extra instances at the
  truck's pose + flatbed offset (per the survey: just additional slot writes).
  **Dropping** at a station = re-spawn the car at the station anchor shoulder
  with `fuel = 0` → normal refuel flow → original trip resumes. Dropping at a
  portal = despawn cargo (leave-town flow, no fare). The truck despawns at the
  drop and the depot respawns a fresh idle truck.
- **Service Depot (player building, unlocked)** — same placement tool family,
  cost ~$2000, spawns 1 tow truck that idles at the depot's shoulder spot.
  `serviceTick` dispatches nearest-first to stranded cars; one contract at a
  time, queue otherwise. Completed depot tow pays the flat fee ($25 start).
  *(F4 implementation, 2026-12-29: the idle truck is virtual — the garage
  holds `ready = 1`; `dispatchTow` spawns the truck at the depot's driveway
  anchor (depots first, portal fallback second), decrements `ready`, and a
  completed drop restores it and pays the fee. Depot drops are never tow
  destinations (no pumps); the unlock flag `service.depotUnlocked` is set by
  the first fuel station and persists through bulldozes + savegames.)*
- **Highway fallback** (no depot on the map): when a car strands, the highway
  "municipal tow" spawns at the nearest portal anchor, does the same
  hitch/drop flow (to the nearest station, or to the nearest portal if none),
  and earns nothing. This keeps the sim from accumulating broken cars before
  the player builds the service economy — and it's the visible pressure that
  sells the Depot ("your tows are leaving money on the table").

## 7. New module `js/core/service.js` (pure JS, Node-testable)

```
createService(rng) → { stations: [], trucks, contracts, ... }
placeStation(state, kind, x, z, cost)      // kind: 'fuel' | 'depot'
removeStation(state, id)                   // bulldoze + 30% refund, re-route queue
nearestStation(state, graph, fromEdge, fuelType)
serviceTick(state, fleet, graph, net, econ, dt, hooks)   // every ~1 s:
    - low-fuel scan + reroute insertion
    - refuel slot timers, fees, resume routing
    - stranded escalation → tow dispatch (depot truck or highway fallback)
    - depot truck spawn/idle management
```

- `traffic.js` only gains: the fuel drain at `s` advancement, the strand
  transition (shoulder + bubble), and the three-way arrival hook split. It does
  **not** import service.js — main.js passes the hooks.
- `demand.js`: `parkedPhase` skips cars with `fuelStop` / mode `'stranded'`.
- `economy.js`: new counters + a generic `earn(econ, amt, kind)` alongside
  `charge/refund` (refuel and tow income must not be confused with trip fares).

## 8. Integration risks to verify early

1. **Mid-street anchor split nodes** (station driveways) must stay
   pass-through — no phantom stop lines mid-block (junction control reads
   arms at nodes; a 2-way continuation node has none, but verify).
2. **Shoulder congestion**: pump slots and the stranded-shoulder pool share
   road edges with resident parking — slot poses must respect `stopOff` and
   not collide with `parkSpot` residents (offset from the anchor instead).
3. **Network edits**: growth streets / demolitions under a station driveway →
   re-run the station anchor registration after `repairFleet` (same path as
   `ensureAnchors` on rebuild); stranded/refueling cars on a vanished edge
   follow the existing parkCar drop rules.
4. **Balance**: stations sit near busy roads, so refuel queues could add
   junction load on main streets; fees/costs need the F5 tuning pass against
   the growth economy (free auto-streets + growing demand).
5. **Unreachable stranding** (cut-off district, no connected station): the car
   waits and the tow can't reach it → single toast, then silence; retry when
   the network heals (no despawn timer — no fail state in this game).

## 9. Readability (the sim explains itself)

- Selected-car panel (see [inspector.md](inspector.md) I4) shows the fuel bar
  and the refueling/stranded/tow states for one car; the truck panel shows
  "Towing RG 4821 → Fuel & Charge 2".

- Bubbles: `'fuel'` (low-fuel reroute, pump icon), `'broken'` (stranded,
  broken-car icon) — same pool/caps as existing kinds.
- Station + depot label sprites; depot shows a tiny "tows served" count in its
  label canvas (same technique as the growth bar).
- Toasts: first station placed ("Drivers can refuel — Service Depot
  unlocked"), Depot unlocked, "A car ran out of fuel with no station in reach".
- HUD (F5): service income split (fuel vs tow), stranded count.

## 10. Milestones

### F1 — Fuel in the tank (core, mostly invisible) *(done 2026-12-27; record in plan.md §Fuel/F1)*
- [x] `fuel` + `range` on cars/`VEHICLE_TYPES`; drain at `s` advancement
- [x] Low-fuel bubble (`'fuel'` pump icon) below the 25 % threshold — the
      "driver decided it's a problem" moment the owner asked for
- [x] Strand transition: shoulder pull-over (mode `'stranded'`) + `'broken'`
      bubble, refreshed on a per-id stagger so a mass breakdown doesn't eat
      the bubble pool
- [x] Regen fail-safe: `+dt/240 s` trickle, wake via `unstrandCar` (keeps the
      interrupted trip and its zone fields), `hooks.fuelRegen === false` gate
- [x] Node test: `test/fuel.test.mjs` (26 checks: drain monotone + range rate,
      parked cars don't drain, bubble arm/re-arm with cooldown, strand
      geometry (on the shoulder, short of the pad, lane container free),
      trip-field preservation, wake + resume, regen gate, savegame
      round-trip incl. pre-fuel saves)

### F2 — Fuel & Charge station *(done 2026-12-27; record in plan.md §Fuel/F2)*
- [x] Station factory (`houses.js` `createGasStation(seed)`: apron, canopy on
      4 columns, 2 pump islands, shop box, price sign — deterministic per
      seed) + label sprite; placement tool (`fuelStation` in the HUD toolbar:
      ghost-lot hover preview tinted by the live validation, click to place)
- [x] Validation + `charge()` + obstacle registration: `canPlaceStation`
      (frontage ≤ ~22 m from a road stretch, ≥ road half-width + 1.5 m off the
      centerline, ≥ 6 m from a node, water/steep/building-obstacle checks);
      `js/core/service.js` registry + `placeStation` splits the adjacent road
      via `ensureAnchors` and registers the anchor group `Fuel & Charge <n>`
- [x] Low-fuel reroute (serviceTick, ~2 s per-car cadence): below FUEL_LOW a
      driving car heads for the nearest reachable station with a free slot;
      at capacity (3 soft slots) it keeps driving; the original destination
      is parked in `refuelDestNode`
- [x] Refuel stop: arrival hook split (`onFuelArrive` in traffic.js Phase A) —
      the car LEAVES THE LANE and drives into the lot (mode `'refuel'` with a
      tweened driveway path; revised 2026-12-28 so the pumps are visibly used)
      — parks beside a pump island for REFUEL_S (8 s gas) / CHARGE_S (16 s EV),
      pays the flat fee through `economy.earn(econ, fee, 'fuel')`, tops the
      tank, backs out, and resumes the interrupted trip (zone fields
      preserved, same speed-bonus hit as any delay); `parkedPhase` skips
      fuelStop/refuel cars; repairFleet treats `'refuel'` like parked
- [x] Node test `test/service.test.mjs` (~35 checks: factory determinism,
      validation matrix, driveway split + routable anchor, reroute/no-reroute,
      soft capacity, arrive→fee→resume, EV timing, savegame round-trip incl.
      anchor re-registration); browser E2E §13 places a station with real
      clicks and drives one car through reroute → park → fee → resume
- Deferred to F5: per-station fee variation, the
  "⛽ queued at station" queued-car slot-wait polish (over-capacity arrivals
  currently queue implicitly on the shoulder, and a car that races for the
  last pump is served there)

### F2.5 — station visibility + regen revision *(done 2026-12-28, owner
### request)*
- [x] Lots snap to the 10 m lattice (`gridSnap` in buildtools.js; hover ghost
      + click both snapped) — no free placement
- [x] Cars drive INTO the lot: mode `'refuel'` tween (service.js
      `serviceFuelArrive` / `advanceLot`; pump slots from `slotPose` on the
      lot's local frame) — in → pump → back out → resume; the service tick
      owns the car end to end; traffic.js Phase A/B/C/D + repairFleet skip
      the mode; inspector label; savegame serializes `car.lot` as plain data
- [x] Regen revision (owner request): stranded cars only regenerate "a little"
      when a station exists — `fuelRegen: 'limp'` caps the trickle at
      `FUEL_LIMP = 0.15`, then the car wakes and limps to a pump; the full
      fail-safe stays for stationless maps; `false` reserved for F3 tows
- [x] Node tests: fuel.test.mjs 5b (limp cap + wake + trip preservation),
      service.test.mjs §5/§6 rewritten for the drive-in flow (pump-slot pose
      assertion, off-road assertion, fee, resume)

### F2.6 — asphalt lot, bulldoze, station stats *(done 2026-12-28, owner
### request)*
- [x] The lot reads as pavement: the apron spec switched to the `asphalt` mat
      (the road texture, over-unity tint) and a world-coord driveway ribbon
      (`ribbonGeometry`, 19 m wide, lot front → road centerline; the road
      ribbon hides the centerline overlap, the apron hides the seam — same
      constant-lift discipline, no jitter). Renderer drops both on removal.
- [x] Bulldozing stations (fuel.md F5): a doze click on the lot
      (`stationAt` point-in-lot test) removes the station — registry +
      anchor group cleared, 30% refund, graph/renderer rebuilt; the driveway
      split node stays as a plain pass-through. Cars already on the lot
      finish their back-out and resume; cars en route park at the vanished
      curb and are resumed by the service tick (no fee, no refill).
- [x] Station stats + selection: per-station `served` / `earned` / `log`
      (service stats recorded where the fee is paid); the Select tool picks
      stations (bigger grab sphere, cars win close contests) and the
      inspector panel shows customers served, money made, rolling
      customers/hour (10 min window), pumps busy and open-since. Savegame
      round-trips the stat fields.

### F3 — Towing

**Owner idea (2026-12-28): the push guy.** When a car runs out of gas and there is
no service coming for it (no depot tow en route), a little guy walks to the
stranded car and **pushes it to the nearest gas station**. Original sketch:
replace the "highway fallback tow" for the no-depot case — funnier, cheaper to
animate (no hitched-cargo rig), and it gives stations a visible employee.

**Owner decision (2026-12-28, after F3 shipped): keep BOTH.** The tow truck
stays the first choice whenever the highway route to the car exists; the push
guy covers the case where that route is blocked or nonexistent
(disconnected city). Implemented as F3.5 below.

### F3.5 — the push guy *(done 2026-12-28; owner idea above, implemented as the
### no-highway fallback)*

- **Trigger**: a stranded car the municipal tow CANNOT reach — `dispatchTow`
  finds no portal route (the way to the highway blocked or nonexistent) — and
  a station exists. The tow stays the first choice whenever the highway route
  exists; the guy covers the disconnected-city case.
- **The guy** (`js/core/service.js` §push guy): spawns at the nearest station,
  walks along the road to the car (the reverse of the push path — a plain
  polyline lerp, no lane graph, `PUSH_SPEED` 1.6 m/s), then pushes: the car
  creeps along the SHOULDER (`laneOffset + 1.6`, never entering the lane) at
  `PUSH_CRAWL` 1.0 m/s, following a route built from the lane polylines
  (parked edge → the end that reaches the station anchor → route edges).
  Free station service (no push fee — the station earns the refuel fee at
  the pump).
- **Handoff**: at the station curb the normal drive-in refuel flow takes
  over — `serviceFuelArrive` tweens the car from the shoulder into the lot
  (fee → tank full → the original trip resumes, `refuelDestNode` preserved).
  The guy despawns at the curb.
- **Gating + validation**: `car.pushEnRoute` gates the regen like
  `car.towEnRoute`; the serviceTick contract validation lifts stale gates
  (pusher/truck gone — e.g. a station bulldozed mid-push, a route blocked
  mid-drive, or a savegame reloaded mid-contract) so the scan re-dispatches
  and the fail-safe regen keeps applying when nobody can come (§8.5).
- **Render**: `js/render/pushguy.js` — a small pool of hi-vis pedestrians
  (torso/head/legs plain meshes), positioned from `service.pushers`.
- **Tests**: `test/service.test.mjs` §12 (tow-unreachable → guy walks → push
  along the shoulder → drive-in → fee → original trip resumed) and §12b
  (stale gate lifted + re-dispatch); browser E2E unchanged (the push guy is
  Node-covered; the tow path is asserted in §12b of the E2E).

- [x] `towTruck` vehicle type + `cars.js` factory (flat tilt bed, amber light
      bar, beacons) + hitched-car rendering (`vehicles.js` writes the cargo
      snapshot as extra instances on the flatbed)
- [x] Arrival hook split (`onServiceArrive` / `onFuelArrive` / `onArrive`)
- [x] Hitch/despawn-cargo/drop flow; station drop (re-enters as a parked
      refuel-stop car → fee → the original trip resumes) and portal drop
      (despawn, no fare); highway fallback tow (no depot). While a tow is en
      route the stranded car's regen is gated off (`car.towEnRoute`);
      unreachable cars stay ungated so the fail-safe keeps applying (§8.5)
- [x] Node test: full strand → tow → refuel → resume chain, deterministic
      (`test/service.test.mjs` §9–§11, plus the no-station portal drop and the
      unreachable-strand fail-safe); `test/cars.test.mjs` towTruck specs;
      browser E2E §12b (dispatch + regen gate)

### F4 — Service Depot *(done 2026-12-29; implementation record in plan.md §Fuel/F4)*
- [x] Depot building + unlock-after-first-station rule (toast; the unlock is
      permanent — it survives bulldozing the station, and the savegame
      round-trips it)
- [x] Truck spawn/idle at depot, nearest-first dispatch, flat tow fee,
      truck respawn on drop *(implementation note: the garage holds a ready
      count, not a live idle truck — `dispatchTow` spawns the truck at the
      depot's driveway anchor and a completed drop restores `ready`; the
      closed roll-up doors read as "the truck is inside")*
- [x] Node test: queue behavior, depot vs fallback tow selection
      (`test/service.test.mjs` §13–§16)

### F5 — Persistence, readability, balance
- [ ] Savegame v3: stations/depots + service state captured (in-flight tow
      contracts may drop and re-dispatch on load; car `fuel` auto-saves);
      bump `SAVE_VERSION`
- [ ] Growth/`repairFleet` survival for station anchors; share-link round-trip
- [ ] HUD service stats; bubble/toast polish; label counts
- [ ] Balance pass: ranges, threshold, fees, costs vs the growth economy;
      20-sim-minute stress run (towing + refuel churn at 600 cars)

## 11. Explicitly out of scope (v1 of this feature)

- Fuel gauge UI / car inspector panels, fuel price fluctuation, station
  placement suggestions
- Multiple trucks per depot, truck upgrades, player-set tow fees
- Separate EV-only charging buildings, gas canisters/jerrycans, delivery
  tankers restocking stations (stations have infinite supply)
- Pedestrians at stations, shop purchases at the station minimart
