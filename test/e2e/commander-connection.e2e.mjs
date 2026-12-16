// The commander's link through the real UI (src/client/commander/turns.js, net.js, guard.js, commander.js), against
// the relay's local server (tools/commander-server.mjs, proxied by the harness, which can cut its sockets as a network
// drop does): a pause through a long drop resumed, the order after it taken and the day's game count unchanged; a drop
// mid-game shown amber "Reconnecting…", an order typed meanwhile landing once; the dot green, amber and red with each
// refusal's own words; an absent player asked "Still there?", then set aside (no more turns) and picked up again as the
// same game; a hidden tab set aside the same way; a refresh carrying the game on uncounted (`prev`); the tab closed
// leaving at once (the socket closed "leaving" and the bye sent, no more turns or model calls). Phone and desktop.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, newGame, anyHere, site, openBoard, DESKTOP, PHONE } from './harness.mjs';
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

/** What the client sent on the game's socket (its frames, parsed), across reconnects. */
function framesOf(page) {
  const frames = [];
  page.on('websocket', (ws) => { if (ws.url().endsWith('/api/commander/ws')) ws.on('framesent', (f) => { try { frames.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }); });
  return frames;
}
/** The relay's config with these timings (until the server sets them itself). */
async function timings(page, t) {
  await page.route(/\/api\/commander\/config$/, async (r) => { const res = await r.fetch(); return r.fulfill({ response: res, json: { ...(await res.json()), ...t } }); });
}

/** A game with the commander on (signed in through the sheet), its relay ready. */
async function commanderGame(device, { config = null, socket = null } = {}) {
  const d = await newGame(device, 0, 17, { ai: false, race: device === PHONE ? 'vael' : 'humans', nativeView: true });
  const page = d.page, press = (loc) => (d.touch ? loc.tap() : loc.click());
  const frames = framesOf(page);
  if (config) await timings(page, config);
  if (socket) await page.routeWebSocket(/\/api\/commander\/ws$/, socket);
  await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
  await on(page, press);
  await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
  await page.waitForFunction(() => endfall.commander().ready);
  return { d, page, press, frames };
}
/** The commander turned on in OPTIONS (the card open): the sheet when nobody is signed in. */
async function on(page, press) {
  await press(page.locator('[data-k="commander:on"]'));
  if (await page.locator('#cmdSignin').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) {
    await page.locator('#cmdFakeGoogle').waitFor({ state: 'attached' });
    await press(page.locator('#cmdAdult')); await press(page.locator('#cmdFakeGoogle'));
  }
  await page.waitForFunction(() => document.querySelector('[data-k="commander:on"]')?.getAttribute('aria-checked') === 'true');
}
const dot = (page) => page.evaluate(() => ({ state: document.getElementById('cmdNet').dataset.state, label: document.querySelector('#cmdNet span').textContent }));
const gamesToday = (page) => page.evaluate(async () => (await (await fetch('/api/commander/me')).json()).player.today.games);
/** An order through the box. */
async function order(page, press, text) {
  await press(page.locator('#btnOrder')); await page.locator('#cmdText').fill(text); await page.locator('#cmdText').press('Enter');
}

for (const [size, device, unit] of [['phone', PHONE, 'sellswords'], ['desktop', DESKTOP, 'archers']]) {
  test(`Commander link on ${size}: a pause through a long drop resumes the same game; a drop mid-game is "Reconnecting…" and an order typed meanwhile lands once`, async () => {
    const { d, page, press, frames } = await commanderGame(device);
    try {
      assert.equal((await dot(page)).state, 'live');
      const games = await gamesToday(page);
      // paused, and the link lost for longer than the old client's two tries (3 s and 6 s)
      await press(page.locator('#btnPause'));
      const url = site.commander;
      site.cutCommander(); site.commander = null;
      await page.waitForTimeout(12000);
      site.commander = url;
      await press(page.locator('#btnResume'));
      await page.waitForFunction(() => endfall.commander().ready, null, { timeout: 20000 });
      await order(page, press, `train 2 ${unit}`);
      await page.locator('.toast.claude').getByText(/Training 2/).waitFor();
      assert.equal(await gamesToday(page), games, 'the same game: not counted again');
      const hellos = frames.filter(f => f.t === 'hello');
      assert.ok(hellos.length >= 2 && hellos.every(h => h.game === hellos[0].game), 'resumed with the same game id');
      assert.ok(hellos.at(-1).seen > 0, `saying the last frame it had: ${hellos.at(-1).seen}`);
      assert.equal(hellos[0].them, 'kingdom', "the foe's people (the computer plays the Kingdom here)");
      // a drop mid-game: amber, and an order typed while it lasts waits and goes once
      site.cutCommander(); site.commander = null;
      await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'amber');
      assert.equal((await dot(page)).label, 'Reconnecting…');
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: fileURLToPath(new URL(`${size}-net-reconnecting.png`, shots)) });
      await order(page, press, `train 3 ${unit}`);
      await page.locator('.toast').getByText(/Reconnecting: your order goes/).waitFor();
      site.commander = url;
      await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'live', null, { timeout: 20000 });
      for (let i = 0; i < 100 && !frames.some(f => f.typed === `train 3 ${unit}`); i++) await page.waitForTimeout(50);
      assert.equal(frames.filter(f => f.t === 'turn' && f.typed === `train 3 ${unit}`).length, 1, 'sent once');
      // and applied once: one item for it in the plan, the earlier order's not doubled by the replay
      await page.waitForFunction(() => endfall.engine.planStatus().items.some(i => i.kind === 'train' && /train 3 /i.test(i.what)));
      const plan = await d.eval(() => endfall.engine.planStatus().items.filter(i => i.kind === 'train').map(i => i.what));
      assert.equal(plan.filter(w => /train 3 /i.test(w)).length, 1, `the queued order once: ${plan.join('; ')}`);
      assert.ok(plan.filter(w => /train 2 /i.test(w)).length <= 1, `the first order never doubled: ${plan.join('; ')}`);
      // the details: connected, since when
      await press(page.locator('#cmdNet'));
      await page.locator('#cmdNetInfo .net-state').getByText('Connected').waitFor();
      assert.match(await page.locator('#cmdNetInfo .net-when').innerText(), /Connected since/);
      await page.screenshot({ path: fileURLToPath(new URL(`${size}-net-live.png`, shots)) });
      await press(page.locator('#cmdNet'));
      assert.deepEqual(d.errors.filter(e => !/status of 401|WebSocket|ERR_CONNECTION/.test(e)), []);
    } finally { site.commander ??= relay && `http://127.0.0.1:${await relay.ready}`; await d.close(); }
  });
}

test('Commander link: the dot red with each refusal\'s own words, never "not connected"', async () => {
  // the game's socket answered by the test: ready, then each refusal as the relay sends it (its words, then its close)
  let ws = null, n = 0, refuseHello = null;
  const socket = (w) => {
    ws = w;
    w.onMessage((text) => {
      const m = JSON.parse(String(text));
      if (m.t === 'hello' && refuseHello) { w.send(JSON.stringify({ t: 'error', code: refuseHello, message: "You've played today's commander games. More tomorrow." })); w.close({ code: 4002, reason: refuseHello }); return; }
      if (m.t === 'hello') w.send(JSON.stringify({ t: 'ready', mock: true, today: { games: 1, limit: 5 }, turn: 0 }));
      if (m.t === 'turn') w.send(JSON.stringify({ t: 'done', n: m.n, s: ++n }));
    });
  };
  const { d, page, press } = await commanderGame(DESKTOP, { socket });
  const codes = [['limit', 4002, "Game's turns used"], ['cap', 4003, 'Commander unavailable'], ['off', 4004, 'Commander unavailable'],
    ['busy', 4005, 'In another tab'], ['maxtime', 4009, 'Game time is up'], ['terms', 4008, 'New terms to accept'],
    ['notopen', 4007, 'Not open yet'], ['auth', 4001, 'Signed out']];
  try {
    for (const [code, close, label] of codes) {
      await page.waitForFunction(() => endfall.commander().ready);
      const words = `The relay's own words for ${code}.`;
      ws.send(JSON.stringify({ t: 'error', code, message: words }));
      ws.close({ code: close, reason: code });
      await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'red');
      assert.equal((await dot(page)).label, label, code);
      await press(page.locator('#cmdNet'));
      assert.equal(await page.locator('#cmdNetInfo .net-detail').innerText(), words, `${code}: the relay's words in the details`);
      if (code === 'busy') assert.equal(await page.locator('#cmdNetRetry').innerText(), 'PLAY HERE');
      await press(page.locator('#cmdNet'));
      // an order now: the refusal's own words, never "not connected"
      if (await page.locator('#btnOrder').isVisible()) {
        await order(page, press, 'train 1 guard');
        await page.locator('.toast').getByText(words).first().waitFor();
      }
      assert.equal(await page.locator('.toast').getByText(/not connected/i).count(), 0);
      // on again (OPTIONS), for the next refusal
      await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
      if (await page.locator('[data-k="commander:on"]').getAttribute('aria-checked') === 'true') await press(page.locator('[data-k="commander:off"]'));
      await on(page, press);
      await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
    }
    // the day's games used: refused at hello, the seat handed back, the dot alone red with it
    await page.waitForFunction(() => endfall.commander().ready);
    await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
    await press(page.locator('[data-k="commander:off"]'));
    refuseHello = 'limit';
    await on(page, press);
    await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
    await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'red');
    assert.equal((await dot(page)).label, 'Daily limit reached');
    assert.equal(await page.locator('#cmdChip').isVisible(), false, 'the seat handed back: no chip, the dot says why');
    assert.equal(await d.eval(() => endfall.engine.planStatus().on), false);
    await mkdir(shots, { recursive: true }); await page.screenshot({ path: fileURLToPath(new URL('desktop-net-refused.png', shots)) });
  } finally { await d.close(); }
});

test('Commander link: an absent player is asked "Still there?"; answered, the game goes on; unanswered, it is set aside and picked up as the same game', async () => {
  const { d, page, press, frames } = await commanderGame(DESKTOP, { config: { idleS: 3, idleGraceS: 20, hiddenS: 2 } });
  try {
    const games = await gamesToday(page);
    await page.locator('#cmdIdle').getByText(/Still there\? The commander pauses in \d+ s\./).waitFor({ timeout: 15000 });
    await press(page.locator('#cmdIdleHere'));
    await page.locator('#cmdIdle').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => !document.getElementById('pause').hidden), false, 'answered: the game goes on');
    // unanswered: paused and set aside; nothing more goes to the relay
    await page.locator('#cmdIdle').waitFor({ timeout: 15000 });
    await mkdir(shots, { recursive: true }); await page.screenshot({ path: fileURLToPath(new URL('desktop-still-there.png', shots)) });
    await page.waitForFunction(() => !document.getElementById('pause').hidden, null, { timeout: 40000 });
    await page.waitForFunction(() => document.querySelector('#cmdNet span').textContent === 'Paused');
    const sent = frames.length;
    await page.waitForTimeout(3000);
    assert.equal(frames.filter(f => f.t !== 'ping').length, frames.slice(0, sent).filter(f => f.t !== 'ping').length, 'nothing sent while set aside');
    // the player is back: the same game
    await press(page.locator('#btnResume'));
    await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'live', null, { timeout: 15000 });
    const hellos = frames.filter(f => f.t === 'hello');
    assert.ok(hellos.length >= 2 && hellos.at(-1).game === hellos[0].game, 'resumed as the same game');
    assert.equal(await gamesToday(page), games, 'not counted again');
    // a hidden tab: set aside after hiddenS, picked up again on return
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => endfall.commander().net.status === 'parked', null, { timeout: 10000 });
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    await press(page.locator('#btnResume'));
    await page.waitForFunction(() => document.getElementById('cmdNet').dataset.state === 'live', null, { timeout: 15000 });
    assert.equal(await gamesToday(page), games);
  } finally { await d.close(); }
});

/** The relay's live game for the one socket open now (the local server's own state: its session, its socket). */
const liveServerGame = () => [...relay.games.values()].find(g => g.ws?.readyState === 1);

test('Commander link: a refresh mid-game carries the game on (its id as `prev`), not counted again', async () => {
  const { d, page, press, frames } = await commanderGame(DESKTOP);
  try {
    const games = await gamesToday(page);
    const first = frames.find(f => f.t === 'hello').game;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    if (!(await page.locator('#menuSolo').isVisible())) await openBoard(page);
    await press(page.locator('#btnStart'));
    await page.waitForFunction(() => endfall.G.units.length > 0);
    await page.evaluate(() => endfall.engine.disableAi());
    // (the commander stays on, and signed in: it starts with the game)
    await page.waitForFunction(() => endfall.commander().ready, null, { timeout: 20000 });
    const hello = frames.filter(f => f.t === 'hello').at(-1);
    assert.notEqual(hello.game, first, 'a new game for the sim');
    assert.equal(hello.prev, first, 'the game this tab had live, said as prev');
    assert.equal(await gamesToday(page), games, 'carried on: not counted again');
    await order(page, press, 'train 2 archers');
    await page.locator('.toast.claude').getByText(/Training 2/).waitFor();
    assert.deepEqual(d.errors.filter(e => !/status of 401|WebSocket|ERR_CONNECTION/.test(e)), []);
  } finally { await d.close(); }
});

test('Commander link: the tab closed leaves at once: the socket closed "leaving", the bye sent with the game, no more turns or model calls', async () => {
  const { d, page, frames } = await commanderGame(DESKTOP);
  try {
    const id = frames.find(f => f.t === 'hello').game;
    const g = liveServerGame();
    assert.ok(g?.session?.meta, 'the relay holds the game');
    let closed = null;
    g.ws.once('close', (code, reason) => { closed = [code, String(reason)]; });
    const byes = () => site.commanderRequests.filter(([m, p]) => m === 'POST' && p === '/api/commander/bye').map(r => r[2]);
    site.commanderRequests.length = 0;
    const calls = g.session.meta.calls ?? 0, turns = frames.filter(f => f.t === 'turn').length;
    await page.close();
    for (let i = 0; i < 100 && (!closed || !byes().length); i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(closed, [1000, 'leaving'], 'closed as leaving (the relay takes it for a bye too)');
    assert.deepEqual(byes().map(b => JSON.parse(b)), [{ game: id }], 'the bye beacon, with this game');
    await new Promise(r => setTimeout(r, 3000));
    assert.equal(g.session.meta.calls ?? 0, calls, 'no model call after the page left');
    assert.equal(frames.filter(f => f.t === 'turn').length, turns, 'no turn after');
  } finally { await d.close(); }
});
