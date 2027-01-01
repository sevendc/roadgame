// diag-measure.mjs — grass-pixel-filtered contrast measurement
import { PNG } from 'pngjs';
import { readFileSync } from 'node:fs';

function measureGrass(file, x0, y0, w, h) {
  const png = PNG.sync.read(readFileSync(file));
  const min = [255, 255, 255], max = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * png.width + x) * 4;
      const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
      // grass signature: green dominant, in a plausible brightness band
      if (g > r && g > b && g > 60 && g < 220 && r > 20 && b < 160) {
        for (let ch = 0; ch < 3; ch++) {
          min[ch] = Math.min(min[ch], png.data[i + ch]);
          max[ch] = Math.max(max[ch], png.data[i + ch]);
        }
        n++;
      }
    }
  }
  return { min, max, n };
}
console.log('baked grass.png :', JSON.stringify(measureGrass('art/proctex/grass.png', 0, 0, 512, 512)));
console.log('game overview   :', JSON.stringify(measureGrass('test/shots/proctex-overview.png', 0, 80, 1280, 340)));
console.log('game close      :', JSON.stringify(measureGrass('test/shots/proctex-close.png', 0, 80, 1280, 340)));
