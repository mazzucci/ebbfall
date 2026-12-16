// A live game's voice call (the game object's, do.js): OpenAI Realtime over WebRTC between the browser and OpenAI, made
// here with the server key, watched here over a sideband socket on the same call. The browser hears and speaks; it
// handles the voice's tool calls itself (its gate: dispatch_order as a spoken typed turn on the game socket, the four
// direct orders as plan lines); this side only pays, caps and ends the call.
//
// - Start: a live game on this object; the player's voice spend today under COMMANDER_VOICE_DAY_USD; the call's
//   allowance (COMMANDER_VOICE_GAME_USD, or what is left of the day) reserved in the month's budget before OpenAI is
//   asked (budget.js: so the month's cap holds whatever happens to this object); the call made with the voice's own
//   session config (realtime.js); its record stored (call id, reservation, allowance, spend so far, deadline).
// - Sideband: each response.done and each transcription's usage metered at the Realtime prices into the record; the
//   call hung up once its spend reaches its allowance. A session.updated naming another model (the browser can send
//   one) hangs up too: the call is priced and capped as the model it was made with.
// - Hang-up (POST /v1/realtime/calls/{id}/hangup): at the cap, the game's end, a new game or call, sign-out or delete,
//   the kill switch, the owner-only stage refusing the player, its deadline (COMMANDER_VOICE_MINUTES from the start:
//   OpenAI documents no session-length setting at creation, so the deadline is ours, set then and kept by the alarm).
//   The reservation is then settled at what was metered, and the player's day spend grows by it.
// - Eviction: the record is in storage, the alarm comes every TICK_MS while a call is live, and a tick finds no socket
//   (a new instance after an eviction) and joins the sideband again; a call that will not take a sideband three times
//   is hung up. Spend metered before an eviction is in the record; a reservation never settled is charged in full
//   (budget.js), never lost.
import { call } from './rpc.js';
import { API, WS_HOST, PRICES, createCall, hangup, usageCost, voiceSession, workerConnect } from './realtime.js';
import { scrub } from './scrub.js';

export const TICK_MS = 30000;
const REJOIN_TRIES = 3;
const HANGUP_BACKOFF = [0, 500, 1500]; // (a hang-up that fails is tried again; then the alarm keeps trying)
const MAX_SDP = 32 * 1024;

const answer = (status, body, headers = {}) => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'Content-Type': typeof body === 'string' ? 'application/sdp' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

export class VoiceCalls {
  /**
   * `storage`: the game object's; `s`: settings(env); `budget`, `player`: the objects' stubs; `trace`: the tracer or
   * null; `gate()`: why the player may not go on (`auth`, `notopen`) or null; `deps`: `{fetch, api, host, connect,
   * now}` (OpenAI's fetch and hosts, the sideband's connect(url, headers) -> socket; the tests' fake).
   */
  constructor({ storage, s, budget, player, trace = null, gate = async () => null, deps = {} }) {
    Object.assign(this, { storage, s, budget, player, trace, gate });
    this.fetch = deps.fetch ?? ((...a) => fetch(...a));
    this.api = deps.api ?? API;
    this.host = deps.host ?? WS_HOST;
    this.connect = deps.connect ?? workerConnect();
    this.now = deps.now ?? (() => Date.now());
    this.ws = null;
    this.chain = Promise.resolve();
  }

  async record() { return (await this.storage.get('voice')) ?? null; }

  /** A voice call for this live game: the browser's SDP offer in; `{status, body, headers}` out (the answer SDP and
   *  Location, or a JSON error). `game`: the game's id; `root`: its trace span. */
  async start({ sdp, game, root = null }) {
    const v = this.s.voice;
    if (typeof sdp !== 'string' || !sdp.startsWith('v=') || sdp.length > MAX_SDP) return answer(400, { error: 'bad-request', message: 'An SDP offer.' });
    // (a model with no price cannot be capped: refused before anything is spent)
    if (!PRICES[v.model]) return answer(503, { error: 'off', message: 'The voice is not set up (no price for its model).' });
    if (await this.record()) await this.hangup('replaced');
    const today = (await call(this.player, 'voice', {}))?.usd ?? 0;
    const allowance = Math.min(v.gameUsd, v.dayUsd - today);
    if (!(allowance > 0.001)) return answer(429, { error: 'limit', message: "Today's voice time is used up. More tomorrow." });
    const id = 'voice-' + crypto.randomUUID();
    const held = await call(this.budget, 'reserve', { id, usd: allowance });
    if (!held.ok) return answer(held.code === 'off' ? 503 : 429, { error: held.code, message: held.code === 'off' ? 'The commander is switched off for now.' : "The commander is resting: this month's budget is spent." });
    let made;
    try {
      made = await createCall({ sdp, session: voiceSession(v.model), apiKey: v.key, api: this.api, fetch: this.fetch });
    } catch {
      await call(this.budget, 'settle', { id, usd: 0 }).catch(() => {});
      return answer(502, { error: 'model', message: 'The voice could not start: try again.' });
    }
    if (!made.callId) {
      await call(this.budget, 'settle', { id, usd: 0 }).catch(() => {});
      return answer(502, { error: 'model', message: 'The voice could not start: try again.' });
    }
    const now = this.now();
    const rec = { callId: made.callId, id, allowance, spent: 0, started: now, deadline: now + v.minutes * 60000, model: v.model, game, root,
      span: this.trace && root ? this.trace.voiceCall(root, { game, model: v.model }) : null };
    await this.storage.put('voice', rec);
    await this.join(rec).catch(() => {}); // (a sideband that will not open now: the next tick tries again)
    return answer(201, made.answer, { Location: `/api/commander/voice/call/${made.callId}` });
  }

  /** The sideband on the record's call. */
  async join(rec) {
    const ws = await this.connect(`${this.host}/v1/realtime?call_id=${encodeURIComponent(rec.callId)}`, { Authorization: `Bearer ${this.s.voice.key}` });
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      this.chain = this.chain.then(() => this.event(m)).catch(() => {});
    });
    // an unexpected close or error while this object lives: joined again at once, else the call hung up (a gap would
    // let replies go unmetered); an eviction runs no handler: the alarm joins again
    const lost = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.chain = this.chain.then(() => this.lost()).catch(() => {});
    };
    ws.addEventListener('close', lost);
    ws.addEventListener('error', lost);
    return ws;
  }

  async lost() {
    const rec = await this.record();
    if (!rec || this.ws) return;
    try { await this.join(rec); } catch { await this.hangup('closed'); }
  }

  /** One event of the call. */
  async event(m) {
    const rec = await this.record();
    if (!rec) return;
    if (m.type === 'response.done' && m.response?.usage) {
      const said = (m.response.output ?? []).flatMap(o => o.content ?? []).map(c => c.transcript ?? c.text ?? '').filter(Boolean).join(' ');
      await this.meter(rec, usageCost(m.response.usage, rec.model), { kind: 'reply', text: said, usage: m.response.usage });
    } else if (m.type === 'conversation.item.input_audio_transcription.completed') {
      const cost = m.usage ? usageCost({ transcription: m.usage }) : 0;
      await this.meter(rec, cost, { kind: 'heard', text: m.transcript ?? '' });
    } else if (m.type === 'session.updated' && m.session?.model && m.session.model !== rec.model) {
      await this.hangup('model');
    }
  }

  /** Spend metered, kept, traced; the call hung up at its allowance, or when the player may no longer go on. */
  async meter(rec, cost, { kind, text, usage }) {
    rec.spent += cost;
    await this.storage.put('voice', rec);
    if (this.trace && rec.root && rec.span) {
      // (transcripts only, never audio; scrubbed by the tracer)
      this.trace.voiceEvent(rec.root, rec.span, { game: rec.game, kind, text: scrub(String(text).slice(0, 2000)), usd: cost, usage, at: this.now() });
    }
    if (rec.spent >= rec.allowance) return this.hangup('cap');
    const why = await this.gate().catch(() => null);
    if (why) return this.hangup(why);
    if (this.s.off) return this.hangup('off');
  }

  /** End the call, if any: OpenAI told, the sideband closed, the reservation settled at the spend, the day's grown. */
  async hangup(why) {
    const rec = await this.record();
    if (!rec) return null;
    await this.storage.delete('voice'); // (first: a second hang-up finds nothing)
    const ws = this.ws;
    this.ws = null; // (closing it ourselves: not a lost sideband)
    if (!(await this.tellOpenAI(rec.callId))) await this.storage.put('hangup', { callId: rec.callId, until: rec.deadline + 3600000 });
    try { ws?.close(1000, why); } catch { /* closed */ }
    try { await call(this.budget, 'settle', { id: rec.id, usd: rec.spent }); } catch { /* the reservation stands, charged later */ }
    try { await call(this.player, 'voice', { add: rec.spent }); } catch { /* best effort */ }
    if (this.trace && rec.root && rec.span) this.trace.voiceEnd(rec.root, rec.span, { why, usd: rec.spent, end: this.now() });
    return why;
  }

  /** OpenAI told the call is over, tried again with a back-off: whether it took. */
  async tellOpenAI(callId) {
    for (const ms of HANGUP_BACKOFF) {
      if (ms) await new Promise(r => setTimeout(r, ms));
      try { if (await hangup({ callId, apiKey: this.s.voice.key, api: this.api, fetch: this.fetch })) return true; } catch { /* again */ }
    }
    return false;
  }

  /** The alarm's check while a call is live: its deadline, the kill switch, the player's gate, the sideband (joined
   *  again after an eviction); and a hang-up OpenAI has not taken yet, tried again. The next check's time, or null. */
  async tick() {
    const pending = await this.storage.get('hangup');
    if (pending) {
      if ((await this.tellOpenAI(pending.callId)) || this.now() > pending.until) await this.storage.delete('hangup');
    }
    const rec = await this.record();
    if (!rec) return (await this.storage.get('hangup')) ? this.now() + TICK_MS : null;
    if (this.now() >= rec.deadline) { await this.hangup('deadline'); return null; }
    if (this.s.off || !this.s.voice.allowed) { await this.hangup('off'); return null; }
    const why = await this.gate().catch(() => null);
    if (why) { await this.hangup(why); return null; }
    if (!this.ws) {
      // (failures counted in the record: an eviction between tries forgets nothing)
      try {
        await this.join(rec);
        if (rec.rejoins) { rec.rejoins = 0; await this.storage.put('voice', rec); }
      } catch {
        rec.rejoins = (rec.rejoins ?? 0) + 1;
        if (rec.rejoins >= REJOIN_TRIES) { await this.hangup('gone'); return null; }
        await this.storage.put('voice', rec);
      }
    }
    return Math.min(this.now() + TICK_MS, rec.deadline);
  }
}

export { answer as voiceAnswer };
