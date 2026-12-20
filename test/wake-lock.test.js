// The screen kept awake (src/client/wake-lock.js) over a fake `navigator.wakeLock` and a fake page visibility: the
// rule for a game (`screenAwake`: started, not over, no card, not paused), its reason as main.js sets it at the HUD's
// pace, the voice's reason on its own, the page hidden (the lock let go) and shown again (asked for again), no second
// request while one is held or asked for, and nothing thrown or logged when the API is missing or refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wakeLock, screenAwake } from '../src/client/wake-lock.js';

/** A fake page: its visibility and its listeners. */
function fakeDoc(state = 'visible') {
  const on = [];
  return {
    visibilityState: state,
    get hidden() { return this.visibilityState !== 'visible'; },
    addEventListener: (type, f) => { if (type === 'visibilitychange') on.push(f); },
    show(s) { this.visibilityState = s; for (const f of on) f(); },
  };
}

/** A fake `navigator.wakeLock`: each request recorded, its sentinel released by us or by the browser (`drop`). */
function fakeNav({ refuse = false, throws = false } = {}) {
  const lock = {
    requests: [], live: null,
    request(type) {
      lock.requests.push(type);
      if (throws) throw new Error('not here');
      if (refuse) return Promise.reject(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
      const fns = [];
      const s = {
        released: false, type,
        addEventListener: (t, f) => { if (t === 'release') fns.push(f); },
        release() { if (s.released) return Promise.resolve(); s.released = true; if (lock.live === s) lock.live = null; for (const f of fns) f(); return Promise.resolve(); },
      };
      lock.live = s;
      return Promise.resolve(s);
    },
    /** The browser drops the lock (the page hidden). */
    drop() { lock.live?.release(); },
  };
  return { wakeLock: lock };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

/** A game in view: started, not over, no card over it, not paused. */
const PLAYING = { started: true, over: false, card: false, paused: false };
/** The game's reason as main.js sets it: `screenAwake` of the game's state (`running: false`: a pause, a card, the end). */
const frame = (w, { running = true } = {}) => w.set('game', screenAwake(running ? PLAYING : { ...PLAYING, paused: true }));

test('the rule: a game keeps the screen on while it runs in view; a pause, a card (the menu, the end card), the end or no game let it sleep', () => {
  assert.equal(screenAwake(PLAYING), true);
  for (const [k, v] of [['started', false], ['over', true], ['card', true], ['paused', true]]) {
    assert.equal(screenAwake({ ...PLAYING, [k]: v }), false, `${k}: ${v}`);
  }
  assert.equal(screenAwake({}), false, 'nothing known: no game');
  // at the menu after a game: no longer started, and the menu a card over it
  assert.equal(screenAwake({ ...PLAYING, started: false, card: true }), false);
});

test('a running game keeps the screen awake', async () => {
  const nav = fakeNav(), doc = fakeDoc(), w = wakeLock(nav, doc);
  frame(w); await settle();
  assert.deepEqual(nav.wakeLock.requests, ['screen']);
  assert.ok(w.held());
  assert.deepEqual(w.reasons(), ['game']);
});

test('no lock at the menu, frame after frame', async () => {
  const nav = fakeNav(), w = wakeLock(nav, fakeDoc());
  for (let i = 0; i < 5; i++) w.set('game', screenAwake({ started: false, over: false, card: true, paused: false }));
  await settle();
  assert.equal(nav.wakeLock.requests.length, 0);
  assert.equal(w.held(), false);
});

for (const why of ['pause', 'the end of the game', 'the menu']) {
  test(`${why} lets the screen sleep`, async () => {
    const nav = fakeNav(), w = wakeLock(nav, fakeDoc());
    frame(w); await settle();
    assert.ok(w.held());
    frame(w, { running: false }); await settle(); // (paused, over or at the menu: main.js's running() is false)
    assert.equal(w.held(), false);
    assert.equal(nav.wakeLock.live, null, 'the sentinel released');
    // back to the game (or a new one): held again
    frame(w); await settle();
    assert.ok(w.held());
    assert.equal(nav.wakeLock.requests.length, 2);
  });
}

test('the page hidden lets the lock go; shown again, asked for again while a reason holds, and not without one', async () => {
  const nav = fakeNav(), doc = fakeDoc(), w = wakeLock(nav, doc);
  frame(w); await settle();
  const first = nav.wakeLock.live;
  doc.show('hidden'); await settle(); // (released by the page itself, whatever the browser does)
  assert.equal(w.held(), false);
  assert.equal(first.released, true, 'the sentinel released');
  assert.equal(nav.wakeLock.live, null);
  frame(w); await settle(); // (no frames while hidden in a real page, but one must not ask while hidden)
  assert.equal(nav.wakeLock.requests.length, 1);
  doc.show('visible'); await settle();
  assert.equal(nav.wakeLock.requests.length, 2);
  assert.ok(w.held());
  // released, hidden and shown: nothing asked
  frame(w, { running: false }); nav.wakeLock.drop(); doc.show('hidden'); doc.show('visible'); await settle();
  assert.equal(nav.wakeLock.requests.length, 2);
  assert.equal(w.held(), false);
  // the browser dropped it on its own, then hidden: nothing to release twice, and back in view it is asked for once
  frame(w); await settle(); nav.wakeLock.drop(); doc.show('hidden'); doc.show('visible'); await settle();
  assert.equal(nav.wakeLock.requests.length, 4);
  assert.ok(w.held());
});

test('hidden while the request is in flight: the late lock goes back at once, and is asked for again in view', async () => {
  const nav = fakeNav(), doc = fakeDoc(), w = wakeLock(nav, doc);
  frame(w); doc.show('hidden'); // (before the request settles)
  await settle();
  assert.equal(w.held(), false);
  assert.equal(nav.wakeLock.live, null, 'the late sentinel released');
  doc.show('visible'); await settle();
  assert.equal(nav.wakeLock.requests.length, 2);
  assert.ok(w.held());
});

test('no second request while one is held or being asked for', async () => {
  const nav = fakeNav(), doc = fakeDoc(), w = wakeLock(nav, doc);
  frame(w); frame(w); w.hold('voice'); doc.show('visible'); // (all before the first request settles)
  await settle();
  for (let i = 0; i < 10; i++) frame(w);
  doc.show('visible'); // (a visibilitychange while still held)
  await settle();
  assert.equal(nav.wakeLock.requests.length, 1);
  assert.ok(w.held());
});

test('released while the request is in flight: the late lock goes back at once', async () => {
  const nav = fakeNav(), w = wakeLock(nav, fakeDoc());
  frame(w); frame(w, { running: false });
  await settle();
  assert.equal(w.held(), false);
  assert.equal(nav.wakeLock.live, null);
});

test('unsupported, refused or a throwing request: silent, nothing thrown or logged', async () => {
  const logged = [], saved = { ...console };
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = (...a) => logged.push(a);
  try {
    const cases = [
      [undefined, undefined], [{}, fakeDoc()], [{ wakeLock: {} }, fakeDoc()],
      [fakeNav({ refuse: true }), fakeDoc()], [fakeNav({ throws: true }), fakeDoc()],
    ];
    for (const [nav, doc] of cases) {
      const w = wakeLock(nav, doc);
      assert.doesNotThrow(() => { frame(w); w.hold('voice'); doc?.show?.('hidden'); doc?.show?.('visible'); frame(w, { running: false }); w.release('voice'); });
      await settle();
      assert.equal(w.held(), false);
    }
    // refused: not asked again frame after frame, only on a new reason or the page shown again
    const nav = fakeNav({ refuse: true }), doc = fakeDoc(), w = wakeLock(nav, doc);
    frame(w); await settle();
    for (let i = 0; i < 10; i++) frame(w);
    await settle();
    assert.equal(nav.wakeLock.requests.length, 1);
  } finally { Object.assign(console, saved); }
  assert.deepEqual(logged, []);
});

test('the voice holds the screen on its own', async () => {
  const nav = fakeNav(), w = wakeLock(nav, fakeDoc());
  w.hold('voice'); await settle();
  assert.ok(w.held());
  frame(w); frame(w, { running: false }); await settle(); // (the game's reason comes and goes)
  assert.ok(w.held(), 'still held for the voice');
  frame(w); w.release('voice'); await settle();
  assert.ok(w.held(), 'still held for the game');
  w.hold('voice'); w.hold('voice'); w.release('voice'); await settle(); // (a reason counts once)
  assert.ok(w.held());
  frame(w, { running: false }); await settle();
  assert.equal(w.held(), false);
  assert.equal(nav.wakeLock.requests.length, 1);
});
