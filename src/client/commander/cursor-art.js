// The commander's cursor, drawn in code in its side's light (Stelian, Dec 17; its geometry and colors from the final
// art's mock: characters.js `light`), on a small canvas at the device's pixel ratio so it stays crisp at 1x and 2x, with
// a thin dark outline under the color so it reads on grass and on sand. The hot spot is the canvas's centre (where a
// click lands: the ground ring's centre).
// - The Kingdom: a gold four-point spark, 24 px, floating just above the hot spot, a short trail of three dots behind
//   it as it moves and magic sparks about it, thrown outward on a click; a faint gold dot marks the hot spot.
// - The Expedition: a cyan ring pulsing between 18 and 24 px across while it moves, a bright core dot at the hot spot,
//   and on a click a second ring rippling out 16 px wider.
import { CHARACTERS } from './characters.js';

/** The canvas's size in CSS px (square; the hot spot at its centre). */
export const CURSOR_PX = 56;
/** How long a click's ripple or burst lasts (ms). */
export const CLICK_MS = 380;
const OUTLINE = 'rgba(8, 11, 16, .72)';

/** The canvas sized for `dpr` (its backing store), its drawing scaled to CSS px; returns the context. */
export function fit(canvas, dpr = 1) {
  const px = Math.round(CURSOR_PX * dpr);
  if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, CURSOR_PX, CURSOR_PX);
  return ctx;
}

/** A four-point star at (x, y): outer radius `r`, inner `w`, turned by `turn`. */
function star(ctx, x, y, r, w, turn) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = turn + (i * Math.PI) / 4, k = i % 2 ? w : r;
    ctx.lineTo(x + Math.cos(a) * k, y + Math.sin(a) * k);
  }
  ctx.closePath();
}
const dot = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); };
const ring = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); };

/**
 * Draw the cursor for `side` ('kingdom' or 'expedition') at time `t` (ms): `moving` (gliding to a target), `dir` (its
 * heading, a unit vector, while it moves), `press` (ms since its last click, Infinity for none).
 */
export function paintCursor(ctx, side, { t = 0, moving = false, dir = null, press = Infinity } = {}) {
  const c = CURSOR_PX / 2, L = (CHARACTERS[side] ?? CHARACTERS.kingdom).light;
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  if (side === 'expedition') {
    // the ring: pulsing between 18 and 24 px across while it moves (opacity .95 to .7), resting at 20
    const k = moving ? (Math.sin(t / 170) + 1) / 2 : 0.33, r = 9 + 3 * k;
    if (press < CLICK_MS) {
      // (a click: a second ring rippling out, 16 px wider)
      const q = press / CLICK_MS, rr = r + 8 * q + 4;
      ctx.globalAlpha = 0.45 * (1 - q);
      ctx.lineWidth = 3.5; ctx.strokeStyle = OUTLINE; ring(ctx, c, c, rr); ctx.stroke();
      ctx.lineWidth = 2; ctx.strokeStyle = L.body; ctx.stroke();
    }
    ctx.globalAlpha = 0.95 - 0.25 * k;
    ctx.lineWidth = 4.5; ctx.strokeStyle = OUTLINE; ring(ctx, c, c, r); ctx.stroke();
    ctx.shadowColor = L.glow; ctx.shadowBlur = 6;
    ctx.lineWidth = 2.5; ctx.strokeStyle = L.body; ctx.stroke();
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    // the core: a bright dot at the hot spot
    dot(ctx, c, c, 3); ctx.fillStyle = OUTLINE; ctx.fill();
    dot(ctx, c, c, 2); ctx.fillStyle = L.core; ctx.fill();
    return;
  }
  // the Kingdom: the hot spot's faint dot, the spark above it, its trail and the magic sparks about it
  dot(ctx, c, c, 2.2); ctx.fillStyle = OUTLINE; ctx.fill();
  dot(ctx, c, c, 1.4); ctx.fillStyle = L.body; ctx.fill();
  const sx = c, sy = c - 12 + Math.sin(t / 260) * 1.2, turn = Math.sin(t / 900) * 0.25 - Math.PI / 2;
  if (moving && dir) {
    // (a short trail of three dots behind it: radius 3, 2.5, 2; opacity .6, .4, .25)
    [[3, 0.6], [2.5, 0.4], [2, 0.25]].forEach(([r, o], i) => {
      ctx.globalAlpha = o; dot(ctx, sx - dir.x * (8 + i * 5), sy - dir.y * (8 + i * 5), r); ctx.fillStyle = L.body; ctx.fill();
    });
  }
  const burst = press < CLICK_MS ? press / CLICK_MS : -1;
  for (let i = 0; i < 5; i++) {
    const a = t / 520 + (i * Math.PI * 2) / 5, d = burst >= 0 ? 9 + 16 * burst : 9 + 2.5 * Math.sin(t / 300 + i * 1.7);
    const x = sx + Math.cos(a) * d, y = sy + Math.sin(a) * d * 0.8;
    const s = (burst >= 0 ? 1.8 * (1 - burst) : 1.1 + 0.6 * Math.max(0, Math.sin(t / 210 + i * 2.1))) + 0.3;
    ctx.globalAlpha = burst >= 0 ? 1 - burst : 0.85;
    star(ctx, x, y, s * 1.9, s * 0.55, a); ctx.fillStyle = OUTLINE; ctx.fill();
    star(ctx, x, y, s * 1.4, s * 0.4, a); ctx.fillStyle = i % 2 ? L.core : L.body; ctx.fill();
  }
  ctx.globalAlpha = 1;
  // the spark: 24 px across (outer radius 12, inner 3.2) in the body color over a dark outline, its glow, a core dot
  star(ctx, sx, sy, 12, 3.2, turn);
  ctx.lineWidth = 2.4; ctx.strokeStyle = OUTLINE; ctx.stroke();
  ctx.shadowColor = L.glow; ctx.shadowBlur = 8;
  ctx.fillStyle = L.body; ctx.fill();
  ctx.shadowBlur = 0;
  dot(ctx, sx, sy, 3.2); ctx.fillStyle = L.core; ctx.fill();
}
