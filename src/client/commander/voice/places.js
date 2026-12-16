// Places in words, never ids, tiles or JSON (Stelian, Dec 16): the voice's replies name "the east mine", "their main
// base", "your Barracks". Here: a phrase for each mine and each tile the commander header knows (the details tool's
// answers use them, so the model has words to quote), and `scrubIds`, the app's last filter on a reply: an id, a tile,
// a group's label or JSON rewritten to the place's words when the header knows it, else its sentence dropped. Counts
// and costs stay ("325 gold", "5 Knights", "1,500 gold", "3,5 secunde"). Pure.
import { placeRo } from './lang.js';

const COMPASS = ['east', 'southeast', 'south', 'southwest', 'west', 'northwest', 'north', 'northeast'];
const d2 = (a, b) => (a.tx - b.tx) ** 2 + (a.ty - b.ty) ** 2;
/** Our main base: its landmark, else our start. */
export const homeOf = (h) => h?.landmarks?.find(l => l.name === 'your main base') ?? h?.starts?.find(s => s.who === 'you') ?? null;

/** The compass direction from `from` to `to` (tiles: y grows south), or null when they are the same tile. */
export function compass(from, to) {
  const dx = to.tx - from.tx, dy = to.ty - from.ty;
  if (!dx && !dy) return null;
  const a = Math.atan2(dy, dx); // (0: east, pi/2: south)
  return COMPASS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}

/** A mine in words: its role ("your natural mine", "their main mine"), else its direction from our base ("the east
 *  mine"), else "a mine". */
export function minePhrase(h, m) {
  if (m?.role) return `${m.role} mine`;
  const home = homeOf(h), dir = home && m ? compass(home, m) : null;
  return dir ? `the ${dir} mine` : 'a mine';
}

/** A tile in words: near the closest mine (8 tiles) or landmark (10), else its direction from our base ("east of your
 *  main base"), else null. */
export function tilePhrase(h, tx, ty) {
  if (!h || !Number.isFinite(tx) || !Number.isFinite(ty)) return null;
  const at = { tx, ty };
  const mine = [...(h.mines ?? [])].sort((a, b) => d2(a, at) - d2(b, at))[0];
  if (mine && d2(mine, at) <= 8 * 8) return `near ${minePhrase(h, mine)}`;
  const mark = [...(h.landmarks ?? [])].sort((a, b) => d2(a, at) - d2(b, at))[0];
  if (mark && d2(mark, at) <= 10 * 10) return `near ${mark.name}`;
  const home = homeOf(h), dir = home ? compass(home, at) : null;
  return dir ? `${dir} of your main base` : null;
}

/** The places a reply may name, from the header: `mine(id)`, `tile(tx, ty)`, `group(label)` -> words or null. */
export function placesOf(h) {
  return {
    mine: (id) => { const m = h?.mines?.find(x => String(x.id) === String(id)); return m ? minePhrase(h, m) : null; },
    tile: (tx, ty) => tilePhrase(h, tx, ty),
    group: (label) => { const g = h?.groups?.[label]; return g ? (g.at ? `your army at ${g.at}` : 'your army') : null; },
  };
}

// (a number pair followed by one of these is a count or a measure, never a tile: "1,500 gold", "3,5 secunde")
const MEASURE = /^\s*(gold|energy|thorium|aur|energie|toriu|s|sec|secs|seconds?|secunde|secundă|min|minutes?|minute|%|hp|health|sănătate|population|populație|grid|rețea|units?|unități|workers?)\b/i;
const JSONISH = /[{}[\]]|["'][A-Za-z_]+["']\s*:|\b(tx|ty)\b/;

/**
 * A reply with no ids, tiles or JSON: rewritten to places in words where the header knows them (`places`: placesOf),
 * in the player's language (`lang`: 'ro' gives "lângă mina de est"), its sentence dropped otherwise; null when nothing
 * is left.
 */
export function scrubIds(text, { places = placesOf(null), lang = 'en' } = {}) {
  const say = (p) => lang === 'ro' ? placeRo(p) : p;
  const near = (p) => lang === 'ro' ? placeRo(p) : p; // ("near the east mine" -> "lângă mina de est")
  const out = [];
  for (const raw of String(text ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/).filter(Boolean)) {
    let s = raw, bad = false;
    if (JSONISH.test(s)) continue;
    // (an id list says nothing to a player: taken out)
    s = s.replace(/\s*\((?:ids?|id-uri)\s[^)]*\)/gi, '');
    // a mine by id, its role in brackets or not: its words
    s = s.replace(/\b(?:the\s+)?(?:mine|mina|minei)\s+#?(\d+)(?:\s*\(([^)]*)\))?/gi, (m, id, role) => {
      const p = places.mine(id) ?? (role ? `${role} mine` : null);
      if (!p) { bad = true; return m; }
      return say(p);
    });
    // a group's label (g1, g12): its words
    s = s.replace(/\bg(\d+)\b/g, (m, n) => { const p = places.group(`g${n}`); if (!p) { bad = true; return m; } return say(p); });
    // a tile pair: first after a preposition ("at 49,38", "near ~49, 38", "la 49,38": a tile even before a list), then
    // bare (never a count, a measure or a list: "1,500 gold", "3,5 secunde", "2, 3 and 4 Knights")
    const tile = (m, x, y) => { const p = places.tile(Number(x), Number(y)); if (!p) { bad = true; return m; } return near(p); };
    s = s.replace(/\b(?:at|near|by|to|around|la|lângă|langa|spre|în|in)\s+~?(\d{1,3})\s*,\s*(\d{1,3})\b/gi, (m, x, y, offset, all) => {
      if (MEASURE.test(all.slice(offset + m.length))) return m;
      return tile(m, x, y);
    });
    s = s.replace(/(?<![\d,]\s?)~?\b(\d{1,3})\s*,\s*(\d{1,3})\b(?!\s*,\s*\d)/g, (m, x, y, offset, all) => {
      const after = all.slice(offset + m.length);
      if (MEASURE.test(after) || /^\s+(and|or|și|si|sau)\s+\d/i.test(after)) return m; // (a count, a measure, a list)
      return tile(m, x, y);
    });
    // any other id: "#12", "id 301"
    if (/#\d+|\bid\s*\d+/i.test(s)) bad = true;
    if (bad) continue;
    out.push(s.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim());
  }
  const line = out.join(' ').trim();
  return line || null;
}
