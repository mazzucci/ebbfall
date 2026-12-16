// Terse by policy, enforced (Stelian, Dec 16: speech in, text out). The voice's replies are one line in a bubble, so
// the app trims or drops what breaks the rules the prompt states: an acknowledgment is 2 to 5 words ("Training 5
// Knights."), an answer one short sentence, nothing narrates checking or thinking ("let me check", "one moment"), and
// nothing unprompted is shown but a warning. Pure.

/** The most words an acknowledgment keeps. */
export const ACK_MAX = 5;
/** The most words an answer keeps (its first sentence when longer). */
export const REPLY_MAX = 20;
/** The most words a warning keeps ("Under attack at the east mine."). */
export const WARNING_MAX = 8;

/** A sentence that narrates looking something up or thinking, never an answer. */
const NARRATION = [
  /\blet me\b/i, /\blet'?s (see|check|look|find|think)\b/i, /\bone (moment|sec|second)\b/i,
  /\b(just|give me) a (moment|sec|second|minute)\b/i, /\bhold on\b/i, /\bbear with me\b/i,
  /\bi('ll| will| am going to|'m going to) (check|look|see|find|think|figure)\b/i,
  /\bi('m| am) (checking|looking|thinking|figuring|pulling)\b/i,
  /\b(calling|pulling|looking|bringing) (up|that up|it up)\b/i, /^\s*checking (the|on|that|it|for)\b/i,
  /^\s*(checking|thinking|looking (it|that) up|one moment|hmm+|okay|ok|alright|all right)[.!,…\s]*$/i,
];

/** The same in Romanian, matched without diacritics ("stai să verific", "un moment", "verific acum"). */
const NARRATION_RO = [
  /\bstai (sa|putin|o clipa)\b/, /\b(un|o) (moment|clipa|secunda)\b/, /\bverific\b/, /\bsa (vedem|verific|ma uit|ma gandesc|caut)\b/,
  /\bma (uit|gandesc|interesez)\b/, /\blasa-?ma sa\b/, /\b(caut|verificam|ma ocup) (acum|imediat|informatia)\b/,
  /\bimediat (verific|ma uit|caut)\b/, /^\s*(bine|ok|deci|hm+|asadar|in regula)[.!,…\s]*$/,
];
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Whether `sentence` only narrates (checking, thinking, a filler word), in English or Romanian. */
export const narrates = (sentence) => {
  const s = sentence.replace(/[’‘]/g, "'"); // (the model's curly apostrophes: "I’ll check.")
  return NARRATION.some(r => r.test(s)) || NARRATION_RO.some(r => r.test(fold(s)));
};

const sentences = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/).filter(Boolean);
const wordsOf = (s) => s.split(' ').filter(Boolean);
/** Words a cut line may not end on ("Recruiting post near." reads as cut). */
const DANGLING = /^(a|an|the|and|or|but|to|of|in|on|at|by|near|for|with|from|into|our|your|their|its|is|are|be|then|so|la|de|pe|cu|în|in|din|și|si|sau|lângă|langa|spre|al|ale|ai|lui|o|un|să|sa|ca|că|iar|acum)$/i;

/** A word that starts a place ("near the east mine", "lângă mina de est"). */
const PLACE = /^(near|by|at|beside|next|behind|around|to|toward|towards|in|on|lângă|langa|la|spre|lângă|pe|în|in|din|către|catre)$/i;

/** `text` cut to `max` words, a dangling last word dropped, ended with a stop. */
function cut(text, max) {
  const ws = wordsOf(text);
  if (ws.length <= max) return end(text);
  let kept = ws.slice(0, max);
  while (kept.length > 1 && DANGLING.test(kept.at(-1).replace(/[^\p{L}\p{N}']/gu, ''))) kept = kept.slice(0, -1);
  return end(kept.join(' ').replace(/[,;:–—-]+$/, ''));
}
const end = (s) => (/[.!?…]$/.test(s) ? s : s.replace(/[,;:]+$/, '') + '.');

/**
 * The line the bubble shows for a reply of `kind` ('ack', 'answer' or 'warning'), or null when nothing is left:
 * narration taken out, then cut to the kind's length (an answer to its first sentence first).
 */
export function terse(text, kind = 'answer', { scrub = null } = {}) {
  // (ids, tiles and JSON rewritten to places in words, or their sentences dropped: places.js scrubIds)
  const clean = scrub ? scrub(String(text ?? '')) : text;
  if (clean === null) return null;
  const kept = sentences(clean).filter(s => !narrates(s));
  if (!kept.length) return null;
  if (kind === 'ack') {
    // (too long: cut before its place first, "Building the Barracks by the east mine" as "Building the Barracks")
    const ws = wordsOf(kept.join(' '));
    const at = ws.length > ACK_MAX ? ws.findIndex((w, i) => i >= 2 && PLACE.test(w.replace(/[^\p{L}]/gu, ''))) : -1;
    return cut(at > 0 ? ws.slice(0, at).join(' ') : ws.join(' '), ACK_MAX);
  }
  if (kind === 'warning') return cut(kept[0], WARNING_MAX);
  const all = kept.join(' ');
  return wordsOf(all).length <= REPLY_MAX ? end(all) : cut(kept[0], REPLY_MAX);
}

/** Turns the player started (their words, or the lookup that answers them): only these may show the model's text. */
export const PROMPTED = new Set(['utterance', 'answer']);

/**
 * The model's reply as the bubble shows it, or null: `cause` the turn's ('utterance', 'answer', or anything else:
 * unprompted, dropped), `routed` whether the turn carried out an order (its words are an acknowledgment).
 */
export function replyOf({ text, cause, routed = false, scrub = null }) {
  if (!PROMPTED.has(cause)) return null;
  return terse(text, cause === 'utterance' && routed ? 'ack' : 'answer', { scrub });
}
