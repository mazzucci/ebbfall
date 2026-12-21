// Small helpers for the client and tests. Nothing here touches the DOM or global state.

/** The difficulties' names, in the sim's order (the menus' chips write them in capitals): here, with no import, so the
 *  site's challenge cards (src/client/challenge.js) name them too; constants.js passes them on, and
 *  test/challenge.test.js keeps them as many as the sim's levels. */
export const DIFF_NAMES = ['Easy', 'Medium', 'Hard', 'Hard'];
/** The levels the menus offer, as the sim's difficulty indices: three at launch (Stelian, Nov 11), Easy, Medium and
 *  Hard, which is the sim's level 2 since Nov 13 (the PM: its level 3, gathering 30% faster, was a wall over Medium);
 *  the sim's level 3 (its table keeps it, and the lab) is not offered. */
export const LEVELS = [0, 1, 2];
/** A saved or linked level as the menus offer it: a Hard of Nov 11 to 13 (3, from a saved board, a challenge link or a
 *  room) is today's Hard (2); anything else as it is. */
export const levelOf = (d) => (d === 3 ? 2 : d);
/** What each level does, in plain words for its chip (no hidden bonus: the PM, Nov 13; none at all on the menus' levels
 *  since Dec 9, Hard plays by the player's rules), by the sim's index. */
export const DIFF_TIPS = [
  'Sends small waves from 8:00 onward. Early armies have at most 14 fighters. No hidden advantage.',
  'Usually sends its first wave around 5:30 to 10:00, with no hidden advantage. Travel time comes after that.',
  'Attacks sooner and harder, and plays smarter, with no hidden advantage: your rules',
  'Attacks sooner and harder still, and gathers 30% faster than you',
];

/** A name's plural, as the game's names take it: Buggy: Buggies; Barracks, Stables: already plural; -sh, -x: -es;
 *  anything else -s. */
export const plural = (name) => (/[^aeiou]y$/.test(name) ? name.slice(0, -1) + 'ies' : /s$/.test(name) ? name : name + (/(sh|x)$/.test(name) ? 'es' : 's'));
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** A game time as the game says it everywhere (the top bar, the pause card, the end card, a challenge's screen, card and
 *  share line): m:ss without a leading zero, h:mm:ss from an hour on (0:05, 4:22, 14:32, 1:15:12); whole seconds, cut. */
export const clock = (secs) => {
  const s = Math.max(0, Math.floor(secs)), two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
};

export const fmt = (s) => {
  s = Math.floor(s);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};

/** A room's races, seat by seat, each 'random' drawn from the setup's seed and the seat's index (`keys`: the faction
 *  keys): the same on every client, so the relay passes race strings through untouched. */
export function seatRaces(races, seed, keys) {
  return races.map((k, i) => (k === 'random' ? keys[Math.floor(mulberry((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0)() * keys.length)] : k));
}

/** Seeded PRNG (mulberry32). Deterministic across engines: integer math only. */
export function mulberry(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
