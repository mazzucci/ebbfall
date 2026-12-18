// The commander's voice faked in the page for the e2e (commander-voice.e2e.mjs, commander-character.e2e.mjs): never
// OpenAI. `RTCPeerConnection` and `getUserMedia` replaced before the page loads (a fake peer whose data channel speaks
// the Realtime events a test plays; the mic a real local audio track, so its release shows), the config's `voice` flag
// set, POST /api/commander/voice/call answered by the test; and a game with the commander on, signed in through the
// sheet against the relay's local server.
import { newGame, PHONE } from './harness.mjs';

/** The page's fakes: a peer connection whose data channel plays the Realtime events the test sends (`__voice.server`),
 *  can be hung up by the far side (`hangup`) or lose its link (`lose`); and a mic that is a real local track. */
export function fakeMedia() {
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
  // the mic's greeting pulse, counted as it starts (it lasts 1.4 s)
  V.micPulses = 0;
  addEventListener('animationstart', (e) => { if (e.target?.id === 'btnMic' && e.animationName === 'cmd-mic-greet') V.micPulses++; }, true);
}

/** The relay's config with voice offered (until the relay's own config says it), and the voice's call answered by
 *  `answer()`: {status, body} (an SDP answer by default). Returns what reached the call endpoint. */
export async function voiceRelay(page, answer = () => ({ status: 201, body: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=answer\r\n', sdp: true })) {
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
export function framesOf(page) {
  const frames = [];
  page.on('websocket', (ws) => { if (ws.url().endsWith('/api/commander/ws')) ws.on('framesent', (f) => { try { frames.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }); });
  return frames;
}

/** A game with the commander on, signed in through the sheet, relay ready: the Expedition on a phone, the Kingdom on a
 *  desktop, unless `race` says ('vael' or 'humans'); `userAgent`, `locale`: the browser's. */
export async function commanderGame(device, { answer, userAgent, race, locale } = {}) {
  const dev = { ...device, ...(userAgent ? { userAgent } : {}), ...(locale ? { locale } : {}) };
  const d = await newGame(dev, 0, 17, { ai: false, race: race ?? (device === PHONE ? 'vael' : 'humans'), nativeView: true, init: [fakeMedia] });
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
export const live = (page) => page.waitForFunction(() => endfall.commander().voice?.state === 'live');
export const off = (page) => page.waitForFunction(() => endfall.commander().voice?.state === 'off');
export const released = (page) => page.waitForFunction(() => window.__voice.micReleased() && window.__voice.peer().connectionState === 'closed');

