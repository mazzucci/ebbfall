// What a player typed or said, made fit to keep in a game record: anything that looks like an email address or a phone
// number replaced with "[email]" or "[phone]" (the commander's terms: records are kept without names or emails, and a
// typed order may still hold something personal). Game talk stays: tiles ("40,60"), times ("3:42"), counts ("train
// 12"), short runs of numbers.

// name@host.tld, and the spelled-out "name at host dot com". Each starts only where a word does (never inside one) and
// every part is bounded (an address's own limits: 64 before the @, labels of 63, a few of them), so the scan stays
// linear however long a word; each runs only when its tell-tale is in the text at all
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,4}/gu;
const SPELLED = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}\s{0,3}[([]?\s{0,3}at\s{0,3}[)\]]?\s{0,3}[\p{L}\p{N}-]{1,63}\s{0,3}[([]?\s{0,3}dot\s{0,3}[)\]]?\s{0,3}(?:com|net|org|edu|gov|io|co|me|info|[a-z]{2})\b/giu;
// a run of digits with phone separators (space, dot, dash, slash, parentheses; not commas or colons: tiles and times),
// an optional leading +; a phone (or several side by side) when it holds 7 digits or more
const PHONE_RUN = /\+?\(?\d[\d\s().\/-]{5,}\d/g;

const digits = (s) => s.replace(/\D/g, '').length;
const DATE = /^\d{4}-\d\d-\d\d$/; // (a date, not a phone)

/** `text` with email addresses and phone numbers replaced. */
export function scrub(text) {
  let t = String(text);
  if (t.includes('@')) t = t.replace(EMAIL, '[email]');
  if (/\bat\b/i.test(t) && /\bdot\b/i.test(t)) t = t.replace(SPELLED, '[email]');
  return t
    .replace(PHONE_RUN, (m) => (digits(m) >= 7 && !DATE.test(m.trim()) ? '[phone]' : m));
}

const texts = (v) => (Array.isArray(v) ? v : []).map(x => (typeof x === 'string' ? x : typeof x?.text === 'string' ? x.text : null))
  .filter(x => x !== null).map(scrub);

/**
 * A commander game as it would be recorded (recording waits for the legal OK: nothing calls this to store yet), built
 * field by field, so nothing else gets in: a random per-game id, the setup, each turn's time and reason, what the player
 * typed and said (`said`: speech as its transcript's text, never audio: an utterance's audio, or anything but its text,
 * is dropped here), the stream lines and the reply lines, all as scrubbed text, and the result. No name, email, Google
 * id, player key or timestamp of the account's.
 */
export function gameRecord({ game, setup, turns, result }) {
  return {
    game: String(game), setup: { people: setup.people, level: setup.level, map: setup.map, size: setup.size }, // (the game's numbers only)
    turns: turns.map(t => ({ n: t.n, at: t.at, why: t.why, typed: texts(t.typed), said: texts(t.said),
      lines: texts(t.lines), reply: texts(t.reply) })),
    result: ['won', 'lost', 'left'].includes(result) ? result : null,
  };
}
