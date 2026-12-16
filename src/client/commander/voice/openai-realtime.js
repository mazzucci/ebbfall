// OpenAI's Realtime API as a VoiceSession (the default voice), written to the public docs (developers.openai.com:
// realtime-conversations, realtime-webrtc, realtime-vad, realtime-server-controls, the Realtime API reference).
// Tested against a local fake of its events (claude/commander-voice/fake-openai.mjs); never against OpenAI without
// the owner's go-ahead.
//
// Two transports, one event protocol (JSON events, each with a `type`):
// - WebRTC (the browser): the mic is a media track, the model's voice a remote track (the client plays `remoteStream`
//   in an <audio>), events go over the "oai-events" data channel. The SDP offer goes to our Worker (`callUrl`), which
//   creates the call with the server key (POST /v1/realtime/calls, multipart sdp + session) and keeps a sideband
//   socket on it for usage and the per-game cap; the browser never holds a key.
// - WebSocket (Node: the runner, tests, a server-side session): wss://api.openai.com/v1/realtime?model=... with an
//   Authorization header (the `ws` package; browsers can't set it). Audio in and out as base64 PCM16 at 24 kHz.
//
// Session control: turn detection keeps voice detection but never answers by itself (`create_response: false`) and
// cuts a response off when the player starts talking (`interrupt_response: true`): the game decides when the model
// runs (`respond`). Silent context is a user message item with no response; an urgent line asks for a text-only
// response (it may call tools without speaking).
//
// Keys: only from the constructor (`apiKey` for the WebSocket transport, server side), never from files or the
// environment here.
import { VoiceSession } from './session.js';
import { base64ToPcm, pcmToBase64 } from './pcm.js';
import { TRANSCRIBE_PROMPT } from './lang.js';

export const OPENAI_REALTIME = {
  host: 'wss://api.openai.com',
  path: '/v1/realtime',
  model: 'gpt-realtime-2.1-mini',
  voice: 'marin',
  rate: 24000,
  transcription: 'gpt-4o-mini-transcribe',
};

/** The session config (session.update's `session`, and the Worker's `session` form field). Text out (Stelian, Dec
 *  16: speech in, text out: the replies are a line in a bubble); `audioOut` gives the voice its audio back (the
 *  prototype's measures only: the relay prices and checks a text session). */
export function realtimeSession(config, o = {}) {
  // semantic voice detection by default (it waits for the end of a thought, not a fixed silence); server_vad with a
  // silence in ms as the alternative to measure against. Either way the game decides when the model answers.
  const turn = o.pushToTalk ? null : o.vad === 'server' ? {
    type: 'server_vad', threshold: o.vadThreshold ?? 0.5, prefix_padding_ms: 300, silence_duration_ms: o.silenceMs ?? 350,
    create_response: false, interrupt_response: true,
  } : { type: 'semantic_vad', eagerness: o.eagerness ?? 'auto', create_response: false, interrupt_response: true };
  return {
    type: 'realtime',
    model: config.model ?? OPENAI_REALTIME.model,
    instructions: config.instructions,
    output_modalities: [o.audioOut ? 'audio' : 'text'],
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: OPENAI_REALTIME.rate },
        // (no fixed language: the player may speak English or Romanian, and the voice answers in theirs)
        transcription: { model: o.transcription ?? OPENAI_REALTIME.transcription, prompt: TRANSCRIBE_PROMPT },
        turn_detection: turn,
        // (an open mic on a laptop or a phone on the table: far field; null turns it off)
        noise_reduction: o.noise === null || o.noise === 'off' ? null : { type: o.noise === 'near' ? 'near_field' : 'far_field' },
      },
      ...(o.audioOut ? { output: { format: { type: 'audio/pcm', rate: OPENAI_REALTIME.rate }, voice: config.voice ?? OPENAI_REALTIME.voice } } : {}),
    },
    tools: (config.tools ?? []).map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
    tool_choice: 'auto',
    max_output_tokens: o.maxOutputTokens ?? 1000,
  };
}

const userText = (text) => ({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });

export class OpenAIRealtimeSession extends VoiceSession {
  /**
   * @param {object} o
   * @param {'websocket'|'webrtc'} [o.transport] websocket (with apiKey) or webrtc (with callUrl)
   * @param {string} [o.apiKey] server side only (the WebSocket transport)
   * @param {string} [o.callUrl] the Worker's endpoint taking the SDP offer (WebRTC)
   * @param {MediaStream} [o.mic] the microphone (WebRTC; else getUserMedia with echo cancellation)
   * @param {string} [o.host] the server (a local fake in tests)
   * @param {Function} [o.WebSocket] a WebSocket class taking {headers} (the `ws` package)
   * @param {boolean} [o.pushToTalk] no voice detection: pushToTalk(down) marks each utterance
   * @param {number} [o.reconnects] how often a dropped WebSocket session is opened again (3); the new session starts
   *   empty (Realtime has no resumption handle): the app sends a summary on the `open` event's `resumed`
   */
  constructor(o = {}) {
    super({ provider: 'openai-realtime', inputRate: OPENAI_REALTIME.rate, outputRate: OPENAI_REALTIME.rate });
    this.o = { transport: 'websocket', host: OPENAI_REALTIME.host, ...o };
    if (this.o.transport === 'websocket' && !this.o.apiKey) throw Error('openai-realtime: the WebSocket transport needs apiKey (server side)');
    if (this.o.transport === 'webrtc' && !this.o.callUrl) throw Error('openai-realtime: the WebRTC transport needs callUrl (the Worker)');
    this.ready = false;
    this.outbox = [];
    this.names = new Map();
    this.response = null;
    this.audioItem = null;
    this.seq = 0;
    this.resumes = 0;
    this.closing = false;
    /** Responses created, and those whose usage came back (the rest are charged an estimate by the app). */
    this.stats = { created: 0, reported: 0 };
  }

  /** Open the session; resolves once the session config is applied (session.updated). */
  async connect(config) {
    this.config = config;
    this.sessionConfig = realtimeSession(config, this.o);
    const updated = new Promise((resolve, reject) => { this.onUpdated = resolve; this.onFail = reject; });
    updated.catch(() => {}); // (a start failing before this is awaited: the failure is thrown below, never unhandled)
    if (this.o.transport === 'webrtc') await this.openWebRTC();
    else this.openWebSocket();
    await updated;
    this.ready = true;
    for (const m of this.outbox.splice(0)) this.raw(m);
    this.emit('open', { resumed: this.resumes > 0 });
  }

  openWebSocket() {
    const WS = this.o.WebSocket;
    if (!WS) throw Error('openai-realtime: pass the `ws` WebSocket class (browsers use the WebRTC transport)');
    const model = encodeURIComponent(this.config.model ?? OPENAI_REALTIME.model);
    const ws = new WS(`${this.o.host}${OPENAI_REALTIME.path}?model=${model}`, { headers: { Authorization: `Bearer ${this.o.apiKey}` } });
    this.ws = ws;
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      this.receive(m);
    };
    ws.onerror = (ev) => { this.emit('error', { message: ev?.message ?? 'socket error' }); this.onFail?.(Error(ev?.message ?? 'socket error')); };
    ws.onclose = (ev) => {
      if (ws !== this.ws) return;
      this.ready = false;
      this.response = null;
      this.turnEnded(true);
      this.emit('close', { code: ev.code, reason: ev.reason ?? '' });
      this.onFail?.(Error(`closed: ${ev.code} ${String(ev.reason ?? '').slice(0, 120)}`));
      // a dropped session (not ours to close, not refused): open a new one, the context sent again by the app
      // (1008: refused, 1013: out of quota: opening again would not help)
      if (!this.closing && ev.code !== 1008 && ev.code !== 1013 && this.resumes < (this.o.reconnects ?? 3)) {
        this.resumes++;
        setTimeout(() => this.connect(this.config).catch(e => this.emit('error', { message: 'reconnect failed: ' + e.message })), 500);
      }
    };
    this.sendNow = (m) => ws.send(m);
  }

  async openWebRTC() {
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => this.emit('remoteStream', { stream: e.streams[0] });
    const mic = this.o.mic ?? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.mic = mic;
    for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
    const dc = pc.createDataChannel('oai-events');
    this.dc = dc;
    dc.onmessage = (ev) => { try { this.receive(JSON.parse(ev.data)); } catch { /* not JSON */ } };
    // (a start that never comes: the channel closing, or the link failing, before the session is ready rejects it)
    const failStart = (why) => { this.failOpen?.(Error(why)); this.failOpen = null; this.onFail?.(Error(why)); this.onFail = null; };
    dc.onclose = () => { this.ready = false; this.turnEnded(true); failStart('data channel closed'); this.emit('close', { code: 1000, reason: 'data channel closed' }); };
    pc.addEventListener?.('connectionstatechange', () => { if (!this.ready && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) failStart(`connection ${pc.connectionState}`); });
    this.sendNow = (m) => dc.send(m);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const r = await fetch(this.o.callUrl, { method: 'POST', body: offer.sdp, credentials: 'include', headers: { 'Content-Type': 'application/sdp' } });
    if (!r.ok) {
      // (the relay's refusal as it said it: its status, code and words, for the app to tell the player)
      let body = null;
      try { body = await r.json(); } catch { /* not JSON */ }
      throw Object.assign(Error(`openai-realtime: the call was refused (${r.status})`), { status: r.status, code: body?.error ?? null, relayMessage: typeof body?.message === 'string' ? body.message : null });
    }
    this.callId = r.headers.get('Location')?.split('/').pop() ?? null;
    await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
    await new Promise((res, rej) => { if (dc.readyState === 'open') res(); else { dc.onopen = res; this.failOpen = rej; } });
    this.failOpen = null;
  }

  raw(m) { this.sendNow(m); }

  /** Send an event now, or queue it until the session is set up. */
  send(ev) {
    const m = JSON.stringify({ event_id: `c${++this.seq}`, ...ev });
    if (this.ready || ev.type === 'session.update') this.raw(m); else this.outbox.push(m);
  }

  /** One server event. */
  receive(m) {
    switch (m.type) {
      case 'session.created':
        // WebRTC: the relay made the call with the voice's whole session (its model, tools and instructions, priced as
        // made: a different one sent from here would be hung up), so it is ready as created; the WebSocket sets its own
        if (this.o.transport === 'webrtc') { this.onUpdated?.(); this.onUpdated = null; this.onFail = null; }
        else this.send({ type: 'session.update', session: this.sessionConfig });
        break;
      case 'session.updated': this.onUpdated?.(); this.onUpdated = null; this.onFail = null; break;
      case 'input_audio_buffer.speech_started': this.emit('speechStart', { at: m.audio_start_ms }); break;
      case 'input_audio_buffer.speech_stopped': this.emit('speechEnd', { at: m.audio_end_ms }); break;
      case 'conversation.item.input_audio_transcription.delta':
        this.emit('inputTranscript', { stage: 'delta', item: m.item_id, text: m.delta });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        this.emit('inputTranscript', { stage: 'completed', item: m.item_id, text: m.transcript });
        this.emit('transcript', { role: 'player', text: m.transcript });
        if (m.usage) this.emit('usage', { transcription: m.usage });
        break;
      case 'response.created':
        this.stats.created++;
        this.creating = false;
        this.response = m.response?.id ?? null;
        this.modelOutput();
        break;
      case 'response.output_item.added':
        if (m.item?.type === 'function_call') this.names.set(m.item.call_id, m.item.name);
        if (m.item?.type === 'message') this.audioItem = m.item.id;
        break;
      case 'response.output_audio.delta':
        this.emit('audio', { pcm: base64ToPcm(m.delta), rate: this.outputRate });
        break;
      case 'response.output_audio_transcript.delta': case 'response.output_text.delta':
        this.modelSaid(m.delta);
        break;
      case 'response.function_call_arguments.done': {
        let args = {};
        try { args = JSON.parse(m.arguments || '{}'); } catch { args = { _malformed: m.arguments }; }
        this.emit('toolCall', { id: m.call_id, name: m.name ?? this.names.get(m.call_id), args });
        break;
      }
      case 'response.done': {
        const r = m.response ?? {};
        if (r.usage) { this.stats.reported++; this.emit('usage', r.usage); }
        this.response = null;
        this.turnEnded(r.status === 'cancelled');
        this.pump();
        break;
      }
      case 'output_audio_buffer.started': this.emit('playback', { playing: true }); break;
      case 'output_audio_buffer.stopped': case 'output_audio_buffer.cleared': this.emit('playback', { playing: false }); break;
      case 'error':
        this.creating = false;
        this.pump();
        // (a cancel racing the server's own cut-off at a barge-in: nothing to cancel, nothing wrong)
        if (m.error?.code === 'response_cancel_not_active') break;
        // (an error before the session is ready fails the start)
        if (!this.ready && this.onFail) { this.onFail(Error(m.error?.message ?? 'error')); this.onFail = null; }
        this.emit('error', { message: m.error?.message ?? 'error', code: m.error?.code });
        break;
      default: break;
    }
  }

  /** A response asked for while another ran or was being created goes once neither is (one at a time). */
  pump() {
    if (!this.queued || this.response || this.creating) return;
    const q = this.queued;
    this.queued = null;
    this.creating = true;
    this.send(q);
  }

  /** A response is running or being created. */
  get responding() { return !!(this.response || this.creating); }

  sendAudio(pcm) {
    if (this.o.transport === 'webrtc') return; // (the mic is a media track)
    this.send({ type: 'input_audio_buffer.append', audio: pcmToBase64(pcm) });
  }

  /** A system item: how to answer from now on (the player's language), never a turn of the player's. */
  sendNote(text) {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
  }

  sendContext(text, { respond = false } = {}) {
    this.send(userText(text));
    if (respond) this.respond({ audio: false });
  }

  respond({ audio = true, instructions, tools = 'auto' } = {}) {
    // (a text session's responses are text: a response asking for audio would be priced and checked as another session)
    const response = { output_modalities: [audio && this.o.audioOut ? 'audio' : 'text'], tool_choice: tools };
    if (instructions) response.instructions = instructions;
    const ev = { type: 'response.create', response };
    // one response at a time: a second waits for the first's response.done (the newest ask wins the slot)
    if (this.response || this.creating) { this.queued = ev; return; }
    this.creating = true;
    this.send(ev);
  }

  /** Whether the session writes text (speech in, text out), not audio. */
  get textOut() { return !this.o.audioOut; }

  /** The app's own line (an acknowledgment, a warning). Text out: shown as it is, no model call (`said`); audio out:
   *  the voice says it. */
  speak(text) {
    if (!this.o.audioOut) { this.emit('said', { text }); return; }
    this.respond({ audio: true, tools: 'none', instructions: `Say exactly this, nothing more: "${text}"` });
  }

  sendToolResult(id, _name, result) {
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(result) } });
  }

  pushToTalk(down) {
    if (down) {
      this.send({ type: 'input_audio_buffer.clear' });
      this.emit('speechStart', {});
    } else {
      this.send({ type: 'input_audio_buffer.commit' });
      this.emit('speechEnd', {});
    }
  }

  interrupt(playedMs) {
    if (this.response) this.send({ type: 'response.cancel' });
    if (this.o.transport === 'webrtc') this.send({ type: 'output_audio_buffer.clear' });
    else if (this.audioItem && playedMs !== undefined) {
      this.send({ type: 'conversation.item.truncate', item_id: this.audioItem, content_index: 0, audio_end_ms: Math.max(0, Math.round(playedMs)) });
    }
    this.turnEnded(true);
  }

  close() {
    this.closing = true;
    this.ready = false;
    try { this.ws?.close(1000, 'done'); } catch { /* closed */ }
    try { this.dc?.close(); this.pc?.close(); } catch { /* closed */ }
    for (const t of this.o.mic ? [] : this.mic?.getTracks() ?? []) t.stop();
  }
}
