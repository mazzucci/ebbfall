// A first name for a challenge link (challenge.js): letters of any script (Unicode \p{L}, with their combining marks,
// for a name typed decomposed: normalized to NFC), at most one hyphen and never at either end, at most MAX_FIRST
// characters. Ștefan, Ana-Maria and José are names; digits, spaces, emoji, punctuation and control characters are
// not. A name rides only in the link's fragment (`#by=`), which a browser never sends to a server: never in a card,
// a counter or a log. Pure: no DOM (test/challenge.test.js).

/** The most characters (code points, after NFC) a first name has. */
export const MAX_FIRST = 12;
const SHAPE = /^(?:\p{L}\p{M}*)+(?:-(?:\p{L}\p{M}*)+)?$/u;
/** Letters that draw nothing (Hangul fillers and the like): a name of them would read as blank. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;

/** `text` as a first name (NFC), or '' if it is not one. */
export function firstName(text) {
  if (typeof text !== 'string' || text.length > 8 * MAX_FIRST) return '';
  const n = text.normalize('NFC');
  return [...n].length <= MAX_FIRST && SHAPE.test(n) && !INVISIBLE.test(n) ? n : '';
}

/** The first name in a player's name as typed for online play (store.js `playerName`): its first word, if that is a
 *  first name ("Ana Pop" is Ana; "R2" none). */
export const firstNameOf = (name) => firstName(typeof name === 'string' ? name.trim().split(/\s+/)[0] : '');

/** The first name a challenge link carries for a player named `name`: its first name, or '' when the player sends
 *  without it (`anonymous`: the share line's "Without my name", shareas.js). */
export const senderName = (name, anonymous) => (anonymous ? '' : firstNameOf(name));

/** The fragment's key. */
export const BY = 'by';
/** A link's fragment for `name` (`#by=` and its UTF-8, percent-encoded), or '' for none. */
export const byHash = (name) => (firstName(name) ? `#${BY}=${encodeURIComponent(firstName(name))}` : '');
/** The first name a link's fragment (`location.hash`) carries, or '' (none, or not a name). Its encoding is read as any
 *  browser or chat app may have left it (an app that shows the name, or another case of hex); the name itself must be
 *  a first name. */
export function nameFromHash(hash) {
  if (typeof hash !== 'string' || hash.length > 200) return '';
  try { return firstName(new URLSearchParams(hash.replace(/^#/, '')).get(BY) ?? ''); } catch { return ''; }
}
