// The regular battlefield renderer with camera input only. No player orders or live-game clock.
import { G, WW, WH, revealAll, ready } from '../../engine/index.js';
import { cv, mm, cam, view, resize, centerOn, zoomLimit, render, renderTerrain, showFog } from '../gl/render.js';
import { resetMemory } from '../memory.js';

await ready;
const draw = () => render([], null);
export function setFog(on) {
  revealAll(!on);
  showFog(on);
}
export function startBattle() {
  resetMemory();
  resize();
  renderTerrain();
  cam.zoom = zoomLimit();
  const home = G.bldgs.find(b => b.team === G.me);
  centerOn(home.x, home.y);
  draw();
}
export { draw };

new ResizeObserver(() => { if (cv.offsetWidth && G.bldgs.length) { resize(); draw(); } }).observe(cv.parentElement);
let pan;
cv.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button !== 0) return;
  cv.setPointerCapture(e.pointerId);
  pan = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y };
});
cv.addEventListener('lostpointercapture', () => { pan = null; });
cv.addEventListener('pointermove', e => {
  if (!pan || !cv.hasPointerCapture(e.pointerId)) return;
  centerOn(pan.cx + (view.w / 2 + pan.x - e.clientX) / cam.zoom, pan.cy + (view.h / 2 + pan.y - e.clientY) / cam.zoom);
  draw();
});
cv.addEventListener('keydown', e => {
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!direction) return;
  e.preventDefault();
  centerOn(cam.x + (view.w / 2 + direction[0] * 80) / cam.zoom, cam.y + (view.h / 2 + direction[1] * 80) / cam.zoom);
  draw();
});
mm.addEventListener('click', e => {
  const r = mm.getBoundingClientRect();
  centerOn((e.clientX - r.left) / r.width * WW, (e.clientY - r.top) / r.height * WH);
  draw();
});
