# How other road-building games handle roads — research notes

> Survey of classic tycoon games, open-source sims, and modern city builders,
> mapped against our current design (`roadgraph.js`, `traffic.js`, `buildtools.js`).
> Compiled 2026-12-23. Purpose: inform a redesign of the road/lane/junction model.

## Our current design, in one paragraph (the baseline being critiqued)

Roads are free-form polylines on a 10 m lattice (`net.segments`), split into
segments at every junction; a lane graph is fully rebuilt on every edit. Lanes are
parallel offset paths per segment direction; turns through junctions are bezier
connectors generated on demand between lane pairs. Junction right-of-way is
**runtime-geometric**: every car entering a controlled node reserves a movement and
checks conflicts by intersecting connector paths (`crossing` maps, `movementsConflict`).
Cars are IDM with a leader search spanning edges; routes recomputed on congestion.
Build UX: drag a chord, 45°/10 m constraints, wheel bends into a **single circular
arc**, auto T-splits and crossing splits.

---

## 1. Classic & open-source tycoon games

### OpenTTD / Transport Tycoon Deluxe

Tile-based, no polylines. Each road tile stores:

- **`RoadBits`** — 4-bit set of which tile *edges* have road (NW|SW|SE|NE); the 16
  combinations generate straight/corner/T/cross shapes. No explicit junction objects:
  connectivity is derived by walking edge-to-edge between tiles.
- Road type as an index into a shared pool; **`DisallowedRoadDirections`** (2-bit
  one-way flag), valid only on straight tiles.
- Stops: bay stops (enter, exit backwards) and **drive-through stops** which expose
  RoadBits so traffic flows straight through; drive-through chains keep a per-entry
  **queue structure** (`RoadStop::Entry`) so YAPF can cost queue delay.

**Curves:** none geometrically — every tile is axis-aligned, 45° diagonals are
sprite work. Logic is pure edge-connectivity.

**Pathfinding — YAPF:** A* over nodes keyed by **(tile, Trackdir)** (16 values =
8 directions × forward/backward, which encodes the side of the road). Key trick:
the pathfinder follows a **straight run of tiles until a "choice point"** (junction,
stop) and caches that whole segment — big perf win over per-tile A*. Road vehicles
**re-run A* at every junction choice**, not route-wide; a short per-vehicle path
cache is popped tile-by-tile and invalidated on mismatch.

**Vehicle following — fixed drive tables** (`src/table/roadveh_movement.h`): for
every {entry direction, exit direction, drive-side} there is a hard-coded table of
sub-tile positions (16 frames per tile). A vehicle crossing a tile walks a
**precomputed lane polyline through the tile** — lane offset baked in. Overtaking
momentarily indexes the *other* lane's table for ~35 frames, then merges back.

**UI:** drag along an axis (X/Y tools + autoroad picking the dominant axis of the
drag rect), half-tile precision at the ends; one-way applied by a modifier tool
dragged over existing roads.

**Links:** [road_map.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/road_map.h),
[yapf_road.cpp](https://github.com/OpenTTD/OpenTTD/blob/master/src/pathfinder/yapf/yapf_road.cpp),
[roadveh_movement.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/table/roadveh_movement.h),
[YAPF wiki](https://wiki.openttd.org/en/Archive/Manual/Yet%20Another%20Pathfinder).

### Simutrans (standard / Pak128)

Tile objects on a layered ground grid, with a generic **`weg_t`** way object —
roads are just one `waytype_t` (road/track/tram/monorail/…). Everything engine-side
is written against waytype.

- **`ribi`** — 4-bit compass mask of allowed directions per way tile. Two fields:
  `get_ribi_unmasked()` (physical connections) and a **`ribi_maske`** where a set
  bit *forbids* a direction — one-way signs, signals, and priority signs are mask
  overlays on the same tile, not separate objects. **Topology separated from
  direction policy** — the cleanest pattern in the genre.
- Per-tile reservation: one convoy per tile per direction — a coarse 1-slot model,
  enough to prevent overlap.
- Rendering indexed directly by the ribi mask (16 image slots per way piece).
- Curves are visual corner sprites between tiles; corners cost a speed penalty.
- Vehicles: a convoi holds a `route_t` — an array of tile coordinates. Route is
  computed once by A* (`calc_route`, in a steppable background thread) and **never
  recalculated until arrival or blockage** — stuck convoys retry, then divert to a
  depot after ~3 failures. City cars are lightweight agents with fast sync-step
  (movement + collision) vs slow step (routing).

**UI:** click-start, move, click-end with a live route preview; Shift constrains
straight. Waytype-generic tools.

**Links:** [weg.h](https://github.com/simutrans/simutrans/blob/master/src/simutrans/obj/way/weg.h),
[Tikiwiki "Ways"](https://simutrans-germany.com/wiki/wiki/en_Code_Overview_2_Ways).

### Chris Sawyer's Locomotion / OpenLoco

Roads are sequences of **typed pieces from a fixed catalogue**: Straight, curves at
3 fixed radii, S-bends, turnarounds, slopes. Each placed element stores its piece
type; each piece has precomputed geometry and a curve-speed limit. Road objects
carry a `track_pieces` bitmask of supported pieces.

- Routing: every vehicle shares a **routing = list of track IDs it will follow
  (max 64 entries)**. Approaching a junction it recomputes the next stretch
  (shortest path, signal-aware, multi-lane aware for roads). Overtaking works by
  **laying out whole chains of routings ahead of time**: look ahead for a slower
  vehicle → plan lane-change → overtake → merge back.
- Movement: "fixed lanes with all positions along the lane precomputed" — speed →
  distance → lookup into precomputed lane sub-position data. Same philosophy as
  OpenTTD drive tables: **geometry is baked, vehicles index into it.**

**UI:** originally piece-by-piece with a ghost preview (famously tedious);
OpenLoco added OpenTTD-style **drag-to-fill in 2025**: ToolDown stores the start
tile, and only treats the action as a drag if the pointer moved — otherwise it
falls back to the ghost-piece flow. A nice hybrid when a tool supports both modes.

**Links:** [OpenLoco repo](https://github.com/OpenLoco/OpenLoco),
[25.08 blog (routing)](https://openloco.io/news/2025/08/openloco-v25.08.html),
[25.04 blog (drag tool)](https://openloco.io/news/2025/04/openloco-v25.04.html).

### SimCity 1989 / Micropolis

**No vehicle agents in the economic loop.** Road tiles are map cell values (sprite
varies by traffic level). Trip generation: periodically each zone generates a trip
that is a **bounded random walk** from a road tile adjacent to the zone (up to 30
steps, never straight back); the trip succeeds when the walk reaches a tile bordering
a suitable destination zone. Successful trips add +50 to a **2×2-block traffic
density field** (`TrfDensity[]`) along the path, with decay per cycle; density
drives road sprites, pollution, and zone growth gating.

So: **congestion is an aggregate scalar field probed by stochastic walks**, not a
simulation. Cheapest possible traffic model, remarkably robust.

### SimCity 4 — agent-free pathfinding traffic

The most instructive outlier (reverse-engineered; see the 2026
[OpenSC4 traffic-simulator spec](https://github.com/tloriato/OpenSC4/blob/main/docs/specs/traffic-simulator.md)):

- **Visible traffic is fake.** "Automata" cars are decorative. The traffic simulator
  computes **commute routes**: every ~4 game months a destination finder pairs
  residences with jobs, then a pathfinder computes home→work paths, accumulating
  **occupancy per network tile** until the next run. Congestion is a cost function:
  volume > capacity → exponential travel-time penalty feeding the next pathfinding
  round — Braess-like rerouting emerges from feedback, not agents.
- **Per-tile paths are authored lane polylines** ([SC4PATHS spec](http://wiki.sc4evermore.com/network-specs/paths)):
  every network tile variant ships named paths with entry side, exit side, transport
  type, and 2–3 plotting points (x,y,z) that visual cars follow. The pathfinder
  works on the tile graph induced by matching entry/exit sides. **Lanes are a data
  authoring concern, not engine logic.**
- Everything data-driven via "exemplars" — the NAM mod retunes capacities and
  congestion slopes without touching the exe. Cautionary tale: vanilla shipped with
  deliberately down-tuned parameters for 1999 CPUs; the design was fine, the
  shipping numbers weren't.

### Traffic Giant (1998)

Closed source; reconstructable from manual/reviews. Pre-authored city network with
thousands of background AI cars that congest independently; the player's transit
vehicles inherit that congestion — **congestion is the adversary**, on a fixed
network. Route drawing is an arrow-chained drag along streets with direction arrows
and automatic prevention of illegal direction moves. Passenger AI: per-passenger
graph search with quality score (detour, ≤3 transfers, wait times).

### Lincity / LinCity-NG

Roads are passive commodity buffers: a 4-bit neighbor mask per transport tile
indexes a sprite lookup (same ribi idea, simplified). Commodities "flow" by
adjacent-tile equilibration (diffusion with a range limit), not routing. Vehicles
are decorative animation: a strategy walks the transport grid, no pathfinding, no
collision. Reference only for "cars that look alive but don't matter."

---

## 2. Modern & indie approaches

### Cities: Skylines 1

- **Nodes → segments → lanes.** A long road = many segments glued end-to-end
  (max segment length). Every segment stores road type and lane types. Lanes live
  on segments as offsets; vehicles move along lane paths splined through segment
  nodes. Sidewalks are lanes in the same graph — one pathfinder covers driving +
  walking + transit.
- Traffic: capped number of simulated travelers, updated **4×/s** with render
  interpolation. Cars pre-check conflict zones at junctions, pass
  first-come-first-served, adapt speed to the gap ahead.
- **No mid-segment lane changes — tried and reverted** ("it made everything
  worse"). Cars pick a lane at the start of a segment and commit until the next node.
- Paths are chains of cached **PathUnits** (each spans ~3 segment-lane entries,
  pooled and shared between agents on the same route) — shared path data amortizes
  the search; invalidated only when the topology under it changes.
- **Never reroutes unless the path becomes invalid**; gridlocked vehicles teleport
  back to origin as a pressure-release valve.

Source: [How Traffic Works in Cities: Skylines (Game Developer)](https://www.gamedeveloper.com/design/how-traffic-works-in-cities-skylines).

**TM:PE** (lane-connector mod) docs are a goldmine for junction design
([junction routing](https://doc.tmpe.me/l-junction-and-transition-routing.html)).
Five automatic schemes for mapping N incoming lanes onto M outgoing lanes:

1. **One-to-one** (N == M)
2. **Innermost lane splits** (more outgoing than incoming, indivisible): innermost
   incoming fans out to all leftover outgoing lanes
3. **Symmetric split** (divisible): each incoming feeds an equal share of outgoing
4. **Innermost lanes merge** (more incoming than outgoing): extras feed the
   innermost outgoing lane
5. **Crisscross merge** for lane-count transitions on highways

Plus junction restrictions (no left turn/U-turn, don't-block-box, priority signs),
timed lights, speed limits, and Dynamic Lane Selection (approach-based lane choice).

### Cities: Skylines 2

Same node/edge/lane topology rebuilt on ECS; each **lane is an entity with Bezier
geometry** (A/D = end nodes, B/C = control points) + speed limit + connection data.
What changed vs CS1:

- **Pathfinding by cost, not proximity**: agents pick routes minimizing a cost
  vector (Time, Comfort for seniors; emergency vehicles allowed illegal moves).
- **Dynamic lane usage**: fill the emptiest approach lane at multilane
  intersections; overtake on multilane segments; dodge blocked lanes; **recalculate
  mid-journey** when rerouting becomes cheaper.
- Cost: **all agents check all nearby agents at all times** — known perf pain point
  and a lesson against the fully-dynamic approach.

Sources: [CS2 DD#2 Traffic AI](https://forum.paradoxplaza.com/forum/developer-diary/development-diary-2-traffic-ai.1591141/),
[CS2 wiki: Traffic](https://cs2.paradoxwikis.com/Traffic).

**Lesson: topology was never the problem — the cost model and lane-choice policy were.**

### Citybound (open source, Rust) — the most directly relevant redesign story

- Old system **failed**: smallest entity was a single lane piece; adjacency was
  implicit (left/right/next/previous); intersections = even more lane pieces; cars
  saw every car as a crossing obstacle including phantom self-collisions; "the
  code for multilane and intersection traffic had no chance but to be horrible."
- Redesign (**[Dev Diary #1](https://aeplay.org/citybound-devblog/developer-diary-1-where-do-you-think-youre-going)**):
  smallest entity = **lane bundle** = all lanes of one road direction, possibly
  multi-segment in shape, managed as one continuous stretch. Shape stored once; car
  world position = arclength along bundle + lane offset. **Lane-to-lane connections
  across intersections are explicit "connection points"** — easy to create, update,
  visualize.
- Intersection conflicts ([DD#2 "Intersection soup"](https://aeplay.org/citybound-devblog/developer-diary-2-intersection-soup),
  [DD#4 "Traffic Anarchy"](https://aeplay.org/citybound-devblog/developer-diary-4-traffic-anarchy)):
  **precomputed per-connection overlap intervals** — for each pair of crossing or
  merging connection curves, the [entry, exit] arclength intervals where they share
  space. **Only the lead car of each approach needs to consult them**; everyone else
  just car-follows. Pure FCFS collision avoidance already produced stable
  unregulated intersections; right-of-way rules layered on top.
- Cars measure progress against **their own lane's geometry**, not the bundle
  centerline, or outer lanes visibly speed up on curves.
- Pathfinding: rejects precomputed lookups on an always-editing network; instead
  **distance-vector routing stored in the network itself, propagated like internet
  routing tables** — nodes broadcast reachable destinations/costs to neighbors; edits
  propagate deltas.
- **UI postmortem** ([Unifying Road & Zoning UI](https://aeplay.org/citybound-devblog/unifying-road-and-zoning-ui)):
  an early tool **exposed the internal representation (lane pieces) to the UI** —
  control points invisible after placement, rigid piece-dragging "like undercooked
  spaghetti", users couldn't draw straight beautiful roads because curve-fitting was
  naive. Ripped out and replaced by a paint-like gesture model producing curved roads
  with CAD-quality curve fitting, all previewable/undoable. **The UI must not mirror
  the internal data structure.**

### Mini Motorways / Mini Metro

Months of prototypes (free-hand drawing, brush over real map roads, roundabout
spawners — all rejected as fiddly) converged on a **tile-based system**: the player
stamps road tiles on a grid; each tile auto-connects to adjacent road tiles; houses
are just tiles that connect when a road tile touches them.

- **Symmetry for free:** any A→B route is also B→A — no one-way bugs.
- Rendering: a **procedurally generated atlas of every road-tile configuration**
  (8-way connection bitmap ⇒ tile sprite) — classic autotiling, trivially adaptable
  to a 10 m grid.
- Input: tap-to-place with drag-draw and **backtrack-undo (drag back over your road
  erases it)**. The discovered hard problem was *starting* a draw, not drawing.
- Cars are point agents on tile graphs with simple congestion interactions — **no
  lane graph at all**; the feel comes from visible queueing, not realistic driving.
- Sources: [The Adaptive Toolkit (NZGDC 21)](http://tanamakes.games/posts/nzgdc21.html),
  [GDC 2023: Into the Map](https://www.youtube.com/watch?v=Usw9I-xj030).

### traffic-simulation.de (Treiber / movsim) — IDM in the browser, GPL, plain JS

Closest open-source reference to our stack
([repo](https://github.com/movsim/traffic-simulation-de)):

- **`road` = one directional link**: arclength `u` (0…roadLen), lateral `v`, lane
  numbering; **geometry as function pointers `traj_x(u), traj_y(u)`** supplied by the
  scenario — topology and geometry decoupled, which maps directly onto polyline/arc
  segments.
- **Vehicle array always sorted by decreasing `u`** — leader/follower lookup is
  index arithmetic, not search. `updateEnvironment()` re-sorts and recomputes
  leader/follower indices (own lane + both neighbors) only when order may change.
- Update order per step: `calcAccelerations()` → `changeLanes()` (MOBIL, reusing IDM
  accelerations for safety/incentive checks) → `updateSpeedPositions()`. **Ballistic
  integration** (`pos += v·dt + ½·a·dt²`) for stability.
- Lane changes have cooldowns (`dt_afterLC`, `dt_lastPassiveLC`); merges/diverges
  handled by `mergeDiverge(...)` with mandatory-change bias zones before off-ramps.
- **Intersections:** `connect()` + `determineConflicts()` precompute per-lane
  conflicts; red lights/obstacles are **virtual stationary vehicles** in the lane
  array — the car-following model handles stopping for free.
- Per-driver variability via persistent `driverfactor`; acceleration white-noise.

### SUMO — the reference lane graph

([Networks](https://sumo.dlr.de/docs/Networks/SUMO_Road_Networks.html),
[Intersections](https://sumo.dlr.de/docs/Simulation/Intersections.html))

- Directed graph: junctions + **unidirectional edges** + lanes per edge (id, index
  from the right, speed, length, polyline shape). Min edge length 0.1 m.
- **Internal edges/lanes** = short connector lanes *inside* a junction linking each
  incoming lane→outgoing lane pair; vehicles physically traverse the junction.
  (`--no-internal-links` teleports across the stop line — the cheap mode.)
- **Connections are explicit records**: `from edge/lane → to edge/lane, via internal
  lane, dir, state`, optionally bound to a signal index. "Which turn movements exist
  and via which geometry" is **data, not inference**.
- **Right-of-way = precomputed conflict matrix per junction**: each connection gets
  a request record with **bitstrings** — `response` (higher-priority foes to yield
  to), `foes` (all geometric conflicts), `cont` (may wait inside the intersection).
  Computed once per topology change; zero runtime geometric reasoning.
- **Internal junctions**: movements that must yield mid-crossing (left turns vs
  oncoming) split into **two internal lanes with a waiting position** between them —
  models "creep into the intersection and wait".
- Node types encode ROW policy: `priority`, `allway_stop`, `traffic_light` (+programs).

### Workers & Resources: Soviet Republic — the counterexample

Node-to-node pathfinding **ignores live congestion**; cars are physically simulated.
Known player pain points: vehicles fail to use both lanes of two-lane roads; jams
feel *unfair* so players hand-engineer one-way networks and segregate car/truck
routes; intersection throughput dominated by the slowest vehicle class. **Lesson:
even a cheap congestion term in pathfinding cost fixes most of the rage.**

### SimCity 2013 (GlassBox) — the dumb-agent trap

Agents are "deliberately dumb mobile resource carriers" dispatched by unit rules
(`goToWork: -sendTo Work -via Car -using Road`); 10,000+ agents ⇒ no per-agent
planning depth. When the network's turn/connection graph had edge cases, everything
fell apart (agents not returning home, unrecoverable pathfinding bottlenecks).
**Lesson: dumb agents need a bulletproof turn/connection graph** — the same lesson
Citybound drew before its redesign.
Source: [GDC 2012 writeup](https://www.gamedeveloper.com/design/gdc-2012-breaking-down-em-simcity-em-s-glassbox-engine).

---

## 3. Cross-cutting takeaways

Two proven decompositions of "a road":

1. **Topology-only tiles** (OpenTTD RoadBits, Simutrans ribi, Lincity masks) —
   geometry implied by sprites; cheapest, but locked to the grid and to 1–2 lanes.
2. **Geometry-first** (Locomotion pieces, SC4 SC4PATHS, Citybound lane bundles,
   CS1/CS2 lanes, traffic-simulation.de links) — each segment carries an actual
   lane polyline vehicles walk by arc-length. **Our polyline model is in this
   family**; the relevant precedents are Citybound, CS1/2, and traffic-simulation.de.

Convergent design across the modern ones (they agree with each other):

- **Two levels: topological graph for pathfinding; lane curves for movement.**
  Cars only ever care about lanes.
- **Turns/connections are data, generated at build time** (SUMO connections, CS
  lane entities, Citybound connection points) — never inferred by runtime geometry.
- **Conflicts are precomputed** (SUMO foes bitstrings, Citybound overlap intervals)
  and only consulted by **lead cars**.
- **Route once; reroute on breakage or threshold events** — never per frame.
- **Lane choice committed per segment** as the default (CS1 tried dynamic and
  reverted); the first dynamic heuristic worth having is "fill the emptiest
  approach lane at junctions" (CS2).
- **IDM + ballistic update, vehicles sorted per lane, O(1) leader lookup.**
- **The build UI must not mirror the internal data structure** (Citybound's
  postmortem); stamping/snap-and-tile beats freeform control points for feel
  (Mini Motorways).

Known failure modes to avoid:

- Simutrans: never-recompute routes → stuck convoys plague it.
- W&R:S: congestion-blind pathfinding → jams feel unfair.
- SimCity 2013: dumb agents + weak connection graph → systemic breakage.
- CS1: teleport-on-gridlock is a crude pressure valve (players notice).
- OpenTTD: global drive-side, no per-road lane configuration.
- Lincity: visuals (vehicles) that don't match the sim (buffers) — mismatch confuses.

---

## 4. How this maps onto our current design

| Our current approach | What the field does | Verdict |
|---|---|---|
| Runtime-geometric junction control: each entering car checks movement conflicts by intersecting connector paths (`movementsConflict`, `crossing` maps) | Precompute conflict pairs/overlap intervals **once per topology edit**; only lead cars consult them (SUMO foes matrix, Citybound DD#2/4) | **Biggest divergence.** O(cars × movements) geometric checks per node per step; should become build-time data + lead-car-only checks |
| Turn connectors generated on demand between lane pairs (cached bezier) | Explicit connection records with via-geometry generated at build time (SUMO `<connection>`, CS lane entities, Citybound connection points) | Same data, wrong lifecycle — generate at edit time, treat as first-class |
| Lane graph: per segment 2 directed edges, each with parallel offset lane paths | **Lane bundles**: one driving direction = one moving unit, lanes = offsets inside it; cars manage car-following within the bundle (Citybound DD#1) | Our edges ≈ bundles already; what's missing is treating the edge (not lane) as the sorting/management unit |
| `findLeader` searches across lanes/edges | Vehicles **sorted by arclength per lane**, leader = index arithmetic (traffic-simulation.de) | Port the sorted-array + index-lookup pattern |
| Route recomputed on congestion (`reconsiderRoutes`) | Route once, reroute on breakage (CS1) or threshold events (CS2); small congestion term in cost | Ours is in the right family; keep, but make re-evaluation event/threshold-driven and always include a congestion term (W&R:S counterexample) |
| Junction type inferred: `n.out.length > 2` → controlled | ROW policy as node data (SUMO node types) — priority, stop, light programs | Fine for now; the *conflict data* matters more than the label |
| Cars measure along lane offset paths | Citybound: cars must measure along **their own lane's geometry**, not the centerline | Already correct in our design — keep |
| Lane choice per connector pair at transition time | Commit lane per segment (CS1); "fill emptiest approach lane" heuristic (CS2) | Consider committing the exit lane at edge entry so IDM queuing is stable |
| Build UX: drag chord + wheel-bend single arc, 45° snap, auto T-splits | Snap-and-tile / paint gestures with curve fitting; never expose control points (Mini Motorways, Citybound UI postmortem); OpenLoco's "drag only if pointer moved" hybrid | UX direction is defensible, but Citybound's exact failure (UI mirroring internals, naive curve fitting) is our risk if we extend the current tool |
| Curved segment = single circular arc clamped ±0.45·chord | Piece-catalogue (Locomotion) vs CAD-quality curve fitting (Citybound); SC4 authors 2–3 plotting points per tile | Single arc is fine while maps are small; if bends chain, move to sampled spline with per-lane offsetting (outer lane on a curve must not speed up: measure per lane, which we already do) |
| Full lane-graph rebuild on every edit | Fine at our map sizes; CS1 shares cached PathUnits; Citybound propagates routing deltas | Keep full rebuild; it's honest and cheap at this scale |
| IDM Euler? (check `trafficStep` integration) | Ballistic update for stability (traffic-simulation.de) | Trivial port if we're on Euler |

### If we redesign, the target shape (per the evidence)

```
net.segments (polylines, as today)
  └─ per direction: one lane-bundle edge
       ├─ lanes: offset paths (as today)
       └─ connections: [fromLane → toLane, via polyline, foes bitmask]   ← build-time
            generated with TM:PE schemes (1:1 / symmetric split / merge)
node
  ├─ conflict table: for each connection pair, overlap intervals            ← build-time
  └─ ROW policy: FCFS | priority | light (later)
traffic
  ├─ cars sorted per edge by arclength; leader = O(1)
  ├─ only lead cars check the conflict table (map positions into intervals)
  └─ red lights / stops = virtual stationary vehicles
```

### What NOT to copy

- Tile-only roads (OpenTTD/Simutrans style): throws away our freeform geometry and
  arcs, which is the game's visual identity.
- Fully-dynamic per-agent awareness (CS2 style): known perf pain at far higher
  budgets than ours.
- Never-recompute routing (Simutrans) or congestion-blind routing (W&R:S).
- Exposing internal structure (nodes/lanes/control points) in the build UI.
