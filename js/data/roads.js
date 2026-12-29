// Road type definitions. See doc/plan.md §3.
// Speeds in m/s, costs in $ per meter.

export const ROAD_TYPES = {
  dirt: {
    key: 'dirt', name: 'Dirt road', lanesPerDir: 1, laneW: 3.2, median: 0, shoulder: 1.2,
    speed: 11.1, costPerM: 2, color: 0x8a6f4d,
  },
  street: {
    key: 'street', name: 'City street', lanesPerDir: 1, laneW: 3.5, median: 0, shoulder: 1.5,
    speed: 13.9, costPerM: 8, color: 0x555e66,
  },
  avenue: {
    key: 'avenue', name: 'Avenue', lanesPerDir: 2, laneW: 3.5, median: 1.5, shoulder: 1.5,
    speed: 19.4, costPerM: 20, color: 0x3d454d,
  },
  highway: {
    key: 'highway', name: 'Highway', lanesPerDir: 2, laneW: 3.8, median: 2.5, shoulder: 3.0,
    speed: 33.3, costPerM: 50, color: 0x2b3238,
  },
  oneway: {
    key: 'oneway', name: 'One-way street', lanesPerDir: 1, laneW: 3.5, median: 0, shoulder: 1.2,
    speed: 13.9, costPerM: 5, color: 0x50585f,
    oneway: true, // travel direction = the polyline's own direction (A→B as drawn)
  },
};

// Total ribbon width of a road (for rendering)
export function roadWidth(def) {
  return def.median + 2 * def.lanesPerDir * def.laneW + 2 * def.shoulder;
}

// Lateral distance from the centerline to the center of lane `laneIdx` (0 = innermost)
export function laneOffset(def, laneIdx) {
  return def.median / 2 + def.laneW * (laneIdx + 0.5);
}
