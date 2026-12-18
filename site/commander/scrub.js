// The commander's one redaction policy, two strengths:
//   scrub(text):  what a player typed or said, made fit for the game itself (the model's input, the game's history):
//                 anything that looks like an email address or a phone number replaced with "[email]" or "[phone]"
//                 (the commander's terms: records are kept without names or emails, and a typed order may still hold
//                 something personal). Game talk stays: tiles ("40,60"), times ("3:42"), counts ("train 12"), short runs
//                 of numbers.
//   redact(text): what leaves for somewhere else, the traces (trace.js, to Braintrust), the operational log lines
//                 (log.js) and the voice's error lines (voice.js): scrub's, and before it anything credential-like
//                 (bearer and basic tokens, sk-/rk-/ek-/pk-/bt- keys and other providers' key shapes, masked keys,
//                 JWTs, `password=...`-style assignments, long opaque tokens) and IP addresses (v4 and v6). Names in
//                 free text stay (the terms cover them). Game talk stays here too.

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

// Credential shapes, each bounded so the scan stays linear (each replaced whole, as "[key]", "[token]" or
// "[userinfo]"): a JWT (three base64url parts, the first a JSON header's "eyJ"); a URL's user and password; an
// Authorization value, whatever its scheme; a Bearer or Basic token; keys by their providers' prefixes (pk- and bt- only
// with a digit, so "bt-tower" stays); a masked key's stars (sk-proj-****abcd); a secret written as an assignment, its
// name quoted or not, any_prefix_token= too (the name kept, a quoted value taken whole); and any other opaque run of 32
// or more letters, digits, - and _ that mixes letters and digits, except hex and UUIDs (hashes and ids, which the logs
// name: no secret of ours is written in hex in free text), the provider's request and call ids (req_, call_, resp_) and
// a dotted name's tail (a model's id). (An assignment's quotes may come escaped: the traces hold lines as JSON text.)
const JWT = /\beyJ[\w-]{2,}\.[\w-]{2,}\.[\w-]*/g;
const USERINFO = /\b([a-z][\w+.-]{0,30}:\/\/)[^\s\/?#@]{1,256}@/gi;
const AUTHORIZATION = /\b(authorization["']?\s{0,3}[:=]\s{0,3}["']?)(?:[A-Za-z-]{1,20}\s+)?[^\s"',;]+/gi;
const BEARER = /\bBearer\s+\S+|\b[bB][eE][aA][rR][eE][rR]\s+[\w.~+\/=-]{16,}/g;
const BASIC = /\bBasic\s+[A-Za-z0-9+/]{16,}={0,2}/g;
const PREFIXED = /\b(?:(?:sk|rk|ek)[-_][\w*.-]{3,}|(?:pk|bt)-(?=[\w*.-]{0,64}\d)[\w*.-]{6,}|(?:gh[pousr]_|github_pat_)\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})/g;
const MASKED = /\*{3,}\w*/g;
const ASSIGNED = /(?<![A-Za-z0-9])([\w-]{0,20}?(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret(?:[_-]?key)?|private[_-]?key|client[_-]?secret|password|passwd|pwd)(?:\\?["'])?)(\s{0,3}[:=]\s{0,3})(?:\\?"[^"\n]{0,200}?\\?"|\\?'[^'\n]{0,200}?\\?'|[^\s"',;&\\]+)/gi;
const OPAQUE = /(?<![\w.-])[\w-]{32,}(?![\w-])/g;
const opaque = (m) => /\d/.test(m) && /[A-Za-z]/.test(m) && !/^[0-9A-Fa-f-]+$/.test(m) && !/^(?:req|call|resp)_/.test(m);
// IP addresses: IPv6 first (with an IPv4 tail, ::ffff:192.0.2.1), as a run of hex groups and colons that holds a "::",
// a hex letter, a group of 3 or 4 or five groups at least (so a time, 3:42:10, stays), then dotted IPv4
const IPV6 = /(?<![\p{L}\p{N}_])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4})(?![\p{L}\p{N}_:])/giu;
const ipv6 = (m) => /[0-9a-f]/i.test(m) && (m.includes('::') || /[a-f]/i.test(m) || /(?:^|:)[0-9a-f]{3,4}(?=:|$)/i.test(m) || (m.match(/:/g) ?? []).length >= 4);
const IPV4 = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.]*\d)/g;

/** `text` with credentials, IP addresses, email addresses and phone numbers replaced: free text fit to leave the Worker
 *  (a trace, a log line). The credentials and addresses go first: the phone pass would read their digits as a phone. */
export function redact(text) {
  const t = String(text)
    .replace(JWT, '[token]').replace(USERINFO, '$1[userinfo]@').replace(AUTHORIZATION, '$1[key]').replace(BEARER, 'Bearer [key]').replace(BASIC, 'Basic [key]').replace(PREFIXED, '[key]')
    .replace(MASKED, '[key]').replace(ASSIGNED, '$1$2[key]').replace(OPAQUE, (m) => (opaque(m) ? '[key]' : m))
    .replace(IPV6, (m) => (ipv6(m) ? '[ip]' : m)).replace(IPV4, '[ip]');
  return scrub(t);
}

const texts = (v) => (Array.isArray(v) ? v : []).map(x => (typeof x === 'string' ? x : typeof x?.text === 'string' ? x.text : null))
  .filter(x => x !== null).map(redact);

/**
 * A commander game as it would be recorded (recording waits for the legal OK: nothing calls this to store yet), built
 * field by field, so nothing else gets in: a random per-game id, the setup, each turn's time and reason, what the player
 * typed and said (`said`: speech as its transcript's text, never audio: an utterance's audio, or anything but its text,
 * is dropped here), the stream lines and the reply lines, all as redacted text, and the result. No name, email, Google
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
