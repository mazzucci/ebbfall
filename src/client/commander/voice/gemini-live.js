// Gemini's Live API as a VoiceSession, written to the public WebSocket reference (aistudio.google.com/api-reference/
// live and docs/live-api: get-started-websocket, capabilities, tools). Tested against a local fake of the protocol
// (claude/commander-voice/fake-gemini.mjs); never against Google without the owner's go-ahead.
//
// The wire, one JSON object per WebSocket message (the server may send them as binary frames of the same JSON):
//   client: {setup}, then {realtimeInput: {audio: {data, mimeType: "audio/pcm;rate=16000"}}} (PCM16 LE mono, base64),
//           {clientContent: {turns, turnComplete}} (text context, in order; turnComplete true asks for an answer and
//           cuts off a response under way), {toolResponse: {functionResponses: [{id, name, response}]}}
//   server: {setupComplete}, {serverContent: {modelTurn: {parts: [{inlineData: {mimeType, data}}]}, outputTranscription,
//           inputTranscription, interrupted, generationComplete, turnComplete}}, {toolCall: {functionCalls: [{id, name,
//           args}]}}, {toolCallCancellation: {ids}}, {goAway: {timeLeft}}, {sessionResumptionUpdate: {newHandle,
//           resumable}}, {usageMetadata}
// The model's audio is PCM16 at 24 kHz. Barge-in is the server's: its voice detection hears the player and sends
// `interrupted`; the client stops playing at once. Sessions are cut after about 10 minutes (goAway first) and audio
// sessions end at 15 without compression: this resumes on goAway with the last handle and asks for a sliding window.
//
// Keys: only from the constructor (`apiKey`, or an ephemeral `token` from POST /v1beta/auth_tokens for a browser),
// never read from files or the environment here.
import { VoiceSession } from './session.js';
import { base64ToPcm, pcmToBase64 } from './pcm.js';

export const GEMINI_LIVE = {
  host: 'wss://generativelanguage.googleapis.com',
  path: '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
  /** Ephemeral tokens connect here, as `access_token`. */
  constrainedPath: '/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained',
  model: 'gemini-4-live',
  voice: 'Kore',
  inputRate: 16000,
  outputRate: 24000,
};

/** Upper-case the JSON Schema `type`s, as Gemini's Schema enum names them (STRING, OBJECT, ...). */
function geminiSchema(s) {
  if (Array.isArray(s)) return s.map(geminiSchema);
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'type' && typeof v === 'string') out.type = v.toUpperCase();
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([p, d]) => [p, geminiSchema(d)]));
    else out[k] = geminiSchema(v);
  }
  return out;
}

/** A neutral tool (tools.js) as a Gemini function declaration; `behavior` BLOCKING or NON_BLOCKING, or none. */
export function geminiTool(t, behavior) {
  const d = { name: t.name, description: t.description, parameters: geminiSchema(t.parameters) };
  if (behavior) d.behavior = behavior;
  return d;
}

/**
 * The setup message. `config`: {instructions, tools, voice?, model?}; `opts`: {vad, compression, handle, behaviors}.
 * Voice detection stays the server's (barge-in); its end-of-speech silence is set, as the docs advise 500 to 800 ms.
 */
export function geminiSetup(config, opts = {}) {
  const behaviors = opts.behaviors ?? {};
  const setup = {
    model: `models/${config.model ?? GEMINI_LIVE.model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voice ?? GEMINI_LIVE.voice } } },
    },
    systemInstruction: { parts: [{ text: config.instructions }] },
    tools: [{ functionDeclarations: (config.tools ?? []).map(t => geminiTool(t, behaviors[t.name])) }],
    realtimeInputConfig: {
      automaticActivityDetection: opts.pushToTalk ? { disabled: true }
        : { disabled: false, silenceDurationMs: opts.silenceMs ?? 600, prefixPaddingMs: 100 },
      activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    sessionResumption: opts.handle ? { handle: opts.handle } : {},
  };
  if (opts.compression !== false) {
    const c = opts.compression ?? {};
    setup.contextWindowCompression = { triggerTokens: c.triggerTokens ?? 48000, slidingWindow: { targetTokens: c.targetTokens ?? 24000 } };
  }
  return { setup };
}

/** A message's text, whatever the frame (a string, bytes, a Blob). */
async function textOf(data) {
  if (typeof data === 'string') return data;
  if (data && typeof data.text === 'function' && typeof data.arrayBuffer === 'function') return data.text();
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  if (Array.isArray(data)) return data.map(d => new TextDecoder().decode(d)).join('');
  return String(data);
}

const rateOf = (mime) => Number(/rate=(\d+)/.exec(mime ?? '')?.[1] ?? GEMINI_LIVE.outputRate);

export class GeminiLiveSession extends VoiceSession {
  /**
   * @param {object} o
   * @param {string} [o.apiKey] a Gemini API key (server-side runs only)
   * @param {string} [o.token] an ephemeral token (a browser)
   * @param {string} [o.host] the server (a local fake in tests)
   * @param {typeof WebSocket} [o.WebSocket] the WebSocket class (the global one by default; `ws` in older Node)
   * @param {object} [o.behaviors] per tool: BLOCKING or NON_BLOCKING (none: the model's default)
   * @param {boolean} [o.scheduling] send a scheduling with NON_BLOCKING results (SILENT when all went well, WHEN_IDLE else)
   * @param {object|false} [o.compression] {triggerTokens, targetTokens}, or false for none
   * @param {boolean} [o.pushToTalk] voice detection off: pushToTalk(down) frames each utterance
   */
  constructor(o = {}) {
    super({ provider: 'gemini-live', inputRate: GEMINI_LIVE.inputRate, outputRate: GEMINI_LIVE.outputRate });
    if (!o.apiKey && !o.token) throw Error('gemini-live: pass apiKey or token');
    this.o = { host: GEMINI_LIVE.host, behaviors: { details: 'BLOCKING', plan_edit: 'NON_BLOCKING', dispatch_order: 'NON_BLOCKING' },
      scheduling: true, ...o };
    this.WS = o.WebSocket ?? globalThis.WebSocket;
    if (!this.WS) throw Error('gemini-live: no WebSocket class');
    this.ws = null;
    this.handle = null;
    this.ready = false;
    this.outbox = [];
    this.closing = false;
    this.resumes = 0;
    this.calls = new Map();
  }

  url() {
    const { host, apiKey, token } = this.o;
    return token ? `${host}${GEMINI_LIVE.constrainedPath}?access_token=${encodeURIComponent(token)}`
      : `${host}${GEMINI_LIVE.path}?key=${encodeURIComponent(apiKey)}`;
  }

  /** Open (or, with a resumption handle, reopen) the socket and send the setup; resolves on setupComplete. */
  connect(config) {
    this.config = config ?? this.config;
    return new Promise((resolve, reject) => {
      const ws = new this.WS(this.url());
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.ready = false;
      let settled = false;
      ws.onopen = () => {
        ws.send(JSON.stringify(geminiSetup(this.config, { ...this.o, handle: this.handle })));
      };
      ws.onmessage = async (ev) => {
        let msg;
        try { msg = JSON.parse(await textOf(ev.data)); } catch (e) { this.emit('error', { message: 'bad frame: ' + e.message }); return; }
        if (ws !== this.ws) return; // (a socket replaced by a resume)
        if (msg.setupComplete !== undefined) {
          this.ready = true;
          const queued = this.outbox.splice(0);
          for (const m of queued) ws.send(m);
          if (!settled) { settled = true; resolve(); }
          this.emit('open', { resumed: this.resumes > 0 });
          return;
        }
        this.receive(msg);
      };
      ws.onerror = (ev) => {
        const message = ev?.message ?? ev?.error?.message ?? 'socket error';
        this.emit('error', { message });
        if (!settled) { settled = true; reject(Error(message)); }
      };
      ws.onclose = (ev) => {
        if (ws !== this.ws) return;
        this.ready = false;
        if (!settled) { settled = true; reject(Error(`closed before setup: ${ev.code} ${ev.reason ?? ''}`)); }
        if (this.busy) this.turnEnded(true);
        this.emit('close', { code: ev.code, reason: ev.reason ?? '' });
      };
    });
  }

  /** One server message. */
  receive(msg) {
    const sc = msg.serverContent;
    if (sc) {
      if (sc.inputTranscription?.text) this.emit('transcript', { role: 'player', text: sc.inputTranscription.text });
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && /^audio\//.test(p.inlineData.mimeType ?? 'audio/pcm')) {
          this.modelOutput();
          this.emit('audio', { pcm: base64ToPcm(p.inlineData.data), rate: rateOf(p.inlineData.mimeType) });
        }
      }
      if (sc.outputTranscription?.text) {
        this.modelOutput();
        this.emit('transcript', { role: 'model', text: sc.outputTranscription.text });
      }
      if (sc.interrupted) this.turnEnded(true);
      if (sc.turnComplete) this.turnEnded(false);
    }
    if (msg.voiceActivity) {
      const t = msg.voiceActivity.type ?? msg.voiceActivity.voiceActivityType;
      if (t === 'ACTIVITY_START') this.emit('speechStart', {});
      if (t === 'ACTIVITY_END') this.emit('speechEnd', {});
    }
    if (msg.toolCall) {
      for (const c of msg.toolCall.functionCalls ?? []) {
        this.modelOutput();
        this.calls.set(c.id, c.name);
        this.emit('toolCall', { id: c.id, name: c.name, args: c.args ?? {} });
      }
    }
    if (msg.toolCallCancellation) {
      for (const id of msg.toolCallCancellation.ids ?? []) this.calls.delete(id);
      this.emit('toolCancel', { ids: msg.toolCallCancellation.ids ?? [] });
    }
    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable && u.newHandle) this.handle = u.newHandle;
    }
    if (msg.usageMetadata) this.emit('usage', msg.usageMetadata);
    if (msg.goAway) this.resume(msg.goAway.timeLeft);
  }

  /** The server will close soon: reconnect with the last handle (the context carries over). */
  resume(timeLeft) {
    if (this.closing) return;
    if (!this.handle) { this.emit('error', { message: `goAway (${timeLeft ?? '?'}) with no resumption handle` }); return; }
    const old = this.ws;
    this.resumes++;
    this.connect(this.config).catch(e => this.emit('error', { message: 'resume failed: ' + e.message }));
    try { old.close(1000, 'resumed'); } catch { /* already closing */ }
  }

  /** Send now, or queue until the (re)opened socket is set up. Audio queued while reopening is capped at 2 s. */
  send(obj, { audio = false } = {}) {
    const m = JSON.stringify(obj);
    if (this.ready && this.ws?.readyState === 1) { this.ws.send(m); return; }
    if (audio && this.outbox.length > 100) this.outbox.shift();
    this.outbox.push(m);
  }

  sendAudio(pcm) {
    this.send({ realtimeInput: { audio: { data: pcmToBase64(pcm), mimeType: `audio/pcm;rate=${this.inputRate}` } } }, { audio: true });
  }

  sendContext(text, { respond = false } = {}) {
    this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: respond } });
  }

  sendToolResult(id, name, result) {
    const nonBlocking = this.o.behaviors?.[name] === 'NON_BLOCKING';
    const response = { ...result };
    if (nonBlocking && this.o.scheduling) response.scheduling = result?.notOk ? 'WHEN_IDLE' : 'SILENT';
    this.calls.delete(id);
    this.send({ toolResponse: { functionResponses: [{ id, name: name ?? this.calls.get(id), response }] } });
  }

  /** Gemini answers speech by itself (its voice detection ends the turn); for text, an answer is asked with
   *  sendContext's `respond`. Here a nudge: a text turn asking for the answer now. */
  respond({ audio = true, instructions } = {}) {
    // (after the player's speech the server answers by itself: a text turn would only cut that answer off)
    if (audio && !instructions) return;
    this.sendContext(instructions ?? 'Act on this if needed, silently.', { respond: true });
  }

  speak(text) { this.sendContext(`Say exactly this, nothing more: "${text}"`, { respond: true }); }

  /** Push-to-talk (constructed with pushToTalk: voice detection off): activityStart and activityEnd frame the speech. */
  pushToTalk(down) {
    this.send({ realtimeInput: down ? { activityStart: {} } : { activityEnd: {} } });
    this.emit(down ? 'speechStart' : 'speechEnd', {});
  }

  /** Barge-in from the client side (a push-to-talk press, a "stop" button): stop playing at once. The server's own
   *  voice detection cuts its response when the player's speech reaches it; nothing extra goes over the wire. */
  interrupt() {
    this.turnEnded(true);
  }

  close() {
    this.closing = true;
    this.ready = false;
    try { this.ws?.close(1000, 'done'); } catch { /* already closed */ }
  }
}
