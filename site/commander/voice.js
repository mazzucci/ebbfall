// A live game's voice call (the game object's, do.js): OpenAI Realtime over WebRTC between the browser and OpenAI, made
// here with the server key, watched here over a sideband socket on the same call. The browser hears and speaks; it
// handles the voice's tool calls itself (its gate: dispatch_order as a spoken typed turn on the game socket, the four
// direct orders as plan lines); this side only pays, caps and ends the call.
//
// - Start: a live game on this object; the player's voice spend today under COMMANDER_VOICE_DAY_USD; the call's
//   allowance (COMMANDER_VOICE_GAME_USD, or what is left of the day) reserved in the month's budget before OpenAI is
//   asked (budget.js: so the month's cap holds whatever happens to this object); the call made with the voice's own
//   session (server.js voiceSessionConfig); its record stored (call id, reservation, allowance, spend, deadline).
// - Sideband: the voice's own (server.js Sideband, connect: workerConnect): it meters each response.done and each
//   transcription at the Realtime prices, hangs up at the cap, reconnects once on an unexpected close and then hangs
//   up, retries a hang-up with a back-off. GameSideband adds what the game object needs: each reconnect's socket also
//   traced (transcripts only, never audio) and watched for a session.updated priced differently (another model,
//   transcription model or output modalities, more output tokens: the browser can send one; the call is priced and
//   capped as made, so it is hung up). Each metered amount goes
//   into the stored record at once, and the switches and the player's gate are checked then.
// - Hang-up: at the cap, the game's end, a new game or call, sign-out or delete, the kill switch, the owner-only stage
//   refusing the player, another model, a lost sideband, and the call's deadline (COMMANDER_VOICE_MINUTES from the
//   start: OpenAI documents no session-length setting at creation, so the deadline is ours, kept by the alarm). The
//   reservation is then settled at the spend, and the player's day grows by it. A hang-up OpenAI never took is kept
//   (its call id alone) and tried again by the alarm.
// - One at a time: a start (or a rejoin) holds a lock, in memory and as a marker in storage; a second start meanwhile
//   is refused, and a hang-up or a tick waits for it (a call being made is never left with no record).
// - Eviction: the record is in storage and the alarm comes every TICK_MS while a call is live (each tick marks the
//   sideband alive). A new instance rejoins at once on its first event (do.js wake; else the next tick): the time since
//   the sideband was last seen alive is charged at a rate above any real call's (gapRate), then a sideband opens with
//   what is left of the allowance (one that will not open: the call hung up). A reservation never settled is charged
//   in full (budget.js), never lost.
import { call } from './rpc.js';
import { API, WS_HOST, TRANSCRIBE, priceOf, createCall, hangup, usageCost, voiceSession, sidesOf, workerConnect } from './realtime.js';
import { Sideband } from '../../src/client/commander/voice/server.js';
import { scrub } from './scrub.js';

export const TICK_MS = 30000;
const START_MS = 60000; // (a start marker older than this: an instance that died mid-start)
const HANGUP_BACKOFF = [0, 500, 1500]; // (a hang-up told directly, tried again; then the alarm keeps trying)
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
    this.backoffMs = deps.backoffMs ?? 500;
    this.sideband = null;
    this.chain = Promise.resolve();
  }

  async record() { return (await this.storage.get('voice')) ?? null; }

  /** A voice call for this live game: the browser's SDP offer in; `{status, body, headers}` out (the answer SDP and
   *  Location, or a JSON error). `game`: the game's id; `root`: its trace span. */
  async start(args) {
    return this.locked(() => this.begin(args), () => answer(409, { error: 'busy', message: 'A voice call is already starting.' }));
  }
  /** `fn` alone on this object: a start or a rejoin, never two at once (two POSTs on one game would make two calls and
   *  keep one: the other unmetered). In memory for this instance, and a marker in storage before the first outgoing
   *  await for an instance that died mid-start (a marker older than START_MS is that). `busy()` when taken. */
  async locked(fn, busy) {
    if (this.starting) return busy();
    let release;
    this.starting = new Promise(r => { release = r; });
    let marked = false;
    try {
      const mark = await this.storage.get('voice-starting');
      if (mark && this.now() - mark.at < START_MS) return busy();
      await this.storage.put('voice-starting', { at: this.now() });
      marked = true;
      return await fn();
    } finally {
      if (marked) await this.storage.delete('voice-starting').catch(() => {});
      this.starting = null;
      release();
    }
  }
  async begin({ sdp, game, root = null, people = null, them = null }) {
    const v = this.s.voice;
    if (typeof sdp !== 'string' || !sdp.startsWith('v=') || sdp.length > MAX_SDP) return answer(400, { error: 'bad-request', message: 'An SDP offer.' });
    // (a model with no price cannot be capped: refused before anything is spent)
    if (!(() => { try { return priceOf(v.model); } catch { return null; } })()) return answer(503, { error: 'off', message: 'The voice is not set up (no price for its model).' });
    if (await this.record()) await this.end('replaced');
    const today = (await call(this.player, 'voice', {}))?.usd ?? 0;
    const allowance = Math.min(v.gameUsd, v.dayUsd - today);
    if (!(allowance > 0.001)) return answer(429, { error: 'limit', message: "Today's voice time is used up. More tomorrow." });
    const id = 'voice-' + crypto.randomUUID();
    const held = await call(this.budget, 'reserve', { id, usd: allowance });
    if (!held.ok) return answer(held.code === 'off' ? 503 : 429, { error: held.code, message: held.code === 'off' ? 'The commander is switched off for now.' : "The commander is resting: this month's budget is spent." });
    let made;
    try {
      made = await createCall({ sdp, session: voiceSession(v.model, sidesOf(people, them)), apiKey: v.key, api: this.api, fetch: this.fetch });
    } catch (e) {
      diagnose('call', e);
      await call(this.budget, 'settle', { id, usd: 0 }).catch(() => {});
      return answer(502, { error: 'model', message: 'The voice could not start: try again.' });
    }
    if (!made.callId) {
      diagnose('call', { status: 201, detail: 'no call id in Location' });
      await call(this.budget, 'settle', { id, usd: 0 }).catch(() => {});
      return answer(502, { error: 'model', message: 'The voice could not start: try again.' });
    }
    const now = this.now();
    const rec = { callId: made.callId, id, allowance, spent: 0, started: now, alive: now, deadline: now + v.minutes * 60000, model: v.model, game, root,
      span: this.trace && root ? this.trace.voiceCall(root, { game, model: v.model }) : null };
    await this.storage.put('voice', rec);
    // (a sideband that will not open has hung the call up: no call nobody meters)
    await this.join(rec);
    if (!(await this.record())) return answer(502, { error: 'model', message: 'The voice could not start: try again.' });
    return answer(201, made.answer, { Location: `/api/commander/voice/call/${made.callId}` });
  }

  /** The sideband on the record's call, with what is left of its allowance; resolves once open (a sideband that will
   *  not open has hung the call up, and finished it here). */
  async join(rec) {
    const base = rec.spent;
    const sb = new GameSideband({
      callId: rec.callId, apiKey: this.s.voice.key, capUsd: Math.max(0, rec.allowance - base), model: rec.model,
      api: this.api, host: this.host, connect: this.connect, fetch: this.fetch, hangupTries: 3, backoffMs: this.backoffMs,
      onUsage: ({ spent }) => { this.chain = this.chain.then(() => this.metered(sb, base + spent)).catch(() => {}); },
      onEnd: ({ why }) => { this.chain = this.chain.then(() => this.finish(sb, why)).catch(() => {}); },
    });
    sb.hook = (m) => { this.chain = this.chain.then(() => this.event(sb, m)).catch(() => {}); };
    this.sideband = sb;
    await sb.opened.catch((e) => diagnose('sideband', e));
    await this.chain;
    return sb;
  }

  /** What the call heard or said, traced (scrubbed, never audio); another model asked for: hung up. */
  async event(sb, m) {
    const rec = await this.record();
    if (!rec) return;
    if (m.type === 'response.done' && m.response?.usage) {
      const said = (m.response.output ?? []).flatMap(o => o.content ?? []).map(c => c.transcript ?? c.text ?? '').filter(Boolean).join(' ');
      this.traced(rec, 'reply', said, usageCost(m.response.usage, rec.model), m.response.usage);
    } else if (m.type === 'conversation.item.input_audio_transcription.completed') {
      this.traced(rec, 'heard', m.transcript ?? '', m.usage ? usageCost({ transcription: m.usage }) : 0, null);
    } else if (m.type === 'session.updated' && repriced(m.session, voiceSession(rec.model))) {
      await sb.hangupCall('model');
    } else if (m.type === 'response.created' && audioOut(m.response, voiceSession(rec.model))) {
      // (one response asking for audio in a text session: priced as another session, so hung up as one)
      await sb.hangupCall('model');
    }
  }

  traced(rec, kind, text, usd, usage) {
    if (this.trace && rec.root && rec.span) {
      this.trace.voiceEvent(rec.root, rec.span, { game: rec.game, kind, text: scrub(String(text).slice(0, 2000)), usd, usage, at: this.now() });
    }
  }

  /** The call's spend so far, kept at once; the switches and the player's gate checked. */
  async metered(sb, spent) {
    const rec = await this.record();
    if (!rec || rec.callId !== sb.callId) return;
    rec.spent = spent;
    rec.alive = this.now();
    await this.storage.put('voice', rec);
    if (sb.ended) return;
    if (this.s.off) return sb.hangupCall('off');
    const why = await this.gate().catch(() => null);
    if (why) return sb.hangupCall(why);
  }

  /** The call over (the sideband's end, whatever the reason): its record gone, the reservation settled at the spend,
   *  the player's day grown by it, the trace closed; a hang-up OpenAI never took kept for the alarm. */
  async finish(sb, why) {
    const rec = await this.record();
    if (this.sideband === sb) this.sideband = null;
    if (!rec || rec.callId !== sb.callId) return;
    await this.storage.delete('voice');
    if (why === 'hangup failed') await this.storage.put('hangup', { callId: rec.callId, until: rec.deadline + 3600000 });
    await this.settle(rec, why);
  }

  async settle(rec, why) {
    try { await call(this.budget, 'settle', { id: rec.id, usd: rec.spent }); } catch { /* the reservation stands, charged later */ }
    try { await call(this.player, 'voice', { add: rec.spent }); } catch { /* best effort */ }
    if (this.trace && rec.root && rec.span) this.trace.voiceEnd(rec.root, rec.span, { why, usd: rec.spent, end: this.now() });
  }

  /** End the call, if any, for `why` (the game's end, sign-out, the switches, the deadline...): through its sideband when
   *  one is open here, else (after an eviction, or a socket gone) told to OpenAI directly. */
  async hangup(why) {
    // (under the lock in memory, after a start or a rejoin: a call being made is ended once made, and a rejoin never
    // writes back a record this deleted; never refused, a dead start's marker or not)
    while (this.starting) await this.starting;
    let release;
    this.starting = new Promise(r => { release = r; });
    try { return await this.end(why); } finally { this.starting = null; release(); }
  }
  async end(why) {
    await this.chain;
    const rec = await this.record();
    if (!rec) return null;
    const sb = this.sideband;
    if (sb && sb.callId === rec.callId && !sb.ended) {
      await sb.hangupCall(why);
      await this.chain;
      return why;
    }
    // (no sideband live here: what went unmetered since it was last alive charged, as a rejoin would)
    this.chargeGap(rec);
    await this.storage.delete('voice');
    if (!(await this.tellOpenAI(rec.callId))) await this.storage.put('hangup', { callId: rec.callId, until: rec.deadline + 3600000 });
    await this.settle(rec, why);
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
    await this.starting;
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
    // (no sideband here: a new instance after an eviction, joined again; one that will not open hangs the call up)
    if (!this.sideband) await this.resume();
    else this.chain = this.chain.then(() => this.heartbeat(this.sideband)).catch(() => {});
    if (!(await this.record())) return (await this.storage.get('hangup')) ? this.now() + TICK_MS : null;
    return Math.min(this.now() + TICK_MS, rec.deadline);
  }
  /** The sideband seen alive: the time a gap after an eviction is counted from. */
  async heartbeat(sb) {
    const rec = await this.record();
    if (!rec || rec.callId !== sb.callId || sb.ended) return;
    rec.alive = this.now();
    await this.storage.put('voice', rec);
  }
  /** The time since the record's sideband was last seen alive charged at GAP_RATE, within the allowance; marked alive
   *  now (so a gap is charged once). */
  chargeGap(rec) {
    const now = this.now(), gap = Math.max(0, now - (rec.alive ?? rec.started)) / 1000;
    let rate;
    try { rate = gapRate(rec.model); } catch { rate = rec.allowance; } // (an unpriced model: the whole allowance)
    rec.spent = Math.min(rec.allowance, rec.spent + gap * rate);
    rec.alive = now;
  }
  /** A new instance (a deploy, an eviction) with a live call and no sideband: joined again at once, the time since the
   *  sideband was last seen alive charged at GAP_RATE (what went unmetered is never free; a gap that spends the
   *  allowance hangs the call up). Under the start lock: never alongside a start. */
  async resume() {
    return this.locked(async () => {
      const rec = await this.record();
      if (!rec || this.sideband) return null;
      this.chargeGap(rec);
      await this.storage.put('voice', rec);
      if (rec.spent >= rec.allowance) return this.end('cap');
      await this.join(rec);
      return null;
    }, () => null);
  }
}
/** Dollars a second a call may spend while nobody meters it: audio in and text out all the time (10 input and 20
 *  output tokens a second: the session writes text, never audio, as `repriced` holds it), the transcription, times
 *  three for the context billed again on each response. Above any real call's rate, so an estimated gap never
 *  undercounts. */
export function gapRate(model) {
  const p = priceOf(model);
  return 3 * (10 * p.audioIn + 20 * p.textOut) / 1e6 + TRANSCRIBE.perMinute / 60;
}
/** The same model, or its dated snapshot (OpenAI may echo `gpt-realtime-2.1-mini-2026-10-01` for the alias). */
const sameModel = (got, want) => got === want || (typeof got === 'string' && typeof want === 'string'
  && got.startsWith(want + '-') && /^\d{4}-\d{2}-\d{2}$/.test(got.slice(want.length + 1)));
/** Whether a session.updated priced differently from the call's own session: another model, transcription model or
 *  output modalities, or a higher max_output_tokens (each response's spend). Fields the event leaves out are not
 *  compared. */
export function repriced(got, want) {
  if (!got) return false;
  if (got.model !== undefined && !sameModel(got.model, want.model)) return true;
  const tm = got.audio?.input?.transcription?.model;
  if (tm !== undefined && !sameModel(tm, want.audio?.input?.transcription?.model)) return true;
  if (got.output_modalities !== undefined && JSON.stringify(got.output_modalities) !== JSON.stringify(want.output_modalities)) return true;
  const mo = got.max_output_tokens;
  if (mo !== undefined && !(typeof mo === 'number' && mo <= want.max_output_tokens)) return true;
  return false;
}
/** Whether a response writes audio that the call's own session does not (a text session: speech in, text out). */
export function audioOut(response, want) {
  const mods = response?.output_modalities;
  return Array.isArray(mods) && mods.includes('audio') && !(want.output_modalities ?? []).includes('audio');
}
/** One line for Workers observability when OpenAI refuses a call or its sideband: the HTTP status, OpenAI's error code
 *  and type, its message cut to 200 characters with anything key-like (masked keys too), any IP address, email or phone taken out. Never a header, the key, the SDP or
 *  anything the player said (none of them is in the error). */
export function diagnose(what, e) {
  // (keys, masked ones too: sk-proj-****abcd; IPv4, IPv6; then emails and phones: the scrubber would read an
  // address's or a key's digits as a phone number)
  const clean = (t) => scrub(String(t ?? '').replace(/Bearer\s+\S+/gi, 'Bearer [key]')
    .replace(/\b(sk|rk|ek)-[\w*.-]{3,}/g, '[key]').replace(/\*{3,}\w*/g, '[key]')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '[ip]').replace(/\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}\b/gi, '[ip]'))
    .replace(/[\r\n]+/g, ' ').slice(0, 200);
  const status = Number.isInteger(e?.status) ? e.status : 'none';
  console.error(`commander voice ${what} failed: status=${status} code=${clean(e?.code ?? '-')} type=${clean(e?.type ?? '-')} message=${clean(e?.detail ?? e?.message ?? '')}`);
}
export { answer as voiceAnswer };

/** The voice's Sideband, each socket it opens (the first and a reconnect's) also handed to `hook`. */
class GameSideband extends Sideband {
  async open() {
    const ws = await super.open();
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      this.hook?.(m);
    });
    return ws;
  }
}
