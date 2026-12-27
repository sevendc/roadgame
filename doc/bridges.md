# Raised Roads & Bridges — feature plan

> Paved roads can leave the ground: pick a deck height, draw the segment, and it
> crosses OVER whatever is there — highway, street, another district's grid —
> with ramps at each end and pillars below. No junction forms at the crossing,
> no conflict points, no lights: grade separation without an interchange.
> The payoff is pure traffic engineering: through-flows that never touch.

Status: **planned — B1 not started** · Created 2026-12-27. Decisions below were
confirmed with the project owner; revisit only if play-testing disagrees.
This deliberately revisits plan.md §12 ("bridges/tunnels out of scope v1") —
plan.md §12 gets updated when B1 ships.

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| Which road types can be raised? | **Paved tiers only** — street, avenue, highway. Dirt roads stay at grade |
| How is height decided? | **Manual, stepped levels** — the player picks the deck level per segment (0 / +5 m / +9 m); no freeform slope drawing. Two raised levels exist; stacking a deck over a deck is NOT allowed in v1 |
| Crossings | **The newly drawn road always bridges over**; existing roads never move or dip. A raised crossing creates **no junction** — edges don't split, cars never conflict there |
| Growth interplay | **Decks block growth like any road** — the no-roads rule in `growth.js` counts a deck's 2D projection (simple, consistent; revisit if it starves growth) |

## 2. Why this is the natural next system

- The gameplay value is grade separation: today every crossing is a conflict
  point with slot negotiation (traffic.js §6.4). A flyover deletes the crossing
  entirely — the loop becomes "earn enough to buy the overpass that fixes the
  jam", which stacks cleanly onto the fuel/depot economy ([fuel.md](fuel.md)).
- The simulation is **still 2D** (cars carry `{x, z, hx, hz}`; the lane graph is
  directed edges with no y). Elevation is a per-edge **profile attribute** that
  only rendering and car-y read — A*, IDM, junction slots and growth logic stay
  untouched. This keeps the change scoped: no 3D pathfinding, no slope-aware
  physics in v1.
- Precedent for the interaction exists: the wheel already bends arcs while
  dragging (`buildtools.js` chain UI), and `repairFleet` + `reconsiderRoutes`
  prove routes survive network rewrites.

## 3. Data model — elevation lives on segment endpoints

```
segment = { a, b, type, locked, costPaid, elevA, elevB }   // levels: 0 | 1 | 2
node    = { ..., elev }                                    // max of touching arms
edge    = { ..., elevA, elevB }                            // lane graph, per direction
```

- **Level → height**: L0 = ground, L1 = +5 m, L2 = +9 m (relative to local
  ground; see profile below). Two raised levels give the player a real choice
  (L1 for streets over streets, L2 to clear the wide highway corridor or read
  as a major viaduct) without a freeform height UI.
- **Profile along a segment**: linear interpolation between the endpoint
  heights, clamped from below by `terrainHeight + deckClear` when the segment
  is raised — a viaduct never dips into a hill or a hollow. `elevAt(edge, s)`
  is the single function cars, ribbons and markers all sample.
- **Grade clamp**: endpoint height difference over segment length must stay
  ≤ 8% ⇒ a L1 ramp needs ≥ ~65 m of run (L2 ≥ ~115 m). Validation rejects
  shorter transitions with a toast ("Too steep — needs ~65 m of ramp").
  Consequence: bridges are *chunky* — over the 10 m lattice a L1 ramp is
  7–8 cells. This is intentional (real cost, real land use); tune in B5 if it
  strangles the map.
- **Junction rule**: a node's arms must all share the node's level, so
  junctions only form where roads meet at grade (ramp feet, ground streets).
  A T-junction from a ground road onto a deck mid-span is rejected; the deck
  end must come down to L0 first. Ramp decks connect to the ground network
  with ordinary junctions at their feet.

## 4. Crossings — the flyover rule

- Today `validatePath`/`commitPath` split every crossing into a junction and
  `validateRibbonSpacing` only permits crossing spans that are legitimate
  junction contacts. New rule: a candidate segment **at L1/L2** may cross any
  at-grade segment (locked or player) with **no split and no junction** — the
  span check is waived for the crossing itself, clearance is guaranteed by the
  viaduct profile (deck ≥ ground + 5 m everywhere it's raised).
- Crossing checks: raised × raised crossing is **rejected** in v1 (no deck
  stacks, no pillar-on-deck problem); raised × at-grade is always allowed.
- This is the moment the build flow gets two-stage validation: geometry
  (unchanged) + level rules (new). Commit records `elevA/elevB` on the segment;
  `net` rebuild and the lane graph stay 2D — the crossing roads simply never
  share a node.

## 5. Build UX — manual height without touching the wheel

The wheel is taken (arc bend while dragging/chaining), so deck level is picked
per segment **before/while drawing**:

- **Keys 1 / 2 / 3** select level 0 / L1 / L2 for the next segment(s);
  a small **height selector in the build HUD** (buttons + current-level readout)
  mirrors it for touch players. The selection persists across chain clicks
  until changed — a chain can be ramp (L0→L1 keyed at the right anchor) → deck
  (L1) → ramp (L1→L0).
- The preview renders the deck at height immediately (ghost pillars included),
  and the cost tooltip shows the elevated-tile multiplier.
- Keyboard-first, explicit, deterministic — no modifier-chord conflicts with
  pan (Shift+drag), bend (wheel), or camera (Q/E/R/F).

## 6. Costs (starting values, tune in B5)

| Part | Cost |
|---|---|
| Raised tiles (deck) | road type cost × **2.5** |
| Ramp tiles (any grade > ~2%) | road type cost × **1.5** |
| Demolition | refund 30% as today, on `costPaid` |

A L1 street flyover ≈ ramp 70 m + deck span + ramp 70 m ≈ $80 × 210 × ~1.9
≈ **$3 200** — deliberately a mid/late-game purchase (compare: $500/tile
highway). The economy targets from fuel.md and growth keep this honest.

## 7. Rendering — `citymesh.js` grows a deck mode

- **Deck ribbons don't drape**: today ribbons ride `roadSurfaceY` (dense crest
  sampling). Raised segments instead sample `elevAt(edge, s)`; the ground-side
  skirt/embankment is replaced by:
  - **barriers** — thin side walls riding the deck edges (same untextured
    material doctrine),
  - **pillars** — instanced columns at a fixed pitch (~30 m) from deck
    underside to `groundHeight`, footed at the ground surface,
  - ramps keep a **short embankment skirt** only while their profile is below
    ~1.5 m (fade out as it climbs), so ramp feet meet the ground cleanly.
- **Under-deck roads are untouched** — they keep their own draping; heights
  differ by ≥ 5 m so the z-fighting doctrine (world-affine UVs, constant lifts,
  no depth tricks) is trivially satisfied at crossings. No polygonOffset, ever.
- Junction pads only appear at level-matched nodes (§3) — a flyover crossing
  has no node, hence no pad, no paint trim.
- Raised segments are render-side additions to the existing merged-geometry
  pipeline (instanced pillars join the pools; barriers ride the ribbon like
  edge paint does).

## 8. Cars in elevation (render + minor sim read)

- `vehicles.js` gains a y term: `writeVehicle` samples `elevAt(edge, s)` (plus
  `roadSurfaceY` when L0) — moving, parked, waiting, stranded and static parked
  cars all get it; bubbles, the selection ring and route overlay follow car y
  (the inspector overlay from [inspector.md](inspector.md) must route its line
  through the same profile — one shared sampler).
- **No sim changes**: IDM, lane distance, junction slots, conflict checks are
  all 2D and stay 2D. `stuckT`, growth's crawling pause, pathfinding costs —
  untouched in v1 (slope speed effects are a later nicety, see §10).
- Camera picking (inspector I1's screen-space pick) is unaffected — cars
  already project via their `{x, z}` + camera matrix, y rides along.

## 9. Persistence & network lifecycle

- **Savegame v4**: segments gain `elevA/elevB` (plain numbers, cheap); bump
  `SAVE_VERSION` — old saves discard as usual. Share links round-trip for free
  via the existing gzip path. Cars need no new fields (y is derived).
- **`repairFleet`** works as-is (2D remap); a car mid-ramp re-finds its lane and
  continues from the new edge's profile.
- **Growth** lays only L0 streets (§1: decks block growth via the unchanged 2D
  no-roads rule); `deriveAnchors`/`ensureAnchors` never place anchors on raised
  spans (anchors ride at-grade streets).
- **Demolish** a ramp/deck: normal refund; stranded cars on it re-route via the
  existing repair path.

## 10. Explicitly out of scope (v1 of this feature)

- Tunnels/dips (new road going UNDER an existing one — decision: over only)
- Deck stacks (bridge over bridge) and multi-level interchanges/ramps
- Slope-aware vehicle speeds (trucks crawling uphill), slope penalties in A*
- Height editing of an existing segment (rebuild instead: demolish + redraw)
- Water crossings (rivers/lakes as *reasons* to bridge — visual terrain exists,
  but no water-specific rules yet)
- Dirt roads raised, pedestrian bridges, sound walls, underpass lighting

## 11. Milestones

### B1 — Elevation data model (pure core, no visuals)
- [ ] `elevA/elevB` on segments + nodes; `elevAt(edge, s)` profile function
      (linear + viaduct clamp) in `roadgraph.js` / `math2d.js`
- [ ] Validation: grade clamp (8%), junction level-match, raised×raised
      crossing rejection; tests in `test/curve.test.mjs` style
      (`test/bridges.test.mjs`): profile math, too-steep rejection, flyover
      no-split commit, junction rules
- [ ] Savegame v4 round-trip (bump `SAVE_VERSION`)

### B2 — Build UX + flyover rule
- [ ] Level selector (keys 1/2/3 + HUD buttons) carried through chain drawing;
      preview ghost at height; cost preview with multipliers
- [ ] `validateRibbonSpacing` waiver + no-split crossing commit for raised
      candidates; raised×raised rejection toast
- [ ] Node test: draw a segment across the interstate at L1 → no junction node
      created, both roads routable independently; browser E2E for the same
      with real drag events

### B3 — Rendering
- [ ] Deck ribbons via `elevAt` (no drape), barriers, instanced pillars,
      ramp skirts fading below ~1.5 m
- [ ] Junction pads/paint only at level-matched nodes; z-fighting probe at
      crossings (multi-frame pixel diff, per the M1.6 doctrine)
- [ ] Growth rebuild keeps decks intact (`onGrow` render cascade passes
      elevation through)

### B4 — Cars at height
- [ ] `elevAt`-based car y in `vehicles.js` (all car classes incl. parked/
      waiting/stranded); bubbles + selection ring follow
- [ ] Route overlay rides the profile (shared sampler with inspector.md I2)
- [ ] Browser E2E: a car drives ramp → deck → ramp with correct height the
      whole way; under-bridge traffic renders beneath

### B5 — Balance & polish
- [ ] Cost tuning vs the fuel/depot economy and growth pace; ramp length feel
- [ ] Stress run (600 cars incl. flyover crossings); share-link round-trip
- [ ] Update plan.md: §12 drops bridges from out-of-scope; §3 road table gains
      the elevated-cost column

## 12. Risks / open questions

1. **Ramp length vs map scale**: 65–115 m of run per ramp end is huge on a
   ~1 200 m map with 40 m districts. If play-testing shows it strangles builds,
   first lever: raise max grade to 10% (L1 ramp ≈ 50 m); second: lower L1 to
   +4 m. Don't touch the 8% clamp per-segment — it's what makes pillars/ramps
   read right.
2. **Ghost-pillar spam during drag**: the preview must be cheap (a handful of
   instanced slots, not a rebuilt pipeline per pointermove).
3. **Conflicting signals in one drag**: wheel = bend AND the deck height is
   keyboard-picked — verify the two never fight in practice (bend applies to
   the arc, level applies to the whole segment).
4. **Under-deck lighting/darkness**: no shadows/AO surprises yet — N8AO may
   shade the under-deck road oddly; check in B3 and, if needed, exclude deck
   occluders rather than adding light hacks.
5. **Inspector route overlay** must not interpolate straight lines through the
   air between ramp feet — it walks `edge.pts` and must apply the same
   `elevAt` sampler (single shared function, tested once).
6. **Anchors near ramp feet**: a station driveway (fuel.md) or district anchor
   splitting a segment that is partially raised must clamp to L0 portions —
   driveway placement validates against raised spans.
