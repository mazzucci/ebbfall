// Play a friend, end to end in two browsers: a local relay (relay/server.mjs, with latency and jitter), one player
// opens a room from the menu, the other joins by the shared link, both ready up, and the game runs in lockstep in both.
// One gives orders; both worlds must be the same on every tick they both ran (the network layer's hash trail), and
// leaving concedes: the other side wins. The pause card online: a menu over a game that goes on, and a pause for
// everyone that only its caller ends. The room as the board of eight fixed spots: the host adds AIs, sets their levels,
// races and sides, puts a friend on its side; nothing on the board moves meanwhile; the friend sees it read-only but its
// own race; an open seat's SHARE LINK; eight seats on a phone; rooms of four and six with AI seats (M4): both browsers
// run the AI alike, each player in its spot's color.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, browserContext, baseUrl, board, DESKTOP, PHONE, notIn, IPHONE, anyHere, benign } from './harness.mjs';
import { startRelay } from '../../relay/server.mjs';
import { mapLabel } from '../../src/client/maps.js';
import { PROTO } from '../../relay/room.js';

import { pauseLayout, checkMapPreviews, setupDevices } from './menu-layout.mjs';

let relay;
before(async () => { await start(); if (!(await anyHere())) return; relay = startRelay({ port: 0, latency: 40, jitter: 60 }); await relay.ready; }); // (none of its tests in this shard: no relay)
after(async () => { await relay?.close(); await stop(); });

/** A room's code as the lobby shows it (BCD-FGH: src/net/roomcode.js showCode). */
const shown = (code) => `${code.slice(0, 3)}-${code.slice(3)}`;
/** The room's code page `x` shows in its title (as the relay and the links have it: six capitals, no hyphen). */
const roomOf = async (x) => (await x.p.locator('#roomShow').textContent()).replace('-', '');
/** The friend opens the shared link: the join form, the code filled in; a name, then JOIN. */
async function joinByLink(device, query, name) {
  const x = await page(device, query);
  await x.p.locator('#onlineJoin').waitFor({ state: 'visible' });
  await x.p.locator('#onlineName').fill(name);
  await x.tap('#btnJoinRoom');
  return x;
}

async function page(device, query) {
  const ctx = await browserContext(device), p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => benign(e.message) || errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(`${baseUrl()}?${query}`, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
  await p.evaluate(() => { window.fsAsked = 0; document.documentElement.requestFullscreen = () => { window.fsAsked++; return Promise.reject(new Error('(headless)')); }; }); // (counts the asks for full screen)
  const tap = (sel) => device.hasTouch ? p.locator(sel).tap() : p.locator(sel).click();
  return { ctx, p, errors, tap };
}
/** A finger down on page `x`'s board while `act()` makes the relay send it a lobby: the moment that lobby arrives (its
 *  handler hooked, so no fixed wait), the page still shows its old seat and board, unless the hold's 1.5 s cap had run
 *  out by then (a slow machine: nothing to tell then); then the finger lifts (`end`: pointerup, or pointercancel). Returns
 *  the board and seat from before, and when the lobby came (ms after the finger went down). */
async function underFinger(x, act, end = 'pointerup') {
  await x.p.evaluate(() => {
    const read = () => [endfall.online.seat, [...document.querySelectorAll('#onlineBoard .tok')].map(t => t.getAttribute('aria-label'))];
    const net = endfall.online.net, on = net.on.lobby;
    window.held = { before: read(), at: null, t0: performance.now() };
    net.on.lobby = (m) => { on(m); net.on.lobby = on; window.held.at = { ms: performance.now() - window.held.t0, now: read() }; };
    document.getElementById('onlineBoard').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await act();
  await x.p.waitForFunction(() => !!window.held.at, null, { timeout: RUN_MS });
  const h = await x.p.evaluate(() => window.held);
  if (h.at.ms < 1400) assert.deepEqual(h.at.now, h.before, `not redrawn while the finger is down (the lobby came ${Math.round(h.at.ms)} ms after it)`);
  await x.p.evaluate((end) => document.getElementById('onlineBoard').dispatchEvent(new PointerEvent(end, { bubbles: true })), end);
  return h;
}
/** The room's sides as page `x` shows them (each token's side tag): each side's tokens in spot order, the viewer's side
 *  first, then as their first spots come, by name (YOU, Ann, AI 2; OPEN for an open seat). */
const sides = (x) => x.p.$$eval('#onlineBoard .tok', (ts) => {
  const by = new Map();
  for (const t of ts) { const side = +t.querySelector('.stag').textContent.replace(/\D/g, ''); by.set(side, [...(by.get(side) || []), t.classList.contains('open') ? 'OPEN' : t.querySelector('b').firstChild.textContent]); }
  return [...by.values()].sort((a, b) => b.includes('YOU') - a.includes('YOU'));
});
/** Wait until page `x` shows these sides. */
const sidesAre = (x, want) => x.p.waitForFunction((want) => {
  const by = new Map();
  for (const t of document.querySelectorAll('#onlineBoard .tok')) { const side = +t.querySelector('.stag').textContent.replace(/\D/g, ''); by.set(side, [...(by.get(side) || []), t.classList.contains('open') ? 'OPEN' : t.querySelector('b').firstChild.textContent]); }
  return JSON.stringify([...by.values()].sort((a, b) => b.includes('YOU') - a.includes('YOU'))) === JSON.stringify(want);
}, want, { timeout: RUN_MS });
/** The host on page `x` adds a seat (+ SEAT, the lowest empty spot `i`) and gives it to the computer from its sheet. */
async function addComputer(x, i) {
  const n = await x.p.locator('#onlineBoard .tok').count();
  await x.tap('#onlineBoard [data-k="addseat"]');
  await x.p.waitForFunction((n) => document.querySelectorAll('#onlineBoard .tok').length === n + 1, n, { timeout: RUN_MS });
  await sheet(x, i, ['giveai']);
  await x.p.waitForFunction((i) => !document.querySelector(`#onlineBoard [data-k="tok${i}"]`)?.classList.contains('open'), i, { timeout: RUN_MS });
}
/** Seat `i`'s sheet on page `x`: its token, then each of `keys` (a chip or button's data-k: race:vael, diff:1, side:0,
 *  share, remove...), then DONE (unless `done` is false: the sheet stays open). */
async function sheet(x, i, keys = [], done = true) {
  await x.tap(`#onlineBoard [data-k="tok${i}"]`);
  // (a tap within 350 ms of the sheet opening is taken for a double tap's second: counted on the page's clock, from the
  // sheet open, as a page still loading its game may take a while to handle a tap)
  await x.p.waitForFunction(() => document.getElementById('onlineSheet').open);
  await x.p.evaluate(() => new Promise(r => setTimeout(r, 400)));
  for (const k of keys) await x.tap(`#onlineSheet [data-k="${k}"]`);
  if (!done) return;
  await x.tap('#onlineSheet [data-k="done"]');
  await x.p.waitForFunction(() => !document.getElementById('onlineSheet').open, null, { timeout: RUN_MS }).catch(() => assert.fail('DONE closes the sheet'));
}
/** `read()` (what a page shows: the relay's answer may still be on its way) polled until it deep-equals `want` (a
 *  RegExp: matches it), RUN_MS at most; then asserted. */
async function eventually(read, want, what) {
  const ok = (v) => { if (want instanceof RegExp) return want.test(v); try { assert.deepEqual(v, want); return true; } catch { return false; } };
  let v = await read();
  for (const end = Date.now() + RUN_MS; !ok(v) && Date.now() < end; v = await read()) await new Promise(r => setTimeout(r, 100));
  if (want instanceof RegExp) assert.match(v, want, what); else assert.deepEqual(v, want, what);
}
/** What does not fit page `x`'s room ([] when it all does): the page scrolls (unless `scroll`), a control under the
 *  screen's top-right corner (#corner's sound and full screen, and at least 100x52), two controls over each other, a
 *  token cut short. */
const fits = (x, { scroll = false } = {}) => x.p.evaluate((scroll) => {
  const bad = [], card = document.querySelector('#online .card.menu');
  if (!scroll && card.scrollHeight > card.clientHeight + 1) bad.push(`scrolls: ${card.scrollHeight} > ${card.clientHeight}`);
  const hit = (r, c) => r.width > 0 && r.height > 0 && r.left < c.right - 0.5 && r.right > c.left + 0.5 && r.top < c.bottom - 0.5 && r.bottom > c.top + 0.5;
  const c = document.getElementById('corner')?.getBoundingClientRect(); // (the shared corner, corner.js; and the room it is given)
  const corner = { left: Math.min(innerWidth - 100, c?.width ? c.left : innerWidth), right: innerWidth, top: 0, bottom: Math.max(52, c?.height ? c.bottom : 0) };
  const name = (e) => e.id || e.dataset.k || e.textContent.trim().slice(0, 16);
  const rs = [...document.querySelectorAll('#online :is(button, input, h2, .note, .mapline, canvas)')].filter(e => e.offsetParent !== null).map(e => [e, e.getBoundingClientRect()]);
  for (const [e, r] of rs) if (hit(r, corner)) bad.push(`under the corner: ${name(e)}`);
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (!rs[i][0].contains(rs[j][0]) && !rs[j][0].contains(rs[i][0]) && hit(rs[i][1], rs[j][1])) bad.push(`over each other: ${name(rs[i][0])} / ${name(rs[j][0])}`);
  for (const t of document.querySelectorAll('#onlineBoard .tok')) if (t.scrollWidth > t.clientWidth + 1) bad.push(`cut: ${t.getAttribute('aria-label')} (${t.scrollWidth} > ${t.clientWidth})`);
  return bad;
}, scroll);

// A busy machine may give a page a frame a second or fewer (software WebGL), and the game runs in its frames: what must
// happen in the game (ticks, the end card) is waited for, up to RUN_MS, never timed.
const RUN_MS = 30000;
const START_MS = 60000; // a game starting (its loading, then its first ticks), or a stretch of ticks

/** The game runs in every page: each one's tick passes the one it was at. */
async function advances(xs, what) {
  const t = await Promise.all(xs.map(x => x.p.evaluate(() => endfall.G.tick)));
  await Promise.all(xs.map((x, i) => x.p.waitForFunction((t0) => endfall.G.tick > t0, t[i], { timeout: RUN_MS, polling: 100 })
    .catch(() => assert.fail(`${what}: a page stayed at tick ${t[i]} (${t})`))));
}

/** Both pages ran the same world: their trails of state hashes share more than `n` ticks, and agree on each. */
async function sameWorld(a, b, n, what) {
  const trail = (x) => x.p.evaluate(() => [...endfall.online.net.trail]);
  let ta, tb, common;
  for (const end = Date.now() + RUN_MS; ; await a.p.waitForTimeout(250)) {
    [ta, tb] = [new Map(await trail(a)), new Map(await trail(b))];
    common = [...ta.keys()].filter(t => tb.has(t));
    if (common.length > n || Date.now() > end) break;
  }
  assert.ok(common.length > n, `${what} (${common.length} ticks in common)`);
  for (const t of common) assert.equal(ta.get(t), tb.get(t), `the same world at tick ${t}`);
}

test('every map in a room has a readable preview and Ready stays on screen', async () => {
  for (const device of setupDevices) {
    const host = await page(device, `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`);
    try {
      await host.tap('#btnOnline'); await host.tap('#btnLive');
      const back = host.p.locator('#btnOnlineBack');
      const joinBack = await back.boundingBox();
      await host.p.locator('#onlineName').fill('Ann');
      await host.tap('#btnNewRoom');
      await host.p.locator('#onlineRoom').waitFor();
      await checkMapPreviews(host.p, true, !device.hasTouch);
      const roomBack = await back.boundingBox();
      for (const key of ['x', 'width', 'height']) {
        assert.equal(Math.round(roomBack[key]), Math.round(joinBack[key]), `room and join Back share ${key} at ${device.viewport.width}×${device.viewport.height}`);
      }
    } finally { await host.ctx.close(); }
  }
});

test('two players: open a room, join by its link, ready, play in lockstep, and leaving concedes', { engines: true }, async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page({ ...DESKTOP, serviceWorkers: 'block' }, relayQ);
  try {
    assert.ok(await a.p.locator('#btnOnline').isVisible(), 'PLAY A FRIEND on the menu');
    await a.tap('#btnOnline'); await a.tap('#btnLive');
    await a.p.locator('#onlineName').fill('Ann');
    await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    assert.ok(await a.p.locator('#onlineRoom').isVisible());
    assert.equal(await a.p.locator('.scene:visible').count(), 0, 'the room has the plain menu background');
    // Alone in the room: the other seat is open (not someone away), and the line says what to do.
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok.open').length === 1);
    await eventually(() => sides(a), [['YOU'], ['OPEN']], 'an open seat on the other side');
    assert.doesNotMatch(await a.p.locator('#onlineBoard').textContent(), /AWAY|KINGDOM.*KINGDOM/, 'an open seat: no race, no AWAY');
    await eventually(() => a.p.locator('#onlineStatus').textContent(), 'A seat is open: share the link, or give it to the computer');
    assert.equal(await a.p.locator('#onlineMapLbl').textContent(), 'MAP', 'the host picks the map');
    assert.match(relay.rooms.get(code).seats[0].build, /^[0-9a-f]{12}$/, "the opener's seat holds its sim build (a friend's must match)");
    // The friend opens the shared link on a phone: the join form, the code filled in, the invitation said; a name,
    // then JOIN.
    const b = await page({ ...PHONE, serviceWorkers: 'block' }, `${relayQ}&room=${code}`);
    let uploads = 0;
    for (const x of [a, b]) {
      await x.p.route('**/api/training/games', route => { uploads++; return route.fulfill({ status: 204 }); });
      await x.p.evaluate(() => {
        window.__ebbfallTestTraining = true;
        localStorage.setItem('endfall.training.key', 'ac'.repeat(32));
      });
    }
    assert.equal(await b.p.locator('#roomCode').inputValue(), shown(code));
    assert.equal(await b.p.locator('#onlineStatus').textContent(), `You're invited to room ${shown(code)}: type your name, then JOIN`);
    assert.equal(await b.p.locator('#onlineName').getAttribute('placeholder'), 'Your name');
    assert.ok(await b.p.locator('#start').isHidden(), 'no menu (or anything) in front of the form');
    assert.equal(relay.rooms.get(code).seats.filter(s => s.conn).length, 1, 'nobody joined before JOIN');
    await b.p.locator('#onlineName').fill('Bo'); await b.tap('#btnJoinRoom');
    try {
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && !/AWAY|OPEN SEAT/.test(document.getElementById('onlineBoard').textContent));
      await eventually(() => sides(a), [['YOU'], ['Bo']], 'the friend under the name typed');
      await b.p.waitForFunction(() => document.getElementById('onlineMapNote').textContent === "Ann's pick", null, { timeout: 5000 }); // (the friend sees whose pick the map is)
      assert.equal(await b.p.locator('#onlineMapLbl').textContent(), 'MAP');
      // The friend's race: RANDOM, shown as such in the room until the start; drawn there, alike in both games.
      await sheet(b, 1, ['race:random']);
      await a.p.waitForFunction(() => /RANDOM/.test(document.getElementById('onlineBoard').textContent));
      await b.p.waitForFunction(() => /^YOU RND, Random/.test(document.querySelector('#onlineBoard .tok.me').getAttribute('aria-label')), null, { timeout: 5000 }); // (the friend's own pick, back from the relay)
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      const drawn = await a.p.evaluate(() => { const s = endfall.online.setup; return [s.races, endfall.engine.seatRaces(s.races, s.seed, Object.keys(endfall.engine.FACTIONS))]; });
      assert.deepEqual(drawn[0], ['humans', 'random'], 'the relay passed RANDOM on');
      assert.ok(['humans', 'vael'].includes(drawn[1][1]), `a race drawn: ${drawn[1]}`);
      assert.deepEqual(await a.p.evaluate(() => endfall.G.factions), drawn[1], 'the draw from the room\'s seed');
      assert.deepEqual(await b.p.evaluate(() => [endfall.G.me, endfall.G.factions]), [1, drawn[1]], 'the friend plays the second seat, the same draw');
      // Ann sends a harvester off (set-up through the engine: the lobby and the lockstep are what is tested).
      const id = await a.p.evaluate(() => { const h = endfall.G.units.find(u => u.team === endfall.G.me && u.d.worker); endfall.engine.moveTo(h, h.x + 300, h.y + 200); return h.id; });
      const at = (x) => x.p.evaluate((id) => { const u = endfall.G.units.find(u => u.id === id); return [Math.round(u.x), Math.round(u.y)]; }, id);
      const before = await at(b);
      await sameWorld(a, b, 60, 'both ran the same stretch');
      await b.p.waitForFunction(([id, x, y]) => { const u = endfall.G.units.find(u => u.id === id); return Math.round(u.x) !== x || Math.round(u.y) !== y; }, [id, ...before], { timeout: RUN_MS, polling: 100 })
        .catch(() => assert.fail("Ann's order ran in the friend's game too"));
      // The friend stalls (no acks): Ann's screen says who it waits for. Ann drops offline meanwhile, the friend comes
      // back unseen, Ann reconnects: the line must not stay up.
      await b.p.evaluate(() => { endfall.online.net.ackIfDue = () => {}; });
      await a.p.waitForFunction(() => /Waiting for/.test(document.getElementById('netWait').textContent) && !document.getElementById('netWait').hidden, null, { timeout: 10000 });
      await a.p.evaluate(() => { const n = endfall.online.net; n._open = n.open; n.open = () => {}; n.ws.close(); });
      await a.p.waitForTimeout(500);
      await b.p.evaluate(() => { delete endfall.online.net.ackIfDue; });
      await b.p.waitForTimeout(1500);
      await a.p.evaluate(() => { const n = endfall.online.net; n.open = n._open; n.open(); });
      await a.p.waitForFunction(() => document.getElementById('netWait').hidden, null, { timeout: RUN_MS });
      // Ann leaves: a concede; the friend wins. Ann is told nothing about her own leaving.
      await a.p.evaluate(() => { document.getElementById('btnPause').click(); });
      const toasts = new Set();
      await a.p.exposeFunction('sawToast', (t) => toasts.add(t));
      await a.p.evaluate(() => new MutationObserver(() => { for (const t of document.querySelectorAll('#msg .toast')) window.sawToast(t.textContent); }).observe(document.getElementById('msg'), { childList: true }));
      await a.tap('#btnQuit');
      assert.deepEqual(await a.p.locator('#leave h2, #leave button').allTextContents(), ['Leave game?', 'Stay', 'Leave']);
      await a.tap('#btnStay');
      assert.ok(await b.p.locator('#end').isHidden());
      await a.tap('#btnQuit'); await a.tap('#btnLeave');
      await b.p.locator('#end').waitFor({ state: 'visible', timeout: RUN_MS });
      const card = await b.p.evaluate(() => [document.getElementById('result').textContent, document.getElementById('btnRematch').hidden]);
      assert.match(await b.p.locator('#endSub').textContent(), /^Ann conceded after /, 'the end card names the friend');
      // Straight into a new room from the end card (quickly: within the old game's clean-up delay), which must not
      // close the new room.
      await b.p.evaluate(() => { for (const id of ['btnAgain', 'btnOnline', 'btnLive', 'btnNewRoom']) document.getElementById(id).click(); });
      assert.deepEqual(card, ['VICTORY', true], 'the friend wins; no rematch with a friend who left');
      await b.p.waitForFunction((old) => { const c = document.getElementById('roomShow').textContent; return /^[A-Z]{3}-[A-Z]{3}$/.test(c) && c !== old; }, shown(code));
      const code2 = await roomOf(b);
      assert.notEqual(code2, code);
      await b.p.waitForTimeout(2500);
      assert.ok(await b.p.evaluate(() => !!endfall.online.net && !endfall.online.net.closed), 'the new room is still open');
      assert.ok(await a.p.locator('#start').isVisible(), 'Ann is back on the menu');
      await eventually(() => new URL(a.p.url()).searchParams.get('room'), null, 'leaving the game takes the room\'s code off the address bar');
      await eventually(() => new URL(b.p.url()).searchParams.get('room'), code2, 'the new room\'s code in the friend\'s');
      assert.equal(uploads, 0, 'neither leaving nor winning online uploads an enrolled device’s game');
      assert.deepEqual([...toasts].filter(t => /left/.test(t)), [], 'no news of her own leaving');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('a name first (NEW ROOM and JOIN dimmed without one, Enter asks for it, a link without one asks too); the room\'s code in the address bar: a reload takes the same seat back, BACK clears it', { engines: true }, async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  const dimmed = (x) => x.p.evaluate(() => ['btnNewRoom', 'btnJoinRoom'].map(id => document.getElementById(id).getAttribute('aria-disabled') === 'true'));
  const nudge = (x) => x.p.evaluate(() => [!document.getElementById('onlineNameNote').hidden, document.activeElement?.id || '']);
  const roomIn = (x) => new URL(x.p.url()).searchParams.get('room');
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive');
    assert.deepEqual(await dimmed(a), [true, true], 'no name: NEW ROOM and JOIN dimmed');
    await a.p.locator('#onlineName').fill('   ');
    assert.deepEqual(await dimmed(a), [true, true], 'a blank name is none');
    assert.deepEqual(await nudge(a), [false, 'onlineName'], 'no word yet');
    await a.p.locator('#roomCode').fill('ABCD'); await a.p.locator('#roomCode').press('Enter');
    assert.deepEqual(await nudge(a), [true, 'onlineName'], 'Enter asks for the name, the field focused');
    assert.equal(await a.p.locator('#onlineNameNote').textContent(), 'Enter your name');
    await a.p.locator('#btnNewRoom').focus(); await a.p.keyboard.press('Enter');
    assert.deepEqual(await nudge(a), [true, 'onlineName'], 'NEW ROOM by the keyboard: the same');
    assert.equal(await a.p.evaluate(() => endfall.online.net), null, 'no room opened, none joined');
    await a.p.locator('#onlineName').fill('Ann');
    assert.deepEqual(await dimmed(a), [false, false], 'a name: both lit');
    assert.deepEqual((await nudge(a))[0], false, 'the word gone');
    await a.p.locator('#roomCode').fill('');
    await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    await eventually(() => roomIn(a), code, 'the room\'s code in the address bar');
    assert.ok(new URL(a.p.url()).searchParams.get('relay'), 'the other parameters kept');
    const tokenOf = () => relay.rooms.get(code).seats[0].token;
    const token = tokenOf();
    // A reload: straight back into the same seat (this tab's token), the name remembered, no seat more.
    const navs = await a.p.evaluate(() => history.length);
    await a.p.reload({ waitUntil: 'domcontentloaded' });
    await a.p.waitForFunction((c) => window.endfall && endfall.online.seat === 0 && document.getElementById('roomShow').textContent === c, shown(code), { timeout: RUN_MS });
    assert.equal(await a.p.locator('#onlineName').inputValue(), 'Ann', 'the name remembered and filled in');
    assert.equal(tokenOf(), token, 'the same seat');
    await eventually(() => relay.rooms.get(code).seats.filter(s => s.token).length, 1, 'no seat more');
    assert.equal(await a.p.evaluate(() => history.length), navs, 'no history entry added');
    assert.equal(roomIn(a), code);
    // A friend opens the link with no name remembered: asked for one first, nobody joined meanwhile.
    const b = await page(PHONE, `${relayQ}&room=${code}`);
    try {
      await b.p.locator('#onlineJoin').waitFor({ state: 'visible' });
      assert.equal(await b.p.locator('#roomCode').inputValue(), shown(code));
      assert.equal(await b.p.locator('#onlineStatus').textContent(), `You're invited to room ${shown(code)}: type your name, then JOIN`);
      assert.deepEqual(await dimmed(b), [true, true]);
      await b.p.locator('#btnJoinRoom').tap({ force: true }); // (Playwright waits for an aria-disabled button: a finger does not)
      assert.deepEqual(await nudge(b), [true, 'onlineName'], 'a tap on the dimmed JOIN asks for the name');
      assert.equal(relay.rooms.get(code).seats.filter(s => s.token).length, 1, 'nobody joined without a name');
      await b.p.locator('#onlineName').fill('Bo'); await b.tap('#btnJoinRoom');
      await b.p.waitForFunction(() => endfall.online.seat === 1, null, { timeout: RUN_MS });
      await eventually(() => roomIn(b), code, 'the friend\'s address bar too');
      await eventually(() => sides(a), [['YOU'], ['Bo']], 'the friend under the name typed');
      // BACK: out of the room, its code off the address bar, the rest kept.
      await a.tap('#btnOnlineBack');
      await eventually(() => roomIn(a), null, 'BACK clears the code');
      assert.ok(new URL(a.p.url()).searchParams.get('relay'), 'the relay kept');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('the board: the host adds AIs, sets their levels, races and sides and puts the friend on its side, nothing on the board moving; the friend sees it read-only but its own race, READY lights; two people against two AIs play the same game, each in its spot\'s color', { engines: true }, async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(PHONE, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
    await eventually(() => sides(a), [['YOU'], ['OPEN']], 'the host alone: an open seat on the other side');
    const b = await joinByLink(DESKTOP, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent));
      // The friend's view: the same board, read-only but its own token; no host controls; the map as one line.
      await b.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
      await eventually(() => sides(b), [['YOU'], ['Ann']], 'the friend\'s side first');
      assert.deepEqual(await b.p.$$eval('#onlineBoard .tok', ts => ts.map(t => [t.querySelector('b').firstChild.textContent, t.disabled, t.classList.contains('ro')])), [['Ann', true, true], ['YOU', false, false]], 'the host\'s token read-only (flat), its own not');
      assert.equal(await b.p.locator('#onlineBoard .tok:not(.me) .crown').count(), 1, 'a crown on the host');
      assert.match(await a.p.locator('#onlineBoard .add').innerText(), /open seat/i);
      assert.equal(await b.p.locator('#onlineBoard .add').count(), 0, 'no + SEAT for the friend');
      assert.deepEqual(await board(a.p, 'online').spots(), ['YOU', 'Bo', '+', '', '', '', '', ''], 'the host: + SEAT in the next spot');
      assert.ok(await b.p.locator('#onlineMaps').isHidden() && await b.p.locator('#onlineMapLine').isVisible(), 'no map list: one line');
      assert.equal(await b.p.locator('#onlineMapLine').textContent(), "DUST QUARTERAnn's pick", 'a new room: the default map, 96x96');
      // Its own token: a sheet with RACE only (no level, no side, and no READY).
      await sheet(b, 1, [], false);
      await eventually(() => b.p.$$eval('#onlineSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['RACE'], 'its own sheet: RACE only');
      await eventually(() => b.p.$$eval('#onlineSheet .ft button', bs => bs.map(x => x.textContent)), ['DONE']);
      await b.tap('#onlineSheet [data-k="race:vael"]');
      await a.p.waitForFunction(() => /Bo (EXPEDITION|EXP)\b|Bo, Expedition/.test([...document.querySelectorAll('#onlineBoard .tok')].map(t => t.getAttribute('aria-label')).join()));
      await b.tap('#onlineSheet [data-k="done"]');
      // READY: a lit toggle (not a label that flips).
      await eventually(() => b.p.locator('#btnOnlineReady').textContent(), 'READY');
      await b.tap('#btnOnlineReady');
      await b.p.waitForFunction(() => { const r = document.getElementById('btnOnlineReady'); return r.classList.contains('lit') && r.textContent === '✓ READY' && r.getAttribute('aria-pressed') === 'true'; });
      await a.p.waitForFunction(() => !!document.querySelector('#onlineBoard [data-k="tok1"] .st.ok'), null, { timeout: RUN_MS }); // (the host sees the check)
      // The host: an AI (a side of its own, in the next spot; the friend's finger down on the board meanwhile: the lobby
      // waits for the tap to end, so nothing changes under it), then on its side; another for the friend's side. Nothing
      // on either board moves: every spot keeps its box, the friend its seat.
      const boxes = { a: await board(a.p, 'online').boxes(), b: await board(b.p, 'online').boxes() };
      assert.ok([...boxes.a, ...boxes.b].every(r => r[2] > 0 && r[3] > 0) && boxes.a.length === 8 && boxes.b.length === 8, `both boards laid out: ${JSON.stringify(boxes)}`);
      const held = await underFinger(b, () => a.tap('#onlineBoard [data-k="addseat"]'));
      assert.deepEqual([held.before[0], held.before[1].length], [1, 2], 'before: seat 1, two tokens');
      await sheet(a, 2, ['giveai']); // (+ SEAT, then the open seat given to the computer from its sheet)
      await sidesAre(a, [['YOU'], ['Bo'], ['COMPUTER 2']]);
      assert.equal(await a.p.locator('#onlineMapSel option:checked').textContent(), 'Dust Quarter · up to 4', 'three: the smallest map that seats them');
      await sheet(a, 2, ['side:0']);
      await sidesAre(a, [['YOU', 'COMPUTER 2'], ['Bo']]);
      await addComputer(a, 3);
      await sheet(a, 3, ['side:1']);
      await sidesAre(a, [['YOU', 'COMPUTER 2'], ['Bo', 'COMPUTER 3']]);
      await sidesAre(b, [['YOU', 'COMPUTER 3'], ['Ann', 'COMPUTER 2']]);
      assert.equal(await b.p.evaluate(() => endfall.online.seat), 1, 'the friend still in its seat');
      assert.deepEqual({ a: await board(a.p, 'online').boxes(), b: await board(b.p, 'online').boxes() }, boxes, 'every spot where it was, on both boards');
      await sheet(a, 3, ['diff:2', 'race:vael']); // (AI 3: Hard, Expedition)
      await sheet(a, 2, ['diff:0']); // (AI 2: Easy)
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard [data-k="tok3"] .lvl i.on').length === 3 && document.querySelectorAll('#onlineBoard [data-k="tok2"] .lvl i.on').length === 1);
      await b.p.waitForFunction(() => /^COMPUTER 3 (EXPEDITION|EXP, Expedition), Hard/.test(document.querySelector('#onlineBoard [data-k="tok3"]').getAttribute('aria-label')), null, { timeout: RUN_MS });
      // The host puts the friend on its side and AI 2 on the other: two people against two AIs. Nobody moves.
      await sheet(a, 1, ['side:0']);
      await sheet(a, 2, ['side:1']);
      await sidesAre(a, [['YOU', 'Bo'], ['COMPUTER 2', 'COMPUTER 3']]);
      await sidesAre(b, [['Ann', 'YOU'], ['COMPUTER 2', 'COMPUTER 3']]);
      assert.equal(await b.p.evaluate(() => endfall.online.seat), 1, 'the friend still in its seat');
      const bands = await board(b.p, 'online').bands();
      // The host's own sheet: RACE and TEAM; another person's: TEAM only (never their race).
      await sheet(a, 1, [], false);
      await eventually(() => a.p.$$eval('#onlineSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['TEAM'], 'a person\'s sheet: their side only');
      await a.tap('#onlineSheet [data-k="close"]');
      await a.p.waitForTimeout(400); await sheet(a, 0, [], false);
      await eventually(() => a.p.$$eval('#onlineSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['RACE', 'TEAM'], 'the host\'s own: race and side');
      await a.p.keyboard.press('Escape');
      await a.p.waitForFunction(() => /Ready when you are/.test(document.getElementById('onlineStatus').textContent));
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 240, null, { timeout: START_MS });
      const setup = await a.p.evaluate(() => { const s = endfall.online.setup; return [s.ai, s.teams, s.diffs, s.diff, s.races, s.spots, endfall.engine.MW, endfall.online.names]; });
      assert.deepEqual(setup, [[0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 0, 2], 2, ['humans', 'vael', 'random', 'vael'], [0, 1, 2, 3], 96, ['Ann', 'Bo', 'the computer', 'the computer']], 'two people against two AIs on 96x96, each AI at its own level');
      assert.deepEqual(await Promise.all([a, b].map(x => x.p.evaluate(() => endfall.G.me))), [0, 1]);
      assert.equal(new Set(bands).size, 4);
      for (const x of [a, b]) assert.deepEqual(await x.p.evaluate(() => [0, 1, 2, 3].map(s => endfall.seatTint(s) === endfall.spotTint(endfall.online.setup.spots[s]))), [true, true, true, true], 'each seat in its spot\'s color');
      await sameWorld(a, b, 60, 'both ran the same stretch');
      await a.p.waitForFunction(() => [2, 3].every(t => endfall.G.units.filter(u => u.team === t).length > 4 || endfall.G.bldgs.some(b => b.team === t && b.queue.length > 0)), null, { timeout: RUN_MS, polling: 250 })
        .catch(() => assert.fail('the AIs play'));
      // (a starved page may miss its acks a moment and be waited for: the line must go, which it would not for an AI seat)
      await a.p.locator('#netWait').waitFor({ state: 'hidden', timeout: RUN_MS }).catch(() => assert.fail('nobody is waited for, the AI seats least of all'));
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('nothing on the lobby\'s board moves (upright and on its side) when the host adds an AI, adds a seat on a team of its own, a friend joins, sits elsewhere, or the host moves or drops someone', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page({ ...PHONE, viewport: { width: 412, height: 915 } }, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
    const code = await roomOf(a), A = board(a.p, 'online');
    const first = await A.boxes();
    assert.equal(first.length, 8, 'eight spots');
    assert.equal(new Set(first.map(r => `${r[2]}x${r[3]}`)).size, 1, 'all one size');
    assert.ok(first.every(r => r[2] > 0 && r[3] > 0), `laid out: ${JSON.stringify(first)}`);
    const count = (x, n) => x.p.waitForFunction((n) => document.querySelectorAll('#onlineBoard .tok').length === n, n, { timeout: RUN_MS });
    await addComputer(a, 2); await count(a, 3);
    assert.deepEqual(await A.boxes(), first, 'a computer added: every spot where it was');
    await a.tap('#onlineBoard [data-k="addseat"]'); await count(a, 4);
    assert.deepEqual(await A.spots(), ['YOU', 'OPEN', 'COMPUTER 2', 'OPEN', '+', '', '', '']);
    assert.deepEqual(await A.boxes(), first, 'a seat added on a team of its own');
    const b = await joinByLink({ ...PHONE, viewport: { width: 844, height: 390 } }, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent));
      await b.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 4);
      assert.deepEqual(await A.spots(), ['YOU', 'Bo', 'COMPUTER 2', 'OPEN', '+', '', '', ''], 'the friend in the first open seat');
      assert.deepEqual(await A.boxes(), first, 'a friend joined');
      const B = board(b.p, 'online'), second = await B.boxes();
      assert.ok(second.length === 8 && second.every(r => r[2] > 0 && r[3] > 0), `the friend's board laid out: ${JSON.stringify(second)}`);
      assert.equal(new Set(second.map(r => r[0])).size, 4, 'four abreast on its side');
      await b.tap('#onlineBoard .tok.open'); // (SIT HERE: Bo to spot 3)
      await b.p.waitForFunction(() => endfall.online.seat === 3, null, { timeout: RUN_MS });
      await a.p.waitForFunction(() => document.querySelector('#onlineBoard [data-k="tok3"] b')?.textContent === 'Bo');
      assert.deepEqual(await A.spots(), ['YOU', 'OPEN', 'COMPUTER 2', 'Bo', '+', '', '', '']);
      await a.p.evaluate(() => { document.querySelector('#onlineMapSel option').dataset.mark = '1'; }); // (the host's map list: kept while the players stay as many)
      await sheet(a, 3, ['side:0']); await sheet(a, 2, ['side:1']);
      await sidesAre(a, [['YOU', 'Bo'], ['OPEN', 'COMPUTER 2']]);
      assert.equal(await a.p.locator('#onlineMapSel option[data-mark]').count(), 1, 'lobbies with as many players: the map list not made again (an open list stays open)');
      await sheet(a, 1, ['remove'], false); await count(a, 3);
      await sidesAre(b, [['Ann', 'YOU'], ['COMPUTER 2']]);
      assert.deepEqual([await A.boxes(), await B.boxes()], [first, second], 'moves, a sit and a drop: every spot where it was, on both boards');
      assert.equal(await b.p.evaluate(() => endfall.online.seat), 3, 'the friend kept its spot');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('an open seat: SHARE LINK the big button in the title, SHARE in the seat\'s sheet, COMPUTER, REMOVE; a friend\'s SIT HERE moves them there', { engines: true }, async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(PHONE, relayQ);
  try {
    await a.p.evaluate(() => { window.shared = []; navigator.share = async (d) => { window.shared.push(d.url); }; });
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
    const code = await roomOf(a);
    await eventually(() => a.p.locator('#onlineStatus').textContent(), 'A seat is open: share the link, or give it to the computer');
    await eventually(() => a.p.evaluate(() => ['btnShare', 'btnOnlineReady'].map(id => document.getElementById(id).classList.contains('big'))), [true, false], 'SHARE LINK the big button while a seat is open; READY plain');
    await sheet(a, 1, [], false);
    await eventually(() => a.p.locator('#onlineSheet .info').textContent(), 'The first friend to open the link takes this seat.');
    await eventually(() => a.p.$$eval('#onlineSheet .ft button', bs => bs.map(x => [x.textContent, x.classList.contains('big')])), [['SHARE', true], ['COMPUTER', false], ['DONE', false]], 'SHARE first and big; no REMOVE at two seats');
    await eventually(() => a.p.$$eval('#onlineSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['TEAM']);
    await a.tap('#onlineSheet [data-k="share"]');
    await a.p.waitForFunction(() => window.shared.length === 1);
    await eventually(() => a.p.evaluate(() => window.shared[0]), new RegExp(`\\?room=${code}`), 'the room\'s link');
    // COMPUTER: the seat the computer's (RANDOM on Medium, the first); its sheet now a computer's.
    await a.tap('#onlineSheet [data-k="giveai"]');
    await a.p.waitForFunction(() => document.querySelector('#onlineSheet .opt .lbl')?.textContent === 'RACE');
    assert.deepEqual(await a.p.$$eval('#onlineSheet .opt .lbl', ls => ls.map(l => l.textContent)), ['RACE', 'LEVEL', 'TEAM'], 'the computer\'s sheet');
    await eventually(() => a.p.$$eval('#onlineSheet .chips .on', cs => cs.map(c => c.dataset.k)), ['race:random', 'diff:1', 'side:1']);
    await eventually(() => a.p.locator('#onlineStatus').textContent(), 'Ready when you are');
    assert.ok(!(await a.p.locator('#btnShare').getAttribute('class')).includes('big'), 'no seat open: SHARE LINK plain');
    await a.tap('#onlineSheet [data-k="open"]'); // (OPEN: an open seat again)
    await a.p.waitForFunction(() => !!document.querySelector('#onlineSheet [data-k="share"]'));
    await a.tap('#onlineSheet [data-k="done"]');
    // + SEAT (a side of its own), the first open seat on the host's side; then a friend: the first open seat (the host's
    // side); SIT HERE moves them to the other.
    await a.tap('#onlineBoard [data-k="addseat"]');
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok.open').length === 2);
    await sheet(a, 1, ['side:0']);
    await sidesAre(a, [['YOU', 'OPEN'], ['OPEN']]);
    assert.equal(await a.p.locator('#onlineMapSel option:checked').textContent(), 'Dust Quarter · up to 4', 'three seats: the default map seats them, no change');
    await eventually(() => a.p.locator('#onlineStatus').textContent(), '2 seats are open: share the link, or give them to the computer', 'nothing said about the map');
    const b = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
    try {
      await b.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 3);
      await eventually(() => sides(b), [['Ann', 'YOU'], ['OPEN']]);
      await eventually(() => b.p.locator('#onlineBoard .tok.open .act').textContent(), 'SIT HERE');
      await eventually(() => b.p.locator('#onlineStatus').textContent(), 'Waiting for players…');
      // A lobby that arrives under a finger waits until the tap is over (a board redrawn mid-tap would lose the tap);
      // a cancelled touch (a scroll) ends the hold too; a finger that never lifts holds it 1.5 s at most.
      const race = (r) => a.p.waitForFunction((r) => document.querySelector('#onlineBoard [data-k="tok1"]').getAttribute('aria-label').startsWith(`Bo ${r}`), r, { timeout: RUN_MS });
      await race('KING'); // (the host's board has Bo too, before a finger goes down on it)
      await underFinger(a, () => b.p.evaluate(() => endfall.online.net.race('vael')));
      await race('EXP');
      await underFinger(a, () => b.p.evaluate(() => endfall.online.net.race('humans')), 'pointercancel');
      await race('KING');
      const t0 = Date.now();
      await a.p.evaluate(() => document.getElementById('onlineBoard').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      await b.p.evaluate(() => endfall.online.net.race('random'));
      await race('RND');
      assert.ok(Date.now() - t0 >= 1400, `a finger that never lifts: the lobby after 1.5 s (${Date.now() - t0} ms)`);
      await b.tap('#onlineBoard .tok.open');
      await b.p.waitForFunction(() => endfall.online.seat === 2, null, { timeout: RUN_MS });
      await sidesAre(b, [['YOU'], ['Ann', 'OPEN']]);
      assert.deepEqual(await board(b.p, 'online').spots(), ['Ann', 'OPEN', 'YOU', '', '', '', '', ''], 'the friend in the open seat\'s spot, an open seat left in its own');
      // REMOVE: the open seat goes (three seats: it may); its spot empty, nobody moves.
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok.open').length === 1);
      await sheet(a, 1, ['remove'], false);
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
      assert.deepEqual(await board(a.p, 'online').spots(), ['YOU', '+', 'Bo', '', '', '', '', '']);
      assert.equal(await b.p.evaluate(() => endfall.online.seat), 2, 'the friend kept its spot');
      assert.ok(await a.p.locator('#onlineSheet').isHidden(), 'its sheet closed');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('the host\'s seat sheet keeps one size as the seat changes hands (open, the computer\'s, open again; REMOVE too; your own), on a desktop and a 667x375 phone; short words, their meaning in the hover title', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  for (const device of [DESKTOP, { ...PHONE, viewport: { width: 667, height: 375 } }]) {
    const a = await page(device, relayQ), at = `${device.viewport.width}x${device.viewport.height}`;
    try {
      await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
      // The sheet's box once the relay's answer is drawn (two reads a frame apart alike), and whether it all fits: on
      // the screen, nothing to scroll, the footer one row.
      const box = async (what) => {
        const read = () => a.p.evaluate(() => new Promise(r => requestAnimationFrame(() => { const e = document.querySelector('#onlineSheet .sheet'), b = e.getBoundingClientRect(); r([b.x, b.y, b.width, b.height].map(Math.round)); })));
        let last = await read();
        for (let now = await read(); JSON.stringify(now) !== JSON.stringify(last); now = await read()) last = now;
        const fit = await a.p.evaluate(() => {
          const e = document.querySelector('#onlineSheet .sheet'), b = e.getBoundingClientRect(), tops = new Set([...e.querySelectorAll('.ft button')].map(x => Math.round(x.getBoundingClientRect().top + x.getBoundingClientRect().height / 2)));
          return [b.top >= 0 && b.bottom <= innerHeight + 0.5, e.scrollHeight <= e.clientHeight + 1, tops.size];
        });
        assert.deepEqual(fit, [true, true, 1], `${at}, ${what}: on the screen, nothing to scroll, the buttons in one row`);
        return last;
      };
      const buttons = () => a.p.$$eval('#onlineSheet .ft button', bs => bs.map(x => [x.textContent, x.title]));
      await sheet(a, 1, [], false);
      await eventually(buttons, [['SHARE', 'Share the link to this room: the first friend to open it takes this seat'], ['COMPUTER', 'Give this seat to the computer: it plays it'], ['DONE', '']], `${at}: an open seat's buttons`);
      const first = await box('an open seat');
      await a.tap('#onlineSheet [data-k="giveai"]');
      await a.p.waitForFunction(() => document.querySelector('#onlineSheet .opt .lbl')?.textContent === 'RACE', null, { timeout: RUN_MS });
      await eventually(buttons, [['OPEN', 'Open this seat again, for a friend to take'], ['DONE', '']], `${at}: the computer's buttons`);
      assert.deepEqual(await box('given to the computer'), first, `${at}: the computer's sheet the same size, in the same place`);
      await a.tap('#onlineSheet [data-k="open"]');
      await a.p.waitForFunction(() => !!document.querySelector('#onlineSheet [data-k="share"]'), null, { timeout: RUN_MS });
      assert.deepEqual(await box('open again'), first, `${at}: open again: the same`);
      await a.tap('#onlineSheet [data-k="done"]');
      // A third seat: REMOVE joins the buttons, on the open seat's sheet and the computer's.
      await a.tap('#onlineBoard [data-k="addseat"]');
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 3, null, { timeout: RUN_MS });
      await sheet(a, 2, [], false);
      await eventually(() => a.p.$$eval('#onlineSheet .ft button', bs => bs.map(x => x.textContent)), ['SHARE', 'COMPUTER', 'REMOVE', 'DONE']);
      assert.deepEqual(await box('an open seat, three seats'), first, `${at}: with REMOVE: the same`);
      await a.tap('#onlineSheet [data-k="giveai"]');
      await eventually(() => a.p.$$eval('#onlineSheet .ft button', bs => bs.map(x => x.textContent)), ['OPEN', 'REMOVE', 'DONE']);
      assert.deepEqual(await box('the computer\'s, three seats'), first, `${at}: the computer's with REMOVE: the same`);
      await a.tap('#onlineSheet [data-k="done"]');
      await sheet(a, 0, [], false);
      assert.deepEqual(await box('your own'), first, `${at}: your own seat's: the same`);
      assert.deepEqual(a.errors, []);
    } finally { await a.ctx.close(); }
  }
});

test('eight seats fit a small phone (667x375), a landscape phone (844x390) and an upright one two abreast (412x915), the corner clear; six, three against three, play the same 128x128 game', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page({ ...PHONE, viewport: { width: 667, height: 375 } }, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Annabelle'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2);
    const code = await roomOf(a);
    // Eight seats: the host and three AIs against three AIs and an open seat, the sides across the spots.
    for (let k = 2; k < 8; k++) await addComputer(a, k);
    assert.equal(await a.p.locator('#onlineBoard .add').count(), 0, 'eight: nothing more to add');
    for (const [i, t] of [[2, 0], [3, 1], [4, 0], [5, 1], [6, 0], [7, 1]]) await sheet(a, i, [`side:${t}`]);
    await sidesAre(a, [['YOU', 'COMPUTER 2', 'COMPUTER 4', 'COMPUTER 6'], ['OPEN', 'COMPUTER 3', 'COMPUTER 5', 'COMPUTER 7']]);
    const b = await joinByLink(DESKTOP, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent));
      for (const [w, h] of [[667, 375], [844, 390], [412, 915]]) {
        await a.p.setViewportSize({ width: w, height: h }); await a.p.waitForTimeout(300);
        assert.deepEqual(await fits(a), [], `${w}x${h}: eight seats fit, nothing under the corner, every name whole`);
      }
      assert.equal(new Set((await board(a.p, 'online').boxes()).map(r => r[0])).size, 2, '412x915: two abreast');
      await a.p.setViewportSize({ width: 568, height: 320 }); await a.p.waitForTimeout(300);
      assert.deepEqual(await fits(a, { scroll: true }), [], '568x320: it scrolls, nothing overlaps');
      await a.p.setViewportSize({ width: 667, height: 375 }); await a.p.waitForTimeout(300);
      // Six: two AIs go; three against three.
      await sheet(a, 6, ['remove'], false);
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 7);
      await sheet(a, 7, ['remove'], false);
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 6);
      await sidesAre(a, [['YOU', 'COMPUTER 2', 'COMPUTER 4'], ['Bo', 'COMPUTER 3', 'COMPUTER 5']]);
      assert.deepEqual(await a.p.$$eval('#onlineMapSel option:not(:disabled)', os => os.map(o => o.textContent)), ['Iron Compass · up to 8', 'Sunken Court · up to 8', mapLabel(14), 'Random · up to 8'], 'six: the 128x128 maps');
      assert.deepEqual(await fits(a), [], 'six seats fit');
      await a.p.waitForFunction(() => /Ready when you are/.test(document.getElementById('onlineStatus').textContent));
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 240, null, { timeout: START_MS });
      const setup = await b.p.evaluate(() => [endfall.online.setup.ai, endfall.online.setup.teams, endfall.online.setup.spots, endfall.engine.MW, endfall.G.factions.length, endfall.G.me]);
      assert.deepEqual(setup, [[0, 1, 1, 0, 1, 1], [0, 0, 0, 1, 1, 1], [0, 2, 4, 1, 3, 5], 128, 6, 3], 'six seats on 128x128, three against three, four AIs; the sides seated together, each from its spot');
      for (const x of [a, b]) assert.deepEqual(await x.p.evaluate(() => [0, 1, 2, 3, 4, 5].map(s => endfall.seatTint(s) === endfall.spotTint(endfall.online.setup.spots[s]))), Array(6).fill(true), 'each player in its spot\'s color');
      await sameWorld(a, b, 40, 'both ran the same stretch');
      assert.ok(await a.p.evaluate(() => [1, 2, 4, 5].every(t => endfall.G.stats[t].built > 0 || endfall.G.bldgs.some(b => b.team === t && b.queue.length > 0))), 'the AIs play');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('a room of another version: the friend is told to update, and UPDATE brings them back to the room', async () => {
  const { WebSocket } = await import('ws');
  const host = new WebSocket(`ws://localhost:${relay.port}/?new=1`);
  const told = [];
  const code = await new Promise((res, rej) => {
    host.on('open', () => host.send(JSON.stringify({ proto: PROTO, name: 'Old', build: '000000000000' })));
    host.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'seat') res(m.room); if (m.t === 'notice') told.push(m.code); });
    host.on('error', rej);
  });
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const b = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
  try {
    await b.p.locator('#btnOnlineReload').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await b.p.locator('#onlineStatus').textContent(), "Your Ebbfall and your friend's don't match. Tap UPDATE, then JOIN again");
    assert.equal(await b.p.locator('#btnOnlineReload').textContent(), 'Update');
    assert.ok(await b.p.locator('#onlineJoin').isVisible(), 'the code box is back, to try another room');
    for (let i = 0; i < 50 && !told.length; i++) await new Promise(r => setTimeout(r, 100)); // (the host's notice may land a moment after the friend's error)
    assert.deepEqual(told, ['version'], 'the room is told too (its player may be the one behind)');
    await Promise.all([b.p.waitForNavigation(), b.tap('#btnOnlineReload')]);
    await b.p.waitForFunction(() => !!window.endfall);
    assert.equal(await b.p.locator('#onlineName').inputValue(), 'Bo', 'the name remembered');
    assert.equal(await b.p.locator('#roomCode').inputValue(), shown(code), 'back to the same room\'s link');
    await b.p.locator('#btnOnlineReload').waitFor({ state: 'visible', timeout: 10000 }); // (straight into the same room, a name remembered: still another version)
    assert.deepEqual(b.errors, []);
  } finally { host.close(); await b.ctx.close(); }
});

test('a rematch: both ask from the end card, both are back in the room, ready, and play again in lockstep', { skip: notIn(['webkit'], IPHONE) }, async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    const b = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && !/AWAY|OPEN SEAT/.test(document.getElementById('onlineBoard').textContent));
      const asked = () => Promise.all([a, b].map(x => x.p.evaluate(() => window.fsAsked)));
      assert.deepEqual(await asked(), [0, 0], 'NEW ROOM and JOIN stay out of full screen (the link is shared from another app)');
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      assert.deepEqual(await asked(), [0, 1], 'READY goes full screen on the phone (the game starts in it), not on the desktop (a mouse: room enough)');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      const seed1 = await a.p.evaluate(() => endfall.online.setup.seed);
      // The game ends without anyone leaving: Ann gives in through the sim (set-up: the rematch is what is tested).
      await a.p.evaluate(() => endfall.engine.concede());
      for (const x of [a, b]) await x.p.locator('#end').waitFor({ state: 'visible', timeout: RUN_MS });
      assert.equal(await b.p.locator('#result').textContent(), 'VICTORY');
      assert.ok(await a.p.locator('#btnRematch').isVisible() && await b.p.locator('#btnRematch').isVisible(), 'REMATCH online');
      await a.tap('#btnRematch');
      assert.equal(await a.p.locator('#btnRematch').textContent(), 'WAITING…');
      await b.p.waitForFunction(() => document.getElementById('btnRematch').textContent === 'REMATCH?', null, { timeout: 5000 });
      await b.p.waitForTimeout(4000); // (on the end card a while: nobody may be taken for away meanwhile)
      assert.equal(relay.rooms.get(code).phase, 'over', 'both games told the relay they ended: its clock stopped');
      assert.ok(relay.rooms.get(code).seats.every(s => !s.awaySince && s.conn), 'both still here on the end card');
      await b.tap('#btnRematch');
      for (const x of [a, b]) {
        await x.p.locator('#onlineRoom').waitFor({ state: 'visible', timeout: 10000 });
        assert.ok(await x.p.locator('#end').isHidden(), 'from the end card to the room');
        assert.equal(await x.p.locator('#roomShow').textContent(), shown(code), 'the same room');
      }
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      assert.deepEqual(await asked(), [0, 2], 'REMATCH, then READY: full screen again on the phone, still none on the desktop');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && !endfall.G.over && endfall.G.tick > 30, null, { timeout: START_MS });
      assert.notEqual(await a.p.evaluate(() => endfall.online.setup.seed), seed1, 'a new game');
      await sameWorld(a, b, 30, 'both ran the new game');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('an online builder keeps a refused site armed and its portrait hints clear the controls', { engines: true }, async () => {
  const query = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page({ ...PHONE, viewport: { width: 390, height: 844 } }, query);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const b = await joinByLink(DESKTOP, `${query}&room=${await roomOf(a)}`, 'Bo');
    try {
      await a.p.waitForFunction(() => [...document.querySelectorAll('#onlineBoard .tok')].some(e => e.textContent.includes('Bo')));
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      await a.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      assert.equal(await a.p.locator('#btnLieutenant').isVisible(), false);
      const point = async kind => a.p.evaluate(kind => {
        const { G, cam } = endfall;
        const e = kind === 'worker' ? G.units.find(u => u.team === G.me && u.d.worker && !u.inside) : G.bldgs.find(b => b.team === G.me && b.d.hq);
        if (!e) return null;
        const rect = document.querySelector('#game').getBoundingClientRect();
        return [rect.x + (e.x - cam.x) * cam.zoom, rect.y + (e.y - cam.y - (kind === 'worker' ? endfall.unitTop(e.type) / 2 : 0)) * cam.zoom];
      }, kind);
      const cmd = id => `#cmd [data-id="${id}"]`;
      // (workers spend most of the start inside the mine: keep trying until one is outside and tapped)
      for (let i = 0; i < 240 && !await a.p.locator(cmd('build')).isVisible(); i++) {
        const xy = await point('worker');
        if (xy) await a.p.touchscreen.tap(...xy);
        await a.p.waitForTimeout(125);
      }
      const supply = await a.p.evaluate(() => endfall.engine.FACTIONS[endfall.G.factions[endfall.G.me]].supply);
      for (const order of ['attack', 'repair', 'place']) {
        if (order === 'place') {
          await a.p.waitForFunction(k => endfall.G.res[endfall.G.me][0] >= endfall.engine.BUILDINGS[k].cost[0], supply, { timeout: 90000 });
          await a.tap(cmd('build')); await a.tap(cmd('b_' + supply));
        } else await a.tap(cmd(order));
        assert.ok(await a.p.evaluate(() => {
          const h = document.querySelector('#hint').getBoundingClientRect();
          return h.width && ['btnBox', 'btnHome', 'btnArmy'].every(id => {
            const r = document.getElementById(id).getBoundingClientRect();
            return !r.width || h.bottom <= r.top || h.left >= r.right || h.right <= r.left;
          });
        }), order + ' hint clears the controls');
        if (order !== 'place') await a.tap(cmd('esc'));
      }
      const workerId = await a.p.evaluate(() => endfall.ui.sel[0].id);
      await a.p.touchscreen.tap(...await point('home'));
      await a.p.locator('#msg .toast').filter({ hasText: /Blocked by a building/ }).waitFor();
      assert.deepEqual(await a.p.evaluate(() => [endfall.ui.sel[0]?.id, endfall.ui.place?.type, endfall.ui.place?.pending]), [workerId, supply, false]);
      const site = await a.p.evaluate(k => {
        const { G, engine, cam } = endfall, canvas = document.querySelector('#game'), r = canvas.getBoundingClientRect();
        const b = engine.BUILDINGS[k], home = G.bldgs.find(b => b.team === G.me && b.d.hq);
        for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
          const tx = home.tx + dx, ty = home.ty + dy;
          const x = r.x + ((tx + b.w / 2) * engine.TILE - cam.x) * cam.zoom;
          const y = r.y + ((ty + b.h / 2) * engine.TILE - cam.y) * cam.zoom;
          if (document.elementFromPoint(x, y) === canvas && engine.canPlace(k, tx, ty, G.me)) return [x, y];
        }
      }, supply);
      assert.ok(site, 'a free site on the visible map');
      await a.p.touchscreen.tap(...site);
      await a.p.waitForFunction(k => !endfall.ui.place && !endfall.ui.sel.length && endfall.G.bldgs.some(b => b.team === endfall.G.me && b.type === k), supply);
      await a.p.touchscreen.tap(...await point('home'));
      const worker = await a.p.evaluate(() => endfall.engine.FACTIONS[endfall.G.factions[endfall.G.me]].worker);
      await a.p.waitForFunction(k => endfall.G.res[endfall.G.me][0] >= endfall.engine.UNITS[k].cost[0], worker, { timeout: 90000 });
      await Promise.all([a.p.locator('#msg .toast', { hasText: 'Order sent' }).waitFor(), a.tap(cmd('t_' + worker))]);
      await a.p.waitForFunction(k => endfall.G.bldgs.some(b => b.team === endfall.G.me && b.queue.includes(k)), worker);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('the pause card online: a menu over a game that goes on; a pause for everyone, which only its caller ends; leaving and the end card name the friend', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  try {
    await a.tap('#btnOptions'); await a.tap('[data-k="lieutenant:on"]'); await a.tap('#btnOptionsClose');
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    const b = await joinByLink({ ...PHONE, viewport: { width: 667, height: 375 } }, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && !/AWAY|OPEN SEAT/.test(document.getElementById('onlineBoard').textContent));
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      for (const x of [a, b]) {
        for (const id of ['btnLieutenant', 'dutyPanel', 'dutyChips']) {
          assert.equal(await x.p.locator('#' + id).isVisible(), false, id + ' stays hidden online');
        }
        await x.tap('#btnHelp');
        assert.equal(await x.p.locator('#helpLieutenant').isVisible(), false);
        await x.tap('#btnHelpClose');
      }
      const runs = (what) => advances([a, b], what);
      // Standing still: each page has run every turn it has, then for a second no turn comes and nothing runs (turns
      // arrive whether or not the page gets frames: a busy machine cannot hide one).
      const now = () => Promise.all([a, b].map(x => x.p.evaluate(() => { const n = endfall.online.net, g = n.game(); return [endfall.G.tick, g.nextTurn(), n.turns.size]; })));
      const stands = async (what) => {
        for (const x of [a, b]) await x.p.waitForFunction(() => { const n = endfall.online.net, g = n.game(); return !n.turns.size && !g.canStep() && endfall.G.tick === g.tick(); }, null, { timeout: RUN_MS, polling: 100 });
        const t = await now(); await a.p.waitForTimeout(1000); assert.deepEqual(await now(), t, what);
      };
      const card = (x) => x.p.evaluate(() => ({
        open: !document.getElementById('pause').hidden, h: document.querySelector('#pause h2').textContent, line: document.getElementById('pauseTime').textContent,
        buttons: [...document.querySelectorAll('#pause .pausegrid button')].filter(b => !b.hidden).map(b => (b.disabled ? '(' + b.textContent + ')' : b.textContent)),
      }));
      // The friend plays full screen (stood in for): a pause Ann calls must leave it so.
      await b.p.evaluate(() => {
        for (const k of ['fullscreenElement', 'webkitFullscreenElement']) Object.defineProperty(document, k, { configurable: true, get: () => (window.fs ? document.documentElement : null) });
        document.exitFullscreen = async () => { window.fs = false; window.fsOut = (window.fsOut || 0) + 1; };
        window.fs = true; window.fsAsked = 0;
      });
      // Ann opens the card: a menu; the game goes on in both.
      await a.tap('#btnPause');
      let c = await card(a);
      assert.equal(c.h, 'Menu');
      await pauseLayout(a.p, ['btnPauseHelp', 'btnPauseOptions', 'btnPauseAll', 'btnQuit', 'btnResume']);
      assert.equal(await a.p.evaluate(() => document.activeElement.id), 'btnResume');
      assert.match(c.line, /^\d+:\d\d in\. The game goes on while this is open\.$/);
      assert.deepEqual(c.buttons, ['How to play', 'Options', 'Pause for everyone3 left', 'Leave game', 'Back to game'], 'no RESTART online; a pause for everyone, with the pauses left; OPTIONS');
      assert.equal(await a.p.locator('#btnQuit').getAttribute('title'), 'Back to the menu: Bo wins');
      assert.equal((await card(b)).open, false, 'the friend\'s screen is untouched');
      await a.tap('#btnPauseHelp');
      assert.equal(await a.p.locator('#helpRun').textContent(), 'The game keeps running.');
      await runs('the game goes on under Help');
      await a.tap('#btnHelpClose');
      // OPTIONS from the menu: over it the game goes on too; Esc: the menu again.
      await a.tap('#btnPauseOptions');
      assert.ok(await a.p.locator('#options').isVisible(), 'OPTIONS over the menu');
      await runs('the game goes on under OPTIONS');
      await a.p.keyboard.press('Escape');
      assert.ok(await a.p.locator('#options').isHidden() && (await card(a)).open, 'Esc: the menu again');
      // The friend's phone sleeps (its socket gone); Ann pauses for everyone meanwhile.
      await b.p.evaluate(() => { const n = endfall.online.net; n._open = n.open; n.open = () => {}; n.ws.close(); });
      await a.tap('#btnPauseAll');
      await a.p.waitForFunction(() => /^You paused · [45]:\d\d left$/.test(document.getElementById('pauseTime').textContent), null, { timeout: 5000 });
      c = await card(a);
      assert.deepEqual([c.h, c.buttons], ['Paused', ['How to play', 'Options', 'Leave game', 'Resume']], 'the one who paused: RESUME; no second pause');
      await a.p.waitForTimeout(3500); // (the friend is away by now: the pause says it all, nobody is "waited for")
      assert.ok(await a.p.locator('#netWait').isHidden(), 'no "Waiting for" over a pause');
      // Back: the friend is told of the pause, and shown it, with its time running down.
      await b.p.evaluate(() => { const n = endfall.online.net; n.open = n._open; n.open(); });
      await b.p.waitForFunction(() => !document.getElementById('pause').hidden, null, { timeout: 8000 });
      c = await card(b);
      assert.equal(c.h, 'Paused');
      assert.match(c.line, /^Paused by Ann · [45]:\d\d left$/);
      assert.deepEqual(c.buttons, ['How to play', 'Options', 'Leave game', "(Ann's pause)"], 'the others: whose pause it is, grayed; no RESUME');
      await pauseLayout(b.p, ['btnPauseHelp', 'btnPauseOptions', 'btnQuit', 'btnResume']);
      const sc = await b.p.locator('#pause .card').evaluate(e => [e.scrollHeight, e.clientHeight]);
      assert.ok(sc[0] <= sc[1] + 1, `fits a small phone: ${sc}`);
      await stands('both games stand still');
      // The friend cannot end it: not with the keys, not even by asking the relay.
      await b.p.keyboard.press('Escape'); await b.p.keyboard.press('p');
      await b.p.evaluate(() => endfall.online.net.resume());
      assert.equal((await card(b)).open, true, 'the card stays');
      await stands('still paused');
      await b.tap('#btnPauseHelp');
      assert.equal(await b.p.locator('#helpRun').textContent(), 'The game is paused.');
      // Ann resumes: the game runs again in both, the same world; the friend's card goes (it opened by itself).
      await a.tap('#btnResume');
      for (const x of [a, b]) await x.p.locator('#pause').waitFor({ state: 'hidden', timeout: 5000 });
      await b.p.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => t.textContent === 'Back to the game'), null, { timeout: 3000 });
      assert.equal(await b.p.locator('#helpRun').textContent(), 'The game keeps running.');
      await b.tap('#btnHelpClose');
      await runs('both run again');
      assert.deepEqual(await b.p.evaluate(() => [window.fs, window.fsOut || 0, window.fsAsked]), [true, 0, 0], 'Ann\'s pause left the friend\'s full screen alone');
      await sameWorld(a, b, 20, 'both ran on');
      // One pause fewer for Ann; the friend still has all three.
      await a.tap('#btnPause');
      assert.ok((await card(a)).buttons.includes('Pause for everyone2 left'));
      await a.tap('#btnResume');
      await b.tap('#btnPause');
      assert.ok((await card(b)).buttons.includes('Pause for everyone3 left'));
      await pauseLayout(b.p, ['btnPauseHelp', 'btnPauseOptions', 'btnPauseAll', 'btnQuit', 'btnResume']);
      assert.equal(await b.p.evaluate(() => document.activeElement.id), 'btnResume');
      await b.tap('#btnResume');
      // System Back asks the same question while the shared game keeps running.
      await a.p.evaluate(() => history.back());
      await a.p.locator('#leave').waitFor({ state: 'visible', timeout: 5000 });
      assert.deepEqual(await a.p.locator('#leave h2, #leave button').allTextContents(), ['Leave game?', 'Stay', 'Leave']);
      await a.tap('#btnStay');
      // The end card leaves the room (no NEW GAME), and a rematch asked can be taken back.
      await a.p.evaluate(() => endfall.engine.concede()); // (set-up: the end card is what is tested)
      for (const x of [a, b]) await x.p.locator('#end').waitFor({ state: 'visible', timeout: RUN_MS });
      assert.equal(await b.p.evaluate(() => document.getElementById('btnAgain').textContent), 'LEAVE ROOM');
      await b.tap('#btnRematch');
      assert.equal(await b.p.locator('#btnRematch').getAttribute('title'), 'Tap again to take it back');
      await a.p.waitForFunction(() => [...document.querySelectorAll('#msg .toast')].some(t => t.textContent === 'Bo wants a rematch'), null, { timeout: 5000 });
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

// The host switching apps to send the code (the lobby hold): the room keeps the host's seat, the friend sees it AWAY and
// takes the next one, the host comes back to it.
test('the host switches apps to send the code: the room holds its seat, the friend joins the next one, the host comes back to it', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(PHONE, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    const b = await page(DESKTOP, `${relayQ}&room=${code}`);
    try {
      // Ann's phone kills the page's socket, and every try to reconnect fails for a while (past the lobby's few tries).
      await a.p.evaluate(() => {
        const n = endfall.online.net, until = Date.now() + 6000, open = n.open;
        window.tries = 0;
        n.open = function () { if (Date.now() < until) { window.tries++; this.ws = null; this.dropped(); } else open.call(this); };
        n.ws.close();
      });
      await a.p.waitForFunction(() => document.getElementById('onlineStatus').textContent === 'Reconnecting…', null, { timeout: 5000 });
      for (let i = 0; i < 50 && relay.rooms.get(code).seats[0].conn; i++) await new Promise(r => setTimeout(r, 100));
      assert.equal(relay.rooms.get(code).seats[0].conn, null, "the relay saw Ann's socket go");
      // The friend joins by the link: Ann's seat is Ann's, AWAY; the friend takes the next one and waits for her.
      await b.p.locator('#onlineName').fill('Bo'); await b.tap('#btnJoinRoom');
      await b.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && /YOU/.test(document.getElementById('onlineBoard').textContent));
      assert.equal(await b.p.evaluate(() => endfall.online.seat), 1, 'the friend sits in the second seat');
      const seatsB = () => b.p.$$eval('#onlineBoard .tok', ts => ts.map(t => t.getAttribute('aria-label')));
      assert.deepEqual(await seatsB(), ['Ann AWAY, host, Team 1', 'YOU KINGDOM, Team 2: edit'], 'Ann away, not an open seat');
      await eventually(() => b.p.locator('#onlineStatus').textContent(), 'Waiting for Ann…');
      assert.equal(await b.p.locator('#onlineMapNote').textContent(), "Ann's pick", 'Ann still picks');
      // Ann's page reconnects by itself (no wake): her seat, the same room; both see each other.
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent), null, { timeout: 15000 });
      assert.ok(await a.p.evaluate(() => window.tries) >= 4, 'it kept trying past the lobby\'s few tries (four: a Net with no seat gives up there)');
      assert.deepEqual(await a.p.evaluate(() => [endfall.online.seat, document.getElementById('roomShow').textContent, document.getElementById('onlineMapNote').textContent, endfall.online.net.closed]), [0, shown(code), '', false], 'Ann: seat 0, the same code, the host');
      await b.p.waitForFunction(() => !/AWAY/.test(document.getElementById('onlineBoard').textContent), null, { timeout: 5000 });
      assert.deepEqual(await seatsB(), ['Ann KINGDOM, host, Team 1', 'YOU KINGDOM, Team 2: edit']);
      for (const x of [a, b]) assert.equal(await x.p.locator('#onlineStatus').textContent(), 'Ready when you are');
      // And the room plays: both ready, the game starts, Ann the first seat.
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      assert.deepEqual(await Promise.all([a, b].map(x => x.p.evaluate(() => endfall.G.me))), [0, 1]);
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

// The friend comes back on another browser (the link opened in a messaging app, then in Chrome): no token, so the host
// frees the seat kept for the friend (× on the AWAY seat), and the friend sits again.
test('a friend back on another browser: the host frees the AWAY seat with ×, and the friend sits again', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    const b = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
    try {
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent));
      await b.p.evaluate(() => { const n = endfall.online.net; n.open = () => {}; n.ws.close(); }); // (the in-app browser, left for good)
      await a.p.locator('#onlineBoard [data-k="free1"]').waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await a.p.locator('#onlineBoard [data-k="tok1"]').getAttribute('aria-label'), /^Bo AWAY, Team 2/, 'the host sees Bo AWAY, and a × to free the seat');
      assert.equal(await a.p.locator('#onlineBoard [data-k="free1"]').getAttribute('aria-label'), "Free Bo's seat");
      await eventually(() => a.p.locator('#onlineStatus').textContent(), 'Waiting for Bo…');
      const c = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
      try {
        await c.p.waitForFunction(() => /kept a few minutes/.test(document.getElementById('onlineStatus').textContent), null, { timeout: 5000 });
        assert.equal(await c.p.locator('#onlineStatus').textContent(), 'That room is full: a seat is kept a few minutes for a player who stepped away');
        await a.tap('#onlineBoard [data-k="free1"]');
        await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok.open').length === 1, null, { timeout: 5000 });
        await c.tap('#btnJoinRoom');
        await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && !/AWAY|OPEN SEAT/.test(document.getElementById('onlineBoard').textContent), null, { timeout: 5000 });
        await c.p.waitForFunction(() => endfall.online.seat === 1, null, { timeout: 5000 }); // (Bo sits again, in the second seat)
        assert.deepEqual(a.errors, []); assert.deepEqual(c.errors, []);
      } finally { await c.ctx.close(); }
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});

test('a room code typed as shown or not (any case, a hyphen, spaces), the share line, a wrong or out-of-date code said; the host REMOVEs a stranger, who cannot come back', { engines: true }, async () => {
  const strict = startRelay({ port: 0, free: () => false }); await strict.ready; // (this machine an address like any: the relay leaves its own without one, so a REMOVE bars no local tab)
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${strict.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  try {
    await a.p.evaluate(() => { window.shared = []; navigator.share = async (d) => { window.shared.push(d); }; });
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    assert.match(code, /^[BCDFGHJKLMNPQRSTVWXZ]{6}$/, 'six letters of the alphabet, shown in two threes');
    await a.tap('#btnShare');
    await a.p.waitForFunction(() => window.shared.length === 1);
    assert.deepEqual(await a.p.evaluate(() => window.shared[0]), { title: 'Ebbfall', text: 'Join me for a game of Ebbfall', url: `${baseUrl()}?room=${code}&${relayQ}` }, 'a short line; the link carries the code alone');
    const x = await page(PHONE, relayQ);
    try {
      await x.tap('#btnOnline'); await x.tap('#btnLive'); await x.p.locator('#onlineName').fill('Eve');
      for (const typed of ['BCDF', 'BCDFGHJ', 'ABCDFG']) {
        await x.p.locator('#roomCode').fill(typed); await x.tap('#btnJoinRoom');
        assert.equal(await x.p.locator('#onlineStatus').textContent(), 'Type the 6-letter code', typed);
      }
      await x.p.locator('#roomCode').fill(`${code.slice(0, 3).toLowerCase()} - ${code.slice(3).toLowerCase()}`); // (as said aloud: "bcd - fgh")
      await x.tap('#btnJoinRoom');
      await a.p.waitForFunction(() => /Eve/.test(document.getElementById('onlineBoard').textContent), null, { timeout: 5000 });
      await eventually(() => new URL(x.p.url()).searchParams.get('room'), code, 'the address bar has the code as the links do');
      // The host's REMOVE in Eve's sheet: Eve is told, the seat is open, and her address cannot join this room again.
      await sheet(a, 1, [], false);
      await eventually(() => a.p.$$eval('#onlineSheet .ft button', bs => bs.map(b => b.textContent)), ['REMOVE', 'DONE'], 'a person here: REMOVE');
      await a.tap('#onlineSheet [data-k="kick"]');
      await x.p.waitForFunction(() => document.getElementById('onlineStatus').textContent === 'The host removed you from this room', null, { timeout: 5000 });
      assert.ok(await x.p.locator('#onlineJoin').isVisible(), 'back on the join form');
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok.open').length === 1, null, { timeout: 5000 });
      await x.p.locator('#roomCode').fill(shown(code)); await x.tap('#btnJoinRoom');
      await x.p.waitForFunction(() => document.getElementById('onlineStatus').textContent === 'The host removed you from this room', null, { timeout: 5000 });
      assert.equal(await a.p.locator('#onlineBoard .tok.open').count(), 1, 'the seat stays open for a friend');
      assert.deepEqual(a.errors, []); assert.deepEqual(x.errors, []);
    } finally { await x.ctx.close(); }
    // A link of the first format (four letters: sent before the update) or a bad one: said, nothing joined.
    for (const q of ['room=BCDF', 'room=WGN1KL']) {
      const y = await page(PHONE, `${relayQ}&${q}`);
      try {
        await eventually(() => y.p.locator('#onlineStatus').textContent(), 'That room link is out of date: ask your friend for a new one', q);
        assert.ok(await y.p.locator('#onlineJoin').isVisible());
        assert.equal(new URL(y.p.url()).searchParams.get('room'), null, 'its code off the address bar');
      } finally { await y.ctx.close(); }
    }
  } finally { await a.ctx.close(); await strict.close(); }
});

test('too many rooms from one address: the lobby says to wait, calmly', async () => {
  const strict = startRelay({ port: 0, free: () => false }); await strict.ready; // (this machine counted too)
  const { OPEN_PER_MIN } = await import('../../relay/limits.js');
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${strict.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  try {
    for (const key of ['127.0.0.1', '0:0:0:0']) for (let i = 0; i < OPEN_PER_MIN; i++) assert.equal(strict.limits.open(key), '', `${key}: its minute used up (localhost, either way)`);
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await eventually(() => a.p.locator('#onlineStatus').textContent(), 'Too many tries: wait a minute and try again');
    assert.ok(await a.p.locator('#onlineJoin').isVisible() && await a.p.locator('#btnOnlineReload').isHidden(), 'the join form, no UPDATE');
    assert.equal(await a.p.evaluate(() => endfall.online.net?.closed ?? true), true, 'no retries meanwhile');
    assert.equal(strict.rooms.size, 0);
    assert.deepEqual(a.errors, []);
  } finally { await a.ctx.close(); await strict.close(); }
});

test('a relay of a newer protocol: UPDATE is offered (not a dead end)', async () => {
  const { WebSocketServer } = await import('ws');
  const wss = new WebSocketServer({ port: 0 }); await new Promise(r => wss.on('listening', r));
  wss.on('connection', (ws) => ws.on('message', () => ws.send(JSON.stringify({ t: 'error', code: 'update', msg: 'Ebbfall has an update. Tap UPDATE to get it' }))));
  const b = await joinByLink(PHONE, `relay=${encodeURIComponent(`ws://localhost:${wss.address().port}/`)}&join=BCDFGH`, 'Bo');
  try {
    await b.p.locator('#btnOnlineReload').waitFor({ state: 'visible', timeout: 10000 });
    await eventually(() => b.p.locator('#onlineStatus').textContent(), 'Ebbfall has an update. Tap UPDATE to get it');
    assert.equal(await b.p.locator('#btnOnlineReload').textContent(), 'Update');
  } finally { await b.ctx.close(); }
  // Opening a room (no code yet): UPDATE comes back to the multiplayer page, not the first page.
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${wss.address().port}/`)}`;
  const c = await page(PHONE, relayQ);
  try {
    await c.tap('#btnOnline'); await c.tap('#btnLive'); await c.p.locator('#onlineName').fill('Cy'); await c.tap('#btnNewRoom');
    await c.p.locator('#btnOnlineReload').waitFor({ state: 'visible', timeout: 10000 });
    await Promise.all([c.p.waitForNavigation(), c.tap('#btnOnlineReload')]);
    await c.p.waitForFunction(() => !!window.endfall);
    assert.ok(await c.p.locator('#online').isVisible() && await c.p.locator('#onlineJoin').isVisible(), 'back on the multiplayer page');
    assert.ok(!/online=/.test(c.p.url()), 'and the address is clean');
  } finally { await c.ctx.close(); wss.close(); }
});

test('READY waits for the game to load; a seat that never loads holds the room up until it gives up, then the others play on', async () => {
  const { default: WebSocket } = await import('ws');
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  const cb = await browserContext(DESKTOP), b = await cb.newPage(), errors = [];
  b.on('pageerror', e => benign(e.message) || errors.push(e.message));
  let release = () => {}, c = null;
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    await a.tap('#onlineBoard [data-k="addseat"]'); // (+ SEAT: an open seat more, a side of its own)
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 3);
    // The friend's game still loading (its WASM and art held back): READY says so and takes no tap.
    const held = new Promise(r => { release = r; });
    await b.route(/\.wasm$|\/art\//, async (r) => { await held; await r.continue().catch(() => {}); });
    await b.goto(`${baseUrl()}?${relayQ}&room=${code}`, { waitUntil: 'domcontentloaded' });
    await b.locator('#onlineJoin').waitFor({ state: 'visible' });
    await b.locator('#onlineName').fill('Bo'); await b.locator('#btnJoinRoom').click();
    await b.locator('#btnOnlineReady').waitFor({ state: 'visible' });
    assert.equal(await b.locator('#btnOnlineReady').textContent(), 'LOADING…', 'READY waits for the game');
    assert.ok(await b.locator('#btnOnlineReady').isDisabled());
    // A third seat by the protocol alone: a tab that readies, then never loads its game (it died, or it is very slow).
    const build = await a.p.locator('#buildStamp').getAttribute('data-build');
    c = new WebSocket(`ws://localhost:${relay.port}/?room=${code}`);
    await new Promise((r, j) => { c.once('open', r); c.once('error', j); });
    c.send(JSON.stringify({ proto: PROTO, name: 'Cy', build }));
    await a.p.waitForFunction(() => /Cy/.test(document.getElementById('onlineBoard').textContent));
    c.send(JSON.stringify({ t: 'ready', ready: true }));
    await a.tap('#btnOnlineReady');
    await a.p.waitForTimeout(300);
    assert.equal(relay.rooms.get(code).phase, 'lobby', 'no start while the friend cannot be ready');
    release();
    await b.locator('#btnOnlineReady:not([disabled])', { hasText: /^READY$/ }).waitFor({ timeout: 60000 });
    await b.locator('#btnOnlineReady').click();
    // Started: both games set up, the relay's clock waits for Cy's, and says so by name.
    for (const p of [a.p, b]) await p.waitForFunction(() => !document.getElementById('netWait').hidden && /Waiting for Cy to load…/.test(document.getElementById('netWait').textContent), null, { timeout: START_MS, polling: 250 });
    assert.ok(await a.p.evaluate(() => endfall.G.tick) <= 6, 'the clock waits');
    // Cy gives up (BACK after the start: a leave): conceded, and the others play on.
    c.send(JSON.stringify({ t: 'leave' })); c.close();
    for (const p of [a.p, b]) await p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 150, null, { timeout: START_MS, polling: 250 });
    await a.p.locator('#netWait').waitFor({ state: 'hidden', timeout: RUN_MS }); // (nobody waited for any more; a busy test machine may keep a page from acking a moment)
    assert.deepEqual(a.errors, []); assert.deepEqual(errors, []);
  } finally { release(); c?.close(); await cb.close(); await a.ctx.close(); }
});

test('a rejoin whose game cannot load keeps its seat; one while it loads finds the room\'s news kept (a pause, a seat gone)', async () => {
  const { default: WebSocket } = await import('ws');
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page(DESKTOP, relayQ);
  let c = null, release = () => {};
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    await a.tap('#onlineBoard [data-k="addseat"]'); // (+ SEAT: an open seat more, a side of its own)
    await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 3);
    const b = await joinByLink({ ...DESKTOP, serviceWorkers: 'block' }, `${relayQ}&room=${code}`, 'Bo'); // (a service worker would serve the game past the routes below)
    // (seats by name: whoever's hello comes first sits first)
    const seat = (n) => relay.rooms.get(code).seats.findIndex(s => s.name === n), bo = () => relay.rooms.get(code).seats[seat('Bo')];
    try {
      await a.p.waitForFunction(() => /Bo/.test(document.getElementById('onlineBoard').textContent));
      // A third seat by the protocol alone, which gives the game up before it has loaded: a seat gone.
      c = new WebSocket(`ws://localhost:${relay.port}/?room=${code}`);
      await new Promise((r, j) => { c.once('open', r); c.once('error', j); });
      c.send(JSON.stringify({ proto: PROTO, name: 'Cy', build: await a.p.locator('#buildStamp').getAttribute('data-build') }));
      await a.p.waitForFunction(() => /Cy/.test(document.getElementById('onlineBoard').textContent));
      c.send(JSON.stringify({ t: 'ready', ready: true })); await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      await a.p.waitForFunction(() => endfall.online.playing, null, { polling: 250 });
      c.send(JSON.stringify({ t: 'leave' })); c.close();
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.G.tick > 30, null, { timeout: START_MS, polling: 250 });
      // Ann pauses for everyone.
      await a.tap('#btnPause'); await a.tap('#btnPauseAll');
      await a.p.waitForFunction(() => /^You paused/.test(document.getElementById('pauseTime').textContent), null, { timeout: 5000 });
      // Bo reloads into the room, but the game cannot load (its chunk refused): the seat is kept, not given up.
      await b.p.route(/assets\/main-[^/]*\.js$/, r => r.abort());
      assert.equal(new URL(b.p.url()).searchParams.get('room'), code, 'the room\'s code in the address bar, in the game too');
      await b.p.reload({ waitUntil: 'domcontentloaded' }); // (straight back into the room: the name remembered, the seat's token kept)
      await b.p.waitForFunction(() => /could not load/.test(document.getElementById('onlineStatus').textContent), null, { timeout: START_MS, polling: 250 });
      assert.equal(await b.p.locator('#btnOnlineReady').textContent(), 'RELOAD');
      assert.ok(!bo().left, 'the seat is not given up');
      assert.ok(await b.p.evaluate((k) => !!sessionStorage.getItem(`endfall.seat.${k}`), code), 'and its token is kept');
      // RELOAD, the game loading slowly this time: the room's news (the pause, Cy gone) arrives meanwhile, and is kept.
      await b.p.unroute(/assets\/main-[^/]*\.js$/);
      const held = new Promise(r => { release = r; });
      await b.p.route(/assets\/main-[^/]*\.js$/, async (r) => { await held; await r.continue().catch(() => {}); });
      await Promise.all([b.p.waitForNavigation(), b.p.locator('#btnOnlineReady').click()]); // (into the room again, no JOIN to tap)
      await b.p.waitForTimeout(1500); // (the start, Cy's leave and the pause, told while the game loads)
      release();
      await b.p.waitForFunction(() => window.endfall && endfall.online.playing && !document.getElementById('pause').hidden, null, { timeout: 60000, polling: 250 });
      assert.equal(await b.p.locator('#pause h2').textContent(), 'Paused', 'the pause, on its card');
      assert.deepEqual(await b.p.evaluate(() => [...endfall.online.gone]), [seat('Cy')], 'Cy gone');
      assert.equal(bo().left, false, 'still in the game');
      await a.tap('#btnResume');
      for (const x of [a, b]) { const t = await x.p.evaluate(() => endfall.G.tick); await x.p.waitForFunction((t0) => endfall.G.tick > t0 + 30, t, { timeout: START_MS, polling: 250 }); }
    } finally { release(); await b.ctx.close(); }
  } finally { c?.close(); await a.ctx.close(); }
});

test('a small phone: the room fits without scrolling, its code the title, its sound icon in the corner', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  const a = await page({ ...PHONE, viewport: { width: 667, height: 375 } }, relayQ);
  try {
    await a.tap('#btnOnline'); await a.tap('#btnLive');
    assert.equal(await a.p.locator('#onlineJoin h2').textContent(), 'Play with friends', 'the join page title');
    assert.equal(await a.p.locator('#online .card').getAttribute('aria-label'), 'Play with friends');
    await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    assert.ok(await a.p.locator('#onlineJoin h2').isHidden(), 'in the room, its code is the title');
    assert.deepEqual(await fits(a), []);
    assert.ok((await a.p.locator('#roomShow').boundingBox()).y >= 0, 'its title in view');
    assert.ok(await a.p.locator('#btnOnlineReady').isVisible() && await a.p.locator('#cornerSound').isVisible());
    assert.deepEqual(a.errors, []);
  } finally { await a.ctx.close(); }
});

test('online full screen: READY goes in on a touch screen, not with a mouse (the button does); the menu leaves it and BACK TO GAME restores it; RESUME of one\'s own pause too; a friend\'s pause leaves it alone', async () => {
  const relayQ = `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;
  // Full screen stood in for, its state kept (a headless browser's real one resizes the page under the test).
  const fake = (x) => x.p.evaluate(() => {
    window.fsAsked = 0; window.fs = false;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => (window.fs ? document.documentElement : null) });
    document.documentElement.requestFullscreen = async () => { window.fs = true; window.fsAsked++; document.dispatchEvent(new Event('fullscreenchange')); };
    document.exitFullscreen = async () => { window.fs = false; document.dispatchEvent(new Event('fullscreenchange')); };
  });
  const fs = (x) => x.p.evaluate(() => `${!!window.fs},${window.fsAsked}`);
  const a = await page(DESKTOP, relayQ);
  try {
    await fake(a);
    await a.tap('#btnOnline'); await a.tap('#btnLive'); await a.p.locator('#onlineName').fill('Ann'); await a.tap('#btnNewRoom');
    await a.p.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const code = await roomOf(a);
    const b = await joinByLink(PHONE, `${relayQ}&room=${code}`, 'Bo');
    try {
      await fake(b);
      await a.p.waitForFunction(() => document.querySelectorAll('#onlineBoard .tok').length === 2 && !/AWAY|OPEN SEAT/.test(document.getElementById('onlineBoard').textContent));
      await a.tap('#btnOnlineReady'); await b.tap('#btnOnlineReady');
      for (const x of [a, b]) await x.p.waitForFunction(() => endfall.online.playing && endfall.G.tick > 30, null, { timeout: START_MS });
      assert.deepEqual([await fs(a), await fs(b)], ['false,0', 'true,1'], 'READY goes full screen on the phone, and asks for none on the desktop');
      await a.tap('#btnFull');
      assert.equal(await fs(a), 'true,1', 'the desktop: in with the button');
      await a.tap('#btnPause');
      assert.equal(await fs(a), 'false,1', 'the menu leaves it');
      await a.tap('#btnResume');
      assert.equal(await fs(a), 'true,2', 'BACK TO GAME restores it');
      await a.tap('#btnPause'); await a.tap('#btnPauseAll');
      await b.p.locator('#pause').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await fs(b), 'true,1', 'a friend\'s pause leaves the friend\'s full screen alone');
      await a.p.waitForFunction(() => document.getElementById('btnResume').textContent === 'Resume' && !document.getElementById('btnResume').disabled, null, { timeout: 10000 });
      await a.tap('#btnResume');
      await a.p.waitForFunction(() => window.fs === true, null, { timeout: 5000 });
      assert.equal(await fs(a), 'true,3', 'RESUME of one\'s own pause restores it');
      await b.p.locator('#pause').waitFor({ state: 'hidden', timeout: 10000 });
      assert.equal(await fs(b), 'true,1');
      // Out with the button: BACK TO GAME leaves it so.
      await a.tap('#btnFull');
      await a.tap('#btnPause'); await a.tap('#btnResume');
      assert.equal(await fs(a), 'false,3', 'the player\'s choice');
      assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  } finally { await a.ctx.close(); }
});
