// The voice commander's entry: a session for a provider by name, and the shared parts (session.js has the interface).
// The default design is a voice layer (voice-tools.js: stop, cancel_last, dispatch_order) over a text brain (brain.js)
// whose edits pass the gate (gate.js), with the app's speech policy (policy.js). tools.js's plan_edit and details are
// the one-model alternative (the voice model plans itself), kept for comparison.
import { MockVoiceSession } from './mock.js';
import { GeminiLiveSession } from './gemini-live.js';
import { OpenAIRealtimeSession } from './openai-realtime.js';

export { VoiceSession } from './session.js';
export { TOOLS, runTool } from './tools.js';
export { details, TOPICS } from './details.js';
export { createTrimmer, HeadlinePump, pulseLine, formatBatch } from './headlines.js';
export { voicePrompt } from './prompt.js';
export { VOICE_TOOLS, VOICE_INSTRUCTIONS, readVoiceCall, voiceConfig } from './voice-tools.js';
export { voiceSessionConfig, createCall, hangup, Sideband, usageCost, PRICES } from './server.js';
export { joinSpeech } from './session.js';
export { CommandGate } from './gate.js';
export { MockBrain, RelayBrain } from './brain.js';
export { SpeechPolicy, warningOf } from './policy.js';
export { DIRECT_TOOLS, DIRECT_INSTRUCTIONS, directLines, readDirect } from './direct.js';

export const PROVIDERS = { mock: MockVoiceSession, 'gemini-live': GeminiLiveSession, 'openai-realtime': OpenAIRealtimeSession };

/** A session for `provider` ('mock', 'gemini-live', 'openai-realtime'); `opts` go to its constructor (keys included:
 *  nothing here reads them from anywhere else). */
export function createVoiceSession(provider, opts) {
  const S = PROVIDERS[provider];
  if (!S) throw Error(`No voice provider "${provider}" (${Object.keys(PROVIDERS).join(', ')})`);
  return new S(opts);
}
