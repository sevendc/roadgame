// debug-standalone.mjs — ad-hoc validation for the single-file export:
// loads roadgame-standalone.html over file:// (no server), asserts the game
// boots, simulates the first user gesture, and checks music actually starts.
// Run: node test/debug-standalone.mjs   (needs `npx playwright install chromium`)

import { chromium } from 'playwright';

const file = new URL('../roadgame-standalone.html', import.meta.url).href;
const errors = [];
const consoleInfos = [];
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  if (m.type() === 'info') { consoleInfos.push(m.text()); console.log('  [console.info]', m.text()); }
});
await page.goto(file);
await page.waitForFunction(() => window.__game && window.__game.net, null, { timeout: 15000 });
console.log('  ok  game booted from file://');
// first user gesture -> audio context + music
await page.mouse.click(500, 400);
await page.waitForFunction(() => window.__game.audio?.inited, null, { timeout: 5000 });
console.log('  ok  audio context initialized after gesture');
await page.waitForFunction(() =>
  document.querySelector('#settingsbtn') && document.querySelector('#propdialog') === null, null, { timeout: 3000 });
await page.click('#settingsbtn');
await page.waitForSelector('#propdialog', { timeout: 3000 });
const musicVal = await page.inputValue('#vol-music');
console.log(`  ok  properties dialog opens, music slider at ${musicVal} %`);
// DJ set: switch to a different track via the chips and verify it takes
const before = await page.evaluate(() => window.__game.audio.music.state());
await page.locator('#prop-tracks .chip').nth((before.current + 3) % before.tracks.length).click();
await page.waitForFunction((prev) => window.__game.audio.music.state().current !== prev, before.current, { timeout: 8000 });
const after = await page.evaluate(() => window.__game.audio.music.state());
console.log(`  ok  DJ switch: "${before.tracks[before.current]?.title}" -> "${after.tracks[after.current].title}"`);
await page.keyboard.press('Escape');
// let a music track start fetching/decoding
await page.waitForTimeout(2500);
const started = consoleInfos.some((t) => t.startsWith('[audio] music:'));
if (!started) { console.error('FAIL  music did not start (no "[audio] music:" info)'); process.exit(1); }
console.log('  ok  embedded music track started:', consoleInfos.find((t) => t.startsWith('[audio] music:')));
await page.screenshot({ path: 'test/shots/standalone-boot.png' });
if (errors.length) {
  console.error(`FAIL  ${errors.length} error(s):\n` + errors.join('\n'));
  process.exit(1);
}
console.log('  ok  zero console errors');
await browser.close();
console.log('\nstandalone file:// validation passed');
