// The commander's model-facing JSON, one object per line, turned into a plan edit's wire numbers (ARCHITECTURE.md,
// "Commander"; crates/endfall-sim/src/world/commander/codec.rs). Shared by the browser client, the relay and the
// offline lab (claude/commander-lab/), so it is pure: no DOM, no engine, no I/O. The sim checks every id, kind and rule
// again; this only checks shape and types and says clearly what is wrong, so a model can fix its line.
//
//   adapt(line, ctx) -> { wire: Float64Array } | { say: string } | { error: string }
//
// `wire` is what `Game.planEdit` takes: the edit's numbers without the command code and owner (`[op, ...]`).
// `ctx` is `{ vocab, plan?, groups? }`: `vocab` from `vocabulary(data, people)` (data: src/engine/pkg/data.js's default
// export); `plan` the current `planStatus()`, refreshed after each applied edit (only `before` needs it); `groups` the
// header's group labels (`{g1: [ids]}`, stable across header calls). An insert with no `pos` or `before` goes last.
//
// The format (claude/commander-lab/PROMPT.md teaches it):
//   a line with an item is an insert:   {"id":3,"train":"trooper","n":5,"when":{"gold":200},"pos":0}
//   items:   {"build":"barracks","at":[tx,ty],"builder":id?}  {"train":kind,"n":1..50,"from":buildingId?}
//            {"research":upgrade}  {"move":G,"to":[tx,ty]}  {"attack":G,"to":[tx,ty]} or {"attack":G,"target":enemyId}
//            {"gather":G,"mine":mineId}  {"hold":G,"to":[tx,ty],"r":tiles}  {"defend":[tx,ty],"r":tiles}
//            {"rules":{"retreat":0..99,"repairers":0..16,"focus":kind}}
//   groups:  {"units":[ids]}  {"select":{"kinds":[...],"near":[tx,ty],"r":tiles,"count":n}}  "g1" or {"group":"g1"}
//   when:    {"gold":n}  {"ready":{"kind":k,"n":n}}  {"built":k}  {"done":itemId}  {"at":"m:ss"}
//   edits:   {"op":"replace","id":3,<item>}  {"op":"cancel","id":3}  {"op":"reorder","id":3,"pos":0|"before":id}
//            {"op":"clear"} {"op":"pause"} {"op":"resume"} {"op":"on"} {"op":"off"} {"op":"drive","commander":0|1}
//   saying:  {"say":"Barracks going up by the east mine."}

export const TILE = 32;
export const TICK_RATE = 30;
/** The sim's limits (world/commander/mod.rs, checks.rs). */
export const LIMITS = { id: 65535, train: 50, units: 255, radius: 128, gold: 100000, retreat: 99, repairers: 16, pos: 255 };

const OPS = { on: 0, off: 1, insert: 2, replace: 3, cancel: 4, reorder: 5, clear: 6, pause: 7, resume: 8 };
/** The `drive` edit: `[10, 1]` the commander drives, `[10, 0]` the player. Op 9 is reserved (the old release). */
export const DRIVE_OP = 10;
const ITEM_KINDS = ['build', 'train', 'research', 'move', 'attack', 'gather', 'hold', 'defend', 'rules'];
/** Keys each item kind may carry besides its own, `id`, `when` and (for an insert) `pos`/`before`. */
const ITEM_KEYS = {
  build: ['at', 'builder'], train: ['n', 'from'], research: [], move: ['to'], attack: ['to', 'target'],
  gather: ['mine'], hold: ['to', 'r'], defend: ['r'], rules: [],
};
const PEOPLE = { kingdom: 'humans', humans: 'humans', expedition: 'vael', vael: 'vael' };

const norm = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
/** "trooper (Guard)": a key with its player name where they differ, for refusals. */
const label = (keys, defs) => keys.map(k => norm(k) === norm(defs[k].name) ? k : `${k} (${defs[k].name})`);

/** Lookup tables for one people from the data tables: stable keys (and player names, as aliases) to schema indices. */
export function vocabulary(data, people) {
  const fkey = PEOPLE[norm(people)];
  const faction = data.factions[fkey];
  if (!faction) throw Error('Unknown people: ' + people);
  const { unitKinds, bldgKinds, upgrades } = data.schema;
  const bldgs = [...new Set([...faction.buildBasic, ...faction.buildAdvanced])];
  const units = [...new Set(bldgs.flatMap(b => data.buildings[b].trains))];
  const ups = [...new Set(bldgs.flatMap(b => data.buildings[b].researches ?? []))];
  // own kinds by player name, then by key (the name the player and the stream use wins); a word matches its plural
  // too ("knights"). `m` carries on from an earlier table: its words keep their kinds.
  const table = (keys, defs, index, m = new Map()) => {
    for (const k of keys) if (!m.has(norm(defs[k].name))) m.set(norm(defs[k].name), index.indexOf(k));
    for (const k of keys) if (!m.has(norm(k))) m.set(norm(k), index.indexOf(k));
    return m;
  };
  // any unit (a focus names the enemy's): the seat's own people's words first, so "Medic" is the Expedition's Medic
  // for an Expedition seat, though `medic` is the Kingdom Healer's key
  // (its own: the kinds it trains, and those needing one of its buildings: the Kingdom's Healer, the Expedition's Medic)
  const kin = unitKinds.filter(k => units.includes(k) || bldgs.includes(data.units[k].req));
  const allUnits = table(unitKinds, data.units, unitKinds, table(kin, data.units, unitKinds));
  return {
    people: faction.name, key: fkey, worker: faction.worker, hq: faction.hq, supply: faction.supply,
    unit: table(units, data.units, unitKinds), bldg: table(bldgs, data.buildings, bldgKinds),
    upgrade: table(ups, data.upgrades, upgrades), anyUnit: allUnits,
    keys: { unit: label(units, data.units), bldg: label(bldgs, data.buildings), upgrade: label(ups, data.upgrades) },
  };
}

class Bad extends Error {}
const bad = (msg) => { throw new Bad(msg); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const whole = (v, what, min, max) => {
  if (!Number.isInteger(v) || v < min || v > max) bad(`${what}: a whole number ${min} to ${max}, got ${JSON.stringify(v)}`);
  return v;
};
const num = (v, what, min, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(`${what}: a number ${min} to ${max}, got ${JSON.stringify(v)}`);
  return v;
};
const tile = (v, what) => {
  if (!Array.isArray(v) || v.length !== 2) bad(`${what}: a tile [tx, ty], got ${JSON.stringify(v)}`);
  return [num(v[0], what + '[0]', 0, 4096), num(v[1], what + '[1]', 0, 4096)];
};
const px = (t) => (t + 0.5) * TILE;
const only = (o, keys, what) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${what}: unknown key "${k}" (allowed: ${keys.join(', ')})`);
};
function kind(table, keys, v, what, people) {
  if (typeof v !== 'string') bad(`${what}: a kind name, got ${JSON.stringify(v)}`);
  const n = norm(v);
  const i = table.get(n) ?? (n.endsWith('s') ? table.get(n.slice(0, -1)) : undefined)
    ?? (n.endsWith('ies') ? table.get(n.slice(0, -3) + 'y') : undefined);
  if (i === undefined) bad(`${what}: "${v}" is not one of the ${people}'s (${keys.join(', ')})`);
  return i;
}
const unitKind = (ctx, v, what) => kind(ctx.vocab.unit, ctx.vocab.keys.unit, v, what, ctx.vocab.people);
const bldgKind = (ctx, v, what) => kind(ctx.vocab.bldg, ctx.vocab.keys.bldg, v, what, ctx.vocab.people);

/** The latest tick the wire carries (a u32). */
export const TICK_MAX = 2 ** 32 - 1;

/** "m:ss" (or a number of seconds) as a tick, within the wire's u32. */
export function clockTick(v) {
  let tick;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) tick = Math.round(v * TICK_RATE);
  else {
    const m = typeof v === 'string' && /^(\d{1,7}):([0-5]\d)$/.exec(v.trim());
    if (!m) bad(`when.at: a game time "m:ss", got ${JSON.stringify(v)}`);
    tick = (Number(m[1]) * 60 + Number(m[2])) * TICK_RATE;
  }
  if (tick > TICK_MAX) bad(`when.at: at most ${Math.floor(TICK_MAX / TICK_RATE / 60)}:00, got ${JSON.stringify(v)}`);
  return tick;
}

function when(ctx, w) {
  if (w === undefined || w === null) return [0];
  if (!isObj(w) || Object.keys(w).length !== 1) bad('when: one of {"gold":n} {"ready":{"kind":k,"n":n}} {"built":k} {"done":id} {"at":"m:ss"}');
  const [k, v] = Object.entries(w)[0];
  switch (k) {
    case 'gold': return [1, whole(v, 'when.gold', 0, LIMITS.gold)];
    case 'ready': {
      if (!isObj(v)) bad('when.ready: {"kind":k,"n":n}');
      only(v, ['kind', 'n'], 'when.ready');
      return [2, unitKind(ctx, v.kind, 'when.ready.kind'), whole(v.n ?? 1, 'when.ready.n', 1, 65535)];
    }
    case 'built': return [3, bldgKind(ctx, v, 'when.built')];
    case 'done': return [4, whole(v, 'when.done', 1, LIMITS.id)];
    case 'at': return [5, clockTick(v)];
    default: bad(`when: unknown condition "${k}" (gold, ready, built, done, at)`);
  }
}

function group(ctx, g, what) {
  if (typeof g === 'string' || (isObj(g) && 'group' in g)) {
    const name = typeof g === 'string' ? g : g.group;
    if (isObj(g)) only(g, ['group'], what);
    const ids = ctx.groups?.[name];
    if (!Array.isArray(ids) || !ids.length) bad(`${what}: no group "${name}" now (${Object.keys(ctx.groups ?? {}).join(', ') || 'none'})`);
    return group(ctx, { units: ids }, what);
  }
  if (!isObj(g)) bad(`${what}: a group: {"units":[ids]}, {"select":{...}} or a group name "g1"`);
  only(g, ['units', 'select'], what);
  if (Array.isArray(g.units) && g.select === undefined) {
    if (!g.units.length || g.units.length > LIMITS.units) bad(`${what}.units: 1 to ${LIMITS.units} unit ids`);
    const ids = g.units.map((u, i) => whole(u, `${what}.units[${i}]`, 1, 2 ** 32 - 1));
    return [0, ids.length, ...ids];
  }
  if (isObj(g.select) && g.units === undefined) {
    const s = g.select;
    only(s, ['kinds', 'near', 'r', 'count'], what + '.select');
    const kinds = s.kinds === undefined ? [] : Array.isArray(s.kinds) ? s.kinds : bad(`${what}.select.kinds: a list of kinds`);
    const ks = kinds.map((k, i) => unitKind(ctx, k, `${what}.select.kinds[${i}]`));
    if (new Set(ks).size !== ks.length) bad(`${what}.select.kinds: a kind twice`);
    const [x, y] = s.near === undefined ? [0, 0] : tile(s.near, what + '.select.near').map(px);
    const r = s.near === undefined ? 0 : num(s.r ?? 8, what + '.select.r', 0, LIMITS.radius);
    if (s.near === undefined && s.r !== undefined) bad(`${what}.select.r: give "near" with it`);
    return [1, ks.length, ...ks, x, y, r, whole(s.count ?? 0, what + '.select.count', 0, LIMITS.units)];
  }
  bad(`${what}: either "units" or "select"`);
}

/** An item line's body as wire numbers, from whichever item key it carries. */
function body(ctx, o, k) {
  const v = o[k];
  switch (k) {
    case 'build': {
      const [tx, ty] = o.at === undefined ? bad('build: needs "at":[tx,ty] (its top-left tile)') : tile(o.at, 'build.at');
      if (!Number.isInteger(tx) || !Number.isInteger(ty)) bad('build.at: whole tiles');
      return [0, bldgKind(ctx, v, 'build'), tx, ty, o.builder === undefined ? 0 : whole(o.builder, 'builder', 1, 2 ** 32 - 1)];
    }
    case 'train':
      return [1, unitKind(ctx, v, 'train'), whole(o.n ?? 1, 'train.n', 1, LIMITS.train),
        o.from === undefined ? 0 : whole(o.from, 'train.from', 1, 2 ** 32 - 1)];
    case 'research':
      return [2, kind(ctx.vocab.upgrade, ctx.vocab.keys.upgrade, v, 'research', ctx.vocab.people)];
    case 'move': {
      const [x, y] = o.to === undefined ? bad('move: needs "to":[tx,ty]') : tile(o.to, 'move.to').map(px);
      return [3, ...group(ctx, v, 'move'), x, y];
    }
    case 'attack': {
      if ((o.to === undefined) === (o.target === undefined)) bad('attack: either "to":[tx,ty] (attack-move) or "target":enemyId');
      const target = o.to !== undefined ? [1, ...tile(o.to, 'attack.to').map(px)] : [0, whole(o.target, 'attack.target', 1, 2 ** 32 - 1)];
      return [4, ...group(ctx, v, 'attack'), ...target];
    }
    case 'gather':
      if (o.mine === undefined) bad('gather: needs "mine":mineId (from the header\'s mines)');
      return [5, ...group(ctx, v, 'gather'), whole(o.mine, 'gather.mine', 1, 2 ** 32 - 1)];
    case 'hold': {
      const [x, y] = o.to === undefined ? bad('hold: needs "to":[tx,ty]') : tile(o.to, 'hold.to').map(px);
      return [6, ...group(ctx, v, 'hold'), x, y, num(o.r ?? 4, 'hold.r', 0, LIMITS.radius)];
    }
    case 'defend': {
      const [x, y] = tile(v, 'defend').map(px);
      return [7, x, y, num(o.r ?? 10, 'defend.r', 0, LIMITS.radius)];
    }
    case 'rules': {
      if (!isObj(v)) bad('rules: {"retreat":0..99,"repairers":0..16,"focus":kind}');
      only(v, ['retreat', 'repairers', 'focus'], 'rules');
      const focus = v.focus === undefined || v.focus === null ? 0
        : kind(ctx.vocab.anyUnit, ['any unit kind'], v.focus, 'rules.focus', 'game') + 1;
      return [8, focus, whole(v.retreat ?? 0, 'rules.retreat', 0, LIMITS.retreat),
        whole(v.repairers ?? 0, 'rules.repairers', 0, LIMITS.repairers)];
    }
  }
}

/** An item (`[id, when..., body...]`) from a line; `extra` are the edit's own keys allowed beside it. */
function item(ctx, o, extra, id = o.id) {
  const kinds = ITEM_KINDS.filter(k => k in o);
  if (kinds.length !== 1) bad(kinds.length ? `one item kind per line, got ${kinds.join(' and ')}` : `an item needs one of ${ITEM_KINDS.join(', ')}`);
  const k = kinds[0];
  only(o, [k, 'id', 'when', ...ITEM_KEYS[k], ...extra], k);
  return [whole(id, 'id', 1, LIMITS.id), ...when(ctx, o.when), ...body(ctx, o, k)];
}

/** A queue position from `pos` (0 first) or `before` (an item's id), else the end: the sim reads a place past the end
 *  as last, so an insert with neither sends the codec's largest (a u8). */
function position(ctx, o, op) {
  if (o.pos !== undefined && o.before !== undefined) bad(`${op}: "pos" or "before", not both`);
  if (o.pos !== undefined) return whole(o.pos, op + '.pos', 0, LIMITS.pos);
  const items = ctx.plan?.items;
  if (o.before !== undefined) {
    const id = whole(o.before, op + '.before', 1, LIMITS.id);
    const i = items?.findIndex(it => it.id === id) ?? -1;
    if (i < 0) bad(`${op}.before: no item #${id} in the plan${items ? '' : ' (no plan status)'}`);
    // a reorder takes its item out first: moving it later, the target sits one place nearer the front
    const from = op === 'reorder' ? items.findIndex(it => it.id === o.id) : -1;
    if (op === 'reorder' && from < 0) bad(`reorder: no item #${o.id} in the plan`);
    return from >= 0 && from < i ? i - 1 : i;
  }
  if (op === 'reorder') bad('reorder: needs "pos" (0 first) or "before":id');
  return LIMITS.pos;
}

function edit(ctx, o) {
  const op = o.op ?? (ITEM_KINDS.some(k => k in o) ? 'insert' : undefined);
  if (op === undefined) bad(`a line is an item (${ITEM_KINDS.join(', ')}), an "op" or a "say"`);
  if (typeof op !== 'string') bad('op: a word');
  switch (op) {
    case 'insert': return [OPS.insert, position(ctx, o, 'insert'), ...item(ctx, o, ['op', 'pos', 'before'])];
    case 'replace': {
      const id = whole(o.id, 'replace.id', 1, LIMITS.id);
      return [OPS.replace, id, ...item(ctx, o, ['op', 'newId'], o.newId ?? id)];
    }
    case 'cancel': only(o, ['op', 'id'], 'cancel'); return [OPS.cancel, whole(o.id, 'cancel.id', 1, LIMITS.id)];
    case 'reorder': {
      only(o, ['op', 'id', 'pos', 'before'], 'reorder');
      return [OPS.reorder, whole(o.id, 'reorder.id', 1, LIMITS.id), position(ctx, o, 'reorder')];
    }
    case 'clear': case 'pause': case 'resume': case 'on': case 'off':
      only(o, ['op'], op); return [OPS[op]];
    case 'drive': {
      only(o, ['op', 'commander'], 'drive');
      const c = o.commander === true ? 1 : o.commander === false ? 0 : whole(o.commander, 'drive.commander', 0, 1);
      return [DRIVE_OP, c];
    }
    case 'release': bad('release: gone (one driver at a time: the commander drives your units)');
    default: bad(`op: unknown "${op}" (insert, replace, cancel, reorder, clear, pause, resume, on, off, drive)`);
  }
}

/** One line (text or an already parsed object) as `{wire}`, `{say}` or `{error}`. Never throws. */
export function adapt(line, ctx) {
  let o = line;
  if (typeof line === 'string') {
    const text = line.trim();
    try { o = JSON.parse(text); } catch { return { error: 'not JSON: ' + text.slice(0, 60) }; }
  }
  try {
    if (!isObj(o)) bad('a line is one JSON object');
    if ('say' in o) {
      only(o, ['say'], 'say');
      if (typeof o.say !== 'string') bad('say: text');
      return { say: o.say };
    }
    return { wire: Float64Array.from(edit(ctx, o)) };
  } catch (e) {
    if (e instanceof Bad) return { error: e.message };
    return { error: 'malformed: ' + e.message };
  }
}
