// The voice commander's server side (site/commander/voice.js, realtime.js, routes.js voice/call, do.js), against the
// voice prototype's local fake of OpenAI Realtime (claude/commander-voice/fake-openai.mjs; no network): the call made
// with the server key and the voice's own session config, its sideband metering each response and transcription into
// the call's reservation, a hang-up at the cap, at the game's end, at sign-out, on the kill switch and at the deadline,
// the call joined again after an eviction, the guards on the route, and the transcripts traced (scrubbed, never audio).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startFakeOpenAI } from '../claude/commander-voice/fake-openai.mjs';
import worker from '../site/worker.js';
import { CommanderGame } from '../site/commander/do.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage, call } from '../site/commander/rpc.js';
import { sign, playerKey } from '../site/commander/token.js';
import { voiceSession, usageCost, sidesOf } from '../site/commander/realtime.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { HEADER } from './fixtures/commander-header.js';

const ORIGIN = 'https://ebbfall.com', GAME = '0123456789abcdef', SDP = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=offer\r\n';
const hello = () => JSON.stringify({ t: 'hello', proto: 1, build: 'b', game: GAME, people: 'kingdom', level: 1, map: 8, size: 128 });
const turn = (n) => JSON.stringify({ t: 'turn', n, at: '0:00', lines: [], header: HEADER, why: 'start' });
const wait = async (pred, ms = 3000) => { const t0 = Date.now(); while (!(await pred())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 10)); } };
import { nodeConnect, Sideband, workerConnect } from '../src/client/commander/voice/server.js';
import { gapRate, repriced } from '../site/commander/voice.js';
const connect = nodeConnect(WebSocket); // (the voice's own Node connect, as the Worker's is its workerConnect)

/** A signed-in player, the budget and a game object on the fake, the game started. */
async function setup(t, envOver = {}, fakeOpts = {}) {
  const fake = await startFakeOpenAI({ respond: async (api) => { await api.speak('On it.', 400); }, ...fakeOpts });
  const games = new Map();
  // (every sideband closed before the fake goes, and the fake's going bounded: nothing of this test outlives it)
  t.after(async () => {
    for (const g of games.values()) { try { g.voiceCalls?.sideband?.close(); } catch { /* closed */ } }
    await Promise.race([fake.close(), new Promise(r => setTimeout(r, 2000).unref())]);
  });
  const env = { COMMANDER_SECRET: 'secret', COMMANDER_ALLOW: 'all', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5', OPENAI_API_KEY: 'sk-test',
    COMMANDER_VOICE: 'on', COMMANDER_VOICE_GAME_USD: '0.5', COMMANDER_VOICE_DAY_USD: '2', COMMANDER_VOICE_MINUTES: '30', ...envOver };
  const players = new Map(), budget = new CommanderBudget({ storage: memoryStorage() }, env);
  const playerOf = (k) => { if (!players.has(k)) players.set(k, new CommanderPlayer({ storage: memoryStorage() })); return players.get(k); };
  const key = await playerKey('secret', 'sub-1');
  const player = playerOf(key);
  await call(player, 'signin', { sub: 'sub-1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const att = { key, g: (await call(player, 'get')).gen, e: Math.floor(Date.now() / 1000) + 3600 };
  const sent = [], ws = { send: (m) => sent.push(JSON.parse(m)), close() { ws.closed = true; }, deserializeAttachment: () => att };
  const storage = memoryStorage(), state = { storage, getWebSockets: () => [ws] };
  Object.assign(env, {
    COMMANDER_PLAYER: { idFromName: k => k, get: playerOf },
    COMMANDER_BUDGET: { idFromName: k => k, get: () => budget },
    COMMANDER_GAME: { idFromName: k => k, get: (k) => games.get(k) },
  });
  const deps = { api: fake.http, host: fake.host, connect, fetch: (...a) => fetch(...a) };
  const made = [];
  const make = () => { const g = new CommanderGame(state, env); g.voiceDeps = deps; games.set(key, g); games.set(made.push(g), g); return g; };
  const game = make();
  await game.webSocketMessage(ws, hello());
  await game.webSocketMessage(ws, turn(1));
  const voice = (g = game) => g.fetch(new Request('https://do/voice', { method: 'POST', body: SDP,
    headers: { 'X-Commander-Player': key, 'X-Commander-Sign-In': `${att.g}.${att.e}`, 'Content-Type': 'application/sdp' } }));
  // the browser's end of the call: a socket on it, as the WebRTC data channel would be
  const browser = async (callId) => connect(`${fake.host}/v1/realtime?call_id=${callId}`, { Authorization: 'Bearer browser' });
  return { fake, env, budget, player, key, att, ws, sent, storage, state, game, make, voice, browser, games, deps };
}

test('a voice call: made with the server key and the voice\'s session, answered with the SDP and the call id; its replies metered', { timeout: 60000 }, async t => {
  const x = await setup(t);
  const res = await x.voice();
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Content-Type'), 'application/sdp');
  assert.match(await res.text(), /^v=0\r\n/);
  const callId = res.headers.get('Location').split('/').pop();
  assert.match(callId, /^rtc_\d+$/);
  const [made] = x.fake.created;
  assert.equal(made.auth, 'Bearer sk-test', 'the server key, never the browser\'s');
  assert.match(made.contentType, /^multipart\/form-data/);
  const session = JSON.parse(/name="session"\r\n\r\n([^\r]*)\r\n/.exec(made.body)[1]);
  assert.deepEqual(session, voiceSession(undefined, sidesOf('kingdom')), 'the voice\'s own session config, naming both sides');
  assert.equal(session.model, 'gpt-realtime-2.1-mini');
  assert.deepEqual(session.audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'auto', create_response: false, interrupt_response: true });
  assert.deepEqual(session.audio.input.noise_reduction, { type: 'far_field' });
  assert.deepEqual(session.tools.map(tl => tl.name), ['stop', 'cancel_last', 'dispatch_order', 'train', 'hold', 'your_turn', 'details']);
  const rec = await x.storage.get('voice');
  assert.equal(rec.callId, callId);
  assert.equal(rec.allowance, 0.5);
  assert.equal((await call(x.budget, 'status')).reserved, 0.5, 'the call\'s allowance reserved in the month\'s budget');
  // the browser asks for a reply; the sideband meters it
  const b = await x.browser(callId);
  t.after(() => b.close());
  b.send(JSON.stringify({ type: 'response.create', response: {} }));
  await wait(async () => (await x.storage.get('voice')).spent > 0);
  const spent = (await x.storage.get('voice')).spent;
  const expected = usageCost({ input_tokens: 380, output_tokens: 28, input_token_details: { text_tokens: 300, audio_tokens: 80, cached_tokens: 256 }, output_token_details: { text_tokens: 20, audio_tokens: 8 } });
  assert.ok(Math.abs(spent - expected) < 1e-9, `${spent} vs ${expected}`);
  // the game ends: the call hung up, the budget settled at the spend, the player's day grown by it
  await x.game.webSocketMessage(x.ws, JSON.stringify({ t: 'end', result: 'won', at: '9:00' }));
  assert.deepEqual(x.fake.hangups, [callId]);
  assert.equal(await x.storage.get('voice'), undefined);
  const st = await call(x.budget, 'status');
  assert.equal(st.reserved, 0);
  assert.ok(Math.abs(st.usd - spent) < 1e-12);
  assert.ok(Math.abs((await call(x.player, 'voice', {})).usd - spent) < 1e-12);
});

test('a hang-up at the call\'s cap; the day\'s cap bounds the next call; no live game, no call', { timeout: 60000 }, async t => {
  const x = await setup(t, { COMMANDER_VOICE_GAME_USD: '0.0015', COMMANDER_VOICE_DAY_USD: '0.0025' }, { respond: async (api) => { await api.speak('A long answer.', 2000); } });
  const res = await x.voice();
  const callId = res.headers.get('Location').split('/').pop();
  const b = await x.browser(callId);
  t.after(() => b.close());
  for (let i = 0; i < 6 && !x.fake.hangups.length; i++) {
    b.send(JSON.stringify({ type: 'response.create', response: {} }));
    await wait(async () => x.fake.hangups.length > 0 || (await x.storage.get('voice'))?.spent > i * 0.0003, 5000).catch(() => {});
  }
  await wait(() => x.fake.hangups.length > 0, 8000);
  assert.deepEqual(x.fake.hangups, [callId], 'hung up at the cap');
  await wait(async () => (await x.storage.get('voice')) === undefined);
  // (the hang-up settles after it clears the record: the day's spend lands a moment later)
  await wait(async () => (await call(x.player, 'voice', {})).usd >= 0.0015).catch(() => {});
  const day = (await call(x.player, 'voice', {})).usd;
  assert.ok(day >= 0.0015, `the day holds what the call spent (${day})`);
  // what is left of the day is under a cent: refused
  const again = await x.voice();
  assert.equal(again.status, 429);
  assert.equal((await again.json()).error, 'limit');
  // no live game: refused
  await x.game.webSocketMessage(x.ws, JSON.stringify({ t: 'end', result: 'left', at: '9:00' }));
  const none = await x.voice();
  assert.equal(none.status, 409);
  assert.equal((await none.json()).error, 'nogame');
});

test('the call outlives an eviction: the new instance joins the sideband at once, the gap charged, metering goes on', { timeout: 60000 }, async t => {
  const x = await setup(t);
  const res = await x.voice();
  const callId = res.headers.get('Location').split('/').pop();
  assert.ok(await x.storage.getAlarm() > Date.now(), 'an alarm while the call lives');
  // (the object evicted: its sideband gone with it, the call itself lives on at OpenAI; last seen alive 10 s ago)
  x.game.voiceCalls.sideband.closing = true;
  x.fake.drop();
  const rec = await x.storage.get('voice');
  await x.storage.put('voice', { ...rec, alive: Date.now() - 10000 });
  const game2 = x.make(); // (a new instance, the same storage)
  await game2.webSocketMessage(x.ws, JSON.stringify({ t: 'ping' })).catch(() => {}); // (its first event, not the alarm)
  await game2.wake();
  assert.ok(game2.voiceCalls?.sideband?.ws, 'joined again on the first event');
  const charged = (await x.storage.get('voice')).spent;
  assert.ok(charged >= 10 * gapRate(rec.model) && charged < 12 * gapRate(rec.model), `the 10 s nobody metered charged (${charged})`);
  assert.ok((await x.storage.get('voice')).alive >= Date.now() - 1000);
  await game2.alarm();
  assert.equal(x.fake.hangups.length, 0);
  const b = await x.browser(callId);
  t.after(() => b.close());
  b.send(JSON.stringify({ type: 'response.create', response: {} }));
  await wait(async () => (await x.storage.get('voice')).spent > charged);
  assert.ok(await x.storage.getAlarm() > Date.now(), 'still checked');
  // a sideband that will not come back three times: the call ends
  const game3 = x.make();
  game3.voiceDeps = { ...x.deps, connect: async () => { throw new Error('gone'); } };
  for (let i = 0; i < 3; i++) await game3.alarm();
  assert.equal(await x.storage.get('voice'), undefined);
  assert.ok(x.fake.hangups.includes(callId));
  // a gap long enough to spend the allowance: hung up at once, charged the allowance
  const y = await setup(t);
  const r2 = await y.voice();
  const id2 = r2.headers.get('Location').split('/').pop();
  y.game.voiceCalls.sideband.closing = true;
  y.fake.drop();
  await y.storage.put('voice', { ...(await y.storage.get('voice')), alive: Date.now() - 3600000 });
  await y.make().wake();
  assert.ok(y.fake.hangups.includes(id2));
  assert.equal(await y.storage.get('voice'), undefined);
  await wait(async () => (await call(y.player, 'voice', {})).usd > 0);
  assert.equal((await call(y.player, 'voice', {})).usd, 0.5, 'the whole allowance');
  assert.equal((await call(y.budget, 'status')).reserved, 0);
  // a sign-out on a new instance racing its rejoin: hung up and settled once, no record written back
  const z = await setup(t);
  const r3 = await z.voice();
  const id3 = r3.headers.get('Location').split('/').pop();
  z.game.voiceCalls.sideband.closing = true;
  z.fake.drop();
  await z.storage.put('voice', { ...(await z.storage.get('voice')), alive: Date.now() - 5000 });
  const vz = z.make().voice();
  await Promise.all([vz.hangup('signout'), vz.resume()]); // (the hang-up asked first, the rejoin right behind it)
  await wait(() => z.fake.hangups.includes(id3));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(await z.storage.get('voice'), undefined, 'no record written back');
  assert.equal((await call(z.budget, 'status')).reserved, 0);
  const dayZ = (await call(z.player, 'voice', {})).usd;
  assert.ok(dayZ < 8 * gapRate('gpt-realtime-2.1-mini'), `the day grew once (${dayZ})`);
  // no sideband here and no rejoin first, the gap charged all the same: an alarm-woken instance hanging up on the
  // switch, and a sign-out on a new instance
  for (const how of ['alarm', 'signout']) {
    const w = await setup(t);
    const rw = await w.voice();
    const idw = rw.headers.get('Location').split('/').pop();
    w.game.voiceCalls.sideband.closing = true;
    w.fake.drop();
    await w.storage.put('voice', { ...(await w.storage.get('voice')), alive: Date.now() - 10000 });
    const gw = w.make();
    if (how === 'alarm') { w.env.COMMANDER_VOICE = 'off'; await gw.alarm(); } else await gw.fetch(new Request('https://do/close', { method: 'POST' }));
    await wait(() => w.fake.hangups.includes(idw));
    await wait(async () => (await call(w.budget, 'status')).reserved === 0);
    await wait(async () => (await call(w.player, 'voice', {})).usd > 0).catch(() => {});
    const day = (await call(w.player, 'voice', {})).usd, rate = gapRate('gpt-realtime-2.1-mini');
    assert.ok(day >= 10 * rate && day < 12 * rate, `${how}: the 10 s nobody metered charged (${day})`);
    assert.ok(Math.abs((await call(w.budget, 'status')).usd - day) < 1e-9, `${how}: the month too`);
  }
});

test('two starts at once on one game: one call, the other refused while it starts; a dead start\'s marker; a sign-out mid-start', { timeout: 60000 }, async t => {
  const x = await setup(t);
  const [a, b] = await Promise.all([x.voice(), x.voice()]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const ok = a.status === 201 ? a : b, busy = a.status === 201 ? b : a;
  assert.equal((await busy.json()).error, 'busy');
  assert.equal(x.fake.created.length, 1, 'one call made at OpenAI');
  const callId = ok.headers.get('Location').split('/').pop();
  assert.equal((await x.storage.get('voice')).callId, callId);
  assert.equal(await x.storage.get('voice-starting'), undefined, 'the marker gone with the start');
  assert.equal((await call(x.budget, 'status')).reserved, 0.5, 'one reservation');
  // an instance that died mid-start left its marker: refused until it is stale, then a new call replaces the old one
  await x.storage.put('voice-starting', { at: Date.now() });
  const g = x.make();
  assert.equal((await x.voice(g)).status, 409);
  await x.storage.put('voice-starting', { at: Date.now() - 61000 });
  const again = await x.voice(g);
  assert.equal(again.status, 201);
  assert.ok(x.fake.hangups.includes(callId), 'the old call hung up');
  // a sign-out while a call is being made: made, then hung up, never left running with no record
  const g2 = x.make();
  const [mid] = await Promise.all([x.voice(g2), new Promise(r => setTimeout(r, 1)).then(() => g2.fetch(new Request('https://do/close', { method: 'POST' })))]);
  const midId = mid.headers.get('Location')?.split('/').pop();
  if (midId) await wait(() => x.fake.hangups.includes(midId));
  assert.equal(await x.storage.get('voice'), undefined);
  await wait(async () => (await call(x.budget, 'status')).reserved === 0);
  assert.equal(x.fake.created.filter(c => !x.fake.hangups.includes(c.callId)).length, 0, 'every call made was hung up');
});

test('another price asked for: model, transcription model, modalities, more output tokens; fewer tokens or other fields are fine', () => {
  const want = voiceSession('gpt-realtime-2.1-mini');
  assert.equal(repriced(want, want), false);
  assert.equal(repriced({ ...want, model: 'gpt-realtime-2.1' }, want), true);
  assert.equal(repriced({ ...want, output_modalities: ['audio', 'text'] }, want), true);
  assert.equal(repriced({ ...want, max_output_tokens: 'inf' }, want), true);
  assert.equal(repriced({ ...want, max_output_tokens: 4096 }, want), true);
  assert.equal(repriced({ ...want, max_output_tokens: 200 }, want), false);
  assert.equal(repriced({ ...want, audio: { ...want.audio, input: { ...want.audio.input, transcription: { model: 'gpt-4o-transcribe' } } } }, want), true);
  assert.equal(repriced({ ...want, instructions: 'other', audio: { ...want.audio, input: { ...want.audio.input, noise_reduction: null } } }, want), false);
  assert.equal(repriced({ type: 'realtime' }, want), false, 'fields left out are not compared');
  // a dated snapshot of the same model is the same price; anything else after it is not
  assert.equal(repriced({ ...want, model: 'gpt-realtime-2.1-mini-2026-10-01' }, want), false);
  assert.equal(repriced({ ...want, audio: { ...want.audio, input: { ...want.audio.input, transcription: { model: want.audio.input.transcription.model + '-2025-12-15' } } } }, want), false);
  for (const m of ['gpt-realtime-2.1-mini-large', 'gpt-realtime-2.1-mini-2026-10', 'gpt-realtime-2.1-mini-2026-10-01-pro', 'gpt-realtime-2.1-mini2026-10-01', 'gpt-realtime-2.1']) {
    assert.equal(repriced({ ...want, model: m }, want), true, m);
  }
  assert.ok(gapRate('gpt-realtime-2.1') > gapRate('gpt-realtime-2.1-mini'));
});

test('a hang-up waits briefly for a response it cut short to report its usage, then closes; none in flight: at once', async () => {
  const sock = Object.assign(new EventTarget(), { close() { sock.closed = true; } });
  const msg = (m) => sock.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) }));
  let ended = null;
  const sb = new Sideband({ callId: 'c1', apiKey: 'k', connect: async () => sock, fetch: async () => new Response(null, { status: 200 }),
    backoffMs: 1, drainMs: 2000, onEnd: (e) => { ended = e; } });
  await sb.opened;
  msg({ type: 'response.created', response: { id: 'r1', status: 'in_progress' } });
  const done = sb.hangupCall('end');
  await new Promise(r => setTimeout(r, 50));
  assert.ok(!sock.closed && !ended, 'still open for the response cut short');
  msg({ type: 'response.done', response: { id: 'r1', status: 'cancelled', usage: { output_token_details: { audio_tokens: 100 } } } });
  await done;
  assert.ok(sock.closed);
  assert.ok(ended.spent > 0, 'its usage metered');
  const sock2 = Object.assign(new EventTarget(), { close() { sock2.closed = true; } });
  const sb2 = new Sideband({ callId: 'c2', apiKey: 'k', connect: async () => sock2, fetch: async () => new Response(null, { status: 200 }), backoffMs: 1 });
  await sb2.opened;
  const t0 = Date.now();
  await sb2.hangupCall('end');
  assert.ok(sock2.closed && Date.now() - t0 < 500, 'nothing in flight: closed at once');
});

test('hang-ups: sign-out, the kill switch, the deadline, another model asked for by the browser', { timeout: 60000 }, async t => {
  for (const how of ['signout', 'off', 'deadline', 'model', 'transcription', 'notopen']) {
    const x = await setup(t);
    const res = await x.voice();
    const callId = res.headers.get('Location').split('/').pop();
    if (how === 'signout') await x.game.fetch(new Request('https://do/close', { method: 'POST' }));
    if (how === 'off') { x.env.COMMANDER_OFF = '1'; await x.make().alarm(); }
    if (how === 'notopen') { x.env.COMMANDER_ALLOW = 'owner'; await x.make().alarm(); }
    if (how === 'deadline') { const g = x.make(); g.voiceDeps = { ...x.deps, now: () => Date.now() + 31 * 60000 }; await g.alarm(); }
    if (how === 'model') {
      const b = await x.browser(callId);
      t.after(() => b.close());
      b.send(JSON.stringify({ type: 'session.update', session: voiceSession('gpt-realtime-2.1') }));
    }
    if (how === 'transcription') {
      const b = await x.browser(callId), v = voiceSession();
      t.after(() => b.close());
      b.send(JSON.stringify({ type: 'session.update', session: { ...v, audio: { ...v.audio, input: { ...v.audio.input, transcription: { model: 'gpt-4o-transcribe', language: 'en' } } } } }));
    }
    await wait(() => x.fake.hangups.includes(callId)).catch(() => {});
    assert.ok(x.fake.hangups.includes(callId), `${how}: hung up`);
    await wait(async () => (await x.storage.get('voice')) === undefined);
    await wait(async () => (await call(x.budget, 'status')).reserved === 0).catch(() => {});
    assert.equal((await call(x.budget, 'status')).reserved, 0, `${how}: settled`);
  }
});

test('the route: the socket\'s checks, then the call guards (calls off: refused clearly), the SDP, the game object', { timeout: 60000 }, async t => {
  const x = await setup(t);
  const cookie = 'ebc=' + await sign('secret', x.key, x.att.g);
  const post = (env, { origin = ORIGIN, type = 'application/sdp', c = cookie } = {}) => worker.fetch(new Request(`${ORIGIN}/api/commander/voice/call`, {
    method: 'POST', body: SDP, headers: { Origin: origin, 'Content-Type': type, ...(c ? { Cookie: c } : {}) } }), env);
  const ok = await post(x.env);
  assert.equal(ok.status, 201, 'through the Worker to the game object');
  assert.match(ok.headers.get('Location'), /^\/api\/commander\/voice\/call\/rtc_\d+$/);
  assert.equal((await post(x.env, { c: null })).status, 401);
  assert.equal((await post(x.env, { origin: 'https://evil.example.com' })).status, 401);
  assert.equal((await post(x.env, { type: 'application/json' })).status, 415);
  assert.equal((await post({ ...x.env, COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: 'sub:someone-else' })).status, 403);
  // config's voice: whether the client offers its toggle (every guard open, on the Worker)
  const config = async (env) => (await (await worker.fetch(new Request(`${ORIGIN}/api/commander/config`), env)).json()).voice;
  assert.equal(await config(x.env), true);
  for (const over of [{ COMMANDER_VOICE: 'off' }, { COMMANDER_VOICE: '' }, { COMMANDER_CALLS: 'off' }, { COMMANDER_MONTHLY_USD: '0' }, { OPENAI_API_KEY: '' }, { COMMANDER_OFF: '1' }]) {
    assert.equal(await config({ ...x.env, ...over }), false, `config: ${JSON.stringify(over)}`);
    const r = await post({ ...x.env, ...over });
    assert.equal(r.status, 503, JSON.stringify(over));
    if (!over.COMMANDER_OFF) assert.deepEqual(await r.json(), { error: 'off', message: 'Voice is switched off for now.' });
  }
  // the live site's vars (Stelian's test, Dec 16): the voice on, under its caps and the month's
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /^COMMANDER_VOICE = "on"/m);
  assert.match(toml, /^COMMANDER_VOICE_GAME_USD = "0\.5"$/m);
  assert.match(toml, /^COMMANDER_VOICE_DAY_USD = "2"$/m);
});

test('spoken orders enter the turn as typed text marked spoken; the call\'s transcripts are traced, scrubbed, never audio', { timeout: 60000 }, async t => {
  const x = await setup(t, {}, { hear: () => 'call me at 617 555 0142 and train five guards' });
  const { Session } = await import('../site/commander/session.js');
  const seen = [];
  const brain = { mock: true, async *turn(a) { seen.push(a); yield { done: { content: null, usage: null, usd: 0 } }; } };
  const s = new Session({ send: () => {}, ports: { brain, hello: async () => ({ ok: true }), reserve: async () => ({ ok: true }), settle: async () => {} } });
  await s.receive(hello());
  await s.receive(JSON.stringify({ t: 'turn', n: 1, at: '0:10', lines: [], header: HEADER, why: 'typed', typed: 'train five guards', spoken: true }));
  await s.idle();
  assert.deepEqual(seen[0].typed, ['train five guards']);
  assert.match(seen[0].messages.at(-1).content, /player \(spoken\): "train five guards"/);
  // tracing on: the call's span and what it heard, scrubbed
  const rows = [];
  const bt = async (url, init) => {
    if (url.endsWith('/project')) return Response.json({ id: 'p' });
    rows.push(...JSON.parse(init.body).events);
    return Response.json({});
  };
  const { tracer } = await import('../site/commander/trace.js');
  const { settings } = await import('../site/commander/config.js');
  const g = x.make();
  g.tracer = tracer(settings({ ...x.env, COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt', BRAINTRUST_PROJECT: 'p' }), { fetch: bt });
  await x.storage.put('meta', { ...(await x.storage.get('meta')), trace: { root: 'root-span', last: null } });
  const res = await x.voice(g);
  const callId = res.headers.get('Location').split('/').pop();
  const b = await x.browser(callId);
  t.after(() => b.close());
  b.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
  b.send(JSON.stringify({ type: 'response.create', response: {} }));
  // (the transcription and the reply each metered: their spans come as they are)
  await wait(async () => { await g.tracer.flush(); return rows.some(r => r.span_attributes?.name === 'voice reply') && rows.some(r => r.span_attributes?.name === 'voice heard'); });
  const callRow = rows.find(r => r.span_attributes?.name === 'voice call');
  assert.deepEqual(callRow.span_parents, ['root-span']);
  const heard = rows.find(r => r.span_attributes?.name === 'voice heard');
  assert.deepEqual(heard.input, { transcript: 'call me at [phone] and train five guards' });
  assert.deepEqual(heard.span_parents, [callRow.span_id]);
  assert.ok(rows.some(r => r.span_attributes?.name === 'voice reply' && r.metrics.estimated_cost > 0));
  assert.doesNotMatch(JSON.stringify(rows), /audio\/pcm|UklGR|"delta"/, 'no audio in any row');
});

test('a sideband lost while the object lives reconnects once, then hangs up; a hang-up OpenAI refuses is tried again, then by the alarm', { timeout: 60000 }, async t => {
  const x = await setup(t);
  const res = await x.voice();
  const callId = res.headers.get('Location').split('/').pop();
  const first = x.game.voiceCalls.sideband.ws;
  x.fake.drop(); // (the sideband's socket closed under it: the voice's Sideband reconnects once)
  await wait(() => x.game.voiceCalls.sideband?.ws && x.game.voiceCalls.sideband.ws !== first, 3000);
  const b = await x.browser(callId);
  t.after(() => b.close());
  b.send(JSON.stringify({ type: 'response.create', response: {} }));
  await wait(async () => (await x.storage.get('voice'))?.spent > 0);
  assert.equal(x.fake.hangups.length, 0, 'reconnected, not hung up');
  x.fake.drop(); // (lost again: no more reconnects, hung up)
  await wait(() => x.fake.hangups.includes(callId), 5000);
  await wait(async () => (await x.storage.get('voice')) === undefined);
  await wait(async () => (await call(x.budget, 'status')).reserved === 0);
  // a hang-up OpenAI does not take: the Sideband's back-off, then kept for the alarm (through a sign-out's wipe)
  const y = await setup(t);
  let refuse = 4;
  y.deps.fetch = async (url, init) => (url.endsWith('/hangup') && refuse-- > 0 ? new Response(null, { status: 503 }) : fetch(url, init));
  y.deps.backoffMs = 10;
  const g = y.make();
  const r2 = await y.voice(g);
  const id2 = r2.headers.get('Location').split('/').pop();
  await g.fetch(new Request('https://do/close', { method: 'POST' }));
  assert.equal((await y.storage.get('hangup'))?.callId, id2, 'kept for the alarm, though everything else went');
  assert.ok(!y.fake.hangups.includes(id2));
  assert.equal((await call(y.budget, 'status')).reserved, 0, 'settled all the same');
  await g.alarm();
  assert.ok(y.fake.hangups.includes(id2), 'taken on the alarm\'s try');
  assert.equal(await y.storage.get('hangup'), undefined);
});

test('a refused call or sideband: one line for the logs (status, OpenAI\'s code, type and message), never a key, a header or the SDP; the client a 502', { timeout: 60000 }, async t => {
  const logged = [];
  // (the voice's own lines: other diagnostic lines may come too)
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, m, (...a) => { const l = a.join(' '); if (l.startsWith('commander voice')) logged.push(l); });
  const refusal = (status) => Response.json({ error: { message: 'Incorrect API key provided: sk-proj-abc123456789xyz (sk-proj-****abcd). Authorization: Bearer sk-test from 203.0.113.9 and 2001:db8::7 was refused for ada@example.com',
    type: 'invalid_request_error', code: 'invalid_api_key', param: null } }, { status });
  // the call refused
  const x = await setup(t);
  x.deps.fetch = async (url, init) => (url.endsWith('/v1/realtime/calls') ? refusal(401) : fetch(url, init));
  const res = await x.voice(x.make());
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'model', message: 'The voice could not start: try again.' });
  assert.equal(logged.length, 1, logged.join('\n'));
  assert.match(logged[0], /^commander voice call failed: status=401 code=invalid_api_key type=invalid_request_error message=Incorrect API key provided: /);
  // the sideband refused
  const y = await setup(t);
  y.deps.connect = workerConnect(async () => refusal(403));
  const r2 = await y.voice(y.make());
  assert.equal(r2.status, 502);
  assert.equal(logged.length, 2, logged.join('\n'));
  assert.match(logged[1], /^commander voice sideband failed: status=403 code=invalid_api_key type=invalid_request_error /);
  for (const line of logged) {
    assert.ok(line.length < 400 && !/[\r\n]/.test(line));
    assert.doesNotMatch(line, /sk-|\*\*\*|abcd|Authorization: Bearer sk|Bearer sk|v=0|IN IP4|ada@example\.com|203\.0\.113|2001:db8|\[phone\]/, line);
    assert.match(line, /from \[ip\] and \[ip\]/, line);
  }
  assert.equal((await call(y.budget, 'status')).reserved, 0, 'nothing left reserved');
});

test('the paid switches: COMMANDER_CALLS and COMMANDER_VOICE on for exactly "on" (any case, trimmed), nothing else', async () => {
  const { settings } = await import('../site/commander/config.js');
  const base = { COMMANDER_SECRET: 's', OPENAI_API_KEY: 'sk', COMMANDER_MONTHLY_USD: '5' };
  for (const v of ['on', 'ON', ' On ']) {
    assert.equal(settings({ ...base, COMMANDER_CALLS: v }).mock, false, v);
    assert.equal(settings({ ...base, COMMANDER_CALLS: 'on', COMMANDER_VOICE: v }).voice.allowed, true, v);
  }
  for (const v of ['disabled', '1', 'yes', 'true', 'enabled', 'onn', 'o n', '', undefined]) {
    assert.equal(settings({ ...base, COMMANDER_CALLS: v }).mock, true, `calls ${v}`);
    assert.equal(settings({ ...base, COMMANDER_CALLS: 'on', COMMANDER_VOICE: v }).voice.allowed, false, `voice ${v}`);
    assert.equal(settings({ ...base, COMMANDER_CALLS: v, COMMANDER_VOICE: 'on' }).voice.allowed, false, `voice with calls ${v}`);
  }
});

test('the call names both sides: the player\'s people from the hello and the enemy\'s (said, or the other); the table in step with the data', { timeout: 60000 }, async t => {
  const { peoplesTable, peoplesModule } = await import('../site/commander/peoples-build.mjs');
  const { readFileSync } = await import('node:fs');
  assert.equal(readFileSync(new URL('../site/commander/peoples.js', import.meta.url), 'utf8'), peoplesModule(await peoplesTable()),
    'site/commander/peoples.js is out of step with the data tables: run node site/commander/peoples-build.mjs');
  const { sidesFor } = await import('../src/client/commander/voice/sides.js');
  const data = (await import('../src/engine/pkg/data.js')).default;
  const { sidesOf } = await import('../site/commander/realtime.js');
  assert.deepEqual(sidesOf('kingdom'), sidesFor(data, 'Kingdom', 'Expedition'));
  assert.deepEqual(sidesOf('expedition', 'expedition'), sidesFor(data, 'Expedition', 'Expedition'));
  assert.equal(sidesOf('elves'), null);
  // the call made for the live game: its instructions name both peoples and both sides' units
  const sessionOf = (x, i) => JSON.parse(/name="session"\r\n\r\n([^\r]*)\r\n/.exec(x.fake.created[i].body)[1]);
  const x = await setup(t);
  assert.equal((await x.voice()).status, 201);
  const ins = sessionOf(x, 0).instructions;
  for (const w of ['Kingdom', 'Expedition', 'Villager', 'Knight', 'Bot', 'Android']) assert.ok(ins.includes(w), w);
  assert.deepEqual(sessionOf(x, 0), voiceSession(undefined, sidesFor(data, 'Kingdom', 'Expedition')));
  // a hello naming the enemy's people (a mirror game here): the call says so
  const y = await setup(t);
  await y.game.webSocketMessage(y.ws, JSON.stringify({ ...JSON.parse(hello()), game: 'fedcba9876543210', people: 'expedition', them: 'expedition' }));
  assert.equal((await y.voice()).status, 201);
  assert.deepEqual(sessionOf(y, 0), voiceSession(undefined, sidesFor(data, 'Expedition', 'Expedition')));
  assert.ok(!sessionOf(y, 0).instructions.includes('Villager'), 'no Kingdom units in a mirror Expedition game');
});

test('the voice never outlives the game\'s socket: abandoned, out of time, or a socket closed (parked) each hang it up', { timeout: 60000 }, async t => {
  for (const how of ['abandoned', 'maxtime', 'parked']) {
    const x = await setup(t);
    const res = await x.voice();
    const callId = res.headers.get('Location').split('/').pop();
    const g = x.make();
    if (how === 'abandoned') { g.now = () => Date.now() + 61000; await x.storage.put('seenAt', Date.now() - 1000); await g.alarm(); }
    if (how === 'maxtime') { g.now = () => Date.now() + 61 * 60000; await g.alarm(); }
    if (how === 'parked') await g.webSocketClose(x.ws, 1000, 'parked');
    await wait(() => x.fake.hangups.includes(callId)).catch(() => {});
    assert.ok(x.fake.hangups.includes(callId), `${how}: hung up`);
    await wait(async () => (await call(x.budget, 'status')).reserved === 0).catch(() => {});
    assert.equal((await call(x.budget, 'status')).reserved, 0, `${how}: settled`);
    if (how !== 'parked') assert.ok(x.sent.some(m => m.t === 'error' && m.code === how), `${how}: told`);
  }
});

test('no voice for a game abandoned or left; an abandoned game\'s alarm hangs up a call that slipped in; an old socket\'s late close spares the new one\'s call', { timeout: 60000 }, async t => {
  // abandoned, then a call asked for: refused
  const x = await setup(t);
  const g = x.make();
  g.now = () => Date.now() + 61000;
  await x.storage.put('seenAt', Date.now() - 1000);
  await g.alarm();
  assert.ok(x.sent.some(m => m.code === 'abandoned'));
  const r = await x.voice(g);
  assert.equal(r.status, 409);
  assert.equal(x.fake.created.length, 0);
  // a call that slipped in before the mark (its record there): the next alarm hangs it up
  const y = await setup(t);
  const res = await y.voice();
  const callId = res.headers.get('Location').split('/').pop();
  await y.storage.put('abandoned', Date.now());
  await y.make().alarm();
  await wait(() => y.fake.hangups.includes(callId)).catch(() => {});
  assert.ok(y.fake.hangups.includes(callId), 'hung up');
  // a page left: refused too
  const z = await setup(t);
  await z.game.fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game: GAME }) }));
  assert.equal((await z.voice()).status, 409);
  // socket A replaced by B (a network switch), A's close arriving late: B's call goes on; B's own close hangs it up
  const w = await setup(t);
  const rw = await w.voice();
  const idw = rw.headers.get('Location').split('/').pop();
  const a = { ...w.ws, readyState: 3 }, b = { ...w.ws, readyState: 1 };
  w.state.getWebSockets = () => [b];
  const gw = w.make();
  await gw.webSocketClose(a, 1006, '');
  await new Promise(r2 => setTimeout(r2, 100));
  assert.ok(!w.fake.hangups.includes(idw), 'an old socket closing late: the call goes on');
  w.state.getWebSockets = () => [];
  await gw.webSocketClose(b, 1006, '');
  await wait(() => w.fake.hangups.includes(idw)).catch(() => {});
  assert.ok(w.fake.hangups.includes(idw), 'the game\'s last socket closed: hung up');
});

test('a voice model with no price is refused before anything is spent', { timeout: 60000 }, async t => {
  const x = await setup(t, { COMMANDER_VOICE_MODEL: 'gpt-realtime-9' });
  const res = await x.voice();
  assert.equal(res.status, 503);
  assert.equal(x.fake.created.length, 0);
  assert.equal((await call(x.budget, 'status')).reserved, 0);
});

// (should anything of these tests stay open once they are done, the file fails saying what, rather than never ending)
after(() => {
  setTimeout(() => {
    console.error('commander-voice-relay: still open after the tests:', process.getActiveResourcesInfo().join(', '));
    process.exit(1);
  }, 5000).unref();
});
