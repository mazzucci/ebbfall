// The voice commander's real-time runner, voice layer over a text brain: a lab game (claude/commander-lab/game.mjs)
// stepped at 30 ticks a second; a VoiceSession with the voice tools (stop, cancel_last, dispatch_order) that only
// routes; a brain (brain.js: the text commander; MockBrain for key-free runs) that makes every plan edit through the
// gate (gate.js: epoch, idempotency, plan version); the speech policy (policy.js) deciding what is said. Every event is
// logged with its wall time for the measures: the lab's play measures and the voice bake-off's.
//
// Who hears what: the brain gets every trimmed headline (headlines.js) with each request; the voice gets only the
// urgent ones (silently, with a text-only response) and one-line summaries of what the commander did. The brain runs
// on a player's order at once, on urgent news, and every 60 game-seconds (the lab's cadence).
import { performance } from 'node:perf_hooks';
import data from '../../src/engine/pkg/data.js';
import { LabGame, LEAD, newFile, clock } from '../commander-lab/game.mjs';
import { mockOrder, mockTurn } from '../commander-lab/mock.mjs';
import { measures } from '../commander-lab/measures.mjs';
import { opponentLine } from '../commander-lab/opponents.mjs';
import { usageCost } from '../../src/client/commander/voice/server.js';
import { createVoiceSession, createTrimmer, HeadlinePump, readVoiceCall, CommandGate,
  MockBrain, SpeechPolicy, warningOf } from '../../src/client/commander/voice/index.js';
import { isEcho, ackFor, spoken } from '../../src/client/commander/voice/policy.js';
export { ackFor };
import { directLines, DIRECT_MAX } from '../../src/client/commander/voice/direct.js';
import { wideLines } from '../../src/client/commander/voice/wide.js';
import { voiceConfig } from '../../src/client/commander/voice/voice-tools.js';
import { heard as plain } from '../../src/client/commander/voice/mock.js';
import { loadEngine } from '../bots/game.mjs';
import { details } from '../../src/client/commander/voice/details.js';
import { vocabulary } from '../../src/client/commander/adapter.js';

/** Both peoples' unit names: {me, them, mine, theirs} (the voice's instructions and its orders' checks). */
export function sidesOf(me, them) {
  const names = (people) => {
    const fac = data.factions[vocabulary(data, people).key];
    const bl = [...new Set([...fac.buildBasic, ...fac.buildAdvanced])];
    return [...new Set(bl.flatMap(b => data.buildings[b].trains ?? []))].map(k => data.units[k].name);
  };
  return { me, them, mine: names(me), theirs: names(them) };
}
import { redact } from '../commander-lab/keys.mjs';

export const TICK_MS = 1000 / 30;
const WAKE_TICKS = 60 * 30;
/** Cost assumptions where the provider reports no usage (the mock): audio tokens a second in and out (OpenAI does not
 *  publish them for the realtime models: these follow the earlier realtime models' bills), and per-1M prices of
 *  gpt-realtime-2.1-mini (developers.openai.com/api/docs/pricing, Dec 15, 2026). */
export const COST = { audioInPerSec: 10, audioOutPerSec: 20, textPerChar: 0.25, audioIn: 10, audioCached: 0.30, audioOut: 20,
  textIn: 0.60, textCached: 0.06, textOut: 2.40, instructionsTokens: 600 };

class VoiceGame extends LabGame {
  constructor(file) {
    super(file);
    this.first = new Map();
    this.onEvent = null;
  }

  scan() {
    for (const e of JSON.parse(this.g.drainEvents())) {
      if (e.t !== 'commander') continue;
      const at = e.at - LEAD;
      this.actions.push([at, this.types.get(e.item) ?? e.kind]);
      if (!this.first.has(e.item)) this.first.set(e.item, at);
      this.onEvent?.(e, at);
    }
  }

  fresh() {
    this.header = JSON.parse(this.g.commanderHeader());
    return this.header;
  }
}

/** One utterance's latency by stage (ms): capture (end of speech as streamed -> the provider's speech_stopped), vad
 *  (-> the voice's tool call), brain (the dispatch -> its plan lines: one response, so the first line is the last),
 *  accept (the lines -> the game accepting them), announce (accepted -> the first announced action) and voiceOut (the
 *  tool call -> the first audio heard). null where the stage did not happen. */
export function stageMs(u) {
  const d = (a, b) => a === null || b === null || a === undefined || b === undefined ? null : Math.round(b - a);
  return { capture: d(u.end, u.stoppedAt), vad: d(u.stoppedAt, u.toolAt), brain: d(u.brainAt, u.linesAt),
    accept: d(u.linesAt, u.acceptedAt), announce: d(u.acceptedAt, u.announcedAt), voiceOut: d(u.toolAt, u.audioAt) };
}

const pct = (xs, q) => xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))]) : null;
const stat = (xs) => ({ n: xs.length, median: pct(xs, 0.5), p90: pct(xs, 0.9), p95: pct(xs, 0.95),
  max: xs.length ? Math.round(Math.max(...xs)) : null });

/** When the player's transcript arrived (ms): its first delta and `completed`, from the end of speech, and against the
 *  voice's first tool call and its response's start (negative: the transcript came first). */
function transcriptTiming(us) {
  const st = (xs) => { xs = xs.filter(x => x !== null); return { n: xs.length, median: pct(xs, 0.5), p95: pct(xs, 0.95) }; };
  const d = (a, b) => a === null || b === null ? null : b - a;
  return {
    deltaFromEnd: st(us.map(u => d(u.end, u.trDeltaAt))), completedFromEnd: st(us.map(u => d(u.end, u.trDoneAt))),
    deltaVsTool: st(us.map(u => d(u.toolAt, u.trDeltaAt))), completedVsTool: st(us.map(u => d(u.toolAt, u.trDoneAt))),
    completedVsResponse: st(us.map(u => d(u.respAt, u.trDoneAt))),
    completedBeforeTool: us.filter(u => u.trDoneAt !== null && u.toolAt !== null && u.trDoneAt < u.toolAt).length,
    withBoth: us.filter(u => u.trDoneAt !== null && u.toolAt !== null).length,
  };
}

/** The four kinds the voice may do itself (stop, hold, train N <unit>, your turn), told by the player's words, so the
 *  arms of the speed test compare the same orders. */
export function fourKinds(text) {
  const t = plain(text ?? '').toLowerCase();
  if (/\b(and|then|but)\b/.test(t)) return false;
  return /^(stop|halt)\b/.test(t) || /^hold\b/.test(t) || /^(your turn|carry on|go ahead|resume)\b/.test(t)
    || /^(train|make) (\d+|one|two|three|four|five|six|seven|eight|nine|ten) [a-z ]+$/.test(t);
}

/** An order's type, by the player's words (the second speed test's tables are per type). */
export function orderType(text) {
  const t = plain(text ?? '').toLowerCase();
  if (/^(how|where|what|when)\b/.test(t)) return 'question';
  if (/^(stop|halt|hold on|wait)\b/.test(t)) return 'stop';
  if (/^hold\b/.test(t)) return 'hold';
  if (/^(your turn|carry on|go ahead|resume)\b/.test(t)) return 'your_turn';
  if (/^(train|make) (\d+|one|two|three|four|five|six|seven|eight|nine|ten) /.test(t)) return 'train';
  if (/^(keep (making|training)|(build|make|train) more)\b/.test(t)) return 'produce';
  if (/^(build|put up|construct)\b/.test(t)) return 'build';
  if (/^attack\b/.test(t)) return 'attack';
  if (/^(burn|raze)\b/.test(t)) return 'raze';
  if (/^scout\b/.test(t)) return 'scout';
  if (/^defend\b/.test(t)) return 'defend';
  if (/^(move|pull back|go)\b/.test(t)) return 'move';
  return 'other';
}

/** End of speech to accepted, to the tool call and to the first audio, for a set of utterances. */
function kindStats(us) {
  const since = (k) => us.filter(u => u[k] !== null).map(u => u[k] - u.end);
  return { n: us.length, accepted: stat(since('acceptedAt')), tool: stat(since('toolAt')), audio: stat(since('audioAt')), stages: stagesOf(us) };
}

/** Median and p95 of each stage over the utterances. */
function stagesOf(us) {
  const all = us.map(stageMs), out = {};
  for (const k of ['capture', 'vad', 'brain', 'accept', 'announce', 'voiceOut']) {
    const xs = all.map(s => s[k]).filter(x => x !== null);
    out[k] = { n: xs.length, median: pct(xs, 0.5), p95: pct(xs, 0.95) };
  }
  return out;
}

export class VoiceRun {
  /**
   * @param {object} o
   * @param {number} o.seed  @param {string} [o.vs]  @param {string} [o.people]  @param {number} [o.map]
   * @param {string} o.provider mock|openai-realtime|gemini-live  @param {object} [o.providerOpts]
   * @param {object} [o.brain] a brain (brain.js); default MockBrain with `brainMs` of thinking
   * @param {number} [o.brainMs] the mock brain's latency (800 ms: a fast text model's first answer)
   * @param {number} [o.speed] 1 real time; 0 stepped by hand (tests)
   * @param {Function} [o.speak] the mock voice's TTS  @param {number} [o.capTicks]
   * @param {Function} [o.onLog] @param {Function} [o.onTick] @param {Function} [o.onAudio] @param {Function} [o.onEnd]
   */
  constructor(o) {
    this.o = { vs: 'easy', people: 'kingdom', speed: 1, capTicks: 30 * 60 * 30, brainMs: 800, direct: true, ...o };
    this.events = [];
    this.utterances = new Map();
    this.lastUtterance = null;
    this.rows = [];
    this.pending = { lines: [], patches: [], acted: 0 };
    this.tickWall = [];
    this.turn = 0;
    this.speaking = false;
    this.orders = [];
    this.news = [];
    this.inFlight = null;
    this.brainSeq = 0;
    this.orderSeq = 0;
    this.lastWake = 0;
    this.voiceTurn = null;
    this.calls = { stop: 0, cancel_last: 0, dispatch_order: 0, invalid: 0 };
    this.usage = [];
    this.applied = new Map();
    this.stopsAt = [];
    this.audioIn = 0;
    this.audioOut = 0;
    this.sayQueue = [];
    this.reportedCosts = [];
    this.voiceOrders = [];
    this.directId = 60000;
    this.refusals = [];
    this.partials = new Map();
    this.fastStops = { fired: 0, false: 0 };
    this.spokenLines = [];
  }

  voiceModel() { return this.o.provider === 'openai-realtime' ? (this.o.model ?? 'gpt-realtime-2.1-mini') : this.o.provider; }

  /** Realtime responses that never reported usage (cut off, the socket gone): each charged the average reported cost
   *  so far ($0.004 before any), never assumed free. */
  chargeUnreported() {
    const st = this.session?.stats;
    if (!st || !this.o.spend || this.charged) return;
    this.charged = true;
    const missing = st.created - st.reported;
    if (missing <= 0) return;
    const avg = this.reportedCosts.length ? this.reportedCosts.reduce((a, b) => a + b, 0) / this.reportedCosts.length : 0.004;
    this.o.spend.add(missing * avg, { model: this.voiceModel(), estimated: true });
    this.log('estimated', { responses: missing, usd: missing * avg });
  }

  now() { return performance.now() - this.t0; }

  log(type, e = {}) {
    // (error text may carry what a provider echoed back: scrubbed of keys before it is kept anywhere)
    if (type === 'error' && e.message !== undefined) e = { ...e, message: redact(e.message, ...(this.o.secrets ?? [])) };
    const ev = { t: Math.round(this.now() * 10) / 10, tick: this.lab?.tick ?? 0, type, ...e };
    this.events.push(ev);
    this.o.onLog?.(ev);
    return ev;
  }

  async start() {
    const o = this.o;
    this.t0 = performance.now();
    this.epoch0 = Date.now();
    this.file = newFile({ seed: o.seed, map: o.map, people: o.people, vs: o.vs });
    this.lab = new VoiceGame(this.file);
    this.lab.onEvent = (e, at) => this.log('commander', { item: e.item, kind: e.kind, key: e.key, announced: at, at: e.at, x: e.x, y: e.y });
    const tr = o.trace;
    if (tr) this.root = tr.game({ input: { seed: o.seed, vs: o.vs, people: o.people, map: this.file.settings.mapName },
      metadata: { provider: o.provider, voiceModel: o.provider === 'openai-realtime' ? (o.model ?? 'gpt-realtime-2.1-mini') : o.provider,
        brain: o.brainName ?? 'mock', vad: o.providerOpts?.vad ?? 'semantic', live: !!o.spend } });
    this.lab.fresh();
    this.tickWall[0] = 0;
    // the two sides, for the voice's instructions and its own orders' checks (with --aware)
    this.sides = sidesOf(this.file.setup.factions[0], this.file.setup.factions[1]);
    this.gate = new CommandGate({ ctx: () => { this.lab.fresh(); return this.lab.ctx(); }, apply: (w) => this.lab.apply(w, this.turn) });
    this.brain = o.brain ?? new MockBrain({ order: mockOrder, turn: mockTurn, people: this.file.settings.people,
      size: this.file.settings.size, latencyMs: o.brainMs });
    if (o.wrapBrain) this.brain = o.wrapBrain(this.brain, this);
    this.policy = new SpeechPolicy({ duck: (on) => this.log('duck', { on }) });
    const names = new Set(Object.values(data.buildings).map(b => b.name));
    this.trim = createTrimmer({ buildingNames: names });
    // the voice hears only urgent news, and never over speech (a response under way can't take another)
    this.voicePump = new HeadlinePump({ gapMs: 0, pulse: null, trim: (t) => t,
      // (a cause already waiting, a warning or the player's words, keeps its turn: news asks for text only)
      // (silent by default: the brain acts on news, and a text-only response competed with the player's turn in live
      // games; newsResponse: true asks for one, as the research page had it)
      send: (text) => {
        const respond = !!this.o.newsResponse;
        if (respond) this.cause ??= 'news';
        this.session.sendContext(text, { respond });
        this.log('voiceContext', { text, respond });
      } });
    if (o.spend?.over) throw Error(`runaway guard: $${o.spend.everything} of $${o.spend.guard} spent on the commander`);
    const opts = o.provider === 'mock' ? { speak: o.speak ?? null, direct: !!o.direct, wide: !!o.wide, ...o.providerOpts } : { ...o.providerOpts };
    this.session = createVoiceSession(o.provider, opts);
    this.wire();
    this.log('connect', { provider: o.provider });
    // (a connect lost to the network is tried again, twice, 2 s apart; a refusal (quota, policy) is not)
    for (let attempt = 1; ; attempt++) {
      try {
        await this.session.connect({ ...voiceConfig({ direct: o.direct, wide: o.wide, answers: !!o.aware, sides: o.aware ? this.sides : null }),
          voice: o.voice, model: o.model });
        break;
      } catch (e) {
        if (attempt >= 3 || /1008|1013|quota|refused/.test(e.message)) throw e;
        this.log('connectRetry', { attempt, message: String(e.message).slice(0, 80) });
        await new Promise(r => setTimeout(r, 2000));
      }
    }
    this.log('open');
    this.t0 = performance.now();
    this.epoch0 = Date.now();
    const h = this.lab.header, s = this.file.settings;
    const me = h.landmarks.find(l => l.name === 'your main base'), foe = h.starts.find(x => x.who === 'enemy');
    this.session.sendContext(`Game 0:00. You are the voice of the ${h.people}'s commander against the computer at ${s.vs}.`);
    this.news.push(`Game 0:00. You command the ${h.people} on ${s.mapName} (${h.map.w}x${h.map.h} tiles) against the computer at ${s.vs}, `
      + `the ${foe.people}. Opponent: ${opponentLine(s, this.file.setup.factions[1])} Your main base is at ${me.tx},${me.ty}; `
      + `theirs at ${foe.tx},${foe.ty}. Plan your opening.`);
    this.think('opening');
    if (o.speed > 0) this.loop();
  }

  status() { return JSON.parse(this.lab.g.planStatus()); }

  wire() {
    const s = this.session;
    s.on('speechStart', () => this.heardStart());
    // when the transcript of the player's words arrives (an instant-command fast path would wait for it)
    s.on('inputTranscript', (e) => {
      const u = this.answering();
      if (!u) return;
      if (e.stage === 'delta' && u.trDeltaAt === null) u.trDeltaAt = this.now();
      if (e.stage === 'completed' && u.trDoneAt === null) u.trDoneAt = this.now();
      if (this.o.fastStop) this.fastStop(u, e);
    });
    s.on('speechEnd', () => this.heardEnd());
    s.on('audio', (e) => {
      this.audioOut += e.pcm.length / e.rate;
      const u = this.answering();
      // (the first words heard after the player's: the voice's own, or the policy's acknowledgment of the order)
      if (u && u.audioAt === null && ['utterance', 'policy', 'answer'].includes(this.voiceTurn?.cause)) u.audioAt = this.now();
      if (u?.question && this.voiceTurn?.cause === 'answer' && u.question.audioAt === null) u.question.audioAt = this.now();
      if (this.voiceTurn) this.voiceTurn.audio = true;
      this.o.onAudio?.(e);
    });
    s.on('transcript', (e) => {
      if (e.role === 'model') {
        const u = this.answering();
        if (u && u.wordAt === null && ['utterance', 'policy'].includes(this.voiceTurn?.cause)) u.wordAt = this.now();
        if (this.voiceTurn) { this.voiceTurn.words = true; this.voiceTurn.text = e.full ?? (this.voiceTurn.text + e.text); }
        const qu = this.answering();
        if (qu?.question && this.voiceTurn?.cause === 'answer') qu.question.text = this.voiceTurn.text;
        this.spokenLines.push({ text: this.voiceTurn?.text ?? e.text, at: this.now() });
      } else {
        this.lastHeard = e.text;
        this.lastHeardAt = this.now();
        const u = this.answering();
        if (u && u.heardText === undefined && this.lastHeardAt >= u.end - 500) u.heardText = e.text;
      }
      this.log('transcript', e);
    });
    s.on('turnStart', () => {
      if (this.cause === 'utterance' && this.lastUtterance && this.lastUtterance.respAt === null) this.lastUtterance.respAt = this.now();
      this.voiceTurn = { cause: this.cause ?? 'none', at: this.now(), audio: false, words: false, orders: [], after: [], text: '', tools: [],
        heard: this.cause === 'utterance' ? this.lastHeard ?? this.lastUtterance?.text : null, utterance: this.cause === 'utterance' ? this.lastUtterance?.id : null };
      this.cause = null;
      this.policy.talking({ model: true });
      this.log('turnStart', { cause: this.voiceTurn.cause });
    });
    s.on('turnEnd', (e) => {
      const t = this.voiceTurn;
      if (t) {
        // (a line the app asked for whose request waited behind another response starts with no cause: its words say whose)
        if (t.cause === 'none' && t.text && this.spokenLines.some(s => s.at < t.at && isEcho(t.text, [s], this.now()))) t.cause = 'policy';
        // the words said with a dispatch are its acknowledgment (one per order batch)
        if (t.words) for (const o of t.orderObjs ?? []) o.acked = true;
        // the voice routed without a word (it mostly does): the app says the acknowledgment now, the batch's one
        else if (t.cause === 'utterance' && !e.interrupted && t.tools.length) {
          const kind = t.tools.find(x => !x.error)?.name;
          const words = kind === 'stop' ? 'Stopping.' : kind === 'cancel_last' ? 'Cancelled.'
            : kind === 'dispatch_order' ? ackFor(t.tools.find(x => x.name === 'dispatch_order')?.args?.order)
            : t.direct?.[0] ?? null;
          for (const o of t.orderObjs ?? []) o.acked = true;
          if (words) this.sayAfterTurn = { text: words, why: 'ack' };
        }
        for (const fn of t.after) fn();
        this.log('turnEnd', { ...e, cause: t.cause, audio: t.audio });
        this.traceTurn(t, e);
      } else this.log('turnEnd', e);
      this.voiceTurn = null;
      this.policy.talking({ model: false });
      this.o.onTurnEnd?.(e);
      if (this.sayAfterTurn) { const s = this.sayAfterTurn; this.sayAfterTurn = null; this.say(s.text, s.why); }
    });
    s.on('toolCall', (e) => this.voiceTool(e));
    s.on('usage', (e) => {
      this.usage.push(e);
      if (this.voiceTurn && !e.transcription) this.voiceTurn.usage = e;
      this.log('usage', e);
      // live runs: every response priced into the ledger; the cap stops the run at once
      if (!e.transcription) this.reportedCosts.push(usageCost(e, this.o.model));
      if (this.o.spend && this.o.spend.add(usageCost(e, this.o.model), { model: this.voiceModel() }) && !this.capped) this.capOut();
    });
    s.on('error', (e) => this.log('error', e));
    s.on('close', (e) => this.log('close', e));
    s.on('open', (e) => {
      if (!e.resumed) return;
      // a new session after a drop: the voice gets a short summary (the plan and the game live in the sim, untouched)
      const h = this.lab.fresh(), st = this.status();
      const text = `Game ${clock(this.lab.tick)}. The connection dropped and is back. You are the voice of the ${h.people}'s commander; `
        + `the plan has ${st.items?.length ?? 0} items${st.paused ? ' and is paused' : ''}.`;
      this.session.sendContext(text);
      this.log('resumed', { text });
    });
  }

  /** The player began talking (the provider's voice detection, or push-to-talk): older work is superseded. */
  heardStart() {
    if (this.hearing) return;
    this.hearing = true;
    this.gate.bump('speech');
    this.heardStartAt = this.now();
    this.policy.talking({ player: true });
    if (this.inFlight) { this.inFlight.ctrl.abort(); this.log('brainAbort', { key: this.inFlight.key, why: 'speech' }); this.inFlight = null; }
    this.log('heardStart', { epoch: this.gate.epoch });
  }

  /** The player stopped: the app asks the voice to answer (turn detection never answers by itself). */
  heardEnd() {
    if (!this.hearing) return;
    this.hearing = false;
    this.heardEndAt = this.now();
    const lu = this.lastUtterance;
    if (lu && lu.stoppedAt === null && this.now() - lu.end < 10000) lu.stoppedAt = this.now();
    this.policy.talking({ player: false });
    // the player's words first: a response still running (news, a warning) is cut off, and this one follows it
    if (this.session.busy || this.session.responding) { this.log('preempt', {}); this.session.interrupt(); }
    this.cause = 'utterance';
    // (the epoch the answer belongs to: a direct order from it is superseded if the player speaks again first)
    this.respondEpoch = this.gate.epoch;
    this.session.respond({ audio: true });
    this.log('respond', { epoch: this.gate.epoch });
    // a cough: no dispatch follows, so orders still waiting go to the brain again shortly
    this.coughTimer = setTimeout(() => { if (this.orders.length && !this.inFlight && !this.hearing && !this.stopped) this.think('resume'); }, 1500);
  }

  answering() {
    const u = this.lastUtterance;
    return u && this.now() - u.end <= 30000 ? u : null;
  }

  /** A voice tool call: stop and cancel at once through the gate; an order to the brain. */
  voiceTool({ id, name, args }) {
    const u = this.answering();
    if (name === 'details' && this.o.aware) return this.answer({ id, name, args, u });
    let c = readVoiceCall({ name, args });
    // (a direct train of more than DIRECT_MAX goes to the brain, as the player's words)
    if (c.kind === 'train' && c.n > DIRECT_MAX) c = { kind: 'dispatch', order: this.currentHeard() ?? `Train ${c.n} ${c.unit}`, urgency: 'normal' };
    // the commander's own words (or the announcer's) heard back through the speakers: not the player
    const heard = this.currentHeard();
    if (!c.error && (isEcho(heard, this.spokenLines, this.now()) || (c.kind === 'dispatch' && isEcho(c.order, this.spokenLines, this.now())))) {
      this.calls.echo = (this.calls.echo ?? 0) + 1;
      this.log('voiceTool', { id, name, args, echo: true, heard });
      this.session.sendToolResult(id, name, { status: 'ignored', why: 'that was the game speaking, not the player' });
      return;
    }
    if (u && u.toolAt === null) { u.toolAt = this.now(); u.firstTool = c.error ? 'invalid' : c.kind; }
    this.voiceTurn?.tools.push({ name, args, error: c.error ?? null });
    if (c.error) {
      this.calls.invalid++;
      this.log('voiceTool', { id, name, args, error: c.error });
      this.session.sendToolResult(id, name, { error: c.error });
      return;
    }
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    let result;
    if (['train', 'hold', 'your_turn', 'build', 'produce', 'attack', 'move', 'defend', 'raze', 'scout'].includes(c.kind)) {
      result = this.direct(c, { id, name, args, u });
    } else if (c.kind === 'stop' && u?.fastStop) {
      result = { status: 'ok', results: ['already stopped'] };
      if (this.voiceTurn) (this.voiceTurn.direct ??= []).push('Stopping.');
    } else if (c.kind === 'stop' || c.kind === 'cancel_last') {
      if (this.inFlight) { this.inFlight.ctrl.abort(); this.log('brainAbort', { key: this.inFlight.key, why: c.kind }); this.inFlight = null; }
      this.orders = [];
      this.stopsAt.push({ at: this.now(), epoch: this.gate.epoch + 1, kind: c.kind });
      result = c.kind === 'stop' ? this.gate.stop(this.now()) : this.gate.cancelLast(this.now());
      if (u && u.acceptedAt === null && result.status === 'ok') u.acceptedAt = this.now();
    } else {
      const order = { id: `o${++this.orderSeq}`, text: c.order, urgency: c.urgency, utterance: u?.id ?? null, at: this.now(), acked: false };
      this.orders.push(order);
      if (this.voiceTurn) { this.voiceTurn.orders.push(order.id); (this.voiceTurn.orderObjs ??= []).push(order); order.turn = this.voiceTurn; }
      this.think('order');
      result = { status: 'dispatched' };
    }
    this.log('voiceTool', { id, name, args, result });
    this.session.sendToolResult(id, name, result);
  }

  /** The fast stop: "stop" acted on from the first partial transcript of the current speech, before the voice's own
   *  tool call (about 0.4 s sooner). Only "stop"/"halt" at the start, never the commander's own words; a stop the
   *  completed transcript does not bear out is a false trigger: counted, and undone with a resume. ("Hold" stays on
   *  the normal path: a partial "hold" may yet be "hold on".) */
  fastStop(u, e) {
    if (u.end < (this.heardStartAt ?? 0) - 100) return; // (an earlier utterance's transcript)
    const key = u.id;
    const text = (this.partials.get(key) ?? '') + (e.stage === 'delta' ? e.text : '');
    this.partials.set(key, e.stage === 'completed' ? e.text : text);
    const says = (t) => /^\s*(stop|halt)\b/i.test(t ?? '');
    if (e.stage === 'delta' && !u.fastStop && says(text) && !isEcho(text, this.spokenLines, this.now())) {
      u.fastStop = this.now();
      this.fastStops.fired++;
      if (this.inFlight) { this.inFlight.ctrl.abort(); this.inFlight = null; }
      this.orders = [];
      this.stopsAt.push({ at: this.now(), epoch: this.gate.epoch + 1, kind: 'stop' });
      const r = this.gate.stop(this.now());
      if (u.acceptedAt === null && r.status === 'ok') u.acceptedAt = this.now();
      if (u.linesAt === null) { u.brainAt = this.now(); u.linesAt = this.now(); }
      this.log('fastStop', { utterance: key, partial: text });
    }
    if (e.stage === 'completed' && u.fastStop && !u.fastStopChecked) {
      u.fastStopChecked = true;
      if (!says(e.text)) {
        this.fastStops.false++;
        const r = this.gate.editQueue({ lines: ['{"op":"resume"}'], epoch: this.gate.epoch, key: `unstop-${key}`, at: this.now() });
        this.log('fastStopFalse', { utterance: key, partial: text, final: e.text, undone: r.status });
      }
    }
  }

  /** The transcript of the speech being answered, if it has come: never the one before. */
  currentHeard() {
    return (this.lastHeardAt ?? -1) >= (this.heardStartAt ?? 0) ? this.lastHeard : null;
  }

  /** A tile [tx, ty] per own unit id, from the game now (for a hold where the army stands). */
  unitTiles() {
    const { schema } = loadEngine();
    const U = Object.fromEntries(schema.unit.map((k, i) => [k, i])), S = schema.unit.length, a = this.lab.g.units(), m = new Map();
    for (let i = 0; i < a.length; i += S) m.set(a[i + U.id], [Math.floor(a[i + U.x] / 32), Math.floor(a[i + U.y] / 32)]);
    return m;
  }

  /** The voice's own order (arm (b)): plan lines through the gate, logged with the words that led to it, shown to the
   *  brain on its next call. */
  direct(c, { id, name, args, u }) {
    const heard = this.currentHeard();
    const wideKind = !['train', 'hold', 'your_turn'].includes(c.kind);
    if (!this.o.direct || (wideKind && !this.o.wide)) return { status: 'refused', why: 'not available: use dispatch_order' };
    const tiles = this.unitTiles();
    const ctx = { header: this.lab.fresh(), unitTile: (uid) => tiles.get(uid) ?? null, nextId: () => ++this.directId,
      sides: this.o.aware ? this.sides : null };
    const d = wideKind ? wideLines(c, ctx) : directLines(c, ctx);
    const r = d.error ? { status: 'error', results: [d.error], items: [] }
      : this.gate.editQueue({ lines: d.lines, epoch: this.respondEpoch ?? this.gate.epoch, key: `v-${id}`, order: true, at: this.now(), what: c.kind });
    if (u && u.acceptedAt === null && r.results.some(x => / ok$/.test(x))) { u.acceptedAt = this.now(); u.items.push(...r.items); }
    if (u && u.linesAt === null) { u.brainAt = this.now(); u.linesAt = this.now(); }
    // (what the player hears: the order's words, or a short refusal or failure rather than a guess)
    const failed = d.error || r.status === 'error' || r.status === 'refused';
    const why = d.error ? null : (r.results.find(x => / (refused|error): /.test(x)) ?? '').replace(/^line \d+ (refused|error): /, '');
    const words = d.error ? (d.say ?? 'I can\'t do that.') : failed ? `Can't: ${spoken(why.split(/[.(:]/)[0]).toLowerCase() || 'refused'}.` : d.words;
    if (failed) this.refusals.push({ at: this.now(), tool: name, args, why: d.error ?? why });
    if (this.voiceTurn) (this.voiceTurn.direct ??= []).push(words);
    // the instant feel: the cursor and camera head for the target as the edit is accepted, with the spoken words
    if (!failed && d.target) this.log('preview', { tool: name, tx: d.target[0], ty: d.target[1] });
    this.voiceOrders.push({ heard, lines: d.lines ?? [], results: r.results });
    this.log('directOrder', { id, tool: name, args, heard, utterance: u?.id ?? null, said: u?.text ?? null, lines: d.lines ?? [], status: r.status, results: r.results,
      target: d.target ?? null, refused: failed ? (d.error ?? why) : null });
    return { status: r.status, results: r.results };
  }

  /** A question answered by the voice from the details tool (never the brain): the answer goes back as the tool's
   *  result, and the app asks the voice to say it. Logged with the game's state at that moment, for the accuracy check. */
  answer({ id, name, args, u }) {
    if (u && u.toolAt === null) { u.toolAt = this.now(); u.firstTool = 'details'; }
    const h = this.lab.fresh();
    const r = details(args ?? {}, h, this.status());
    const snapshot = { workers: h.workers, gold: h.gold, money: h.money, army: h.army, enemyAt: h.enemy.army?.at ?? null,
      enemyCount: h.enemy.army?.count ?? null };
    this.log('answer', { id, utterance: u?.id ?? null, said: u?.text ?? null, topic: args?.topic, answer: r.answer ?? r.error, snapshot });
    this.session.sendToolResult(id, name, r);
    if (u) u.question = { askedAt: this.now(), audioAt: null, text: '' };
    this.cause = 'answer';
    this.session.respond({ audio: true });
  }

  /** A brain request with the orders waiting and the news since the last; a newer one aborts it. */
  think(why, retry = null, retryOf = null) {
    if (this.inFlight) { this.inFlight.ctrl.abort(); this.log('brainAbort', { key: this.inFlight.key, why: 'newer' }); this.news.unshift(...this.inFlight.news); }
    const ctrl = new AbortController();
    const req = { key: `b${++this.brainSeq}`, epoch: this.gate.epoch, orders: retryOf?.orders ?? [...this.orders], news: this.news.splice(0),
      retry, header: this.lab.fresh(), status: this.status(), tick: this.lab.tick, at: this.now(), why, ctrl, retried: !!retry,
      voiceOrders: this.voiceOrders.splice(0) };
    this.inFlight = req;
    this.lastWake = this.lab.tick;
    this.boundary();
    this.log('brainRequest', { key: req.key, why, orders: req.orders.map(o => o.text), news: req.news.length, epoch: req.epoch });
    this.brain.think(req, ctrl.signal).then((res) => this.land(req, res), (e) => {
      // an aborted or failed request is charged its estimate: it may have been billed
      if (e.costUsd && this.o.spend && this.o.spend.add(e.costUsd, { model: e.model, estimated: true }) && !this.capped) this.capOut();
      if (e.name !== 'AbortError') this.log('error', { message: 'brain: ' + e.message });
    });
  }

  /** A brain answer lands: through the gate, then the speech policy and the voice's silent summary. */
  land(req, res) {
    if (req.ctrl.signal.aborted || this.stopped) return;
    if (this.inFlight === req) this.inFlight = null;
    const fromOrder = req.orders.length > 0;
    const lines = res.lines ?? [];
    const r = this.gate.editQueue({ lines, epoch: req.epoch, key: req.key, order: fromOrder, at: this.now() });
    this.pending.patches.push(...lines.map((line, i) => {
      const x = r.results[i] ?? '';
      if (r.status === 'superseded') return { line, refused: 'superseded' };
      return / refused: /.test(x) ? { line, refused: x.replace(/^line \d+ refused: /, '') } : / error: /.test(x) ? { line, error: x } : { line };
    }));
    this.log('brainLand', { key: req.key, why: req.why, status: r.status, results: r.results, items: r.items, ms: Math.round(this.now() - req.at), lines });
    if (res.costUsd && this.o.spend && this.o.spend.add(res.costUsd, { model: res.model, estimated: !!res.estimated }) && !this.capped) this.capOut();
    this.traceBrain(req, res, r);
    if (r.status === 'superseded') {
      // the orders stay waiting; the next order (or the cough timer) sends them again
      this.news.unshift(...req.news);
      return;
    }
    for (const o of req.orders) {
      // (a retry fixes the refused lines of the same order: not a duplicate)
      if (r.items.length && !req.retried) this.applied.set(o.id, (this.applied.get(o.id) ?? 0) + 1);
      const u = o.utterance && this.utterances.get(o.utterance);
      if (u) {
        if (u.brainAt === null) { u.brainAt = req.at; u.linesAt = this.now(); }
        if (u.acceptedAt === null && r.results.some(x => / ok$/.test(x))) u.acceptedAt = this.now();
        u.items.push(...r.items);
      }
    }
    if (fromOrder) {
      const done = new Set(req.orders.map(o => o.id));
      this.orders = this.orders.filter(o => !done.has(o.id));
    }
    const refused = r.results.filter(x => / (refused|error): /.test(x));
    if (refused.length && !req.retried && fromOrder) {
      this.log('brainRetry', { key: req.key, refused });
      this.think('retry', refused, req);
      return;
    }
    // one acknowledgment per batch: decided once the voice's own turn that dispatched the order has ended (its words
    // count as the acknowledgment)
    const decide = () => {
      if (req.orders.length && req.orders.every(o => o.acked)) this.policy.ackedBy(req.key);
      const summary = (res.says ?? [])[0] ?? null;
      const line = this.policy.afterBatch({ key: req.key, fromOrder, status: r.status, results: r.results, summary,
        items: r.results.filter(x => / ok$/.test(x)).length }, this.now());
      if (line) this.say(line.text, line.why);
    };
    const open = req.orders.find(o => o.turn && o.turn === this.voiceTurn);
    if (open) open.turn.after.push(decide); else decide();
    if (r.items.length || res.says?.length) this.session.sendContext(`Commander: ${(res.says ?? []).join(' ') || r.results.join('; ')}`);
  }

  /** The runaway guard or the run's cap: stop at once. */
  capOut() {
    this.capped = true;
    let shared = null;
    try { shared = this.o.spend.everything; } catch { /* unreadable: that is why */ }
    this.log('capReached', { ledger: shared, run: this.o.spend.run.usd });
    this.stopped = true;
    try { this.session.close(); } catch { /* closed */ }
  }

  /** Wall time in epoch seconds for a run time in ms. */
  wall(ms) { return (this.epoch0 + ms) / 1000; }

  /** A voice response as a span: what was heard, said and called, its tokens and cost. */
  traceTurn(t, e) {
    const tr = this.o.trace;
    if (!tr || !this.root) return;
    const u = t.usage, cost = u ? usageCost(u, this.o.model) : null, utt = t.utterance && this.utterances.get(t.utterance);
    tr.span(this.root, { name: 'voice response', type: 'llm', input: { cause: t.cause, heard: t.heard ?? null },
      output: { said: t.text || null, toolCalls: t.tools, audio: t.audio, interrupted: !!e.interrupted },
      metadata: { model: this.o.provider === 'openai-realtime' ? (this.o.model ?? 'gpt-realtime-2.1-mini') : this.o.provider, utterance: t.utterance,
        msFromEndOfSpeech: utt ? { tool: utt.toolAt === null ? null : Math.round(utt.toolAt - utt.end), firstAudio: utt.audioAt === null ? null : Math.round(utt.audioAt - utt.end) } : null },
      metrics: { start: this.wall(t.at), end: this.wall(this.now()), prompt_tokens: u?.input_tokens, completion_tokens: u?.output_tokens,
        tokens: u?.total_tokens, cost } });
  }

  /** A brain call as a span: the orders and news in, the lines and the gate's results (refusals included) out. */
  traceBrain(req, res, r) {
    const tr = this.o.trace;
    if (!tr || !this.root) return;
    tr.span(this.root, { name: 'brain', type: 'llm', input: { why: req.why, orders: req.orders.map(o => o.text), news: req.news, retry: req.retry },
      output: { lines: res.lines ?? [], says: res.says ?? [], status: r.status, results: r.results },
      metadata: { model: res.model ?? 'mock', epoch: req.epoch },
      metrics: { start: this.wall(req.at), end: this.wall(this.now()), prompt_tokens: res.usage?.input_tokens, completion_tokens: res.usage?.output_tokens,
        tokens: res.usage?.total_tokens, cost: res.costUsd ?? null } });
  }

  /** The app's own words through the voice (an acknowledgment, a failure, a warning): never over anyone. */
  say(text, why) {
    if (this.session.busy || this.hearing) { this.sayQueue.push({ text, why }); return; }
    this.cause = 'policy';
    this.spokenLines.push({ text, at: this.now() });
    this.log('say', { text, why });
    this.session.speak(text);
  }

  /** The player agent's speech, exactly as streamed (the mouth); the provider's own detection follows. */
  markSpeechStart({ id, text }) {
    this.speaking = true;
    this.log('speechStart', { id, text });
  }

  markSpeechEnd({ id, text, ms }) {
    this.speaking = false;
    this.audioIn += ms / 1000;
    const u = { id, text, ms, end: this.now(), endTick: this.lab.tick, audioAt: null, wordAt: null, toolAt: null, firstTool: null,
      acceptedAt: null, items: [], announcedAt: null, stoppedAt: null, brainAt: null, linesAt: null, trDeltaAt: null, trDoneAt: null,
      respAt: null };
    // (the mock's ears hear the clip's end before the mouth reports it: the same moment)
    if (this.heardEndAt !== undefined && this.now() - this.heardEndAt < 50) u.stoppedAt = this.heardEndAt;
    this.utterances.set(id, u);
    this.lastUtterance = u;
    this.log('speechEnd', { id, text, ms });
  }

  boundary() {
    this.turn++;
    const acted = this.lab.actions.length;
    this.rows.push({ turn: this.turn, tick: this.lab.tick, patches: this.pending.patches,
      output: this.pending.lines.map(l => '  ' + l.line).join('\n'), actions: this.lab.actions.slice(this.pending.acted, acted) });
    this.pending = { lines: [], patches: [], acted };
  }

  stepOne() {
    this.lab.stepOne();
    const tick = this.lab.tick;
    this.tickWall[tick] = this.now();
    if (tick % 3 === 0) {
      const lines = JSON.parse(this.lab.g.commanderStream());
      if (lines.length) this.streamIn(lines);
      this.lab.scan();
      this.time();
      this.voicePump.tick(this.now(), { busy: this.session.busy || this.sayQueue.length > 0, speaking: this.hearing || this.speaking });
      if (this.sayQueue.length && !this.session.busy && !this.hearing) { const s = this.sayQueue.shift(); this.say(s.text, s.why); }
      if (tick - this.lastWake >= WAKE_TICKS && !this.inFlight && !this.hearing) this.think('clock');
    }
    this.o.onTick?.(this);
  }

  /** Stream lines in: kept for the lab's measures, trimmed for the brain; urgent ones to the voice, a warning (the
   *  policy's) and a brain wake. `inject` puts made-up lines through the same path (the harness's scenarios). */
  streamIn(lines) {
    this.pending.lines.push(...lines);
    for (const l of lines) this.log('stream', { line: l.line, rank: l.rank });
    const kept = lines.map(this.trim).filter(Boolean);
    this.news.push(...kept.map(k => `Game ${clock(k.tick)}. ${k.text}`));
    const urgent = kept.filter(k => k.urgent);
    if (!urgent.length) return;
    this.voicePump.push(urgent, this.now());
    const warn = this.policy.warn(urgent.map(k => warningOf(k.text)).filter(Boolean), this.now());
    if (warn) this.say(warn.text, 'warning');
    if (!this.hearing) this.think('news');
  }

  inject(lines) { this.log('inject', { lines: lines.map(l => l.line) }); this.streamIn(lines); }

  time() {
    for (const u of this.utterances.values()) {
      if (u.announcedAt !== null || !u.items.length) continue;
      const ticks = u.items.map(i => this.lab.first.get(i)).filter(t => t !== undefined);
      if (!ticks.length) continue;
      u.announcedAt = this.tickWall[Math.min(...ticks)] ?? this.now();
    }
  }

  stepTicks(n) { for (let i = 0; i < n && !this.over(); i++) this.stepOne(); }

  over() { return this.lab.winner !== null || this.lab.tick >= this.o.capTicks || this.stopped || this.capped; }

  loop() {
    const target = Math.floor(this.now() / TICK_MS * this.o.speed);
    let n = 0;
    while (this.lab.tick < target && !this.over() && n++ < 30) this.stepOne();
    if (this.over()) { this.finish(); return; }
    this.timer = setTimeout(() => this.loop(), 4);
  }

  async settle(ms = 20) { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, ms / 5)); }

  finish() {
    if (this.done) return;
    if (this.inFlight) { this.inFlight.ctrl.abort(); this.inFlight = null; }
    this.lab.scan();
    this.time();
    this.boundary();
    this.done = { ...this.lab.result(), at: clock(this.lab.tick), settings: this.file.settings };
    this.chargeUnreported();
    this.log('end', this.done);
    this.traceEnd();
    this.o.onEnd?.(this);
  }

  /** The utterances' latency chains as spans, and the game's result on its root span. */
  traceEnd() {
    const tr = this.o.trace;
    if (!tr || !this.root) return;
    const ms = (u, k) => u[k] === null ? null : Math.round(u[k] - u.end);
    for (const u of this.utterances.values()) {
      tr.span(this.root, { name: 'utterance', type: 'task', input: { said: u.text, heard: null },
        output: { firstTool: u.firstTool, items: u.items },
        metadata: { msFromEndOfSpeech: { tool: ms(u, 'toolAt'), accepted: ms(u, 'acceptedAt'), firstAudio: ms(u, 'audioAt'), announced: ms(u, 'announcedAt') },
          stagesMs: stageMs(u), transcriptMs: { delta: ms(u, 'trDeltaAt'), completed: ms(u, 'trDoneAt'), response: ms(u, 'respAt') } },
        metrics: { start: this.wall(u.end - u.ms), end: this.wall(u.end) } });
    }
    const m = this.measures();
    tr.update(this.root, { output: { result: this.done.result, at: this.done.at }, metadata: { bakeoff: m.bakeoff, gate: m.gate,
      latency: { toFirstTool: m.voice.toFirstTool, toAccepted: m.voice.toAccepted, toFirstAudio: m.voice.toFirstAudio }, stages: m.voice.stages },
      metrics: { end: this.wall(this.now()), cost: m.bakeoff.costUsd } });
  }

  /** The play measures (the lab's), the voice latencies and the bake-off's safety and cost measures. */
  measures() {
    const us = [...this.utterances.values()];
    const since = (k) => us.filter(u => u[k] !== null).map(u => u[k] - u.end);
    const withTool = us.filter(u => u.firstTool !== null);
    // edits from work started before a stop or a cancel, committed after it: must be none
    const afterCancel = this.gate.log.filter(e => this.stopsAt.some(s => e.at > s.at && e.epoch < s.epoch)).length;
    const turns = this.events.filter(e => e.type === 'turnEnd' && e.cause !== undefined);
    const minutes = Math.max(1, this.lab?.tick ?? 0) / 30 / 60;
    const accepted = stat(since('acceptedAt'));
    return {
      result: this.done ?? { ...this.lab.result(), at: clock(this.lab.tick) },
      provider: this.o.provider,
      play: measures(this.rows, this.lab.tick),
      voice: {
        utterances: us.length,
        toFirstAudio: stat(since('audioAt')),
        toFirstWord: stat(since('wordAt')),
        toFirstTool: stat(since('toolAt')),
        toAccepted: accepted,
        toFirstAnnounced: stat(since('announcedAt')),
        stages: stagesOf(us),
        directAudit: this.events.filter(e => e.type === 'directOrder').map(e => ({ at: clock(e.tick), tool: e.tool, args: e.args,
          said: e.said, heard: (e.utterance && this.utterances.get(e.utterance)?.heardText) ?? e.heard ?? null, lines: e.lines,
          status: e.status, results: e.results })),
        byKind: { four: kindStats(us.filter(u => fourKinds(u.text))), rest: kindStats(us.filter(u => !fourKinds(u.text))) },
        transcript: transcriptTiming(us),
        perUtterance: us.map(u => ({ id: u.id, text: u.text, at: clock(u.endTick), tool: u.firstTool,
          audio: u.audioAt === null ? null : Math.round(u.audioAt - u.end), toolMs: u.toolAt === null ? null : Math.round(u.toolAt - u.end),
          accepted: u.acceptedAt === null ? null : Math.round(u.acceptedAt - u.end),
          announced: u.announcedAt === null ? null : Math.round(u.announcedAt - u.end), stages: stageMs(u), items: u.items,
          type: orderType(u.text), fastStop: !!u.fastStop,
          answer: u.question ? { audio: u.question.audioAt === null ? null : Math.round(u.question.audioAt - u.end), said: u.question.text } : null })),
        refusals: this.refusals,
        fastStops: this.fastStops,
      },
      bakeoff: {
        acceptedMedianMs: accepted.median, acceptedP95Ms: accepted.p95,
        validFirstToolShare: withTool.length ? Math.round(withTool.filter(u => u.firstTool !== 'invalid').length / withTool.length * 1000) / 1000 : null,
        utterancesWithoutTool: us.length - withTool.length,
        duplicates: this.gate.stats.duplicates + [...this.applied.values()].filter(n => n > 1).length,
        committedAfterCancel: afterCancel,
        spokenRepliesToRoutine: turns.filter(t => t.audio && (t.cause === 'news' || t.cause === 'none')).length,
        costUsd: this.cost(),
        costPer20MinUsd: Math.round(this.cost() / minutes * 20 * 1000) / 1000,
        result: this.done?.result ?? null,
      },
      gate: this.gate.stats,
      brain: { requests: this.events.filter(e => e.type === 'brainRequest').length, aborted: this.events.filter(e => e.type === 'brainAbort').length,
        retries: this.events.filter(e => e.type === 'brainRetry').length,
        landMs: stat(this.events.filter(e => e.type === 'brainLand').map(e => e.ms)) },
      session: {
        calls: this.calls,
        spoken: this.policy.spoken.length, warnings: this.policy.spoken.filter(s => s.why === 'warning').length,
        voiceContext: this.events.filter(e => e.type === 'voiceContext').length,
        modelAudioSeconds: Math.round(this.audioOut * 10) / 10, playerAudioSeconds: Math.round(this.audioIn * 10) / 10,
        bargeIns: this.events.filter(e => e.type === 'bargeIn').length,
        errors: this.events.filter(e => e.type === 'error').length,
        usage: this.usage.length ? this.usage.at(-1) : null,
      },
    };
  }

  /** The voice's cost: from the provider's usage when it reports it, else estimated from the audio and text with COST
   *  (each response re-reads the context, mostly cached). */
  cost() {
    const c = COST;
    if (this.usage.length && this.o.provider === 'openai-realtime') {
      return Math.round(this.usage.reduce((n, u) => n + usageCost(u, this.o.model), 0) * 1000) / 1000;
    }
    const responses = this.events.filter(e => e.type === 'turnStart').length;
    const ctxChars = this.events.filter(e => e.type === 'voiceContext' || e.type === 'transcript').reduce((n, e) => n + (e.text?.length ?? 0), 0);
    const audioIn = this.audioIn * c.audioInPerSec, audioOut = this.audioOut * c.audioOutPerSec;
    const textIn = c.instructionsTokens + ctxChars * c.textPerChar;
    // new tokens once at full price; each response re-reads about half the final context on average, cached
    const reread = responses * (textIn + audioIn + audioOut) / 2;
    const usd = (audioIn * c.audioIn + audioOut * c.audioOut + textIn * c.textIn + reread * c.audioCached) / 1e6;
    return Math.round(usd * 1000) / 1000;
  }

  close() {
    this.chargeUnreported();
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.coughTimer);
    if (this.inFlight) this.inFlight.ctrl.abort();
    try { this.session?.close(); } catch { /* closed */ }
    this.lab?.free();
    this.lab = null;
  }
}
