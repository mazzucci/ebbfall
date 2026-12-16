// The commander's voice in a game: the live speech session over WebRTC (voice/client.js: OpenAI Realtime through the
// relay's POST /api/commander/voice/call, which makes the call and meters it), wired as the voice prototype's runner
// wires it (claude/commander-voice/README.md): the player's speech bumps the gate's epoch; when they stop, the app asks
// the voice to answer; its tool calls are carried out here (stop, cancel_last and the direct orders through the gate,
// dispatch_order as a spoken typed turn on the game's socket, whose answer lines go through the gate too); an order the
// voice routed without a word gets the app's acknowledgment; the stream's headlines go to it as silent news, urgent ones
// spoken as warnings. Loaded on the mic's first tap (commander/mic.js), never before. The mic is always let go when it
// stops, whatever stopped it.
import { OpenAIRealtimeSession, CommandGate, voiceConfig, readVoiceCall, details, DIRECT_MAX, directLines,
  SpeechPolicy, isEcho, ackFor, warningOf, createTrimmer, HeadlinePump, rulesBook, replyOf, detectLang, linesFor, placeOf, gameName, langNote, LANG_NAMES,
  scrubIds, placesOf } from './voice/client.js';

/** How long an acknowledgment waits for the transcript of the words it answers (their language), at most (ms). */
export const ACK_WAIT_MS = 1500;
/** The voice's own orders: their acknowledgment is always the app's, in the player's language, never the model's
 *  words ("Okay, back to you." for "your turn" said the reverse of what happens). */
export const OWN_ORDERS = new Set(['stop', 'cancel_last', 'train', 'hold', 'your_turn']);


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

/** A start that has not connected by then is given up (the mic let go, the player told). */
export const START_MS = 15000;

export class VoiceRun {
  /**
   * `deps`:
   * - `callUrl`; `getUserMedia(constraints)`; `makeSession({callUrl, mic})` (an OpenAIRealtimeSession by default)
   * - `game`: `{header(), status(), apply(wire) -> '' | why, ctx(), unitTile(id) -> [tx, ty] | null}`
   * - `loop`: the TurnLoop (typed with `spoken`, `answersOrder`, `edit` and `onStream` set here)
   * - `ui`: `{state(s), line(text)}` (s: 'starting', 'live', 'off'); `audio`: `{voiceAudio(on)}` (the battle setting)
   * - `audioEl`: the <audio> the call's stream goes to (primed inside the tap); `now()`; `every(fn, ms)` -> stop function
   * - `show(text, {warning, place})`: the voice's line in the bubble (bubble.js; a warning bold, with its ping and cue)
   * - `tables()`: the game's tables for the rules topic (rules.js)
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
    this.policy = new SpeechPolicy();
    this.pump = new HeadlinePump({ send: (text) => this.session?.ready && this.session.sendContext(text), trim: createTrimmer() });
    this.spokenLines = []; this.hearing = false; this.turn = null; this.directId = DIRECT_FIRST; this.lastHeard = null;
    this.heardStartAt = 0; this.lastHeardAt = -1; this.lang = this.lang ?? 'en'; this.toldLang = 'en'; this.endAt = null; this.log = this.log ?? [];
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
    s.on('speechStart', () => { if (this.hearing) return; this.hearing = true; this.heardLang = false; this.heardStartAt = d.now(); d.present?.(); this.gate.bump('speech'); this.policy.talking({ player: true }); });
    s.on('speechEnd', () => {
      if (!this.hearing) return;
      this.hearing = false;
      this.policy.talking({ player: false });
      this.endAt = d.now();
      // (the player's words first: a response still running is cut off, this one follows it)
      if (s.busy || s.responding) s.interrupt();
      this.respondEpoch = this.gate.epoch;
      this.cause = 'utterance';
      this.tellLang();
      s.respond({ audio: false });
    });
    s.on('transcript', (e) => {
      if (e.role === 'model') {
        if (this.turn) { this.turn.text = e.full ?? ((this.turn.text ?? '') + e.text); this.turn.firstAt ??= d.now(); }
      } else {
        this.lastHeard = e.text; this.lastHeardAt = d.now();
        // (the player's language: what they said last, when it tells; else the last one stays)
        const lang = detectLang(e.text);
        this.heardLang = !!lang;
        if (lang) this.lang = lang;
        this.tellLang();
        this.flushAck();
      }
    });
    s.on('turnStart', () => { this.turn = { cause: this.cause ?? 'none', tools: [], text: '', at: d.now(), endAt: this.endAt }; this.cause = null; });
    s.on('turnEnd', (e) => {
      const t = this.turn;
      this.turn = null;
      if (!t || e.interrupted) return;
      // (the voice's own order first: its acknowledgment is the app's; a question answers itself)
      const own = t.tools.find(x => !x.error && OWN_ORDERS.has(x.name));
      const routed = own ?? t.tools.find(x => !x.error && x.name !== 'details');
      // the model's words, trimmed to the rules (terse.js); unprompted ones dropped; none for its own orders
      let line = t.text && !own ? replyOf({ text: t.text, cause: t.cause, routed: !!routed, scrub: (x) => this.scrub(x) }) : null;
      if (t.text && !line) this.logReply({ t, text: t.text, shown: null });
      // (the voice's own language when what was heard did not tell)
      if (line && !this.heardLang) { const l = detectLang(line); if (l) this.lang = l; }
      if (line) { this.show(line); this.logReply({ t, text: t.text, shown: line }); return; }
      // routed without a word (or only narration): the app's acknowledgment, one per order, in the player's language,
      // which the words' transcript tells (it often lands after the turn: waited for, briefly)
      if (t.cause === 'utterance' && routed?.ack) {
        this.flushAck();
        this.pendingAck = { make: routed.ack, t, cancel: d.later(() => this.flushAck(), ACK_WAIT_MS) };
        if (this.lastHeardAt >= this.heardStartAt) this.flushAck();
      }
    });
    s.on('toolCall', (e) => this.tool(e));
    s.on('close', () => { if (this.session === s && this.state === 'live') this.stop(s.pc && s.pc.connectionState !== 'connected' ? ENDED.lost : ENDED.hangup); });
  }

  /** The model told when the player's language changed (a system note), so its own replies follow it: the session's
   *  instructions start in English. */
  tellLang() {
    const s = this.session;
    if (!s?.ready || this.lang === (this.toldLang ?? 'en')) return;
    this.toldLang = this.lang;
    (s.sendNote ?? s.sendContext).call(s, langNote(this.lang));
  }

  /** A reply with no ids, tiles or JSON: places in words from the game now, in the player's language (places.js). */
  scrub(text) {
    let h = null;
    try { h = (this.d.game.fresh ?? this.d.game.header)(); } catch { /* no header: unknown places drop */ }
    return scrubIds(text, { places: placesOf(h), lang: this.lang });
  }

  /** The waiting acknowledgment shown, in the player's language as now known. */
  flushAck() {
    const p = this.pendingAck;
    if (!p) return;
    this.pendingAck = null;
    p.cancel?.();
    const line = p.make(this.lang);
    if (line) { this.show(line); this.logReply({ t: p.t, text: p.t.text, shown: line }); }
  }

  /** A line in the bubble (the voice's reply, the app's acknowledgment or a warning). Never kept for the echo guard:
   *  it is read, not heard (the guard still drops the announcer's words). */
  show(text, { warning = false, place = null } = {}) {
    // (a warning's place as a tile, for its minimap ping: a mine role or a landmark the header knows)
    let tile = null;
    if (warning && place) { try { const p = placeOf(this.d.game.header(), place.replace(/^near /, '')); if (p) tile = [p.tx, p.ty]; } catch { /* no header */ } }
    this.d.show?.(text, { warning, place, tile });
  }

  /** An app line (a warning): shown at once, no model call (speech in, text out). */
  say(text, o = {}) { this.show(text, o); }

  /** What each turn showed, for the measures (the debug handle's `replies`): its cause, its words, the time from the
   *  end of the player's speech to the first text and to the line shown. The last 60. */
  logReply({ t = null, text, shown, warning = false }) {
    const now = this.d.now(), words = (x) => x ? x.split(/\s+/).filter(Boolean).length : 0;
    this.log = [...this.log, { cause: warning ? 'warning' : t?.cause ?? 'none',
      prompted: !warning && (t?.cause === 'utterance' || t?.cause === 'answer'), warning,
      text: String(text ?? '').slice(0, 200), shown, words: words(shown), lang: this.lang,
      firstMs: t?.endAt != null && t.firstAt != null ? Math.round(t.firstAt - t.endAt) : null,
      shownMs: t?.endAt != null && shown ? Math.round(now - t.endAt) : null }].slice(-60);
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
      try { r = details(args ?? {}, (d.game.fresh ?? d.game.header)(), d.game.status(), this.rules()); } catch { r = { error: 'not known right now' }; }
      // (the language to answer in, in the item nearest the answer: the session's note alone was not enough live)
      if (this.lang !== 'en') r = { ...r, reply_in: LANG_NAMES[this.lang] };
      s.sendToolResult(id, name, r);
      // (the session never answers a tool result by itself: asked to, with the answer it now has, in the player's
      // language: their words' transcript has mostly come by now)
      this.tellLang();
      this.cause = 'answer'; s.respond({ audio: false });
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
    // (each order's acknowledgment, made when shown: in the player's language then, and saying what really happened)
    if (c.kind === 'stop') {
      result = this.gate.stop(now);
      record.ack = (lang) => result.status === 'ok' ? linesFor(lang).stop : linesFor(lang).failed;
    } else if (c.kind === 'cancel_last') {
      result = this.gate.cancelLast(now);
      record.ack = (lang) => result.status === 'ok' ? linesFor(lang).cancel : linesFor(lang).nothing;
    } else if (c.kind === 'train' || c.kind === 'hold' || c.kind === 'your_turn') {
      const dl = directLines(c, { header: d.game.header(), unitTile: (uid) => d.game.unitTile(uid), nextId: () => this.nextDirectId(), lang: this.lang });
      const r = dl.error ? { status: 'error', results: [dl.error], items: [] }
        : this.gate.editQueue({ lines: dl.lines, epoch: this.respondEpoch ?? this.gate.epoch, key: `v-${id}`, order: true, at: now, what: c.kind });
      record.ack = (lang) => {
        if (dl.say) return dl.say; // (a unit not ours, refused in the voice's words)
        if (r.status !== 'ok') return linesFor(lang).failed;
        const say = linesFor(lang);
        return c.kind === 'train' ? say.train(c.n, gameName(c.unit)) : c.kind === 'hold' ? say.hold : say.resume;
      };
      result = { status: r.status, results: r.results };
    } else {
      const sent = d.loop.typed(c.order, { spoken: true });
      result = sent ? { status: 'dispatched' } : { status: 'refused', why: 'not connected right now' };
      record.ack = (lang) => sent ? ackFor(c.order, lang) : linesFor(lang).failed;
    }
    s.sendToolResult(id, name, result);
  }

  /** The rules the details tool answers from: the page's tables (`d.tables()`, the engine's UNITS, BUILDINGS, UPGRADES
   *  and FACTIONS), made into the rules book once. */
  rules() { return this.book ??= this.d.tables ? rulesBook(this.d.tables()) : null; }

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
    const w = warnings.length ? this.policy.warn(warnings, now, this.lang) : null;
    if (w && this.session?.ready) { this.say(w.text, { warning: true, place: w.places?.[0] ?? null }); this.logReply({ text: w.text, shown: w.text, warning: true }); }
  }

  tick() {
    const s = this.session;
    if (!s?.ready) return;
    this.pump.tick(this.d.now(), { busy: s.busy || s.responding, speaking: this.hearing });
  }
}
