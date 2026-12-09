// The command card's buttons (what they hold: cards.js), their details (a long press on touch, hover with a mouse),
// and what a button does (doCommand).
import { G, inLockstep, UNITS, BUILDINGS, castAbility, hasReq, canAfford, queueUnit, cancelQueue, stopUnit, holdUnit, startBuild, cancelConstruction, research, cancelResearch, dist } from '../engine/index.js';
import { $, ui, toast, playerSel, ARMED, setBox, setHint, clearMode, setSelection } from './ui.js';
import { updateHud } from './hud.js';
import { cardItems, myFaction, money, moneyDot, buildingLimit, leastBusy, researching, mostBusy } from './cards.js';
import { onControls } from './controls.js';
import { sfx, say } from './audio.js';
import { icon, glyph } from './icons.js';
import { statsHtml } from './stats.js';
import { portrait } from './gl/render.js';

let cardKey = '';
export function invalidateCard() { cardKey = ''; }
export { cardItems };
// A new controls scheme (controls.js) puts other keys on the buttons: drawn again at once.
onControls(() => { cardKey = ''; buildCard(); });

export function buildCard() {
  const items = cardItems().filter(i => !i.hidden);
  if (press.held && press.held[0] !== '@' && !items.some(i => i.id === press.held)) hideDetail(); // the held button is gone (selection changed; '@': held off the card)
  if (hover.button && !items.some(i => i.id === hover.button.dataset.id)) hideHover(); // the hovered one too
  // An army's card (fighters selected, not their build pages): a couple of orders, its blank slots' wells quiet
  // (style.css, the desktop HUD) so the buttons never sit in a field of boxes.
  const sel = playerSel(), army = sel.length > 0 && !/^build/.test(ui.mode || '') && sel.every(x => x.kind === 'unit') && sel.some(u => !u.d.worker);
  const c = $('cmd'); c.classList.toggle('army', army);
  const key = JSON.stringify(items.map(i => [i.id, i.dis, i.active, i.pressed, i.fullName, i.reason, i.label, i.slot, i.poor, i.tip, i.short, i.por, i.key, i.cost, i.places]));
  if (key === cardKey) return; cardKey = key;
  c.innerHTML = '';
  const slots = items.length ? items[items.length - 1].slot + 1 : 0;
  for (let s = 0, k = 0; s < slots; s++) {
    const it = items[k]?.slot === s ? items[k++] : null;
    if (!it) { const gap = document.createElement('div'); gap.className = 'cb gap'; c.appendChild(gap); continue; }
    const b = document.createElement('button');
    b.className = 'cb' + (it.active ? ' active' : '') + (it.cancel ? ' cancel' : '') + (it.poor ? ' poor' : '') + (it.badge ? ' badge' : '');
    b.dataset.id = it.id; // (the guided first game points at buttons by it)
    if (it.id === shaking.id && performance.now() < shaking.until) { b.classList.add('refused'); b.addEventListener('animationend', () => b.classList.remove('refused')); }
    b.disabled = !!it.dis && !it.reason;
    if (it.reason) b.setAttribute('aria-disabled', 'true'); // keep busy research inspectable by touch
    if (it.pressed !== undefined) b.setAttribute('aria-pressed', it.pressed);
    const words = [it.tip, it.short].filter(Boolean).join(' ');
    const name = it.fullName || it.label;
    if (it.cost) {
      const price = `${it.cost[0]} ${money()}`, places = it.places && placesText(it.places);
      b.setAttribute('aria-label', [it.reason, name, it.key, price, places, it.short].filter(Boolean).join(', '));
    }
    b.title = (it.reason ? it.reason + ' ' : '') + name + (it.key ? ` (${it.key})` : '') + (words ? ': ' + words : '');
    const pic = it.por ? glyph(it.por[1]) : it.icon ? icon(it.icon) : ''; // (a unit or a building: its symbol, `por` [what, kind])
    // (the price in the left column; a unit's population or grid, small, in the right: `places`)
    const places = it.places ? `<span class="p" title="${placesText(it.places)}">${icon(it.places[1] === 'grid' ? 'grid' : 'pop')}${it.places[0]}</span>` : '';
    b.innerHTML = (it.key ? `<span class="k">${it.key}</span>` : '') + `<span class="l">${it.label}</span>${pic}` + (it.cost ? `<span class="c"><span class="s"${it.cost[0] ? ` title="${it.cost[0]} ${money()}"><i class="${moneyDot()}"></i>${it.cost[0]}` : '>'}</span>${places}</span>` : '');
    b.addEventListener('pointerdown', ev => {
      ev.stopPropagation(); clearTimeout(press.timer); press.held = ''; press.at = ev.timeStamp;
      if (ev.pointerType === 'touch') press.timer = setTimeout(() => { press.held = it.id; showDetail(it); }, HOLD);
    });
    b.addEventListener('pointerleave', () => { clearTimeout(press.timer); if (hover.button === b) hideHover(); }); // slid off before the details showed
    b.addEventListener('pointerenter', ev => { if (ev.pointerType === 'mouse') showHover(b, it); });
    b.addEventListener('contextmenu', ev => ev.preventDefault()); // (the long-press menu of the browser)
    b.addEventListener('click', ev => {
      if (press.held === it.id) { press.held = ''; return; } // a long-press shows the details; it does not press the button
      if (it.dis) return;
      hideDetail(); doCommand(it.id, ev.shiftKey ? 5 : 1); cardKey = ''; updateHud(); // immediate feedback, even on slow frames
    });
    c.appendChild(b);
    if (hover.button?.dataset.id === it.id) showHover(b, it); // rebuilt under the mouse: its panel stays, up to date
  }
}

/** A unit's places in words: "1 population", "2 grid". */
const placesText = ([n, word]) => `${n} ${word}`;

// ---- the details of a command button: a long press (touch) or hover (mouse): its sprite, what it is, what it
// costs, its stats (stats.js), what it needs ----
/** A long press: the finger down this long (ms). The timer shows the details once it has passed; whether the press was
 *  long is decided when the finger lifts, by the events' own times (`at`: when it came down): on a busy page (a long
 *  frame) the timer can fire late, after a quick tap, and that tap must still press its button. */
const HOLD = 450;
const press = { timer: 0, held: '', hide: 0, at: 0 }, hover = { button: null, title: '' };
const SPRITE = 72; // (css px: the unit or building as it looks on the map, beside its name)
function showDetail(it, anchor = $('cmd')) {
  // (over the card, right-aligned; or over another anchor, left-aligned: the selection console's portrait)
  const box = $('cmdInfo'), r = anchor.getBoundingClientRect(), left = anchor !== $('cmd'); // (the card survives rebuilds; its buttons may not)
  const cost = (it.cost ? `<span class="c">${it.cost[0] ? `<i class="${moneyDot()}"></i>${it.cost[0]}` : ''}</span>` : '')
    + (it.places ? `<span class="pl">${icon(it.places[1] === 'grid' ? 'grid' : 'pop')}${placesText(it.places)}</span>` : ''); // (beside the price: "1 population", "2 grid")
  clearTimeout(press.hide);
  box.hidden = false; // shown first, then filled, so screen readers announce it
  if (left) { box.style.left = r.left + 'px'; box.style.right = ''; } else { box.style.right = (innerWidth - r.right) + 'px'; box.style.left = ''; }
  box.style.bottom = (innerHeight - r.top + 6) + 'px';
  const kind = /^[tb]_/.test(it.id) ? it.id.slice(2) : ''; // (a unit to train or a building to place: its stats)
  const head = `<b>${it.fullName || it.label}</b>${cost}${kind ? statsHtml(kind) : ''}`, pic = it.por ? portrait(it.por[0], it.por[1], SPRITE) : '';
  // What is short (the grid, else the money), on a desktop with all it may be in one place, unseen but the one that is
  // (style.css `.short`), so the panel keeps its size when a click spends the money or the last of the grid; on a touch
  // screen only the one, while it is short, as its words need the room.
  const may = it.mayShort || [];
  const short = may.length ? `<span class="short${may.length > 1 ? ' many' : ''}${it.short ? '' : ' off'}">${may.map(w => `<span${w === it.short ? '' : ' class="off"'}>${w}</span>`).join('')}</span>` : '';
  box.innerHTML = (pic ? `<span class="pic">${pic}</span><span class="hd">${head}</span>` : head) + `<span class="d">${[it.reason, it.tip, short].filter(Boolean).join(' ')}</span>`;
  // Wide enough for the stat rows on one line each; wider still, up to the screen's width, while it is too tall for
  // the room above the card (a short landscape phone and a long description).
  const room = Math.max(220, left ? innerWidth - r.left - 8 : r.right - 8);
  const chips = $('dutyChips').getBoundingClientRect();
  const minTop = rect => chips.height && rect.right > chips.left && rect.left < chips.right ? chips.bottom + 6 : 4;
  for (const width of [300, 380, 480, room]) {
    const w = width + (pic ? SPRITE + 10 : 0);
    box.style.maxWidth = Math.min(Math.max(w, r.width), room) + 'px';
    const rect = box.getBoundingClientRect();
    if (rect.top >= minTop(rect)) break;
  }
  const rect = box.getBoundingClientRect(), top = minTop(rect);
  if (rect.top < top) box.style.bottom = (innerHeight - r.top + 6 - (top - rect.top)) + 'px';
}
/** A long press (touch) on `el` shows `item()`'s details over `anchor`, as on a command button; a mouse has its title.
 *  (`item().id` starts with '@': it is not a button, so the card's rebuilds leave its panel be.) */
export function holdForDetail(el, item, anchor) {
  el.addEventListener('pointerdown', ev => {
    clearTimeout(press.timer); press.held = ''; press.at = ev.timeStamp;
    if (ev.pointerType === 'touch') press.timer = setTimeout(() => { const it = item(); if (it) { press.held = it.id; showDetail(it, anchor); } }, HOLD);
  });
  el.addEventListener('pointerleave', () => clearTimeout(press.timer));
  el.addEventListener('contextmenu', ev => ev.preventDefault());
}
function hideDetail() { clearTimeout(press.hide); $('cmdInfo').hidden = true; }
// Suppress the native tooltip only while the details panel is open, even if the card reuses the button.
function showHover(button, it) {
  if (hover.button !== button) {
    if (hover.button) hover.button.title = hover.title;
    hover.button = button;
    hover.title = button.title;
    button.removeAttribute('title');
  }
  showDetail(it);
}
function hideHover() {
  hover.button.title = hover.title;
  hover.button = null;
  hideDetail();
}
// The mouse left the card while it was rebuilt (the new button never saw it come in): the panel goes.
window.addEventListener('pointermove', ev => { if (hover.button && ev.pointerType === 'mouse' && !ev.target.closest?.('#cmd .cb')) hideHover(); }, true);
// Wherever the finger lifts (the button may have been rebuilt under it), the panel goes a moment later.
for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, (ev) => {
  clearTimeout(press.timer);
  if (press.held && t === 'pointerup' && ev.timeStamp - press.at < HOLD) { press.held = ''; hideDetail(); return; } // a quick tap the timer outran: a press after all
  if (press.held) { clearTimeout(press.hide); press.hide = setTimeout(hideDetail, 1200); setTimeout(() => { press.held = ''; }, 400); } // (after the click it swallows)
}, true);

/** A refused button press. Short of gold (or energy), or an ability that is already on or not ready: the button
 *  itself shakes (its cost flashes) with the error sound, no toast over the game (the long-press detail says what is
 *  short; a lit ability button says it is on). Anything else (no grid or population, either at its maximum,
 *  one Market a Castle, "Requires …": a decision to make, a building to raise) is
 *  a toast; so is a refusal for a button not on the card (a hotkey). The shake rides through card rebuilds
 *  (`shaking`): the rebuilt button carries it. */
let shaking = { id: '', until: 0 };
function refuse(id, err) {
  if (!/^Not enough (gold|energy)$| is already on$| is not ready$/.test(err) || !document.querySelector(`#cmd [data-id="${id}"]`)) { toast(err, true); return; }
  sfx('error');
  const short = /^Not enough (gold|energy)$/.exec(err);
  if (short) say(short[1]); // (the announcer says what is short)
  shaking = { id, until: performance.now() + 400 };
  cardKey = ''; buildCard(); // (now, whichever path pressed it: a fresh button starts the shake from the top)
}

// The room will play the purchase sound when it applies the order.
function purchaseFeedback() {
  if (inLockstep()) toast('Order sent', false, true, '', 1000);
  else sfx('build');
}

export function doCommand(id, times = 1) {
  const sel = playerSel(); const units = sel.filter(x => x.kind === 'unit'), bl = sel.filter(x => x.kind === 'bldg');
  if (id === 'deselect') { setSelection([]); ui.box = false; setBox(); updateHud(); return; }
  if (id === 'esc' && ui.mode === 'build2') { ui.mode = 'build'; return; } // Esc on the advanced page: back to the basic one
  if (id === 'esc') { if (ui.box) ui.box = false; else if (ui.mode || ui.place) clearMode(); else { ui.sel = []; updateHud(); } setBox(); setHint(); return; }
  if (id === 'stop') { units.forEach(stopUnit); clearMode(); return; }
  if (id === 'hold') { units.forEach(holdUnit); clearMode(); return; }
  if (ARMED[id]) { ui.mode = id; ui.place = null; setHint(); return; } // armed: the next tap on the map gives the order
  if (id === 'build' || id === 'build1') { ui.mode = 'build'; return; }
  if (id === 'build2') { ui.mode = 'build2'; return; }
  if (id.startsWith('b_')) {
    const k = id.slice(2);
    if (!hasReq(G.me, k)) { toast('Requires ' + BUILDINGS[BUILDINGS[k].req].name, true); return; }
    const limit = buildingLimit(k);
    if (limit) { refuse(id, limit); return; }
    if (!canAfford(G.me, BUILDINGS[k].cost)) { refuse(id, `Not enough ${money()}`); return; }
    ui.place = { type: k, tx: -99, ty: -99 }; ui.mode = 'place'; ui.box = false; setBox(); setHint(); return; // (no ghost until the pointer is over the map)
  }
  if (id.startsWith('a_')) { const k = id.slice(2), err = castAbility(units, k); if (err) refuse(id, err); return; } // (the cast event plays its sound; a toggle: the units its button names)
  if (id.startsWith('t_')) { // (`times`: Shift queues five, spread over the selected factories as it goes)
    let queued = 0;
    for (let i = 0; i < times; i++) {
      const b = bl.length && leastBusy(bl); if (!b) break;
      const err = queueUnit(b, id.slice(2)); if (err) { if (!queued || !/full$/.test(err)) refuse(id, err); break; } // (silent only at the queue's cap)
      queued++;
    }
    if (queued) purchaseFeedback();
    return;
  }
  if (id === 'resume') {
    const b = bl[0]; if (!b || b.done) return;
    const hs = G.units.filter(u => u.team === G.me && u.d.worker).sort((p, q) => (p.task.t === 'build') - (q.task.t === 'build') || dist(p, b) - dist(q, b));
    if (!hs.length) { toast(`No ${UNITS[myFaction().worker].name} to build it`, true); return; }
    startBuild(hs[0], b); sfx('move'); return;
  }
  if (id.startsWith('r_')) { const b = bl.find(o => !o.research) || bl[0]; if (!b) return; const e = research(b, id.slice(2)); if (e) refuse(id, e); else purchaseFeedback(); return; }
  if (id === 'cancelr') { const b = researching(bl); if (b) cancelResearch(b); return; }
  if (id === 'cancelb') { const b = bl[0]; if (b && !b.done) { cancelConstruction(b); if (!inLockstep()) ui.sel = []; } return; }
  if (id === 'cancelq') { const b = bl.length && mostBusy(bl); if (b && b.queue.length) cancelQueue(b, b.queue.length - 1); }
}

