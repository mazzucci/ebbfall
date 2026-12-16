// Visible play: while the commander drives, each action the sim announces (the `commander` event, LEAD ticks before it
// is carried out: its units, its spot and a building's tile) is shown as a player would make it. A drawn cursor (never
// the real mouse) glides to the units, a selection box goes round them, the cursor glides on to the target and clicks
// there as the order lands: the game's own order ripple, or, for a build, the building's ghost on its tile. Plain DOM
// over the canvas in the HUD's colors (no new art); the rings round the selected units and the ghost are the
// renderer's own (main.js passes `sel()` and `ghost()` to it). The timeline (`timeline`) is pure.
import { G, UNITS, BUILDINGS, UPGRADES } from '../../engine/index.js';

/** The sim's LEAD (12 ticks at 30 a second): from the announcement to the action carried out. */
export const LEAD_MS = 400;
const TICK_MS = 1000 / 30;
/** After the click: the box fades this long, the rings stay this long, the cursor dims after this long idle (the ghost
 *  goes as the click lands: the sim's own site takes its place). */
export const AFTER = { box: 600, rings: 1100, idle: 2600 };
/** Each order's ripple, in the colors the player's own orders use (input.js). */
const RIPPLE = { attack: '#e2457a', move: '#5ad67d', hold: '#5ad67d', gather: '#f5a524', repair: '#f5a524', build: '#f5a524', train: '#4fd1c5', research: '#4fd1c5' };

/** An action's caption by its kind and key: "Train Guard", "Build Barracks", "Attack". */
export function caption(kind, key) {
  const name = (BUILDINGS[key] ?? UNITS[key] ?? UPGRADES[key])?.name;
  const verb = { build: 'Build', train: 'Train', research: 'Research', attack: 'Attack', move: 'Move', gather: 'Gather', hold: 'Hold', repair: 'Repair' }[kind] ?? '';
  return name ? `${verb} ${name}` : verb;
}

/**
 * The phases of one action as times in ms from its start, for `total` ms until it is carried out: with units, the
 * cursor glides to them (`toUnits`), the box shows (`select`), it glides on (`go`) and clicks at `click`; without (a
 * train or research at a building), it glides to the building and clicks there.
 */
export function timeline(total, withUnits) {
  const T = Math.max(160, total);
  return withUnits ? { toUnits: 0.3 * T, select: 0.3 * T, go: 0.5 * T, click: T } : { toUnits: 0, select: 0.6 * T, go: 0, click: T };
}

const ease = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));
const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

/** The box round some units in world px (their bodies, a little room). */
function boxOf(us) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const u of us) { const r = (u.r || 10) + 6; x0 = Math.min(x0, u.x - r); x1 = Math.max(x1, u.x + r); y0 = Math.min(y0, u.y - r * 1.6); y1 = Math.max(y1, u.y + r * 0.8); }
  return { x0, y0, x1, y1 };
}

export class VisiblePlay {
  /** `root`: the stage (the overlay goes in it, over the canvas); `cam`, `view`: the renderer's; `mark(x, y, color)`:
   *  the order ripple (fx.js marker). */
  constructor({ root, cam, view, mark }) {
    Object.assign(this, { cam, view, mark });
    const fx = this.el = document.createElement('div'); fx.id = 'cmdFx'; fx.setAttribute('aria-hidden', 'true');
    fx.innerHTML = '<div class="cmd-box" hidden></div><div class="cmd-cursor" hidden><svg viewBox="0 0 20 24"><path d="M2 1.5v18.2l4.6-4.3 3.1 6.9 3.3-1.5-3.1-6.8 6.4-.3z"/></svg><span class="cmd-cap"></span></div>';
    root.appendChild(fx);
    this.boxEl = fx.querySelector('.cmd-box'); this.cursorEl = fx.querySelector('.cmd-cursor'); this.capEl = fx.querySelector('.cmd-cap');
    this.at = null; this.act = null; this.lastAt = -Infinity;
  }

  /** A `commander` event at `now` (ms), the sim at `tick`. Stale ones (a fast-forward) only move the cursor. */
  action(e, now, tick) {
    if (e.kind === 'other' || !Number.isFinite(e.x)) return;
    const dst = { x: e.x, y: e.y };
    if (e.at < tick) { this.at = dst; this.act = null; return; }
    const byId = new Map(G.units.map(u => [u.id, u]));
    const ids = e.units ?? [], withUnits = ids.length > 0 && e.kind !== 'train' && e.kind !== 'research';
    const us = ids.map(id => byId.get(id)).filter(u => u && !u.dead && u.team === G.me);
    const bldg = !withUnits ? G.bldgs.find(b => b.team === G.me && Math.abs(b.x - e.x) < 1 && Math.abs(b.y - e.y) < 1) : null;
    const t = timeline((e.at - tick) * TICK_MS, withUnits && us.length > 0);
    const from = this.at ?? (us.length ? { x: us[0].x - 60, y: us[0].y - 40 } : { x: e.x - 60, y: e.y - 40 });
    this.act = { e, us, bldg, t, start: now, from, dst, clicked: false, kind: e.kind,
      place: e.kind === 'build' && e.tile && BUILDINGS[e.key] ? { type: e.key, tx: e.tile[0], ty: e.tile[1], commander: true } : null };
    this.capEl.textContent = caption(e.kind, e.key);
    this.lastAt = now;
  }

  /** Stop at once (the player took control). */
  clear() { this.act = null; this.boxEl.hidden = true; this.cursorEl.hidden = true; this.at = null; }

  /** The units (or building) the commander has selected now, for the renderer's rings; [] when none. */
  sel(now = performance.now()) {
    const a = this.act;
    if (!a || now - a.start < a.t.select || now - a.start > a.t.click + AFTER.rings) return [];
    return a.us.length ? a.us.filter(u => !u.dead) : a.bldg && !a.bldg.dead ? [a.bldg] : [];
  }

  /** The building's ghost while the cursor carries it to its tile, for the renderer (`render`'s `place`). */
  ghost(now = performance.now()) {
    const a = this.act;
    if (!a?.place) return null;
    const k = now - a.start;
    return k >= a.t.go && k < a.t.click ? a.place : null;
  }

  /** Where the cursor is now (world px), and the phase's work: the click's ripple, once. */
  cursorAt(now) {
    const a = this.act;
    if (!a) return this.at;
    const k = now - a.start, t = a.t;
    const src = a.us.length ? (() => { const b = boxOf(a.us); return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }; })() : a.dst;
    let p;
    if (a.us.length) p = k < t.toUnits ? lerp(a.from, src, ease(k / t.toUnits)) : k < t.go ? src : lerp(src, a.dst, ease((k - t.go) / (t.click - t.go)));
    else p = lerp(a.from, a.dst, ease(k / t.select));
    if (!a.clicked && k >= t.click) { a.clicked = true; this.mark(a.dst.x, a.dst.y, RIPPLE[a.kind] ?? '#5ad67d'); }
    this.at = p;
    return p;
  }

  /** Draw this frame. */
  frame(now) {
    const p = this.cursorAt(now), a = this.act, c = this.cam, z = c.zoom;
    const sx = p ? (p.x - c.x) * z : 0, sy = p ? (p.y - c.y) * z : 0;
    const shown = !!p && sx > -20 && sy > -20 && sx < this.view.w + 20 && sy < this.view.h + 20;
    this.cursorEl.hidden = !shown;
    if (shown) {
      this.cursorEl.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px)`;
      const k = a ? now - a.start : Infinity;
      this.cursorEl.classList.toggle('press', !!a && k >= a.t.click && k < a.t.click + 140);
      this.cursorEl.classList.toggle('idle', now - this.lastAt > AFTER.idle);
      this.cursorEl.classList.toggle('cap', !!a && k < a.t.click + 700);
    }
    const k = a ? now - a.start : 0, boxOn = !!a && a.us.length > 0 && k >= a.t.select && k < a.t.click + AFTER.box;
    this.boxEl.hidden = !boxOn;
    if (boxOn) {
      const b = boxOf(a.us.filter(u => !u.dead).length ? a.us.filter(u => !u.dead) : a.us);
      this.boxEl.style.transform = `translate(${Math.round((b.x0 - c.x) * z)}px, ${Math.round((b.y0 - c.y) * z)}px)`;
      this.boxEl.style.width = `${Math.round((b.x1 - b.x0) * z)}px`; this.boxEl.style.height = `${Math.round((b.y1 - b.y0) * z)}px`;
      this.boxEl.style.opacity = String(k <= a.t.click ? 1 : Math.max(0, 1 - (k - a.t.click) / AFTER.box));
    }
    if (a && k > a.t.click + Math.max(AFTER.rings, AFTER.box)) this.act = null;
  }

  /** Tests: what is drawn now. */
  shown() {
    return { cursor: !this.cursorEl.hidden, box: !this.boxEl.hidden, ghost: !!this.ghost(), at: this.at && { ...this.at }, caption: this.capEl.textContent, acting: !!this.act };
  }
}
