// A local fake of Gemini's Live API WebSocket protocol, for testing src/client/commander/voice/gemini-live.js without
// Google: the setup handshake (checked), JSON frames sent as binary like the real server, a crude voice detector on
// the client's PCM16 (energy, with the setup's end-of-speech silence counted in audio time), scripted responses with
// tool calls and spoken audio (a tone at 24 kHz with its transcript), barge-in (`interrupted`, pending calls
// cancelled), resumption handles and goAway. It never hears words: a response script decides what the "model" does.
//
//   const fake = await startFakeGemini({ respond: async (api, why) => { ... } });
//   new GeminiLiveSession({ apiKey: 'test', host: fake.host, WebSocket })
//
// `respond(api, why)` runs when an utterance ends (`why.kind: 'speech'`, its audio ms) or a clientContent asks for an
// answer (`why.kind: 'text'`, its text). `api.toolCall(name, args)` resolves with the client's response (null if
// cancelled); `api.speak(text, ms)` streams `ms` of audio in 40 ms chunks paced in real time and resolves false if
// interrupted; the turn completes when the script returns.
import { WebSocketServer } from 'ws';

const PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const RATE_OUT = 24000;
const VOICED = 500; // mean |sample| of a voiced frame

/** A tone of `ms` at 24 kHz as base64 PCM16 chunks of 40 ms. */
function toneChunks(ms) {
  const n = Math.round(RATE_OUT * ms / 1000), out = [];
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(4000 * Math.sin(2 * Math.PI * 220 * i / RATE_OUT));
  const step = RATE_OUT * 40 / 1000;
  for (let i = 0; i < n; i += step) out.push(Buffer.from(pcm.buffer, i * 2, Math.min(step, n - i) * 2).toString('base64'));
  return out;
}

/** The default script: look at the plan, then say a word. */
async function defaultRespond(api) {
  await api.toolCall('details', { topic: 'plan' });
  await api.speak('On it.', 400);
}

export function startFakeGemini({ port = 0, respond = defaultRespond, binary = true, handles = true, check = true } = {}) {
  const wss = new WebSocketServer({ port });
  const fake = { received: [], connections: [], setups: [], wss, handleSeq: 0 };
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    const conn = { ws, url, setup: null, responding: null, pending: new Map(), voiced: false, silentMs: 0, voicedMs: 0,
      silenceMs: 600, callSeq: 0 };
    fake.connections.push(conn);
    if (url.pathname !== PATH || !url.searchParams.get('key')) { ws.close(1008, 'bad path or no key'); return; }
    const send = (o) => ws.readyState === 1 && ws.send(binary ? Buffer.from(JSON.stringify(o)) : JSON.stringify(o));
    conn.send = send;

    const interrupt = () => {
      const r = conn.responding;
      if (!r || r.interrupted) return;
      r.interrupted = true;
      if (conn.pending.size) send({ toolCallCancellation: { ids: [...conn.pending.keys()] } });
      for (const done of conn.pending.values()) done(null);
      conn.pending.clear();
      send({ serverContent: { interrupted: true } });
    };
    conn.interrupt = interrupt;

    const start = (why) => {
      if (conn.responding) interrupt();
      const r = { interrupted: false };
      conn.responding = r;
      const api = {
        get interrupted() { return r.interrupted; },
        toolCall(name, args) {
          if (r.interrupted) return Promise.resolve(null);
          const id = `call-${++conn.callSeq}`;
          send({ toolCall: { functionCalls: [{ id, name, args }] } });
          return new Promise(res => conn.pending.set(id, res));
        },
        async speak(text, ms = 600) {
          if (r.interrupted) return false;
          send({ serverContent: { outputTranscription: { text } } });
          for (const data of toneChunks(ms)) {
            if (r.interrupted) return false;
            send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: `audio/pcm;rate=${RATE_OUT}`, data } }] } } });
            await new Promise(res => setTimeout(res, 40));
          }
          return !r.interrupted;
        },
        send,
      };
      Promise.resolve(respond(api, why)).catch(e => send({ error: String(e) })).finally(() => {
        if (!r.interrupted) send({ serverContent: { generationComplete: true } });
        send({ serverContent: { turnComplete: true } });
        if (handles) send({ sessionResumptionUpdate: { newHandle: `handle-${++fake.handleSeq}`, resumable: true } });
        send({ usageMetadata: { promptTokenCount: 100, responseTokenCount: 20, totalTokenCount: 120 } });
        if (conn.responding === r) conn.responding = null;
      });
    };

    ws.on('message', (data) => {
      let m;
      try { m = JSON.parse(data.toString()); } catch { ws.close(1007, 'not JSON'); return; }
      fake.received.push(m);
      if (!conn.setup) {
        const s = m.setup;
        if (!s) { ws.close(1007, 'the first message must be setup'); return; }
        if (check && (!/^models\//.test(s.model ?? '') || !s.generationConfig?.responseModalities?.includes('AUDIO')
          || !Array.isArray(s.tools?.[0]?.functionDeclarations))) { ws.close(1007, 'bad setup'); return; }
        conn.setup = s;
        conn.silenceMs = s.realtimeInputConfig?.automaticActivityDetection?.silenceDurationMs ?? 600;
        fake.setups.push(s);
        send({ setupComplete: {} });
        return;
      }
      if (m.realtimeInput?.audio) {
        const { data: b64, mimeType } = m.realtimeInput.audio;
        const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 16000);
        const buf = Buffer.from(b64, 'base64');
        const pcm = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
        let sum = 0;
        for (const x of pcm) sum += Math.abs(x);
        const ms = pcm.length * 1000 / rate;
        if (pcm.length && sum / pcm.length >= VOICED) {
          if (!conn.voiced) { conn.voiced = true; conn.voicedMs = 0; send({ voiceActivity: { type: 'ACTIVITY_START' } }); interrupt(); }
          conn.voicedMs += ms;
          conn.silentMs = 0;
        } else if (conn.voiced) {
          conn.silentMs += ms;
          if (conn.silentMs >= conn.silenceMs) {
            conn.voiced = false;
            send({ voiceActivity: { type: 'ACTIVITY_END' } });
            send({ serverContent: { inputTranscription: { text: '(speech)' } } });
            start({ kind: 'speech', ms: conn.voicedMs });
          }
        }
        return;
      }
      if (m.clientContent) {
        if (m.clientContent.turnComplete) {
          start({ kind: 'text', text: m.clientContent.turns?.map(t => t.parts?.map(p => p.text).join('')).join('\n') });
        }
        return;
      }
      if (m.toolResponse) {
        for (const r of m.toolResponse.functionResponses ?? []) {
          const done = conn.pending.get(r.id);
          if (done) { conn.pending.delete(r.id); done(r); }
        }
      }
    });
  });

  return new Promise((resolve) => wss.on('listening', () => {
    fake.port = wss.address().port;
    fake.host = `ws://127.0.0.1:${fake.port}`;
    /** Tell the newest connection to go away soon (it stays open until the client leaves). */
    fake.goAway = () => fake.connections.at(-1)?.send({ goAway: { timeLeft: '5s' } });
    fake.close = () => new Promise(r => { for (const c of fake.connections) c.ws.terminate(); wss.close(() => r()); });
    resolve(fake);
  }));
}
