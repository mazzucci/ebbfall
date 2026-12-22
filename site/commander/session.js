// One commander game's turn loop, shared by the game's Durable Object (do.js) and the Node server
// (tools/commander-server.mjs): the client's messages in (hello, turn, results, end; ARCHITECTURE.md "Commander", the
// relay protocol), the brain's lines out (the model's, or the mock's while no model key is set), one turn in flight.
// Pure: the socket, storage, the player's and the budget's objects and the brain are ports.
//
// Queueing: a turn arriving while one runs waits; when the running one ends, everything that waited goes as ONE turn:
// its stream lines in the order they came (each turn's lines are what is new since the last), the latest header, and
// every typed order in order (typed orders are never dropped: a turn whose model call fails carries them to the next;
// more than 20 waiting at once is refused as `proto`; the latest minute or wake simply wins). Its reply's lines carry
// the latest turn number, and a `done` goes for every turn it covered, the usage on the last.
import { mockOrder, mockTurn } from './mock.js';
import { headerLines, patchLine, planLines, streamLines } from './render.js';
import { ModelError, costUsd } from './model.js';
import { scrub } from './scrub.js';
import { logLine, errorFields } from './log.js';

export const PROTO = 1;
export const WHY = ['start', 'wake', 'minute', 'typed', 'handback'];
/** Turns that need an answer now (the game starting, the player speaking, something waking the commander, control
 *  coming back): the urgent effort, and they cut a background turn (a minute's) short. */
export const URGENT = ['start', 'typed', 'wake', 'handback'];
/** The computer's levels (0 easy to 3, the sim's) and the maps' ids: a hello's `level` and `map`, whole numbers. */
export const LEVEL_MAX = 3, MAP_MAX = 63;
const REQUEUED = Symbol('requeued');
/** Limits on what a client sends, per message and per game. `turns`: brain calls a game (cut ones too); `waitingTurns`:
 *  turns merged into one while a call runs; `reported`: the turns whose results are kept per socket. */
export const LIMITS = { lines: 400, lineChars: 1000, typed: 500, header: 64 * 1024, results: 64, turns: 120, message: 128 * 1024,
  waitingTyped: 20, waitingTurns: 32, turnText: 16 * 1024, reported: 64,
  // (the numbered frames kept for a client that resumes: a reconnect's worth, small enough for one stored value)
  outbox: 64 };
/** The edits a line may name (adapter.js's), for the labels kept and told; anything else is "line". */
const OPS = ['insert', 'replace', 'cancel', 'reorder', 'clear', 'pause', 'resume', 'on', 'off', 'drive'];
const PEOPLE = { kingdom: 'kingdom', humans: 'kingdom', expedition: 'expedition', vael: 'expedition' };
const PEOPLE_NAME = { kingdom: 'the Kingdom', expedition: 'the Expedition' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const short = (v, n) => typeof v === 'string' && v.length <= n;
const AT = /^\d{1,3}:\d\d$/;
const ticksOf = (at) => { const [m, s] = at.split(':').map(Number); return (m * 60 + s) * 30; };

/** A protocol error the client is told of (code `proto`). */
class Proto extends Error {}
const bad = (m) => { throw new Proto(m); };

/** A line's short label in a patch report: "#3", "cancel #2", "say". */
function label(line) {
  if (!isObj(line)) return 'line';
  if ('say' in line) return 'say';
  const id = Number.isInteger(line.id) && line.id >= 0 && line.id <= 65535 ? ` #${line.id}` : '';
  if (typeof line.op === 'string') return (OPS.includes(line.op) ? line.op : 'edit') + id;
  return id ? id.trim() : 'line';
}

/** The mock as a brain: the typed orders' lines, then the turn's own (no history, no cost). */
export const mockBrain = {
  mock: true,
  async *turn({ view, typed }) {
    const lines = [];
    for (const t of typed) lines.push(...mockOrder(t, view));
    if (view.header) lines.push(...mockTurn(view));
    for (const l of lines) yield { line: JSON.parse(l) };
    yield { done: { content: null, usage: null, usd: 0 } };
  },
};

export class Session {
  /**
   * `send(msg)`: a message to the client. `close(code, reason)`: close its socket. `ports`: `hello({...setup, resume})`
   * -> `{ok, today?, code?}` (counts the game for the player unless it resumes, checks the kill switch and, for a model,
   * the cap); `allow()` -> `{ok, code?}` before each model call; `spent({usage, usd})` after one; `brain` (mockBrain, or
   * model.js modelBrain); `save(meta, added)` (optional) after each change: the session's state and the history entries
   * added since the last save; `clear()` (optional) once the game ended; `trace` (optional): trace.js's tracer. `state`:
   * a session restored from storage (`meta`, `history`).
   *
   * What the player typed, the turn's text, the client's reasons and the model's own replies are scrubbed of email
   * addresses and phone numbers (scrub.js) before anything holds them: the history, storage, the model and the trace
   * all see the scrubbed text only.
   */
  constructor({ send, close = () => {}, ports, state = null }) {
    this.send = send;
    this.close = close;
    this.ports = ports;
    this.meta = state?.meta ?? null; // {setup, turns, results, carry, ended, trace?: {root, last: {ns, span, results}}}
    this.history = state?.history ?? [];
    this.running = null; // the turn loop while it runs
    this.current = null; // the brain's call under way: {urgent, abort, ns, streaming}
    this.early = new Map(); // a turn's results the client sent before its trace row was made: n -> results
    this.waiting = null; // the turn that waits: {ns, lines, header, at, why, typed}
    this.chain = Promise.resolve();
    // the game's generation: an end, another game or a stop moves it on, and a turn still running then stores nothing
    // and tells nothing (what it cost is counted all the same)
    this.epoch = 0;
    this.unsaved = []; // history entries a failed save left to the next
  }

  /** A text frame from the client. Errors in it are the client's (`proto`), told and survived. */
  receive(text) {
    let msg;
    try {
      if (typeof text !== 'string' || text.length > LIMITS.message) bad('message too large');
      try { msg = JSON.parse(text); } catch { bad('not JSON'); }
      if (!isObj(msg)) bad('not an object');
    } catch (e) { return this.fail(e); }
    // (messages are handled one after another: a hello's check finishes before a turn is looked at)
    this.chain = this.chain.then(() => this.handle(msg)).catch(e => this.fail(e));
    return this.chain;
  }

  fail(e) {
    // (each one logged for the diagnosis: its kind and message, never the frame)
    logLine(e instanceof Proto ? 'proto' : 'exception', { where: 'session', ...errorFields(e) }, e instanceof Proto ? 'log' : 'error');
    if (e instanceof Proto) this.send({ t: 'error', code: 'proto', message: e.message });
    else this.send({ t: 'error', code: 'model', message: 'The commander hit a snag.' });
  }

  /** Why the player may not go on (`auth`, `notopen`), told and the socket closed; null to go on. */
  async refused() {
    let why;
    try { why = this.ports.gate ? await this.ports.gate() : ((await (this.ports.authorized?.() ?? true)) ? null : 'auth'); }
    catch (e) {
      logLine('exception', { where: 'gate', ...errorFields(e) }, 'error');
      this.send({ t: 'error', code: 'busy', message: 'The commander is unavailable: try again soon.' });
      return 'busy';
    }
    if (!why) return null;
    this.send({ t: 'error', code: why, message: MESSAGES[why] });
    this.close(4000 + CLOSE[why], why);
    this.forget();
    return why;
  }

  async handle(msg) {
    // a heartbeat: answered at once, nothing checked (the game object answers it itself without waking: do.js)
    if (msg.t === 'ping') { this.send({ t: 'pong' }); return; }
    // every frame but a hello (whose own check is the ports'): the socket's sign-in and the owner-only stage still hold
    if (msg.t !== 'hello' && this.meta && (await this.refused())) return;
    switch (msg.t) {
      case 'hello': return this.hello(msg);
      case 'turn': return this.turn(msg);
      case 'results': return this.results(msg);
      case 'end': return this.end(msg);
      default: bad('unknown message');
    }
  }

  async hello(m) {
    if (m.proto !== PROTO) bad(`protocol ${PROTO} only`);
    if (!short(m.game, 16) || !/^[0-9a-f]{16}$/.test(m.game)) bad('game: 16 hex digits');
    const people = PEOPLE[m.people];
    if (!people) bad('people: kingdom or expedition');
    // (nothing of the client's own words: its build label is not kept, the level and map are the game's numbers, so
    // nothing personal rides on them)
    const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
    // (`them`: the enemy's people when the client says, for the voice's sides; else the other people)
    const setup = { game: m.game, people, them: PEOPLE[m.them] ?? null, level: int(m.level, 0, LEVEL_MAX), map: int(m.map, 0, MAP_MAX), size: int(m.size, 16, 1024) };
    // the same game, not ended, still held (a reconnect) carries on with its history and counts nothing; anything else
    // is a new game, counted (a game id used again after its end counts again)
    const resume = !!this.meta && this.meta.setup.game === setup.game && !this.meta.ended;
    // (a game whose commander time is up stays so: a resume is refused)
    if (resume && this.meta.maxed) return this.refuse('maxtime');
    // a page reloaded (the client's `prev`: the game this tab had live, still held and not over): a new game for the
    // sim, so a new conversation, but not counted again; it keeps the old one's start, so its commander time is one
    // game's, however many times the page reloads
    const carried = !resume && !!this.meta && typeof m.prev === 'string' && m.prev === this.meta.setup.game && !this.meta.ended && !this.meta.maxed;
    const started = carried && Number.isFinite(this.meta.started) ? this.meta.started : Date.now();
    const r = await this.ports.hello({ ...setup, resume: resume || carried });
    if (!r.ok) {
      this.send({ t: 'error', code: r.code, message: r.message ?? MESSAGES[r.code] ?? 'Not now.' });
      this.close(4000 + (CLOSE[r.code] ?? 0), r.code);
      return;
    }
    if (!resume) {
      this.forget();
      this.meta = { setup, turns: 0, results: [], carry: [], ended: false, started, seq: 0, outbox: [] };
      if (this.ports.trace) this.meta.trace = { root: this.ports.trace.game(setup), last: null };
      await this.ports.clear?.();
      await this.save([]);
    }
    // (never number below what the client had: frames numbered since the last save, lost with the object, are past it)
    if (resume && Number.isInteger(m.seen) && m.seen > (this.meta.seq ?? 0)) this.meta.seq = m.seen;
    // (`turn`: the last turn this game took, so a resumed client sends again only what never arrived; `seq` the last
    // frame number, `resumed` whether this is the game it had: a fresh one numbers from 1 again)
    this.send({ t: 'ready', mock: !!this.ports.brain.mock, today: r.today, turn: this.meta.lastN ?? 0, seq: this.meta.seq ?? 0, resumed: resume });
    // a resumed client says the last numbered frame it had (`seen`): what it missed meanwhile goes again, in order, so
    // every line reaches it, and only once (it skips any number it had); as sent while this object kept it, else the
    // stored (scrubbed) copy
    if (resume && Number.isInteger(m.seen) && m.seen >= 0) {
      const missed = (this.meta.outbox ?? []).filter(f => f.s > m.seen), last = this.meta.seq ?? 0;
      // (more went than the outbox keeps: the client told which numbers it will never have)
      const first = missed[0]?.s ?? last + 1;
      if (m.seen < last && first > m.seen + 1) this.send({ t: 'gap', from: m.seen + 1, to: first - 1 });
      for (const f of missed) this.send(this.sentLately?.get(f.s) ?? f);
    }
  }

  /** A line or a done, numbered (`s`) and kept a while (`outbox`, saved with the game) for a client that resumes. */
  sendNumbered(frame) {
    const meta = this.meta;
    if (!meta) { this.send(frame); return; }
    const f = { ...frame, s: (meta.seq = (meta.seq ?? 0) + 1) };
    // (the copy kept is stored with the game: scrubbed as everything stored is, the model's lines may echo the player)
    meta.outbox = [...(meta.outbox ?? []), f.line === undefined ? f : { ...f, line: scrubbedLine(f.line) }].slice(-LIMITS.outbox);
    // (the frame as sent, in memory only while this object lives: a replay sends it unchanged)
    this.sentLately ??= new Map();
    this.sentLately.set(f.s, f);
    for (const k of this.sentLately.keys()) if (k <= f.s - LIMITS.outbox) this.sentLately.delete(k);
    this.send(f);
  }

  /** Refused `code` (session.js MESSAGES): told, the socket closed with its own code. */
  refuse(code) {
    this.send({ t: 'error', code, message: MESSAGES[code] ?? 'Not now.' });
    this.close(4000 + (CLOSE[code] ?? 0), code);
  }

  /** No more model calls for now (the page left, the game abandoned or out of time): the call under way stopped (what
   *  it used is still counted), what waits dropped; the game itself kept, for a resume. */
  async halt() {
    const meta = this.meta, cur = this.current, t = this.inflight, w = this.waiting;
    this.waiting = null;
    // a call whose lines have started going out runs to its end (its lines applied, or replayed from the outbox; its
    // reply into the history, its done told: answered once, never asked again); any other is stopped
    const streaming = !!cur?.streaming;
    if (!streaming) {
      this.current?.abort.abort();
      this.epoch++;
    }
    if (!meta) return;
    // nothing lost: what a stopped call had taken from earlier turns (orders a failed turn carried, reports) goes back,
    // and its turns and those waiting are taken back (`lastN`: the client sends again every turn above it, with its own
    // orders, at its resume), so every order lands once
    if (!streaming && cur?.carried?.length) meta.carry = [...cur.carried, ...(meta.carry ?? [])].slice(-LIMITS.waitingTyped);
    if (!streaming && cur?.told?.length) meta.results = [...cur.told, ...(meta.results ?? [])];
    const ns = [...(streaming ? [] : t?.ns ?? []), ...(w?.ns ?? [])];
    if (ns.length) {
      const first = Math.min(...ns);
      meta.lastN = first - 1;
      meta.open = (meta.open ?? []).filter(k => k < first);
    }
    await this.save([]);
  }

  /** The commander's time for this game is up: told, no more calls, and the game marked so (a resume is refused). */
  async maxtime() {
    if (!this.meta || this.meta.ended) return;
    await this.halt();
    this.meta.maxed = true;
    await this.save([]);
    this.refuse('maxtime');
  }

  /** The game so far dropped: the turn running stores nothing, those waiting never run. */
  forget() {
    this.current?.abort.abort(); // (the dropped game's call stops; what it used is still counted)
    this.epoch++;
    this.waiting = null;
    this.history = [];
    this.unsaved = [];
  }

  /** Stop for good (the player signed out or was deleted): nothing more runs, nothing stays stored. */
  async stop() {
    this.forget();
    this.meta = null;
    await this.ports.clear?.();
  }

  check(m) {
    if (!this.meta) bad('hello first');
    if (this.meta.ended) bad('the game ended');
    return m;
  }

  async turn(m) {
    this.check(m);
    if (!Number.isInteger(m.n) || m.n < 0) bad('n: a whole number');
    if (!short(m.at, 6) || !AT.test(m.at)) bad('at: m:ss');
    if (!WHY.includes(m.why)) bad('why: ' + WHY.join(', '));
    if (!Array.isArray(m.lines) || m.lines.length > LIMITS.lines) bad(`lines: at most ${LIMITS.lines}`);
    for (const l of m.lines) {
      const text = typeof l === 'string' ? l : isObj(l) && typeof l.line === 'string' ? l.line : null;
      if (text === null || text.length > LIMITS.lineChars) bad('lines: stream lines');
    }
    if (m.header !== undefined && m.header !== null && (!isObj(m.header) || JSON.stringify(m.header).length > LIMITS.header)) bad('header: the commander header');
    if (m.typed !== undefined && m.typed !== null && (typeof m.typed !== 'string' || m.typed.length > LIMITS.typed)) bad(`typed: at most ${LIMITS.typed} characters`);
    if (m.spoken !== undefined && typeof m.spoken !== 'boolean') bad('spoken: true or false');
    // a turn number already taken (a client's retry, a replay) buys no second answer: its done again, nothing more
    if (m.n <= (this.meta.lastN ?? -1)) { this.sendNumbered({ t: 'done', n: m.n }); await this.save([]); return; }
    const w = this.waiting;
    if (w && w.ns.length >= LIMITS.waitingTurns) bad(`at most ${LIMITS.waitingTurns} turns waiting at once`);
    if (w && w.typed.length + (m.typed?.trim?.() ? 1 : 0) > LIMITS.waitingTyped) bad(`at most ${LIMITS.waitingTyped} orders waiting at once`);
    // (the frame is valid: from here on it changes the session)
    this.meta.lastN = m.n;
    // (a turn sent, its results awaited: one report each, bounded)
    this.meta.open = [...(this.meta.open ?? []), m.n].slice(-LIMITS.reported);
    // (an order, typed or spoken: `spoken` marks the voice's, its transcript as the player said it)
    const typed = typeof m.typed === 'string' && m.typed.trim() ? [{ text: scrub(m.typed.trim()), spoken: m.spoken === true }] : [];
    const urgent = URGENT.includes(m.why) || typed.length > 0;
    if (w) {
      // waiting already: one turn, everything in order, the latest header
      w.ns.push(m.n);
      w.lines = [...w.lines, ...m.lines].slice(-LIMITS.lines * 2);
      if (m.header) w.header = m.header;
      w.at = m.at;
      w.typed.push(...typed);
      w.why = w.typed.length ? 'typed' : m.why;
      w.urgent ||= urgent;
    } else {
      this.waiting = { ns: [m.n], lines: m.lines, header: m.header ?? null, at: m.at, why: m.why, typed, urgent };
    }
    // a background turn never delays an urgent one: its call is cut short, and it goes with the urgent turn
    // (only before its first line went out: after that, the client has acted on it and the model must know it did)
    if (urgent && this.current && !this.current.urgent && !this.current.streaming) this.current.abort.abort();
    if (!this.running) this.running = this.run(); // (not awaited: the next message is read while a turn runs)
  }

  async run() {
    try {
      while (this.waiting) {
        const t = this.waiting;
        this.waiting = null;
        await this.answer(t);
      }
    } finally {
      this.running = null;
    }
  }

  /** Turn `t`, cut short, back in line ahead of what waits (its lines first, its orders first; urgent now). */
  requeue(t) {
    const w = this.waiting;
    this.waiting = !w ? { ...t, urgent: true } : {
      ns: [...t.ns, ...w.ns], lines: [...t.lines, ...w.lines].slice(-LIMITS.lines * 2), header: w.header ?? t.header, at: w.at,
      why: t.typed.length || w.typed.length ? 'typed' : w.why, typed: [...t.typed, ...w.typed].slice(-LIMITS.waitingTyped), urgent: true,
    };
  }

  /** Until the messages read so far are handled and every turn is answered. */
  async idle() {
    await this.chain;
    while (this.running) await this.running;
  }

  /** One turn: answered, and a `done` for every turn it covers whatever happens (unless the game was dropped). */
  async answer(t) {
    const epoch = this.epoch;
    let usage = null;
    this.inflight = t; // (the turn being answered, from its start: a halt takes it back)
    try {
      usage = await this.reply(t, epoch);
    } catch (e) {
      if (epoch === this.epoch) this.fail(e);
    } finally {
      this.current = null;
      if (this.inflight === t) this.inflight = null;
      // (cut short: its turns go with the urgent one, whose answer covers them)
      if (epoch === this.epoch && usage !== REQUEUED) {
        t.ns.forEach((k, i) => this.sendNumbered(i === t.ns.length - 1 && usage ? { t: 'done', n: k, usage } : { t: 'done', n: k }));
        await this.save([]); // (the dones' numbers kept: an object that sleeps before the client's results never reuses them)
      }
    }
  }

  /** The reply to turn `t`; its usage as the client is told it, or null. */
  async reply(t, epoch) {
    const n = t.ns.at(-1), brain = this.ports.brain;
    // the socket's sign-in and the owner-only stage still hold before any turn runs (a mode changed mid-game too)
    const why = await this.refused();
    if (why || epoch !== this.epoch) return null;
    // every call counts, cut ones too
    if ((this.meta.calls ?? 0) >= LIMITS.turns) {
      this.send({ t: 'error', code: 'limit', message: 'This game has had all its commander turns.' });
      return null;
    }
    // the call under way, from its budget reservation on: an urgent turn may cut it short until its first line goes out
    const abort = new AbortController(), id = crypto.randomUUID();
    this.current = { urgent: !!t.urgent, abort, ns: t.ns, streaming: false };
    if (!brain.mock) {
      let ok;
      try { ok = await this.ports.reserve({ id, chars: JSON.stringify(this.history).length + LIMITS.turnText }); }
      catch { ok = { ok: false, code: 'busy', message: 'The commander is unavailable: try again soon.' }; }
      if (epoch !== this.epoch || abort.signal.aborted) {
        if (ok.ok) await this.settle(id, null, 0); // (reserved, never sent: freed)
        if (epoch !== this.epoch) return null;
        this.current = null; // (cut during the reservation: the turn goes with the urgent one)
        this.requeue(t);
        return REQUEUED;
      }
      if (!ok.ok) {
        this.current = null;
        this.send({ t: 'error', code: ok.code, message: ok.message ?? MESSAGES[ok.code] });
        return null;
      }
    }
    this.meta.calls = (this.meta.calls ?? 0) + 1;
    this.meta.turns++;
    // orders a failed turn left, then this turn's; the patch reports so far (those arriving while it runs: the next's)
    const carried = this.meta.carry ?? [];
    const typed = [...carried, ...t.typed].map(o => (typeof o === 'string' ? { text: o, spoken: false } : o)), told = this.meta.results;
    const words = typed.map(o => o.text), heard = typed.map(o => (o.spoken ? '(spoken) ' : '') + o.text);
    this.meta.carry = [];
    this.meta.results = [];
    // (what this call took from earlier turns, for a halt to give back)
    this.current.carried = carried;
    this.current.told = told;
    const effort = t.urgent ? this.ports.efforts?.urgent : this.ports.efforts?.background;
    // (cut near size, scrubbed, then cut to size: a cut never leaves half an address the scrubber misses, and the
    // scrubber never reads more than a turn holds)
    const user = { role: 'user', content: scrub(this.text(t, told, typed).slice(0, LIMITS.turnText + 1024)).slice(0, LIMITS.turnText), ...(effort ? { effort } : {}) };
    const view = { turn: this.meta.turns, tick: t.header?.tick ?? ticksOf(t.at), header: t.header, status: t.header?.plan,
      people: this.meta.setup.people, size: t.header?.map?.w ?? this.meta.setup.size };
    const bad = [], lines = [], start = Date.now();
    let result = null;
    const trace = (extra) => {
      if (!this.ports.trace || !this.meta?.trace) return;
      const results = t.ns.flatMap(k => this.early.get(k) ?? []);
      t.ns.forEach(k => this.early.delete(k));
      const span = this.ports.trace.turn(this.meta.trace.root, { game: this.meta.setup.game, ns: t.ns, why: t.why, text: user.content,
        typed: heard, lines, bad, start, end: Date.now(), model: brain.mock ? 'mock' : (result?.model ?? this.ports.model ?? ''), results, ...extra });
      // (its results so far kept with it: a later report merges the whole list, as Braintrust replaces an array on a merge)
      this.meta.trace.last = { ns: t.ns, span, results: results.slice(0, LIMITS.results) };
    };
    try {
      for await (const out of brain.turn({ messages: [...this.history, user], view, typed: words, effort, signal: abort.signal })) {
        if (epoch !== this.epoch) continue; // (dropped: read to the end for its usage, tell nothing)
        if (out.line) {
          // (once a line is out the client has acted on it: this call runs to its end, never cut)
          if (this.current) this.current.streaming = true;
          this.sendNumbered({ t: 'line', n, line: out.line });
          lines.push(out.line);
        }
        else if (out.bad !== undefined) bad.push(out.bad);
        else if (out.done) result = out.done;
      }
    } catch (e) {
      this.current = null;
      // what the failed call used is spent all the same (cut short: an estimate when the provider never said)
      if (!brain.mock) await this.settle(id, e.usage ?? null, e.usage ? costUsd(e.served, e.usage) : 0);
      if (epoch !== this.epoch) return null;
      if (abort.signal.aborted) {
        // cut short by an urgent turn: nothing of it enters the history; its turn, orders and reports go with the
        // urgent one, at once
        trace({ error: 'cut short by an urgent turn', usage: e.usage ?? null, usd: e.usage ? costUsd(e.served, e.usage) : 0 });
        this.meta.turns--;
        this.meta.results = [...told, ...this.meta.results];
        // (orders carried from earlier turns back where they were, ahead; the turn's own go with it: what waits holds
        // only the client's orders)
        this.meta.carry = [...carried, ...this.meta.carry].slice(-LIMITS.waitingTyped);
        this.requeue({ ...t });
        await this.save([]);
        return REQUEUED;
      }
      trace({ error: e instanceof ModelError ? e.message : 'no answer', usage: e.usage ?? null, usd: e.usage ? costUsd(e.served, e.usage) : 0 });
      this.send({ t: 'error', code: 'model', message: e instanceof ModelError ? capital(e.message) + '.' : 'The commander did not answer.' });
      if (lines.length) {
        // lines went out before it failed: the client acted on them, so the turn stands as answered that far (its
        // partial reply in the history, the model knowing what it ordered) and its orders are not carried (given once)
        const added = brain.mock ? [] : [user, { role: 'assistant', content: scrub(lines.map(l => JSON.stringify(l)).join('\n')) }];
        this.history.push(...added);
        await this.save(added);
        return null;
      }
      this.meta.carry = [...typed, ...this.meta.carry].slice(-LIMITS.waitingTyped);
      this.meta.results = [...told, ...this.meta.results];
      await this.save([]);
      return null;
    }
    this.current = null;
    if (!brain.mock) await this.settle(id, result?.usage ?? null, result?.usage ? result.usd : null);
    if (epoch !== this.epoch) return null;
    // the model's lines that were not JSON: told back to it next turn, before the client's results
    this.meta.results = [...bad.slice(0, 16).map(b => ({ label: 'line', error: 'not one JSON object: ' + scrub(b.slice(0, 200)).slice(0, 60) })), ...this.meta.results];
    const added = [];
    if (!brain.mock) {
      // an empty reply (the prompt allows one) keeps the turn and no assistant message: the API takes no empty one
      const content = usable(result?.content);
      added.push(user, ...(content ? [{ role: 'assistant', content }] : []));
      this.history.push(...added);
    }
    trace({ usage: result?.usage ?? null, usd: result?.usd ?? 0 });
    await this.save(added);
    return result?.usage ? { input: result.usage.input + result.usage.cacheWrite, cached: result.usage.cacheRead, output: result.usage.output } : null;
  }

  /** Call `id` settled at its cost (`usd` null: the reservation stands as the charge). Best effort: a settlement lost
   *  leaves the reservation, charged in full later (budget.js), never the turn. */
  async settle(id, usage, usd) {
    try { await this.ports.settle({ id, usage, usd }); } catch { /* the reservation stands */ }
  }

  /** The turn as the model reads it (render.js, as the lab renders it), at most LIMITS.turnText characters: the
   *  stream's oldest lines are left out first. */
  text(t, told, typed) {
    const s = this.meta.setup, head = [], tail = [];
    head.push(`== turn ${this.meta.turns} at ${t.at}${t.why === 'minute' ? '' : ` (${WHY_WORDS[t.why]})`}`);
    if (!this.history.length) {
      head.push(`game: you play ${PEOPLE_NAME[s.people]}` + (s.level !== null ? ` against the computer (${s.level})` : '')
        + (s.map !== null ? ` on map ${s.map}` : '') + (s.size ? `, ${s.size}x${s.size} tiles` : ''));
    }
    for (const o of typed) head.push(`player${o.spoken ? ' (spoken)' : ''}: ${JSON.stringify(o.text)}`);
    if (told.length) head.push('patches: ' + told.map(patchLine).join(' | '));
    if (t.header) {
      try { tail.push(...headerLines(t.header), ...planLines(t.header.plan)); } catch { tail.push('header: unreadable this turn'); }
    }
    // the newest stream lines that fit, counted once from the end
    const fixed = [...head, ...tail].join('\n').length, all = streamLines(t.lines);
    let room = LIMITS.turnText - fixed - 40, keep = all.length;
    while (keep > 0 && room - (all[keep - 1].length + 3) >= 0) { room -= all[keep - 1].length + 3; keep--; }
    const stream = all.slice(keep).map(l => '  ' + l), left = keep;
    const lines = stream.length || left ? ['stream:' + (left ? ` (${left} earlier lines left out)` : ''), ...stream] : [];
    return [...head, ...lines, ...tail].join('\n') + '\n';
  }

  async results(m) {
    this.check(m);
    // the whole frame checked before anything changes
    if (!Number.isInteger(m.n) || !Array.isArray(m.results) || m.results.length > LIMITS.results) bad('results: n and at most 64 results');
    for (const r of m.results) if (!isObj(r) || typeof r.ok !== 'boolean' || (r.reason !== undefined && typeof r.reason !== 'string')) bad('results: {line, ok, reason?}');
    // one report a turn, for a turn the client sent and has not reported yet (a repeat, or a number never sent, changes
    // nothing)
    if (!(this.meta.open ?? []).includes(m.n)) return;
    this.meta.open = this.meta.open.filter(k => k !== m.n);
    const reasonOf = (r) => (r.reason ? scrub(r.reason.slice(0, 400)).slice(0, 200) : '');
    for (const r of m.results) {
      if (isObj(r.line) && 'say' in r.line) continue; // (said: the model knows what it said)
      this.meta.results.push(r.ok ? { label: label(r.line) } : { label: label(r.line), refused: reasonOf(r) || 'refused' });
    }
    this.meta.results.splice(0, Math.max(0, this.meta.results.length - LIMITS.results * 2));
    const last = this.meta.trace?.last;
    if (this.ports.trace && this.meta.trace) {
      // (each line by its label alone: the line itself is in the turn's row already, trace.js; the reason scrubbed and cut
      // here, redacted there)
      const traced = m.results.map(r => ({ label: label(r.line), ok: !!r.ok, ...(r.reason ? { reason: reasonOf(r) } : {}) }));
      // (the turn's row made: merged into it; the turn still running, its row not yet made: kept for it)
      if (last?.ns.includes(m.n)) {
        // (a row covering several client turns: every report so far, not only this one's, since a merge replaces the array)
        last.results = [...(last.results ?? []), ...traced].slice(0, LIMITS.results);
        this.ports.trace.results(this.meta.trace.root, last.span, last.results);
      }
      else if (this.current?.ns.includes(m.n) && this.early.size < 8) this.early.set(m.n, [...(this.early.get(m.n) ?? []), ...traced]);
    }
    await this.save([]); // (kept for the next turn, a sleep of the object between)
  }

  async end(m) {
    this.check(m);
    if (!['won', 'lost', 'left'].includes(m.result)) bad('result: won, lost or left');
    this.forget();
    this.meta = { ...this.meta, ended: true, results: [], carry: [] };
    // (game records wait for the legal OK: scrub.js gameRecord's shape, nothing stored)
    await this.ports.clear?.();
  }

  /** The state and the history entries added since the last save (with any a failed save left). */
  async save(added) {
    this.unsaved.push(...added);
    try {
      await this.ports.save?.(this.meta, this.unsaved);
      this.unsaved = [];
    } catch { /* the next save carries them */ }
  }
}

/** A line as the outbox keeps it: its words scrubbed (null if it no longer reads as JSON: the client skips it). */
function scrubbedLine(line) {
  try { return JSON.parse(scrub(JSON.stringify(line))); } catch { return null; }
}

/** A reply's content as the history keeps it (text, or a list of blocks): its text scrubbed (the model may echo the
 *  player's words), whitespace-only text blocks out (the API refuses them); null when no text is left (an empty answer). */
function usable(content) {
  if (typeof content === 'string') return scrub(content).trim() || null;
  if (!Array.isArray(content)) return null;
  const kept = content.filter(b => b.type !== 'text' || (b.text ?? '').trim()).map(b => (b.type === 'text' ? { ...b, text: scrub(b.text) } : b));
  return kept.some(b => b.type === 'text') ? kept : null;
}

const WHY_WORDS = { start: 'game start', wake: 'woken', typed: 'the player spoke', handback: 'the player handed back: you drive', minute: 'a minute on' };
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the client is told for each refusal code. */
export const MESSAGES = {
  auth: 'Sign in to use the commander.',
  limit: "You've played today's commander games. More tomorrow.",
  cap: "The commander is resting: this month's budget is spent.",
  off: 'The commander is switched off for now.',
  busy: 'The commander is playing in another tab.',
  notopen: "The commander isn't open yet.",
  terms: 'The commander terms changed: accept them again to go on.',
  maxtime: "The commander's time for this game is up. Your plan carries on.",
  abandoned: 'The commander stopped: nothing came from this game for a while.',
};
/** Close codes past 4000: the refusals (4001-4099, final for the client) and `abandoned` (4100: the client may come
 *  back and resume). */
export const CLOSE = { auth: 1, limit: 2, cap: 3, off: 4, busy: 5, proto: 6, notopen: 7, terms: 8, maxtime: 9, abandoned: 100 };
