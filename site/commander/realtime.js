// OpenAI's Realtime API as the relay uses it for the voice commander: the shared server side
// (src/client/commander/voice/server.js, the voice's own: the session config with its tools and instructions, the
// call's creation with the server key, its hang-up, the prices), with what only the Worker needs: the sideband's host,
// a connect that can send the key (a Worker's WebSocket constructor takes no headers: an upgrade over fetch), and a
// price for a model not listed (the dearest, never nothing). The voice's own Sideband class is the local runner's; the
// game object's sideband (voice.js) is durable across evictions, so it is its own.
import { voiceSessionConfig, createCall, hangup, usageCost as shared, PRICES, TRANSCRIBE, API } from '../../src/client/commander/voice/server.js';
import { OPENAI_REALTIME } from '../../src/client/commander/voice/openai-realtime.js';

export { createCall, hangup, PRICES, TRANSCRIBE, API };
export const WS_HOST = 'wss://api.openai.com';
export const VOICE_MODEL = OPENAI_REALTIME.model;

/** The voice session (the voice's own config: its tools, the four direct orders, their instructions, semantic voice
 *  detection at the default eagerness, noise reduction), for `model`. */
export const voiceSession = (model = VOICE_MODEL) => voiceSessionConfig({ model });

/** A response's or a transcription's cost; a model not listed priced as the dearest listed. */
export const usageCost = (u, model = VOICE_MODEL) => shared(u, PRICES[model] ? model : 'gpt-realtime-2.1');

/** A Worker's outbound WebSocket with headers (the sideband's: the key in Authorization): an upgrade over fetch. */
export async function workerConnect(url, headers) {
  const res = await fetch(url.replace(/^wss:/, 'https:'), { headers: { ...headers, Upgrade: 'websocket' } });
  const ws = res.webSocket;
  if (!ws) throw Error(`sideband: ${res.status}`);
  ws.accept();
  return ws;
}
