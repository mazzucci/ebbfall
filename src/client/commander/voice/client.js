// The browser's entry to the voice commander: only what the shipped client needs (the OpenAI Realtime session over
// WebRTC, the gate, the voice's tools and its own orders, the speech policy, headlines, clean transcripts). The client
// imports this module and nothing else from voice/: the server side (server.js: call creation, the sideband, prices),
// Gemini, the mock and the one-model tools stay out of the bundle.
export { VoiceSession, joinSpeech } from './session.js';
export { OpenAIRealtimeSession, realtimeSession } from './openai-realtime.js';
export { CommandGate } from './gate.js';
export { VOICE_TOOLS, VOICE_INSTRUCTIONS, voiceConfig, readVoiceCall, DETAILS_TOOL, ANSWER_INSTRUCTIONS } from './voice-tools.js';
export { details, placeOf } from './details.js';
export { sideCheck, sidesFor, sidesText } from './sides.js';
export { rulesBook, rulesAnswer } from './rules.js';
export { terse, replyOf, narrates, ACK_MAX, REPLY_MAX } from './terse.js';
export { detectLang, linesFor, gameName, placeRo, langNote, LANG_NAMES, TRANSCRIBE_PROMPT } from './lang.js';
export { scrubIds, placesOf, minePhrase, tilePhrase } from './places.js';
export { DIRECT_TOOLS, DIRECT_MAX, directLines, readDirect } from './direct.js';
export { SpeechPolicy, warningOf, isEcho, spoken, ackFor } from './policy.js';
export { createTrimmer, HeadlinePump, formatBatch, pulseLine } from './headlines.js';
