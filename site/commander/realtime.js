// OpenAI's Realtime API as the relay uses it for the voice commander (moved here from the voice prototype's
// claude/commander-voice/server/realtime.mjs, the README's "Server side": site/commander/ is the relay's): the call's
// creation with the server key (the browser's SDP offer in, the answer out, the call id from Location), its hang-up,
// and what a response or a transcription costs. The session config is the voice's own (src/client/commander/voice/:
// realtimeSession, the voice tools and the four direct orders, their instructions), never a copy.
import { realtimeSession, OPENAI_REALTIME } from '../../src/client/commander/voice/openai-realtime.js';
import { VOICE_TOOLS, VOICE_INSTRUCTIONS } from '../../src/client/commander/voice/voice-tools.js';
import { DIRECT_TOOLS, DIRECT_INSTRUCTIONS } from '../../src/client/commander/voice/direct.js';

export const API = 'https://api.openai.com';
export const WS_HOST = 'wss://api.openai.com';
export const VOICE_MODEL = OPENAI_REALTIME.model;

/** USD per 1M tokens, from developers.openai.com/api/docs/pricing (Dec 15, 2026). */
export const PRICES = {
  'gpt-realtime-2.1-mini': { textIn: 0.60, textCached: 0.06, textOut: 2.40, audioIn: 10.00, audioCached: 0.30, audioOut: 20.00 },
  'gpt-realtime-2.1': { textIn: 4.00, textCached: 0.40, textOut: 24.00, audioIn: 32.00, audioCached: 0.40, audioOut: 64.00 },
};
/** Input transcription (gpt-4o-mini-transcribe): per 1M tokens, or per minute when reported as a duration. */
export const TRANSCRIBE = { audioIn: 3.00, textIn: 1.25, textOut: 5.00, perMinute: 0.003 };

/** The voice session: the voice's tools (stop, cancel_last, dispatch_order) and its four direct orders (stop, hold,
 *  train N X, your turn), their instructions, semantic voice detection at the default eagerness, noise reduction. */
export function voiceSession(model = VOICE_MODEL) {
  return realtimeSession({ model, instructions: VOICE_INSTRUCTIONS + DIRECT_INSTRUCTIONS, tools: [...VOICE_TOOLS, ...DIRECT_TOOLS] });
}

/** Dollars of one response.done's usage (or a transcription's: `{transcription}`). Cached tokens at the cached rate, split
 *  by modality as reported, else counted as audio first (the dearer). A model not listed: the dearest listed. */
export function usageCost(u, model = VOICE_MODEL) {
  if (u?.transcription) {
    const t = u.transcription;
    if (t.type === 'duration') return (t.seconds ?? 0) / 60 * TRANSCRIBE.perMinute;
    const d = t.input_token_details ?? {};
    return ((d.audio_tokens ?? t.input_tokens ?? 0) * TRANSCRIBE.audioIn + (d.text_tokens ?? 0) * TRANSCRIBE.textIn
      + (t.output_tokens ?? 0) * TRANSCRIBE.textOut) / 1e6;
  }
  const p = PRICES[model] ?? PRICES['gpt-realtime-2.1'];
  if (!u) return 0;
  const inD = u.input_token_details ?? {}, outD = u.output_token_details ?? {};
  const cached = inD.cached_tokens ?? 0;
  const cachedAudio = inD.cached_tokens_details?.audio_tokens ?? Math.min(cached, inD.audio_tokens ?? 0);
  const cachedText = inD.cached_tokens_details?.text_tokens ?? cached - cachedAudio;
  const audioIn = Math.max(0, (inD.audio_tokens ?? 0) - cachedAudio), textIn = Math.max(0, (inD.text_tokens ?? 0) - cachedText);
  // (no split reported: all input as audio, all output as audio, the dearer)
  const plainIn = inD.audio_tokens === undefined && inD.text_tokens === undefined ? Math.max(0, (u.input_tokens ?? 0) - cached) : 0;
  const plainOut = outD.audio_tokens === undefined && outD.text_tokens === undefined ? (u.output_tokens ?? 0) : 0;
  return (audioIn * p.audioIn + cachedAudio * p.audioCached + textIn * p.textIn + cachedText * p.textCached
    + (outD.audio_tokens ?? 0) * p.audioOut + (outD.text_tokens ?? 0) * p.textOut + plainIn * p.audioIn + plainOut * p.audioOut) / 1e6;
}

/** The call made with the server key: `{answer, callId}`. */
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

/** A Worker's outbound WebSocket with headers (the sideband's: the key in Authorization), as a WebSocket constructor
 *  cannot send them: an upgrade over fetch. */
export async function workerConnect(url, headers) {
  const res = await fetch(url.replace(/^wss:/, 'https:'), { headers: { ...headers, Upgrade: 'websocket' } });
  const ws = res.webSocket;
  if (!ws) throw Error(`sideband: ${res.status}`);
  ws.accept();
  return ws;
}
