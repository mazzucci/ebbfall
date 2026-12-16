// The speech policy: the app, not the prompt, decides when the commander's voice speaks.
// - No audio on autonomous decisions (the brain acting on news or its own clock).
// - One acknowledgment per order batch: the voice model's own quick words when it dispatched count; otherwise one line
//   once the batch lands, or a short reason when it failed.
// - Warnings (attacks, losses) spoken once per place, then quiet for `cooldownMs`; several at once are one line.
// - Ducking: the game's sound dips a little while the commander speaks (`ducked` and the `duck` callback); the open
//   mic relies on the browser's echo cancellation and the provider's noise reduction, not on silencing the game.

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

  /** Urgent headlines ({text, place?}): the warning to speak, or null (deduplicated by place, with a cooldown). */
  warn(items, now) {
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
    const at = (p) => p.startsWith('near ') ? p : `at ${p}`;
    return this.say(places.length > 1 ? `Attacks ${places.slice(0, 2).map(at).join(' and ')}.`
      : places.length ? `Under attack ${at(places[0])}.` : fresh[0].text, now, 'warning');
  }

  say(text, now, why) {
    const s = { text, at: now, why };
    this.spoken.push(s);
    return s;
  }

  /** Who is talking: the game's sound ducks while the commander is. */
  talking({ player = this.playerTalking, model = this.modelTalking }) {
    this.playerTalking = player;
    this.modelTalking = model;
    const d = model;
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

/** The acknowledgment for an order handed to the brain, said at once so speech fills the brain's wait: "On it: Barracks
 *  by the east mine." (the order's words, its leading "build a" dropped, at most 8 words, no tiles or numbers read). */
export function ackFor(order) {
  const ws = words(String(order ?? '').replace(/\[?\b\d+\s*,\s*\d+\b\]?/g, ' ')).toLowerCase()
    .replace(/^(please )?(build|make|construct|put up) (a |an |the )?/, '').split(' ').filter(Boolean);
  if (!ws.length) return 'On it.';
  const gist = ws.slice(0, 8).join(' ');
  return `On it: ${gist.charAt(0).toUpperCase()}${gist.slice(1)}.`;
}
