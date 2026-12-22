# Road Planner

A static-web traffic simulator / road-building / lane-planner game built with
**three.js** and plain JavaScript ES modules. No build step, no dependencies to install.

**Design doc:** [`doc/plan.md`](doc/plan.md)

## Run it

Serve the folder with any static file server (ES modules need http://, not file://):

```
npx serve .
```

or `python -m http.server 8000`, then open the printed URL.

## Play (M1.5 build)

- Pick a road type in the left toolbar (Dirt $2/m · Street $8/m · Avenue $20/m · Highway $50/m)
- **Left-drag** on the ground to draw a road (45° snapping, endpoints snap to roads/grid)
- **Wheel while dragging** bends the road into a smooth curve (zoom is suspended
  during the drag; wheel up bulges right, wheel down left)
- Roads that cross existing roads auto-create junctions; endpoints that touch a road
  split it into a T-junction
- **Bulldoze** removes player roads (30% refund); district roads are locked
- A long **interstate** runs down the east side, the full length of the map and
  well away from the districts — it has **no district connections**: you build
  every access. Its off-map portals are the **only source of new cars**;
  through traffic flows from the start and waiting visitors queue at the
  portals until you connect them
- Every district starts **populated with permanent residents** — they circulate,
  park, and only leave the map via a portal trip
- Cars spawn in via the highway and pay you when they arrive — faster trips pay
  more. Watch the *Waiting* counter: that's demand you haven't connected yet.
  Unconnected demand shows up as **waiting cars with speech bubbles**
  (house/shop/factory/exit icons); cars crawling in traffic pop angry bubbles.
  Routed cars stay quiet.

## Tests

Core simulation logic is pure JS and runs in Node:

```
npm test          # smoke tests (routing, curves, network splitting, end-to-end trips)
node test/stress.mjs   # 20 sim-minutes: throughput, stability, perf
```

Browser test (headless Chromium, real mouse events, screenshots):

```
npm run test:browser
```
