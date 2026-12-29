// Economy: budget, trip payouts, rolling income stats. Pure JS. See doc/plan.md §7.

export function createEconomy(budget) {
  return {
    budget,
    spent: 0,
    earned: 0,
    trips: 0,
    tripTimeSum: 0,
    events: [],       // { t, amt, kind? } for income/min (sim time); kind
                      // splits service income ('fuel', later 'tow') from fares
    simT: 0,
    fuelEarned: 0,    // fuel.md F2: refuel/charge fees (station income)
    towEarned: 0,     // fuel.md F4: depot tow fees (depot income)
    // growth feed (G2, doc/growth.md §4): completed trips that CROSSED a
    // zone boundary fill the destination district's growth meter (ambient
    // self-loops don't — an unconnected district must not grow on its own
    // loops). nodeArrivals tallies per destination node so growth knows
    // which anchor the traffic actually came through.
    arrivals: new Map(),     // destDistrict name → count since last drain
    nodeArrivals: new Map(), // dest node key → count since last drain
  };
}

export function tickEconomy(econ, dt) {
  econ.simT += dt;
}

export function charge(econ, amount) {
  if (amount > econ.budget) return false;
  econ.budget -= amount;
  econ.spent += amount;
  return true;
}

export function refund(econ, amount) {
  econ.budget += amount;
  econ.spent -= amount;
}

// Service income (fuel.md): refuel fees now, tow fees later. Splits from trip
// fares into kind-specific counters; events carry the kind for the income
// graph to break down later.
export function earn(econ, amount, kind = 'trip') {
  econ.budget += amount;
  econ.earned += amount;
  if (kind === 'fuel') econ.fuelEarned = (econ.fuelEarned ?? 0) + amount;
  if (kind === 'tow') econ.towEarned = (econ.towEarned ?? 0) + amount;
  econ.events.push({ t: econ.simT, amt: amount, kind });
  while (econ.events.length && econ.events[0].t < econ.simT - 120) econ.events.shift();
}

// Payout on trip completion: base fare × speed bonus.
// Bonus is 0.75×…1.25× of fare depending on actual vs free-flow trip time.
// Only trips that cross zones (district → different district, or via a
// highway portal) earn income; intra-district ambient trips complete but pay
// nothing (car.originDistrict / car.destDistrict are zone names, set by
// demand.js; portals count as their own zone).
export function onTrip(econ, car, simT) {
  econ.trips++;
  if (car.destDistrict != null && car.originDistrict !== car.destDistrict) {
    econ.arrivals.set(car.destDistrict, (econ.arrivals.get(car.destDistrict) ?? 0) + 1);
  }
  if (car.destNode != null) {
    econ.nodeArrivals.set(car.destNode, (econ.nodeArrivals.get(car.destNode) ?? 0) + 1);
  }
  const pays = car.originDistrict != null && car.destDistrict != null
    && car.originDistrict !== car.destDistrict;
  if (!pays) return 0;
  const actual = simT - car.spawnT;
  const ratio = car.freeFlowTime > 0 ? car.freeFlowTime / Math.max(actual, 0.1) : 0.5;
  const mult = 0.75 + 0.5 * clamp01(ratio);
  const amt = Math.round(car.veh.fare * mult);
  econ.budget += amt;
  econ.earned += amt;
  econ.tripTimeSum += actual;
  econ.events.push({ t: simT, amt });
  // prune events older than 120 sim-seconds
  while (econ.events.length && econ.events[0].t < simT - 120) econ.events.shift();
  return amt;
}

export function incomePerMin(econ) {
  let sum = 0;
  for (const e of econ.events) sum += e.amt;
  return Math.round(sum * 0.5); // 120 s window → per minute
}

export function avgTripTime(econ) {
  return econ.trips > 0 ? econ.tripTimeSum / econ.trips : 0;
}

function clamp01(v) { return Math.max(0, Math.min(1, v)); }
