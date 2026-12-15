// OpenAI's Realtime API as a VoiceSession: a stub with the interface, for when an OpenAI key exists. It throws on
// connect. What differs from gemini-live.js, to do when it is written (from the Realtime API's public docs; check them
// again then):
//
// TODO
// - Transport: WebSocket wss://api.openai.com/v1/realtime?model=<id> with an `Authorization: Bearer` header (server
//   side; a browser can't set headers on a WebSocket), or WebRTC with an ephemeral client secret for the browser.
// - Setup: a `session.update` event after `session.created` (instructions, voice, tools, audio formats, turn detection,
//   input transcription) instead of one setup message; tools are flat `{type: "function", name, description,
//   parameters}` with lower-case JSON Schema, as tools.js already writes them.
// - Audio in: `input_audio_buffer.append` with base64 PCM16 at 24 kHz (not 16 kHz): resample the mic to `inputRate`.
//   Audio out: `response.output_audio.delta` (base64 PCM16, 24 kHz); transcripts from `...output_audio_transcript.delta`
//   and `conversation.item.input_audio_transcription.completed`.
// - Text context: `conversation.item.create` with a user message (silent), then `response.create` only when an answer is
//   wanted (`respond`); creating an item does not cut off a response under way, unlike Gemini's turnComplete.
// - Tool calls: `response.function_call_arguments.done` (call_id, name, JSON-string arguments); results go back as a
//   `conversation.item.create` of type `function_call_output` with `call_id`, then `response.create` to continue.
// - Barge-in: server VAD sends `input_audio_buffer.speech_started`; the client cancels with `response.cancel` and trims
//   what was heard with `conversation.item.truncate` (audio_end_ms of what actually played).
// - Session limits: a session lasts up to its documented maximum (no resumption handle): reconnect with a summary.
// - Costs: billed per token for audio in and out; the context is re-sent each response, as with Gemini.
import { VoiceSession } from './session.js';

export class OpenAIRealtimeSession extends VoiceSession {
  constructor(o = {}) {
    super({ provider: 'openai-realtime', inputRate: 24000, outputRate: 24000 });
    if (!o.apiKey && !o.token) throw Error('openai-realtime: pass apiKey or token');
    this.o = o;
  }

  async connect() { throw Error('openai-realtime: not written yet (see the TODO list in openai-realtime.js)'); }
  sendAudio() { throw Error('openai-realtime: not connected'); }
  sendContext() { throw Error('openai-realtime: not connected'); }
  sendToolResult() { throw Error('openai-realtime: not connected'); }
  interrupt() { this.turnEnded(true); }
  close() {}
}
