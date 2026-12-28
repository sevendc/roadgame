// ad-hoc diagnostic (not part of any suite): on the real testmap, place a
// station and simulate 10 sim-minutes with the main.js step order; count
// low-fuel reroutes, completed refuels (fees), and strandings.
import { createMapNetwork } from '../js/data/maps/testmap.js';
import { createDistricts } from '../js/core/districts.js';
import { TEST_MAP } from '../js/data/maps/testmap.js';
import { buildGraph } from '../js/core/roadgraph.js';
import { createFleet, trafficStep } from '../js/core/traffic.js';
import { createDemand, demandTick, seedResidents } from '../js/core/demand.js';
import { createEconomy } from '../js/core/economy.js';
import { createService, canPlaceStation, placeStation, serviceTick, serviceFuelArrive } from '../js/core/service.js';

const districts = createDistricts(TEST_MAP);
const net = createMapNetwork(districts);
let graph = buildGraph(net);
const fleet = createFleet();
const dem = createDemand(TEST_MAP, districts);
seedResidents(dem, net, graph, fleet, TEST_MAP.residentsPerDistrict);
const econ = createEconomy(20000);
const service = createService();

// find a valid station spot on the lattice
let placed = null;
outer:
for (let x = -400; x <= 400; x += 10) {
  for (let z = -400; z <= 400; z += 10) {
    const v = canPlaceStation(net, x, z, []);
    if (v.ok) {
      placed = placeStation(service, net, x, z, v.anchorPt);
      console.log(`station placed at (${x},${z}), anchor (${v.anchorPt.x},${v.anchorPt.z})`);
      break outer;
    }
  }
}
if (!placed) { console.log('NO VALID SPOT FOUND'); process.exit(1); }
graph = buildGraph(net); // rebuild like main.js

const buildings = [];
let reroutes = 0, refuels = 0, strands = 0, fees = 0;
const DT = 1 / 30;
for (let i = 0; i < 10 * 60 * 30; i++) {
  demandTick(dem, net, graph, fleet, DT);
  const beforeStops = new Set();
  for (const c of fleet.cars) if (c.fuelStop) beforeStops.add(c.id);
  serviceTick(service, fleet, graph, net, econ, DT);
  for (const c of fleet.cars) if (c.fuelStop && !beforeStops.has(c.id)) reroutes++;
  const f0 = econ.fuelEarned;
  trafficStep(fleet, graph, DT, {
    onArrive: () => {},
    onFuelArrive: (car, edge, lane) => { refuels++; serviceFuelArrive(service, fleet, car, edge, lane); },
    onBlocked: () => {},
  });
  if (econ.fuelEarned > f0) fees++;
  // count new strandings
  for (const c of fleet.cars) if (c.mode === 'stranded') { if (!c._counted) { c._counted = true; strands++; } }
}
console.log(`10 sim-min: fleet=${fleet.cars.length} reroutes=${reroutes} refuelArrivals=${refuels} feesPaid=${fees} fuelEarned=$${econ.fuelEarned.toFixed(0)} strands=${strands}`);
const lowFuel = fleet.cars.filter((c) => c.fuel !== undefined && c.fuel < 0.25).length;
console.log(`end: cars below 25% fuel: ${lowFuel}, refuelDestNode set: ${fleet.cars.filter((c) => c.refuelDestNode).length}`);
const fuels = fleet.cars.map((c) => (c.fuel ?? 1).toFixed(2)).join(' ');
console.log(`fuels: ${fuels}`);
