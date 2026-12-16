// The speech policy: the app, not the prompt, decides when the commander's voice speaks (its line in the bubble: speech
// in, text out since Dec 16; terse.js trims what the model writes).
import { linesFor } from './lang.js';

// - No audio on autonomous decisions (the brain acting on news or its own clock).
// - One acknowledgment per order batch: the voice model's own quick words when it dispatched count; otherwise one line
//   once the batch lands, or a short reason when it failed.
// - Warnings (attacks, losses) spoken once per place, then quiet for `cooldownMs`; several at once are one line.
// - Ducking: the game's sound dips a little while the player talks to the commander (`ducked` and the `duck`
//   callback), so the mic hears them over it; the voice writes, so nothing of its own ducks it. The open mic relies on
//   the browser's echo cancellation and the provider's noise reduction as well.

export class SpeechPolicy {
  constructor({ cooldownMs = 30000, duck = () => {} } = {}) {
    this.cooldownMs = cooldownMs;
    this.duck = duck;
    this.warned = new Map();
    this.acked = new Set();
    this.playerTalking = false;
    this.modelTalking = false;
    this.ducked = false;
    this.spoken = [];
  }

  /** The voice model spoke while dispatching order batch `key`: that is its acknowledgment. */
  ackedBy(key) { this.acked.add(key); }

  /** A brain batch landed: the line to speak, or null. `fromOrder`: it answers the player (else autonomous). */
  afterBatch({ key, fromOrder, status, results, summary, items = null }, now) {
    if (!fromOrder) return null;
    if (status === 'superseded') return null;
    const failed = status === 'refused' || status === 'error' || status === 'stale';
    if (failed) {
      const why = (results.find(r => / (refused|error)/.test(r)) ?? results[0] ?? '').replace(/^line \d+ (refused|error): /, '');
      return this.say(`Can't: ${why.split(/[.(:]/)[0].trim().toLowerCase()}.`, now, 'failure');
    }
    // an order the commander answered without changing anything (a question, or not understood): the answer is
    // news to the player, not an acknowledgment, so it is said
    if (items === 0 && summary) return this.say(spoken(summary), now, 'answer');
    if (this.acked.has(key)) return null;
    this.acked.add(key);
    return summary ? this.say(spoken(summary), now, 'ack') : null;
  }

  /** Urgent headlines ({text, place?}): the warning to show, in the player's language `lang`, or null (deduplicated by
   *  place, with a cooldown). */
  warn(items, now, lang = 'en') {
    const fresh = [];
    for (const it of items) {
      const place = it.place ?? it.text;
      const last = this.warned.get(place);
      if (last !== undefined && now - last < this.cooldownMs) continue;
      this.warned.set(place, now);
      fresh.push(it);
    }
    if (!fresh.length) return null;
    const places = [...new Set(fresh.map(f => f.place).filter(Boolean))];
    const say = linesFor(lang), en = say === linesFor('en');
    const line = places.length > 1 ? say.attacks(places[0], places[1]) : places.length ? say.attack(places[0])
      : en ? fresh[0].text : say.attack('');
    // ("Under attack at near your main base": a place that starts "near" takes no "at")
    const s = this.say(line.replace(/ at near /g, ' near ').replace(/ la lângă /g, ' lângă ').replace(/ la \.$/, '.'), now, 'warning');
    s.places = places; // (the places it names: the ping goes to the first, never one still cooling down)
    return s;
  }

  say(text, now, why) {
    const s = { text, at: now, why };
    this.spoken.push(s);
    return s;
  }

  /** Who is talking: the game's sound ducks while the player talks to the commander (the voice writes: its own
   *  `model` turns never duck it). */
  talking({ player = this.playerTalking, model = this.modelTalking }) {
    this.playerTalking = player;
    this.modelTalking = model;
    const d = player;
    if (d !== this.ducked) { this.ducked = d; this.duck(d); }
  }
}

/** The game's own spoken lines (the announcer, voice.js PHRASES): heard through the speakers, never an order. */
export const GAME_PHRASES = ['Base under attack', 'Research complete', 'Not enough gold', 'Not enough energy'];

const words = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Whether `heard` is the game talking to itself: the commander's own words of the last `windowMs` (`spoken`: [{text, at}])
 * or the announcer's, coming back through the mic. Echo cancellation should remove them; this catches what it misses.
 */
export function isEcho(heard, spoken, now, windowMs = 12000) {
  const h = words(heard);
  if (!h) return false;
  const recent = spoken.filter(s => now - s.at <= windowMs).map(s => words(s.text)).concat(GAME_PHRASES.map(words));
  return recent.some(r => r && (r === h || (h.length >= 4 && r.includes(h)) || (r.length >= 6 && h.includes(r) && h.length <= r.length + 6)));
}

/** A line fit to say aloud: no tiles, ids or doubled stops ("Barracks going up by the mine at 49,38." -> "Barracks going
 *  up by the mine."). */
export function spoken(text) {
  return text.replace(/\s*(?:at|round|near)?\s*~?\d+\s*,\s*\d+/g, '').replace(/\s*#\d+/g, '').replace(/\.{2,}/g, '.')
    .replace(/\s+([.,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

/** The place an urgent headline warns about ("Under attack at your main base." -> "your main base"), only ours:
 *  losses in the enemy's base are our own attack, not a warning. */
export function warningOf(text) {
  const m = /Under attack at (.+?)(?: by |\.$|,| and )/.exec(text) ?? /^Lost .+? at (.+?)(?:[;.]|$)/.exec(text);
  if (!m || /\b(the enemy's|their)\b/.test(m[1])) return null;
  return { text, place: m[1].replace(/^~\d+ tiles \w+ of /, 'near ') };
}

/** The acknowledgment for an order handed to the brain, shown at once while the brain works: "On it: Barracks." (the
 *  order's gist: its leading "build a" dropped, cut before its first place word, at most 3 words, no tiles; 2 to 5
 *  words in all, terse.js's ACK_MAX). */
export function ackFor(order, lang = 'en') {
  const ws = words(String(order ?? '').replace(/\[?\b\d+\s*,\s*\d+\b\]?/g, ' ')).toLowerCase()
    .replace(/^(please )?(build|make|construct|put up) (a |an |the )?/, '').split(' ').filter(Boolean);
  const at = ws.findIndex(w => /^(near|by|at|in|on|to|next|beside|behind|around|from|with|and|then|when|if|so)$/.test(w));
  const gist = (at > 0 ? ws.slice(0, at) : ws).slice(0, 3).join(' ');
  return linesFor(lang).routed(gist ? gist.charAt(0).toUpperCase() + gist.slice(1) : '');
}
