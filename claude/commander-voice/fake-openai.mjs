// A local fake of OpenAI's Realtime API, for testing src/client/commander/voice/openai-realtime.js and the server
// pieces (src/client/commander/voice/server.js) without OpenAI. One HTTP server:
// - POST /v1/realtime/calls (multipart sdp + session, server key): a fake answer SDP and Location /v1/realtime/calls/<id>
// - POST /v1/realtime/calls/<id>/hangup: closes that call's sockets
// - WebSocket /v1/realtime?model=... or ?call_id=<id> (a sideband, or a test standing in for a WebRTC call): the event
//   protocol. Every socket of one call sees the same server events.
// Voice detection is crude (energy, the session's silence counted in audio time); it never hears words. A response
// script decides what the "model" does:
//   respond(api, {response, transcript}) with api.speak(text, ms) (audio or text, as the response asks: 40 ms chunks
//   paced in real time; false if cancelled) and api.call(name, args) (a function call item)
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const RATE = 24000;
const VOICED = 500;

function tone(ms) {
  const n = Math.round(RATE * ms / 1000), pcm = new Int16Array(n), out = [];
  for (let i = 0; i < n; i++) pcm[i] = Math.round(4000 * Math.sin(2 * Math.PI * 200 * i / RATE));
  const step = RATE * 40 / 1000;
  for (let i = 0; i < n; i += step) out.push(Buffer.from(pcm.buffer, i * 2, Math.min(step, n - i) * 2).toString('base64'));
  return out;
}

export async function startFakeOpenAI({ respond = async () => {}, hear = () => '(speech)', check = true } = {}) {
  const fake = { received: [], sessions: [], calls: new Map(), hangups: [], created: [], seq: 0 };
  const id = (p) => `${p}_${++fake.seq}`;
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    let body = '';
    for await (const c of req) body += c;
    const m = /^\/v1\/realtime\/calls(?:\/([\w-]+)\/hangup)?$/.exec(req.url);
    if (!m || req.method !== 'POST' || !auth.startsWith('Bearer ')) { res.writeHead(m ? 401 : 404); res.end(); return; }
    if (m[1]) {
      fake.hangups.push(m[1]);
      for (const c of fake.calls.get(m[1])?.conns ?? []) c.ws.close(1000, 'hung up');
      res.writeHead(200); res.end(); return;
    }
    const callId = id('rtc');
    fake.created.push({ callId, contentType: req.headers['content-type'], body, auth });
    fake.calls.set(callId, { conns: [] });
    res.writeHead(201, { 'content-type': 'application/sdp', location: `/v1/realtime/calls/${callId}` });
    res.end('v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=fake answer\r\n');
  });
  const wss = new WebSocketServer({ server, path: '/v1/realtime' });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    if (!(req.headers.authorization ?? '').startsWith('Bearer ')) { ws.close(1008, 'no key'); return; }
    const callId = url.searchParams.get('call_id') ?? id('ws');
    if (!fake.calls.has(callId)) fake.calls.set(callId, { conns: [] });
    const call = fake.calls.get(callId);
    const conn = { ws, callId, sideband: url.searchParams.has('call_id') && call.conns.length > 0 };
    call.conns.push(conn);
    call.session ??= { type: 'realtime', model: url.searchParams.get('model') };
    call.vad ??= { voiced: false, silentMs: 0, totalMs: 0, item: null };
    const broadcast = (ev) => { for (const c of call.conns) if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ event_id: id('ev'), ...ev })); };
    call.broadcast = broadcast;
    ws.send(JSON.stringify({ event_id: id('ev'), type: 'session.created', session: call.session }));

    const cancel = () => {
      const r = call.response;
      if (!r || r.cancelled) return;
      r.cancelled = true;
    };
    const commit = () => {
      const item = call.vad.item ?? id('item');
      call.vad.item = null;
      broadcast({ type: 'input_audio_buffer.committed', item_id: item });
      call.lastTranscript = hear();
      broadcast({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, content_index: 0, delta: call.lastTranscript.split(' ')[0] ?? '' });
      broadcast({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, content_index: 0, transcript: call.lastTranscript,
        usage: { type: 'duration', seconds: 2 } });
      if (call.session.audio?.input?.turn_detection?.create_response) start({});
    };
    const start = (spec) => {
      if (call.response && !call.response.cancelled) cancel();
      const r = { id: id('resp'), cancelled: false, output: [], audioMs: 0, textChars: 0, spec };
      call.response = r;
      const modalities = spec.output_modalities ?? call.session.output_modalities ?? ['audio'];
      broadcast({ type: 'response.created', response: { id: r.id, status: 'in_progress' } });
      const api = {
        get cancelled() { return r.cancelled; },
        async speak(text, ms = 600) {
          if (r.cancelled) return false;
          const item = id('item');
          r.output.push({ id: item, type: 'message', role: 'assistant' });
          broadcast({ type: 'response.output_item.added', response_id: r.id, item: { id: item, type: 'message', role: 'assistant' } });
          if (!modalities.includes('audio')) {
            broadcast({ type: 'response.output_text.delta', response_id: r.id, item_id: item, delta: text });
            r.textChars += text.length;
            return true;
          }
          broadcast({ type: 'response.output_audio_transcript.delta', response_id: r.id, item_id: item, delta: text });
          for (const delta of tone(ms)) {
            if (r.cancelled) return false;
            broadcast({ type: 'response.output_audio.delta', response_id: r.id, item_id: item, content_index: 0, delta });
            r.audioMs += 40;
            await new Promise(res => setTimeout(res, 40));
          }
          return !r.cancelled;
        },
        call(name, args) {
          if (r.cancelled) return null;
          const callId = id('call');
          r.output.push({ type: 'function_call', name, call_id: callId, arguments: JSON.stringify(args) });
          broadcast({ type: 'response.output_item.added', response_id: r.id, item: { id: id('item'), type: 'function_call', name, call_id: callId } });
          broadcast({ type: 'response.function_call_arguments.done', response_id: r.id, call_id: callId, name, arguments: JSON.stringify(args) });
          return callId;
        },
      };
      Promise.resolve(respond(api, { response: spec, transcript: call.lastTranscript })).catch(() => {}).finally(() => {
        const audio = Math.round(r.audioMs * 20 / 1000);
        broadcast({ type: 'response.done', response: { id: r.id, status: r.cancelled ? 'cancelled' : 'completed', output: r.output,
          usage: { total_tokens: 400 + audio, input_tokens: 380, output_tokens: 20 + audio,
            input_token_details: { text_tokens: 300, audio_tokens: 80, cached_tokens: 256 },
            output_token_details: { text_tokens: 20, audio_tokens: audio } } } });
        if (call.response === r) call.response = null;
      });
    };

    ws.on('message', (data) => {
      let ev;
      try { ev = JSON.parse(data.toString()); } catch { return; }
      fake.received.push({ callId, ...ev });
      switch (ev.type) {
        case 'session.update': {
          const s = ev.session ?? {};
          if (check && (s.type !== 'realtime' || s.audio?.input?.format?.rate !== RATE || (s.tools ?? []).some(t => t.type !== 'function'))) {
            ws.send(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad session' } }));
            return;
          }
          call.session = { ...call.session, ...s };
          fake.sessions.push(s);
          broadcast({ type: 'session.updated', session: call.session });
          break;
        }
        case 'input_audio_buffer.append': {
          const buf = Buffer.from(ev.audio, 'base64');
          const pcm = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
          let sum = 0;
          for (const x of pcm) sum += Math.abs(x);
          const ms = pcm.length * 1000 / RATE, v = call.vad, td = call.session.audio?.input?.turn_detection;
          v.totalMs += ms;
          if (!td) break; // (push-to-talk: the client commits)
          if (pcm.length && sum / pcm.length >= VOICED) {
            if (!v.voiced) {
              v.voiced = true;
              v.item = id('item');
              broadcast({ type: 'input_audio_buffer.speech_started', audio_start_ms: Math.round(v.totalMs - ms), item_id: v.item });
              if (td.interrupt_response) cancel();
            }
            v.silentMs = 0;
          } else if (v.voiced) {
            v.silentMs += ms;
            if (v.silentMs >= (td.silence_duration_ms ?? 500)) {
              v.voiced = false;
              broadcast({ type: 'input_audio_buffer.speech_stopped', audio_end_ms: Math.round(v.totalMs - v.silentMs), item_id: v.item });
              commit();
            }
          }
          break;
        }
        case 'input_audio_buffer.clear': broadcast({ type: 'input_audio_buffer.cleared' }); break;
        case 'input_audio_buffer.commit': commit(); break;
        case 'conversation.item.create':
          broadcast({ type: 'conversation.item.added', item: { id: id('item'), ...ev.item } });
          break;
        case 'conversation.item.truncate':
          broadcast({ type: 'conversation.item.truncated', item_id: ev.item_id, content_index: ev.content_index, audio_end_ms: ev.audio_end_ms });
          break;
        case 'response.create': start(ev.response ?? {}); break;
        case 'response.cancel': cancel(); break;
        case 'output_audio_buffer.clear': broadcast({ type: 'output_audio_buffer.cleared' }); break;
        default: break;
      }
    });
    ws.on('close', () => { call.conns = call.conns.filter(c => c !== conn); });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  fake.port = port;
  fake.host = `ws://127.0.0.1:${port}`;
  fake.http = `http://127.0.0.1:${port}`;
  /** Drop every socket of every call (a network blip). */
  fake.drop = () => { for (const c of wss.clients) c.terminate(); };
  fake.close = () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => r()); });
  return fake;
}
