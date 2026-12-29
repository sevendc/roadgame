// District hover tooltip (G4, doc/growth.md §6): mouse-over a district's zone
// patch → a small chip near the cursor with the district's type, block count
// and growth meter, plus the stalled states (gridlock-paused, landlocked,
// block-cap budding) from core/growth.js `growthStatus`.
//
// Purely derived from live state — the tooltip owns no sim state and the
// district gains no tooltip fields (growth.landlocked is maintained by
// growthTick itself). Rebuilt content refreshes on growth ticks so a
// stationary hover keeps up with the meter. Hidden while road/lot tools are
// active (the cost chip owns the pointer then) and on touch pointers, where
// "hover" doesn't exist — drag gestures would make it flicker.

import { growthStatus } from '../core/growth.js';

export function createZoneTip({ camera, domElement, getState, pick }) {
  const tip = document.createElement('div');
  tip.id = 'zonetip';
  tip.hidden = true;
  document.getElementById('hud').appendChild(tip);

  let hover = null; // hovered district object (registry objects persist across rebuilds)

  function contentFor(d) {
    const { growth } = getState();
    const status = growthStatus(growth, d);
    const cells = d.cells.size;
    const head = `<b>${d.name}</b> <span class="zt-type">${d.type}</span>`;
    const blocks = `<span class="zt-dim">${cells} block${cells === 1 ? '' : 's'}</span>`;
    const { meter, need } = d.growth;
    let line;
    if (status === 'paused') {
      line = '<span class="zt-warn">⏸ growth paused — traffic is crawling</span>';
    } else if (status === 'landlocked') {
      line = '<span class="zt-warn">● meter full — no room to grow, nowhere to bud</span>';
    } else if (status === 'capped') {
      line = `<span class="zt-warn">● full — buds a new district (${Math.floor(meter)}/${need})</span>`;
    } else {
      const left = Math.max(0, Math.ceil(need - meter));
      line = `<span class="zt-dim">growth ${Math.floor(meter)}/${need} · ${left} more arrivals → next block</span>`;
    }
    return `${head}<br>${blocks}<br>${line}`;
  }

  function show(d, x, y) {
    hover = d;
    tip.innerHTML = contentFor(d);
    tip.hidden = false;
    // follow the cursor, flipped away from the screen edges
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.min(x + 14, window.innerWidth - w - 8)}px`;
    tip.style.top = `${Math.min(y + 18, window.innerHeight - h - 8)}px`;
  }

  function hide() { hover = null; tip.hidden = true; }

  // growth ticks move the meters — refresh in place so a stationary hover
  // doesn't go stale (main.js calls this from the growth onTick hook)
  function refresh() {
    if (!hover || tip.hidden) return;
    tip.innerHTML = contentFor(hover);
  }

  domElement.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') { hide(); return; }
    // road/lot tools: the live cost chip owns the pointer feedback then
    if (document.body.classList.contains('building')) { hide(); return; }
    const rect = domElement.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const d = pick(nx, ny, camera);
    if (d) show(d, e.clientX, e.clientY);
    else hide();
  });
  domElement.addEventListener('pointerleave', hide);

  return { refresh };
}
