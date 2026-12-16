// Mouse, touch, keyboard and minimap input. Translates gestures into selection changes and sim commands.
// Touch: tap selects or commands, one finger pans (a flick glides), two fingers pan and pinch-zoom, a finger held still
// on the map (HOLD_MS) then dragged draws a box, as does SELECT + drag; the minimap grows under the finger and moves
// the view by the finger's travel. A mouse: the middle button held and dragged pans. The keyboard's camera and command keys follow the controls scheme (controls.js).
import { shownBldgs } from './memory.js';
import { G, map, idx, TILE, WW, WH, BUILDINGS, inLockstep, liveGame, dist, visibleEnt, enemies, moveTo, attackMove, attackMoveGroup, attackEnt, startGather, startBuild, canRepair, repair, placeBuilding, formation, setRally, canHit } from '../engine/index.js';
import { doCommand, cardItems, invalidateCard, updateHud, myFaction } from './hud.js';
import { helpOpen, closeHelp } from './help.js';
import { $, ui, ARMED, playerSel, orderSel, lent, toast, setHint, setBox, clearMode, setSelection, playerSelected } from './ui.js';
import { sfx } from './audio.js';
import { marker } from './fx.js';
import { askLeave } from './screen.js';
import { goHome, selectIdleFactory, selectArmy, selectSameType, jumpToAlert, saveGroup, recallGroup } from './tools.js';
import { togglePause, paused } from './pause.js';
import { wasd, leftOrders } from './controls.js';
import { notePick } from './grouphint.js';
import { tutorialMineOrder } from './tutorial.js';
import { groundHint } from './groundhint.js';

/** The radio voice for an order or selection: the first unit's type. */
const voice = (list) => ({ unit: list.find(e => e.kind === 'unit')?.type });

/** Double-click / double-tap on one of our units selects all of that type on screen. */
let lastPick = { id: 0, t: 0, dbl: false };
/** A box was drawn while SELECT was held down. */
let boxDone = false;
/** `at` is the input event's own timestamp, so a slow frame between the two clicks does not break the double. */
function selectOrDouble(hit, add, at = performance.now()) {
  const own = (hit.kind === 'unit' || (hit.kind === 'bldg' && hit.done)) && hit.team === G.me, again = own && lastPick.id === hit.id && at - lastPick.t < 400;
  if (again && lastPick.dbl) { lastPick.t = at; return; }            // a third quick click keeps the group
  if (again) { selectSameType(hit, add); lastPick = { id: hit.id, t: at, dbl: true }; return; }
  lastPick = { id: hit.id, t: at, dbl: false };
  select([hit], add);
}
import { cv, mm, cam, view, clampCam, centerOn, toWorld, zoomAt, flashTarget, ALLY, FOE, unitTop, unitRadius, bldgArtTop, deskHud, resize } from './gl/render.js';
/** Where a unit is drawn, as a circle round its body: centered half its drawn height above its feet (a flyer's art,
 *  shadow and all, rises from the ground point it occupies), as wide as its art or half that height, whichever is more. */
const body = (u, top = unitTop(u.type)) => { const h = top / 2; return { x: u.x, y: u.y - h, r: Math.max(unitRadius(u), h) }; };
/** How far (world px) above its feet one of our walkers is picked over one of our buildings: above it, the building (a
 *  drawn unit stands taller than its ground, and a hat must not hide the house behind it). */
const LOW = 28;
/** How far (world px) point p is from the edge of unit u's body circle (negative: inside). */
const fromBody = (u, p) => { const c = body(u); return dist(c, p) - c.r; };

export const drag = { down: false, box: false, pan: false, quiet: false, sx: 0, sy: 0, cx: 0, cy: 0, shift: false, ptype: 'mouse', held: false, at: 0 }; // held: the box was armed by a finger held on the map; at: the touch-down's time
/** Camera glide after a one-finger flick, in world px per second; a touch stops it. */
const fling = { vx: 0, vy: 0, samples: [], caught: false };
const FLING_MIN = 40;
/** Stop the glide (a new game, the pause menu). */
export function stopGlide() { fling.vx = fling.vy = 0; fling.samples = []; }
/** Show the SELECT button's state and the hint. */
function boxButton() { setBox(); setHint(); }

/** How long (ms) a finger rests on the map, within the pan's 10 px, before it arms a box where it rests. */
export const HOLD_MS = 350;
/** The hold's timer and the ring that fills under the finger while it waits (a DOM ring in #stage). */
const hold = { timer: 0, ring: null };
function holdRing() {
  if (!hold.ring) {
    hold.ring = document.createElement('div'); hold.ring.id = 'holdRing'; hold.ring.setAttribute('aria-hidden', 'true');
    hold.ring.innerHTML = '<svg viewBox="0 0 40 40"><circle class="bg" cx="20" cy="20" r="16"/><circle class="fg" cx="20" cy="20" r="16" pathLength="100"/></svg>';
    $('stage').appendChild(hold.ring);
  }
  return hold.ring;
}
/** A touch came down on the map: start the hold, unless something else owns the finger (placing a building, an armed
 *  order, SELECT already armed, a second finger). */
function startHold(ev) {
  cancelHold();
  if (ui.place || ui.mode || ui.box || pointers.size !== 1) return;
  const r = holdRing(); r.style.left = ev.clientX + 'px'; r.style.top = ev.clientY + 'px';
  r.className = ''; void r.offsetWidth; r.className = 'run'; // (restart the fill)
  hold.timer = setTimeout(armHold, HOLD_MS);
}
/** The finger moved, lifted, or a second came: no box from this touch (a box already armed stays). */
function cancelHold() {
  clearTimeout(hold.timer); hold.timer = 0;
  if (hold.ring && hold.ring.className === 'run') hold.ring.className = '';
}
/** The finger rested long enough: a box anchored where it rests, the tick, SELECT lit and the hint. */
function armHold() {
  hold.timer = 0;
  if (!drag.down || drag.pan || drag.box || pointers.size !== 1 || ui.place || ui.mode || ui.box || !input.enabled()) { cancelHold(); return; } // (ui.box: SELECT was pressed meanwhile, its box is drawn as ever)
  drag.box = true; drag.held = true; drag.sx = drag.cx; drag.sy = drag.cy;
  ui.box = 'map'; boxButton();
  sfx('tick'); try { navigator.vibrate?.(10); } catch { /* not allowed here */ }
  if (hold.ring) hold.ring.className = 'done';
}
/** A box armed by a hold is over (drawn, or the finger lifted or was joined by a second): SELECT goes dark again. */
function endHoldBox() { drag.held = false; if (ui.box === 'map') { ui.box = false; boxButton(); } }
/** Whether a touch event came sooner after the touch-down than the hold, by the finger's own times: a busy page may run
 *  the timer before it handles a quick lift or move, which still is a tap or a pan. */
const beforeHold = (ev) => ev.timeStamp - drag.at < HOLD_MS;
/** The hold's box was armed late (a busy page): undo it, the gesture is what the finger's times say. */
function unarmHold() { drag.box = false; endHoldBox(); if (hold.ring) hold.ring.className = ''; }
const pointers = new Map(); let pan = null; const edge = { x: 0, y: 0 };
/** The keys held down, by where they are on the keyboard (`ev.code`: KeyW, ArrowUp...): a modifier that changes the
 *  letter (Option+D on a Mac is '∂') cannot strand one, and W A S D are the same keys on any layout. Let go of all of
 *  them when the page loses the keyboard (no keyup comes then). */
const held = new Set();
const letGo = () => { held.clear(); mid = null; };
/** The middle button held down on the map: the pointer's last point (it drags the map), else null. */
let mid = null;
/** Set by main.js: whether input should reach the game right now. */
export const input = { enabled: () => true };

function canvasPos(ev) { const r = cv.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }

/** How far (world px) from a unit a tap still picks it: a fingertip is about 28 screen px, whatever the zoom (enough
 * for a unit on the move). */
const touchReach = () => drag.ptype === 'touch' ? Math.max(16, 28 / cam.zoom) : 6;
/** What is under (wx, wy): a unit whose body is there (of several, the one whose body's middle is nearest, for its
 *  size: overlapping units are each picked by a tap on their own middle), else the unit whose body is nearest within
 *  reach (generous for fingers), else a building, else a gold mine. A worker inside a mine is not there to pick. Over one
 *  of our buildings our own walkers are picked on their lower part alone (LOW; a flyer, over the roofs, whole). */
function pick(wx, wy) {
  const reach = touchReach(), p = { x: wx, y: wy }, bldg = bldgAt(wx, wy), ours = bldg?.team === G.me;
  let best = null, bd = Infinity;
  for (const u of G.units) {
    if (u.inside || (u.team !== G.me && !visibleEnt(u))) continue;
    const low = ours && u.team === G.me && !u.d.air; if (low && wy < u.y - LOW) continue;
    const c = low ? body(u, Math.min(LOW, unitTop(u.type))) : body(u), d = dist(c, p) - c.r; if (d > reach) continue;
    const k = d <= 0 ? dist(c, p) / c.r - 2 : d; // (on its body: -2 at its middle to -1 at its edge; off it: px beyond)
    if (k < bd) { bd = k; best = u; }
  }
  return best || bldg || nodeAt(wx, wy);
}
/** The building under (wx, wy), if any: on its footprint, else on its drawn walls and roof. */
function bldgAt(wx, wy) {
  const bs = shownBldgs(), inX = (b) => wx >= b.tx * TILE && wx < (b.tx + b.w) * TILE;
  for (const b of bs) { if (inX(b) && wy >= b.ty * TILE && wy < (b.ty + b.h) * TILE) return b; } // (an enemy's in the fog: as last seen, memory.js)
  // Above a footprint, on its drawn walls and roof (the art rises well above it): of several, the frontmost (lowest).
  let top = null;
  for (const b of bs) {
    const y0 = bldgArtTop(b.id);
    if (y0 != null && inX(b) && wy >= y0 && wy < b.ty * TILE && (!top || b.ty + b.h > top.ty + top.h)) top = b;
  }
  return top;
}
/** The explored gold mine under (wx, wy), if any: on its footprint, or on its rock just above it (the art rises half a
 *  tile over its top row), a little past its edges for a finger. */
function nodeAt(wx, wy) {
  const m = drag.ptype === 'touch' ? 8 : 2;
  for (const n of map.nodes) {
    if (G.explored[idx(n.tx, n.ty)] && wx >= n.tx * TILE - m && wx < (n.tx + n.w) * TILE + m && wy >= n.ty * TILE - TILE / 2 - m && wy < (n.ty + n.h) * TILE + m) return n;
  }
  return null;
}

function select(list, add) {
  if (!add) ui.sel = [];
  for (const e of list) if (!ui.sel.includes(e)) ui.sel.push(e);
  if (ui.sel.length > 1 && ui.sel.some(e => e.team === G.me)) ui.sel = ui.sel.filter(e => e.team === G.me);
  if (ui.sel.length > 1 && ui.sel.some(e => e.kind === 'unit')) ui.sel = ui.sel.filter(e => e.kind === 'unit');
  clearMode(); if (list.length) sfx('select', voice(list));
  updateHud(); // the command card must match the selection right away, not on the next HUD tick
  playerSelected();
}

/** A box that takes nothing keeps what is ours in the selection (a finger's hesitant pan that became a box costs
 *  nothing; Esc and Deselect let go), and `keep` (touch) an enemy or a mine looked at too. */
function boxSelect(x0, y0, x1, y1, add, keep = false) {
  const a = toWorld(Math.min(x0, x1), Math.min(y0, y1)), b = toWorld(Math.max(x0, x1), Math.max(y0, y1));
  const us = G.units.filter(u => { const s = body(u); return u.team === G.me && !u.inside && s.x >= a.x - s.r && s.x <= b.x + s.r && s.y >= a.y - s.r && s.y <= b.y + s.r; }); // (the box touches its body)
  // An army box near the base takes the army, not the workers mining beside it (a box of workers only takes them).
  const fighters = us.filter(u => !u.d.worker);
  if (us.length) { select(fighters.length ? fighters : us, add); return; }
  const bs = G.bldgs.filter(bb => bb.team === G.me && bb.x >= a.x && bb.x <= b.x && bb.y >= a.y && bb.y <= b.y);
  if (bs.length) select([bs[0]], false); else if (!add && !keep && !playerSel().length) { setSelection([]); updateHud(); }
}

const damagedMachine = e => e?.kind === 'unit' && !e.d.living && e.hp < e.maxhp && !enemies(G.me, e.team);
const damaged = e => damagedMachine(e) || (e?.kind === 'bldg' && e.team === G.me && e.done && e.maxhp - e.hp >= 1);

/** Validate before releasing the selection, including on a phone where the next tap starts a new job. */
function orderRepair(units, target) {
  const workers = units.filter(u => u.d.worker && canRepair(u, target));
  if (!workers.length) {
    toast('Stop the machine and bring a worker beside it', true);
    return false;
  }
  for (const u of workers) repair(u, target);
  marker(target.x, target.y, ALLY); flashTarget(target); sfx('move', voice(workers));
  return true;
}

/** A gold mine. */
const field = (e) => e && e.kind === 'node' ? e : null;

/** While placing on touch: put the ghost under the finger, or hide it when the finger is over the HUD (a lift there
 *  must not build under a button, Cancel included). Returns whether the finger is over the map. */
function ghostAt(ev) {
  const overMap = document.elementFromPoint(ev.clientX, ev.clientY) === cv;
  if (!overMap) { ui.place.tx = ui.place.ty = -99; return false; }
  const p = canvasPos(ev), w = toWorld(p.x, p.y); Object.assign(ui.place, placeTile(ui.place.type, w.x, w.y)); return true;
}

/** Top-left tile for placing `type` with the cursor at (wx, wy). */
function placeTile(type, wx, wy) {
  const d = BUILDINGS[type];
  return { tx: Math.round(wx / TILE - d.w / 2), ty: Math.round(wy / TILE - d.h / 2) };
}


/** Whether a mouse's left click that gives workers a job lets go of them: where its left click orders (RIGHT CLICK ONLY:
 *  they stay). */
const leftJob = () => drag.ptype !== 'touch' && leftOrders();

/**
 * On touch, once harvesters have a job (gather, build, repair) let go of them: the next tap on the map is then just a
 * tap, not "walk here", and the job carries on. The target's blink confirms the order. A mouse's `left` click that gave
 * the job (`leftJob`) lets go of them too, for the same reason; after a right click the selection stays.
 */
function releaseWorkers(units, left = false) {
  if ((drag.ptype !== 'touch' && !left) || !units.length || !units.every(u => u.d.worker)) return;
  setSelection([]); updateHud();
}

/** Right-click / tap-on-ground semantics: context-sensitive order for the selection. `left`: a mouse's left click. */
function commandAt(wx, wy, hit = pick(wx, wy), left = false) {
  const sel = orderSel(); if (!sel.length) return;
  const units = sel.filter(x => x.kind === 'unit'), bl = sel.filter(x => x.kind === 'bldg');
  let job = false; // harvesters were given work
  if (bl.length && !units.length) {
    const producers = bl.filter(b => b.done && b.d.trains?.length);
    if (!producers.length) return;
    for (const b of producers) setRally(b, wx, wy, field(hit));
    marker(wx, wy, ALLY); sfx('move'); clearMode(); return;
  }
  if (hit && hit.kind !== 'node' && enemies(G.me, hit.team)) { for (const u of units) if (canHit(u, hit)) attackEnt(u, hit); else moveTo(u, hit.x, hit.y); marker(hit.x, hit.y, FOE); sfx('attack', voice(units)); }
  else if (field(hit)) {
    // (an empty mine takes nobody in: the sim sends its workers on to the nearest mine with gold, or they stand)
    if (hit.amount <= 0 && units.some(u => u.d.worker)) toast('This mine is empty', true);
    for (const u of units) if (u.d.worker) startGather(u, hit); else moveTo(u, wx, wy);
    marker(wx, wy, '#4fd1c5'); sfx('move', voice(units));
    if (units.some(u => u.d.worker)) {
      if (hit.amount > 0) tutorialMineOrder();
      flashTarget(hit); job = true;
    }
  }
  else if (hit && hit.kind === 'bldg' && hit.team === G.me && !hit.done && units.some(u => u.d.worker)) { for (const u of units) if (u.d.worker) startBuild(u, hit); marker(wx, wy, ALLY); flashTarget(hit); sfx('move', voice(units)); job = true; }
  else if (damaged(hit) && units.some(u => u.d.worker)) {
    job = orderRepair(units, hit);
    if (job) for (const u of units) if (!u.d.worker && u !== hit) moveTo(u, wx, wy);
  }
  else { formation(units, wx, wy); marker(wx, wy, '#5ad67d'); sfx('move', voice(units)); }
  clearMode();
  if (job) releaseWorkers(units, left);
}

/** Whether a left click on `hit` (null: the ground) with `units` selected is an order, in the MOUSE setting's LEFT OR
 *  RIGHT CLICK: the ground, a mine, an enemy; with a worker among them, a site of ours. What else
 *  is ours, and an ally's, is selected. */
const orderTarget = (hit, units) => !hit || hit.kind === 'node' || enemies(G.me, hit.team)
  || (hit.kind === 'bldg' && hit.team === G.me && units.some(u => u.d.worker) && !hit.done);

/** What a click or tap at (wx, wy) hit, `hit` or the unit of the last one: the second of a double counts on the unit of
 *  the first, even if it has moved a little since (only when it hit nothing else, or one of our buildings behind it: its
 *  whole body). */
function secondOf(hit, wx, wy, at) {
  const prev = at - lastPick.t < 400 && G.units.find(u => u.id === lastPick.id && !u.dead && (u.team === G.me || visibleEnt(u)));
  const behind = prev && prev.team === G.me && hit?.kind === 'bldg' && hit.team === G.me;
  return prev && (!hit || hit.kind === 'node' || behind) && fromBody(prev, { x: wx, y: wy }) <= touchReach() * (behind ? 1 : 2) ? prev : hit;
}

function attackGround(units, wx, wy) {
  attackMoveGroup(units, wx, wy);
  marker(wx, wy, FOE); sfx('attack', voice(units)); clearMode();
}

/** What a tap on the map does while an order from the card is armed (the orders themselves: ARMED in ui.js). */
const armedTap = {
  attack(units, wx, wy) {
    const hit = pick(wx, wy);
    if (hit && hit.kind !== 'node' && enemies(G.me, hit.team)) { for (const u of units) if (canHit(u, hit)) attackEnt(u, hit); else attackMove(u, hit.x, hit.y); marker(hit.x, hit.y, FOE); sfx('attack', voice(units)); clearMode(); }
    else attackGround(units, wx, wy);
  },
  repair(units, wx, wy) {
    const hit = pick(wx, wy);
    if (damaged(hit)) {
      const accepted = orderRepair(units, hit);
      clearMode();
      if (accepted) releaseWorkers(units, leftJob());
      return;
    }
    toast(hit && hit.kind === 'bldg' && hit.team === G.me ? 'That building is not damaged' : 'Choose a damaged friendly machine or one of your damaged buildings', true);
    clearMode();
  },
  move: (units, wx, wy) => commandAt(wx, wy, undefined, leftJob()),
  gather(units, wx, wy) {
    const mine = nodeAt(wx, wy);
    if (!mine || mine.amount <= 0) { toast(mine ? 'This mine is empty' : `Choose a ${myFaction().ore} mine`, true); return; }
    commandAt(wx, wy, mine, leftJob());
  },
  rally: (units, wx, wy) => commandAt(wx, wy),
};

// Local placements come back in submission order. A late receipt may flash the site, but
// can only release the selection that submitted it. Rejoining starts a fresh Game.
const placements = new WeakMap();
function finishPlacement(order, accepted) {
  const { place, tx, ty, touch, keep, release } = order;
  place.pending = false;
  if (accepted) {
    sfx('build');
    flashTarget(G.bldgs.find(b => b.team === G.me && b.tx === tx && b.ty === ty));
    if (ui.place === place && !keep) {
      if (touch || release) setSelection([]); else clearMode();
    }
  }
  updateHud();
}

export function placementReceipt(e) {
  const orders = placements.get(liveGame());
  if (!orders?.length || orders[0].tx !== e.tx || orders[0].ty !== e.ty) return;
  finishPlacement(orders.shift(), e.accepted);
}

function leftAction(wx, wy, add, at) {
  if (G.over) return;
  const sel = orderSel(), units = sel.filter(x => x.kind === 'unit');
  if (ui.place) {
    const p = ui.place;
    if (p.pending) return;
    const builder = units.filter(u => u.d.worker).sort((a, b) => dist(a, { x: p.tx * TILE, y: p.ty * TILE }) - dist(b, { x: p.tx * TILE, y: p.ty * TILE }))[0];
    const err = placeBuilding(G.me, p.type, p.tx, p.ty, builder);
    if (err) { toast(err, true); return; }
    const touch = drag.ptype === 'touch';
    const order = { place: p, tx: p.tx, ty: p.ty, touch, keep: !touch && add, release: leftJob() && units.every(u => u.d.worker) };
    if (inLockstep()) {
      const game = liveGame();
      if (!placements.has(game)) placements.set(game, []);
      placements.get(game).push(order);
      p.pending = true; setHint();
    } else finishPlacement(order, true);
    return;
  }
  const tap = ARMED[ui.mode] && armedTap[ui.mode];
  if (tap) { tap(units, wx, wy); return; }
  const touch = drag.ptype === 'touch'; // (a finger: only with a Build page open, touchTap)
  const hit = touch ? pick(wx, wy) : secondOf(pick(wx, wy), wx, wy, at);
  if (!touch && !add && units.length && leftOrders() && orderTarget(hit, units)) {
    if (ui.mode) { clearMode(); updateHud(); } else commandAt(wx, wy, hit, true); // (a Build page: closed, as by a right click)
    return;
  }
  if (hit && hit.kind !== 'node') { selectOrDouble(hit, add, at); return; }
  if (add) return;
  if (hit) select([hit]); // a gold mine: shows what is left
  else if (touch || !sel.length) { setSelection([]); updateHud(); } // (an enemy or a mine looked at: let go)
  else if (units.length) groundHint(); // ours stay selected (RIGHT CLICK ONLY, or a building): Esc and Deselect let go
}

/** Single-finger tap: select own things, otherwise command the current selection. */
function touchTap(wx, wy, at) {
  if (G.over) return;
  if (ui.place || ui.mode) { leftAction(wx, wy, false); return; }
  const sel = orderSel(), units = sel.filter(x => x.kind === 'unit'), bl = sel.filter(x => x.kind === 'bldg'), hit = secondOf(pick(wx, wy), wx, wy, at);
  if (damagedMachine(hit) && units.some(u => u.d.worker && u !== hit)) { commandAt(wx, wy, hit); return; }
  // Only workers selected and a tap on a mine where another of ours stands: the mine (gather), not the worker by it.
  const node = field(hit && hit.kind === 'unit' && hit.team === G.me && hit.d.worker && !ui.sel.includes(hit) && units.length && units.every(u => u.d.worker) && nodeAt(wx, wy));
  if (node) { commandAt(wx, wy, node); return; }
  if (hit && hit.kind !== 'node' && hit.team === G.me) {
    if (bl.length && !units.length && hit.kind === 'bldg' && !hit.done) { select([hit]); return; }
    // (A damaged building is still selected by a tap: on touch, repairs go through the Repair button.)
    if (units.some(u => u.d.worker) && hit.kind === 'bldg' && !hit.done) { commandAt(wx, wy); return; }
    selectOrDouble(hit, false, at); notePick(ui.sel, at); return; // (fighters tapped one by one: the group hint)
  }
  if (units.length) { commandAt(wx, wy); return; }
  // A building selected and a tap elsewhere: let go of it (rally points are set with the Rally button on touch).
  if (hit) select([hit]); else { setSelection([]); updateHud(); }
}

/** Wire every input surface: the map canvas, the minimap, the SELECT button and the keyboard. */
export function bindInput() {
  bindCanvas();
  bindMinimap();
  bindSelectButton();
  bindKeys();
}

/** The map: pointer down / move / up (tap, box, one-finger pan with glide, two-finger pan and pinch), the wheel. */
function bindCanvas() {
  cv.addEventListener('contextmenu', e => e.preventDefault());
  // The middle button pans: no autoscroll, no paste, no click.
  for (const t of ['mousedown', 'auxclick']) cv.addEventListener(t, e => { if (e.button === 1) e.preventDefault(); });
  // Any touch anywhere (the map, a button, the minimap) catches a gliding camera, like a spinning list.
  window.addEventListener('pointerdown', () => { fling.caught = !!(fling.vx || fling.vy); stopGlide(); }, true);
  cv.addEventListener('pointerdown', ev => {
    if (!input.enabled()) return;
    cv.setPointerCapture(ev.pointerId); const p = canvasPos(ev); pointers.set(ev.pointerId, p); drag.ptype = ev.pointerType;
    if (ev.pointerType === 'touch') { if (pointers.size === 2) { cancelHold(); if (drag.held) endHoldBox(); if (ui.place) ui.place.tx = ui.place.ty = -99; drag.down = false; drag.box = false; drag.pan = false; const [a, b] = [...pointers.values()]; pan = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; return; } if (pointers.size > 2) return; }
    if (ev.button === 1 && ev.pointerType === 'mouse') { mid = p; edge.x = edge.y = 0; return; } // (a drag of the map: no selection, no order)
    if (ev.button === 2) { const w = toWorld(p.x, p.y); if (ui.box) { ui.box = false; boxButton(); return; } if (ui.place || ui.mode) { clearMode(); return; } commandAt(w.x, w.y); return; }
    if (ev.button !== 0) return;
    // A touch that stops a gliding camera does nothing else.
    drag.quiet = ev.pointerType === 'touch' && fling.caught;
    // The touch-down point is the first glide sample: a quick flick may arrive as a single (coalesced) move.
    fling.samples = [{ t: ev.timeStamp, x: p.x, y: p.y }];
    drag.down = true; drag.box = false; drag.pan = false; drag.held = false; drag.at = ev.timeStamp; drag.sx = drag.cx = p.x; drag.sy = drag.cy = p.y; drag.shift = ev.shiftKey;
    // Placing on touch: the ghost appears under the finger (green or red) and follows it; it is placed where it lifts.
    if (ui.place && ev.pointerType === 'touch' && !drag.quiet) ghostAt(ev);
    // Touch: a finger that rests here arms a box (a ring fills under it); one that moves at once pans, as ever.
    if (ev.pointerType === 'touch') startHold(ev);
  });
  cv.addEventListener('pointermove', ev => {
    const p = canvasPos(ev); if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, p);
    if (mid && (!(ev.buttons & 4) || !input.enabled())) mid = null; // (let go while another button stays down; a card came up)
    if (mid) { cam.x -= (p.x - mid.x) / cam.zoom; cam.y -= (p.y - mid.y) / cam.zoom; clampCam(); mid = p; return; }
    if (pan && pointers.size >= 2) {
      // Two fingers: pan with the midpoint, pinch to zoom around it.
      const [a, b] = [...pointers.values()]; const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
      cam.x -= (c.x - pan.x) / cam.zoom; cam.y -= (c.y - pan.y) / cam.zoom; clampCam();
      if (pan.d > 20 && c.d > 20) zoomAt(c.d / pan.d, c.x, c.y);
      pan = c; return;
    }
    if (ui.place && ev.pointerType === 'touch') { if (drag.down && !drag.quiet) ghostAt(ev); }
    else if (ui.place) { const w = toWorld(p.x, p.y); Object.assign(ui.place, placeTile(ui.place.type, w.x, w.y)); }
    if (drag.down) {
      const px = drag.cx, py = drag.cy; drag.cx = p.x; drag.cy = p.y;
      if (drag.held && beforeHold(ev) && Math.hypot(p.x - drag.sx, p.y - drag.sy) > 10) unarmHold(); // (it moved in time: a pan)
      if (!drag.box && !drag.pan && Math.hypot(p.x - drag.sx, p.y - drag.sy) > (ev.pointerType === 'touch' ? 10 : 5)) {
        cancelHold(); // (it moved before the hold: a pan)
        // Touch: one finger pans the map unless SELECT is armed (then it draws a box); a mouse always draws a box.
        if (ev.pointerType === 'touch' && !ui.box && !ui.place) drag.pan = true; else drag.box = !ui.place && (!ui.mode || ui.box);
      }
      if (drag.pan) {
        cam.x -= (p.x - px) / cam.zoom; cam.y -= (p.y - py) / cam.zoom; clampCam();
        fling.samples.push({ t: ev.timeStamp, x: p.x, y: p.y }); while (fling.samples.length > 2 && ev.timeStamp - fling.samples[0].t > 120) fling.samples.shift();
      }
    }
    if (ev.pointerType === 'mouse') { const m = 14; edge.x = p.x < m ? -1 : p.x > view.w - m ? 1 : 0; edge.y = p.y < m ? -1 : p.y > view.h - m ? 1 : 0; }
  });
  const endPointer = ev => {
    const p = canvasPos(ev); pointers.delete(ev.pointerId); if (pointers.size < 2) pan = null;
    cancelHold();
    if (mid && !(ev.buttons & 4)) { mid = null; if (ev.button === 1) return; } // (the middle button let go)
    if (!drag.down) return; drag.down = false;
    if (!input.enabled()) { if (drag.held) endHoldBox(); drag.box = false; drag.pan = false; return; }
    if (drag.pan) { // let go mid-swipe: the camera glides on
      drag.pan = false;
      const a = fling.samples[0], b = fling.samples[fling.samples.length - 1], dt = b && a ? (b.t - a.t) / 1000 : 0;
      // Lifted while still moving (a pause before lifting means "stop here").
      if (dt > 0.01 && ev.timeStamp - b.t < 120) { fling.vx = -(b.x - a.x) / dt / cam.zoom; fling.vy = -(b.y - a.y) / dt / cam.zoom; }
      fling.samples = []; return;
    }
    if (drag.held && beforeHold(ev)) unarmHold(); // (lifted in time: a tap)
    if (drag.box) {
      drag.box = false;
      // (a hold lifted where it rested: nothing selected, nothing ordered; the hint said drag)
      const lifted = drag.held && Math.hypot(p.x - drag.sx, p.y - drag.sy) < 10;
      if (!lifted) boxSelect(drag.sx, drag.sy, p.x, p.y, drag.shift, ev.pointerType === 'touch');
      if (drag.held) { endHoldBox(); return; }
      if (ui.box === 'held') boxDone = true; // a quick hold-and-box must not leave SELECT armed on release
      if (ui.box === 'once') { ui.box = false; boxButton(); }
      return;
    }
    if (drag.quiet) return;
    const w = toWorld(p.x, p.y);
    if (ui.place && ev.pointerType === 'touch' && !ghostAt(ev)) return; // (lifted over the HUD: still placing, nothing built)
    if (ui.place && ev.pointerType !== 'touch') Object.assign(ui.place, placeTile(ui.place.type, w.x, w.y));
    if (ev.pointerType !== 'touch' && ui.box) { ui.box = false; boxButton(); return; } // (SELECT armed: a plain click lets it go and orders nothing)
    if (ev.pointerType === 'touch') touchTap(w.x, w.y, ev.timeStamp); else leftAction(w.x, w.y, ev.shiftKey, ev.timeStamp);
  };
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', ev => { pointers.delete(ev.pointerId); pan = null; mid = null; cancelHold(); if (drag.held) endHoldBox(); drag.down = false; drag.box = false; drag.pan = false; });
  cv.addEventListener('pointerleave', () => { edge.x = 0; edge.y = 0; });
  // Wheel pans; Ctrl+wheel (and trackpad pinch, which arrives as Ctrl+wheel) zooms around the cursor.
  cv.addEventListener('wheel', ev => {
    ev.preventDefault();
    if (ev.ctrlKey) { const p = canvasPos(ev), d = Math.max(-25, Math.min(25, ev.deltaMode ? ev.deltaY * 25 : ev.deltaY)); zoomAt(Math.exp(-d * 0.01), p.x, p.y); return; }
    cam.x += ev.deltaX / cam.zoom; cam.y += ev.deltaY / cam.zoom; clampCam();
  }, { passive: false });
}

/** Minimap: left drag scrolls, right click (or armed move/attack) orders. */
function bindMinimap() {
  let mmDown = false;
  const mmAt = (ev, cmd) => {
    const r = mm.getBoundingClientRect(); const wx = (ev.clientX - r.left) / r.width * WW, wy = (ev.clientY - r.top) / r.height * WH;
    if (!cmd) { centerOn(wx, wy); return; }
    const units = orderSel().filter(x => x.kind === 'unit');
    if (!units.length) return;
    if (ui.mode === 'attack') { attackGround(units, wx, wy); return; }
    formation(units, wx, wy);
    marker(wx, wy, '#5ad67d'); sfx('move', voice(units)); ui.mode = null; setHint();
  };
  mm.addEventListener('contextmenu', e => e.preventDefault());
  // A finger is too blunt to aim at the view box on a small minimap: on touch the minimap grows while held, a drag
  // moves the view by the finger's travel (wherever it started), and only a quick tap jumps.
  let mmTouch = null;
  const mmEnd = () => { mmDown = false; if (mmTouch) { if (!mmTouch.moved) centerOn(mmTouch.wx, mmTouch.wy); mmTouch = null; mm.classList.remove('big'); } };
  mm.addEventListener('pointerdown', ev => {
    if (!input.enabled()) return; mm.setPointerCapture(ev.pointerId);
    if (ev.button === 2 || ARMED[ui.mode]?.minimap) { mmAt(ev, true); return; }
    if (ev.pointerType === 'touch') {
      // Layout size, not the on-screen box: the minimap may still be shrinking back from the last touch.
      const r = mm.getBoundingClientRect(), w = mm.clientWidth, h = mm.clientHeight;
      mmTouch = { sx: ev.clientX, sy: ev.clientY, x0: cam.x, y0: cam.y, moved: false, wx: (ev.clientX - r.left) / w * WW, wy: (ev.clientY - (r.bottom - h)) / h * WH };
      mm.classList.add('big'); return;
    }
    mmDown = true; mmAt(ev, false);
  });
  mm.addEventListener('pointermove', ev => {
    if (mmTouch) {
      const dx = ev.clientX - mmTouch.sx, dy = ev.clientY - mmTouch.sy;
      if (!mmTouch.moved && Math.hypot(dx, dy) > 6) mmTouch.moved = true;
      if (mmTouch.moved) { const r = mm.getBoundingClientRect(); cam.x = mmTouch.x0 + dx / r.width * WW; cam.y = mmTouch.y0 + dy / r.height * WH; clampCam(); }
      return;
    }
    if (mmDown) mmAt(ev, false);
  });
  mm.addEventListener('pointerup', mmEnd); mm.addEventListener('pointercancel', () => { if (mmTouch) mmTouch.moved = true; mmEnd(); });
}

/**
 * SELECT, with HOME and ARMY beside it. Touch: hold it and drag a box with the other hand, or tap it to arm one box
 * drag. A mouse: a click arms one box drag, a click on the map (or Esc, or SELECT again) lets it go. The row shows on any
 * device with a touch screen (also touch laptops), as soon as a finger touches the map, and with the desktop HUD.
 */
function bindSelectButton() {
  const bx = $('btnBox');
  if (bx) {
    const row = [bx, $('btnHome'), $('btnArmy')];
    let touched = matchMedia('(any-pointer: coarse)').matches;
    const show = () => { for (const b of row) b.hidden = !(touched || deskHud.matches); };
    show();
    cv.addEventListener('pointerdown', ev => { if (ev.pointerType === 'touch') { touched = true; show(); } });
    deskHud.addEventListener('change', () => { show(); resize(); }); // (a window grown or shrunk past the desktop HUD's size: the map's room past the foot goes by the row)
    if (deskHud.matches) bx.title = 'Click, then drag a box on the map';
    for (const b of row) b.addEventListener('mousedown', ev => ev.preventDefault()); // (a click leaves the focus where it was: Space and Enter stay the game's)
    let downAt = 0, viaPointer = false;
    bx.addEventListener('pointerdown', ev => { ev.stopPropagation(); if (ev.pointerType === 'mouse') return; ev.preventDefault(); viaPointer = true; downAt = ev.timeStamp; boxDone = false; ui.box = ui.box ? false : 'held'; boxButton(); });
    bx.addEventListener('pointerup', ev => { if (ev.pointerType === 'mouse') return; if (ui.box === 'held') ui.box = !boxDone && ev.timeStamp - downAt <= 350 ? 'once' : false; boxButton(); });
    bx.addEventListener('pointercancel', () => { ui.box = false; boxButton(); });
    bx.addEventListener('click', () => { if (viaPointer) { viaPointer = false; return; } ui.box = ui.box ? false : 'once'; boxButton(); }); // a mouse, a keyboard
    bx.addEventListener('contextmenu', ev => ev.preventDefault());
  }
}

/** Hotkeys: control groups, alerts, an idle factory, pause, Home, the command card's keys (the controls scheme's:
 *  cards.js gives each button its key); held keys for the camera (in WASD, W A S D only move it). */
function bindKeys() {
  window.addEventListener('keydown', ev => {
    if (!$('leave').hidden || ev.target.tagName === 'INPUT' || $('dutyPanel').open) return;
    const k = ev.key;
    if (!ev.metaKey) held.add(ev.code); // (with Cmd down a Mac sends no keyup for the letter)
    if (k === 'Escape' && helpOpen()) { closeHelp(); ev.preventDefault(); return; } // the help sheet: Esc closes it first (the game's keys work under it)
    if (!$('options').hidden) return; // OPTIONS on top (options.js: Esc closes it)
    if (paused() && (k === 'p' || k === 'P' || k === 'Escape')) { togglePause(); ev.preventDefault(); return; }
    if (!input.enabled()) return;
    if (/^[1-9]$/.test(k)) {
      if (ev.ctrlKey || ev.metaKey) { saveGroup(+k); ev.preventDefault(); } else recallGroup(+k, ev.shiftKey);
      return;
    }
    if (k === ' ') { if (!ev.repeat) jumpToAlert(); ev.preventDefault(); return; } // (held: one look, not a spin)
    if (k === ',') { selectIdleFactory(); return; }
    if (k === 'p' || k === 'P') { stopGlide(); togglePause(); return; }
    if (k === 'Escape') { doCommand('esc'); return; }
    if (k === 'Backspace') { askLeave(); ev.preventDefault(); return; }
    if (k === 'Home') { goHome(); ev.preventDefault(); return; }
    // WASD: by the key's place (`ev.code`), on any layout: W A S D move the camera (camKeys), never an order; a card
    // button's key is its slot's; Q the army. CLASSIC: by the letter (`ev.key`), so a letter stays its command's.
    const grid = wasd();
    if (grid && PAN_CODES.includes(ev.code) && !ev.ctrlKey && !ev.metaKey) return;
    const is = (key) => (grid ? ev.code === 'Key' + key : key.toLowerCase() === k.toLowerCase());
    // (the commander's selection, lent to the HUD: its card's keys order nothing, letters pan as with nothing selected)
    const items = lent.fn() ? [] : cardItems(); const it = items.find(i => i.key && i.key !== 'Esc' && is(i.key));
    if (it && !it.dis && !ev.ctrlKey && !ev.metaKey && !ev.repeat) { doCommand(it.id, ev.shiftKey ? 5 : 1); invalidateCard(); ev.preventDefault(); return; } // (Shift: five of a unit; a held key's repeats order nothing: a key held to pan must not toggle Dig In or queue on)
    if (!it && is('Q')) selectArmy();
  });
  window.addEventListener('keyup', ev => { held.delete(ev.code); });
  addEventListener('blur', letGo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
}
const PAN_CODES = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
/** The keys' and the mouse edge's pan, in world px a second: the same time across the map on any window at any zoom
 *  (it was 620 screen px a second, faster across the map the farther out; this is that at a 1440 px window's start
 *  zoom, 1.2). The drag and the finger keep to the pointer. */
const PAN_SPEED = 520;

/** Arrow keys / WASD (always in the WASD scheme; in the classic one when nothing is selected), mouse edge scrolling
 *  and the touch glide. */
export function camKeys(dt) {
  if (fling.vx || fling.vy) {
    cam.x += fling.vx * dt; cam.y += fling.vy * dt; clampCam();
    const k = Math.exp(-3.2 * dt); fling.vx *= k; fling.vy *= k;
    if (Math.hypot(fling.vx, fling.vy) < FLING_MIN) fling.vx = fling.vy = 0;
  }
  let dx = 0, dy = 0; const free = wasd() || !orderSel().length; // (classic: a selected enemy or field leaves WASD to the camera)
  const on = (arrow, letter) => held.has(arrow) || (free && held.has(letter));
  if (on('ArrowLeft', 'KeyA')) dx -= 1; if (on('ArrowRight', 'KeyD')) dx += 1;
  if (on('ArrowUp', 'KeyW')) dy -= 1; if (on('ArrowDown', 'KeyS')) dy += 1;
  if (drag.ptype === 'mouse' && !drag.down && !mid) { dx += edge.x; dy += edge.y; }
  if (dx || dy) { cam.x += dx * PAN_SPEED * dt; cam.y += dy * PAN_SPEED * dt; clampCam(); }
}
