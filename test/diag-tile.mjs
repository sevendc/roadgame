import { RECIPES } from '../js/core/texrecipes.js';
import { render } from '../js/core/noisetex.js';
for (const [name, recipe] of Object.entries(RECIPES)) {
  const a = render(recipe, 2026, 96);
  const b = render(recipe, 2026, 96, { uShift: 1 });
  let worst = 0, at = 0;
  for (let i = 0; i < a.color.length; i += 4) {
    const d = Math.max(Math.abs(a.color[i] - b.color[i]), Math.abs(a.color[i + 1] - b.color[i + 1]), Math.abs(a.color[i + 2] - b.color[i + 2]));
    if (d > worst) { worst = d; at = i / 4; }
  }
  const ah = render(recipe, 2026, 96, { vShift: 1 });
  let worstH = 0;
  for (let i = 0; i < a.height.length; i++) worstH = Math.max(worstH, Math.abs(a.height[i] - ah.height[i]));
  console.log(`${name}: uShift worst ${worst} @${at}, vShift height worst ${worstH.toFixed(4)}`);
}
