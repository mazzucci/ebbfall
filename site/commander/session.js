// One commander game's turn loop, shared by the game's Durable Object (do.js) and the Node server
// (tools/commander-server.mjs): the client's messages in (hello, turn, results, end; ARCHITECTURE.md "Commander", the
// relay protocol), the brain's lines out (the model's, or the mock's while no model key is set), one turn in flight.
// Pure: the socket, storage, the player's and the budget's objects and the brain are ports.
//
// Queueing: a turn arriving while one runs waits; when the running one ends, everything that waited goes as ONE turn:
// its stream lines in the order they came (each turn's lines are what is new since the last), the latest header, and
// every typed order in order (typed orders are never dropped; the latest minute or wake simply wins). Its reply's lines
// carry the latest turn number, and a `done` goes for every turn it covered, the usage on the last.
import { mockOrder, mockTurn } from './mock.js';
import { headerLines, patchLine, planLines, streamLines } from './render.js';
import { ModelError, costUsd } from './model.js';

export const PROTO = 1;
export const WHY = ['start', 'wake', 'minute', 'typed', 'handback'];
/** Limits on what a client sends, per message and per game. */
export const LIMITS = { lines: 400, lineChars: 1000, typed: 500, header: 64 * 1024, results: 64, turns: 200, message: 128 * 1024 };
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
  if (typeof line.op === 'string') return line.op + (line.id !== undefined ? ` #${line.id}` : '');
  return line.id !== undefined ? `#${line.id}` : 'line';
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
   * `send(msg)`: a message to the client. `close(code, reason)`: close its socket. `ports`: `hello(setup)` ->
   * `{ok, today?, code?}` (counts the game for the player, checks the kill switch and, for a model, the cap); `allow()`
   * -> `{ok, code?}` before each model call; `spent({usage, usd})` after one; `brain` (mockBrain, or model.js
   * modelBrain); `save(meta, added)` (optional) after each turn: the session's state and the history entries added;
   * `clear()` (optional) once the game ended. `state`: a session restored from storage (`meta`, `history`).
   */
  constructor({ send, close = () => {}, ports, state = null }) {
    this.send = send;
    this.close = close;
    this.ports = ports;
    this.meta = state?.meta ?? null; // {setup, turns, results, ended}
    this.history = state?.history ?? [];
    this.running = null; // the turn loop while it runs
    this.waiting = null; // the turn that waits: {ns, lines, header, at, why, typed}
    this.chain = Promise.resolve();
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
    if (e instanceof Proto) this.send({ t: 'error', code: 'proto', message: e.message });
    else this.send({ t: 'error', code: 'model', message: 'The commander hit a snag.' });
  }

  async handle(msg) {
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
    const setup = { game: m.game, people, build: short(m.build, 64) ? m.build : '', level: short(m.level, 32) || Number.isInteger(m.level) ? m.level : null,
      map: short(m.map, 64) || Number.isInteger(m.map) ? m.map : null, size: Number.isInteger(m.size) && m.size > 0 && m.size <= 1024 ? m.size : null };
    const r = await this.ports.hello(setup);
    if (!r.ok) {
      this.send({ t: 'error', code: r.code, message: r.message ?? MESSAGES[r.code] ?? 'Not now.' });
      this.close(4000 + (CLOSE[r.code] ?? 0), r.code);
      return;
    }
    // the same game again (a reconnect) carries on with its history; another one starts afresh
    if (this.meta?.setup.game !== setup.game || this.meta?.ended) {
      this.meta = { setup, turns: 0, results: [], ended: false };
      this.history = [];
      await this.ports.clear?.();
      await this.save([]);
    }
    this.send({ t: 'ready', mock: !!this.ports.brain.mock, today: r.today });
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
    const typed = typeof m.typed === 'string' && m.typed.trim() ? [m.typed.trim()] : [];
    const w = this.waiting;
    if (w) {
      // waiting already: one turn, everything in order, the latest header
      w.ns.push(m.n);
      w.lines = [...w.lines, ...m.lines].slice(-LIMITS.lines * 2);
      if (m.header) w.header = m.header;
      w.at = m.at;
      w.typed.push(...typed);
      w.why = w.typed.length ? 'typed' : m.why;
      if (w.typed.length > 8) w.typed.splice(0, w.typed.length - 8);
    } else {
      this.waiting = { ns: [m.n], lines: m.lines, header: m.header ?? null, at: m.at, why: m.why, typed };
    }
    if (!this.running) this.running = this.run(); // (not awaited: the next message is read while a turn runs)
  }

  async run() {
    try {
      while (this.waiting) {
        const t = this.waiting;
        this.waiting = null;
        await this.answer(t).catch(e => this.fail(e));
      }
    } finally {
      this.running = null;
    }
  }

  /** Until the messages read so far are handled and every turn is answered. */
  async idle() {
    await this.chain;
    while (this.running) await this.running;
  }

  async answer(t) {
    const n = t.ns.at(-1);
    const done = (usage) => t.ns.forEach((k, i) => this.send(i === t.ns.length - 1 && usage ? { t: 'done', n: k, usage } : { t: 'done', n: k }));
    const brain = this.ports.brain;
    if (this.meta.turns >= LIMITS.turns) {
      this.send({ t: 'error', code: 'limit', message: 'This game has had all its commander turns.' });
      return done();
    }
    if (!brain.mock) {
      const ok = await this.ports.allow();
      if (!ok.ok) {
        this.send({ t: 'error', code: ok.code, message: MESSAGES[ok.code] });
        return done();
      }
    }
    this.meta.turns++;
    // the patch reports so far go with this turn; those arriving while it runs, with the next
    const told = this.meta.results;
    this.meta.results = [];
    const text = this.text(t, told);
    const user = { role: 'user', content: text };
    const view = { turn: this.meta.turns, tick: t.header?.tick ?? ticksOf(t.at), header: t.header, status: t.header?.plan,
      people: this.meta.setup.people, size: t.header?.map?.w ?? this.meta.setup.size };
    const bad = [];
    let result = null;
    try {
      for await (const out of brain.turn({ messages: [...this.history, user], view, typed: t.typed })) {
        if (out.line) this.send({ t: 'line', n, line: out.line });
        else if (out.bad !== undefined) bad.push(out.bad);
        else if (out.done) result = out.done;
      }
    } catch (e) {
      // what the failed call used is spent all the same
      if (e.usage) await this.spend(e.usage, e.served);
      this.send({ t: 'error', code: 'model', message: e instanceof ModelError ? capital(e.message) + '.' : 'The commander did not answer.' });
      this.meta.results = [...told, ...this.meta.results]; // (unread: told next turn)
      await this.save([]);
      return done();
    }
    // the model's lines that were not JSON: told back to it next turn, after the client's results
    this.meta.results = [...bad.map(b => ({ label: 'line', error: 'not one JSON object: ' + b.slice(0, 60) })), ...this.meta.results];
    const added = [];
    if (!brain.mock && result?.content) {
      added.push(user, { role: 'assistant', content: result.content });
      this.history.push(...added);
    }
    if (result?.usage) await this.ports.spent({ usage: result.usage, usd: result.usd });
    await this.save(added);
    done(result?.usage ? { input: result.usage.input + result.usage.cacheWrite, cached: result.usage.cacheRead, output: result.usage.output } : null);
  }

  async spend(usage, served) {
    try { await this.ports.spent({ usage, usd: costUsd(served, usage) }); } catch { /* counted best effort */ }
  }

  /** The turn as the model reads it (render.js, as the lab renders it). */
  text(t, told) {
    const s = this.meta.setup, out = [];
    out.push(`== turn ${this.meta.turns} at ${t.at}${t.why === 'minute' ? '' : ` (${WHY_WORDS[t.why]})`}`);
    if (this.meta.turns === 1) {
      out.push(`game: you play ${PEOPLE_NAME[s.people]}` + (s.level !== null ? ` against the computer (${s.level})` : '')
        + (s.map !== null ? ` on map ${s.map}` : '') + (s.size ? `, ${s.size}x${s.size} tiles` : ''));
    }
    for (const o of t.typed) out.push(`player: ${JSON.stringify(o)}`);
    if (told.length) out.push('patches: ' + told.map(patchLine).join(' | '));
    const stream = streamLines(t.lines);
    if (stream.length) out.push('stream:', ...stream.map(l => '  ' + l));
    if (t.header) {
      try { out.push(...headerLines(t.header), ...planLines(t.header.plan)); } catch { out.push('header: unreadable this turn'); }
    }
    return out.join('\n') + '\n';
  }

  async results(m) {
    this.check(m);
    if (!Number.isInteger(m.n) || !Array.isArray(m.results) || m.results.length > LIMITS.results) bad('results: n and at most 64 results');
    for (const r of m.results) {
      if (!isObj(r) || typeof r.ok !== 'boolean') bad('results: {line, ok, reason?}');
      const reason = typeof r.reason === 'string' ? r.reason.slice(0, 200) : '';
      if (isObj(r.line) && 'say' in r.line) continue; // (said: the model knows what it said)
      this.meta.results.push(r.ok ? { label: label(r.line) } : { label: label(r.line), refused: reason || 'refused' });
    }
    this.meta.results.splice(0, Math.max(0, this.meta.results.length - LIMITS.results * 2));
  }

  async end(m) {
    this.check(m);
    if (!['won', 'lost', 'left'].includes(m.result)) bad('result: won, lost or left');
    this.meta.ended = true;
    this.history = [];
    // (game records wait for the legal OK: scrub.js gameRecord's shape, nothing stored)
    await this.ports.clear?.();
  }

  async save(added) { await this.ports.save?.(this.meta, added); }
}

const WHY_WORDS = { start: 'game start', wake: 'woken', typed: 'the player spoke', handback: 'your turn: Claude drives', minute: 'a minute on' };
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the client is told for each refusal code. */
export const MESSAGES = {
  auth: 'Sign in to use the commander.',
  limit: "You've played today's commander games. More tomorrow.",
  cap: "The commander is resting: this month's budget is spent.",
  off: 'The commander is switched off for now.',
  busy: 'The commander is playing in another tab.',
};
/** Close codes past 4000 for refusals at hello. */
const CLOSE = { auth: 1, limit: 2, cap: 3, off: 4, busy: 5, proto: 6 };
