// The Rust sim (WASM) behind the surface the client reads: a live `G` and `map`, entity
// objects with stable identity (selections hold them), and order functions that take those objects.
// State is mirrored from flat snapshot arrays after every step and order, so entity objects in hand are
// always current; the game loop's `advance` leaves the mirror for the next read of `G` (once a frame, however many
// ticks ran). Entity objects and their parts are updated in place: nothing is allocated per entity per tick. Requires the WASM module to be initialized first (index.js does it in the browser,
// tests call initSync).
import { Game, mapPreview as simMapPreview, checkLinkedSetup } from './pkg/endfall_sim.js';
import { TILE, DEFAULT_MW, DEFAULT_MH, UNITS, BUILDINGS, SCHEMA, FACTIONS } from './constants.js';
import { clamp } from './util.js';

export * from './constants.js';
export { clamp, clock, dist, fmt, mulberry, seatRaces } from './util.js';

// Snapshot record layouts, by field name (crates/endfall-sim/src/snapshot.rs declares them; pkg/data.js carries them).
const offsets = (fields) => Object.fromEntries(fields.map((f, i) => [f, i]));
const fu = offsets(SCHEMA.unit), fb = offsets(SCHEMA.bldg), fp = offsets(SCHEMA.proj), fn = offsets(SCHEMA.node), fi = offsets(SCHEMA.info), fs = offsets(SCHEMA.seat);
const US = SCHEMA.unit.length, BS = SCHEMA.bldg.length, PS = SCHEMA.proj.length, NS = SCHEMA.node.length, SS = SCHEMA.seat.length;
const UNIT_KEYS = SCHEMA.unitKinds, BLDG_KEYS = SCHEMA.bldgKinds, PROJ_KINDS = SCHEMA.projKinds, UPGRADE_KEYS = SCHEMA.upgrades, ABILITY_KEYS = SCHEMA.abilities;
const TASKS = SCHEMA.tasks, PHASES = SCHEMA.phases, OUT_WHYS = SCHEMA.outWhys, FACTION_KEYS = Object.keys(FACTIONS);

let game = null, dirty = true, occStale = false, gen = 0, radioSeen = -1, radioMe = -1;
/** The map's size in tiles and in world px: the game's, set when it starts (a two-seat map's before any). Live
 *  bindings: read them where they are used, never copy them at load. */
export let MW = DEFAULT_MW, MH = DEFAULT_MH, WW = MW * TILE, WH = MH * TILE;
const units = new Map(), bldgs = new Map(), nodes = new Map();
const S = {
  me: 0, seed: 0, diff: 1, mapKind: 0, factions: ['humans', 'humans'], teams: [0, 1], out: [false, false], outWhy: ['', ''], time: 0, tick: 0, units: [], bldgs: [], projs: [], res: [[0, 0], [0, 0]], sup: [[0, 0], [0, 0]],
  vis: new Uint8Array(MW * MH), explored: new Uint8Array(MW * MH), radio: [], radioVer: 0, signalWide: false, over: false, winner: -1, conceded: -1,
  stats: [0, 1].map(() => ({ built: 0, lost: 0, killed: 0, razed: 0 })), events: [], upgrades: [0, 1].map(() => Object.fromEntries(UPGRADE_KEYS.map(k => [k, 0]))),
};
const M = { rock: new Uint8Array(MW * MH), shade: new Float32Array(MW * MH), height: new Int8Array(MW * MH), occ: new Int32Array(MW * MH), nodes: [] };

const live = (k) => ({ enumerable: true, get() { sync(); return S[k]; } });
/** The world as the client sees it. Read-only: change it through the order functions below. */
export const G = Object.defineProperties({}, Object.fromEntries(Object.keys(S).map(k => [k, live(k)])));
export const map = Object.defineProperties({}, Object.fromEntries(Object.keys(M).map(k => [k, { enumerable: true, get() { sync(); if (k === 'occ') syncOcc(); return M[k]; } }])));
/** The occupancy grid (the largest snapshot, read only by placement and the scenery) is copied when it is read. */
function syncOcc() { if (occStale && game) { occStale = false; M.occ.set(game.occ()); } }

export const idx = (x, y) => y * MW + x;
export const inMap = (x, y) => x >= 0 && y >= 0 && x < MW && y < MH;
export const blocked = (x, y) => !inMap(x, y) || map.rock[idx(x, y)] || map.occ[idx(x, y)] !== 0;
/** The water level (the sim's World::water), and what a tile is against it, as the sim's Map::ground: 'land' above
 *  it, 'shallow' within two below, 'deep' further down (off the map: land). */
export let WATER = 0;
export const ground = (x, y) => {
  if (!inMap(x, y)) return 'land';
  const h = map.height[idx(x, y)];
  return h > WATER ? 'land' : h > WATER - 2 ? 'shallow' : 'deep';
};

/** Entities not in this snapshot (their `gen` is an older one) are gone. */
function retire(pool) { for (const [id, e] of pool) if (e.gen !== gen) { e.dead = true; pool.delete(id); } }

function sync() {
  if (!dirty || !game) return;
  dirty = false; gen++;
  const I = game.info();
  Object.assign(S, { time: I[fi.time], tick: I[fi.tick], over: !!I[fi.over], winner: I[fi.winner], conceded: I[fi.conceded], seed: I[fi.seed], diff: I[fi.diff], mapKind: I[fi.map_kind] });
  // A record per seat follows the info record, then each seat's upgrade levels.
  const n = I[fi.seats], lv = SCHEMA.info.length + n * SS;
  for (const k of ['factions', 'teams', 'out', 'outWhy', 'res', 'sup', 'stats', 'upgrades']) S[k].length = n;
  for (let t = 0; t < n; t++) {
    const o = SCHEMA.info.length + t * SS, at = (f) => I[o + fs[f]];
    S.factions[t] = FACTION_KEYS[at('faction')]; S.teams[t] = at('team'); S.out[t] = !!at('out');
    S.outWhy[t] = OUT_WHYS[at('out_why')]; // ('' in; 'conceded', 'buildings': its last building fell, 'helpless': nothing left to fight with, and no gold to train more)
    S.res[t] = [at('shards'), at('ether')]; S.sup[t] = [at('sup_used'), at('sup_cap')];
    S.stats[t] = Object.assign(S.stats[t] || {}, { built: at('built'), lost: at('lost'), killed: at('killed'), razed: at('razed') });
    const ups = S.upgrades[t] ||= {}; UPGRADE_KEYS.forEach((k, i) => { ups[k] = I[lv + t * UPGRADE_KEYS.length + i]; });
  }
  S.me = game.me(); S.replaying = game.replayEnd() > 0; S.vis.set(game.vis(S.me)); S.explored.set(game.explored(S.me)); occStale = true;
  // The Data centers' areas and the signal (crates/endfall-sim/src/world/radio.rs): this side's areas, its own and its
  // allies', as circles { x, y, r } (world px), and whether an Uplink gives its machines the signal everywhere
  // (`signalWide`), copied only when the sim listed them again; `radioVer` tells the renderer to redraw them.
  const rv = game.radioVer();
  if (rv !== radioSeen || S.me !== radioMe) {
    radioSeen = rv; radioMe = S.me; S.radioVer++;
    const c = game.radioCircles(S.me); S.radio = [];
    for (let i = 0; i + 2 < c.length; i += 3) S.radio.push({ x: c[i], y: c[i + 1], r: c[i + 2] });
    S.signalWide = game.radioWide(S.me);
  }

  const N = game.nodes(); M.nodes = [];
  for (let o = 0; o < N.length; o += NS) {
    const id = N[o + fn.id];
    let n = nodes.get(id);
    // (every node in a game is a gold mine, `s` tiles square: crates/endfall-sim/src/map.rs `lay_mines`)
    if (!n) nodes.set(id, n = { id, kind: 'node', type: 'mine', tx: N[o + fn.tx], ty: N[o + fn.ty], x: N[o + fn.x], y: N[o + fn.y], r: N[o + fn.r], w: N[o + fn.s], h: N[o + fn.s], max: N[o + fn.total], dead: false, gen, amount: 0, miners: 0 });
    n.gen = gen; n.amount = N[o + fn.amount]; n.miners = N[o + fn.miners];
    M.nodes.push(n);
  }
  retire(nodes);

  const B = game.buildings(); S.bldgs = [];
  for (let o = 0; o < B.length; o += BS) {
    const id = B[o + fb.id];
    let b = bldgs.get(id);
    if (!b) {
      const type = BLDG_KEYS[B[o + fb.kind]], d = BUILDINGS[type], tx = B[o + fb.tx], ty = B[o + fb.ty];
      bldgs.set(id, b = { id, kind: 'bldg', type, d, team: B[o + fb.team], tx, ty, w: d.w, h: d.h, x: (tx + d.w / 2) * TILE, y: (ty + d.h / 2) * TILE, r: Math.max(d.w, d.h) * TILE / 2, dead: false, gen, queue: [], rally: null, research: null });
    }
    b.gen = gen; b.hp = B[o + fb.hp]; b.maxhp = B[o + fb.maxhp]; b.sh = B[o + fb.sh]; b.maxsh = B[o + fb.maxsh]; b.progress = B[o + fb.progress]; b.done = !!B[o + fb.done]; b.prog = B[o + fb.prog]; b.flash = B[o + fb.flash]; b.aim = B[o + fb.aim];
    if (B[o + fb.has_rally]) { const r = b.rally ||= {}; r.x = B[o + fb.rally_x]; r.y = B[o + fb.rally_y]; r.node = nodes.get(B[o + fb.rally_node]) || null; } else b.rally = null;
    const q = b.queue; q.length = B[o + fb.queue_len]; for (let k = 0; k < q.length; k++) q[k] = UNIT_KEYS[B[o + fb.q0 + k]];
    if (B[o + fb.research]) { const r = b.research ||= {}; r.type = UPGRADE_KEYS[B[o + fb.research] - 1]; r.prog = B[o + fb.research_prog]; } else b.research = null;
    S.bldgs.push(b);
  }
  retire(bldgs);

  const U = game.units(); S.units = []; targets.length = 0;
  for (let o = 0; o < U.length; o += US) {
    const id = U[o + fu.id];
    let u = units.get(id);
    if (!u) { const type = UNIT_KEYS[U[o + fu.kind]]; units.set(id, u = { id, kind: 'unit', type, d: UNITS[type], team: U[o + fu.team], task: { t: null, phase: null, node: null, b: null, target: null }, abCd: [0, 0], dead: false, gen }); }
    u.gen = gen; u.x = U[o + fu.x]; u.y = U[o + fu.y]; u.hp = U[o + fu.hp]; u.maxhp = U[o + fu.maxhp]; u.sh = U[o + fu.sh]; u.maxsh = U[o + fu.maxsh]; u.r = U[o + fu.r]; u.face = U[o + fu.face]; u.flash = U[o + fu.flash];
    u.recovering = !!U[o + fu.recovering]; u.carry = U[o + fu.carry]; u.cd = U[o + fu.cd];
    // Abilities: seconds of cooldown left per slot (the kind's `abilities` order) and the toggle that is on.
    // (no ability is 0: never read a key at index -1, which is a slow property lookup)
    u.abCd[0] = U[o + fu.ab_cd0]; u.abCd[1] = U[o + fu.ab_cd1]; const mode = U[o + fu.mode];
    u.mode = mode > 0 ? ABILITY_KEYS[mode - 1] || null : null; u.swap = U[o + fu.swap]; u.settledArmor = U[o + fu.settled_armor];
    const t = TASKS[U[o + fu.task]], target = U[o + fu.target], task = u.task;
    task.t = t; task.phase = task.node = task.b = task.target = null;
    if (t === 'gather') { task.phase = PHASES[U[o + fu.phase]]; task.node = nodes.get(target) || null; }
    else if (t === 'attack' || t === 'repair') targets.push(u, target);
    else if (t === 'build') task.b = bldgs.get(target) || null;
    u.inside = t === 'gather' && task.phase === 'mine'; // (inside a gold mine: not drawn, not picked, out of reach)
    S.units.push(u);
  }
  retire(units);
  for (let i = 0; i < targets.length; i += 2) {
    const task = targets[i].task, id = targets[i + 1];
    const target = units.get(id) || bldgs.get(id) || null;
    if (task.t === 'repair') task.b = target;
    else task.target = target;
  }

  const P = game.projectiles(); S.projs = [];
  for (let o = 0; o < P.length; o += PS) S.projs.push({ x: P[o + fp.x], y: P[o + fp.y], type: PROJ_KINDS[P[o + fp.kind]], by: UNIT_KEYS[P[o + fp.by]], team: P[o + fp.team], ax: P[o + fp.aim_x], ay: P[o + fp.aim_y] });

  const ev = game.drainEvents();
  if (ev !== '[]') for (const e of JSON.parse(ev)) {
    if (e.t === 'burst') e.unit = e.unit >= 0 ? UNIT_KEYS[e.unit] : null; // (what fell: a unit's kind, null for a building)
    if (e.t === 'hit') e.air = e.air >= 0 ? UNIT_KEYS[e.air] : null; // (a flyer struck: its kind, for its impact up on its body)
    if (e.t === 'hit' && e.kind >= 0) { e.proj = PROJ_KINDS[e.kind]; e.by = UNIT_KEYS[e.by]; e.people = S.factions[e.team]; } // (a shot's impact: its projectile, the shooter's kind (undefined: a building's) and people, for its look)
    S.events.push(e);
  }
}
const targets = []; // Resolve attacks and repairs after every unit is in the mirror.

const touch = (r) => { dirty = true; sync(); return r; };
const err = (s) => s || null;

/** Start a new game on a fresh WASM world (so nothing from a previous game, even a failed call, carries over). */
/** Whether the game running is an online (lockstep) one: set by `resetGameForSeat`, cleared by every other start. */
let lockstep = false;
export const inLockstep = () => lockstep;
function fresh(g) {
  lockstep = false;
  if (game) { try { game.free(); } catch { /* already unusable */ } }
  game = g;
  units.forEach(u => { u.dead = true; }); bldgs.forEach(b => { b.dead = true; }); nodes.forEach(n => { n.dead = true; });
  units.clear(); bldgs.clear(); nodes.clear(); S.events.length = 0;
  // The per-tile grids at the map's size (made again only when it differs from the last game's).
  MW = game.mapW(); MH = game.mapH(); WW = MW * TILE; WH = MH * TILE;
  if (M.rock.length !== MW * MH) {
    const n = MW * MH;
    Object.assign(M, { rock: new Uint8Array(n), shade: new Float32Array(n), height: new Int8Array(n), occ: new Int32Array(n) });
    Object.assign(S, { vis: new Uint8Array(n), explored: new Uint8Array(n), radio: [] });
  }
  radioSeen = -1;
  M.rock.set(game.rock()); M.shade.set(game.shade()); M.height.set(game.height()); WATER = game.water();
  dirty = true; sync();
}
/** An online game (Notion: Multiplayer design): the room's setup, seen from seat `me`, in lockstep (orders go out to the
 *  relay; the network layer feeds the turns back). `seed` is the map's; `races` the seats' (RANDOM drawn: seatRaces);
 *  `teams` a team per seat (empty: each its own), `ai` the seats the AI plays (at `diff`, or each at its own: `diffs`, a
 *  level per seat; every client runs them alike), on a `size` x `size` map. Two people and no AI: the game a two-seat
 *  room always played. */
export function resetGameForSeat(seed, map, side, races, me, { teams = [], ai = [], diff = 1, diffs = [], size = DEFAULT_MW } = {}) {
  const f = (k) => { if (k === 'random') throw new Error('a RANDOM seat is drawn first (seatRaces)'); return Math.max(0, Object.keys(FACTIONS).indexOf(k)); }; // (an unknown race: the first)
  const any = ai.some(a => a);
  const g = Game.withSeats(seed >>> 0, any ? diff : 1, map, side, Uint32Array.from(races.map(f)), Uint8Array.from(teams),
    Uint8Array.from(races.map((_, s) => (ai[s] ? 1 : 0))), me, size, any && diffs.length === races.length ? Uint8Array.from(diffs) : undefined);
  g.startLockstep();
  fresh(g);
  lockstep = true; revealed = false; // (an online game: no staged-shot knobs, `revealAll`)
}
/** Why the sim refuses a single-player setup from a link (a challenge: the menu's `setup()`, seated), or '' (linked.rs:
 *  an extra guard after challenge.js's strict decoding). A duel as resetGame plays it (no teams, one level); a board as
 *  resetGameSeats does. */
export function checkLinked(g) {
  const f = (k) => Object.keys(FACTIONS).indexOf(k) >>> 0; // (an unknown race: out of range, refused)
  const many = g.players > 2, races = many ? g.races : [g.race, g.enemyRace];
  return checkLinkedSetup(g.kind >>> 0, g.size >>> 0, Uint32Array.from(races.map(f)), Uint8Array.from(many ? g.teams : []),
    Uint8Array.from(races.map((_, s) => (g.ai[s] ? 1 : 0))), g.diff >>> 0, Uint8Array.from(many ? g.diffs : []));
}
/** The WASM game itself (the network layer talks to it directly). */
export const liveGame = () => game;
/** `side` turns the seats around the map's starts; `race`, `enemy`: the player's and the AI's faction keys;
 *  `size`: the map's tiles across (96 or 128). */
export function resetGame(seed, diff, map = 0, side = 0, race = 'humans', enemy = 'humans', size = DEFAULT_MW) {
  const f = (k) => { const i = Object.keys(FACTIONS).indexOf(k); if (i < 0) throw new Error(`no race ${k}`); return i; }; // (a menu's RANDOM is drawn before)
  fresh(Game.withSize(seed >>> 0, diff, map, side, f(race), f(enemy), size));
}
/** A game for any number of seats, seen from seat `me` (single player's seat list; tests): each seat's race key, team
 *  (empty: each its own) and whether the AI plays it (empty: nobody), on a `size` x `size` map with a start per seat
 *  (96: 4, 128: 8); `diffs`, each AI seat's difficulty (empty: every AI at `diff`). Throws for a setup the sim
 *  cannot play. */
export function resetGameSeats(seed, diff, map, side, races, teams, ai, me, size = DEFAULT_MW, diffs = []) {
  const f = (k) => Math.max(0, Object.keys(FACTIONS).indexOf(k));
  fresh(Game.withSeats(seed >>> 0, diff, map, side, Uint32Array.from(races.map(f)), Uint8Array.from(teams),
    Uint8Array.from(ai.map(a => a ? 1 : 0)), me, size, diffs.length ? Uint8Array.from(diffs) : undefined));
}
export function step() { if (!game.canStep()) return false; game.step(); dirty = true; sync(); return true; }
/** One tick, mirrored at the next read of `G` or `map` (the game loop: once a frame, however many ticks it ran). */
export function advance() { if (!game.canStep()) return false; game.step(); dirty = true; return true; }
/** Mirror the ticks `advance` ran now (the game loop does, once its steps are done: the device test times it there). */
export function mirror() { sync(); }
/** Play the game just started again from its first tick (every side in view, no orders taken: the device test's run,
 *  bench.js); false if it cannot be. */
export function startReplay() {
  if (!game.startReplay()) return false;
  units.forEach(u => { u.dead = true; }); bldgs.forEach(b => { b.dead = true; }); nodes.forEach(n => { n.dead = true; });
  units.clear(); bldgs.clear(); nodes.clear(); S.events.length = 0;
  dirty = true; sync(); return true;
}
/** The tick the replay ends on (0: none). */
export const replayEnd = () => game.replayEnd();
/** The difficulty seat `seat`'s AI plays at (single player's seat list gives each its own). */
export const diffOf = (seat) => game.diffOf(seat);
export function stateHash() { return game.stateHash(); }
/** Record the game summary from now on (`on`; call it before the first step for the whole game), or stop. Off by
 *  default: only a reader between games needs it. Read-only on the world (no hash moves). */
export const recordSummary = (on) => game.recordSummary(!!on);
/** The game summary so far (crates/endfall-sim/src/summary/): each seat's economy, army, production, attacks, losses and
 *  what it saw of its foes, the main fights and how the game ended, for a reader between games; null unless recorded
 *  (`recordSummary`). Still readable once `G.over`. Nothing player-facing shows it. */
export function summary() { const j = game.summaryJson(); return j == null ? null : JSON.parse(j); }
const previews = [];
/** A map's layout for the menu's thumbnail, `size` x `size` tiles (96: four starts; 128: eight) with every start, one
 *  byte per tile: 0 ground, 1 rock, 2 a gold mine, 4 a start (3, a mine shaft once, unused). The last few are kept (a
 *  map generated alone costs a game's start as much again on a phone: the menu's thumbnail and the ground's starts,
 *  gl/groundplan.js, ask for the same one); each caller gets its own copy. */
export function mapPreview(seed, kind, size = DEFAULT_MW) {
  const key = `${seed >>> 0},${kind},${size}`;
  let hit = previews.find(p => p.key === key);
  if (!hit) { hit = { key, tiles: simMapPreview(seed, kind, size) }; previews.unshift(hit); previews.length = Math.min(previews.length, 4); }
  return hit.tiles.slice();
}

// ---- orders (the future network command set) ----
export const moveTo = (u, x, y) => touch(game.moveTo(u.id, x, y));
export const attackMove = (u, x, y) => touch(game.attackMove(u.id, x, y));
/** Attack-move for several units: together, at the pace of the slowest. */
export const attackMoveGroup = (us, x, y) => touch(game.attackMoveGroup(Uint32Array.from(us.map(u => u.id)), x, y));
export const attackEnt = (u, t) => touch(game.attackEnt(u.id, t.id));
export const stopUnit = (u) => touch(game.stopUnit(u.id));
export const holdUnit = (u) => touch(game.holdUnit(u.id));
export const startGather = (u, n) => touch(game.startGather(u.id, n.id));
export const startBuild = (u, b) => touch(game.startBuild(u.id, b.id));
export const canRepair = (worker, target) => game.canRepair(worker.id, target.id);
/** Worker repair uses the same wire order for a building or machine. */
export const repair = (u, b) => touch(game.repair(u.id, b.id));
export const formation = (us, x, y) => touch(game.formation(Uint32Array.from(us.map(u => u.id)), x, y));
/** Every unit of `us` that has the ability (by key) and can use it now does; null, or why nobody could. */
export const castAbility = (us, key) => touch(err(game.cast(Uint32Array.from(us.map(u => u.id)), key)));
/** Returns an error string, or null when the building was placed and paid for. */
export const placeBuilding = (team, type, tx, ty, builder) => touch(err(game.placeBuilding(team, type, tx, ty, builder ? builder.id : 0)));
/** Returns an error string, or null on success. */
export const queueUnit = (b, type) => touch(err(game.queueUnit(b.id, type)));
export const cancelQueue = (b, i) => touch(game.cancelQueue(b.id, i));
/** Research the next level of an upgrade at a Foundry; returns an error string or null. */
export const research = (b, type) => touch(err(game.research(b.id, type)));
export const cancelResearch = (b) => touch(game.cancelResearch(b.id));
/** Cancel an unfinished building (75% refund). */
export const cancelConstruction = (b) => touch(game.cancelConstruction(b.id));
export const setRally = (b, x, y, node) => touch(game.setRally(b.id, x, y, node ? node.id : 0));
/** Standing orders for the local seat. The Rust sim validates and clamps the complete replacement. */
export function setDuty(kind, params, expires = null, version = 1) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(params) || !Number.isInteger(version) ||
      (expires !== null && (!Number.isInteger(expires) || expires < 0))) return 'Malformed duty';
  let values;
  if (kind === 'economy') {
    if (typeof params.expand !== 'boolean' || Object.keys(params).some(k => !['workers', 'buffer', 'reserve', 'expand'].includes(k))) return 'Malformed duty';
    values = [params.workers, params.buffer, params.reserve, Number(params.expand)];
  } else if (kind === 'production') {
    if (Object.keys(params).some(k => k !== 'buildings' && k !== 'units')) return 'Malformed duty';
    const pairs = (targets = {}, keys) => {
      if (!record(targets)) return [NaN];
      const entries = Object.entries(targets);
      if (entries.length > keys.length) return [NaN];
      return [entries.length, ...entries.flatMap(([key, n]) => [keys.indexOf(key), n])];
    };
    values = [...pairs(params.buildings, BLDG_KEYS), ...pairs(params.units, UNIT_KEYS)];
  } else return 'Unknown duty';
  if (!values.every(Number.isInteger)) return 'Malformed duty';
  return err(game.setDuty(kind, version, Float64Array.from(values), expires ?? -1));
}
export const pauseDuty = (kind, paused = true) => typeof paused === 'boolean' ? err(game.pauseDuty(kind, paused)) : 'Malformed duty';
export const clearDuty = kind => err(game.clearDuty(kind));
export const dutyStatus = kind => JSON.parse(game.dutyStatus(kind));
export const dutyPreset = name => JSON.parse(game.dutyPreset(name));
/** Tests and tools only. */
export const disableAi = () => game.disableAi();
// The commander (ARCHITECTURE.md, "Commander"; src/client/commander/): this seat's plan, its stream and header.
/** A plan edit's wire numbers (`[op, ...]`, commander/adapter.js): null when applied, else why not. */
export const planEdit = (wire) => touch(err(game.planEdit(Float64Array.from(wire))));
/** The plan as the debug view and the driver chip read it: `{on, driver, paused, items, pending, ...}` or `{on: false}`. */
export const planStatus = () => JSON.parse(game.planStatus());
/** The stream's lines since the last call (`[{tick, rank, line, groups?}]`); `commanderWake`: whether they held a `!!`. */
export const commanderStream = () => JSON.parse(game.commanderStream());
export const commanderWake = () => game.commanderWake();
/** The header for the model's turn (it labels the groups: call it only for a turn); null before the commander was on. */
export const commanderHeader = () => JSON.parse(game.commanderHeader());
/** A plan for AI seat `seat` before the first step (play against Claude: claude/PLAN_VOCAB.md): null when set, else why
 *  not (refused in an online game). What it clamped: `planNotes`. */
export const setPlan = (seat, code) => err(game.setPlan(seat, code));
/** The game's own seed before the first step (a planned or watched game: fresh draws on the same map): null when set,
 *  else why not. */
export const setGameSeed = (seed) => err(game.setGameSeed(seed >>> 0));
/** Force AI seat `seat`'s opening by name before the first step (a sparring trace replayed as recorded): null when set,
 *  else why not (refused in an online game). */
export const setAiOpening = (seat, name) => err(game.setAiOpening(seat, name));
/** A plan delta (fields and intents) for planned seat `seat` during the game, from this tick: null, or why not. */
export const planDelta = (seat, code) => err(game.planDelta(seat, code));
/** What the last setPlan or planDelta clamped or dropped (a list of short strings). */
export const planNotes = () => JSON.parse(game.planNotes());
/** Seat `seat`'s plan as its canonical code ('' without one). */
export const planCode = (seat) => game.planCode(seat);
/** Watch the game (an AI-only game: no orders taken, every seat's sight). */
export const watch = () => game.watch();
/** Finish the current observation interval and collect events for the next one. */
export const decisionDigest = () => JSON.parse(game.decisionDigest()).digest;
export function advanceWatch(target) {
  if (game.tick() >= target) return;
  game.advanceWatch(target);
  dirty = true;
}
/** Check-ins for planned seat `seat` (every 2 game-minutes and on key events; the summary recorded too). */
export const recordCheckIns = (seat) => game.recordCheckIns(seat);
/** The next check-in due (`{ kind, tick, digest }`), or null. */
export function takeCheckIn() { const j = game.takeCheckIn(); return j == null ? null : JSON.parse(j); }
/** The guided first game: hold the opponent's waves back (5:00 at most), or let them come. */
export const holdWaves = (on) => game.holdWaves(on);
/** Give up the game (the end screen then shows a defeat). */
export const concede = () => touch(game.concede());
/** Tests and tools only: put a unit on the map; returns its id (0 if refused). */
export const debugSpawn = (team, kind, x, y) => touch(game.debugSpawn(team, kind, x, y));
export const debugResearch = (team, key, level = 1) => touch(game.debugResearch(team, key, level));
/** Tests and tools only. */
export const debugSetHp = (b, hp) => touch(game.debugSetHp(b.id ?? b, hp));
/** Tests and tools only: set the gold left in a mine (a scene with an empty one). */
export const debugSetGold = (n, amount) => touch(game.debugSetGold(n.id ?? n, amount));
/** Tests and tools only. */
export const setResources = (team, gold, other) => touch(game.setResources(team, gold, other));

// ---- rule queries ----
export const canPlace = (type, tx, ty, team) => game.canPlace(type, tx, ty, team);
/** Why `type` cannot go up at (tx, ty) for `team`, in a few words ('' where it can): the sim's own check, so the ghost
 *  and the order never disagree. */
export const placeRefusal = (type, tx, ty, team) => game.placeRefusal(type, tx, ty, team);
export const hasReq = (team, type) => game.hasReq(team, type);
export const canAfford = (team, cost) => game.canAfford(team, cost[0], cost[1]);
/** The most places our seat can have: its population or its grid (the same on every map). */
export const supMax = () => game.supMax();

/** Whether `shooter` (a unit or building object) has a weapon that can hit `target`. */
export function canHit(shooter, target) {
  if (!target || target.kind === 'node') return false;
  const air = target.kind === 'unit' && !!target.d.air;
  const w = shooter.d.weapon;
  return !!w && (air ? w.dmgAir : w.dmg) > 0;
}

let revealed = false;
/** Tools only (the trailer's staged shots, tools/trailer): every seat's units and buildings shown and heard as if in
 *  sight, whatever this side sees. Off in play; refused in an online game (it would be a map hack from the console):
 *  false then, true when set. */
export const revealAll = (on) => { if (lockstep) { revealed = false; return false; } revealed = !!on; return true; };
export const allRevealed = () => revealed && !lockstep;
/** Whether this client's player (seat G.me) can see this unit or building right now. G.vis is the team's sight (allies
 *  share vision, crates/endfall-sim/src/world/fog.rs): our allies' are always seen, their enemies where any of us sees. */
export function visibleEnt(e) {
  if (e.team === S.me || !enemies(S.me, e.team)) return true;
  if (e.inside) return false; // (an enemy inside a mine: out of sight)
  if (revealed) return true; // (`revealAll`: a staged shot)
  const vis = G.vis;
  if (e.kind === 'bldg') { for (let y = 0; y < e.h; y++) for (let x = 0; x < e.w; x++) if (vis[idx(e.tx + x, e.ty + y)]) return true; return false; }
  return !!vis[idx(clamp((e.x / TILE) | 0, 0, MW - 1), clamp((e.y / TILE) | 0, 0, MH - 1))];
}

/** Whether seats `a` and `b` are on different teams (they fight). G.winner is a team: G.teams[G.me] when this side won. */
export const enemies = (a, b) => G.teams[a] !== G.teams[b];
/** The seats this client's player fights. */
export const foes = () => G.teams.map((_, t) => t).filter(t => enemies(G.me, t));
