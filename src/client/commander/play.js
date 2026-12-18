// Visible play: while the commander drives, each action the sim announces (the `commander` event, its lead before it is
// carried out: its units, its spot and a building's tile) is made as a player makes it, through the real HUD. A drawn
// cursor (never the real mouse) takes the steps (choreo.js): a selection box round the units, or a click on the
// building, selects them for real (the rings, the panel and the command card show them); the cursor moves on to the
// command card and presses the order's button (the build menu, then the building's); then it clicks the target: the
// game's own order ripple, or, for a build, the building's ghost carried to its tile. A repeat (the same building or
// units already selected) skips the selection. The selection and the card's page go through `hud` (commander.js: never
// over a selection the player made just now). Plain DOM in the HUD's colors (no new art): the cursor on a layer of its
// own over the page (it reaches the command card, outside the battlefield), the box over the canvas.
import { G, UNITS, BUILDINGS, UPGRADES } from '../../engine/index.js';
import { stepsOf, stepTimes, phaseAt } from './choreo.js';
import { CURSOR_PX, fit, paintCursor } from './cursor-art.js';
import { characterFor } from './characters.js';

const TICK_MS = 1000 / 30;
/** After the last click: the box fades this long, the cursor's press shows this long, the cursor dims after this long
 *  idle. */
export const AFTER = { box: 600, press: 140, idle: 2600, ring: 650 };
/** Each order's ripple, in the colors the player's own orders use (input.js). */
const RIPPLE = { attack: '#e2457a', move: '#5ad67d', hold: '#5ad67d', gather: '#f5a524', repair: '#f5a524', build: '#f5a524', train: '#4fd1c5', research: '#4fd1c5' };

/** An action's caption by its kind and key: "Train Guard", "Build Barracks", "Attack". */
export function caption(kind, key) {
  const name = (BUILDINGS[key] ?? UNITS[key] ?? UPGRADES[key])?.name;
  const verb = { build: 'Build', train: 'Train', research: 'Research', attack: 'Attack', move: 'Move', gather: 'Gather', hold: 'Hold', repair: 'Repair' }[kind] ?? '';
  return name ? `${verb} ${name}` : verb;
}

const ease = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));
const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

/** The box round some units in world px (their bodies, a little room). */
function boxOf(us) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const u of us) { const r = (u.r || 10) + 6; x0 = Math.min(x0, u.x - r); x1 = Math.max(x1, u.x + r); y0 = Math.min(y0, u.y - r * 1.6); y1 = Math.max(y1, u.y + r * 0.8); }
  return { x0, y0, x1, y1 };
}
/** Whether the selection `sel` is exactly these units. */
/** How far into action `a` the cursor is at `now`: wall time, never ahead of the sim by more than a tick (a slow device
 *  runs fewer ticks a second: the last click still comes as the sim carries the action out). */
const into = (a, now) => Math.min(now - a.start, (G.tick - a.tick0 + 1) * TICK_MS);
const sameUnits = (us, sel) => us.length === sel.length && us.every(u => sel.some(e => e.kind === 'unit' && e.id === u.id));

export class VisiblePlay {
  /**
   * `root`: the stage (the box goes in it, over the canvas); `cam`, `view`: the renderer's; `mark(x, y, color)`: the
   * order ripple (fx.js marker); `hud`: `{sel(), select(list), mode(m), button(id), advanced(key)}` (commander.js: the
   * selection now; select for real, unless the player just chose their own; the command card's page; a card button by
   * its id, or null; whether a building is on the build menu's second page).
   */
  constructor({ root, cam, view, mark, hud }) {
    Object.assign(this, { root, cam, view, mark, hud });
    const fx = this.el = document.createElement('div'); fx.id = 'cmdFx'; fx.setAttribute('aria-hidden', 'true');
    fx.innerHTML = '<div class="cmd-box" hidden></div><div class="cmd-ring" hidden></div>';
    root.appendChild(fx);
    const layer = this.layer = document.createElement('div'); layer.id = 'cmdCursorLayer'; layer.setAttribute('aria-hidden', 'true');
    layer.innerHTML = `<div class="cmd-cursor" hidden><canvas width="${CURSOR_PX}" height="${CURSOR_PX}"></canvas><span class="cmd-cap"></span></div>`;
    document.body.appendChild(layer);
    this.boxEl = fx.querySelector('.cmd-box'); this.cursorEl = layer.querySelector('.cmd-cursor'); this.capEl = layer.querySelector('.cmd-cap');
    this.ringEl = fx.querySelector('.cmd-ring'); this.canvas = layer.querySelector('canvas');
    this.anchor = null; this.act = null; this.lastAt = -Infinity; this.pressed = null; this.pressAt = -Infinity; this.ring = null;
    this.side('kingdom');
  }

  /** The player's side ('kingdom' or 'expedition'): its cursor and its ground ring, in its light. */
  side(people) {
    this.people = people === 'expedition' ? 'expedition' : 'kingdom';
    this.cursorEl.dataset.side = this.people;
    this.ringEl.style.setProperty('--ring', characterFor(this.people).light.body);
  }

  /** Tests and screenshots: the cursor resting at a world point, awake (a scene set up). */
  pin(w, now = performance.now()) { this.act = null; this.anchor = { world: { x: w.x, y: w.y } }; this.lastAt = now + 1e9; }

  /** The ground ring at a world point a click lands on (its centre the hot spot). */
  groundRing(w, now) { this.ring = { x: w.x, y: w.y, at: now };
  }

  /** A world point on the page (px), keeping the world point. */
  page(w) {
    const r = this.root.getBoundingClientRect(), c = this.cam;
    return { x: r.left + (w.x - c.x) * c.zoom, y: r.top + (w.y - c.y) * c.zoom, world: { x: w.x, y: w.y } };
  }

  /** Where the cursor rests between actions, on the page: a world spot moves with the map, a button stays put. */
  rest() { return !this.anchor ? null : this.anchor.world ? this.page(this.anchor.world) : this.anchor.page; }

  /** A `commander` event at `now` (ms), the sim at `tick`. Stale ones (a fast-forward) only move the cursor. */
  action(e, now, tick) {
    if (e.kind === 'other' || !Number.isFinite(e.x)) return;
    this.finish(now); // (the one in hand, carried out this very tick as a rule: its last click never lost)
    const dst = { x: e.x, y: e.y };
    if (e.at < tick) { this.anchor = { world: dst }; this.act = null; return; }
    const byId = new Map(G.units.map(u => [u.id, u]));
    const prod = e.kind === 'train' || e.kind === 'research';
    const us = prod ? [] : (e.units ?? []).map(id => byId.get(id)).filter(u => u && !u.dead && u.team === G.me);
    const bldg = prod ? G.bldgs.find(b => b.team === G.me && !b.dead && Math.abs(b.x - e.x) < 1 && Math.abs(b.y - e.y) < 1) ?? null : null;
    const sel = this.hud.sel();
    const selected = us.length ? sameUnits(us, sel) : !!bldg && sel.length === 1 && sel[0].kind === 'bldg' && sel[0].id === bldg.id;
    const steps = stepsOf(e.kind, e.key, { units: us.length > 0, selected, advanced: e.kind === 'build' && this.hud.advanced(e.key) });
    const times = stepTimes(steps.length, (e.at - tick) * TICK_MS);
    const from = this.rest() ?? this.page(us.length ? { x: us[0].x - 60, y: us[0].y - 40 } : { x: e.x - 60, y: e.y - 40 });
    this.act = { e, us, bldg, steps, times, start: now, tick0: tick, from, dst, done: -1, kind: e.kind,
      place: e.kind === 'build' && e.tile && BUILDINGS[e.key] ? { type: e.key, tx: e.tile[0], ty: e.tile[1], commander: true } : null };
    this.capEl.textContent = caption(e.kind, e.key);
    this.lastAt = now;
  }

  /** The action in hand finished at once: the steps it has not taken yet, taken now (its ripple, its button's press,
   *  a build page closed again). */
  finish(now) {
    const a = this.act;
    if (!a) return;
    while (a.done < a.steps.length - 1) { a.done++; this.carry(a, a.steps[a.done], now); }
  }

  /** Stop at once (the player took control, or the commander stopped). */
  clear() { this.act = null; this.boxEl.hidden = true; this.cursorEl.hidden = true; this.ringEl.hidden = true; this.ring = null; this.anchor = null; this.pressed = null; }

  /** A step's target on the page now: the units' box, the building, a command card button (or, while the card does not
   *  show it, what it is for), the order's spot. */
  pointOf(a, s) {
    if (s.to === 'button') {
      const r = this.hud.button(s.id)?.getBoundingClientRect();
      if (r && r.width > 0) return { x: r.left + r.width * 0.45, y: r.top + r.height * 0.55 };
    }
    const live = a.us.filter(u => !u.dead);
    if (s.to !== 'target' && live.length) { const b = boxOf(live); return this.page({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }); }
    if (s.to !== 'target' && a.bldg) return this.page(a.bldg);
    return this.page(a.dst);
  }

  /** A step's click: what a player's click there does. */
  carry(a, s, now) {
    this.pressAt = now;
    if (s.act === 'select') {
      const list = s.to === 'units' ? a.us.filter(u => !u.dead) : a.bldg && !a.bldg.dead ? [a.bldg] : [];
      if (list.length) this.hud.select(list);
      const at = this.pointOf(a, s).world;
      if (at) this.groundRing(at, now);
    } else if (s.act === 'mode') { this.press(s.id, now); this.hud.mode(s.mode); }
    else if (s.act === 'press') this.press(s.id, now);
    else if (s.act === 'click') {
      this.mark(a.dst.x, a.dst.y, RIPPLE[a.kind] ?? '#5ad67d');
      this.groundRing(a.dst, now);
      if (a.kind === 'build') this.hud.mode(null); // (placed: the worker's own card again)
    }
  }

  /** A command card button pressed (its press shown on the card). */
  press(id, now) {
    const b = this.hud.button(id);
    this.pressed = { id, at: now, shown: !!b };
    if (!b) return;
    b.classList.add('cmd-press');
    setTimeout(() => b.classList.remove('cmd-press'), 180);
  }

  /** The units the commander is selecting now, for the renderer's rings while its box is drawn (once selected, they
   *  are the real selection); [] when none. */
  sel(now = performance.now()) {
    const a = this.act;
    if (!a || a.steps[0].act !== 'select' || a.done >= 0) return [];
    return phaseAt(a.times, into(a, now)).glide < 1 ? [] : a.us.length ? a.us.filter(u => !u.dead) : a.bldg && !a.bldg.dead ? [a.bldg] : [];
  }

  /** The building's ghost while the cursor carries it to its tile (after its button), for the renderer. */
  ghost(now = performance.now()) {
    const a = this.act;
    if (!a?.place) return null;
    const g = a.steps.findIndex(s => s.ghost);
    return g >= 0 && a.done >= g && into(a, now) < a.times.at(-1) ? a.place : null;
  }

  /** Where the cursor is now (page px); the steps whose clicks have come are carried out (in order, once). */
  cursorAt(now) {
    const a = this.act;
    if (!a) return this.rest();
    const k = into(a, now);
    while (a.done < a.steps.length - 1 && k >= a.times[a.done + 1]) { a.done++; this.carry(a, a.steps[a.done], now); }
    const ph = phaseAt(a.times, k);
    const to = this.pointOf(a, a.steps[ph.i]), from = ph.i ? this.pointOf(a, a.steps[ph.i - 1]) : a.from;
    // (resting there after it: on the world spot it went to, or on the button it pressed)
    this.anchor = to.world ? { world: to.world } : { page: { x: to.x, y: to.y } };
    return ph.clicked ? to : lerp(from, to, ease(ph.glide));
  }

  /** Draw this frame. */
  frame(now) {
    const p = this.cursorAt(now), a = this.act;
    const shown = !!p && p.x > -20 && p.y > -20 && p.x < innerWidth + 20 && p.y < innerHeight + 20;
    this.cursorEl.hidden = !shown;
    if (shown) {
      // (the canvas's centre on the hot spot, drawn at the device's pixel ratio)
      this.cursorEl.style.transform = `translate(${Math.round(p.x - CURSOR_PX / 2)}px, ${Math.round(p.y - CURSOR_PX / 2)}px)`;
      const ph = a ? phaseAt(a.times, into(a, now)) : null, moving = !!ph && !ph.clicked && ph.glide < 1;
      // (its heading, for the spark's trail)
      const q = this.lastP, dx = q ? p.x - q.x : 0, dy = q ? p.y - q.y : 0, n = Math.hypot(dx, dy);
      if (n > 0.5) this.dir = { x: dx / n, y: dy / n };
      this.lastP = { x: p.x, y: p.y };
      // (reduced motion: drawn still, no orbit or pulse; a click's brief ripple stays, its feedback)
      const calm = (this.calm ??= globalThis.matchMedia?.('(prefers-reduced-motion: reduce)'))?.matches;
      paintCursor(fit(this.canvas, globalThis.devicePixelRatio || 1), this.people, { t: calm ? 0 : now, moving: moving && !calm, dir: this.dir, press: now - this.pressAt });
      this.cursorEl.classList.toggle('press', now - this.pressAt < AFTER.press);
      this.cursorEl.classList.toggle('idle', now - this.lastAt > AFTER.idle);
      this.cursorEl.classList.toggle('cap', !!a && into(a, now) < a.times.at(-1) + 700);
    }
    // the box: while the cursor draws it round the units (the selecting step's rest), fading after its click
    const k = a ? into(a, now) : 0, boxing = !!a && a.us.length > 0 && a.steps[0].act === 'select';
    const boxOn = boxing && (a.done < 0 ? phaseAt(a.times, k).glide >= 1 : k < a.times[0] + AFTER.box);
    this.boxEl.hidden = !boxOn;
    if (boxOn) {
      const c = this.cam, z = c.zoom, live = a.us.filter(u => !u.dead), b = boxOf(live.length ? live : a.us);
      this.boxEl.style.transform = `translate(${Math.round((b.x0 - c.x) * z)}px, ${Math.round((b.y0 - c.y) * z)}px)`;
      this.boxEl.style.width = `${Math.round((b.x1 - b.x0) * z)}px`; this.boxEl.style.height = `${Math.round((b.y1 - b.y0) * z)}px`;
      this.boxEl.style.opacity = String(k <= a.times[0] ? 1 : Math.max(0, 1 - (k - a.times[0]) / AFTER.box));
    }
    // the ground ring where a click landed: widening and fading
    const r = this.ring, rk = r ? (now - r.at) / AFTER.ring : 1; // (from a little under its size to a little over it)
    this.ringEl.hidden = rk >= 1;
    if (rk < 1) {
      const c = this.cam, s = 0.7 + 0.5 * rk;
      this.ringEl.style.transform = `translate(${Math.round((r.x - c.x) * c.zoom)}px, ${Math.round((r.y - c.y) * c.zoom)}px) scale(${s.toFixed(3)})`;
      this.ringEl.style.opacity = String(rk < 0.2 ? 1 : 1 - (rk - 0.2) / 0.8);
    } else this.ring = null;
    if (a && k > a.times.at(-1) + Math.max(AFTER.box, AFTER.press)) this.act = null;
  }

  /** Tests: what is drawn now. */
  shown() {
    const a = this.act, step = a ? a.steps[phaseAt(a.times, into(a, performance.now())).i] : null;
    const at = this.anchor && (this.anchor.world ?? this.anchor.page);
    return { cursor: !this.cursorEl.hidden, side: this.people, ring: !this.ringEl.hidden, box: !this.boxEl.hidden, ghost: !!this.ghost(), at: at && { x: at.x, y: at.y },
      caption: this.capEl.textContent, acting: !!a, started: a?.start ?? null, kind: a?.kind ?? null, steps: a ? a.steps.map(s => `${s.act}:${s.id ?? s.to}`) : null,
      step: step && `${step.act}:${step.id ?? step.to}`, pressed: this.pressed && { ...this.pressed } };
  }
}
