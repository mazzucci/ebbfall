// What the command card holds for the selection: its buttons in fixed slots, each with its key (the controls scheme's:
// controls.js). Pure state, no DOM (card.js draws the buttons; test/cards.test.js reads every card the game can show).
import { G, UNITS, BUILDINGS, UPGRADES, ABILITIES, FACTIONS, canAfford, unlockOf, upgradeDesc, supMax, takes, QUEUE_MAX, unitCost, liveGame } from '../engine/index.js';
import { ui, playerSel, armedButton } from './ui.js';
import { keyed } from './controls.js';

/** The player's side (faction data: worker, headquarters, Build list pages). */
export const myFaction = () => FACTIONS[G.factions[G.me]] || FACTIONS.humans;
/** Mine's icon, by the selected workers' people: the Expedition's Bots drill the gold, the Kingdom's Villagers swing a pickaxe. */
const mineIcon = (units) => (units.some(u => u.d.worker && u.type === FACTIONS.vael.worker) ? 'gatherDrill' : 'gather');
/** Harvesters currently working on building b. */
export const buildersOf = (b) => G.units.filter(u => u.task.t === 'build' && u.task.b === b);
export const ROMAN = ['', 'I', 'II', 'III'];
/** A research's name at `lv` (1..3): its level's own name if it has one (the Kingdom's Trade), else its name and the
 *  level's numeral; `short`: the button's. */
export const upName = (u, lv, short = false) => {
  const own = (u.level_names || [])[lv - 1];
  if (own) return own[short ? 1 : 0];
  return (short && u.short || u.name) + (u.levels > 1 ? ' ' + ROMAN[lv] : '');
};

/** Earned levels that affect this unit, in the same words as the command card. */
export function unitUpgradeLevels(type, upgrades) {
  const d = UNITS[type];
  const applies = { weapons: d.weapon?.upDmg, armor: true, shields: d.shields, mine: d.worker, energy: !d.bio };
  return Object.entries(UPGRADES)
    .filter(([key, u]) => u.levels > 1 && upgrades[key] > 0 && applies[u.effect])
    .map(([key, u]) => upName(u, upgrades[key], true));
}

/**
 * The command card: three buttons a row (big enough for a thumb), fixed slots (slot = row * 3 + column) so a command
 * keeps its place. No Stop or Move buttons: a tap on the ground moves, Hold stops (their keys still work: `hidden`
 * items have a key but no button). Units have Deselect in the last slot; a building or field is let go with a tap on
 * the ground (a mouse: Esc). An armed order's own button
 * turns into its Cancel, so the card never grows a row. The Build list has a basic and an advanced page.
 */
const COLS = 3;
/** The fixed slots (Stelian, Nov 12: an action never shifts): Back on a Build page and the queue's Cancel in the
 *  bottom-right corner, Rally in the middle of the second row on every building that has it. */
const CORNER = 5, RALLY = 4;
/** Where a building's researches start: after the top row when it trains (its units have that row: three at most),
 *  else in the first slot. */
const researchFrom = (trains) => (trains ? COLS : 0);

/** The Build pages' slots this game (Stelian, Nov 12): a building keeps the slot it was first shown in and a newly
 *  opened one takes the first free slot, so nothing on a page ever moves (one that closes again leaves its slot
 *  empty, and gets it back when it opens). Per seat and page, forgotten when a new game starts (a new WASM game). */
const pages = { game: null, slots: new Map() };
function pageSlots(page) {
  if (pages.game !== liveGame()) { pages.game = liveGame(); pages.slots.clear(); }
  const k = G.me + ':' + page;
  if (!pages.slots.has(k)) pages.slots.set(k, new Map());
  return pages.slots.get(k);
}
/** Button `id`'s slot on a Build page (`slots`: its memory): the one it had, else the first free one but Back's. */
function pageSlot(slots, id) {
  if (!slots.has(id)) {
    const taken = new Set(slots.values());
    let s = 0;
    while (s === CORNER || taken.has(s)) s++;
    slots.set(id, s);
  }
  return slots.get(id);
}
/** Whether unit `u` could use ability `k` now (it has it, it is ready, it is not settling in or packing up). */
function canUse(u, k) {
  const slot = (UNITS[u.type].abilities || []).indexOf(k);
  return slot >= 0 && u.abCd[slot] <= 0 && u.swap <= 0; // (a cost it cannot pay is refused by the sim, with a toast)
}
/** The selection's abilities, one button each (in table order), packed (`pos`: its place among those shown): one
 *  still waiting for its tech is left out (its key does nothing), so players find it once researched. Grayed while none
 *  of its units can use it. No countdowns: a button comes back when it is ready. An automatic ability (Deploy) has no
 *  button. */
function abilityItems(units) {
  return Object.keys(ABILITIES).filter(k => !ABILITIES[k].auto && units.some(u => (UNITS[u.type].abilities || []).includes(k))).map((k) => {
    const a = ABILITIES[k], have = units.filter(u => UNITS[u.type].abilities.includes(k)), tech = unlockOf(k);
    if (tech && !G.upgrades[G.me][tech]) return null; // (waiting for its tech: hidden)
    const on = have.filter(u => u.mode === k).length;
    const pressed = a.toggle ? (on === have.length ? 'true' : on ? 'mixed' : 'false') : undefined;
    return { pressed, active: on > 0, id: 'a_' + k, label: a.name, key: a.hot, icon: k, dis: !have.some(u => canUse(u, k)), tip: a.desc };
  }).filter(Boolean).map((it, pos) => ({ ...it, pos }));
}

/** What a side spends, in its words ('gold', 'energy'), and the icon class its prices wear (`dot shard`, `dot bolt`). */
export const money = () => myFaction().money || 'gold';
export const moneyDot = () => (money() === 'energy' ? 'dot bolt' : 'dot shard');

export function duration(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`;
}

export function buildingLimit(k) {
  const d = BUILDINGS[k];
  if (!d.perHq && !d.single) return '';
  const mine = G.bldgs.filter(b => b.team === G.me), count = mine.filter(b => b.type === k).length;
  if (d.single && count) return `Only one ${d.name}.`;
  if (d.perHq && count >= d.perHq * mine.filter(b => b.done && b.d.hq).length) {
    const hq = BUILDINGS[myFaction().hq].name;
    return d.perHq === 1 ? `One ${d.name} per ${hq}` : `Maximum of ${d.perHq} ${(d.short || d.name).toLowerCase()}s per ${hq} reached.`;
  }
  return '';
}

const production = { build: BUILDINGS, train: UNITS, research: UPGRADES };
/** The offer on a build, train or research button. A missing prerequisite or a finished
 *  research has no offer (or hotkey). A shortage keeps the offer and its refusal feedback. */
export function productionOffer(kind, key, producer) {
  const d = production[kind][key], team = G.me, upgrades = G.upgrades[team];
  if (d.req) {
    const unlocked = UPGRADES[d.req] ? upgrades[d.req] : G.bldgs.some(b => b.team === team && b.type === d.req && b.done);
    if (!unlocked) return null;
  }

  let cost = d.cost;
  const offer = {};
  if (kind === 'research') {
    const level = upgrades[key] + 1;
    if (level > d.levels) return null;
    offer.level = level;
    cost = d.cost[level - 1];
  }
  const shortages = [];
  let short = kind === 'build' ? buildingLimit(key) : '';
  if (kind === 'train' && producer?.queue.length >= QUEUE_MAX) short = 'Queue is full';
  if (short) shortages.push(short);
  if (kind === 'train') {
    cost = unitCost(upgrades, key);
    const f = myFaction(), n = takes(key), [used, cap] = G.sup[team];
    offer.places = [n, f.grid ? 'grid' : 'population'];
    const supply = BUILDINGS[f.supply].name;
    const supplyReasons = [f.grid ? `Needs grid: build a ${supply}.` : `Population full. Build a ${supply}.`,
      f.grid ? 'Grid at maximum.' : 'Population at its limit.'];
    shortages.push(...supplyReasons);
    if (!short && used + n > cap) short = supplyReasons[cap >= supMax() ? 1 : 0];
  }
  const gold = `Not enough ${money()} (needs ${cost[0]}).`;
  shortages.push(gold);
  if (!short && !canAfford(team, cost)) short = gold;
  return { ...offer, cost, poor: !!short, short, mayShort: shortages };
}

/** A building's requirement depth: 0 with none, 1 when it needs a building with none, and so on. */
const depth = (k) => {
  const d = BUILDINGS[k];
  return d?.req ? 1 + depth(d.req) : 0;
};
/** The Build list's two pages for side `f`: the sim's lists, with every defense (a building that fights and trains
 *  nothing: the Watchtower, the Sentry mast) on the basic page, after its own buildings, so it opens there before
 *  Advanced (Stelian, Nov 13). A fixed layout: a defense is on the basic page from the start of a game. */
export function buildPages(f) {
  const defense = (k) => !!BUILDINGS[k].weapon && !BUILDINGS[k].trains?.length;
  return { basic: [...f.buildBasic.filter(k => !defense(k)), ...[...f.buildBasic, ...f.buildAdvanced].filter(defense)], advanced: f.buildAdvanced.filter(k => !defense(k)) };
}
/** A Build list page in the order its buildings unlock: by requirement depth, the page's own order breaking ties. */
const byUnlock = (page) => page.map((k, i) => [k, i, depth(k)]).sort((a, b) => a[2] - b[2] || a[1] - b[1]).map(([k]) => k);

export function cardItems() {
  const sel = playerSel();
  if (!sel.length) return []; // a field or an enemy: nothing to command
  const units = sel.filter(x => x.kind === 'unit'), bl = sel.filter(x => x.kind === 'bldg'); const items = [];
  const at = (slot, it) => { while (items.some(i => i.slot === slot)) slot++; it.slot = slot; items.push(it); }; // never two in a slot
  // Packing (Stelian, Nov 11 and 12): buttons of a type (units, researches, orders, abilities) go from their first free
  // slot, with no gap among them; the actions (Back, Rally, Deselect, a Cancel) keep their own slot, never shifted.
  const next = (it) => at(0, it);
  const hidden = (it) => items.push({ ...it, hidden: true, slot: -1 });
  const bldgItem = (k) => {
    const d = BUILDINGS[k], offer = productionOffer('build', k);
    return offer && { ...offer, id: 'b_' + k, label: d.short || d.name.split(' ').pop(), fullName: d.name, key: d.hot, por: ['bldg', k], tip: `${d.desc} One builder: ${duration(d.build)}.` };
  };
  // What its requirement does not allow yet is left out and its key does nothing (owner, 2026-11-03: players find the
  // tech tree out as it opens); the open ones take the first free slots, in the order they unlock when several open at
  // once (Stelian, Nov 11: no empty slots), and keep them for the game (Nov 12: a newly opened building is appended and
  // never moves the others).
  const back = { id: 'esc', label: 'Back', key: 'Esc', cancel: true, icon: 'back' };
  if (units.length && (ui.mode === 'build' || ui.mode === 'build2')) {
    const { basic, advanced } = buildPages(myFaction()), adv = ui.mode === 'build2', page = adv ? advanced : basic, slots = pageSlots(adv ? 'build2' : 'build');
    const kept = (it) => at(pageSlot(slots, it.id), it);
    at(CORNER, adv ? { ...back, id: 'build1' } : back); // (Back first: it keeps the bottom-right slot on both pages)
    byUnlock(page).map(bldgItem).filter(Boolean).forEach(kept);
    const otherPage = (adv ? basic : advanced).map(bldgItem).filter(Boolean);
    otherPage.forEach(hidden); // B then K still builds a Workshop from the keyboard
    // Advanced only once something on it can be built (the Barracks or the Recruiting post stands), in the first free
    // slot then (after the basic page's four: slot 4, the second row's middle; the defense opens with it and comes first).
    if (!adv && otherPage.length) kept({ id: 'build2', label: 'Advanced', key: 'V', icon: 'advanced', tip: otherPage.map(it => BUILDINGS[it.por[1]].name).join(', ') });
  } else if (units.length) {
    const workers = units.some(u => u.d.worker), onlyWorkers = units.every(u => u.d.worker);
    const canShoot = units.some(u => u.d.weapon); // (no Attack for an Observer or Medics)
    const orders = [...(canShoot ? [{ id: 'attack', label: 'Attack', key: 'A', icon: 'attack' }] : []), { id: 'hold', label: 'Hold', key: 'H', icon: 'hold' }];
    const work = [{ id: 'build', label: 'Build', key: 'B', icon: 'build' }, { id: 'gather', label: 'Mine', key: 'G', icon: mineIcon(units), tip: `Then tap a ${myFaction().ore} mine: they dig its ${myFaction().ore} and carry it home.` }, { id: 'repair', label: 'Repair', key: 'R', icon: 'repair', tip: 'Tap a damaged building or a friendly machine parked beside the worker. A full repair costs a quarter of its price.' }].filter(it => it.id !== 'repair' || myFaction().repairs); // (both peoples repair buildings now; kept for one that does not)
    const abilities = abilityItems(units);
    // Every button ability the selection has, hidden ones too: the room they take, so the card keeps its shape (Deselect
    // in its place) when a tech lands.
    const span = Object.keys(ABILITIES).filter(k => !ABILITIES[k].auto && units.some(u => (UNITS[u.type].abilities || []).includes(k))).length;
    if (onlyWorkers) { work.forEach(next); orders.forEach(next); abilities.forEach(next); }
    else {
      orders.forEach(next); abilities.forEach(next); // (the orders, then the abilities shown, packed)
      // Workers in an army: after them. Where the army's abilities need the room (the card keeps its three rows), Build
      // stays and Mine and Repair give way (their keys still work in CLASSIC; a tap on a field or a damaged
      // building still gathers or repairs).
      const room = COLS * 3 - 1 - orders.length - span; // (the last slot: Deselect)
      if (workers) work.forEach((it, i) => i < Math.max(1, room) ? next(it) : hidden(it));
    }
    // Let go of units (a tap on the ground would move them): the last slot of the card.
    at(Math.ceil((Math.max(orders.length + span - 1, ...items.map(i => i.slot)) + 2) / COLS) * COLS - 1, { id: 'deselect', label: 'Deselect', key: 'Esc', cancel: true, icon: 'x' });
    hidden({ id: 'move', label: 'Move', key: 'M', icon: 'move' }); hidden({ id: 'stop', label: 'Stop', key: 'S', icon: 'stop' });
  } else if (bl.length === 1 || (bl.length && bl.every(o => o.done && o.type === bl[0].type))) {
    // One building, or several finished ones of a kind (a double-tap): their shared card, shown for the one with the
    // shortest queue (where a unit goes next).
    const b = bl.length === 1 ? bl[0] : leastBusy(bl);
    if (!b.done && !buildersOf(b).length) at(0, { id: 'resume', label: 'Resume', key: 'R', icon: 'resume', tip: `Send the nearest ${UNITS[myFaction().worker].name} to finish construction` });
    if (!b.done) at(2, { id: 'cancelb', label: 'Cancel', key: 'X', cancel: true, icon: 'x', tip: 'Cancel construction (75% refund)' });
    const trains = b.done ? b.d.trains || [] : [];
    // Its actions first, in their fixed slots: Rally in the middle of the second row, the queue's Cancel in the corner
    // (always there on a building that trains, grayed out with nothing queued, so the card keeps its shape).
    if (trains.length) {
      at(RALLY, { id: 'rally', label: 'Rally', key: 'R', icon: 'rally', tip: 'Then tap where new units should go' });
      const last = mostBusy(bl).queue.at(-1);
      at(CORNER, { id: 'cancelq', label: 'Cancel', key: 'X', cancel: true, dis: !last, ...(last ? { por: ['unit', last], badge: true } : { icon: 'x' }), tip: 'Cancel the last unit in the queue (refund)' });
    }
    // The units it can train now, packed from the first slot (the top row: three at most) in the order they unlock (as
    // the Build page: by requirement depth, the table's order breaking ties), so a newly unlocked unit comes last and
    // moves none of the others; one whose building is missing is left out (its key does nothing).
    const unitDepth = (t) => (UNITS[t].req ? 1 + depth(UNITS[t].req) : 0);
    const ordered = trains.slice().sort((a, b) => unitDepth(a) - unitDepth(b));
    for (const t of ordered) {
      const d = UNITS[t], offer = productionOffer('train', t, b);
      if (offer) at(0, { ...offer, id: 't_' + t, label: d.name, key: d.hot, por: ['unit', t], tip: `${d.desc} Training time: ${duration(d.build)}.` });
    }
    if (b.done && b.d.researches.length) {
      // Each research in its own slot, in the table's order: from the first slot, or the second row's left on a
      // building that trains (so a unit unlocked moves none of them). A finished one leaves its slot empty.
      // While one runs, its own button becomes the Cancel, in its place: nothing else moves between idle and
      // busy, so a key or a second tap meant for another research never cancels this one.
      const busy = researching(bl);
      const from = researchFrom(trains.length);
      const cancelr = busy && { id: 'cancelr', label: 'Cancel', key: 'C', cancel: true, icon: busy.research.type, badge: true, tip: 'Cancel the research (full refund)' };
      b.d.researches.forEach((k, i) => {
        const u = UPGRADES[k], place = (it) => at(from + i, it);
        if (busy?.research.type === k) { place(cancelr); return; }
        const offer = productionOffer('research', k);
        if (!offer) return;
        const lv = offer.level, fullName = upName(u, lv);
        const elsewhere = G.bldgs.find(o => o.team === G.me && o.research?.type === k);
        let reason = '';
        if (elsewhere) reason = `${elsewhere.d.name} is researching ${fullName}.`;
        else if (bl.every(o => o.research)) {
          const current = busy.research.type;
          reason = `${busy.d.name} is researching ${upName(UPGRADES[current], G.upgrades[G.me][current] + 1)}.`;
        }
        place({ ...offer, id: 'r_' + k, fullName, label: upName(u, lv, true), key: u.hot, dis: !!reason, reason, icon: k,
          tip: `${upgradeDesc(k, myFaction())} ${u.time[lv - 1]} s.` });
      });
    }
  }
  // An armed order: its button becomes Cancel (Esc), lit, in the same place.
  const armedId = armedButton(), armedAt = items.find(i => i.id === armedId && !i.hidden);
  if (armedAt) {
    Object.assign(armedAt, { id: 'esc', label: 'Cancel', key: 'Esc', cancel: true, active: true, icon: 'back', por: null, cost: null, places: null, tip: 'Cancel the order' });
    // One live Cancel at a time (Deselect stays); the queue's keeps its slot, grayed out, so the card keeps its shape.
    for (let i = items.length - 1; i >= 0; i--) if (items[i].id === 'cancelq') items[i].dis = true; else if (items[i].id.startsWith('cancel')) items.splice(i, 1);
  }
  return keyed(items.sort((p, q) => p.slot - q.slot));
}

/** Of several buildings of a kind: the one with the shortest queue (then the most progress, then by id). */
export const leastBusy = (bs) => bs.slice().sort((p, q) => p.queue.length - q.queue.length || q.prog - p.prog || p.id - q.id)[0];
/** The first of them researching (what a research Cancel shows and cancels). */
export const researching = (bs) => bs.find(o => o.research);
/** The one with the longest queue (a Cancel takes its last unit). */
export const mostBusy = (bs) => bs.slice().sort((p, q) => q.queue.length - p.queue.length || p.id - q.id)[0];

