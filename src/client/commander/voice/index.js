// The voice commander's entry: a session for a provider by name, and the shared parts (session.js has the interface).
import { MockVoiceSession } from './mock.js';
import { GeminiLiveSession } from './gemini-live.js';
import { OpenAIRealtimeSession } from './openai-realtime.js';

export { VoiceSession } from './session.js';
export { TOOLS, runTool } from './tools.js';
export { details, TOPICS } from './details.js';
export { createTrimmer, HeadlinePump, pulseLine, formatBatch } from './headlines.js';
export { voicePrompt } from './prompt.js';

export const PROVIDERS = { mock: MockVoiceSession, 'gemini-live': GeminiLiveSession, 'openai-realtime': OpenAIRealtimeSession };

/** A session for `provider` ('mock', 'gemini-live', 'openai-realtime'); `opts` go to its constructor (keys included:
 *  nothing here reads them from anywhere else). */
export function createVoiceSession(provider, opts) {
  const S = PROVIDERS[provider];
  if (!S) throw Error(`No voice provider "${provider}" (${Object.keys(PROVIDERS).join(', ')})`);
  return new S(opts);
}
