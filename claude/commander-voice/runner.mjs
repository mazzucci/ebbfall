// The voice commander's real-time runner: a lab game (claude/commander-lab/game.mjs) stepped at 30 ticks a second, a
// VoiceSession (src/client/commander/voice/) as the sole commander, the game's headlines pushed through the pump, the
// model's tool calls run through adapter.js and planEdit, and every event logged with its wall time for the measures:
// the lab's play measures (measures.mjs) and the voice latencies (from the end of the player's speech to the model's
// first audio, its first tool call, the first edit applied and the first announced action of an item it added).
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import data from '../../src/engine/pkg/data.js';
import { LabGame, LEAD, newFile, clock } from '../commander-lab/game.mjs';
import { mockOrder, mockTurn } from '../commander-lab/mock.mjs';
import { measures } from '../commander-lab/measures.mjs';
import { opponentLine } from '../commander-lab/opponents.mjs';
import { createVoiceSession, createTrimmer, HeadlinePump, pulseLine, runTool, TOOLS, voicePrompt } from '../../src/client/commander/voice/index.js';

export const TICK_MS = 1000 / 30;
/** After the player stops speaking, news waits this long for the model to start answering (it would cut it off). */
const REPLY_WAIT_MS = 4000;
const PROMPT = new URL('../commander-lab/PROMPT.md', import.meta.url);

/** A lab game that also keeps each item's first announcement tick and hands every commander event on. */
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

  /** A fresh header (the adapter's context reads its groups, mines and buildings). */
  fresh() {
    this.header = JSON.parse(this.g.commanderHeader());
    return this.header;
  }
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};
const p90 = (xs) => xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.9))]) : null;
const stat = (xs) => ({ n: xs.length, median: median(xs), p90: p90(xs), min: xs.length ? Math.round(Math.min(...xs)) : null,
  max: xs.length ? Math.round(Math.max(...xs)) : null });

export class VoiceRun {
  /**
   * @param {object} o
   * @param {number} o.seed  @param {string} [o.vs] easy|medium|hard  @param {string} [o.people]  @param {number} [o.map]
   * @param {string} o.provider mock|gemini-live|openai-realtime
   * @param {object} [o.providerOpts] the provider's constructor options (a key only when the owner allows live runs)
   * @param {number} [o.speed] 1 real time; 0 stepped by hand (tests)
   * @param {(text: string) => Promise<Int16Array|null>} [o.speak] the mock's voice (PCM16 at 24 kHz)
   * @param {number} [o.capTicks] stop here (30:00 like the lab)
   * @param {(e: object) => void} [o.onLog] every logged event, as it happens (the viewer)
   * @param {(run: VoiceRun) => void} [o.onTick] after each stepped tick (the viewer's frames)
   */
  constructor(o) {
    this.o = { vs: 'easy', people: 'kingdom', speed: 1, capTicks: 30 * 60 * 30, ...o };
    this.events = [];
    this.utterances = new Map();
    this.lastUtterance = null;
    this.rows = [];
    this.pending = { lines: [], patches: [], acted: 0 };
    this.tickWall = [];
    this.calls = { plan_edit: 0, details: 0, other: 0 };
    this.usage = [];
    this.turn = 0;
    this.speaking = false;
    this.spokeAt = -Infinity;
    this.stopped = false;
  }

  now() { return performance.now() - this.t0; }

  log(type, e = {}) {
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
    this.lab.fresh();
    this.tickWall[0] = 0;
    const names = new Set(Object.values(data.buildings).map(b => b.name));
    this.pump = new HeadlinePump({
      trim: createTrimmer({ buildingNames: names }),
      send: (text, { respond }) => {
        this.session.sendContext(text, { respond });
        this.log('context', { text, respond });
        this.boundary();
      },
      pulse: () => ({ tick: this.lab.tick, text: pulseLine(this.lab.fresh()) }),
    });
    this.pump.lastPulse = 0;
    const view = () => ({ tick: this.lab.tick, lines: [], header: this.lab.fresh(), status: this.status(),
      people: this.file.settings.people, size: this.file.settings.size });
    const opts = o.provider === 'mock' ? { order: mockOrder, turn: mockTurn, view, speak: o.speak ?? null, ...o.providerOpts }
      : { ...o.providerOpts };
    this.session = createVoiceSession(o.provider, opts);
    this.wire();
    const instructions = voicePrompt(readFileSync(PROMPT, 'utf8'));
    this.log('connect', { provider: o.provider, promptBytes: instructions.length });
    await this.session.connect({ instructions, tools: TOOLS, voice: o.voice, model: o.model });
    this.log('open');
    // the game's clock starts now, once the session is ready (a live connect takes a moment)
    this.t0 = performance.now();
    this.epoch0 = Date.now();
    const h = this.lab.header, s = this.file.settings;
    const me = h.landmarks.find(l => l.name === 'your main base'), foe = h.starts.find(x => x.who === 'enemy');
    const opening = `Game 0:00. You command the ${h.people} on ${s.mapName} (${h.map.w}x${h.map.h} tiles) against the `
      + `computer at ${s.vs}, the ${foe.people}. Opponent: ${opponentLine(s, this.file.setup.factions[1])} `
      + `Your main base is at ${me.tx},${me.ty}; theirs at ${foe.tx},${foe.ty}. Plan your opening now; ask details for `
      + 'sites and mines.';
    this.session.sendContext(opening, { respond: true });
    this.log('context', { text: opening, respond: true });
    if (o.speed > 0) this.loop();
  }

  status() { return JSON.parse(this.lab.g.planStatus()); }

  /** The session's events: logged, timed against the utterance they answer, tool calls run. */
  wire() {
    const s = this.session;
    s.on('audio', (e) => {
      const u = this.answering();
      if (u && u.audioAt === null) u.audioAt = this.now();
      this.audioOut = (this.audioOut ?? 0) + e.pcm.length / e.rate * 1000;
      this.o.onAudio?.(e);
      if (!this.loggedAudio) { this.loggedAudio = true; this.log('audioStart', { rate: e.rate }); }
    });
    s.on('transcript', (e) => {
      const u = e.role === 'model' ? this.answering() : null;
      if (u && u.wordAt === null) u.wordAt = this.now();
      this.log('transcript', e);
    });
    s.on('turnStart', () => { this.loggedAudio = false; this.log('turnStart'); });
    s.on('turnEnd', (e) => { this.log('turnEnd', e); this.o.onTurnEnd?.(e); });
    s.on('toolCancel', (e) => this.log('toolCancel', e));
    s.on('usage', (e) => { this.usage.push(e); this.log('usage', e); });
    s.on('error', (e) => this.log('error', e));
    s.on('close', (e) => this.log('close', e));
    s.on('toolCall', (e) => this.tool(e));
  }

  /** The utterance a model output now answers: the last one ended, within 30 s. */
  answering() {
    const u = this.lastUtterance;
    return u && this.now() - u.end <= 30000 ? u : null;
  }

  /** The game handle the tools run against. */
  handle() {
    return {
      ctx: () => { this.lab.fresh(); return this.lab.ctx(); },
      apply: (wire) => this.lab.apply(wire, this.turn),
      header: () => this.lab.fresh(),
      status: () => this.status(),
    };
  }

  tool({ id, name, args }) {
    const u = this.answering();
    if (u && u.toolAt === null) u.toolAt = this.now();
    this.calls[name in this.calls ? name : 'other']++;
    const { result, applied, rows } = runTool({ name, args }, this.handle());
    this.pending.patches.push(...rows);
    for (const a of applied) {
      if (u && u.editAt === null) u.editAt = this.now();
      if ((a.wire[0] === 2 || a.wire[0] === 3) && u) u.items.push(a.wire[2]);
    }
    this.log('tool', { id, name, args, result, applied: applied.length });
    this.session.sendToolResult(id, name, result);
  }

  /** The player agent's speech: its start (barge-in is the provider's), and its end, exactly as streamed. */
  markSpeechStart({ id, text }) {
    this.speaking = true;
    this.log('speechStart', { id, text });
  }

  markSpeechEnd({ id, text, ms }) {
    this.speaking = false;
    this.spokeAt = this.now();
    const u = { id, text, ms, end: this.now(), endTick: this.lab.tick, audioAt: null, wordAt: null, toolAt: null,
      editAt: null, items: [], announcedAt: null };
    this.utterances.set(id, u);
    this.lastUtterance = u;
    this.log('speechEnd', { id, text, ms });
    this.boundary();
  }

  /** A row for the lab's measures: the stream lines since the last boundary, and the patches since (the reply to the
   *  row before). */
  boundary() {
    this.turn++;
    const acted = this.lab.actions.length;
    this.rows.push({ turn: this.turn, tick: this.lab.tick, patches: this.pending.patches,
      output: this.pending.lines.map(l => '  ' + l.line).join('\n'), actions: this.lab.actions.slice(this.pending.acted, acted) });
    this.pending = { lines: [], patches: [], acted };
  }

  /** One game tick, with the stream drained into the pump and announced actions timed. */
  stepOne() {
    this.lab.stepOne();
    const tick = this.lab.tick;
    this.tickWall[tick] = this.now();
    if (tick % 3 === 0) {
      const lines = JSON.parse(this.lab.g.commanderStream());
      if (lines.length) {
        this.pending.lines.push(...lines);
        this.pump.push(lines, this.now());
        for (const l of lines) this.log('stream', { line: l.line, rank: l.rank });
      }
      this.lab.scan();
      this.time();
      this.pump.tick(this.now(), { busy: this.session.busy, speaking: this.speaking || this.now() - this.spokeAt < REPLY_WAIT_MS && !this.session.busy && !this.answered() });
    }
    this.o.onTick?.(this);
  }

  /** Whether the model has begun answering the last utterance. */
  answered() {
    const u = this.lastUtterance;
    return !u || u.audioAt !== null || u.toolAt !== null || u.wordAt !== null;
  }

  /** Each utterance's first announced action, once one of its items was announced. */
  time() {
    for (const u of this.utterances.values()) {
      if (u.announcedAt !== null || !u.items.length) continue;
      const ticks = u.items.map(i => this.lab.first.get(i)).filter(t => t !== undefined);
      if (!ticks.length) continue;
      const t = Math.min(...ticks);
      u.announcedAt = this.tickWall[t] ?? this.now();
      u.announcedTick = t;
    }
  }

  stepTicks(n) {
    for (let i = 0; i < n && !this.over(); i++) this.stepOne();
  }

  over() { return this.lab.winner !== null || this.lab.tick >= this.o.capTicks || this.stopped; }

  /** Real time: step to where the clock says, every few ms. */
  loop() {
    const target = Math.floor(this.now() / TICK_MS * this.o.speed);
    let n = 0;
    while (this.lab.tick < target && !this.over() && n++ < 30) this.stepOne();
    if (this.over()) { this.finish(); return; }
    this.timer = setTimeout(() => this.loop(), 4);
  }

  /** Let queued model work (the mock's answers) run. */
  async settle(ms = 20) {
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, ms / 5));
  }

  finish() {
    if (this.done) return;
    this.lab.scan();
    this.time();
    this.boundary();
    const r = this.lab.result();
    this.done = { ...r, at: clock(this.lab.tick), settings: this.file.settings };
    this.log('end', this.done);
    this.o.onEnd?.(this);
  }

  /** The play measures (the lab's) and the voice latencies, in ms of wall time. */
  measures() {
    const us = [...this.utterances.values()];
    const since = (k) => us.filter(u => u[k] !== null).map(u => u[k] - u.end);
    const ctx = this.events.filter(e => e.type === 'context');
    return {
      result: this.done ?? { ...this.lab.result(), at: clock(this.lab.tick) },
      provider: this.o.provider,
      play: measures(this.rows, this.lab.tick),
      voice: {
        utterances: us.length,
        toFirstAudio: stat(since('audioAt')),
        toFirstWord: stat(since('wordAt')),
        toFirstTool: stat(since('toolAt')),
        toFirstEdit: stat(since('editAt')),
        toFirstAnnounced: stat(since('announcedAt')),
        perUtterance: us.map(u => ({ id: u.id, text: u.text, at: clock(u.endTick),
          audio: u.audioAt === null ? null : Math.round(u.audioAt - u.end), word: u.wordAt === null ? null : Math.round(u.wordAt - u.end),
          tool: u.toolAt === null ? null : Math.round(u.toolAt - u.end), edit: u.editAt === null ? null : Math.round(u.editAt - u.end),
          announced: u.announcedAt === null ? null : Math.round(u.announcedAt - u.end), items: u.items })),
      },
      session: {
        calls: this.calls,
        context: { messages: ctx.length, urgent: ctx.filter(e => e.respond).length, bytes: ctx.reduce((n, e) => n + e.text.length, 0) },
        modelAudioSeconds: Math.round((this.audioOut ?? 0) / 100) / 10,
        interruptions: this.events.filter(e => e.type === 'turnEnd' && e.interrupted).length,
        bargeIns: this.events.filter(e => e.type === 'bargeIn').length,
        errors: this.events.filter(e => e.type === 'error').length,
        usage: this.usage.at(-1) ?? null,
      },
    };
  }

  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    try { this.session?.close(); } catch { /* closed */ }
    this.lab?.free();
    this.lab = null;
  }
}
