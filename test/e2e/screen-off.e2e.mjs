// The screen and the page out of view in a game, as the docs' phone guide says (/docs/rts-on-your-phone/, "Keeping the
// screen on"): the screen kept on while a game runs (src/client/wake-lock.js, over a stand-in for the Wake Lock API that
// counts each request and release), let sleep on PAUSE, at the end card and at the menu, and while the page is hidden;
// a game against the computer stopped while the page is hidden and going on once it is shown.
// Hidden as a locked phone hides it: the page told so (visibilitychange) and its animation frames held. Playwright's
// Chromium keeps every page visible and its frames running (tried, Dec 2026: CDP's Page.setWebLifecycleState frozen,
// a minimized window through Browser.setWindowBounds, another tab in front, headless, new headless and headed under
// Xvfb), so the stand-in is the page's own.
// Run: npm run build && npm run test:e2e
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, newGame, winGame, PHONE } from './harness.mjs';

before(start);
after(stop);

/** Before the page's scripts: `navigator.wakeLock`, counting (`window.wl`: requests, releases, sentinels live), and
 *  `window.screenOff(on)`: the page hidden with its frames held (on), or shown with them running again (off);
 *  `window.screenStill()`: hidden, and no frame asked for before it is still to run. */
const PHONE_SCREEN = () => {
  const wl = window.wl = { requests: 0, releases: 0, live: 0 };
  const api = {
    request(type) {
      wl.requests++; wl.live++;
      const fns = [];
      const s = { type, released: false, onrelease: null,
        addEventListener: (t, f) => { if (t === 'release') fns.push(f); },
        release() { if (!s.released) { s.released = true; wl.releases++; wl.live--; for (const f of fns) f(); } return Promise.resolve(); } };
      return Promise.resolve(s);
    },
  };
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, get: () => api });
  let off = false;
  const held = [], due = new Set(), raf = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => {
    if (off) { held.push(f); return 0; }
    const id = raf((t) => { due.delete(id); f(t); });
    due.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => { due.delete(id); cancel(id); };
  window.screenStill = () => off && due.size === 0;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (off ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => off });
  window.screenOff = (on) => {
    off = on;
    document.dispatchEvent(new Event('visibilitychange'));
    if (!on) for (const f of held.splice(0)) raf(f);
  };
};

test('the screen kept on while a game runs: one lock, let go on PAUSE, a hidden page, the end card and the menu, taken again on resume, back in view and a rematch', { chromium: 'a phone profile: Chromium\'s touch emulation' }, async () => {
  const d = await newGame(PHONE, 1, 4242, { ai: false, init: PHONE_SCREEN });
  const { page } = d;
  const press = (sel) => page.locator(sel).tap();
  const wl = () => d.eval(() => ({ ...window.wl }));
  /** The counts reached (requests, releases, live), within 15 s; then the same a moment later (nothing more asked). */
  const counts = async (requests, releases, live, what) => {
    const want = { requests, releases, live };
    await page.waitForFunction((w) => window.wl.requests === w.requests && window.wl.releases === w.releases && window.wl.live === w.live, want, { timeout: 15000, polling: 100 }) // (by a timer: a hidden page has no frames)
      .catch(async () => assert.fail(`${what}: ${JSON.stringify(await wl())}, not ${JSON.stringify(want)}`));
    await page.waitForTimeout(700); // (a few HUD beats: main.js sets the reason every 0.12 s)
    assert.deepEqual(await wl(), want, `${what}: steady`);
  };
  try {
    await counts(1, 0, 1, 'a game started: the screen kept on');
    await press('#btnPause');
    await counts(1, 1, 0, 'paused: let sleep');
    await press('#btnResume');
    await counts(2, 1, 1, 'back to the game: on again');
    await d.eval(() => window.screenOff(true));
    await counts(2, 2, 0, 'the page hidden: let go');
    await d.eval(() => window.screenOff(false));
    await counts(3, 2, 1, 'shown again, the game still running: asked for again');
    await winGame(page);
    await counts(3, 3, 0, 'the end card: let sleep');
    await press('#btnRematch');
    await page.waitForFunction(() => !endfall.G.over && document.getElementById('end').hidden);
    await counts(4, 3, 1, 'a rematch: on again');
    await press('#btnPause'); await press('#btnQuit'); await press('#btnLeave');
    await page.locator('#start').waitFor({ state: 'visible' });
    await counts(4, 4, 0, 'the menu: let sleep');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});

test('a game against the computer stops while the page is hidden (a locked phone) and goes on once it is shown', { chromium: 'a phone profile: Chromium\'s touch emulation' }, async () => {
  const d = await newGame(PHONE, 1, 4242, { init: PHONE_SCREEN });
  const { page } = d;
  const tick = () => d.eval(() => endfall.G.tick);
  try {
    await page.waitForFunction(() => endfall.G.tick > 30, null, { timeout: 30000 }); // (running)
    await d.eval(() => window.screenOff(true));
    await page.waitForFunction(() => window.screenStill(), null, { timeout: 15000, polling: 100 }); // (a frame asked for before runs once; polled by a timer: no frames now)
    const t0 = await tick();
    await page.waitForTimeout(2500); // (the hidden page's slow timer, main.js's, runs ten times meanwhile)
    assert.equal(await tick(), t0, 'no tick while the page is hidden');
    assert.equal(await d.eval(() => endfall.G.over), false);
    await d.eval(() => window.screenOff(false));
    await page.waitForFunction((t) => endfall.G.tick > t + 30, t0, { timeout: 30000 }); // (a second of game time and more)
    assert.equal(await d.eval(() => endfall.G.over), false, 'the same game, going on');
    assert.deepEqual(d.errors, []);
  } finally { await d.close(); }
});
