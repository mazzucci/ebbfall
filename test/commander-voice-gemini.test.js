// The Gemini Live voice provider (src/client/commander/voice/gemini-live.js) against a local fake of the protocol
// (claude/commander-voice/fake-gemini.mjs): the setup it sends, audio and tool calls both ways, silent and answered
// text context, barge-in, and resuming on goAway. Never connects to Google.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiLiveSession, GEMINI_LIVE, geminiSetup } from '../src/client/commander/voice/gemini-live.js';
import { TOOLS } from '../src/client/commander/voice/tools.js';
import { startFakeGemini } from '../claude/commander-voice/fake-gemini.mjs';

// Everything a test opens (fakes, sessions, sidebands, sockets), closed after it whether it passed or failed: a test
// that fails midway leaves nothing running, and the file always ends.
const live = [];
const keep = (...xs) => { live.push(...xs); return xs[0]; };
afterEach(async () => {
  for (const x of live.splice(0).reverse()) {
    try { await Promise.race([x.close?.(), new Promise(r => setTimeout(r, 2000).unref())]); } catch { /* closed */ }
  }
});

const CONFIG = { instructions: 'Be brief.', tools: TOOLS, voice: 'Kore' };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(pred, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw Error('timed out');
    await wait(5);
  }
}

/** `ms` of a 16 kHz tone loud enough to count as speech (or silence), in 20 ms frames. */
function speech(ms, loud = true) {
  const out = [];
  for (let t = 0; t < ms; t += 20) {
    const f = new Int16Array(320);
    if (loud) for (let i = 0; i < 320; i++) f[i] = Math.round(8000 * Math.sin(2 * Math.PI * 300 * (t * 16 + i) / 16000));
    out.push(f);
  }
  return out;
}
const say = (s, ms) => { for (const f of [...speech(ms), ...speech(700, false)]) s.sendAudio(f); };

async function open(respond, opts = {}) {
  const fake = keep(await startFakeGemini({ respond }));
  const s = new GeminiLiveSession({ apiKey: 'test-key', host: fake.host, ...opts });
  keep(s);
  const ev = [];
  for (const t of ['open', 'audio', 'transcript', 'toolCall', 'toolCancel', 'turnStart', 'turnEnd', 'usage', 'error', 'close']) {
    s.on(t, e => ev.push({ t, ...e }));
  }
  await s.connect(CONFIG);
  return { fake, s, ev };
}

test('keys come only from the constructor, and the URL carries them', () => {
  assert.throws(() => new GeminiLiveSession({}), /pass apiKey or token/);
  const k = new GeminiLiveSession({ apiKey: 'a b', WebSocket: class {} });
  assert.equal(k.url(), `${GEMINI_LIVE.host}${GEMINI_LIVE.path}?key=a%20b`);
  const t = new GeminiLiveSession({ token: 'tok', WebSocket: class {} });
  assert.match(t.url(), /BidiGenerateContentConstrained\?access_token=tok$/);
});

test('the setup message names the model, the voice, the tools and the session features', async () => {
  const { fake, s } = await open(async () => {});
  const st = fake.setups[0];
  assert.equal(st.model, 'models/gemini-4-live');
  assert.deepEqual(st.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(st.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.equal(st.systemInstruction.parts[0].text, 'Be brief.');
  const fd = st.tools[0].functionDeclarations;
  assert.deepEqual(fd.map(f => [f.name, f.behavior]), [['plan_edit', 'NON_BLOCKING'], ['details', 'BLOCKING']]);
  assert.equal(fd[0].parameters.type, 'OBJECT');
  assert.equal(fd[0].parameters.properties.lines.type, 'ARRAY');
  assert.equal(fd[0].parameters.properties.lines.items.type, 'STRING');
  assert.deepEqual(st.inputAudioTranscription, {});
  assert.deepEqual(st.outputAudioTranscription, {});
  assert.equal(st.realtimeInputConfig.activityHandling, 'START_OF_ACTIVITY_INTERRUPTS');
  assert.deepEqual(st.sessionResumption, {});
  assert.equal(st.contextWindowCompression.slidingWindow.targetTokens, 24000);
  assert.equal(geminiSetup(CONFIG, { compression: false }).setup.contextWindowCompression, undefined);
  s.close();
  await fake.close();
});

test('speech in, a tool call and its answer, then spoken audio out at 24 kHz', async () => {
  let got = null;
  const { fake, s, ev } = await open(async (api, why) => {
    assert.equal(why.kind, 'speech');
    got = await api.toolCall('details', { topic: 'army' });
    await api.speak('Army is home.', 200);
  });
  s.on('toolCall', (c) => s.sendToolResult(c.id, c.name, { answer: 'Army 3.' }));
  say(s, 300);
  await until(() => ev.some(e => e.t === 'turnEnd'));
  const audio = fake.received.filter(m => m.realtimeInput?.audio);
  assert.ok(audio.length >= 50);
  assert.equal(audio[0].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.equal(Buffer.from(audio[0].realtimeInput.audio.data, 'base64').length, 640);
  assert.deepEqual(got, { id: 'call-1', name: 'details', response: { answer: 'Army 3.' } });
  const types = ev.map(e => e.t);
  assert.ok(types.indexOf('turnStart') < types.indexOf('audio'));
  const call = ev.find(e => e.t === 'toolCall');
  assert.deepEqual([call.name, call.args], ['details', { topic: 'army' }]);
  const out = ev.filter(e => e.t === 'audio');
  assert.equal(out[0].rate, 24000);
  assert.equal(out.reduce((n, e) => n + e.pcm.length, 0), 4800);
  assert.ok(ev.some(e => e.t === 'transcript' && e.role === 'model' && e.text === 'Army is home.'));
  assert.ok(ev.some(e => e.t === 'transcript' && e.role === 'player'));
  assert.equal(ev.find(e => e.t === 'turnEnd').interrupted, false);
  assert.ok(ev.some(e => e.t === 'usage' && e.totalTokenCount === 120));
  s.close();
  await fake.close();
});

test('context goes silently unless an answer is asked for; a non-blocking result carries its scheduling', async () => {
  const asked = [];
  const { fake, s, ev } = await open(async (api, why) => {
    asked.push(why.text);
    await api.toolCall('plan_edit', { lines: ['{"op":"pause"}'] });
  });
  s.on('toolCall', (c) => s.sendToolResult(c.id, c.name, { results: ['pause ok'], ok: 1, notOk: 0 }));
  s.sendContext('Game 1:00. Barracks finished.');
  await wait(100);
  assert.equal(asked.length, 0);
  s.sendContext('Game 3:42. Lost 3 Guards at your main base.', { respond: true });
  await until(() => ev.some(e => e.t === 'turnEnd'));
  assert.deepEqual(asked, ['Game 3:42. Lost 3 Guards at your main base.']);
  const cc = fake.received.filter(m => m.clientContent);
  assert.deepEqual(cc.map(m => m.clientContent.turnComplete), [false, true]);
  assert.deepEqual(cc[0].clientContent.turns, [{ role: 'user', parts: [{ text: 'Game 1:00. Barracks finished.' }] }]);
  const tr = fake.received.find(m => m.toolResponse).toolResponse.functionResponses[0];
  assert.equal(tr.response.scheduling, 'SILENT');
  s.close();
  await fake.close();
});

test('barge-in: the player talking over the model cuts it off and cancels its pending call', async () => {
  let n = 0;
  const { fake, s, ev } = await open(async (api) => {
    if (++n === 1) {
      await api.speak('A long answer that goes on.', 3000);
      await api.toolCall('details', { topic: 'plan' });
    } else await api.speak('Yes?', 120);
  });
  s.on('toolCall', () => {}); // (never answered: the barge-in cancels it)
  say(s, 300);
  await until(() => ev.filter(e => e.t === 'audio').length >= 3);
  // the player talks again while the model speaks
  for (const f of speech(200)) s.sendAudio(f);
  await until(() => ev.some(e => e.t === 'turnEnd' && e.interrupted));
  const heard = ev.filter(e => e.t === 'audio').length;
  await wait(200);
  assert.ok(ev.filter(e => e.t === 'audio').length - heard <= 1, 'audio stops at the interruption');
  for (const f of speech(700, false)) s.sendAudio(f);
  await until(() => ev.some(e => e.t === 'transcript' && e.text === 'Yes?'));
  assert.ok(!ev.some(e => e.t === 'toolCall' && e.args?.topic === 'plan'), 'the cut-off answer never got to its call');
  s.close();
  await fake.close();
});

test('goAway: the session resumes on a new socket with the last handle and carries on', async () => {
  const { fake, s, ev } = await open(async (api, why) => { await api.speak(why.text ?? 'ok', 80); });
  s.sendContext('first', { respond: true });
  await until(() => ev.filter(e => e.t === 'turnEnd').length === 1);
  await until(() => s.handle === 'handle-1');
  fake.goAway();
  await until(() => fake.setups.length === 2);
  assert.deepEqual(fake.setups[1].sessionResumption, { handle: 'handle-1' });
  await until(() => s.ready);
  s.sendContext('second', { respond: true });
  await until(() => ev.some(e => e.t === 'transcript' && e.text === 'second'));
  assert.equal(ev.filter(e => e.t === 'open').length, 2);
  assert.ok(!ev.some(e => e.t === 'close' && e.code !== 1000), 'no unexpected close');
  s.close();
  await fake.close();
});

test('barge-in during a tool call: the call is cancelled and the turn ends interrupted', async () => {
  const { fake, s, ev } = await open(async (api) => { await api.toolCall('details', { topic: 'enemy' }); });
  s.on('toolCall', () => {}); // (left unanswered while the player talks)
  say(s, 300);
  await until(() => ev.some(e => e.t === 'toolCall'));
  const id = ev.find(e => e.t === 'toolCall').id;
  for (const f of speech(100)) s.sendAudio(f);
  await until(() => ev.some(e => e.t === 'toolCancel'));
  assert.deepEqual(ev.find(e => e.t === 'toolCancel').ids, [id]);
  await until(() => ev.some(e => e.t === 'turnEnd' && e.interrupted));
  s.close();
  await fake.close();
});
