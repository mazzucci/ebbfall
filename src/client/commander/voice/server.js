// The server side of the OpenAI Realtime voice, shared: the relay's Worker and Durable Object (site/commander/) import
// it, and so does the local runner (claude/commander-voice/). Plain JavaScript over fetch and an injected WebSocket class,
// no DOM, so a Cloudflare Worker runs it as it is.
//
// - voiceSessionConfig: the session config every call is created with (the same instructions, tools and audio settings
//   the runner tested: voice-tools.js and direct.js, openai-realtime.js `realtimeSession`).
// - createCall: the Worker's half of the WebRTC handshake. The browser posts its SDP offer to the Worker; the Worker
//   creates the call with the server key (POST /v1/realtime/calls, multipart: sdp and session) and returns the answer
//   SDP; the call id comes from the Location header. The browser never sees a key, and no client secret is minted (a
//   client secret could open several sessions and override its config: it is not a cap).
// - Sideband: the per-game Durable Object's socket on that call (wss://api.openai.com/v1/realtime?call_id=...), opened
//   through an injected connect (workerConnect in a Worker, nodeConnect with `ws`). It meters every response's and
//   transcription's usage and hangs up at the game's cap (POST /v1/realtime/calls/{id}/hangup, retried with backoff);
//   a lost socket reconnects once, then hangs up. Audio still flows browser to OpenAI directly.
// - Prices: a model with no price is refused (priceOf), never metered as free.
// - Prices: per 1M tokens, from developers.openai.com/api/docs/pricing (Dec 15, 2026).
import { realtimeSession } from './openai-realtime.js';
import { voiceConfig } from './voice-tools.js';

/** The Realtime session config for a voice commander call: `direct` (default on) gives the voice its own four
 *  orders, `answers` (default on) the details tool for questions, `sides` (sides.js `sidesFor(data, us, them)`) both
 *  sides named in its instructions; `eagerness` 'low' by default (semantic voice detection slow to end a turn: a
 *  player over a battle's sound is let finish, and a burst of noise is less often taken for a turn of its own); the
 *  rest as realtimeSession takes them (vad, noise, silenceMs; voice and model). */
export function voiceSessionConfig({ direct = true, answers = true, sides = null, voice, model, eagerness = 'low', ...opts } = {}) {
  return realtimeSession({ ...voiceConfig({ direct, answers, sides }), voice, model }, { eagerness, ...opts });
}

export const API = 'https://api.openai.com';
export const PRICES = {
  'gpt-realtime-2.1-mini': { textIn: 0.60, textCached: 0.06, textOut: 2.40, audioIn: 10.00, audioCached: 0.30, audioOut: 20.00 },
  'gpt-realtime-2.1': { textIn: 4.00, textCached: 0.40, textOut: 24.00, audioIn: 32.00, audioCached: 0.40, audioOut: 64.00 },
};

/** An Error for OpenAI's refusal: its HTTP status and, from its JSON body when there is one, its error's code, type and
 *  message (what a log line may carry: never a header or the request). */
async function openaiError(what, r) {
  let body = {};
  try { body = JSON.parse(await r.text())?.error ?? {}; } catch { /* not JSON */ }
  return Object.assign(Error(`${what}: ${r.status}`), { status: r.status, code: body.code ?? null, type: body.type ?? null,
    detail: typeof body.message === 'string' ? body.message : '' });
}

/** The Worker: the browser's SDP offer in, the answer SDP and the call id out. */
export async function createCall({ sdp, session, apiKey, api = API, fetch = globalThis.fetch }) {
  if (!apiKey) throw Error('createCall: the server key (a Worker secret), never the browser\'s');
  const fd = new FormData();
  fd.set('sdp', sdp);
  fd.set('session', JSON.stringify(session));
  const r = await fetch(`${api}/v1/realtime/calls`, { method: 'POST', body: fd, headers: { Authorization: `Bearer ${apiKey}` } });
  if (!r.ok) throw await openaiError('createCall', r);
  const location = r.headers.get('Location') ?? r.headers.get('location') ?? '';
  return { answer: await r.text(), callId: location.split('/').pop() || null };
}

export async function hangup({ callId, apiKey, api = API, fetch = globalThis.fetch }) {
  const r = await fetch(`${api}/v1/realtime/calls/${encodeURIComponent(callId)}/hangup`, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` } });
  return r.ok;
}

/** Input transcription (gpt-4o-mini-transcribe): per 1M tokens, or per minute when reported as a duration. */
export const TRANSCRIBE = { audioIn: 3.00, textIn: 1.25, textOut: 5.00, perMinute: 0.003 };

/** A model's prices; a model with none is refused (never charged as free). */
export function priceOf(model) {
  const p = PRICES[model];
  if (!p) throw Error(`no price for "${model}" (priced: ${Object.keys(PRICES).join(', ')}): add it before using it`);
  return p;
}

/** Dollars of one response.done's usage (or a transcription's: `{transcription}`). Cached tokens are billed at the
 *  cached rate, split by modality as reported (`cached_tokens_details`), else counted as audio first (the conservative
 *  choice: cached audio is the dearer). Throws for a model with no price. */
export function usageCost(u, model = 'gpt-realtime-2.1-mini') {
  if (u?.transcription) {
    const t = u.transcription;
    if (t.type === 'duration') return (t.seconds ?? 0) / 60 * TRANSCRIBE.perMinute;
    const d = t.input_token_details ?? {};
    return ((d.audio_tokens ?? t.input_tokens ?? 0) * TRANSCRIBE.audioIn + (d.text_tokens ?? 0) * TRANSCRIBE.textIn
      + (t.output_tokens ?? 0) * TRANSCRIBE.textOut) / 1e6;
  }
  const p = priceOf(model);
  if (!u) return 0;
  const inD = u.input_token_details ?? {}, outD = u.output_token_details ?? {};
  const cached = inD.cached_tokens ?? 0;
  const cachedAudio = inD.cached_tokens_details?.audio_tokens ?? Math.min(cached, inD.audio_tokens ?? 0);
  const cachedText = inD.cached_tokens_details?.text_tokens ?? cached - cachedAudio;
  const audioIn = Math.max(0, (inD.audio_tokens ?? 0) - cachedAudio), textIn = Math.max(0, (inD.text_tokens ?? 0) - cachedText);
  return (audioIn * p.audioIn + cachedAudio * p.audioCached + textIn * p.textIn + cachedText * p.textCached
    + (outD.audio_tokens ?? 0) * p.audioOut + (outD.text_tokens ?? 0) * p.textOut) / 1e6;
}

/** `connect` for a Cloudflare Worker or Durable Object: an outgoing WebSocket is a fetch with an Upgrade header, accepted. */
export function workerConnect(fetch = globalThis.fetch) {
  return async (url, headers) => {
    const r = await fetch(url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), { headers: { Upgrade: 'websocket', ...headers } });
    const ws = r.webSocket;
    if (!ws) throw await openaiError('sideband', r);
    ws.accept();
    return ws;
  };
}

/** `connect` for Node: the `ws` package's WebSocket (it takes headers), resolved once open. */
export function nodeConnect(WebSocket) {
  return (url, headers) => new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (e) => reject(Error(`sideband: ${e?.message ?? 'socket error'}`)), { once: true });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * The Durable Object's sideband on one call: meters each response's usage and each input transcription, and hangs up
 * once the game's spend reaches `capUsd`. If its socket fails or closes unexpectedly it reconnects once, then hangs the
 * call up: a call nobody meters is not left running. A hangup is retried with backoff until it succeeds, then a response
 * it cut short gets up to `drainMs` to report its usage before the socket closes; a final failure goes to `onEnd`
 * ({why: 'hangup failed'}).
 *   connect(url, headers) -> Promise<socket>: an open socket with addEventListener and close (workerConnect, nodeConnect)
 *   opened: resolves once connected, rejects if it can't connect (the call is hung up then)
 *   onUsage({spent, responses}), onEnd({why: 'cap'|'lost'|'closed'|'hangup failed', spent})
 */
export class Sideband {
  constructor({ callId, apiKey, capUsd = 1, model = 'gpt-realtime-2.1-mini', api = API, host = 'wss://api.openai.com', connect,
    fetch = globalThis.fetch, onUsage = () => {}, onEnd = () => {}, reconnects = 1, hangupTries = 6, backoffMs = 500, drainMs = 2000 }) {
    priceOf(model); // (an unpriced model would meter as free: refused before the call is watched)
    if (typeof connect !== 'function') throw Error('Sideband: pass connect(url, headers) (workerConnect or nodeConnect)');
    Object.assign(this, { callId, apiKey, capUsd, model, api, host, connect, fetch, onUsage, onEnd, reconnects, hangupTries, backoffMs, drainMs });
    this.inflight = new Set(); // (responses created and not yet done: their usage still to come)
    this.spent = 0;
    this.responses = 0;
    this.ended = null;
    this.closing = false;
    this.url = `${host}/v1/realtime?call_id=${encodeURIComponent(callId)}`;
    this.opened = this.open().catch(async (e) => {
      await this.hangupCall('lost');
      throw e;
    });
    this.opened.catch(() => {}); // (the caller awaits it; an unhandled rejection must not crash a Worker)
  }

  async open() {
    const ws = await this.connect(this.url, { Authorization: `Bearer ${this.apiKey}` });
    this.ws = ws;
    this.opens = (this.opens ?? 0) + 1;
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      if (m.type === 'response.created' && m.response?.id) this.inflight.add(m.response.id);
      if (m.type === 'response.done') { this.inflight.delete(m.response?.id); if (!this.inflight.size) this.drained?.(); }
      if (m.type === 'response.done' && m.response?.usage) this.meter(m.response.usage);
      if (m.type === 'conversation.item.input_audio_transcription.completed' && m.usage) this.meter({ transcription: m.usage });
    });
    const lost = () => { if (ws === this.ws) this.drained?.(); if (ws === this.ws && !this.closing && !this.ended) this.lost(); };
    ws.addEventListener('close', lost);
    ws.addEventListener('error', lost);
    return ws;
  }

  /** The socket went away while the call may still run: once more, else hang up. */
  async lost() {
    this.ws = null;
    if (this.reconnects-- > 0) {
      try { await this.open(); return; } catch { /* hang up below */ }
    }
    await this.hangupCall('lost');
  }

  meter(usage) {
    if (!usage.transcription) this.responses++;
    this.spent += usageCost(usage, this.model);
    this.onUsage({ spent: this.spent, responses: this.responses });
    if (this.spent >= this.capUsd && !this.ended) this.hangupCall('cap');
  }

  /** Hang the call up, retrying with backoff until OpenAI confirms; then end. */
  async hangupCall(why) {
    if (this.ended) return;
    this.ended = why;
    for (let i = 0; i < this.hangupTries; i++) {
      try { if (await hangup({ callId: this.callId, apiKey: this.apiKey, api: this.api, fetch: this.fetch })) break; } catch { /* retried */ }
      if (i === this.hangupTries - 1) { this.ended = 'hangup failed'; break; }
      await sleep(this.backoffMs * 2 ** i);
    }
    await this.drain();
    this.closing = true;
    try { this.ws?.close(1000, 'done'); } catch { /* closed */ }
    this.onEnd({ why: this.ended, spent: this.spent });
  }

  /** A response cut short by the hang-up still reports its usage (response.done): waited for, up to drainMs. */
  async drain() {
    if (!this.ws || !this.inflight.size || !(this.drainMs > 0)) return;
    await new Promise(r => {
      const t = setTimeout(r, this.drainMs);
      this.drained = () => { clearTimeout(t); r(); };
    });
    this.drained = null;
  }

  /** The game ended: stop watching (the call ends with the browser's side). */
  close() {
    this.closing = true;
    if (!this.ended) { this.ended = 'closed'; this.onEnd({ why: 'closed', spent: this.spent }); }
    try { this.ws?.close(1000, 'done'); } catch { /* closed */ }
  }
}
