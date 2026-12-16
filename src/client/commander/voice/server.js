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
// - Sideband: the per-game Durable Object's socket on that call (wss://api.openai.com/v1/realtime?call_id=...). It
//   meters usage from each response.done and hangs up at the game's cap (POST /v1/realtime/calls/{id}/hangup). Audio
//   still flows browser to OpenAI directly.
// - Prices: per 1M tokens, from developers.openai.com/api/docs/pricing (Dec 15, 2026).
import { realtimeSession } from './openai-realtime.js';
import { voiceConfig } from './voice-tools.js';

/** The Realtime session config for a voice commander call: `direct` (default on) gives the voice its own four
 *  orders; the rest as realtimeSession takes them (vad, eagerness, noise, silenceMs; voice and model). */
export function voiceSessionConfig({ direct = true, voice, model, ...opts } = {}) {
  return realtimeSession({ ...voiceConfig({ direct }), voice, model }, opts);
}

export const API = 'https://api.openai.com';
export const PRICES = {
  'gpt-realtime-2.1-mini': { textIn: 0.60, textCached: 0.06, textOut: 2.40, audioIn: 10.00, audioCached: 0.30, audioOut: 20.00 },
  'gpt-realtime-2.1': { textIn: 4.00, textCached: 0.40, textOut: 24.00, audioIn: 32.00, audioCached: 0.40, audioOut: 64.00 },
};

/** The Worker: the browser's SDP offer in, the answer SDP and the call id out. */
export async function createCall({ sdp, session, apiKey, api = API, fetch = globalThis.fetch }) {
  if (!apiKey) throw Error('createCall: the server key (a Worker secret), never the browser\'s');
  const fd = new FormData();
  fd.set('sdp', sdp);
  fd.set('session', JSON.stringify(session));
  const r = await fetch(`${api}/v1/realtime/calls`, { method: 'POST', body: fd, headers: { Authorization: `Bearer ${apiKey}` } });
  if (!r.ok) throw Error(`createCall: ${r.status}`);
  const location = r.headers.get('Location') ?? r.headers.get('location') ?? '';
  return { answer: await r.text(), callId: location.split('/').pop() || null };
}

export async function hangup({ callId, apiKey, api = API, fetch = globalThis.fetch }) {
  const r = await fetch(`${api}/v1/realtime/calls/${encodeURIComponent(callId)}/hangup`, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` } });
  return r.ok;
}

/** Input transcription (gpt-4o-mini-transcribe): per 1M tokens, or per minute when reported as a duration. */
export const TRANSCRIBE = { audioIn: 3.00, textIn: 1.25, textOut: 5.00, perMinute: 0.003 };

/** Dollars of one response.done's usage (or a transcription's: `{transcription}`). Cached tokens are billed at the cached rate, split by modality as reported
 *  (`cached_tokens_details`), else counted as audio first (the conservative choice: cached audio is the dearer). */
export function usageCost(u, model = 'gpt-realtime-2.1-mini') {
  if (u?.transcription) {
    const t = u.transcription;
    if (t.type === 'duration') return (t.seconds ?? 0) / 60 * TRANSCRIBE.perMinute;
    const d = t.input_token_details ?? {};
    return ((d.audio_tokens ?? t.input_tokens ?? 0) * TRANSCRIBE.audioIn + (d.text_tokens ?? 0) * TRANSCRIBE.textIn
      + (t.output_tokens ?? 0) * TRANSCRIBE.textOut) / 1e6;
  }
  const p = PRICES[model];
  if (!p || !u) return 0;
  const inD = u.input_token_details ?? {}, outD = u.output_token_details ?? {};
  const cached = inD.cached_tokens ?? 0;
  const cachedAudio = inD.cached_tokens_details?.audio_tokens ?? Math.min(cached, inD.audio_tokens ?? 0);
  const cachedText = inD.cached_tokens_details?.text_tokens ?? cached - cachedAudio;
  const audioIn = Math.max(0, (inD.audio_tokens ?? 0) - cachedAudio), textIn = Math.max(0, (inD.text_tokens ?? 0) - cachedText);
  return (audioIn * p.audioIn + cachedAudio * p.audioCached + textIn * p.textIn + cachedText * p.textCached
    + (outD.audio_tokens ?? 0) * p.audioOut + (outD.text_tokens ?? 0) * p.textOut) / 1e6;
}

/**
 * The Durable Object's sideband on one call: meters each response's usage and hangs up once the game's spend reaches
 * `capUsd`. `onUsage` sees the running total (to store it with the game); `onEnd` the reason it ended.
 */
export class Sideband {
  constructor({ callId, apiKey, capUsd = 1, model = 'gpt-realtime-2.1-mini', api = API, host = 'wss://api.openai.com', WebSocket,
    fetch = globalThis.fetch, onUsage = () => {}, onEnd = () => {} }) {
    Object.assign(this, { callId, apiKey, capUsd, model, api, host, fetch, onUsage, onEnd });
    this.spent = 0;
    this.responses = 0;
    this.ended = null;
    this.ws = new WebSocket(`${host}/v1/realtime?call_id=${encodeURIComponent(callId)}`, { headers: { Authorization: `Bearer ${apiKey}` } });
    this.ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (m.type === 'response.done' && m.response?.usage) this.meter(m.response.usage);
    };
    this.ws.onclose = () => this.end('closed');
    this.opened = new Promise(r => { this.ws.onopen = r; });
  }

  meter(usage) {
    this.responses++;
    this.spent += usageCost(usage, this.model);
    this.onUsage({ spent: this.spent, responses: this.responses });
    if (this.spent >= this.capUsd && !this.ended) {
      this.end('cap');
      hangup({ callId: this.callId, apiKey: this.apiKey, api: this.api, fetch: this.fetch }).catch(() => {});
    }
  }

  end(why) {
    if (this.ended) return;
    this.ended = why;
    this.onEnd({ why, spent: this.spent });
  }

  close() { try { this.ws.close(1000, 'done'); } catch { /* closed */ } }
}
