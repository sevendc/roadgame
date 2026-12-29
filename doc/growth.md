# Growing Districts — feature plan (M2 candidate)

> Districts start as tiny one-block seeds. Traffic that actually *arrives* makes them
> slowly grow into empty land; a district that has nowhere to grow seeds a brand-new
> district nearby. The city is alive — the player is still just the traffic engineer
> who connects it.

Status: **G1 + G2 + G3 done 2026-12-27 · G4 deferred until after the
feature milestones (plan.md M5/M6/M7 — balance tunes the finished
feature set) · Created 2026-12-22.** Decisions below were
confirmed with the project owner; revisit only if play-testing disagrees.
G1/G2 implementation decisions (lattice origin, rate semantics, map rework,
growth mechanics) are recorded in [plan.md](plan.md) §M2/G1–G2 and in the
checklists below.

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
  buildings, a ring of locked stub streets (derived, 4 lattice lines), 2 anchors on the
  west/east ring streets, a handful of residents. *(Done with G2: the map ships one-block
  seeds with randomly drawn starting cells; `createDistricts` still accepts explicit
  `cells` for deterministic tests.)*
- **Streets are the lattice lines bordering owned cells.** Growing = annex an adjacent
  cell and add only its border lines that don't exist yet (shared edges already exist).
- `map.districts` in the map file becomes `districtSeeds` (name, type, color, cell
  coordinate, street stub + anchor template); everything else derives at runtime.

### 3.2 Growth rules (the "no roads" rule)

A candidate cell is annexable when it is:
- inside the play band, not rim-hill steep, not water (`segmentFits`-style checks),
- not owned by another district (incl. their 10 m street band),
- **not within 1 cell (chebyshev) of another district** *(added 2026-12-26)* —
  annexing next to a neighbour would lay ring streets onto the neighbour's
  lattice lines and connect the two networks for free; every connection
  between districts is the player's to build (and earn for),
- **free of any road segment** (locked OR player) passing through its
  interior — checked against `net.segments` with the cell shrunk by the
  widest road half-width (border-touching streets don't block),
- adjacent (4-neighborhood) to the growing district.

**Road-free preference** *(added 2026-12-26)*: candidates are tiered —
1. cells whose whole annexation footprint (cell + 10 m street band) is clear
   of player roads;
2. cells whose ring streets would junction player roads.
Districts thus FIRST expand where there are no roads, and only deform around
the player's network (locked streets junctioning across theirs) when every
side is walled.

**Compact growth** *(revised 2026-12-28 from play-test feedback)*: within a
tier each candidate is WEIGHTED by the inverse aspect ratio of the district's
bounding box after annexing it — square-filling cells weigh most, strip
extensions least — plus a small bonus (×1.25) for cells facing the district's
busiest anchor, and the seeded rng picks. Compactness is a preference, not a
rule: 1×3 rectangles and L-shapes happen, long east/west strips become
unlikely (the old anchor-marched behaviour widened one-block seeds until every
growth step read as "the district doubled in size").

### 3.3 Caps

- Max cells per district: ~12 (keeps A*, rendering and demand sane, forces budding).
- Max districts per map: ~10–12.
- Landlocked district (no site within the §4 distance rule): meter just caps;
  HUD shows it.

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

1. Random far-away site *(revised 2026-12-28 from play-test feedback — was a
   ~260 m spiral around the parent)*: search the WHOLE buildable lattice for a
   cell ≥ 5 lattice cells (200 m centre distance) from EVERY district's cells
   — the parent included — passing the §3.2 checks; relax the distance
   stepwise to the 2-cell buffer floor when a crowded map offers no far site;
   the seeded rng picks among the candidates (`growth.lastBudDist` records the
   rule that actually fired).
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

- **Growth meter**: hover tooltip on a district zone *(done 2026-12-29 —
  `js/ui/zoneTip.js`)*; v1: also a tiny ring badge over the zone center —
  same sprite tech as bubbles.js — still open.
- **Toast** on every growth: "Housing North grew — new blocks at the east side".
- **New district**: big toast + pulsing zone ring + destination bubbles already waiting
  at the portals. The map asks to be connected; no menu needed.
- **Scaffolding tint** on the newest buildings for ~30 s after growth.
- Growing *into* a player-road-walled district is the intended puzzle: the "no roads"
  rule means the city deforms around the player's network instead of deleting it.

## 7. Milestones

### G1 — Districts become runtime state *(done 2026-12-26)*
- [x] Block lattice + runtime district registry (`js/core/districts.js`,
      `test/districts.test.mjs`); `map.districts` → `districtSeeds`
      - Lattice lines at **x ≡ 20 (mod 40), z ≡ 0 (mod 40)** (cell (i, j) =
        `x [20+40i, 60+40i) × z [40j, 40+40j)`) so the map's grids tile
        street-line to street-line (the doc's own housing example).
      - Growth meter fields seeded now: `need = 15 + 8·cells.size`.
- [x] Derived `rect` (cell bbox + 10 m street half-width) so
      buildtools/citymesh/terrain keep working unchanged; anchors derive in
      G2 (seeds still declare them). Tests assert every anchor stays outside
      the 16 m no-build band and that derived rects don't overlap.
- [x] Type-based demand refactor (§5), testmap converted to type templates
      - Rate = outgoing rate per SOURCE, split among resolved targets:
        portal spawn totals preserved exactly; resident-side totals rise
        where only one district of a type had entries before (freight
        0.025 → 0.05, housing leaving-town 0.04 → 0.08) — intended: more
        districts of a type = more demand pressure (G3 feeds on this).
      - `toType` carried on routes/waiting cars → bubbles icon from type,
        buildings render from `d.type` (no name substrings anywhere).
- [x] Map reworked onto the lattice so growth streets can connect:
      Commercial verticals 80/120/160 → 60/100/140 (−20 m), Industrial dirt
      grid respaced 30 m → 40 m pitch (z −40/−10/20 → −40/0/40; district
      grows 20 m south). All four districts now tile the lattice; `rect`
      fully derived (testmap v5).
- [x] All existing tests green (smoke, curve, buildtool, markings, houses,
      cars, browser E2E — coordinates/costs updated for the shifted map;
      new stress run clean).

### G2 — The growth engine *(done 2026-12-26; one-block map included)*
- [x] `economy.js` per-district arrival tally (`econ.arrivals` Map, drained
      by growth; portal visitors count — ambient self-loops don't, an
      unconnected district must not grow on its own loops) + per-destination-
      node tally (`econ.nodeArrivals`) so growth knows which anchor the
      traffic came through; `js/core/growth.js` meter + `growthTick`
      (every 2 s, staggered)
- [x] `tryGrow`: cells annexing, locked street extension (border gaps are
      computed per lattice line — shared edges / coincidental streets are
      subtracted, new spans T-junction onto the existing street ends),
      anchor re-registration via `deriveAnchors` + `ensureAnchors`
- [x] Terrain flatten update + ground regen, zone/building rebuild: growth
      mutates the registry + network in the sim, then `hooks.onGrow` fires;
      main.js rebuilds graph/roads/ground/zones/buildings synchronously
      (rare event, no hitch measured in the browser test) — building
      placement is now seeded per position so rebuilds don't reshuffle
      existing buildings
- [x] Caps (12 cells/district, pause-on-gridlock: >30% of the district's
      fleet crawling for 2+ growth ticks pauses growth; banked arrivals
      survive the pause; landlocked districts pin their meter)
- [x] Node test: deterministic seed → deterministic growth sequence
      (`test/growth.test.mjs`: rng-injected `createGrowth`, explicit-cell
      test map; asserts meter math, cap, landlock, no-roads rule, pause)
- [x] One-block map (map rework): seeds declare only name/type/color —
      starting cells are DRAWN RANDOMLY from the buildable lattice
      (terrain-checked via `cellFits`: not water/steep/river/highway
      corridor), kept **≥ `MIN_SEED_DIST` = 4 cells (160 m) apart between
      cell centres** — euclidean, so rings never touch corners and stay
      ≥ 120 m apart, leaving the player room to connect them. Each session
      starts a different city. `?seed=N` on the URL pins the layout for
      tests/bug reports. Streets per seed are a derived 4-line ring;
      anchors derive west/east at row centres; growth extends the ring
      cell by cell.
- [x] Browser test: build drags are planned at runtime from the live
      registry (in-page `validateSegment` + exported `validateAll`), forced
      arrivals exercise the full growth cascade (graph, roads, terrain,
      zones, buildings) with zero console errors

### G3 — Budding new districts *(done 2026-12-27; implementation record in plan.md §M2/G3)*
- [x] Spiral site search + seedDistrict (streets, anchors, residents)
- [x] Demand-pressure type scoring; portal demand auto-targets new districts
      (`refreshDemand` re-expands the templates; new routes start at t = 0)
- [x] Landlocked cap behavior (no site + no positive type score ⇒ meter pins;
      `MAX_DISTRICTS = 12` per map)
- [x] Browser test: blocked district buds, new district's waiting bubbles appear
      (+ the bud round-trips through the autosave — savegame v3)
- Deferred to G4: the pulsing zone ring — the toast ("… budded — connect it to
  start earning trips"), the growth bar and the waiting portal bubbles carry
  the signal for now.

### Play-test revisions (2026-12-28, owner feedback relayed from friends)
- [x] **Compact growth** (§3.2): annexation is weighted by the bounding-box
      aspect ratio after the annex — square-filling cells weigh most, strip
      extensions least; 1×3 rectangles and L-shapes happen, strips don't.
      The busiest anchor is now a ×1.25 tie-break instead of the steering
      rule. `test/growth.test.mjs` §12 (no 1-wide strips beyond 3 cells,
      aspect ≤ 2 at the cap, organic shapes, seed variety).
- [x] **Far-away buds** (§4): bud sites come from the whole buildable
      lattice, ≥ 5 cells (200 m centre distance) from EVERY district, rng
      picks; the distance relaxes stepwise to the 2-cell buffer floor when a
      crowded map offers no far site. `growth.budMinDist` / `lastBudDist`
      test hooks; `test/growth.test.mjs` §13. Browser E2E §9b green with the
      new placement (bud landed 5 cells from every district).

### G4 — Feedback & balance pass (deferred until after the feature milestones)
> The balance pass tunes the finished feature set, so it waits for the
> planned features (plan.md M5 graphics overhaul, M6 building inspector,
> M7 GUI rework) — done below is what already shipped.
- [x] Growth meter UI *(done early 2026-12-26)*: a subtle progress bar in a
      strip above each district's name plate (drawn into the same label
      canvas — below the plate it would sink under the terrain), fill =
      `meter/need`, redrawn on every growth tick (`growthTick` `onTick`
      hook → `citymesh.updateBars`). A full-but-stalled bar (capped /
      landlocked district) simply stays full.
- [x] Hover tooltip *(done 2026-12-29)*: mouse-over a district's zone
      patch → a cursor-following chip (`js/ui/zoneTip.js`) with name,
      type, block count and the meter — stalled states (gridlock-paused /
      landlocked / at the block cap) come from `growthStatus` in
      core/growth.js, so UI and future HUD badges share one source of
      truth. Hidden while build tools are active (the cost chip owns the
      pointer then) and on touch pointers. `test/growth.test.mjs` §14
      covers the statuses.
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
