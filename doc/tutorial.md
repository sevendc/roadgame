# Tutorial & Tech Tree — guided first steps, milestone unlocks

> A new player lands on a live city and has no idea what to do. The tutorial is a
> short guided tour of the *normal* map: observe the waiting cars, draw your first
> dirt road, connect two seeds, watch the money arrive. Milestones along the way
> award **unlock points** the player spends in a small **tech tree** — streets,
> curves, avenues, highways, gas stations open up as the city earns them. Each
> unlock arrives with a tutorial dialog that teaches the new tool.

Status: **planned — not started** · Created 2026-12-29 (owner idea). Decisions below
were confirmed with the project owner; revisit only if play-testing disagrees.

## 1. Decisions (locked)

| Question | Decision |
|---|---|
| Venue | **Normal map, guided intro** — the standard one-block map runs its first ~10 minutes as the tour; random seed layout works (`?seed=N` still pins; steps are planned from the *live* registry like the browser E2E, never from hardcoded coordinates) |
| Skip / resume | **Skippable + resumable** — Skip button; completion + progress remembered; a **? Help button** reopens any chapter on demand |
| Tool gating | **Hard-locked tech tree** — locked tools are truly unusable, but the *player chooses* which unlock to take next (tech-tree picks, not a fixed ladder) |
| Unlock driver | **Milestone-driven** — sim events (first connection, first growth, money earned, first stranded car…) grant unlock points; the tree spends them |

## 2. Boot state (gated)

At boot with the tutorial active (fresh game), the toolbar offers only:

- **Dirt road** (the $20 starter — cheap to learn on, mistakes are cheap too)
- **Select** (car inspector)
- **Bulldoze** (needed to undo a bad first road)

Everything else renders **locked** (greyed + 🔒 badge): street, curve-bend note,
avenue, highway, ⛽ station. Clicking a locked button opens the tech tree with a
"unlock this with a point" affordance on that node. Unlocking mid-session
immediately enables the tool and fires the matching tutorial dialog.

- The tech tree state is the single source of truth (`js/core/tech.js`,
  plain data: `{ points, unlocked: Set, chosenOrder }`); `js/data/roads.js` and
  `buildtools`/`hud.js` read a `tech.isUnlocked(key)` predicate for their
  tool lists. **Node tests run with gating off** (a `tech.gated = false` test
  hook, default *on* only when the tutorial is active) so the existing
  buildtool/service suites stay untouched.
- Costs keep their plan.md §3 table; dirt's cheapness is the teaching point
  (the cost-feedback known-issue #7 should land with or before this — the
  tutorial says "watch the budget counter" and there must be something to watch).

## 3. Milestones → unlock points

New pure module `js/core/milestones.js` (Node-testable, like growth.js): watches
existing sim state, fires each milestone once, grants points, emits
`hooks.onMilestone` (main.js: toast + tech tree pulse + tutorial advance).

| Milestone | Trigger (existing state) | Points |
|---|---|---|
| **First connection** | a route portal→district or district→district becomes routable (`dem` re-resolve / first arrival of a waiting car) | 1 |
| **First earnings** | `econ.earned` ≥ $500 | 1 |
| **First growth** | first `hooks.onGrow` annex (a seed grew one block) | 1 |
| **First bud** | `hooks.onBud` (city budded a new district) | 1 |
| **First fuel trouble** | first low-fuel `'fuel'` bubble *or* stranded car appears | 1 |
| **First refuel paid** | `econ.earned` gains a `'fuel'` entry | 1 |
| **Traffic engineer** | avg trip time ≤ free-flow × 1.15 over 60 s with ≥ 10 cars | 1 |

Rate-limit: **one milestone toast at a time**, queued ~4 s apart; milestones are
one-shot per savegame. Points are intentionally a *little* scarcer than the tree
needs — the player picks a direction, not everything.

## 4. The tech tree (`js/ui/techtree.js`, new)

Small panel (toggled from a toolbar 🌱 badge + auto-open on first point):

```
Dirt roads (free, yours)
   └─ Street ──── Curve bends ──── Avenue ──── Highway   (1 pt each, in order)
Bulldoze (free, yours)
⛽ Fuel & Charge ──── (later F4+: Depot / Tow fleet)      (1 pt)
```

- **Prereqs are the ladder's spine only** (street → avenue → highway; curve
  needs street). Fuel & Charge is an independent branch — that's the "player
  chooses" moment: after the first milestone you may take *Curve bends*,
  *Fuel & Charge*, or *Street*.
- Node cards: icon, one-line "what it does / costs per tile", **Unlock (1 pt)**
  button, or "needs Street first". Unlocking fires the chapter dialog (§5).
- Highway keeps its plan.md §3 rule (no intersections; dirt→highway needs a
  ramp cell) — the highway dialog says exactly that, since it's the one tool
  with a real footgun.

## 5. The tutorial engine (`js/ui/tutorial.js`, new)

- **Chapters = step lists**; each step: text (bottom-center dialog, 2 buttons:
  Next / Skip tour), an optional **highlight** (toolbar button ring, world-space
  arrow at a live-sim position, camera glide to a target), and a **trigger**
  that completes it. Steps wait for *conditions*, not timers — a slow player is
  never rushed, and the sim never pauses (plan.md §2 doctrine).
- Trigger vocabulary (all readable from existing state): `waitingCars > 0`,
  `toolUsed('dirt')`, `firstArrival`, `meterFull`, `econ.earned ≥ N`,
  `firstFuelBubble`, `stationPlaced`, custom `stepDone`.
- Replays: the ? button lists finished chapters; picking one replays its text
  with live data. Completion flag rides the **savegame** (not localStorage) so
  share-links and reloads stay consistent; localStorage only remembers "seen the
  welcome screen" across fresh games.
- Highlight arrows reuse the sprite tech from `bubbles.js`/`routemesh.js`
  (world-affine lift discipline, no depth tricks); DOM rings are plain CSS.

## 6. Chapters (draft script)

| # | Chapter | Teaches | Completes on |
|---|---|---|---|
| T1 | **Welcome** | goal of the game (connect districts, cars pay on arrival); orbit/pan/zoom; the bubbles explain demand — point at a waiting car with a destination bubble | user clicks Next |
| T2 | **First road** | dirt tool: drag a segment, chain-click to continue, right-click/Esc cancels, Backspace undoes; budget counter | a dirt segment is committed |
| T3 | **Connect & earn** | "the district seeds are waiting — link two of them (or a seed to the interstate)"; anchors + the waiting bubbles empty as routes appear | first arrival paid |
| T4 | **Your first point** | milestone toast → tech tree opens; spend it (street / curve / station) | first unlock chosen |
| T5 | *(unlock chapter)* | dialog for whatever was unlocked: street (widths + junction splits), curve bends (wheel-while-drag — pending known-issue #9's dedicated curve tool), or Fuel & Charge (§T7) | tool used once |
| T6 | **The city grows** | growth meter bar, arrivals feed it, districts annex blocks and bud new ones ("connect the new seed too") | first `onGrow` |
| T7 | **Fuel & Charge** | low-fuel pump bubbles, stranded cars, place a station with street frontage on the 10 m lattice, fees are income, tow truck + push guy as the safety net | first refuel fee paid |
| T8 | **Free play** | recap: watch for jams (frustration bubbles), upgrade dirt→street→avenue, inspector/follow a car | tour done |

Branching note: T5 depends on the player's tech pick; T7 fires when the station
is unlocked regardless of order (a station-first player meets fuel trouble on
their own timeline — the stranded-car safety net keeps a stationless map alive
either way, per fuel.md §F1).

## 7. Savegame & tests

- **Savegame bump**: `tech = { points, unlocked, chosenOrder }` +
  `tutorial = { doneChapters, activeStep }` join the saved state; old saves
  (pre-tutorial) restore with the tech tree closed and everything unlocked
  (veterans aren't ambushed) but the ? button still offers the chapters.
- **Node tests** (`test/tutorial.test.mjs` / extend `tech.test.mjs`):
  milestone one-shot semantics, point granting + spending + prereq rejection,
  `gated=false` restores full tool lists, savegame round-trip of tech +
  tutorial progress. Chapter *triggers* are pure predicates — test them like
  growth's meter math.
- **Browser E2E**: fresh-profile boot shows T1, a planned drag commits a dirt
  road (mirrors the existing runtime-planned-drag pattern), the tree opens on
  the first milestone, unlocking street enables the tool, a station unlock
  allows a real placement click. Skip persists across a reload.

## 8. Milestones (build order)

- **M1 — Tech tree core**: `js/core/tech.js` + `milestones.js`, gating wired
  into hud/buildtools (`gated=false` in tests), savegame bump, tree panel.
  *Lands alone and is already useful as pure progression.*
  *(Partial 2026-12-31: `js/core/tech.js` core + `isUnlocked` gating + lock
  badges + the 🌱 tree dialog landed with the UI overhaul U5 — gating is
  wired but OFF until the tutorial activates it; `milestones.js`, the
  savegame bump and the point-granting engine are still M1 work.)*
- **M2 — Tutorial engine + T1–T4**: dialog, triggers, highlights, skip/resume,
  ? button. The tour works end-to-end on dirt only.
- **M3 — Unlock chapters + T6–T8**: street/curve/station/growth dialogs,
  camera glides, replays.
- **M4 — Polish**: milestone queue timing, dialog copy pass, "seen before"
  localStorage, help-chapter list.

## 9. Risks / open questions

1. **Gating vs existing tests**: every buildtool/service test must keep working —
   the `tech.gated=false` hook is load-bearing; assert tool lists in Node so a
   regression can't ship.
2. **Steps vs random seeds**: all step targets resolve from the live registry
   (district rects, portal positions, waiting-car poses). A step whose target
   can't resolve (e.g. no waiting car yet) must degrade to "watch the map"
   instead of stalling.
3. **Milestone spam on old saves / fast play**: one-shot flags + the 4 s queue;
   a veteran loading a mid-game save shouldn't see five toasts.
4. **Curve UX**: the curve chapter teaches wheel-while-drag *today*, but known
   issue #9 may rework curves into an explicit tool — sequence M3 behind that
   fix or write the copy against whichever ships first.
5. **Cost feedback (#7)**: T2 says "watch the budget" — the build-time cost
   preview should land with M2 at the latest, or the tutorial sells a UI that
   doesn't exist.
6. Scope guard: no new sim mechanics in the tutorial itself — it only *reads*
   state and fires dialogs. Everything it needs already exists in the core.
