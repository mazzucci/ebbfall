// The OpenAI Realtime voice provider (src/client/commander/voice/openai-realtime.js, WebSocket transport) and the
// server pieces (src/client/commander/voice/server.js) against a local fake of the protocol
// (claude/commander-voice/fake-openai.mjs). Never connects to OpenAI.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { OpenAIRealtimeSession, realtimeSession } from '../src/client/commander/voice/openai-realtime.js';
import { VOICE_TOOLS, VOICE_INSTRUCTIONS } from '../src/client/commander/voice/voice-tools.js';
import { startFakeOpenAI } from '../claude/commander-voice/fake-openai.mjs';
import { createCall, nodeConnect, priceOf, Sideband, usageCost } from '../src/client/commander/voice/server.js';

// Everything a test opens (fakes, sessions, sidebands, sockets), closed after it whether it passed or failed: a test
// that fails midway leaves nothing running, and the file always ends.
const live = [];
const keep = (...xs) => { live.push(...xs); return xs[0]; };
afterEach(async () => {
  for (const x of live.splice(0).reverse()) {
    try { await Promise.race([x.close?.(), new Promise(r => setTimeout(r, 2000).unref())]); } catch { /* closed */ }
  }
});

const CONFIG = { instructions: VOICE_INSTRUCTIONS, tools: VOICE_TOOLS };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(pred, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) { if (Date.now() > end) throw Error('timed out'); await wait(5); }
}
/** `ms` of 24 kHz speech-loud tone (or silence) in 20 ms frames. */
function speech(ms, loud = true) {
  const out = [];
  for (let t = 0; t < ms; t += 20) {
    const f = new Int16Array(480);
    if (loud) for (let i = 0; i < 480; i++) f[i] = Math.round(8000 * Math.sin(2 * Math.PI * 300 * (t * 24 + i) / 24000));
    out.push(f);
  }
  return out;
}
const say = (s, ms) => { for (const f of [...speech(ms), ...speech(600, false)]) s.sendAudio(f); };

async function open(respond, opts = {}) {
  const fake = keep(await startFakeOpenAI({ respond, hear: opts.hear }));
  // (audio out: these tests play the provider's audio protocol, which the prototype's measures still use; the game's
  // session writes text, as the config test holds)
  const s = new OpenAIRealtimeSession({ apiKey: 'test-key', host: fake.host, WebSocket, audioOut: true, ...opts });
  keep(s);
  const ev = [];
  for (const t of ['open', 'audio', 'transcript', 'toolCall', 'turnStart', 'turnEnd', 'usage', 'error', 'close', 'speechStart', 'speechEnd']) {
    s.on(t, e => ev.push({ t, ...e }));
  }
  await s.connect(CONFIG);
  return { fake, s, ev };
}
const sent = (fake, type) => fake.received.filter(m => m.type === type);

test('keys: the WebSocket transport needs a server key, the WebRTC one a Worker URL', () => {
  assert.throws(() => new OpenAIRealtimeSession({}), /needs apiKey/);
  assert.throws(() => new OpenAIRealtimeSession({ transport: 'webrtc' }), /needs callUrl/);
  assert.ok(new OpenAIRealtimeSession({ transport: 'webrtc', callUrl: '/commander/voice/call' }));
});

test('the session config: 24 kHz PCM in, text out, voice detection that never answers by itself, the voice tools', async () => {
  const { fake, s } = await open(async () => {}, { audioOut: false });
  const st = fake.sessions[0];
  assert.equal(st.type, 'realtime');
  assert.equal(st.model, 'gpt-realtime-2.1-mini');
  assert.deepEqual(st.audio.input.format, { type: 'audio/pcm', rate: 24000 });
  // speech in, text out (Stelian, Dec 16): no audio output at all, and no fixed language heard (English or Romanian)
  assert.deepEqual(st.output_modalities, ['text']);
  assert.equal(st.audio.output, undefined);
  assert.equal(st.audio.input.transcription.language, undefined);
  assert.match(st.audio.input.transcription.prompt, /English or Romanian/, 'a hint, never a fixed language');
  // (audio out only when asked: the prototype's measures)
  const audio = realtimeSession(CONFIG, { audioOut: true });
  assert.deepEqual(audio.output_modalities, ['audio']);
  assert.deepEqual(audio.audio.output.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(audio.audio.output.voice, 'marin');
  // (a text session's responses are text, even when audio is asked for; its own lines are shown, never sent)
  const said = [];
  s.on('said', (e) => said.push(e.text));
  s.respond({ audio: true });
  s.speak('On it.');
  assert.deepEqual(said, ['On it.']);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(sent(fake, 'response.create').map(m => m.response.output_modalities), [['text']]);
  // (the player's language as a system item: never a turn of the player's, never a response by itself)
  s.sendNote('The player now speaks Romanian: reply in Romanian from now on.');
  await new Promise(r => setTimeout(r, 50));
  const note = sent(fake, 'conversation.item.create').at(-1).item;
  assert.deepEqual([note.type, note.role, note.content[0].type], ['message', 'system', 'input_text']);
  assert.equal(sent(fake, 'response.create').length, 1);
  const td = st.audio.input.turn_detection;
  assert.equal(td.type, 'semantic_vad');
  assert.deepEqual(st.audio.input.noise_reduction, { type: 'far_field' });
  assert.equal(realtimeSession(CONFIG, { vad: 'server', silenceMs: 350 }).audio.input.turn_detection.silence_duration_ms, 350);
  assert.equal(td.create_response, false);
  assert.equal(td.interrupt_response, true);
  assert.deepEqual(st.tools.map(t => [t.type, t.name]), [['function', 'stop'], ['function', 'cancel_last'], ['function', 'dispatch_order']]);
  assert.equal(st.tools[2].parameters.properties.order.type, 'string');
  assert.equal(realtimeSession(CONFIG, { pushToTalk: true }).audio.input.turn_detection, null);
  s.close();
  await fake.close();
});

test('speech is detected but not answered until the game asks; then a tool call and spoken words', async () => {
  let asked = 0;
  const { fake, s, ev } = await open(async (api) => {
    asked++;
    api.call('dispatch_order', { order: 'train five knights' });
    await api.speak('On it.', 200);
  }, { hear: () => 'train five knights' });
  say(s, 300);
  await until(() => ev.some(e => e.t === 'speechEnd'));
  await until(() => ev.some(e => e.t === 'transcript' && e.role === 'player'));
  await wait(100);
  assert.equal(asked, 0, 'no response on its own (create_response false)');
  const audio = sent(fake, 'input_audio_buffer.append');
  assert.equal(Buffer.from(audio[0].audio, 'base64').length, 960, '20 ms at 24 kHz');
  assert.ok(ev.find(e => e.t === 'speechStart'));
  s.respond({ audio: true });
  await until(() => ev.some(e => e.t === 'turnEnd'));
  const call = ev.find(e => e.t === 'toolCall');
  assert.deepEqual([call.name, call.args], ['dispatch_order', { order: 'train five knights' }]);
  s.sendToolResult(call.id, call.name, { ok: true });
  await until(() => sent(fake, 'conversation.item.create').length === 1);
  const out = sent(fake, 'conversation.item.create')[0].item;
  assert.deepEqual([out.type, out.call_id, JSON.parse(out.output)], ['function_call_output', call.id, { ok: true }]);
  assert.equal(ev.filter(e => e.t === 'audio').reduce((n, e) => n + e.pcm.length, 0), 4800);
  assert.equal(ev.find(e => e.t === 'audio').rate, 24000);
  assert.ok(ev.some(e => e.t === 'transcript' && e.role === 'model' && e.text === 'On it.'));
  assert.equal(ev.find(e => e.t === 'turnEnd').interrupted, false);
  assert.ok(ev.find(e => e.t === 'usage' && e.output_token_details).output_token_details.audio_tokens > 0);
  assert.deepEqual(ev.find(e => e.t === 'usage' && e.transcription).transcription, { type: 'duration', seconds: 2 }, 'transcription usage too');
  s.close();
  await fake.close();
});

test('silent context is an item with no response; urgent context asks for a text-only response', async () => {
  const kinds = [];
  const { fake, s, ev } = await open(async (api, { response }) => { kinds.push(response.output_modalities); await api.speak('noted', 100); });
  s.sendContext('Game 1:00. Barracks finished at your main base.');
  await wait(100);
  assert.equal(sent(fake, 'response.create').length, 0);
  const item = sent(fake, 'conversation.item.create')[0].item;
  assert.deepEqual(item, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Game 1:00. Barracks finished at your main base.' }] });
  s.sendContext('Game 3:42. Lost 3 Guards at your main base.', { respond: true });
  await until(() => ev.some(e => e.t === 'turnEnd'));
  assert.deepEqual(kinds, [['text']]);
  assert.ok(!ev.some(e => e.t === 'audio'), 'no audio for a text-only response');
  s.speak('Under attack at your main base.');
  await until(() => ev.filter(e => e.t === 'turnEnd').length === 2);
  const sp = sent(fake, 'response.create').at(-1).response;
  assert.deepEqual([sp.output_modalities, sp.tool_choice], [['audio'], 'none']);
  assert.match(sp.instructions, /Under attack at your main base/);
  s.close();
  await fake.close();
});

test('barge-in: the server cuts the answer off when the player talks; the client cancels and truncates what was heard', async () => {
  const { fake, s, ev } = await open(async (api) => { await api.speak('A long answer.', 3000); });
  s.respond({ audio: true });
  await until(() => ev.filter(e => e.t === 'audio').length >= 3);
  for (const f of speech(100)) s.sendAudio(f);
  await until(() => ev.some(e => e.t === 'turnEnd' && e.interrupted));
  const n = ev.filter(e => e.t === 'audio').length;
  await wait(150);
  assert.ok(ev.filter(e => e.t === 'audio').length - n <= 1, 'audio stops');
  // a client-side barge-in (push-to-talk pressed, or the speaker still playing): cancel and truncate
  s.respond({ audio: true });
  await until(() => ev.filter(e => e.t === 'audio').length >= n + 3);
  s.interrupt(120);
  await until(() => sent(fake, 'response.cancel').length === 1);
  await until(() => sent(fake, 'conversation.item.truncate').length === 1);
  assert.equal(sent(fake, 'conversation.item.truncate')[0].audio_end_ms, 120);
  s.close();
  await fake.close();
});

test('push-to-talk: no voice detection; the key clears and commits the buffer', async () => {
  const { fake, s, ev } = await open(async () => {}, { pushToTalk: true });
  s.pushToTalk(true);
  for (const f of speech(200)) s.sendAudio(f);
  s.pushToTalk(false);
  await until(() => sent(fake, 'input_audio_buffer.commit').length === 1);
  assert.equal(sent(fake, 'input_audio_buffer.clear').length, 1);
  assert.deepEqual(ev.filter(e => e.t === 'speechStart' || e.t === 'speechEnd').map(e => e.t), ['speechStart', 'speechEnd']);
  s.close();
  await fake.close();
});

test('server: the Worker creates the call with the server key; the sideband meters responses and transcriptions and hangs up at the cap', async () => {
  const fake = keep(await startFakeOpenAI({ respond: async (api) => { await api.speak('ok', 400); } }));
  const session = { type: 'realtime', model: 'gpt-realtime-2.1-mini' };
  const { answer, callId } = await createCall({ sdp: 'v=0 offer', session, apiKey: 'server-key', api: fake.http });
  assert.match(answer, /fake answer/);
  assert.match(callId, /^rtc_/);
  assert.match(fake.created[0].contentType, /^multipart\/form-data/);
  assert.match(fake.created[0].body, /name="sdp"[\s\S]*v=0 offer/);
  assert.match(fake.created[0].body, /name="session"[\s\S]*gpt-realtime-2.1-mini/);
  await assert.rejects(createCall({ sdp: 'x', session }), /server key/);
  assert.throws(() => new Sideband({ callId, apiKey: 'k', model: 'gpt-unpriced', connect: nodeConnect(WebSocket) }), /no price/);
  assert.throws(() => new Sideband({ callId, apiKey: 'k' }), /connect/);
  const ends = [], usage = [];
  // (the transcription costs $0.0001, the response about $0.0003: the cap falls on the response)
  const sb = new Sideband({ callId, apiKey: 'server-key', capUsd: 0.0003, api: fake.http, host: fake.host, connect: nodeConnect(WebSocket),
    onEnd: e => ends.push(e), onUsage: u => usage.push(u) });
  keep(sb);
  await sb.opened;
  // (the call's own session: a client socket on the same call id, standing in for the browser's WebRTC call)
  const client = new WebSocket(`${fake.host}/v1/realtime?call_id=${callId}`, { headers: { Authorization: 'Bearer server-key' } });
  keep(client);
  await new Promise(r => client.on('open', r));
  // a transcription (the fake reports 2 s of it) is metered too
  for (const f of [...speech(300), ...speech(600, false)]) client.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.from(f.buffer).toString('base64') }));
  client.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', audio: { input: { format: { type: 'audio/pcm', rate: 24000 } } } } }));
  client.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
  await until(() => usage.length >= 1);
  assert.ok(usage[0].spent > 0 && usage[0].responses === 0, 'a transcription: metered, not a response');
  client.send(JSON.stringify({ type: 'response.create', response: { output_modalities: ['audio'] } }));
  await until(() => sb.responses === 1);
  await until(() => fake.hangups.includes(callId));
  // (the fake records the hang-up before it answers it: the Sideband ends once the answer is back)
  await until(() => ends.length > 0);
  assert.equal(ends[0].why, 'cap');
  client.close();
  sb.close();
  await fake.close();
});

test('the sideband: a lost socket reconnects once, then hangs up; a failed connect rejects and hangs up; hangups retry', async () => {
  const fake = keep(await startFakeOpenAI({}));
  const { callId } = await createCall({ sdp: 'v=0', session: {}, apiKey: 'k', api: fake.http });
  const ends = [];
  const sb = new Sideband({ callId, apiKey: 'k', api: fake.http, host: fake.host, connect: nodeConnect(WebSocket), onEnd: e => ends.push(e), backoffMs: 5 });
  keep(sb);
  await sb.opened;
  fake.drop();
  await until(() => sb.opens === 2 && sb.ws?.readyState === 1, 3000);
  assert.equal(ends.length, 0, 'reconnected once');
  fake.drop();
  await until(() => ends.length === 1);
  assert.equal(ends[0].why, 'lost');
  assert.ok(fake.hangups.includes(callId), 'a call nobody meters is hung up');
  // a connect that fails: opened rejects, and the call is hung up
  const ends2 = [];
  const bad = new Sideband({ callId: 'rtc_x', apiKey: 'k', api: fake.http, host: fake.host, onEnd: e => ends2.push(e), backoffMs: 5,
    connect: async () => { throw Error('refused'); } });
  await assert.rejects(bad.opened, /refused/);
  assert.deepEqual([ends2[0].why, fake.hangups.includes('rtc_x')], ['lost', true]);
  // a hangup that keeps failing: retried with backoff, then reported
  let tries = 0;
  const ends3 = [];
  const flaky = new Sideband({ callId: 'rtc_y', apiKey: 'k', api: 'http://x', host: fake.host, connect: nodeConnect(WebSocket), backoffMs: 1, hangupTries: 3,
    fetch: async () => { tries++; return { ok: false }; }, onEnd: e => ends3.push(e) });
  await flaky.opened;
  await flaky.hangupCall('cap');
  assert.deepEqual([tries, ends3[0].why], [3, 'hangup failed']);
  sb.close(); flaky.close();
  await fake.close();
});


test('usage cost: audio and text, cached at their own rates; an unpriced model is refused', () => {
  assert.throws(() => priceOf('gpt-unpriced'), /no price/);
  assert.throws(() => usageCost({}, 'gpt-unpriced'), /no price/);
  const u = { input_token_details: { text_tokens: 1000, audio_tokens: 2000, cached_tokens: 1500, cached_tokens_details: { text_tokens: 500, audio_tokens: 1000 } },
    output_token_details: { text_tokens: 100, audio_tokens: 1000 } };
  // audio in 1000 x 10 + cached audio 1000 x 0.30 + text in 500 x 0.60 + cached text 500 x 0.06 + out 100 x 2.40 + 1000 x 20
  assert.equal(Math.round(usageCost(u) * 1e8) / 1e8, Math.round((10000 + 300 + 300 + 30 + 240 + 20000) / 1e6 * 1e8) / 1e8);
});

test('a dropped session opens again and says so (the app resends its context)', async () => {
  const { fake, s, ev } = await open(async (api) => { await api.speak('back', 80); });
  fake.drop();
  await until(() => ev.filter(e => e.t === 'open').length === 2);
  assert.equal(ev.filter(e => e.t === 'open')[1].resumed, true);
  assert.equal(fake.sessions.length, 2, 'the session config sent again');
  s.respond({ audio: true });
  await until(() => ev.some(e => e.t === 'transcript' && e.text === 'back'));
  s.close();
  await fake.close();
});

test('one response at a time: an ask while one runs waits for it; cut-off arguments still give the order', async () => {
  const { readVoiceCall } = await import('../src/client/commander/voice/voice-tools.js');
  const { fake, s, ev } = await open(async (api) => { await api.speak('one', 200); });
  s.respond({ audio: true });
  s.respond({ audio: true });
  await until(() => ev.filter(e => e.t === 'turnEnd').length === 2);
  assert.equal(sent(fake, 'response.create').length, 2);
  assert.ok(!ev.some(e => e.t === 'error'));
  const c = readVoiceCall({ name: 'dispatch_order', args: { _malformed: '{"order":"Build a Barracks by the east mine.","urg' } });
  assert.deepEqual([c.kind, c.order, c.salvaged], ['dispatch', 'Build a Barracks by the east mine.', true]);
  assert.match(realtimeSession(CONFIG).max_output_tokens.toString(), /^1000$/);
  s.close();
  await fake.close();
});

test('the shared session config: the voice tools and instructions, its own four orders by default', async () => {
  const { voiceSessionConfig } = await import('../src/client/commander/voice/server.js');
  const on = voiceSessionConfig(), off = voiceSessionConfig({ direct: false });
  assert.deepEqual(on.tools.map(t => t.name), ['stop', 'cancel_last', 'dispatch_order', 'train', 'hold', 'your_turn', 'details']);
  assert.deepEqual(off.tools.map(t => t.name), ['stop', 'cancel_last', 'dispatch_order', 'details']);
  assert.match(on.instructions, /Orders you carry out yourself/);
  assert.equal(on.audio.input.turn_detection.type, 'semantic_vad');
  assert.equal(on.audio.input.turn_detection.eagerness, 'low', "slow to end a turn: a battle's noise less often a turn of its own");
  assert.equal(voiceSessionConfig({ eagerness: 'auto' }).audio.input.turn_detection.eagerness, 'auto', 'still chosen by a caller (the lab)');
  assert.equal(on.model, 'gpt-realtime-2.1-mini');
});
