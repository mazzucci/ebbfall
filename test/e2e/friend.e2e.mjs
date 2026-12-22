// PLAY A FRIEND (src/client/friend.js, menu.js's send mode, share.js, shareas.js, sharelink.js, online.js's playLive):
// the page's two ways; Send a challenge on Simple and Customize (PLAY IT FIRST, then the end card's CHALLENGE A FRIEND
// with the result, won or lost; SEND NOW, not played); the share line (whose name goes, "Without my name" remembered on
// the device, no line without a first name); a challenge link's screen, ACCEPT THE CHALLENGE, the comparison card and
// CHALLENGE THEM BACK, counted without a link, a code or a name; PLAY THEM LIVE (a room at once, or the name asked
// first; the challenge's map suggested, nothing else of the link; SHARE LINK's "I'm here, join me"); the note when a
// friend takes a seat; SHARE LINK copying when the share sheet fails, not when it is closed; and the pages fitting short
// landscape phones and an upright one, the share line shown. Every action through the real UI; the debug handle only reads state and
// fast-forwards a game to its end.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { test, start, stop, browserContext, baseUrl, winGame, DESKTOP, PHONE, anyHere, benign } from './harness.mjs';
import { startRelay } from '../../relay/server.mjs';
import { encode, clock } from '../../src/client/challenge.js';

let relay;
before(async () => { await start(); if (!(await anyHere())) return; relay = startRelay({ port: 0 }); await relay.ready; });
after(async () => { await relay?.close(); await stop(); });
const relayQ = () => `relay=${encodeURIComponent(`ws://localhost:${relay.port}/`)}`;

/** A page of the game at `query`; its errors; a press by tap or click; `name`, remembered before it loads; `counts`:
 *  the anonymous counters on (the test-only switch), their beacons collected in `beacons`. */
async function open(device, query = '', { name = '', counts = false, share = 'stub' } = {}) {
  const ctx = await browserContext({ ...device, serviceWorkers: 'block' }), beacons = [];
  if (name) await ctx.addInitScript((n) => localStorage.setItem('endfall.name', n), name);
  // (`share`: 'stub' records what is shared; 'none' leaves no share sheet; the clipboard is recorded either way)
  await ctx.addInitScript((how) => {
    window.shared = []; window.copied = [];
    if (how === 'none') delete Navigator.prototype.share; else navigator.share = async (d) => { window.shared.push(d); };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.copied.push(t); } }, configurable: true });
  }, share);
  if (counts) {
    await ctx.addInitScript(() => { window.__ebbfallTestCounters = true; });
    await ctx.route('**/m', async (r) => { beacons.push(r.request().postDataJSON()); await r.fulfill({ status: 204 }); });
  }
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => benign(e.message) || errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(baseUrl() + query, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
  const press = (sel) => (device.hasTouch ? page.locator(sel).tap() : page.locator(sel).click());
  return { ctx, page, errors, press, beacons };
}
const started = (page) => page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
/** Lose at once: the AI stopped, our gold spent, every building of ours nearly down with the enemy's lancers beside it
 *  and our workers. */
async function loseGame(page) {
  await page.evaluate(() => {
    endfall.engine.disableAi(); endfall.setResources(endfall.G.me, 0, 0);
    for (const u of endfall.G.units.filter(u => u.team === endfall.G.me)) endfall.engine.debugSpawn(1, 'lancer', u.x + 30, u.y + 30);
    for (const b of endfall.G.bldgs.filter(b => b.team === endfall.G.me)) {
      endfall.engine.debugSetHp(b.id, 1);
      for (let i = 0; i < 4; i++) endfall.engine.debugSpawn(1, 'lancer', b.x + i * 20, b.y + 90);
    }
  });
  for (let i = 0; i < 60 && !(await page.evaluate(() => endfall.G.over)); i++) await page.evaluate(() => endfall.skip(2));
  await page.locator('#end').waitFor({ state: 'visible', timeout: 10000 });
}
/** The game's time as the end card's own line says it ("… after 4:23."), in seconds: what a challenge link must carry. */
const cardSecs = async (page) => (await page.locator('#endSub').textContent()).match(/ after ((?:\d+:)?\d+:\d\d)\.$/)[1].split(':').reduce((t, n) => t * 60 + +n, 0);
const clockOf = (secs) => clock(secs);
const visibleText = (page, sel) => page.locator(sel).evaluateAll(es => es.filter(e => e.offsetParent).map(e => e.textContent.trim()));

test('PLAY A FRIEND: Send a challenge, PLAY IT FIRST, a defeat, then CHALLENGE A FRIEND with how long you lasted; NEW GAME back to the send page; the modes as they were after', { engines: true }, async () => {
  const o = await open(PHONE, '', { name: 'Ana-Maria Pop' });
  try {
    const { page, press } = o;
    assert.equal(await page.locator('#btnOnline').innerText(), 'PLAY A FRIEND');
    await press('#btnOnline');
    assert.ok(await page.locator('#menuFriend').isVisible(), 'its page');
    assert.equal(await page.locator('#friendTitle').innerText(), 'Play a friend');
    assert.deepEqual(await visibleText(page, '#menuFriend h3'), ['Send a challenge', 'Play live now'], 'two ways (a relay is known here)');
    assert.equal(await page.locator('#friendName').inputValue(), 'Ana-Maria Pop', 'the name this device remembers');
    await press('#btnSendChallenge');
    assert.ok(await page.locator('#menuBasic').isVisible());
    assert.equal(await page.locator('#basicTitle').innerText(), 'Send a challenge');
    assert.deepEqual(await visibleText(page, '#menuBasic .basicFooter button'), ['Back', 'Customize', 'SEND NOW', 'PLAY IT FIRST']);
    await page.locator('label:has([name="basicLevel"][value="2"])').click(); // (Hard)
    await press('#btnBasicPlay');
    await started(page);
    assert.equal(await page.evaluate(() => endfall.G.diff), 2);
    await loseGame(page);
    assert.equal(await page.locator('#result').innerText(), 'DEFEAT');
    assert.equal(await page.locator('#btnChallenge').innerText(), 'CHALLENGE A FRIEND', 'after a defeat too');
    assert.deepEqual(await page.evaluate(() => ['btnChallenge', 'btnRematch'].map(id => document.getElementById(id).classList.contains('big'))), [false, true], 'an ordinary game: REMATCH the big button, as always');
    const secs = await cardSecs(page);
    assert.equal(secs, await page.evaluate(() => Math.floor(endfall.G.time)), 'the card\'s time: the game\'s, cut to the second');
    await press('#btnChallenge');
    await page.waitForFunction(() => window.shared.length === 1);
    const shared = await page.evaluate(() => window.shared[0]);
    assert.equal(shared.text, `I lasted ${clockOf(secs)} against Hard on Dust Quarter in Ebbfall. Can you do better?`);
    assert.match(shared.url, /\?vs=2\.4\.\d\.l[0-9a-z]+\.[hv]00[hv]12#by=Ana-Maria$/, shared.url);
    // NEW GAME: the send page again, still sending.
    await press('#btnAgain');
    assert.ok(await page.locator('#menuBasic').isVisible());
    assert.equal(await page.locator('#btnBasicPlay').innerText(), 'PLAY IT FIRST');
    await press('#btnBasicBack');
    assert.ok(await page.locator('#menuFriend').isVisible(), 'Back: PLAY A FRIEND');
    await press('#btnFriendBack');
    await press('#btnSolo');
    assert.equal(await page.locator('#basicTitle').innerText(), 'Choose your side', 'SINGLE PLAYER: Simple as it was');
    assert.deepEqual(await visibleText(page, '#menuBasic .basicFooter button'), ['Back', 'Customize', 'Play']);
    await press('#btnCustomize');
    assert.ok(await page.locator('#btnSoloSend').isHidden());
    assert.equal(await page.locator('#btnStart').innerText(), 'Play');
    assert.deepEqual(o.errors, []);
  } finally { await o.ctx.close(); }
});

test('SEND NOW: from Simple and from Customize, a link with no result, copied with a note where there is no share sheet; the name typed on PLAY A FRIEND rides in it, a name that is not a first name does not', async () => {
  const o = await open(DESKTOP, '', { share: 'none' });
  try {
    const { page, press } = o;
    await press('#btnOnline');
    await page.locator('#friendName').fill('José');
    await press('#btnSendChallenge');
    assert.equal(await page.evaluate(() => localStorage.getItem('endfall.name')), 'José', 'the name kept on leaving the page');
    await press('#btnSendNow');
    await page.waitForFunction(() => window.copied.length === 1);
    assert.equal(await page.locator('#menuNote').innerText(), 'Link copied');
    assert.ok(await page.locator('#menuNote').isVisible());
    const link = await page.evaluate(() => window.copied[0]);
    assert.match(link, /\?vs=2\.4\.\d\.n\.v00h10#by=Jos%C3%A9$/, `a duel on Dust Quarter, Easy, not played: ${link}`);
    assert.ok(await page.locator('#menuBasic').isVisible(), 'the page stays: send another, or play it');
    // Customize: three players, sent as they are.
    await press('#btnCustomize');
    assert.equal(await page.locator('#menuSolo h2').innerText(), 'SEND A CHALLENGE');
    await page.locator('#soloBoard [data-k="add"]').click();
    await press('#btnSoloSend');
    await page.waitForFunction(() => window.copied.length === 2);
    assert.match(await page.evaluate(() => window.copied[1]), /\?vs=2\.4\.[0-9a-z]{1,2}\.n\.v00h10h20#by=Jos%C3%A9$/);
    // A name that is not a first name (digits): the link goes without one.
    await press('#btnSoloBack'); await press('#btnBasicBack');
    await page.locator('#friendName').fill('R2D2');
    await press('#btnSendChallenge'); await press('#btnSendNow');
    await page.waitForFunction(() => window.copied.length === 3);
    assert.doesNotMatch(await page.evaluate(() => window.copied[2]), /#/);
    assert.deepEqual(o.errors, []);
  } finally { await o.ctx.close(); }
});

test('the share line: whose name a challenge carries, and "Without my name" (remembered on the device: SEND NOW, PLAY IT FIRST\'s CHALLENGE A FRIEND, a reload); no first name, no line; counted as ever', async () => {
  const o = await open(DESKTOP, '', { name: 'José Luis', share: 'none', counts: true });
  try {
    const { page, press } = o;
    const line = (id) => page.evaluate((id) => { const el = document.getElementById(id); return el.hidden || !el.offsetParent ? null : [el.querySelector('.shareAsSaid').textContent, el.querySelector('label').textContent.replace(el.querySelector('.shareAsSaid').textContent, ''), el.querySelector('input').checked]; }, id);
    await press('#btnOnline'); await press('#btnSendChallenge');
    assert.deepEqual(await line('basicShareAs'), ['Shared as José', 'Without my name', false], 'the name the link carries, by SEND NOW');
    // Without my name: one tap; the link goes with no name at all.
    await press('#basicShareAs label');
    assert.deepEqual(await line('basicShareAs'), ['Shared with no name', 'Without my name', true]);
    assert.equal(await page.locator('#basicShareAs input').getAttribute('aria-label'), 'Without my name');
    assert.equal(await page.evaluate(() => localStorage.getItem('endfall.shareAnon')), '1', 'remembered on this device');
    await press('#btnSendNow');
    await page.waitForFunction(() => window.copied.length === 1);
    assert.doesNotMatch(await page.evaluate(() => window.copied[0]), /#|by=|Jos/, 'no name in the link');
    // Customize says the same; turned off there, the name rides again (and Simple's line agrees).
    await press('#btnCustomize');
    assert.deepEqual(await line('soloShareAs'), ['Shared with no name', 'Without my name', true]);
    await press('#soloShareAs label');
    await press('#btnSoloSend');
    await page.waitForFunction(() => window.copied.length === 2);
    assert.match(await page.evaluate(() => window.copied[1]), /#by=Jos%C3%A9$/);
    await press('#btnSoloBack');
    assert.deepEqual(await line('basicShareAs'), ['Shared as José', 'Without my name', false]);
    // On again, then PLAY IT FIRST: the end card's line says so, and CHALLENGE A FRIEND sends no name.
    await press('#basicShareAs label');
    await press('#btnBasicPlay');
    await started(page);
    await winGame(page);
    assert.deepEqual(await line('endShareAs'), ['Shared with no name', 'Without my name', true], 'the end card, by CHALLENGE A FRIEND');
    await press('#btnChallenge');
    await page.waitForFunction(() => window.copied.length === 3);
    assert.match(await page.evaluate(() => window.copied[2]), /\?vs=2\.[0-9a-z.]+[0-9a-z]$/, 'a result, and no name');
    // Remembered across a reload.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    await press('#btnOnline'); await press('#btnSendChallenge');
    assert.deepEqual(await line('basicShareAs'), ['Shared with no name', 'Without my name', true]);
    // Counted as ever: the send, never the switch or a name.
    for (let i = 0; i < 50 && o.beacons.filter(b => b.event === 'challenge_shared').length < 3; i++) await page.waitForTimeout(100);
    assert.deepEqual(o.beacons.filter(b => b.event === 'challenge_shared').map(b => b.via), ['now', 'now', 'game']);
    for (const b of o.beacons) assert.doesNotMatch(JSON.stringify(b), /anon|shareAs|Jos|by=/i, `${b.event}: nothing of the name or the switch`);
    assert.deepEqual(o.errors, []);
  } finally { await o.ctx.close(); }
  // No first name remembered (none, or not one): no line, on Simple, Customize or the end card.
  for (const name of ['', 'R2D2']) {
    const n = await open(DESKTOP, '', { name, share: 'none' });
    try {
      await n.press('#btnOnline'); await n.press('#btnSendChallenge');
      assert.ok(await n.page.locator('#basicShareAs').isHidden(), `${name || 'no name'}: no line on Simple`);
      await n.press('#btnCustomize');
      assert.ok(await n.page.locator('#soloShareAs').isHidden(), `${name || 'no name'}: none on Customize`);
      await n.press('#btnStart');
      await started(n.page);
      await winGame(n.page);
      assert.ok(await n.page.locator('#btnChallenge').isVisible());
      assert.ok(await n.page.locator('#endShareAs').isHidden(), `${name || 'no name'}: none on the end card`);
      assert.deepEqual(n.errors, []);
    } finally { await n.ctx.close(); }
  }
});

test('a challenge link: its screen (the name from the link), ACCEPT THE CHALLENGE, a win, the comparison card, CHALLENGE THEM BACK with your own result and name; counted, never a link, code or name', async () => {
  const code = encode({ map: 5, side: 1, result: 'won', secs: 872, spots: [{ race: 'humans', team: 0 }, { race: 'vael', team: 1, diff: 1 }] });
  const o = await open(PHONE, `?vs=${code}#by=%C8%98tefan`, { name: 'Bo', counts: true });
  try {
    const { page, press } = o;
    assert.ok(await page.locator('#menuChallenge').isVisible());
    assert.equal(await page.locator('#chTitle').innerText(), 'Ștefan challenges you…');
    assert.deepEqual(await page.locator('#chResult, #chMap, #chYou, #chAgainst').allInnerTexts(), ['Ștefan won in 14:32', 'Gold Crown', 'Kingdom', 'Medium · Expedition']);
    assert.deepEqual(await visibleText(page, '#menuChallenge .basicFooter button'), ['Back', 'PLAY THEM LIVE', 'ACCEPT THE CHALLENGE']);
    await press('#btnChAccept');
    await started(page);
    assert.deepEqual(await page.evaluate(() => [endfall.G.factions.slice(), endfall.G.diff, endfall.engine.MW]), [['humans', 'vael'], 1, 96], 'the same map, sides and level');
    await page.evaluate(() => endfall.skip(30));
    await winGame(page);
    // One time on the whole card and in the link it sends: the line under VICTORY's, the comparison's, the link's.
    const secs = await cardSecs(page);
    assert.equal(secs, await page.evaluate(() => Math.floor(endfall.G.time)), 'the game\'s time, cut to the second');
    assert.equal(await page.locator('#endVs').innerText(), `You won in ${clockOf(secs)}; Ștefan took 14:32`);
    const big = () => page.evaluate(() => ['btnChallenge', 'btnRematch'].map(id => document.getElementById(id).classList.contains('big')));
    assert.deepEqual(await big(), [true, false], 'after a challenge: CHALLENGE THEM BACK the big button, REMATCH beside it');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btnChallenge', 'and the focus on it');
    assert.equal(await page.locator('#btnChallenge').innerText(), 'CHALLENGE THEM BACK');
    await press('#btnChallenge');
    await page.waitForFunction(() => window.shared.length === 1);
    const back = await page.evaluate(() => window.shared[0]);
    assert.equal(back.text, `I won against Medium on Gold Crown in ${clockOf(secs)} in Ebbfall. Can you beat that?`);
    assert.match(back.url, new RegExp(`\\?vs=2\\.5\\.1\\.w${secs.toString(36)}\\.h00v11#by=Bo$`), 'the same game, your result and your name');
    // NEW GAME: the challenge screen again (ACCEPT for another go, or play them live).
    await press('#btnAgain');
    assert.ok(await page.locator('#menuChallenge').isVisible());
    for (let i = 0; i < 50 && o.beacons.length < 4; i++) await page.waitForTimeout(100);
    const kinds = o.beacons.map(b => b.event);
    assert.deepEqual(kinds, ['challenge_opened', 'start', 'end', 'challenge_back'], JSON.stringify(o.beacons));
    assert.deepEqual([o.beacons[1].mode, o.beacons[2].mode, o.beacons[2].result], ['challenge', 'challenge', 'won'], 'accepted: a start of mode challenge; its end says so too');
    for (const b of o.beacons) assert.doesNotMatch(JSON.stringify(b), /tefan|Bo\b|vs=|2\.5\.1|by=/, `${b.event}: no name, link or code`);
    assert.deepEqual(o.errors, []);
  } finally { await o.ctx.close(); }
});

test('PLAY THEM LIVE: the name asked once, then a room on the challenge\'s map (nothing else of the link) and SHARE LINK\'s "I\'m here, join me"; with a name remembered, a room at once; counted', async () => {
  const code = encode({ map: 6, side: 3, result: 'none', spots: [{ race: 'vael', team: 0 }, { race: 'humans', team: 1, diff: 2 }] });
  const o = await open(PHONE, `?vs=${code}&${relayQ()}`, { counts: true });
  try {
    const { page, press } = o;
    await press('#btnChLive');
    assert.ok(await page.locator('#onlineJoin').isVisible(), 'no name yet: the join page asks for one');
    assert.equal(await page.locator('#onlineStatus').innerText(), 'Type your name, then Create room');
    await page.locator('#onlineName').fill('Ana');
    await press('#btnNewRoom');
    await page.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const room = (await page.locator('#roomShow').innerText()).replace('-', '');
    await page.waitForFunction(() => document.getElementById('btnShare').classList.contains('big'));
    for (let i = 0; i < 50 && relay.rooms.get(room)?.map !== 6; i++) await page.waitForTimeout(100);
    assert.equal(relay.rooms.get(room).map, 6, 'the room on the challenge\'s map (Long Steppe), through the relay\'s own checks');
    await press('#btnShare');
    await page.waitForFunction(() => window.shared.length === 1);
    assert.deepEqual(await page.evaluate(() => window.shared[0]), { title: 'Ebbfall', text: "I'm here, join me", url: `${baseUrl()}?room=${room}&${relayQ()}` });
    // BACK: the challenge screen it came from.
    await press('#btnOnlineBack');
    assert.ok(await page.locator('#menuChallenge').isVisible(), 'Back: the challenge screen');
    // A name remembered now: PLAY THEM LIVE opens a room at once.
    await press('#btnChLive');
    await page.waitForFunction((old) => { const c = document.getElementById('roomShow').textContent; return /^[A-Z]{3}-[A-Z]{3}$/.test(c) && c.replace('-', '') !== old; }, room);
    for (let i = 0; i < 50 && o.beacons.length < 3; i++) await page.waitForTimeout(100);
    assert.deepEqual(o.beacons.map(b => b.event), ['challenge_opened', 'challenge_live', 'challenge_live']);
    for (const b of o.beacons) assert.doesNotMatch(JSON.stringify(b), /Ana|room|[A-Z]{6}/, `${b.event}: no name or room`);
    assert.deepEqual(o.errors, []);
  } finally { await o.ctx.close(); }
});

test('the lobby: a note when a friend takes a seat; SHARE LINK copies when the share sheet fails, says nothing when it is closed', { engines: true }, async () => {
  const host = await open(DESKTOP, `?${relayQ()}`, { name: 'Ann' });
  let friend;
  try {
    const { page, press } = host;
    await press('#btnOnline'); await press('#btnLive'); await press('#btnNewRoom');
    await page.waitForFunction(() => /^[A-Z]{3}-[A-Z]{3}$/.test(document.getElementById('roomShow').textContent));
    const room = (await page.locator('#roomShow').innerText()).replace('-', '');
    await page.waitForTimeout(400);
    assert.ok(await page.locator('#menuNote').isHidden(), 'no note for the room as it opened');
    // SHARE LINK: the room's line; a sheet that fails copies, one closed does nothing.
    await press('#btnShare');
    await page.waitForFunction(() => window.shared.length === 1);
    assert.equal(await page.evaluate(() => window.shared[0].text), 'Join me for a game of Ebbfall');
    await page.evaluate(() => { navigator.share = async () => { throw new DOMException('cancelled', 'AbortError'); }; });
    await press('#btnShare'); await page.waitForTimeout(300);
    assert.deepEqual([await page.evaluate(() => window.copied.length), await page.locator('#menuNote').isHidden()], [0, true], 'closed: nothing');
    await page.evaluate(() => { navigator.share = async () => { throw new DOMException('refused', 'NotAllowedError'); }; });
    await press('#btnShare');
    await page.waitForFunction(() => window.copied.length === 1);
    assert.equal(await page.evaluate(() => window.copied[0]), `${baseUrl()}?room=${room}&${relayQ()}`);
    assert.equal(await page.locator('#menuNote').innerText(), 'Link copied');
    await page.waitForFunction(() => document.getElementById('menuNote').hidden, null, { timeout: 5000 });
    // The friend opens the link and takes the seat: the host hears it.
    friend = await open(PHONE, `?room=${room}&${relayQ()}`, { name: 'Bo' });
    await page.waitForFunction(() => !document.getElementById('menuNote').hidden, null, { timeout: 15000 });
    assert.equal(await page.locator('#menuNote').innerText(), 'Bo joined the room');
    await friend.page.waitForFunction(() => endfall.online.seat === 1);
    assert.ok(await friend.page.locator('#menuNote').isHidden(), 'the friend: no note for those already there');
    assert.deepEqual([host.errors, friend.errors], [[], []]);
  } finally { await friend?.ctx.close(); await host.ctx.close(); }
});

test('the friend pages fit short landscape phones and an upright one, a name remembered or none: nothing scrolls, every button (and the share line) whole and a finger high', async () => {
  const code = encode({ map: 4, side: 0, result: 'won', secs: 872, spots: [{ race: 'vael', team: 0 }, { race: 'humans', team: 1, diff: 2 }] });
  const pages = () => [[`?${relayQ()}`, '#btnOnline', '#menuFriend'], [null, '#btnSendChallenge', '#menuBasic'], [null, '#btnCustomize', '#menuSolo'], [`?vs=${code}&${relayQ()}#by=Ana-Maria`, null, '#menuChallenge']];
  for (const [w, h, name = 'Ana-Maria Pop'] of [[568, 320], [844, 340], [667, 375], [844, 390], [390, 844], [360, 740], [568, 320, ''], [390, 844, '']]) {
    let o = null;
    for (const [query, tap, at] of pages()) {
      if (query) { await o?.ctx.close(); o = await open({ ...PHONE, viewport: { width: w, height: h } }, query, { name }); }
      if (tap) await o.press(tap);
      await o.page.locator(at).waitFor();
      const r = await o.page.evaluate((at) => {
        const card = document.querySelector('#start .card.menu');
        const bs = [...document.querySelectorAll(`${at} button, ${at} .shareAs label`)].filter(b => b.offsetParent && !b.closest('.board, dialog')).map(b => { const r = b.getBoundingClientRect(); return { id: b.id || b.textContent, x: r.x, y: r.y, r: r.right, b: r.bottom, h: r.height }; });
        return { scroll: card.scrollHeight - card.clientHeight, wide: card.scrollWidth - card.clientWidth, bs, vw: innerWidth, vh: innerHeight };
      }, at);
      const what = `${w}x${h} ${at}${name ? '' : ', no name'}`;
      if (at === '#menuBasic' || at === '#menuSolo') assert.equal(r.bs.some(b => b.id.startsWith('Shared as Ana-Maria')), !!name, `${what}: the share line shown with a name only`);
      assert.ok(r.scroll <= 1 && r.wide <= 1, `${what}: nothing scrolls: ${JSON.stringify(r)}`);
      for (const b of r.bs) {
        assert.ok(b.x >= 0 && b.y >= 0 && b.r <= r.vw + 0.5 && b.b <= r.vh + 0.5, `${what}: ${b.id} whole on screen: ${JSON.stringify(b)}`);
        assert.ok(b.h >= 44, `${what}: ${b.id} a finger high: ${b.h}`);
      }
      assert.deepEqual(o.errors, [], what);
    }
    await o.ctx.close();
  }
});
