// A challenge (PLAY A FRIEND, and the end card's CHALLENGE A FRIEND after a game against the computer): a link that
// opens Ebbfall on the same single-player setup, on a challenge screen (menu.js, friend.js; site/preview.js gives the
// link its own card in a chat). The link carries only the setup and its sender's result, as enumerated values and
// numbers, in one short parameter, `?vs=` (on the site its card address, `/vs/CODE`): the map, where the seats sit round
// it, each spot of the board (seats.js: a race, a side, a computer's level), a random map's character and seed, and the
// result: won in, or lasted, so many seconds, or not played yet. No free text in the code: every word a card or a share
// says is made here from those values, so nobody can craft an ebbfall.com card that says something else. The sender's
// first name, if any, rides in the fragment only (`#by=`, firstname.js): a browser never sends a fragment to a server,
// so it is never on a card, in the Worker's logs or in a counter; only the game shows it.
//
// The code, version 2: `2.<map>.<side>.<result>.<spots>[.<kind>.<seed>]`, numbers in base 36 (lower case, no leading
// zeros), the last two for a random map only. <map> is the permanent ID in maps.js; <side> how the seats turn round the
// starts (the sim's `side`, taken modulo what it can change: starts x players); <result> `w` and the seconds (won in),
// `l` and the seconds (lasted that long, then lost) or `n` (not played); <spots> the board's spots up to its last
// player, each `x` (empty) or a race letter (h, v), its side (0-7, numbered as they first appear: yours 0) and a
// computer's level (0-3; yours 0). Only letters, digits and dots, never one at the end: a chat's link detection keeps
// all of it. Version 1, `1.<map>.<side>.<secs>.<spots>[.<kind>.<seed>]` (a win in <secs>), still reads; links are
// made in version 2 only. Parsing is strict: a code is good only if it is exactly what encoding its values in its
// version gives back (anything else opens the plain menu), 64 characters at most. <kind> is one digit.
// Pure: no DOM, no WASM (test/challenge.test.js; the site's Worker imports it).
import { mapById, DEFAULT_MAP, retiredMap, RANDOM_KINDS, seatsOf, mapName } from './maps.js';
import { DIFF_NAMES, levelOf, clock } from '../engine/util.js';
import { SITE } from '../net/roomcode.js';
import { byHash } from './firstname.js';

/** The link's parameter. */
export const PARAM = 'vs';
/** The races by the letter a code gives them (the format's own: a race is never re-lettered; seats.js RACES, and the
 *  names raceTitle gives, a test keeps equal). */
const RACE_OF = { h: 'humans', v: 'vael' };
const LETTER = { humans: 'h', vael: 'v' };
const RACE_TITLE = { humans: 'Kingdom', vael: 'Expedition' }; // (the key stays `humans`, the code's letter `h`: old links still read)
/** The board's spots (seats.js SPOTS). */
const SPOTS = 8;
/** The longest game a challenge names: just under 100 hours. */
export const MAX_SECS = 100 * 3600 - 1;
/** The sender's results: won, lost (and how long they lasted), not played yet. */
export const RESULTS = ['won', 'lost', 'none'];
const RESULT_LETTER = { won: 'w', lost: 'l' };
const b36 = (n) => n.toString(36);
const BOARD = '((?:x|[hv][0-7][0-3]){2,8})(?:\\.([0-9])\\.([0-9a-z]{1,7}))?$';
const CODE = {
  1: new RegExp(`^1\\.([0-9a-z]{1,2})\\.([0-9a-z]{1,2})\\.()([0-9a-z]{1,4})\\.${BOARD}`),
  2: new RegExp(`^2\\.([0-9a-z]{1,2})\\.([0-9a-z]{1,2})\\.(n|[wl])([0-9a-z]{1,4})?\\.${BOARD}`),
};
/** The highest level a version 2 code names: Hard (DIFF_NAMES' last entry is an older Hard, version 1's only). */
const MAX_LEVEL = 2;
/** The longest code read. */
export const MAX_CODE = 64;

/** A challenge's code (version 2), or null for one that is not a game the menu could have played (`c`: `{ map, side,
 *  result ('won', 'lost' or 'none'), secs (the game's length; 0 when not played), spots (a spot each, null when
 *  empty, `{ race, team, diff }`; yours spot 0), kind, seed (a random map's) }`). The sides are numbered afresh as
 *  they first appear (the game is the same: seats.js `arrange` numbers them so), the side taken modulo what changes
 *  the starts. */
export function encode(c) {
  const m = mapById(c?.map);
  return m && !retiredMap(c.map) ? encodeBoard(c, seatsOf(c.map), m.random, undefined, 2) : null;
}

function encodeBoard(c, starts, random, fixedKind, version) {
  if (!Array.isArray(c.spots) || c.spots.length > SPOTS) return null;
  const spots = Array.from({ length: SPOTS }, (_, i) => c.spots[i] ?? null), at = spots.flatMap((r, i) => (r ? [i] : []));
  if (!spots[0] || at.length < 2 || at.length > starts) return null;
  const sides = [], side = (t) => { if (!sides.includes(t)) sides.push(t); return sides.indexOf(t); };
  let board = '';
  for (let i = 0; i <= at.at(-1); i++) {
    const r = spots[i], d = i ? r?.diff : 0;
    if (!r) { board += 'x'; continue; }
    if (typeof r !== 'object' || !LETTER[r.race] || !Number.isInteger(r.team) || !Number.isInteger(d) || d < 0 || d >= (version === 1 ? DIFF_NAMES.length : MAX_LEVEL + 1)) return null; // (a version 1 link's 3: the Hard of Nov 11 to 13)
    board += LETTER[r.race] + side(r.team) + d;
  }
  if (sides.length < 2) return null; // (everyone on one side: nobody to beat)
  if (!Number.isInteger(c.side) || c.side < 0) return null;
  const timed = (secs) => Number.isInteger(secs) && secs >= 1 && secs <= MAX_SECS;
  let result;
  if (version === 1) {
    if (!timed(c.secs) || (c.result !== undefined && c.result !== 'won')) return null;
    result = b36(c.secs);
  } else if (c.result === 'none') {
    if (c.secs !== undefined && c.secs !== 0) return null;
    result = 'n';
  } else {
    if (!RESULT_LETTER[c.result] || !timed(c.secs)) return null;
    result = RESULT_LETTER[c.result] + b36(c.secs);
  }
  const parts = [String(version), b36(c.map), b36(c.side % (starts * at.length)), result, board];
  if (random) {
    const kindOk = fixedKind !== undefined ? c.kind === fixedKind : Number.isInteger(c.kind) && c.kind >= 0 && c.kind < RANDOM_KINDS;
    if (!kindOk || !Number.isInteger(c.seed) || c.seed < 0 || c.seed > 0xffffffff) return null;
    parts.push(String(c.kind), b36(c.seed));
  }
  return parts.join('.');
}

/** The challenge a code names (`encode`'s values, the sides numbered from 0 as they first appear, eight spots; a
 *  version 1 code's result `won`), or null: anything not exactly a code `encode` makes in its version. */
export function decode(code) {
  const version = typeof code === 'string' && code.length <= MAX_CODE ? +code[0] : 0;
  const m = CODE[version]?.exec(code);
  if (!m) return null;
  const result = version === 1 ? 'won' : m[3] === 'w' ? 'won' : m[3] === 'l' ? 'lost' : 'none';
  if ((result === 'none') !== (m[4] === undefined)) return null; // (a time for a game played; none for one not)
  const spots = [...m[5].matchAll(/x|[hv][0-7][0-3]/g)].map(([t], i) => (t === 'x' ? null : { race: RACE_OF[t[0]], team: +t[1], ...(i ? { diff: +t[2] } : {}) }));
  const c = { map: parseInt(m[1], 36), side: parseInt(m[2], 36), result, secs: result === 'none' ? 0 : parseInt(m[4], 36), spots: Array.from({ length: SPOTS }, (_, i) => spots[i] ?? null) };
  if (m[6] !== undefined) Object.assign(c, { kind: +m[6], seed: parseInt(m[7], 36) });
  if (version === 1 && retiredMap(c.map)) {
    // Validate the original two-start payload before migrating it. Slot 13 carried a fixed kind.
    if (encodeBoard(c, 2, c.map === 3 || c.map === 13, c.map === 13 ? 6 : undefined, 1) !== code) return null;
    c.map = DEFAULT_MAP;
    delete c.kind;
    delete c.seed;
  } else {
    const m2 = mapById(c.map);
    if (!m2 || retiredMap(c.map) || encodeBoard(c, seatsOf(c.map), m2.random, undefined, version) !== code) return null;
  }
  for (const r of c.spots) if (r && r.diff !== undefined) r.diff = levelOf(r.diff); // (a Hard of Nov 11 to 13, 3: today's Hard, 2)
  return c;
}

/** The challenge of a game the menu played (menu.js `menu`: `map`, `kind`, `seed`, `side`; the `board` and how
 *  START GAME seated it: `races` and `spots`, seat by seat, a RANDOM race as it was drawn), `result` ('won', 'lost';
 *  'none': not played yet, SEND NOW) in `secs` (whole seconds, cut as the game's clock cuts them): or null. */
export function fromSetup({ map, kind, seed, side, board, races = [], spots = [] }, result, secs = 0) {
  if (!Array.isArray(board)) return null;
  const drawn = new Map(spots.map((spot, s) => [spot, races[s]]));
  const seats = board.map((r, i) => r && { race: drawn.get(i) ?? r.race, team: r.team, ...(i ? { diff: r.diff } : {}) });
  const played = result === 'won' || result === 'lost';
  const c = { map, side, result, secs: played ? Math.max(1, Math.floor(secs)) : 0, spots: seats, ...(mapById(map)?.random ? { kind, seed } : {}) };
  return decode(encode(c));
}

/** The map a challenge plays: its seed, character, name and size (a random map's from the code). */
export function mapOf(c) {
  const m = mapById(c.map);
  return m.random ? { seed: c.seed, kind: c.kind, name: mapName(c.seed), size: m.size } : { seed: m.seed, kind: m.kind, name: m.name, size: m.size };
}

/** A game time as a clock: the game's one format (util.js): 12:34, 5:07, 1:15:12. */
export { clock };

// ---- The words, all made from the values above (and a first name the game shows, never a card). ----
/** Your side (you and your computer allies) and the computers against it. */
function camps(c) {
  const at = c.spots.flatMap((r, i) => (r ? [r] : [])), me = at[0];
  return { mine: at.filter(r => r.team === me.team), foes: at.filter(r => r.team !== me.team) };
}
/** The computers against you by level: "Hard" (all one level) or "up to Hard". */
function levels(foes) {
  const ds = foes.map(r => r.diff), top = DIFF_NAMES[Math.max(...ds)];
  return ds.every(d => d === ds[0]) ? top : `up to ${top}`;
}
/** The computers against you: "Hard" (one), "3 Hard AIs", "3 AIs up to Hard". */
function foesLine(foes) {
  const l = levels(foes), n = foes.length;
  return n === 1 ? l : l.startsWith('up to') ? `${n} AIs ${l}` : `${n} ${l} AIs`;
}
/** Your computer allies: "", "an AI ally", "2 AI allies". */
const alliesLine = (mine) => (mine.length === 1 ? '' : mine.length === 2 ? 'an AI ally' : `${mine.length - 1} AI allies`);
/** Whom you play: "Hard" (one computer, no allies), "3 Hard AIs", "3 AIs up to Hard", "Hard with an AI ally". */
export function opponents(c) {
  const { mine, foes } = camps(c), allies = alliesLine(mine);
  return allies ? `${foesLine(foes)} with ${allies}` : foesLine(foes);
}
/** The races of some players, each once: "Expedition", "Kingdom and Expedition". */
const raceList = (rs) => [...new Set(rs.map(r => r.race))].map(k => RACE_TITLE[k]).join(' and ');
/** Your side on the challenge screen: "Expedition", "Expedition, with an AI ally". */
export const yourSide = (c) => { const { mine } = camps(c), allies = alliesLine(mine); return allies ? `${raceList(mine)}, with ${allies}` : raceList(mine); };
/** Whom you play on the challenge screen: "Hard · Kingdom", "3 AIs up to Hard · Kingdom and Expedition". */
export const against = (c) => { const { foes } = camps(c); return `${foesLine(foes)} · ${raceList(foes)}`; };
/** The sender's result as one line: "won against Hard on Dust Quarter in 14:32", "lasted 14:32 against Hard on Dust
 *  Quarter", or null (not played). */
function result(c) {
  const on = `on ${mapOf(c).name}`;
  if (c.result === 'won') return `won against ${opponents(c)} ${on} in ${clock(c.secs)}`;
  if (c.result === 'lost') return `lasted ${clock(c.secs)} against ${opponents(c)} ${on}`;
  return null;
}

/** The link's card in a chat: `{ title, description }` (no name: the code has none). */
export function card(c) {
  const r = result(c), ask = `Can you beat ${opponents(c)} on ${mapOf(c).name}?`;
  return {
    title: 'You’ve been challenged to a game of Ebbfall',
    description: `${r ? `${r[0].toUpperCase()}${r.slice(1)}. ` : ''}${r ? (c.result === 'won' ? 'Can you beat that?' : 'Can you do better?') : ask} Free, in your browser.`,
  };
}
/** What CHALLENGE A FRIEND (and SEND NOW) says with the link. */
export function shareText(c) {
  const r = result(c);
  return r ? `I ${r} in Ebbfall. ${c.result === 'won' ? 'Can you beat that?' : 'Can you do better?'}` : `Can you beat ${opponents(c)} on ${mapOf(c).name} in Ebbfall?`;
}
/** Someone, as the start of a line: their first name, or `they` (`Cap`: They). */
const who = (by, cap) => by || (cap ? 'They' : 'they');
/** The challenge screen's title: "Ștefan challenges you…", "A friend challenges you…". */
export const challengeTitle = (by) => `${by || 'A friend'} challenges you…`;
/** The sender's result on the challenge screen: "Ștefan won in 14:32", "They lasted 14:32", "Ștefan hasn't played it
 *  yet". */
export function theirResult(c, by) {
  if (c.result === 'won') return `${who(by, true)} won in ${clock(c.secs)}`;
  if (c.result === 'lost') return `${who(by, true)} lasted ${clock(c.secs)}`;
  return by ? `${by} hasn't played it yet` : "They haven't played it yet";
}
/** The end card's comparison after a challenge: yours (`won`, else lost, in `secs`) beside theirs: "You won in 12:10;
 *  they took 14:32", "You lasted 9:05; Ștefan won in 14:32", "You won in 12:10; they haven't played it yet". Only the
 *  result and the time. */
export function versus(won, secs, c, by) {
  const mine = won ? `You won in ${clock(secs)}` : `You lasted ${clock(secs)}`;
  const them = c.result === 'won' ? (won ? `${who(by)} took ${clock(c.secs)}` : `${who(by)} won in ${clock(c.secs)}`)
    : c.result === 'lost' ? `${who(by)} lasted ${clock(c.secs)}`
    : by ? `${by} hasn't played it yet` : "they haven't played it yet";
  return `${mine}; ${them}`;
}
/** A challenge's card address on the site: VS_PATH + the code (`/vs/2.8.5...`), the page of the challenge's own link card,
 *  which sends a browser on to `/?vs=` (site/preview.js), its fragment (the name) kept. Not a file: only the site's
 *  Worker answers it. */
export const VS_PATH = '/vs/';
/** The link to a challenge on the game at `origin` (and `path`: the game's page), from `by` (a first name, or none):
 *  on the site, its card address; anywhere else (a dev server, a LAN, the tests: no Worker to answer it) the game's page
 *  with `?vs=`. The name in the fragment only. */
export const link = (c, origin, path = '/', by = '') => `${origin === SITE ? `${SITE}${VS_PATH}${encode(c)}` : `${origin}${path}?${PARAM}=${encode(c)}`}${byHash(by)}`;
