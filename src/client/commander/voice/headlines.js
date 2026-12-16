// Game headlines for the voice commander: the commander stream's lines (ARCHITECTURE.md, "Commander": `{tick, rank,
// line}`, "7:49 !! lost: 1 Guard at the enemy's expansion; killed: 5 Bots at the enemy's expansion") as short spoken-
// style sentences, and a pump that sends them to the session as silent text without talking over anyone. The game
// pushes headlines; the model pulls details (details.js). Pure: the caller passes the time.
//
// Kept: every `!!` line (losses, attacks, failures, the hand-back, game over), and of the `!` news: buildings and
// research finished, items done (not builds and trains: the building's own line says it), the player taking control, a
// foreground spend item holding the rest (once per item), and kills that took a building. Dropped: `.` state lines,
// idle army lines, production idling while a spend item saves, "control taken" failures (the player-took-control line
// says it), enemy ids (the details tool lists enemies in sight with theirs).

const COMPASS = { N: 'north', S: 'south', E: 'east', W: 'west', NE: 'northeast', NW: 'northwest', SE: 'southeast',
  SW: 'southwest' };

/** "~25 tiles SE of your main base" as "~25 tiles southeast of your main base". */
const place = (p) => p.replace(/\b(NE|NW|SE|SW|N|S|E|W)\b(?= of )/g, (d) => COMPASS[d]);

/** "1 Guard 1 Archer 2 Sentry masts" as ["1 Guard", "1 Archer", "2 Sentry masts"]. */
const counted = (s) => [...s.matchAll(/(\d+) ([A-Z][^\d]*?)(?= \d+ [A-Z]|$)/g)].map(m => `${m[1]} ${m[2].trim()}`);

/** "a, b and c". */
const and = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** A `lost:`/`killed:` clause ("4 Archers at the enemy's main base, 4 Guards at your expansion") as [{things, at}]. */
function fallen(clause) {
  const out = [];
  for (const m of clause.matchAll(/((?:\d+ [A-Z][\w ]*?)(?: \d+ [A-Z][\w ]*?)*) at ([^,]+)/g)) {
    out.push({ things: counted(m[1]), at: place(m[2].trim()) });
  }
  return out;
}

const fallenWords = (list) => list.map(f => `${and(f.things)} at ${f.at}`).join('; ');

/** A fight line's parts as sentences; `buildingNames` (a Set) marks kills that took a building. */
function fight(text, rank, buildingNames) {
  const at = text.indexOf('attacked: ');
  const head = at < 0 ? text : text.slice(0, at).replace(/;\s*$/, '');
  const out = [];
  let lost = [], killed = [];
  for (const part of head.split('; ').map(s => s.trim()).filter(Boolean)) {
    if (part.startsWith('lost: ')) lost = fallen(part.slice(6));
    else if (part.startsWith('killed: ')) killed = fallen(part.slice(8));
  }
  if (lost.length) out.push(`Lost ${fallenWords(lost)}.`);
  if (at >= 0) {
    const where = text.slice(at + 10).split('; ').map(p => {
      const [pl, by] = p.split(' by ');
      return `${place(pl.trim())}${by ? ' by ' + and(counted(by.trim())) : ''}`;
    });
    out.push(`Under attack at ${and(where)}.`);
  }
  if (killed.length) {
    // (kills alone are news only when they took a building)
    const building = !buildingNames || killed.some(f => f.things.some(t => buildingNames.has(t.replace(/^\d+ /, '').replace(/s$/, ''))
      || buildingNames.has(t.replace(/^\d+ /, ''))));
    if (rank === '!!' || building) out.push(`Killed ${fallenWords(killed)}.`);
  }
  return out.join(' ');
}

/** A trimmer: stream lines in, `{tick, urgent, text}` out (null for a dropped line). It keeps a little state (a spend
 *  item's hold is told once). `buildingNames`: the game's building names, so kills that took one are kept. */
export function createTrimmer({ buildingNames } = {}) {
  const held = new Set();
  return function trim(l) {
    const m = /^\d+:\d\d (!!|!|\.) (.*)$/.exec(l.line ?? '');
    const rank = l.rank ?? m?.[1], text = m ? m[2] : String(l.line ?? '');
    if (rank === '.' || !text) return null;
    const urgent = rank === '!!';
    const out = (t) => t ? { tick: l.tick, urgent, text: t } : null;
    let x;
    if ((x = /^game over: you (won|lost)(?: \((.*)\))?$/.exec(text))) {
      return out(x[1] === 'won' ? 'Game over: we won.' : `Game over: we lost${x[2] ? ` (${x[2]})` : ''}.`);
    }
    if (/^your turn\b/.test(text)) return out('The player handed control back to you: replan from where things stand.');
    if (text === 'you drive') return out('The player took control; your items under way stopped.');
    if ((x = /^failed: #(\d+) (.*): (.*)$/.exec(text))) {
      if (x[3] === 'control taken') return null;
      return out(`Item ${x[1]} failed (${x[2]}): ${x[3]}.`);
    }
    if ((x = /^done: research (.*)$/.exec(text))) return out(`Research ${x[1]} done.`);
    if ((x = /^done: #(\d+) (.*)$/.exec(text))) {
      if (/^(build|train) /.test(x[2])) return null;
      return out(`Done: item ${x[1]}, ${x[2]}.`);
    }
    if ((x = /^done: (.+?) \d+,\d+ at (.*)$/.exec(text))) return out(`${x[1]} finished at ${place(x[2])}.`);
    if ((x = /^spending held \d+ s by #(\d+) (.*) \(needs (\d+), have (\d+)\)$/.exec(text))) {
      if (held.has(x[1])) return null;
      held.add(x[1]);
      return out(`Spending is held by item ${x[1]}, ${x[2]}: it needs ${x[3]}, we have ${x[4]}.`);
    }
    if (/^idle: /.test(text) || / idle: saving for #/.test(text)) return null;
    if (/^(lost|killed|attacked): /.test(text)) return out(fight(text, rank, buildingNames));
    return urgent ? out(text.endsWith('.') ? text : text + '.') : null;
  };
}

export function clock(tick) {
  const s = Math.floor(tick / 30);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A batch of trimmed headlines as one message: "Game 7:49. Lost 1 Guard at ... Barracks finished at ...". */
export function formatBatch(items, pulse) {
  const tick = Math.max(...items.map(i => i.tick), pulse?.tick ?? 0);
  const texts = items.map(i => i.text);
  if (pulse?.text) texts.push(pulse.text);
  return `Game ${clock(tick)}. ${texts.join(' ')}`;
}

/** The pulse: one sentence of standing numbers from the commander header, sent with the news now and then. */
export function pulseLine(h) {
  return `${h.money === 'gold' ? 'Gold' : 'Energy'} ${h.gold} (+${h.income} last minute), places ${h.places}, `
    + `${h.workers} workers, army ${h.army}.`;
}

/**
 * Sends trimmed headlines to the session as silent text, never over speech: news waits while the model responds or the
 * player talks. Urgent news goes as soon as both are quiet and asks for an answer (`respond`); the rest waits at least
 * `gapMs` since the last message and is read silently. A pulse (standing numbers) rides along every `pulseMs`.
 *   push(lines, now)                 stream lines in (trimmed here)
 *   tick(now, {busy, speaking})     sends what may go now; returns the message sent or null
 */
export class HeadlinePump {
  constructor({ send, trim = createTrimmer(), gapMs = 8000, pulseMs = 120000, pulse = null, holdMs = 6000 }) {
    this.send = send;
    this.trim = trim;
    this.gapMs = gapMs;
    this.pulseMs = pulseMs;
    this.pulse = pulse;
    /** Urgent news held longer than this behind a player's speech goes anyway (the model hears both). */
    this.holdMs = holdMs;
    this.queue = [];
    this.last = -Infinity;
    this.lastPulse = -Infinity;
    this.urgentSince = null;
    this.sent = [];
  }

  push(lines, now) {
    for (const l of lines) {
      const t = this.trim(l);
      if (!t) continue;
      this.queue.push(t);
      if (t.urgent && this.urgentSince === null) this.urgentSince = now;
    }
  }

  tick(now, { busy = false, speaking = false } = {}) {
    const urgent = this.queue.some(t => t.urgent);
    const pulseDue = this.pulse && now - this.lastPulse >= this.pulseMs;
    if (!this.queue.length && !pulseDue) return null;
    if (busy) return null; // (a text message cuts the model off: news waits for its turn to end)
    if (speaking && !(urgent && now - this.urgentSince >= this.holdMs)) return null;
    if (!urgent && now - this.last < this.gapMs) return null;
    const p = pulseDue ? this.pulse() : null;
    if (!this.queue.length && !p) return null;
    if (p) this.lastPulse = now;
    const text = formatBatch(this.queue, p);
    const msg = { text, respond: urgent, at: now, items: this.queue.length };
    this.queue = [];
    this.urgentSince = null;
    this.last = now;
    this.sent.push(msg);
    this.send(text, { respond: urgent });
    return msg;
  }
}
