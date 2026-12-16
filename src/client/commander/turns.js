// The commander's turn loop, client side (ARCHITECTURE.md, "Commander", the protocol): the stream drained each frame;
// a turn to the relay (the lines since the last, and the header) at the start, on each `!!` wake, every 60 game-seconds
// without one, at once on a typed order, and on a hand-back; each line the relay streams back applied at once (the
// adapter, then the sim's plan edit; a `say` is the player's acknowledgment); the results of a turn sent after its
// `done`. Pure: the game, the transport and the clock come in (`game`: the WASM Game's commander methods, parsed), so
// the unit tests drive it with fakes.
import { adapt as adaptLine, DRIVE_OP } from './adapter.js';
import { PROTO, FINAL, refused } from './transport.js';

export const TICK_RATE = 30;
/** A turn at least this often (ticks) while nothing wakes the model. */
export const MINUTE = 60 * TICK_RATE;
/** The longest typed order sent (longer is cut). */
export const MAX_TYPED = 300;
/** Reconnects after a socket that closed by itself (not after a final error), and the wait before each (ms). */
export const RECONNECTS = 2, RECONNECT_MS = 3000;
/** The relay's limits (site/commander/session.js LIMITS): stream lines a turn and characters a line, results a turn. */
export const RELAY = { lines: 400, lineChars: 1000, results: 64 };

/** A turn's results within the relay's limit: every refusal first kept (the model learns from them), then the rest, in
 *  their order. */
export function capResults(list, max = RELAY.results) {
  if (list.length <= max) return list;
  const keep = new Set([...list.filter(r => !r.ok), ...list.filter(r => r.ok)].slice(0, max));
  return list.filter(r => keep.has(r));
}

/** A tick as the game clock, "m:ss". */
export const clock = (tick) => { const s = Math.floor(Math.max(0, tick) / TICK_RATE); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** A random game id for the relay: 16 hex digits (nothing about the player). */
export function gameId(random = (a) => crypto.getRandomValues(a)) {
  return [...random(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The adapter's context for lines answering a turn: that turn's header (its group labels, mines, own buildings, start)
 *  and the plan as it stands now. */
export function contextOf(vocab, header, plan) {
  const groups = Object.fromEntries(Object.entries(header?.groups ?? {}).map(([k, v]) => [k, v?.units ?? []]));
  return { vocab, plan, groups, mines: header?.mines ?? [], buildings: header?.buildings ?? [], home: header?.starts?.find(s => s.who === 'you') };
}

/**
 * `game`: `{tick(), stream(), wake(), header(), status(), edit(Float64Array)}` (stream: the new lines, `[{tick, rank,
 * line, groups?}]`; wake: whether they held a `!!`; header and status: objects; edit: '' or why not). `connect()`: a new
 * transport. `hello`: the game's fields for the relay's hello (`build, people, level, map, size`). `id`: the game's
 * random id. Callbacks: `onSay(text)`, `onError(code, message)`, `onReady(frame)`, `onApplied(line, result)`,
 * `onStream(lines)` (each drained batch of stream lines: the voice's news). `edit(n, wire)`, if set, applies a relay
 * line's edit for turn `n` instead of `game.edit` (the voice routes them through its gate: '' or why not).
 */
export class TurnLoop {
  constructor({ game, connect, hello, id = gameId(), vocab, adapt = adaptLine, later = (fn, ms) => setTimeout(fn, ms),
    onSay = () => {}, onError = () => {}, onReady = () => {}, onApplied = () => {}, onStream = () => {} }) {
    Object.assign(this, { game, connect, hello, id, vocab, adapt, later, onSay, onError, onReady, onApplied, onStream });
    this.edit = null;
    this.n = 0; this.ready = false; this.stopped = false; this.started = false;
    this.lines = []; this.woke = false; this.lastTurn = 0; this.lastWake = -Infinity;
    this.headers = new Map(); this.results = new Map(); this.reconnects = 0; this.transport = null;
    this.typedOpen = new Set(); // typed turns not yet done (the relay may answer several turns as one, numbered the last)
  }

  /** Open the link: hello on open, then the start turn once the relay is ready. */
  open() {
    if (this.stopped) return;
    const t = this.transport = this.connect();
    t.listen((m) => { if (t === this.transport) this.receive(m); });
  }

  /** Each frame: drain the stream; a turn on a wake, or a minute after the last. `hidden`: the tab is hidden (no turn
   *  goes out; what came is kept for the next). */
  frame(hidden = false) {
    if (this.stopped) return;
    this.drain();
    if (!this.ready || hidden) return;
    if (this.woke) this.turn('wake');
    else if (this.game.tick() - this.lastTurn >= MINUTE) this.turn('minute');
  }

  /** The player's typed order, at once (`spoken`: said to the voice, its transcript). False when it cannot go (no
   *  relay yet, or stopped). */
  typed(text, { spoken = false } = {}) {
    const t = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_TYPED);
    if (!t || !this.ready || this.stopped) return false;
    this.drain();
    this.turn('typed', t, spoken);
    return true;
  }

  /** Whether the relay's turn `n` answers an order (typed or spoken) not yet done: it may carry several turns. */
  answersOrder(n) { return [...this.typedOpen].some(k => k <= n); }

  /** Hand control back to the commander: the drive edit, then a turn ('' or why the sim refused). */
  handback() {
    const why = this.game.edit(Float64Array.from([DRIVE_OP, 1]));
    this.drain();
    if (!why && this.ready && !this.stopped) this.turn('handback');
    return why;
  }

  /** The game is over or left: the relay told, the link closed. */
  end(result) {
    if (this.stopped) return;
    if (this.ready) this.transport.send({ t: 'end', result, at: clock(this.game.tick()) });
    this.stop();
  }

  stop() { this.stopped = true; this.ready = false; this.transport?.close(); }

  drain() {
    const got = this.game.stream();
    if (got.length) {
      for (const l of got) this.lines.push(typeof l.line === 'string' && l.line.length > RELAY.lineChars ? { ...l, line: l.line.slice(0, RELAY.lineChars) } : l);
      if (this.lines.length > RELAY.lines) this.lines.splice(0, this.lines.length - RELAY.lines); // (the newest kept)
    }
    if (got.length && this.game.wake()) { this.woke = true; this.lastWake = this.game.tick(); }
    if (got.length) this.onStream(got);
  }

  turn(why, typed, spoken = false) {
    const n = ++this.n, header = this.game.header(), tick = this.game.tick();
    this.headers.set(n, header);
    for (const k of this.headers.keys()) if (k < n - 8) this.headers.delete(k);
    const msg = { t: 'turn', n, at: clock(tick), lines: this.lines, header, why, ...(typed ? { typed } : {}), ...(spoken ? { spoken: true } : {}) };
    this.lines = []; this.woke = false; this.lastTurn = tick;
    if (typed) this.typedOpen.add(n);
    this.transport.send(msg);
  }

  receive(m) {
    if (this.stopped) return;
    switch (m.t) {
      case 'open':
        this.transport.send({ t: 'hello', proto: PROTO, game: this.id, ...this.hello });
        break;
      case 'ready':
        this.ready = true; this.reconnects = 0;
        this.onReady(m);
        this.drain();
        // (after a reconnect, a wake the next frame sends: never while the tab is hidden)
        if (this.started) this.woke = true; else this.turn('start');
        this.started = true;
        break;
      case 'line': this.apply(m.n, m.line); break;
      case 'done':
        this.transport.send({ t: 'results', n: m.n, results: capResults(this.results.get(m.n) ?? []) });
        this.results.delete(m.n);
        this.typedOpen.delete(m.n);
        break;
      case 'error':
        // (a refusal before the relay was ever ready, at hello: final, as the relay closes the socket after it)
        this.onError(m.code, m.message, this.started);
        if (FINAL.has(m.code) || !this.started) this.stop();
        break;
      case 'closed':
        this.ready = false;
        if (refused(m.code)) { this.stop(); break; } // (the relay's own refusal, told in its error frame before)
        if (this.reconnects < RECONNECTS) { this.reconnects++; this.later(() => this.open(), RECONNECT_MS * this.reconnects); }
        else { this.onError('closed', '', this.started); this.stop(); }
        break;
    }
  }

  /** Why an edit is not the model's to make ('' when it is): turning the commander on or off is the player's (OPTIONS);
   *  taking control back is the player's too, unless the line answers their own typed order ("your turn"). */
  withheld(wire, n) {
    if (wire[0] === 0 || wire[0] === 1) return 'the player turns the commander on and off';
    if (wire[0] === DRIVE_OP && wire[1] === 1 && ![...this.typedOpen].some(k => k <= n)) return 'the player drives: wait for "your turn"';
    return '';
  }

  /** One of the relay's lines for turn `n`, applied now: its result kept for the turn's results. */
  apply(n, line) {
    const ctx = contextOf(this.vocab, this.headers.get(n) ?? this.headers.get(this.n), this.game.status());
    const r = this.adapt(line, ctx);
    let result;
    const why = r.wire ? this.withheld(r.wire, n) : '';
    if (r.say !== undefined) { this.onSay(r.say); result = { line, ok: true }; }
    else if (r.error) result = { line, ok: false, reason: r.error };
    else if (why) result = { line, ok: false, reason: why };
    else {
      const why = this.edit ? this.edit(n, r.wire) : this.game.edit(r.wire);
      result = why ? { line, ok: false, reason: why } : { line, ok: true };
    }
    if (!this.results.has(n)) this.results.set(n, []);
    this.results.get(n).push(result);
    this.onApplied(line, result);
  }
}
