// What a player typed or said, made fit to keep in a game record: anything that looks like an email address or a phone
// number replaced with "[email]" or "[phone]" (the commander's terms: records are kept without names or emails, and a
// typed order may still hold something personal). Game talk stays: tiles ("40,60"), times ("3:42"), counts ("train
// 12"), short runs of numbers.

// name@host.tld, and the spelled-out "name at host dot com"
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const SPELLED = /\b[\p{L}\p{N}._%+-]+\s*(?:\(|\[)?\s*at\s*(?:\)|\])?\s*[\p{L}\p{N}-]+\s*(?:\(|\[)?\s*dot\s*(?:\)|\])?\s*(?:com|net|org|edu|gov|io|co|me|info|[a-z]{2})\b/giu;
// a run of digits with phone separators (space, dot, dash, slash, parentheses; not commas or colons: tiles and times),
// an optional leading +; a phone when it holds 7 to 15 digits
const PHONE_RUN = /\+?\(?\d[\d\s().\/-]{5,}\d/g;

const digits = (s) => s.replace(/\D/g, '').length;
const DATE = /^\d{4}-\d\d-\d\d$/; // (a date, not a phone)

/** `text` with email addresses and phone numbers replaced. */
export function scrub(text) {
  return String(text)
    .replace(EMAIL, '[email]')
    .replace(SPELLED, '[email]')
    .replace(PHONE_RUN, (m) => (digits(m) >= 7 && digits(m) <= 15 && !DATE.test(m.trim()) ? '[phone]' : m));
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
    game: String(game), setup: { people: setup.people, level: setup.level, map: setup.map, size: setup.size, build: setup.build },
    turns: turns.map(t => ({ n: t.n, at: t.at, why: t.why, typed: texts(t.typed), said: texts(t.said),
      lines: texts(t.lines), reply: texts(t.reply) })),
    result: ['won', 'lost', 'left'].includes(result) ? result : null,
  };
}
