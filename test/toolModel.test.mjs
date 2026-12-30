// Node tests for the pure HUD tool model (doc/ui-overhaul.md §5).
// Run: node test/toolModel.test.mjs

import {
  ROAD_TYPES_UI, LOT_TYPES_UI, createToolState, legacyTool, applyLegacyTool,
  selectCategory, selectRoadType, selectLotType, setDrawMode, setAction,
  toggleReplace, replaceTypeOf, isBuildTool,
} from '../js/ui/toolModel.js';

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { console.error(`FAIL  ${name}`); failures++; }
}

{
  const s = createToolState();
  check('default state: road / street / straight / build',
    s.category === 'road' && s.roadType === 'street'
    && s.drawMode === 'straight' && s.action === 'build');
  check('legacy default tool is the road type', legacyTool(s) === 'street');
  check('road card metadata covers every ROAD_TYPES key',
    ['dirt', 'street', 'avenue', 'highway', 'oneway'].every((k) => ROAD_TYPES_UI.some((r) => r.key === k)));
  check('lot card metadata covers station + depot',
    LOT_TYPES_UI.some((l) => l.key === 'fuelStation') && LOT_TYPES_UI.some((l) => l.key === 'depot'));
}

{
  const s = createToolState();
  applyLegacyTool(s, 'select');
  check('legacy select → select', legacyTool(s) === 'select' && !isBuildTool(s));
  applyLegacyTool(s, 'bulldoze');
  check('legacy bulldoze → bulldoze', legacyTool(s) === 'bulldoze' && !isBuildTool(s));
  applyLegacyTool(s, 'avenue');
  check('legacy road type switches category/action/mode',
    legacyTool(s) === 'avenue' && s.category === 'road' && s.action === 'build' && s.drawMode === 'straight');
  applyLegacyTool(s, 'curve');
  check('legacy curve → curve mode on street',
    legacyTool(s) === 'curve' && s.roadType === 'street' && s.drawMode === 'curve');
  applyLegacyTool(s, 'replace');
  check('legacy replace keeps the road type as replace target',
    legacyTool(s) === 'replace' && replaceTypeOf(s) === 'street');
  applyLegacyTool(s, 'fuelStation');
  check('legacy lot → lot category', legacyTool(s) === 'fuelStation' && s.category === 'lot' && isBuildTool(s));
}

{
  const s = createToolState();
  selectRoadType(s, 'oneway');
  check('selectRoadType updates legacy tool', legacyTool(s) === 'oneway');
  setDrawMode(s, 'curve');
  check('draw mode curve maps to curve tool', legacyTool(s) === 'curve');
  setAction(s, 'replace');
  check('replace action maps to replace tool', legacyTool(s) === 'replace');
  toggleReplace(s);
  check('toggleReplace returns to build', s.action === 'build' && legacyTool(s) === 'curve');
  selectCategory(s, 'lot');
  check('lot category selects a default lot', s.category === 'lot' && s.lotType === 'fuelStation' && legacyTool(s) === 'fuelStation');
  selectLotType(s, 'depot');
  check('selectLotType updates legacy tool', legacyTool(s) === 'depot');
  selectCategory(s, 'select');
  check('select category hides build tools', legacyTool(s) === 'select' && !isBuildTool(s));
  selectCategory(s, 'road');
  check('returning to road keeps the previous road type/mode',
    s.category === 'road' && s.roadType === 'oneway' && s.drawMode === 'curve');
  check('unknown road type is ignored', selectRoadType(s, 'teleporter').roadType === 'oneway');
  check('unknown category is ignored', selectCategory(s, 'spaceships').category === 'road');
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll tool model tests passed.');
process.exit(failures ? 1 : 0);
