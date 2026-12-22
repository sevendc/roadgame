# Growing Districts — feature plan (M2 candidate)

> Districts start as tiny one-block seeds. Traffic that actually *arrives* makes them
> slowly grow into empty land; a district that has nowhere to grow seeds a brand-new
> district nearby. The city is alive — the player is still just the traffic engineer
> who connects it.

Status: **planned** · Created 2026-12-22. Decisions below were confirmed with the
project owner; revisit only if play-testing disagrees.

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| What feeds growth? | **Delivered trips** — every completed arrival at a district fills its growth meter |
| Who builds the new blocks' streets? | **Automatic, free, locked** — growth extends the district's internal grid like today's locked roads; the player only connects |
| New-district type / cost? | **Chosen by demand pressure, free** — the city asks for what it's missing; the player pays in roads, not dollars |
| Scope | **Core mechanic** — the map is reworked so every district starts as a one-block seed; no separate mode |

## 2. The growth loop

```
arrivals at district ──► growth meter fills ──► meter full?
                                                 │
                        free adjacent cell ──► yes → GROW one block
                        (no roads/water/       (streets + anchors + zone +
                        other district)        buildings + terrain flatten)
                                                 │ no
                                                 ▼
                                    site search nearby (spiral)
                                        found ──► SEED a new district
                                        none  ──► meter caps (city is landlocked)
```

The player's loop becomes: connect a seed → watch it fill → it grows (more demand,
more anchors to serve) → eventually it buds a new seed elsewhere → connect that too.
Budget pressure comes from rising demand, not from growth itself.

## 3. Data model

### 3.1 Block lattice

Districts become **sets of block cells on a 40 m lattice** (4 build-cells of 10 m;
today's district grids already use 40 m street pitch, e.g. streets at −140/−100/−60):

```
district = {
  name, color, type,          // type: housing | commercial | industrial | shopping
  cells: Set("bi,bj"),        // lattice keys, bi = floor(x/40), bj = floor(z/40)
  rect: {…},                  // DERIVED bounding box (kept for compat with
                              //   buildtools districtRects, citymesh, terrain)
  anchors: […],               // DERIVED: re-registered after each growth
  growth: { meter, need },    // meter += arrivals; need scales with cells.size
  seedT: …,                   // runtime bookkeeping
}
```

- **Seed = 1 cell** (40 m pitch → ~60×60 m footprint incl. street band): one block of
  buildings, a short U-shaped locked street, 1–2 anchors on it, a handful of residents.
- **Streets are the lattice lines bordering owned cells.** Growing = annex an adjacent
  cell and add only its border lines that don't exist yet (shared edges already exist).
- `map.districts` in the map file becomes `districtSeeds` (name, type, color, cell
  coordinate, street stub + anchor template); everything else derives at runtime.

### 3.2 Growth rules (the "no roads" rule)

A candidate cell is annexable when it is:
- inside the play band, not rim-hill steep, not water (`segmentFits`-style checks),
- not owned by another district (incl. their 10 m street band),
- **free of any road segment** (locked OR player) passing through it — checked against
  `net.segments` with the same clearance citymesh uses for buildings/trees,
- adjacent (4-neighborhood) to the growing district.

Prefer the cell facing the district's *busiest anchor* (traffic pressure steers
growth direction, which reads naturally to the player).

### 3.3 Caps

- Max cells per district: ~12 (keeps A*, rendering and demand sane, forces budding).
- Max districts per map: ~10–12.
- Landlocked district (no site within ~260 m spiral): meter just caps; HUD shows it.

## 4. Growth engine (new module `js/core/growth.js`)

```
growthTick(growth, dem, net, graph, fleet, economy, dt)   // every ~2 s, staggered
  for each district:
    meter += economy.arrivals[district.name] (drained)
    if meter >= need: tryGrow(district)
```

- **Arrivals tally:** `economy.js` already counts completed trips; add a per-
  `destDistrict` counter that growth drains. Portal *visitors* count too (arriving
  traffic is traffic).
- **need = 15 + 8 · cells.size** (first growth ~1–2 min after connecting a seed;
  tune in G4). Growth pauses while the district has >30% of its fleet stuck crawling
  (don't reward gridlock with more city — matches the frustration-bubble signal).

### tryGrow — one growth event touches (in order):

1. **roadgraph** — add the new border street lines via the existing locked-line build
   path (`buildFromLines` on the new segments); re-run `ensureAnchors` for the district
   (anchors re-register at lattice intersections on the *new outer* streets).
2. **terrain** — `setFlatZones` with updated rects, regenerate ground-mesh heights in
   the grown region (growth events are rare; full regen is acceptable v1 — *measure*,
   fall back to a dirty-region update if it hitches).
3. **citymesh** — rebuild zone patches + buildings (rare event, instanced pools make
   full rebuild cheap; new buildings get a short "scaffolding" tint so growth is visible).
4. **buildtools state** — `districtRects`/`buildings` getters already read live state;
   verify validation picks up the new obstacles automatically.
5. **cars** — parked residents whose street vanished under new construction get
   relocated by the existing `parkSpot` refresh path (already exists for waiting cars).

### seedDistrict — the "cannot grow" branch:

1. Spiral site search around the district (40 m steps out to ~260 m): first free
   60×60 patch passing the §3.2 checks.
2. Type by **demand pressure score**, per type:
   `score = waiting demand targeting the type + inbound trip rates − districts of that type`.
   (Requires §5's type-based demand.)
3. Create the district (1 cell + stub street + anchors), seed ~4 residents, register
   in demand, toast + a pulsing zone ring until first connected.

## 5. Demand becomes type-based (prerequisite refactor)

Today's demand matrix references district *names* (`from: 'Housing North'`), which
can't serve a district that didn't exist at map-load. Change:

- Map demand entries become **type templates** (`fromType: 'housing'`,
  `toType: 'commercial'`, …). At runtime, `demand.js` resolves them against the
  live district registry — every district of that type gets a share of the rate.
- Portal spawn entries (`from: 'Highway …'`) gain `toType`, so a brand-new district
  is automatically served by existing portal demand — its waiting visitors queue at
  the portal with bubbles (existing mechanic, zero new code) until the player connects it.
- Resident trip picking (`parkedPhase`) filters routes by the car's district *type*.
- Residents scale with size: `4 + 2·cells` per district.

This refactor also unblocks the M2 rush-hour work — worth doing first, standalone.

## 6. Player feedback (readability rules)

- **Growth meter**: hover tooltip on a district zone (v1: also a tiny ring badge over
  the zone center — same sprite tech as bubbles.js).
- **Toast** on every growth: "Housing North grew — new blocks at the east side".
- **New district**: big toast + pulsing zone ring + destination bubbles already waiting
  at the portals. The map asks to be connected; no menu needed.
- **Scaffolding tint** on the newest buildings for ~30 s after growth.
- Growing *into* a player-road-walled district is the intended puzzle: the "no roads"
  rule means the city deforms around the player's network instead of deleting it.

## 7. Milestones

### G1 — Districts become runtime state *(prerequisite refactor)*
- [ ] Block lattice + runtime district registry; `map.districts` → `districtSeeds`
- [ ] Derived `rect`/`anchors` so buildtools/citymesh/terrain keep working unchanged
- [ ] Type-based demand refactor (§5), testmap converted to type templates
- [ ] All existing tests green (smoke, curve, browser)

### G2 — The growth engine
- [ ] `economy.js` per-district arrival tally; `js/core/growth.js` meter + tick
- [ ] `tryGrow`: cells annexing, locked street extension, anchor re-registration
- [ ] Terrain flatten update + ground regen (measure the hitch), zone/building rebuild
- [ ] Caps (12 cells/district, pause-on-gridlock)
- [ ] Node test: deterministic seed → deterministic growth sequence

### G3 — Budding new districts
- [ ] Spiral site search + seedDistrict (streets, anchors, residents)
- [ ] Demand-pressure type scoring; portal demand auto-targets new districts
- [ ] Landlocked cap behavior
- [ ] Browser test: blocked district buds, new district's waiting bubbles appear

### G4 — Feedback & balance pass
- [ ] Growth meter UI, toasts, scaffolding tint, zone pulse
- [ ] Tuning: `need` curve, resident scaling, type scores, caps
- [ ] Objectives rework: growth-based goals ("grow the city to N blocks", "serve the
      first budding district within T") — replaces "connect all districts" where needed
- [ ] Play-test + stress test (600 cars with 10 growing districts)

## 8. Risks / open questions

1. **Terrain regen hitch** on growth (full mesh regen vs. dirty region) — measure in G2.
2. **Mid-flight trips when anchors move**: re-registration must not orphan routes;
   re-check the re-route-on-failure path in `traffic.js`.
3. **Balance**: free auto-streets + growing demand could outrun the budget economy —
   the `need` curve is the main lever; first growth must feel earned, not automatic.
4. **Shopping district** (in §4 of plan.md but unused in testmap): either add it as a
   fifth type now or leave it out of the type templates until M3 maps.
5. Determinism: growth uses RNG for site choices — keep it on the seeded RNG so
   same-seed replays stay reproducible (plan.md §9).
