// The commander's voice through the real UI (src/client/commander/mic.js, voice-run.js), on a landscape phone and a
// desktop, against the relay's local server (tools/commander-server.mjs, proxied by the harness) for the game itself.
// The voice's call is faked in the page, never OpenAI: `RTCPeerConnection` and `getUserMedia` replaced before the page
// loads (a fake peer whose data channel speaks the Realtime events the test plays; the mic a real local audio track, so
// its release shows), and POST /api/commander/voice/call answered by the test (an SDP answer, or a refusal). The
// config's `voice` flag is set on the server's own answer until the relay sends it. Checked: the toggle (off by
// default, live and muted states, the voice code loaded only then), the mic's constraints, a spoken order and a direct
// one, text responses only (speech in, text out), the app's acknowledgment in the bubble, ducking while the player
// talks and the announcer off; the bubble: a reply with its narration taken out, the history on the portrait's tap,
// the fade, and a real attack's warning, bold, with its minimap ping; busy, a cap, a hang-up and a lost link each told; the
// mic let go on every way out (tapped off, the game left, sign-out, the page hidden, the game paused, the link dropped),
// the game's sound at OPTIONS' "battle sound while talking" while the mic is open (15% by default, remembered),
// the screen's wake lock held while it is on and let go with it; the in-app browser's notice.
// Echo cancellation itself can't be proven headless (the PR's manual check).
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, newGame, anyHere, site, DESKTOP, PHONE } from './harness.mjs';
import { startCommanderServer } from '../../tools/commander-server.mjs';

let relay;
before(async () => {
  await start();
  if (!(await anyHere())) return; // (none of its tests in this shard: no relay)
  relay = startCommanderServer({ port: 0, fakeGoogle: true, env: { COMMANDER_DAILY_GAMES: '50' } });
  site.commander = `http://127.0.0.1:${await relay.ready}`;
});
after(async () => { site.commander = null; await relay?.close(); await stop(); });
const shots = new URL('../../target/commander-shots/', import.meta.url);

/** The page's fakes: a peer connection whose data channel plays the Realtime events the test sends (`__voice.server`),
 *  can be hung up by the far side (`hangup`) or lose its link (`lose`); and a mic that is a real local track. */
function fakeMedia() {
  const V = window.__voice = { pcs: [], tracks: [], constraints: [], micError: null };
  navigator.mediaDevices.getUserMedia = async (c) => {
    V.constraints.push(c);
    if (V.micError) throw Object.assign(new Error('mic refused'), { name: V.micError });
    const ctx = new AudioContext(), dst = ctx.createMediaStreamDestination(), osc = ctx.createOscillator();
    osc.connect(dst); osc.start();
    for (const t of dst.stream.getTracks()) V.tracks.push(t);
    return dst.stream;
  };
  class FakeChannel {
    constructor() { this.readyState = 'connecting'; this.sent = []; }
    send(m) { const e = JSON.parse(m); this.sent.push(e); if (e.type === 'session.update') setTimeout(() => this.emit({ type: 'session.updated' }), 0); }
    emit(ev) { if (this.readyState === 'open') this.onmessage?.({ data: JSON.stringify(ev) }); }
    close() { if (this.readyState === 'closed') return; this.readyState = 'closed'; this.onclose?.(); }
  }
  class FakePeer extends EventTarget {
    constructor() { super(); this.connectionState = 'new'; this.tracks = []; V.pcs.push(this); }
    addTrack(t) { this.tracks.push(t); }
    createDataChannel() { return (this.dc = new FakeChannel()); }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=fake\r\n' }; }
    async setLocalDescription() {}
    async setRemoteDescription(d) {
      this.remote = d; this.connectionState = 'connected';
      setTimeout(() => { this.dc.readyState = 'open'; this.dc.onopen?.(); this.dc.emit({ type: 'session.created' }); }, 0);
    }
    close() { this.connectionState = 'closed'; this.dc?.close(); }
  }
  window.RTCPeerConnection = FakePeer;
  V.peer = () => V.pcs.at(-1);
  V.server = (ev) => V.peer().dc.emit(ev);
  V.hangup = () => V.peer().dc.close();
  V.lose = () => { const p = V.peer(); p.connectionState = 'failed'; p.dispatchEvent(new Event('connectionstatechange')); };
  V.micReleased = () => V.tracks.length > 0 && V.tracks.every(t => t.readyState === 'ended');
  // the screen's wake lock: a sentinel per request, `V.locked()` while one is held
  V.locks = [];
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
    const s = new EventTarget(); s.released = false; s.release = async () => { s.released = true; }; V.locks.push(s); return s;
  } } });
  V.locked = () => V.locks.some(s => !s.released);
}

/** The relay's config with voice offered (until the relay's own config says it), and the voice's call answered by
 *  `answer()`: {status, body} (an SDP answer by default). Returns what reached the call endpoint. */
async function voiceRelay(page, answer = () => ({ status: 201, body: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=answer\r\n', sdp: true })) {
  const calls = [];
  await page.route(/\/api\/commander\/config$/, async (r) => {
    const res = await r.fetch();
    return r.fulfill({ response: res, json: { ...(await res.json()), voice: true } });
  });
  await page.route(/\/api\/commander\/voice\/call$/, async (r) => {
    calls.push({ type: r.request().headers()['content-type'], sdp: r.request().postData() });
    const a = answer();
    return r.fulfill(a.sdp ? { status: a.status, contentType: 'application/sdp', headers: { Location: '/v1/realtime/calls/rtc_test' }, body: a.body }
      : { status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
  });
  return calls;
}

/** What the client sent on the game's socket (its frames, parsed). */
function framesOf(page) {
  const frames = [];
  page.on('websocket', (ws) => { if (ws.url().endsWith('/api/commander/ws')) ws.on('framesent', (f) => { try { frames.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }); });
  return frames;
}

/** A game with the commander on, signed in through the sheet, relay ready. */
async function commanderGame(device, { answer, userAgent } = {}) {
  const d = await newGame(userAgent ? { ...device, userAgent } : device, 0, 17, { ai: false, race: device === PHONE ? 'vael' : 'humans', nativeView: true, init: [fakeMedia] });
  const page = d.page, press = (loc) => (d.touch ? loc.tap() : loc.click());
  const frames = framesOf(page), calls = await voiceRelay(page, answer);
  await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
  await press(page.locator('[data-k="commander:on"]'));
  await page.locator('#cmdFakeGoogle').waitFor({ state: 'attached' });
  await press(page.locator('#cmdAdult'));
  await press(page.locator('#cmdFakeGoogle'));
  await page.locator('[data-setting="commander"]').getByText('Signed in as Local player').waitFor();
  await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
  await page.waitForFunction(() => endfall.commander().ready);
  return { d, page, press, frames, calls, voice: () => d.eval(() => endfall.commander().voice) };
}
const live = (page) => page.waitForFunction(() => endfall.commander().voice?.state === 'live');
const off = (page) => page.waitForFunction(() => endfall.commander().voice?.state === 'off');
const released = (page) => page.waitForFunction(() => window.__voice.micReleased() && window.__voice.peer().connectionState === 'closed');

for (const [size, device, unit] of [['phone', PHONE, 'sellswords'], ['desktop', DESKTOP, 'archers']]) {
  const capture = async (page, name) => { await mkdir(shots, { recursive: true }); await page.screenshot({ path: fileURLToPath(new URL(`${size}-${name}.png`, shots)) }); };

  test(`Commander voice on ${size}: the mic toggled on and off, a spoken and a direct order, the app's acknowledgment, ducking, the mic let go`, async () => {
    const { d, page, press, frames, calls } = await commanderGame(device);
    try {
      const mic = page.locator('#btnMic');
      await mic.waitFor();
      assert.deepEqual(await page.evaluate(() => [window.__voice.pcs.length, window.__voice.constraints.length]), [0, 0], 'off by default: no call, no mic');
      assert.equal(await mic.getAttribute('aria-pressed'), 'false');
      assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /voice-run/.test(r.name))), false, 'the voice code not loaded before the first tap');
      const chunk = page.waitForRequest(/voice-run-[\w-]+\.js$/);
      await press(mic);
      await chunk; // (loaded by the tap)
      await live(page);
      assert.equal(await mic.getAttribute('aria-pressed'), 'true'); assert.match(await mic.innerText(), /LIVE/);
      assert.deepEqual(await page.evaluate(() => window.__voice.constraints[0]), { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      assert.equal(calls.length, 1); assert.match(calls[0].type, /^application\/sdp/); assert.match(calls[0].sdp, /^v=0/);
      assert.equal(await d.eval(() => endfall.sound.voiceOn), true, 'the announcer off while the voice is on');
      await capture(page, 'mic-live');
      // a spoken order: the player speaks, the app asks the voice to answer, the voice routes it to the commander
      await page.evaluate(() => { const V = window.__voice; V.server({ type: 'input_audio_buffer.speech_started' }); V.server({ type: 'input_audio_buffer.speech_stopped' }); });
      await page.waitForFunction(() => window.__voice.peer().dc.sent.some(e => e.type === 'response.create'));
      await page.evaluate((u) => {
        const V = window.__voice;
        V.server({ type: 'response.created', response: { id: 'r1' } });
        V.server({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'dispatch_order', arguments: JSON.stringify({ order: `train 2 ${u}` }) });
        V.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
      }, unit);
      // the app's acknowledgment in the bubble, never sent to the model to say
      await page.locator('#cmdBubble.show').getByText(`On it: Train 2 ${unit}.`).waitFor();
      for (let i = 0; i < 100 && !frames.some(f => f.t === 'turn' && f.typed); i++) await page.waitForTimeout(50);
      const turn = frames.find(f => f.t === 'turn' && f.typed);
      assert.equal(turn.typed, `train 2 ${unit}`); assert.equal(turn.spoken, true, 'a spoken typed turn');
      await page.waitForFunction((u) => endfall.engine.planStatus().items.some(i => i.kind === 'train' && i.what.toLowerCase().includes(u.slice(0, 5))), unit);
      // a direct order: the voice trains itself, through the gate
      await page.evaluate(() => {
        const V = window.__voice;
        V.server({ type: 'input_audio_buffer.speech_started' }); V.server({ type: 'input_audio_buffer.speech_stopped' });
        V.server({ type: 'response.created', response: { id: 'r2' } });
        V.server({ type: 'response.function_call_arguments.done', call_id: 'c2', name: 'your_turn', arguments: '{}' });
        V.server({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
      });
      await page.waitForFunction(() => window.__voice.peer().dc.sent.some(e => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output' && e.item.call_id === 'c2'));
      const direct = await page.evaluate(() => JSON.parse(window.__voice.peer().dc.sent.find(e => e.item?.call_id === 'c2').item.output));
      assert.equal(direct.status, 'ok', `the voice's own order through the gate: ${JSON.stringify(direct)}`);
      assert.equal(await d.eval(() => endfall.engine.planStatus().driver), 'commander');
      // text out: every response asked for is text, and nothing is sent to be said
      const asked = await page.evaluate(() => window.__voice.peer().dc.sent.filter(e => e.type === 'response.create').map(e => [e.response.output_modalities, e.response.instructions ?? null]));
      assert.ok(asked.length >= 1 && asked.every(([m, i]) => JSON.stringify(m) === '["text"]' && i === null), JSON.stringify(asked));
      // the game's sound at the battle setting while the mic is open, nothing lower when the player talks (the voice writes)
      const level = () => d.eval(() => [endfall.sound.level, endfall.sound.battle]);
      const [l0, battle] = await level();
      assert.ok(Math.abs(l0 - 0.9 * battle) < 1e-6, `the battle setting: ${l0}`);
      await page.evaluate(() => window.__voice.server({ type: 'input_audio_buffer.speech_started' }));
      assert.equal((await level())[0], l0);
      await page.evaluate(() => window.__voice.server({ type: 'input_audio_buffer.speech_stopped' }));
      // tapped off: the call closed, the mic let go
      await press(mic);
      await off(page); await released(page);
      assert.equal(await mic.getAttribute('aria-pressed'), 'false');
      assert.equal(await d.eval(() => endfall.sound.voiceOn), false);
      await capture(page, 'mic-off');
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally { await d.close(); }
  });

  test(`Commander voice on ${size}: replies in the bubble beside the portrait, the last lines on its tap, the fade, a warning bold with its ping`, async () => {
    const { d, page, press } = await commanderGame(device);
    try {
      await press(page.locator('#btnMic'));
      await live(page);
      // a question answered in text: the narration before it taken out, one line in the bubble
      await page.evaluate(() => {
        const V = window.__voice;
        V.server({ type: 'input_audio_buffer.speech_started' }); V.server({ type: 'input_audio_buffer.speech_stopped' });
        V.server({ type: 'response.created', response: { id: 'q1' } });
        V.server({ type: 'response.output_item.added', item: { type: 'message', id: 'm1' } });
        V.server({ type: 'response.output_text.delta', delta: 'Let me check. ' });
        V.server({ type: 'response.output_text.delta', delta: 'Five per finished Data center.' });
        V.server({ type: 'response.done', response: { id: 'q1', status: 'completed' } });
      });
      const bubble = page.locator('#cmdBubble');
      await page.locator('#cmdBubble.show').getByText('Five per finished Data center.', { exact: true }).waitFor();
      assert.equal(await page.locator('#cmdPortrait').isVisible(), true, 'the portrait beside it');
      const box = await bubble.boundingBox(), vw = await page.evaluate(() => innerWidth);
      assert.ok(box.x >= 0 && box.x + box.width <= vw, `on screen: ${JSON.stringify(box)} in ${vw}`);
      assert.ok(Number.parseFloat(await bubble.evaluate(e => getComputedStyle(e).fontSize)) >= 15, 'readable on a phone');
      // a second line: an order routed without a word, the app's acknowledgment
      await page.evaluate(() => {
        const V = window.__voice;
        V.server({ type: 'input_audio_buffer.speech_started' }); V.server({ type: 'input_audio_buffer.speech_stopped' });
        V.server({ type: 'response.created', response: { id: 'o1' } });
        V.server({ type: 'response.function_call_arguments.done', call_id: 'o1c', name: 'dispatch_order', arguments: JSON.stringify({ order: 'build a barracks by the east mine' }) });
        V.server({ type: 'response.done', response: { id: 'o1', status: 'completed' } });
      });
      await page.locator('#cmdBubble.show').getByText('On it: Barracks.', { exact: true }).waitFor();
      // the portrait's tap: the last lines, oldest first; tapped again, gone
      await press(page.locator('#cmdPortrait'));
      await page.locator('#cmdHistory').waitFor();
      assert.deepEqual(await page.locator('#cmdHistory li').allInnerTexts(), ['Five per finished Data center.', 'On it: Barracks.']);
      assert.equal(await page.locator('#cmdPortrait').getAttribute('aria-expanded'), 'true');
      // (beside the chip's right edge, the history under it: never pushed across the map)
      const chip = await page.locator('#cmdChip').boundingBox(), por = await page.locator('#cmdPortrait').boundingBox(), hist = await page.locator('#cmdHistory').boundingBox();
      assert.ok(Math.abs(por.x + por.width - (chip.x + chip.width)) < 12, `portrait ${JSON.stringify(por)} under the chip ${JSON.stringify(chip)}`);
      assert.ok(hist.y >= por.y + por.height - 2, `history ${JSON.stringify(hist)} under the portrait ${JSON.stringify(por)}`);
      await capture(page, 'bubble-history');
      await press(page.locator('#cmdPortrait'));
      await page.locator('#cmdHistory').waitFor({ state: 'hidden' });
      // the line fades after a few seconds (the portrait stays, for the history)
      await page.waitForFunction(() => !document.getElementById('cmdBubble').classList.contains('show'), null, { timeout: 9000 });
      await page.waitForFunction(() => getComputedStyle(document.getElementById('cmdBubble')).opacity === '0', null, { timeout: 3000 });
      assert.equal(await page.locator('#cmdPortrait').isVisible(), true);
      // a real attack on our base: the game's own stream says it, the bubble shows it bold, the minimap pinged there
      const core = await d.eval(() => { const c = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); return { x: c.x, y: c.y }; });
      await d.eval(([x, y]) => { for (let i = 0; i < 5; i++) endfall.engine.debugSpawn(1, 'knight', x + 70 + i * 22, y + 60); }, [core.x, core.y]);
      await page.waitForFunction(() => document.querySelector('#cmdBubble.show.warn'), null, { timeout: 45000 });
      const warn = await bubble.evaluate(e => ({ text: e.textContent, weight: getComputedStyle(e).fontWeight, border: getComputedStyle(e).borderTopWidth }));
      assert.match(warn.text, /^(Under attack|Attacks) /, warn.text);
      assert.equal(warn.weight, '700', 'bold'); assert.equal(warn.border, '2px');
      const w = await d.eval(() => endfall.commander().warning);
      assert.equal(w.text, warn.text);
      assert.ok(w.ping && Math.hypot(w.ping.x - core.x, w.ping.y - core.y) < 20 * 32, `pinged at the base: ${JSON.stringify(w.ping)} vs ${JSON.stringify(core)}`);
      await capture(page, 'bubble-warning');
      await press(page.locator('#cmdPortrait'));
      assert.match((await page.locator('#cmdHistory li.warn').allInnerTexts()).at(-1), /^(Under attack|Attacks) /);
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally { await d.close(); }
  });
}

test('Commander voice: busy, a cap, a hang-up and a lost link are each told, and the mic let go every time', async () => {
  let reply = { status: 409, body: { error: 'busy', message: 'A voice call is already starting.' } };
  const { d, page, press } = await commanderGame(DESKTOP, { answer: () => reply });
  try {
    const mic = page.locator('#btnMic'), line = page.locator('#cmdVoice');
    await mic.waitFor();
    await press(mic);
    await line.getByText('Voice is already starting: try again in a moment.').waitFor();
    await off(page); await page.waitForFunction(() => window.__voice.micReleased());
    reply = { status: 429, body: { error: 'limit', message: "Today's voice time is used up. More tomorrow." } };
    await press(mic);
    await line.getByText("Today's voice time is used up. More tomorrow.").waitFor();
    await page.waitForFunction(() => window.__voice.micReleased());
    reply = { status: 201, body: 'v=0\r\ns=answer\r\n', sdp: true };
    await press(mic); await live(page);
    await page.evaluate(() => window.__voice.hangup());
    await line.getByText(/The voice call ended/).waitFor();
    await off(page); await released(page);
    await press(mic); await live(page);
    await page.evaluate(() => window.__voice.lose());
    await line.getByText(/lost its connection/).waitFor();
    await off(page); await released(page);
    assert.doesNotMatch(await line.innerText(), /Claude|OpenAI/);
    assert.deepEqual(d.errors.filter(e => !/status of (401|409|429)/.test(e)), []);
  } finally { await d.close(); }
});

test('Commander voice: the mic let go when the game is left, on sign-out and when the page is hidden', async () => {
  const { d, page, press } = await commanderGame(DESKTOP);
  try {
    const mic = page.locator('#btnMic');
    await mic.waitFor();
    // the page hidden
    await press(mic); await live(page);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await off(page); await released(page);
    await page.locator('#cmdVoice').getByText('Voice off while the page was hidden: tap the mic to talk again.').waitFor({ state: 'attached' });
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); });
    // sign-out (OPTIONS, from the pause card, which hangs the voice up first): the commander off, the mic hidden
    await press(mic); await live(page);
    await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
    await press(page.locator('#btnCmdSignOut'));
    await page.locator('[data-setting="commander"]').getByText('Signed out.').waitFor();
    await released(page);
    assert.equal(await mic.isVisible(), false);
    await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
  } finally { await d.close(); }
  // the game left (the pause card's LEAVE GAME, the pause hanging up first): the mic let go with it
  const g = await commanderGame(DESKTOP);
  try {
    await g.page.locator('#btnMic').waitFor();
    await g.press(g.page.locator('#btnMic')); await live(g.page);
    await g.press(g.page.locator('#btnPause')); await g.press(g.page.locator('#btnQuit')); await g.press(g.page.locator('#btnLeave'));
    await released(g.page);
  } finally { await g.d.close(); }
});

test("Commander voice: hung up when the game pauses and when the commander's link drops, the screen let sleep with it; the player turns it back on", async () => {
  const { d, page, press } = await commanderGame(DESKTOP);
  const awake = () => d.eval(() => endfall.commander().awake);
  try {
    const mic = page.locator('#btnMic'), line = page.locator('#cmdVoice');
    await mic.waitFor();
    await press(mic); await live(page);
    await page.waitForFunction(() => endfall.commander().awake.includes('voice') && window.__voice.locked());
    // the game paused: the call ended, the mic let go, the screen let sleep (paused, nothing holds it)
    await press(page.locator('#btnPause'));
    await off(page); await released(page);
    await line.getByText('Voice off while paused: tap the mic to talk again.').waitFor({ state: 'attached' });
    await page.waitForFunction(() => !window.__voice.locked());
    assert.deepEqual(await awake(), []);
    await press(page.locator('#btnResume'));
    await page.waitForFunction(() => endfall.commander().awake.includes('commander'));
    // on again; then the link dropped: the relay hangs up a voice with its socket, so the page does too
    await press(mic); await live(page);
    assert.deepEqual(await awake(), ['commander', 'voice']);
    site.cutCommander();
    await line.getByText('Voice off: the link to the commander dropped. Tap the mic once it is back.').waitFor();
    await off(page); await released(page);
    assert.deepEqual(await awake(), ['commander']);
    // back: the player taps it on again
    await page.waitForFunction(() => endfall.commander().net.status === 'live');
    await press(mic); await live(page);
    assert.deepEqual(await awake(), ['commander', 'voice']);
    await press(mic); await off(page);
    assert.deepEqual(await awake(), ['commander']);
    assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
  } finally { await d.close(); }
});

test("Commander voice: the battle's sound low while the mic is open, at OPTIONS' setting, back after; the setting remembered", async () => {
  const { d, page, press } = await commanderGame(DESKTOP);
  const sound = () => d.eval(() => ({ level: endfall.sound.level, battle: endfall.sound.battle, voiceOn: endfall.sound.voiceOn }));
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  try {
    const mic = page.locator('#btnMic');
    await mic.waitFor();
    assert.ok(near((await sound()).level, 0.9), 'full before the mic');
    // the default: 15% while the mic is open
    await press(mic); await live(page);
    let s = await sound();
    assert.ok(s.voiceOn && near(s.battle, 0.15) && near(s.level, 0.9 * 0.15), `the mic open, 15%: ${JSON.stringify(s)}`);
    await press(mic); await off(page);
    assert.ok(near((await sound()).level, 0.9), 'the mic closed: full again');
    // OPTIONS: the slider, at 15%; moved to 40
    await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
    const range = page.locator('#cmdBattle');
    await range.waitFor();
    assert.equal(await range.inputValue(), '15');
    assert.equal(await page.locator('.cmd-battle output').innerText(), '15%');
    await range.fill('40');
    assert.equal(await page.locator('.cmd-battle output').innerText(), '40%');
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: fileURLToPath(new URL('desktop-voice-battle.png', shots)) });
    await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
    assert.ok(near((await sound()).level, 0.9), 'the mic closed: the setting changes nothing now');
    await press(mic); await live(page);
    // the mic open at the setting, and nothing lower: the voice writes (speech in, text out)
    assert.ok(near((await sound()).level, 0.9 * 0.4), 'the mic open at 40%');
    await press(mic); await off(page);
    assert.ok(near((await sound()).level, 0.9), 'back to full');
    // remembered: a new page starts at 40%, and OPTIONS shows it
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    assert.ok(near((await sound()).battle, 0.4), 'read back at load');
    await page.locator('#btnOptions').click();
    await page.locator('#cmdBattle').waitFor();
    assert.equal(await page.locator('#cmdBattle').inputValue(), '40');
    assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
  } finally { await d.close(); }
  // on a phone: the slider wide enough to use, its label and percentage readable
  const p = await commanderGame(PHONE);
  try {
    await p.press(p.page.locator('#btnPause')); await p.press(p.page.locator('#btnPauseOptions'));
    // (OPTIONS draws again once it has asked who is signed in: measured in the page, on the slider there now)
    await p.page.waitForFunction(() => document.getElementById('cmdBattle')?.getBoundingClientRect().width > 0);
    await p.page.waitForTimeout(500);
    const width = await p.page.evaluate(() => { const r = document.getElementById('cmdBattle'); r.scrollIntoView({ block: 'center' }); return r.getBoundingClientRect().width; });
    assert.ok(width >= 120, `the slider ${width} px wide`);
    await p.page.screenshot({ path: fileURLToPath(new URL('phone-voice-battle.png', shots)) });
  } finally { await p.d.close(); }
});

test('Commander voice: inside an in-app browser, a line to open the page in Safari or Chrome instead of the mic', async () => {
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0.0';
  const { d, page } = await commanderGame(PHONE, { userAgent: ua });
  try {
    await page.locator('#cmdVoice').getByText('Voice needs your browser: open this page in Safari or Chrome.').waitFor();
    assert.equal(await page.locator('#btnMic').isVisible(), false);
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: fileURLToPath(new URL('phone-voice-inapp.png', shots)) });
  } finally { await d.close(); }
});
