// Pure UI tool state for the HUD overhaul (doc/ui-overhaul.md §5).
// No DOM / three.js imports — Node-testable: test/toolModel.test.mjs.
//
// The UI organises tools as category → item, while buildtools.js keeps
// consuming the legacy single `hud.tool` string (street, curve, oneway,
// replace, fuelStation, depot, bulldoze, select). legacyTool() is the bridge.

export const ROAD_TYPES_UI = [
  { key: 'dirt', label: 'Dirt road', short: 'Dirt', rate: 2, tag: 'cheap & slow', swatch: '#8a6f4d' },
  { key: 'street', label: 'City street', short: 'Street', rate: 8, tag: '1+1 · standard', swatch: '#555e66' },
  { key: 'avenue', label: 'Avenue', short: 'Avenue', rate: 20, tag: '2+2 lanes', swatch: '#3d454d' },
  { key: 'highway', label: 'Highway', short: 'Highway', rate: 50, tag: '2+2 fast lanes', swatch: '#2b3238' },
  { key: 'oneway', label: 'One-way street', short: 'One-way', rate: 5, tag: '1 lane → flow', swatch: '#50585f' },
];

export const LOT_TYPES_UI = [
  { key: 'fuelStation', label: 'Fuel & Charge', short: 'Station', rate: 1500, tag: 'gas + EV refuel income' },
  { key: 'depot', label: 'Service Depot', short: 'Depot', rate: 2000, tag: 'your tows earn $25 each' },
];

const ROAD_KEYS = new Set(ROAD_TYPES_UI.map((r) => r.key));
const LOT_KEYS = new Set(LOT_TYPES_UI.map((l) => l.key));
const CATEGORIES = new Set(['select', 'road', 'lot', 'bulldoze']);

export function createToolState() {
  return {
    category: 'road',    // select | road | lot | bulldoze
    roadType: 'street',  // dirt | street | avenue | highway | oneway
    drawMode: 'straight', // straight | curve
    action: 'build',     // build | replace
    lotType: null,       // fuelStation | depot
  };
}

// The legacy hud.tool string read by buildtools.js / zoneTip.js / tests.
export function legacyTool(s) {
  if (!s) return 'select';
  if (s.category === 'road') {
    if (s.action === 'replace') return 'replace';
    if (s.drawMode === 'curve') return 'curve';
    return s.roadType;
  }
  if (s.category === 'lot') return s.lotType ?? 'fuelStation';
  return s.category === 'bulldoze' ? 'bulldoze' : 'select';
}

export function applyLegacyTool(s, tool) {
  if (tool === 'select' || tool === 'bulldoze') {
    s.category = tool;
    return s;
  }
  if (tool === 'replace') {
    s.category = 'road';
    s.action = 'replace';
    return s;
  }
  if (tool === 'curve') {
    s.category = 'road';
    s.action = 'build';
    s.drawMode = 'curve';
    s.roadType = 'street';
    return s;
  }
  if (ROAD_KEYS.has(tool)) {
    s.category = 'road';
    s.action = 'build';
    s.drawMode = 'straight';
    s.roadType = tool;
    return s;
  }
  if (LOT_KEYS.has(tool)) {
    s.category = 'lot';
    s.lotType = tool;
    return s;
  }
  return s;
}

export function selectCategory(s, category) {
  if (!CATEGORIES.has(category)) return s;
  s.category = category;
  if (category === 'road' && !ROAD_KEYS.has(s.roadType)) s.roadType = 'street';
  if (category === 'lot' && !LOT_KEYS.has(s.lotType)) s.lotType = 'fuelStation';
  return s;
}

export function selectRoadType(s, roadType) {
  if (!ROAD_KEYS.has(roadType)) return s;
  s.category = 'road';
  s.roadType = roadType;
  return s;
}

export function selectLotType(s, lotType) {
  if (!LOT_KEYS.has(lotType)) return s;
  s.category = 'lot';
  s.lotType = lotType;
  return s;
}

export function setDrawMode(s, drawMode) {
  if (drawMode !== 'straight' && drawMode !== 'curve') return s;
  s.drawMode = drawMode;
  return s;
}

export function setAction(s, action) {
  if (action !== 'build' && action !== 'replace') return s;
  s.action = action;
  return s;
}

export function toggleReplace(s) {
  s.action = s.action === 'replace' ? 'build' : 'replace';
  return s;
}

// Replace target type (kept for the old hud.replaceType API).
export function replaceTypeOf(s) {
  return s.roadType;
}

// Is the current tool taking over the map pointer (not select/bulldoze)?
export function isBuildTool(s) {
  const t = legacyTool(s);
  return t !== 'select' && t !== 'bulldoze';
}
