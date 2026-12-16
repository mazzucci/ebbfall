// The commander's voice in a game: the live speech session over WebRTC (voice/client.js: OpenAI Realtime through the
// relay's POST /api/commander/voice/call, which makes the call and meters it), wired as the voice prototype's runner
// wires it (claude/commander-voice/README.md): the player's speech bumps the gate's epoch; when they stop, the app asks
// the voice to answer; its tool calls are carried out here (stop, cancel_last and the direct orders through the gate,
// dispatch_order as a spoken typed turn on the game's socket, whose answer lines go through the gate too); an order the
// voice routed without a word gets the app's acknowledgment; the stream's headlines go to it as silent news, urgent ones
// spoken as warnings. Loaded on the mic's first tap (commander/mic.js), never before. The mic is always let go when it
// stops, whatever stopped it.
import { OpenAIRealtimeSession, CommandGate, voiceConfig, readVoiceCall, details, DIRECT_MAX, directLines,
  SpeechPolicy, isEcho, ackFor, warningOf, createTrimmer, HeadlinePump } from './voice/client.js';

/** getUserMedia's audio: the browser's echo cancellation, noise suppression and gain control, all on (an open mic over
 *  the game's own sound). */
export const MIC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/** What the player reads when the voice can't start or stops by itself: by the relay's status and code (its own words
 *  when it gave them for a cap), or by the browser's error. Never a model's name. */
export function voiceTrouble(e) {
  const relay = typeof e?.relayMessage === 'string' && e.relayMessage.length <= 160 ? e.relayMessage : null;
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') return 'The microphone is blocked: allow it for this site in your browser.';
  if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'No microphone found.';
  if (e?.name === 'NotReadableError') return 'The microphone is in use by another app.';
  if (e?.name === 'NotSupportedError') return "Voice isn't supported in this browser.";
  if (e?.name === 'TimeoutError') return 'Voice could not connect. Try again (another network may help).';
  switch (e?.status) {
    case 409: return e.code === 'nogame' ? 'The commander is still connecting: try again in a moment.' : 'Voice is already starting: try again in a moment.';
    case 429: return relay ?? (e.code === 'limit' ? "Today's voice time is used up. More tomorrow." : 'Too many tries: wait a minute.');
    case 401: return 'Sign in again to use voice: OPTIONS, Commander.';
    case 403: return "The commander isn't open yet.";
    case 503: return relay ?? "Voice isn't available right now.";
    default: break;
  }
  if (e?.status) return 'Voice could not start. Try again.';
  return 'Voice could not start: check your connection and try again.';
}

/** The words for a call that ended by itself: the relay hung up (its time or spend for the game used, or it was ended
 *  there) or the connection was lost. */
export const ENDED = { hangup: 'The voice call ended (its time for this game may be used up).', lost: 'Voice lost its connection. Tap the mic to try again.' };

/** Item ids for the voice's own orders: a range of their own, apart from the relay's (turn x 100 + k, at most 120
 *  turns a game). */
const DIRECT_FIRST = 60000;
/** A start that has not connected by then is given up (the mic let go, the player told). */
/** What the browser applied to the mic (its track's settings, and what echo cancellation it can do), never which
 *  device it is: the echo canceller on or not, for the PR's checks and a player's report. */
export function micSettingsOf(stream) {
  try {
    const t = stream?.getAudioTracks?.()[0];
    if (!t) return null;
    const s = t.getSettings?.() ?? {}, c = t.getCapabilities?.() ?? {};
    const keys = ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'voiceIsolation', 'sampleRate', 'channelCount', 'latency'];
    return { ...Object.fromEntries(keys.filter(k => s[k] !== undefined).map(k => [k, s[k]])), ...(c.echoCancellation ? { canCancelEcho: c.echoCancellation } : {}) };
  } catch { return null; }
}

export const START_MS = 15000;

export class VoiceRun {
  /**
   * `deps`:
   * - `callUrl`; `getUserMedia(constraints)`; `makeSession({callUrl, mic})` (an OpenAIRealtimeSession by default)
   * - `game`: `{header(), status(), apply(wire) -> '' | why, ctx(), unitTile(id) -> [tx, ty] | null}`
   * - `loop`: the TurnLoop (typed with `spoken`, `answersOrder`, `edit` and `onStream` set here)
   * - `ui`: `{state(s), line(text)}` (s: 'starting', 'live', 'off'); `audio`: `{duck(on), voiceAudio(on)}`
   * - `audioEl`: the <audio> the voice plays in (primed inside the tap); `now()`; `every(fn, ms)` -> stop function
   */
  constructor(deps) {
    this.d = { now: () => performance.now(), every: (fn, ms) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
      makeSession: ({ callUrl, mic }) => new OpenAIRealtimeSession({ transport: 'webrtc', callUrl, mic }),
      supported: () => true, later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, ...deps };
    this.state = 'off';
    this.mic = null;
    this.session = null;
  }

  /** Turn the voice on: the mic, the call, the session's events. Resolves once live, or once it failed (told). */
  async start() {
    if (this.state !== 'off') return;
    const d = this.d, token = this.token = {};
    this.state = 'starting'; d.ui.state('starting'); d.ui.line('');
    this.gate = new CommandGate({ ctx: () => d.game.ctx(), apply: (w) => d.game.apply(w) });
    this.policy = new SpeechPolicy({ duck: (on) => d.audio.duck(on) });
    this.pump = new HeadlinePump({ send: (text) => this.session?.ready && this.session.sendContext(text), trim: createTrimmer() });
    this.spokenLines = []; this.hearing = false; this.turn = null; this.directId = DIRECT_FIRST; this.lastHeard = null;
    this.heardStartAt = 0; this.lastHeardAt = -1; this.sayQueue = [];
    let cancelTimer = () => {};
    try {
      if (!d.supported()) throw Object.assign(Error('no WebRTC or mic here'), { name: 'NotSupportedError' });
      const mic = await d.getUserMedia({ audio: MIC });
      // (stopped meanwhile, or replaced by a newer start: this mic is let go here, never the newer one's)
      if (token !== this.token) { for (const t of mic.getTracks?.() ?? []) { try { t.stop(); } catch { /* stopped */ } } return; }
      this.mic = mic;
      this.micSettings = micSettingsOf(mic);
      console.info('commander voice: mic', JSON.stringify(this.micSettings)); // (what the browser applied: the echo question)
      const s = this.session = d.makeSession({ callUrl: d.callUrl, mic });
      this.wire(s);
      d.audio.voiceAudio(true);
      // (a start that never connects, ICE blocked: given up, never left recording)
      const timedOut = new Promise((_, rej) => { cancelTimer = d.later(() => rej(Object.assign(Error('timed out'), { name: 'TimeoutError' })), START_MS); });
      await Promise.race([s.connect(voiceConfig({ direct: true })), timedOut]);
      cancelTimer();
      if (token !== this.token) return;
      this.watchConnection(s);
      d.loop.edit = (n, wire) => this.relayEdit(n, wire);
      d.loop.onStream = (lines) => this.news(lines);
      this.stopTicks = d.every(() => this.tick(), 1000);
      this.state = 'live'; d.ui.state('live');
    } catch (e) {
      cancelTimer();
      if (token !== this.token) return;
      this.stop(voiceTrouble(e));
    }
  }

  /** Turn it off (`why`: a line for the player, or none): the call closed, the mic let go, the game's sound back. */
  stop(why = '') {
    if (this.state === 'off' && !this.mic && !this.session) return;
    this.token = null;
    this.state = 'off';
    this.stopTicks?.(); this.stopTicks = null;
    if (this.d.loop.edit) this.d.loop.edit = null;
    this.d.loop.onStream = () => {};
    this.release();
    this.d.audio.voiceAudio(false);
    this.d.ui.state('off');
    if (why) this.d.ui.line(why);
  }

  /** The session closed and every mic track stopped (the session stops only tracks it opened itself). */
  release() {
    const s = this.session;
    this.session = null;
    try { s?.close(); } catch { /* closed */ }
    for (const t of this.mic?.getTracks?.() ?? []) { try { t.stop(); } catch { /* stopped */ } }
    this.mic = null;
    if (this.d.audioEl) { try { this.d.audioEl.pause(); } catch { /* none */ } this.d.audioEl.srcObject = null; }
  }

  /** The call's own end: the data channel closing with the connection still up is the relay hanging up; the
   *  connection failing (or staying disconnected) is a lost link. */
  watchConnection(s) {
    const pc = s.pc;
    if (!pc) return;
    let lostTimer = 0;
    const check = () => {
      if (this.session !== s) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.stop(ENDED.lost);
      else if (pc.connectionState === 'disconnected') { clearTimeout(lostTimer); lostTimer = setTimeout(() => { if (this.session === s && pc.connectionState !== 'connected') this.stop(ENDED.lost); }, 4000); }
      else clearTimeout(lostTimer);
    };
    pc.addEventListener?.('connectionstatechange', check);
  }

  wire(s) {
    const d = this.d;
    s.on('remoteStream', ({ stream }) => { if (d.audioEl) { d.audioEl.srcObject = stream; d.audioEl.play?.()?.catch?.(() => {}); } });
    s.on('speechStart', () => { if (this.hearing) return; this.hearing = true; this.heardStartAt = d.now(); d.present?.(); this.gate.bump('speech'); this.policy.talking({ player: true }); });
    s.on('speechEnd', () => {
      if (!this.hearing) return;
      this.hearing = false;
      this.policy.talking({ player: false });
      // (the player's words first: a response still running is cut off, this one follows it)
      if (s.busy || s.responding) s.interrupt();
      this.respondEpoch = this.gate.epoch;
      this.cause = 'utterance';
      s.respond({ audio: true });
    });
    s.on('transcript', (e) => {
      if (e.role === 'model') {
        if (this.turn) { this.turn.words = true; this.turn.text = e.full ?? e.text; }
        this.spokenLines.push({ text: e.full ?? e.text, at: d.now() });
      } else { this.lastHeard = e.text; this.lastHeardAt = d.now(); }
    });
    s.on('turnStart', () => { this.turn = { cause: this.cause ?? 'none', tools: [], words: false, text: '' }; this.cause = null; });
    s.on('turnEnd', (e) => {
      const t = this.turn;
      this.turn = null;
      // the voice routed without a word (it mostly does): the app says the acknowledgment, one per order
      if (t && !t.words && t.cause === 'utterance' && !e.interrupted && t.tools.length) {
        const first = t.tools.find(x => !x.error && x.name !== 'details'); // (a question answers itself)
        const words = !first ? null : first.name === 'stop' ? 'Stopping.' : first.name === 'cancel_last' ? 'Cancelled.'
          : first.name === 'dispatch_order' ? ackFor(first.order) : first.words ?? null;
        if (words) this.say(words);
      }
      this.drainSay();
    });
    // (the game's sound ducks while the voice is heard: its playback, which outlasts the response that made it)
    s.on('playback', (e) => this.policy.talking({ model: !!e.playing }));
    s.on('toolCall', (e) => this.tool(e));
    s.on('close', () => { if (this.session === s && this.state === 'live') this.stop(s.pc && s.pc.connectionState !== 'connected' ? ENDED.lost : ENDED.hangup); });
  }

  /** A line the app has the voice say (an acknowledgment, a warning), remembered for the echo guard; held while the
   *  player talks or a response runs (a request now would take the place of the player's own answer). */
  say(text) {
    this.sayQueue.push(text);
    this.drainSay();
  }

  drainSay() {
    const s = this.session;
    if (!s?.ready || !this.sayQueue.length || this.hearing || s.busy || s.responding) return;
    const text = this.sayQueue.shift();
    this.spokenLines.push({ text, at: this.d.now() });
    this.cause = 'policy';
    s.speak(text);
  }

  /** The words being answered, if they came after the player began: never the ones before. */
  heard() { return this.lastHeard && this.lastHeardAt >= this.heardStartAt ? this.lastHeard : null; }

  /** A voice tool call: carried out here, answered with its result. */
  tool({ id, name, args }) {
    const s = this.session, d = this.d, now = d.now();
    if (!s) return;
    // (a question: answered from what the commander header shows, never the brain)
    if (name === 'details') {
      this.turn?.tools.push({ name, error: null });
      let r;
      // (the game now, not the header last sent: a turn goes out on a wake or once a minute)
      try { r = details(args ?? {}, (d.game.fresh ?? d.game.header)(), d.game.status()); } catch { r = { error: 'not known right now' }; }
      s.sendToolResult(id, name, r);
      // (the session never answers a tool result by itself: asked to, with the answer it now has)
      this.cause = 'answer'; s.respond({ audio: true });
      return;
    }
    let c = readVoiceCall({ name, args });
    if (c.kind === 'train' && c.n > DIRECT_MAX) c = { kind: 'dispatch', order: this.heard() ?? `Train ${c.n} ${c.unit}`, urgency: 'normal' };
    // (the commander's own words, or the announcer's, heard back through the speakers: not the player)
    if (!c.error && (isEcho(this.heard(), this.spokenLines, now) || (c.kind === 'dispatch' && isEcho(c.order, this.spokenLines, now)))) {
      s.sendToolResult(id, name, { status: 'ignored', why: 'that was the game speaking, not the player' });
      return;
    }
    const record = { name, error: c.error ?? null, order: c.order };
    this.turn?.tools.push(record);
    if (c.error) { s.sendToolResult(id, name, { error: c.error }); return; }
    let result;
    if (c.kind === 'stop') result = this.gate.stop(now);
    else if (c.kind === 'cancel_last') result = this.gate.cancelLast(now);
    else if (c.kind === 'train' || c.kind === 'hold' || c.kind === 'your_turn') {
      const dl = directLines(c, { header: d.game.header(), unitTile: (uid) => d.game.unitTile(uid), nextId: () => this.nextDirectId() });
      const r = dl.error ? { status: 'error', results: [dl.error], items: [] }
        : this.gate.editQueue({ lines: dl.lines, epoch: this.respondEpoch ?? this.gate.epoch, key: `v-${id}`, order: true, at: now, what: c.kind });
      record.words = dl.words;
      result = { status: r.status, results: r.results };
    } else {
      const sent = d.loop.typed(c.order, { spoken: true });
      result = sent ? { status: 'dispatched' } : { status: 'refused', why: 'the commander is not connected' };
    }
    s.sendToolResult(id, name, result);
  }

  nextDirectId() { this.directId = this.directId >= 65000 ? DIRECT_FIRST : this.directId + 1; return this.directId; }

  /** A relay line's edit while the voice is on: through the gate at its epoch now; the lines answering an order make
   *  one batch per turn, which "cancel that" takes back. */
  relayEdit(n, wire) {
    const g = this.gate, now = this.d.now();
    const back = wire[0] === 2 ? { cancel: wire[2] } : wire[0] === 3 ? { restore: wire[2], to: g.bodies.get(wire[1]) ?? null, was: wire[1] } : null;
    const why = g.applyWire(wire, now, g.epoch, `t${n}`);
    if (!why && back && this.d.loop.answersOrder(n)) {
      let b = g.batches.at(-1);
      if (b?.key !== `t${n}`) g.batches.push(b = { key: `t${n}`, undo: [], epoch: g.epoch, what: 'order' });
      b.undo.push(back);
    }
    return why;
  }

  /** The stream's new lines: news for the voice (sent when it is quiet), our losses and attacks said as warnings. */
  news(lines) {
    const now = this.d.now();
    this.pump.push(lines, now);
    const warnings = this.pump.queue.filter(t => t.urgent).map(t => warningOf(t.text)).filter(Boolean);
    const w = warnings.length ? this.policy.warn(warnings, now) : null;
    if (w && this.session?.ready) this.say(w.text);
  }

  tick() {
    const s = this.session;
    if (!s?.ready) return;
    this.drainSay();
    this.pump.tick(this.d.now(), { busy: s.busy || s.responding, speaking: this.hearing });
  }
}
