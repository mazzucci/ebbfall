// The commander's turn loop, client side (ARCHITECTURE.md, "Commander", the protocol): the stream drained each frame;
// a turn to the relay (the lines since the last, and the header) at the start, on each `!!` wake, every 60 game-seconds
// without one, at once on a typed order, and on a hand-back; each line the relay streams back applied at once (the
// adapter, then the sim's plan edit; a `say` is the player's acknowledgment); the results of a turn sent after its
// `done`. Pure: the game, the transport and the clock come in (`game`: the WASM Game's commander methods, parsed), so
// the unit tests drive it with fakes.
import { adapt as adaptLine, DRIVE_OP } from './adapter.js';
import { PROTO, FINAL, refused, CLOSE_CODES } from './transport.js';

export const TICK_RATE = 30;
/** A turn at least this often (ticks) while nothing wakes the model. */
export const MINUTE = 60 * TICK_RATE;
/** The longest typed order sent (longer is cut). */
export const MAX_TYPED = 300;
/** The waits before each reconnect once a game is under way (ms), the last repeated: a dropped socket (a phone in the
 *  background, a blip, a deploy, an idle link cut on the way) is tried again for as long as the game lasts. */
export const BACKOFF = [500, 1000, 2000, 4000, 8000, 10000];
/** Tries at the start before the seat is handed back (the relay never answered: nothing in the plan yet). */
export const FIRST_TRIES = 3;
/** A heartbeat this often (ms) while the link is up (a paused game sends nothing else); none heard back for HEARD_MS:
 *  the link is dead, and it is opened again. */
export const PING_MS = 20000, HEARD_MS = 45000;
/** Orders typed while the link is down, sent in order once it is back (the oldest dropped past this). */
export const QUEUE_MAX = 5;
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
 * `onStream(lines)` (each drained batch of stream lines: the voice's news), `onStatus(state)` ('live', or 'reconnecting' with the orders queued: `{state, queued}`). `later(fn, ms)` returns a
 * cancel; `every(fn, ms)` returns a stop; `now()` in ms.
 *
 * Across a reconnect (the same game id: the relay resumes it, counting nothing), every plan edit lands exactly once: the
 * relay numbers its lines and dones (`s`) and sends again what came after the `seen` the hello carries, and this side
 * skips any number it had; turns the relay never took (its `ready.turn` says its last) go again, and a repeated turn
 * number is answered `done` there, never twice. `edit(n, wire)`, if set, applies a relay line's edit for turn `n`
 * instead of `game.edit` (the voice routes them through its gate: '' or why not).
 */
export class TurnLoop {
  constructor({ game, connect, hello, id = gameId(), vocab, adapt = adaptLine,
    later = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
    every = (fn, ms) => { const t = setInterval(fn, ms); return () => clearInterval(t); }, now = () => Date.now(),
    pingMs = PING_MS, onSay = () => {}, onError = () => {}, onReady = () => {}, onApplied = () => {}, onStatus = () => {}, onGap = () => {}, onStream = () => {} }) {
    Object.assign(this, { game, connect, hello, id, vocab, adapt, later, every, now, pingMs, onSay, onError, onReady, onApplied, onStatus, onGap, onStream });
    this.edit = null;
    this.parked = false;
    this.n = 0; this.ready = false; this.stopped = false; this.started = false;
    this.lines = []; this.woke = false; this.lastTurn = 0; this.lastWake = -Infinity;
    this.headers = new Map(); this.results = new Map(); this.tries = 0; this.transport = null;
    this.typedOpen = new Set(); // typed turns not yet done (the relay may answer several turns as one, numbered the last)
    this.seen = 0; // the last numbered frame applied
    this.unanswered = new Map(); // turn number -> its message, until its done
    this.queued = []; // orders typed while the link was down
    this.retry = null; this.beat = null; this.heard = 0;
  }

  /** Open the link: hello on open (a resumed game says the last frame it had), then the start turn once ready. */
  open() {
    if (this.stopped) return;
    this.retry?.(); this.retry = null;
    const t = this.transport = this.connect();
    t.listen((m) => { if (t === this.transport) this.receive(m); });
  }

  /** The page came back into view or online: a link waiting to be tried again is tried now. */
  reconnectNow() {
    if (this.stopped || this.parked || this.ready || !this.started || !this.retry) return;
    this.open();
  }

  /** Put the game aside (a hidden tab, an absent player): the link closed and not tried again, nothing sent, so nothing
   *  runs or costs on the relay; `unpark` resumes it, the same game. */
  park(reason = 'parked') {
    if (this.stopped || this.parked) return;
    this.parked = true; this.ready = false;
    this.retry?.(); this.retry = null; this.heartbeat(false);
    this.transport?.close(1000, reason);
    this.onStatus({ state: 'parked', queued: this.queued.length });
  }

  unpark() {
    if (this.stopped || !this.parked) return;
    this.parked = false; this.tries = 0;
    this.onStatus({ state: this.started ? 'reconnecting' : 'connecting', queued: this.queued.length });
    this.open();
  }

  /** Stopped by another tab taking the game (`busy`): taken back here, the same game resumed. */
  revive() {
    if (!this.stopped || !this.started) return;
    this.stopped = false; this.parked = false; this.tries = 0;
    this.onStatus({ state: 'reconnecting', queued: this.queued.length });
    this.open();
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

  /** The player's typed order (`spoken`: said to the voice, its transcript): true when sent at once, 'queued' while
   *  the link is being made or made again (it goes once the relay is ready), false when it cannot go (stopped:
   *  refused, or the game over). */
  typed(text, { spoken = false } = {}) {
    const t = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_TYPED);
    if (!t || this.stopped) return false;
    if (this.parked) this.unpark(); // (an order typed: the player is back)
    if (!this.ready) {
      this.queued = [...this.queued, { t, spoken }].slice(-QUEUE_MAX);
      this.onStatus({ state: this.started ? 'reconnecting' : 'connecting', queued: this.queued.length });
      return 'queued';
    }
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

  stop() { this.stopped = true; this.ready = false; this.retry?.(); this.retry = null; this.beat?.(); this.beat = null; this.transport?.close(); }

  /** The heartbeat while the link is up: a ping now and then; nothing heard back for HEARD_MS, the link is dropped and
   *  opened again (a half-open socket never says it closed). */
  heartbeat(on) {
    this.beat?.(); this.beat = null;
    if (!on) return;
    this.heard = this.now();
    this.beat = this.every(() => {
      if (!this.ready) return;
      if (this.now() - this.heard > Math.max(HEARD_MS, this.pingMs * 2.5)) { const t = this.transport; t?.close(); if (t === this.transport) this.receive({ t: 'closed', code: 0 }); return; }
      this.transport.send({ t: 'ping' });
    }, this.pingMs);
  }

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
    this.unanswered.set(n, msg);
    this.transport.send(msg);
  }

  receive(m) {
    if (this.stopped) return;
    if (m.t !== 'closed' && m.t !== 'open') this.heard = this.now();
    // (a numbered frame already had: sent again after a reconnect; applied once)
    if ((m.t === 'line' || m.t === 'done') && Number.isInteger(m.s)) {
      // (a resumed link before its `ready`: the relay may send a running turn's next frames on it before the replay of
      // what was missed; they are in that replay too, after `ready`, so taking them now would skip the missed ones)
      if (this.started && !this.ready) return;
      if (m.s <= this.seen) return; // (had already: sent again after a reconnect; applied once)
      if (m.s > this.seen + 1 && this.seen > 0) console.warn(`commander: frames ${this.seen + 1}-${m.s - 1} missed`);
      this.seen = m.s;
    }
    switch (m.t) {
      case 'open':
        this.transport.send({ t: 'hello', proto: PROTO, game: this.id, ...this.hello, ...(this.started ? { seen: this.seen } : {}) });
        break;
      case 'ready': {
        const again = this.started;
        this.ready = true; this.tries = 0;
        // (the relay started this game afresh, not resumed: its numbering and its turns begin again)
        if (again && m.resumed === false) { this.seen = 0; this.unanswered.clear(); this.typedOpen.clear(); this.results.clear(); }
        else if (again && Number.isInteger(m.seq)) this.seen = Math.min(this.seen, m.seq);
        this.onReady(m);
        this.drain();
        if (again) {
          // the turns the relay never took go again, in order (one it took is answered `done` there, never twice);
          // then the orders typed meanwhile; then a wake the next frame sends (never while the tab is hidden)
          if (Number.isInteger(m.turn)) for (const [k, msg] of this.unanswered) if (k > m.turn) this.transport.send(msg);
          this.woke = true;
        } else this.turn('start');
        // (then the orders typed while the link was being made, in order, once each)
        const queued = this.queued; this.queued = [];
        for (const q of queued) this.turn('typed', q.t, q.spoken);
        this.started = true;
        this.heartbeat(true);
        this.onStatus({ state: 'live', queued: 0 });
        break;
      }
      case 'pong': break;
      // (frames lost for good: the numbering moves past them, the player told once; the game carries on)
      case 'gap': if (m.to > this.seen) { this.seen = m.to; this.onGap(m); } break;
      case 'line': this.apply(m.n, m.line); break;
      case 'done':
        this.transport.send({ t: 'results', n: m.n, results: capResults(this.results.get(m.n) ?? []) });
        this.results.delete(m.n);
        this.typedOpen.delete(m.n);
        this.unanswered.delete(m.n);
        break;
      case 'error':
        this.said = { code: m.code, message: m.message };
        // (a refusal before the relay was ever ready, at hello: final, as the relay closes the socket after it)
        this.onError(m.code, m.message, this.started);
        if (FINAL.has(m.code) || !this.started) this.stop();
        break;
      case 'closed':
        this.ready = false;
        this.heartbeat(false);
        if (this.parked) break; // (put aside on purpose: tried again when unparked)
        if (refused(m.code)) {
          // (the relay's own refusal, told in its error frame before: a `busy` only once this close follows, another
          // tab having taken the game; told with that frame's words)
          const code = CLOSE_CODES[m.code] ?? 'off', words = this.said?.code === code ? this.said.message : '';
          this.stop();
          this.onError(code, words, this.started, true);
          break;
        }
        // (the start never answered: the seat handed back after a few tries; a game under way: tried again for good)
        if (!this.started && this.tries >= FIRST_TRIES) { this.onError('closed', '', false); this.stop(); break; }
        this.retry?.();
        this.retry = this.later(() => { this.retry = null; this.open(); }, BACKOFF[Math.min(this.tries, BACKOFF.length - 1)]);
        this.tries++;
        if (this.started) this.onStatus({ state: 'reconnecting', queued: this.queued.length });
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
