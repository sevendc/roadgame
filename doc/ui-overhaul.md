# UI Overhaul — tool grammar, HUD layout, design system

> The UI grew tool-by-tool (road types, curve mode, one-way, replace, lots,
> inspector, zone tooltip, build bar, cost chip) and now has overlapping panels,
> inconsistent affordances and no shared visual language. This plan borrows the
> *ideas* from Cities: Skylines / Cities: Skylines II — explicit tool modes, a
> road-type picker shared by build and replace, contextual tool options and
> readable map overlays — but adapts them to Road Planner's small DOM HUD and
> mobile-first layout.

Status: **U0–U6 implemented (2026-12-31)** · Created 2026-12-30 · Related plans:
[plan.md](plan.md) M7, [tutorial.md](tutorial.md), [settings.md](settings.md),
[inspector.md](inspector.md), [growth.md](growth.md).

---

## 1. What Cities: Skylines does (research notes)

Sources:
- [Cities: Skylines Wiki — Roads](https://skylines.paradoxwikis.com/Roads)
- [Cities: Skylines II — Road Tools feature highlight](https://www.paradoxinteractive.com/games/cities-skylines-ii/features/road-tools)
- [Cities: Skylines II Wiki — Roads](https://cs2.paradoxwikis.com/Roads)
- [Cities: Skylines Wiki — Info views](https://skylines.paradoxwikis.com/Info_views)
- [Cities: Skylines User Manual (Steam)](https://store.steampowered.com/manual/255710)
- [Game Rant — How to Upgrade Roads (CS1)](https://gamerant.com/cities-skylines-how-to-upgrade-roads)
- [Game Rant — Change Road Direction (CS2)](https://gamerant.com/cities-skylines-2-change-road-directions)
- [GameSkinny — Change Direction of One Way Roads (CS2)](https://www.gameskinny.com/tips/cities-skylines-2-how-to-change-direction-of-one-way-roads)

### 1.1 Road building

| Idea | How CS1 / CS2 do it | Why it works |
|---|---|---|
| **Explicit draw modes** | Straight, Curved, Freeform and **Upgrade** (CS1); CS2 keeps tool modes and adds **Replace**, Grid, Parallel | The player always knows what the next click will do; drawing and editing never share hidden modifiers |
| **Road picker is the hub** | Pick a road type first (categories: small / medium / large / highway; one-way variants show an arrow), then pick the mode; the same picker feeds Upgrade/Replace | A road type is a reusable concept (build, replace, future upgrade) instead of duplicated per-tool lists |
| **Upgrade / Replace as a mode** | CS1 Upgrade lets you change any road to any other; CS2 Replace also changes road features. Cost is the price difference; downgrades are free | Players can reshape a district after the fact without bulldozing and re-drawing; interacts naturally with district-owned roads |
| **Direction by drag** | CS1 right-click on a one-way in Upgrade mode reverses it; CS2 click-hold-drag along the road sets flow direction | The direction is visual and confirmable before commit; no separate “flip” button needed |
| **Contextual tool options** | Tool options bar next to the road list: snapping toggles, elevation step (3 / 6 / 12 m), parallel mode, road guide with angle/elevation readout | Options belong to the active tool, not to a global settings menu; only relevant controls are visible |
| **Right-click cancels a step** | Every stage of road placement is cancelled by right-click; Esc closes menus | Low-friction escape grammar, consistency matters more than the specific key |
| **Progressive unlocking** | Road types are gated by milestones / development points; lock state lives on the road picker | New players are not shown 30 tools at once; locked cards advertise what comes next |
| **Clear bulldoze separation** | Bulldoze is its own always-available red action, not mixed into build categories | Destructive action has a distinct color/shape and cannot be confused with building |

### 1.2 UI generally

| Idea | How Cities: Skylines does it | Takeaway for Road Planner |
|---|---|---|
| **Category dock + sub-picker** | Bottom-center toolbar of categories (roads, zoning, districts, services, …); the active category opens its own row of items at the top of the dock | Separate *categories* from *items*: our 11-button column currently flattens both |
| **Contextual options panel** | Tool options sit above/next to the picker and change with the selected tool | Introduce a per-tool options strip instead of one long hint line |
| **Info views** | 36 overlays on the left (electricity, water, traffic, land value, …); some tools auto-open the relevant info view while placing a building | A small, scoped set of toggleable map layers (district zones, demand bubbles, congestion, fuel coverage) gives the map a “read mode” without adding new windows |
| **Status chrome** | Money, population, RCI demand bars, date/time speed controls sit in the bottom bar; pause/menu is separate | Keep city vitals persistent and compact; time controls are a compact cluster, not mixed with share/menu buttons |
| **Advisor + tutorial** | Chirper/advisor popups explain new tools; milestones unlock things | A small “What now?” affordance and unlock badges can carry the upcoming tutorial/tech tree |
| **Panel discipline** | Large info panels occupy a fixed screen region; picking something in the world replaces the current panel | Define fixed slots (inspector slot, modal layer) so panels never overlap |
| **Free camera / UI hide** | Free camera mode hides the UI completely; Esc returns | Offer a clean “hide UI” or auto-dim mode for taking nice screenshots |

**What we deliberately do NOT copy:** the 3D terrain/elevation tooling (bridges/tunnels are out of scope for v1, see `doc/plan.md` §12), zoning and city services, 30+ info views, Chirper, console shoulder-button modifiers, and dense nested icon-only menus. Our HUD must stay small, text-labeled and touch-friendly.

---

## 2. Current Road Planner UI audit

Files: `index.html`, `css/ui.css` (398 lines), `js/ui/hud.js` (173),
`js/ui/buildtools.js` (857), `js/ui/inspector.js` (294),
`js/ui/zoneTip.js` (77), `js/main.js` (516).

Existing surfaces:
- `#topbar`: Budget, Income, Trips, Avg trip, Cars, Waiting, `#timectl`
  (pause / 1× / 4× / 8× / Share). Small `#version` badge is in PR #15.
- `#toolbar`: 11 flat buttons — Select, Dirt, Street, Avenue, Highway, Curve,
  One-way, Replace, Station, Depot, Bulldoze.
- `#hint`: one long static sentence describing every control.
- `#cost`: live cost/validation chip above the hint.
- `#buildbar`: Undo / Done (top-right, only while building).
- `#replacebar`: target picker for Replace (top-right, under buildbar).
- `#inspector`: car / station panel (top-right).
- `#zonetip`: district hover tooltip (follows cursor).
- `#toast`: single toast (2.2 s).
- `#pausemenu`: pause overlay with Reset.
- `#sharemodal`: share-link fallback dialog.

Concrete problems:
1. **Flat tool list mixes levels of abstraction.** Road types (`dirt`,
   `street`, …), draw modes (`curve`), editing (`replace`), lots
   (`fuelStation`, `depot`) and actions (`select`, `bulldoze`) are all peers.
2. **Replace has two separate pieces of UI.** The button is in the toolbar,
   but its target type picker (`#replacebar`) lives on the opposite side of the
   screen from the road type buttons.
3. **Panel collisions.** `#replacebar` (`top: 58px; right: 12px`) and
   `#inspector` (`top: 64px; right: 12px`) occupy the same slot; opening the
   car inspector and switching to Replace overlaps them. `#buildbar` also lives
   in the top-right corner near the topbar.
4. **Feedback is duplicated and hardcoded.** Cost chip, hint, toast and tool
   titles each have their own position and copy. Mobile positions are hardcoded
   (`#cost` 156 px, `#replacebar` 185 px, `#hint` 120 px) and the wrapped
   toolbar + wrapped topbar leave very little canvas at 390×844.
5. **No visual tokens.** Colours (`rgba(16,22,28,0.85)`, `#5b9bd5`, …) are
   repeated ad hoc; there is no shared radius, shadow, focus ring, z-index
  scale or component class. Modal styles are duplicated.
6. **Tool state is implicit.** `hud.tool` is one string; `body.building` /
   `body.replacing` drive layout; Replace target lives in a closure in
   `hud.js`; nothing is pure/Node-testable.
7. **No shared dialog system.** `#sharemodal`, `#pausemenu`, future
   `#propdialog` (settings.md), tech tree and tutorial dialogs each need the
   same backdrop/Esc/focus/pointer-isolation behavior.
8. **Escape is inconsistent.** Esc ends a road chain, but until PR #14 did not
   leave a tool; the car inspector close button says “Close (Esc)” while Esc
   only exits Follow. The pause menu, share modal and future dialogs have no
   shared Esc hierarchy.
9. **No information layers.** Only the district hover chip exists; congestion
   (`edge.cong`), demand, fuel stations and growth state are not viewable as
   map layers even though the data exists.
10. **Touch is a second-class layout.** A bottom wrap of 11 buttons plus
    topbar, hint, cost, buildbar and replacebar is cramped; hover-only
    `zonetip` does nothing on touch.
11. **Tests depend on current selectors.** `test/browser.test.mjs` and many
    ad-hoc scripts query `#toolbar button[data-tool="…"]`, `#buildbar button`,
    `#hint`, `#cost`, `#version`, `#inspector`. Reorganise the DOM but keep
    these hooks (or update tests in the same change).

---

## 3. Design principles

1. **Map first, chrome second.** Persistent chrome is compact and grouped;
   everything else appears only for the active tool or selection.
2. **One tool, one mode, one picker.** The active tool is always explicit in
   the UI (label + accent), and its picker/options are adjacent to it.
3. **Same road type card everywhere.** Build and Replace use the same road
   type data and card component; a future upgrade flow reuses it again.
4. **Feedback lives next to the cursor/tool.** Cost, validity reason, direction
   arrow and preview all update live at the bottom feedback strip; toasts are
   for events, not validation.
5. **Fixed slots, no collisions.** Every panel has an owned screen region at
   each breakpoint. If two would want the same slot, one yields (e.g. picking a
   car leaves build mode and hides the road tray).
6. **Pure tool model, thin DOM.** Tool state and legacy tool mapping live in a
   pure module so behavior is Node-testable; `hud.js` only projects it.
7. **Progressive disclosure.** Locked/unimplemented tools are visible as
   locked cards (with a lock badge) rather than silently absent — this is where
   the planned tech tree plugs in.
8. **Don’t break the simulation.** UI changes never alter `traffic.js`,
   `demand.js`, `growth.js` or `roadgraph.js` behavior; they consume existing
   getters and hooks.

---

## 4. Proposed information architecture

### 4.1 Desktop layout (≥ 1024 px)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Budget $8,000  Income +$120/min  Trips 42  Avg 1:12  Cars 37  Wait 3     │  #topbar (vitals)
│             [⏸][▶][4×][8×]   [⧉ Share] [⚙] [🌱 2]   v0.1.0               │  time + secondary actions
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│   MAP CANVAS                                              ┌───────────────┐ │
│                                                             │ Inspector     │ │  #inspector slot
│                                                             │ car/station/  │ │  (right side, fixed)
│                                                             │ building        │ │
│                                                             └───────────────┘ │
│                                                                              │
│                    ┌──────────────────────────────────────────┐             │
│                    │ Replace with · ┌────────┐┌────────┐ …  │             │  #tool-tray
│                    │ ▬ Dirt  ▬▬ Street  ▬▬ Avenue  ▬▬ High-  │             │  (contextual picker)
│                    │ → One-way                         $5/m  │             │
│                    ├──────────────────────────────────────────┤             │
│                    │ Draw mode: [Straight] [⌒ Curve]        │             │  #tool-options
│                    │ Action:    [Build] [⟳ Replace]         │             │
│                    └──────────────────────────────────────────┘             │
│                  $640 · 120 m · Street 12 s   (or red reason)               │  #feedback strip
│  [✋ Select]  [🛣 Roads]  [⛽ Lots]  [⛔ Bulldoze]                         │  #tool-dock
└──────────────────────────────────────────────────────────────────────────────┘
```

- Topbar is one or two compact rows: city vitals on the left/centre, time
  controls as a segmented group, then secondary actions (Share, ⚙ Settings,
  🌱 Unlocks, version). `+$120/min` is colored by sign.
- The **tool dock** is the only persistent action bar. It has four
  categories plus Select: `Select`, `Roads`, `Lots`, `Bulldoze`
  (Build is the default inside Roads).
- Choosing `Roads` opens the **tool tray** above the dock with road type
  cards; the selected road type is highlighted. A second row inside the tray
  holds the road options: draw mode (Straight / Curve) and action
  (Build / Replace). Choosing `Replace` reuses the same card list as the
  replacement target and switches the header to “Replace with”; no second
  picker panel exists.
- `Lots` opens the tray with Station / Depot cards (locked cards show 🔒 +
  unlock hint; Depot keeps its existing first-station unlock).
- The **inspector** lives in its own right slot. Opening an inspector (car or
  station) sets the tool to Select and hides the build tray; closing it (× or
  Esc) returns to idle Select. This fixes the current overlap and gives a
  single rule for “clicked something in the world”.
- The **feedback strip** is directly above the tool dock (or above the tray
  when shown): `$cost · length`, validation reason, and a short contextual
  hint with `<kbd>` keycaps. It replaces the current `#cost` + `#hint` wall of
  text. Undo/Done are small pill buttons at the right end of this strip while a
  build/chain is active.

### 4.2 Compact / touch layout (≤ 720 px)

```
┌──────────────────────────────────────┐
│ Budget $8,000  +$120/min  Trips 42 │  compact topbar (2 lines max,
│ [⏸][▶][4×]            [☰] [v0.1.0] │  secondary items in ☰ menu)
├──────────────────────────────────────┤
│                                      │
│              MAP CANVAS             │
│                                      │
│  ┌────────────────────────────────┐ │
│  │ Inspector / details (sheet)   │ │  dismiss with × / Esc / swipe
│  └────────────────────────────────┘ │
│  ┌────────────────────────────────┐ │
│  │ Street ▾ · [Straight][Curve]  │ │  tray: horizontal scroll row of
│  │ [Dirt][Street][Avenue][Highway]│ │  road cards + mode toggle
│  │ [One-way] [⟳ Replace]         │ │
│  └────────────────────────────────┘ │
│  $640 · or reason                  │  feedback
│ [Select][Roads][Lots][Bulldoze]    │  dock (large tap targets)
└──────────────────────────────────────┘
```

- Topbar keeps Budget, Income, Trips (the always-relevant stats) and time
  controls; Cars/Avg/Waiting move into an expandable stats popover or the
  paused panel. The `☰` menu holds Share / Settings / Unlocks / Reset.
- Tool tray becomes a horizontally scrollable row of road cards; road
  options are a compact segmented row. The Replace target picker is the same
  strip (no top-right `#replacebar`).
- Inspector is a bottom sheet above the tray; picking a car/station closes the
  tray.
- Zone tooltip on touch: tap a district to toggle the chip at the top of the
  screen (no hover); tap elsewhere dismisses it.
- All controls ≥ 40 px touch target, `env(safe-area-inset-*)` respected.

### 4.3 Fixed slots and z-index

| Slot | Desktop position | Mobile | z-index |
|---|---|---|---|
| `#zoneTip` (world hover chip) | near cursor | top-center chip | 5 |
| `#topbar` | top center | top | 10 |
| `#toolDock` | bottom center | bottom | 10 |
| `#toolTray` | above dock | above dock | 11 |
| `#feedback` (cost + hint) | above tray/dock | above tray | 11 |
| `#inspector` | right top (below topbar) | bottom sheet above tray | 12 |
| `#toastStack` | top center below topbar | below topbar | 20 |
| `#tutorial` | bottom center above feedback | same | 25 |
| `#modalRoot` (share/settings/tech tree) | full-screen backdrop | full-screen | 30 |

Rule: only one modal at a time; modals swallow pointer events and hotkeys;
the inspector and tool tray are mutually exclusive.

---

## 5. Tool model

### 5.1 Pure state (`js/ui/toolModel.js`, new)

```js
// proposed
export function createToolState() {
  return {
    category: 'road',   // 'select' | 'road' | 'lot' | 'bulldoze'
    roadType: 'street', // dirt | street | avenue | highway | oneway
    drawMode: 'straight', // straight | curve
    action: 'build',    // build | replace
    lotType: null,      // fuelStation | depot
  };
}
export function legacyTool(s) {
  if (s.category === 'road') {
    if (s.action === 'replace') return 'replace';
    if (s.drawMode === 'curve') return 'curve';
    return s.roadType;
  }
  if (s.category === 'lot') return s.lotType;
  return s.category; // select | bulldoze
}
```

- `hud.tool` stays the legacy string consumed by `buildtools.js`,
  `zoneTip.js` and tests (`street`, `curve`, `oneway`, `replace`,
  `fuelStation`, `depot`, `bulldoze`, `select`), so the simulation and
  pointer code need no rewrite.
- `hud.replaceType` is derived from `roadType` when `action === 'replace'`.
- Lock state comes from a future `tech.isUnlocked(key)` predicate (see
  [tutorial.md](tutorial.md)); until it lands all tools are unlocked except
  Depot's existing first-station rule. Locked cards stay visible with 🔒 and
  open the tech tree on click.
- Node tests (`test/toolModel.test.mjs`): category/action transitions, legacy
  mapping, lock gating, default state.

### 5.2 Road type card data

Use `ROAD_TYPES` from `js/data/roads.js` as the single source:

| Card | Icon / paint | Rate | Lanes | Notes |
|---|---|---|---|---|
| Dirt | speckled brown swatch | $2/m | 1+1 | cheap, slow, trucks avoid |
| Street | grey swatch | $8/m | 1+1 | standard street |
| Avenue | dark swatch + median | $20/m | 2+2 | wider, faster |
| Highway | dark wide swatch | $50/m | 2+2 | fastest, no intersections (future) |
| One-way | → chevrons | $5/m | 1 → | flow = draw direction |

Each card renders: lane mini-diagram (CSS bars/arrow), name, `$X/m`, one-line
tag. A compact card is used in the tray; a richer card (speed, width,
description) is used in tooltips / the road info strip. Replace mode shows
the same cards with a “Replace with” header and a lock/edit badge for district
roads.

### 5.3 Interaction grammar

- **Left-drag / click-chain** draws the active road type (existing behavior).
- **Curve** is a draw mode of the road tool (not a separate road type):
  selecting Curve + Street maps to the existing `curve` tool (street arc). In a
  future slice all road types except dirt can bend (plan.md M7).
- **Replace**: select a road card, switch Action to Replace, hover a segment to
  preview, click to replace, drag along it to set one-way direction (already
  implemented in PR #16). Locked district roads are editable and stay locked.
- **Right-click** cancels the pending step (existing); **Esc** hierarchy:
  1. close modal/dialog
  2. exit Follow (inspector, per I3)
  3. cancel drag / replace pick / chain
  4. leave construction mode → Select (PR #14)
  5. close inspector panel if open
- **Space** toggles pause unless a modal or text input has focus.
- **Wheel** bends only in Curve mode; otherwise it zooms (already done).
- **Clicking a car/station** in Select opens the inspector and hides any
  construction tray. Clicking a building is reserved for M6 building inspector.

---

## 6. Feedback and notifications

- **Unified feedback strip** (`#feedback`, replaces `#cost` + most of
  `#hint`):
  - while previewing: cost + length + road type (e.g.
    `$960 · 120 m · City street`), or the validation reason in danger color;
  - while replacing: `City street → One-way street · $0` or
    `Already One-way street`;
  - while chaining: `$320 · total $640`;
  - while station/depot tool: `$1,500` / `$2,000`, reason when invalid;
  - idle: a short one-line tool hint with `<kbd>` keycaps
    (`Drag to build · Click to chain · Right-click cancel · Esc exit`), not the
    current wall of text.
- **Toast stack** (`#toastStack`): max 3 visible, newest at bottom (or top),
  2.5–4 s, variants `info` / `warn` / `error`, `role="status"`. Used for
  events (growth, bud, station built, not enough budget) instead of live
  validation. Tutorial milestone toasts use the same queue (per tutorial.md).
- **Selection/tool status**: the active tool card and tool dock button carry
  the accent border; the replace mode shows a small `REPLACE` tag in the tray
  header so the user can never mistake a build gesture for an edit gesture.

---

## 7. Map layers / “info views” (scoped)

Borrow the CS info-view *idea* with a small, data-backed set:

- `#layersBtn` (eye icon) in topbar opens a popover with toggles:
  - **District zones** (default on) — existing translucent cell patches.
  - **District labels & growth bars** (default on).
  - **Demand bubbles** (default on).
  - **Traffic congestion** (off by default) — color road overlays from
    existing `edge.cong` (traffic.js `updateCongestion`, 0..1), green→red.
  - **Fuel & service** (off by default) — station/depot lot highlights and
    future tow/fuel coverage (service.js data).
  - **Selected route** (auto when a car is selected).
- Hovering a district keeps `#zonetip`; on touch, tapping a district toggles
  the chip.
- Future layers can be added as pure overlay builders without changing the
  tool layer. This directly supports the “areas of influence” wish from play
  testing (building/service influence layers) without committing to a full
  building inspector yet.

---

## 8. Dialogs, settings and progression hooks

- New `js/ui/dialog.js` (proposed): one modal root (`#modalRoot`), API
  `open({ id, title, content, className, onClose })`, shared backdrop,
  focus-trap, Esc close, click-backdrop close, `aria-modal="true"`, and
  pointer/hotkey isolation.
- Consumers:
  1. Share fallback dialog (existing `#sharemodal` → dialog shell).
  2. Pause menu / Reset (existing `#pausemenu` → compact dialog or popover).
  3. ⚙ Properties (settings.md S1) — new topbar button.
  4. 🌱 Tech tree (tutorial.md) — new topbar button with a badge when points
     are available; locked road cards open it focused on that node.
  5. Tutorial chapter dialogs (tutorial.md) — bottom-centre card slot, not a
     full modal, so the map stays visible.
- Topbar secondary actions: `⧉ Share`, `⚙ Settings`, `🌱 Unlocks`, version
  badge. Primary vitals stay left of them.
- The pause overlay stops being a separate floating panel: pausing shows a
  compact “PAUSED” pill over the time controls plus the reset action in the
  menu dialog.

---

## 9. Visual design system

Add CSS custom properties at the top of `css/ui.css` and use them everywhere:

```css
:root {
  --bg-panel: rgba(16, 22, 28, 0.88);
  --bg-elevated: rgba(28, 38, 48, 0.95);
  --bg-button: rgba(40, 52, 64, 0.7);
  --border: rgba(255, 255, 255, 0.10);
  --border-strong: rgba(255, 255, 255, 0.18);
  --text: #e8ecf0;
  --text-bright: #f2f5f7;
  --muted: #9aa7b2;
  --dim: #7c8892;
  --accent: #5b9bd5;
  --accent-bg: #2f4a63;
  --success: #6fcf8e;
  --success-bg: #2f5a3a;
  --warn: #ffb44d;
  --danger: #ff6a5a;
  --danger-bg: rgba(90, 47, 47, 0.92);
  --inspect: #35e0ff;
  --road-dirt: #8a6f4d;
  --road-street: #555e66;
  --road-avenue: #3d454d;
  --road-highway: #2b3238;
  --road-oneway: #50585f;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --space-1: 4px; --space-2: 6px; --space-3: 8px; --space-4: 12px; --space-5: 16px;
  --z-world: 5; --z-hud: 10; --z-tray: 11; --z-panel: 12;
  --z-toast: 20; --z-tutorial: 25; --z-modal: 30;
}
```

Shared component classes (replacing ad-hoc duplicated rules):
- `.hud-panel` — panel background, border, blur, radius, shadow.
- `.hud-btn` — default button; modifiers `.is-active`, `.is-primary`,
  `.is-danger`, `.is-disabled`.
- `.hud-chip` — small status/cost/tooltip chips (cost, zoneTip, lock badge).
- `.kbd` — keyboard keycap styling for hints.
- `.tool-card` — road/lot card (swatch/lane diagram, name, price, tag, lock).
- `.segmented` — Straight/Curve, Build/Replace, speed controls.
- `.dialog-backdrop` / `.dialog` — modal shell.

Style rules:
- Same dark slate panels, muted blue-grey text, blue accent and green
  confirm/danger red from today’s HUD — the overhaul unifies, it doesn’t
  rebrand.
- 12 px base UI type, 11 px uppercase labels, 14 px key numbers, tabular
  numbers on all stats/costs.
- Focus-visible ring (`outline: 2px solid var(--accent); outline-offset: 2px`).
- Active tool card gets a 2 px accent border + tinted background; locked card
  is dimmed with a lock glyph.
- Icons stay as text glyphs + short labels for v1 (no icon font/SVG library
  dependency); road swatches are tiny CSS lane diagrams.

---

## 10. Architecture and files

| File | Change |
|---|---|
| `index.html` | Static skeleton: topbar, tool dock container, tool tray container, feedback strip, inspector slot, toast stack, modal root. Keep IDs used by tests where practical (`#topbar`, `#toolbar`, `#hint`, `#version`, `#toolbar button[data-tool]`). |
| `css/ui.css` | Tokens, shared classes, layout slots, responsive rules; remove duplicated rgba values; fix 720px breakpoint and add 480/1024 rules. |
| `js/ui/toolModel.js` (new, pure) | Tool state, legacy mapping, lock predicate hook; Node-testable. |
| `js/ui/hud.js` | Render dock + tray from `toolModel`; road/lot cards; feedback strip; toast stack; keep `setTool`, `setCost`, `setReplaceType`, `tool` getters compatible. |
| `js/ui/buildtools.js` | Mostly unchanged (still reads `hud.tool`); adapt cost/hint calls to `hud.setFeedback` alias; ensure Esc/replace paths work. |
| `js/ui/inspector.js` | Own panel slot; close on ×/Esc; picking forces Select; no overlap with tray. |
| `js/ui/zoneTip.js` | Shared chip styles; touch tap toggle; hidden while a tool tray is open. |
| `js/ui/dialog.js` (new) | Shared modal system for share/settings/tech tree. |
| `js/main.js` | Wire tool change → camera/cancel, dialog actions, future settings/tech tree stores; expose `__game.ui` debug helpers. |
| `test/browser.test.mjs` | Keep selector aliases or update selectors; add layout/no-overlap and Esc tests. |
| `test/toolModel.test.mjs` (new) | Pure tool state tests. |
| `test/shot-ui.mjs` (new, ad-hoc) | Screenshot matrix across viewports/tools. |

Constraints to preserve:
- No build step, no framework, no external UI library.
- `js/core/` stays three.js-free and UI-unaware.
- Simulation APIs unchanged; UI only reads existing getters/hooks.
- Existing tests and ad-hoc scripts that reference `#toolbar button[data-tool]`,
  `#buildbar`, `#hint`, `#cost`, `#inspector`, `#version` keep working until
  updated together.

---

## 11. Phased implementation

### U0 — Design tokens + layout slots (no behavior change)
- Add CSS variables and shared panel/button/chip classes; replace hardcoded
  colours in `css/ui.css`.
- Give `#inspector` its own slot so it cannot overlap `#replacebar`/`#buildbar`;
  move version/share/settings placeholders.
- Acceptance: pixel look close to current; no overlapping elements at
  1280×800 / 390×844; all existing tests pass.

### U1 — Grouped tool dock + shared road picker
- Add `js/ui/toolModel.js` + tests.
- Replace flat 11-button toolbar with `Select / Roads / Lots / Bulldoze` dock.
- Road tray: road type cards (Dirt, Street, Avenue, Highway, One-way),
  `Straight / Curve` mode, `Build / Replace` action. Lots tray: Station,
  Depot. Reuse the same road cards in Replace mode; delete `#replacebar`.
- Keep legacy `hud.tool` strings and `data-tool` attributes on cards for
  buildtools/tests (`data-tool="street"`, `data-tool="oneway"`,
  `data-tool="replace"`, etc).
- Acceptance: all current actions reachable in ≤ 2 clicks from the dock; Esc
  and active-tool toggle return to Select; Replace target picker lives in the
  tray.

### U2 — Feedback strip, hints, toast stack
- Merge `#cost` + `#hint` into `#feedback`; concise per-tool hints with
  `<kbd>`; show segment cost/length/type, chain total, over-budget and
  validation reason.
- Stack notifications; keep single-toast API as wrapper.
- Acceptance: no feedback text clipped at 390 px; cost chip always reflects the
  current preview; browser tests updated/kept green.

### U3 — Inspector slot + selection/Esc rules + undo hooks
- Picking car/station switches to Select set, hides tray, focuses panel;
  Esc closes panel when not following.
- Reserve inspector slot for M6 buildings; keep the ring/route overlay off the
  panel area.
- Optional: global undo stack for build/bulldoze/replace; buildbar Undo uses it.

### U4 — Responsive/touch pass + accessibility *(done 2026-12-31)*
- Compact topbar, horizontally scrollable road tray, bottom-sheet inspector,
  touch zone tip; focus-visible states, `aria-pressed` on tool buttons,
  `role=status` for toast/feedback.
- **Measured slots**: hud.js publishes `--topbar-h` / `--tool-area-h`
  (ResizeObserver on `#topbar`/`#tool-area`) — the mobile toast/pause menu
  clear the *wrapping* topbar with it and the inspector bottom-sheets above
  the tool area with it, so no fixed pixel guesses.
- **Breakpoints**: ≤1024 tablet (compact topbar, scrollable `.card-row`,
  40px cards), ≤720 phone (everything from before + ≥40px touch targets on
  dock/tray/buildbar, inspector as bottom sheet), and a landscape-phone rule
  `(max-width: 920px) and (max-height: 500px)` — the 844×390 acceptance row
  was unreachable with a width-only query (one-row dock, one-row topbar,
  right-side inspector, tags hidden on road cards).
- **Touch zone tip** (zoneTip.js): tapping a district pins the chip
  top-center (clear of the measured topbar + toast slot); tapping the same
  district or empty ground dismisses; tool changes unpin (main.js
  onToolChange → `zoneTip.hide()`, forward-declared before createHUD to dodge
  the TDZ at boot).
- **A11y**: `aria-pressed` mirrors `.active` on dock buttons, road/lot cards,
  Straight/Curve modes, the Replace toggle and the speed buttons;
  `role="status"` on `#toast` + `#feedback`; `role="dialog"` + labels on the
  inspector and properties panels; `prefers-reduced-motion` kills the
  transitions.
- **Tests**: browser.test.mjs §17 — pairwise bounding-box overlap check of
  the fixed slots at 1280×800 *and* 390×844 (idle / roads tray / car
  inspector states), tray scrollability, ≥40px touch targets, aria-pressed +
  live-region assertions, Esc-returns-to-Select. `test/shot-ui.mjs` captures
  the remaining §12 viewports (1920×1080, 768×1024, 844×390). Note: a fresh
  boot starts in build mode (`hud.setTool('street')`) — tests must select
  Select before clicking Roads.

### U5 — Shared dialog system + settings/tech-tree/tutorial hooks *(done 2026-12-31)*
- **`js/ui/dialog.js`**: one backdrop + one dialog at a time (§4.3), Esc / ✕ /
  click-backdrop close, basic focus trap + focus restore, `aria-modal`, and
  capture-phase keydown isolation — buildtools/inspector/Space hotkeys never
  fire underneath an open dialog (typing in the share textarea still works:
  swallowing propagation never calls preventDefault).
- **Migrations**: the share fallback dialog and the ⚙ Properties panel render
  in the shell now (ids `#sharemodal` / `#propdialog` land on the backdrop, so
  all descendant CSS selectors and tests keep working; properties dropped its
  own title row + Esc handler). The pause overlay became a compact
  "PAUSED · Reset" pill anchored under the time controls (§8); `#pausemenu` /
  `#resetbtn` ids unchanged.
- **Toast stack**: `#toast` is a stack now — max 3 visible, newest last,
  `info` / `error` variants, auto-expire ~2.6 s; `hud.toast(msg, isError)`
  API unchanged so every existing call site (buildtools, growth events,
  share copy) feeds the stack. Live validation still goes to the cost chip.
- **Tech-tree hook** (`js/core/tech.js`, tutorial.md M1 core — pure, Node-
  tested in `test/tech.test.mjs`): `{ points, unlocked, chosenOrder }` +
  `isUnlocked(key)` + `gated` flag (defaults OFF; only the future tutorial
  turns it on, so normal play and existing suites are untouched). hud.js
  reads the predicate for road/lot cards, the Curve mode and the Replace
  toggle: locked cards dim + 🔒 and clicking one opens the 🌱 tree focused on
  that node; unlocking re-enables instantly (`hud.applyGating()`). The 🌱
  topbar button opens the tree dialog (badge when points are available).
  Node cards: icon + one-liner + "Unlock (1 pt)" / "needs X first"; free
  tools listed as yours; prereqs are the spine (street → avenue → highway;
  curve/oneway/replace need street; station independent).
- **Tutorial card slot**: `#tutorial` reserved above the feedback strip
  (hidden until tutorial.md's engine lands).
- **Tests**: browser.test.mjs §18 (stack cap + variants + order, aria-modal,
  backdrop-click close, gating off → no locks, gating on → locks with free
  dirt, locked-card click opens the tree focused, unlock re-enables, Esc
  closes only the dialog). `test/tech.test.mjs` added to `npm test` (gating
  defaults, spend/prereq rejection, JSON round-trip).
- Note for tests: a fresh boot starts in build mode — click Select before
  Roads. The tech dialog snapshot is taken at open (no milestone events yet);
  re-open it after earning a point.

### U6 — Layers / info views + polish *(done 2026-12-31)*
- **👁 Layers popover** (`js/ui/layers.js`): five session-only toggles wired
  to renderer hooks — District zones + Labels & growth bars
  (`citymesh.setZonesVisible/setLabelsVisible`, flags survive
  `refreshDistricts` rebuilds via tagged meshes), Demand bubbles
  (`bubbles.setEnabled` fully hides the sprite pool), **Traffic congestion**
  and **Fuel & service** (both default off). Anchored under the measured
  topbar height, click-outside/Esc closes (Esc capture-phase stops
  propagation so buildtools never sees it), rows carry `aria-pressed`.
- **Congestion heatmap** (`js/render/congestion.js`): one translucent band per
  edge *direction* riding lane 0 between the junction pads, vertex-colored
  green→amber→red by the live `edge.cong` EMA. Band topology rebuilds only
  with the network (rebuildNetwork / onGrow / onBud hooks, re-sampling
  terrain heights); colors refresh in place every 0.5 s (attribute update,
  no geometry churn). Pure parts (`congColor`, `slicePath`,
  `congestionStrips`) are Node-tested in `test/congestion.test.mjs`.
- **Fuel & service highlights** (`js/render/fuelLayer.js`): a soft oriented
  quad per station/depot lot (amber fuel / teal depot) using the lot basis
  from `service.js` (`lotBasis` + `FOOT_EX/EZ` now exported). Rebuilds
  lazily in `tick()` when the registry moves — one call per frame, no extra
  wiring in placement/bulldoze paths.
- **Help overlay**: topbar `?` opens a keybindings dialog on the shared
  shell (camera / tools / simulation groups, `.kbd` keycap styling — new
  shared class per §9).
- **UI hide / screenshot mode**: `H` toggles `body.ui-hidden`
  (`#hud` visibility), toast explains it; `H` or `Esc` restores. While a
  dialog is open the dialog shell swallows both, so a modal can't be
  hidden under.
- **Tests**: browser.test.mjs §19 (bands built for the network, defaults,
  zone/bubble/congestion toggles verify tagged-mesh visibility in the live
  scene, fuel layer empty without stations, help dialog rows + Esc, H/Esc
  hide cycle). `npm test` chain includes `congestion.test.mjs`.

*(U0–U6 complete — the overhaul is done; future UI work is feature-driven.)*

---

## 12. Verification and test matrix

Screens (Playwright screenshots via `test/shot-ui.mjs`, into gitignored
`test/shots/`):

| Viewport | States |
|---|---|
| 1280×800 desktop | Select idle, Roads tray (each type), Curve mode, Replace preview, Lots tray, car inspector, station inspector, paused, share dialog, future settings dialog |
| 1920×1080 desktop | Roads tray + inspector open; topbar spacing |
| 768×1024 tablet | compact topbar + tray + inspector sheet |
| 390×844 phone portrait | topbar, road tray scroll, replace preview, inspector sheet, zone tip, pause |
| 844×390 phone landscape | toolbar + tray + feedback all visible without clipping |

Automated checks:
- `test/toolModel.test.mjs` — pure state transitions + legacy mapping + lock.
- `test/buildtool.test.mjs` — existing pointer flow unchanged; Replace flow
  still passes.
- `test/browser.test.mjs` — boot, version badge, real road build, Replace
  district road, Esc returns to Select, inspector opens/closes, no overlapping
  bounding boxes for fixed slots at 1280×800 and 390×844.
- `npm test` must remain green after every phase.

---

## 13. Open questions for the owner

1. **Bottom dock vs left column:** CS-style bottom dock is familiar and frees
   the left edge for future panels; confirm we move from the current left
   column (affects muscle memory).
2. **Replace as mode inside Roads vs its own dock category:** the plan puts it
   inside Roads (CS-style, one shared road picker); confirm you want it there
   instead of a top-level `⟳ Replace` button.
3. **Curve semantics:** Curve as a draw mode applying to all road types
   (eventually) vs only Street as today; the plan assumes a `Straight | Curve`
   mode inside Roads with Curve currently mapping to the Street arc.
4. **Tech-tree gating:** should Replace be unlocked from the start or behind
   the first tutorial unlock? The plan puts a single `tech.isUnlocked('replace')`
   hook on road cards; no gating exists until the tutorial module lands.
5. **Info layers scope:** congestion + district/bubble/fuel toggles for v1; do
   you want more (e.g. growth potential, building influence radii) before M5?
6. **Mobile topbar stats:** hide Cars/Avg/Waiting under a stats button in
   portrait, or keep a horizontal scroll row?

---

## 14. References

- Cities: Skylines Wiki — Roads:
  https://skylines.paradoxwikis.com/Roads
- Cities: Skylines II — Feature Highlight #1: Road Tools:
  https://www.paradoxinteractive.com/games/cities-skylines-ii/features/road-tools
- Cities: Skylines II Wiki — Roads: https://cs2.paradoxwikis.com/Roads
- Cities: Skylines Wiki — Info views:
  https://skylines.paradoxwikis.com/Info_views
- Cities: Skylines User Manual (Steam):
  https://store.steampowered.com/manual/255710
- Game Rant — How to Upgrade Roads:
  https://gamerant.com/cities-skylines-how-to-upgrade-roads
- Game Rant — How to Change Road Direction in Cities Skylines 2:
  https://gamerant.com/cities-skylines-2-change-road-directions
- GameSkinny — Cities Skylines 2: How to Change Direction of One Way Roads:
  https://www.gameskinny.com/tips/cities-skylines-2-how-to-change-direction-of-one-way-roads
- Steam Community — upgrading/one-way direction discussion:
  https://steamcommunity.com/app/949230/discussions/0/5540051992995154749
