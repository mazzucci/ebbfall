// CHALLENGE A FRIEND after a game against the computer and the challenge link it shares (src/client/share.js,
// challenge.js, friend.js): the end card offers it after a win or a loss against the computer only (not the tutorial)
// and fits on small screens with it; on a desktop with no share sheet it copies the link (a "Link copied" note), with
// one it shares the link with a line made from the setup and the result, and a cancelled sheet says nothing; the link
// opens its challenge screen (the sender's first name from its fragment), the address cleaned, nothing saved, and
// ACCEPT THE CHALLENGE plays the same game; a version 1 link still opens; a link that is not a good one opens the plain
// menu.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBoard, test, start, stop, newGame, winGame, board, browserContext, baseUrl, DESKTOP, benign } from './harness.mjs';
import { encode, clock } from '../../src/client/challenge.js';
import { MAPS } from '../../src/client/maps.js';

before(start);
after(stop);

/** A page of the game at `query`, once it has loaded; its errors collected. */
async function open(query = '', device = DESKTOP, { init = null, permissions = [] } = {}) {
  const ctx = await browserContext(device);
  if (permissions.length) await ctx.grantPermissions(permissions, { origin: new URL(baseUrl()).origin });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => benign(e.message) || errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(baseUrl() + query, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
  return { ctx, page, errors };
}
/** The game as it starts: each seat's race and team, the map's size, every Core where it stands. */
const startOf = (page) => page.evaluate(() => ({ races: endfall.G.factions.slice(), teams: endfall.G.teams.slice(), w: endfall.map.w,
  cores: endfall.G.bldgs.filter(b => b.d.hq).map(b => [b.team, b.x, b.y]).sort((p, q) => p[0] - q[0]) }));
/** Every visible button of the end card not wholly on screen (scrolled into view: a card taller than the screen
 *  scrolls). */
async function offScreen(page) {
  const out = [], all = page.locator('#end button:visible');
  for (let i = 0; i < await all.count(); i++) {
    const el = all.nth(i); await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox(), v = page.viewportSize();
    if (!b || b.x < -0.5 || b.y < -0.5 || b.x + b.width > v.width + 0.5 || b.y + b.height > v.height + 0.5) out.push(`${await el.textContent()} ${JSON.stringify(b)}`);
  }
  return out;
}
/** The game's time as the end card's own line says it ("… after 4:23."), in seconds: what a challenge link must carry. */
const cardSecs = async (page) => (await page.locator('#endSub').textContent()).match(/ after ((?:\d+:)?\d+:\d\d)\.$/)[1].split(':').reduce((t, n) => t * 60 + +n, 0);
const clockOf = (secs) => clock(secs);

test('a Gray Warrens /vs/ link (version 1) opens its challenge, and ACCEPT starts the original map', async () => {
  const { ctx, page, errors } = await open('vs/1.a.5.ky.h00v12');
  try {
    await page.locator('#menuChallenge').waitFor();
    assert.equal(await page.locator('#chMap').innerText(), 'Gray Warrens');
    assert.equal(await page.locator('#chResult').innerText(), 'They won in 12:34', 'a version 1 link: a win in its time');
    await page.locator('#btnChAccept').click();
    await page.waitForFunction(() => endfall.G.units.length > 0);
    assert.deepEqual(await page.evaluate(() => [endfall.G.seed, endfall.G.mapKind, endfall.engine.MW]), [2, 4, 128]);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('CHALLENGE A FRIEND after a victory: the link copied, or shared with its line; it opens its challenge screen, and ACCEPT plays the same game', { chromium: 'the clipboard, by permission' }, async () => {
  // No share sheet here (a desktop's): CHALLENGE A FRIEND copies. A name remembered: its first word rides in the link.
  const a = await open('', DESKTOP, { init: () => { delete Navigator.prototype.share; localStorage.setItem('endfall.name', 'Ștefan M'); }, permissions: ['clipboard-read', 'clipboard-write'] });
  const b2 = await browserContext(DESKTOP);
  try {
    const { page } = a, sb = board(page);
    await openBoard(page);
    // You against two AIs (a Hard Expedition, a Medium Kingdom), on a random 96x96 map: a seed and a character of its own.
    await sb.add(); await sb.race(1, 'vael'); await sb.diff(1, 2); await sb.diff(2, 1);
    const random96 = MAPS.find(m => m.random && m.size === 96).id;
    await page.selectOption('#mapSel', String(random96));
    await page.locator('#btnStart').click();
    await page.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
    const first = await startOf(page);
    await winGame(page);
    assert.equal(await page.locator('#result').textContent(), 'VICTORY');
    assert.ok(await page.locator('#btnChallenge').isVisible(), 'CHALLENGE A FRIEND after a victory');
    assert.equal(await page.locator('#btnChallenge').textContent(), 'CHALLENGE A FRIEND');
    assert.ok(await page.locator('#endVs').isHidden(), 'no comparison: not a challenge\'s game');
    const secs = await cardSecs(page); // (the card's own time: the link must say the same)
    // The end card fits with it, whatever the screen.
    for (const size of [[667, 375], [844, 390], [412, 915], [568, 320]]) {
      await page.setViewportSize({ width: size[0], height: size[1] });
      assert.deepEqual(await offScreen(page), [], `the end card's buttons on ${size.join('x')}`);
    }
    await page.setViewportSize(DESKTOP.viewport);
    // Copied: a note says so.
    await page.locator('#btnChallenge').click();
    await page.waitForFunction(() => document.getElementById('menuNote').textContent === 'Link copied' && !document.getElementById('menuNote').hidden, null, { timeout: 5000 });
    const url = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(url, new RegExp(`^${baseUrl().replace(/[.?]/g, '\\$&')}\\?vs=2\\.[0-9a-z.]+[0-9a-z]#by=%C8%98tefan$`), url);
    // A share sheet (a phone's): the link and a line made from the setup and the result.
    await page.evaluate(() => { window.shared = []; navigator.share = async (d) => { window.shared.push(d); }; });
    await page.locator('#btnChallenge').click();
    await page.waitForFunction(() => window.shared.length === 1);
    const shared = await page.evaluate(() => window.shared[0]);
    assert.equal(shared.url, url);
    assert.equal(shared.title, 'Ebbfall');
    assert.match(shared.text, new RegExp(`^I won against 2 AIs up to Hard on [A-Z][a-z]+ [A-Z][a-z]+ in ${clockOf(secs)} in Ebbfall\\. Can you beat that\\?$`), shared.text);
    assert.doesNotMatch(shared.text, /Ștefan/, 'the name in the link, not the line');
    // The sheet closed without sharing: nothing said, nothing copied.
    await page.evaluate(() => navigator.clipboard.writeText('before'));
    await page.evaluate(() => { document.getElementById('menuNote').hidden = true; navigator.share = async () => { throw new DOMException('cancelled', 'AbortError'); }; });
    await page.locator('#btnChallenge').click();
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#menuNote').isHidden(), 'cancelled: no note');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'before');
    // A sheet that failed (refused, nothing to share with): copied instead.
    await page.evaluate(() => { navigator.share = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
    await page.locator('#btnChallenge').click();
    await page.waitForFunction(() => document.getElementById('menuNote').textContent === 'Link copied' && !document.getElementById('menuNote').hidden, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
    assert.deepEqual(a.errors, []);

    // The link, on another device (nothing saved there): the challenge screen, the address clean.
    const page2 = await b2.newPage(), errors2 = [];
    page2.on('pageerror', e => benign(e.message) || errors2.push(e.message));
    await page2.goto(url, { waitUntil: 'networkidle' });
    await page2.waitForFunction(() => !!window.endfall, null, { timeout: 60000 });
    assert.ok(await page2.locator('#menuChallenge').isVisible(), 'the challenge screen');
    assert.equal(await page2.locator('#chTitle').innerText(), 'Ștefan challenges you…');
    assert.equal(await page2.locator('#chResult').innerText(), `Ștefan won in ${clockOf(secs)}`);
    assert.equal(await page2.locator('#chAgainst').innerText(), '2 AIs up to Hard · Expedition and Kingdom');
    assert.deepEqual(await page2.evaluate(() => [location.search, location.hash]), ['', ''], 'the address cleaned');
    const own = [null, null];
    assert.deepEqual(await page2.evaluate(() => [localStorage.getItem('endfall.seats'), localStorage.getItem('endfall.map')]), own, 'nothing of the challenge saved');
    // ACCEPT: the same game (the same map, races, sides and starts).
    await page2.locator('#btnChAccept').click();
    await page2.waitForFunction(() => endfall.G.units.length > 0 && document.getElementById('start').hidden);
    assert.deepEqual(await startOf(page2), first, 'the same start');
    assert.deepEqual(await page2.evaluate(() => [localStorage.getItem('endfall.seats'), localStorage.getItem('endfall.map')]), own, 'a challenge played is not saved over the player\'s own setup');
    assert.deepEqual(errors2, []);
  } finally { await a.ctx.close(); await b2.close(); }
});

test('a challenge link opens its screen; Back leaves it for the first page; a bad link opens the plain menu', { engines: true }, async () => {
  const code = encode({ map: MAPS.find(m => m.name === 'Dust Quarter').id, side: 2, result: 'lost', secs: 754, spots: [{ race: 'vael', team: 0 }, null, { race: 'humans', team: 1, diff: 2 }, { race: 'vael', team: 1, diff: 1 }] });
  const g = await open(`?vs=${code}&seed=7#by=R2D2`);
  try {
    const { page } = g;
    assert.ok(await page.locator('#menuChallenge').isVisible());
    assert.equal(await page.locator('#chTitle').innerText(), 'A friend challenges you…', 'not a first name: none');
    assert.deepEqual(await page.locator('#chResult, #chMap, #chYou, #chAgainst').allInnerTexts(), ['They lasted 12:34', 'Dust Quarter', 'Expedition', '2 AIs up to Hard · Kingdom and Expedition']);
    assert.equal(await page.evaluate(() => location.search), '?seed=7', 'only the challenge leaves the address');
    await page.locator('#btnChBack').click();
    assert.ok(await page.locator('#menuHome').isVisible(), 'Back: the first page');
    await openBoard(page);
    assert.deepEqual(await board(page).spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', ''], 'the plain board: the challenge is gone');
    assert.deepEqual(await page.evaluate(() => [localStorage.getItem('endfall.seats'), localStorage.getItem('endfall.map')]), [null, null]);
    assert.deepEqual(g.errors, []);
  } finally { await g.ctx.close(); }
  for (const bad of ['3.4.2.n.v00xh01v11', `${code}x`, `${code}.`, '%3Cscript%3Ealert(1)%3C%2Fscript%3E', '1.0.0.ky.h00v03', '2.4.0.n.h00v02']) {
    const b = await open(`?vs=${bad}#by=Ana`);
    try {
      assert.ok(await b.page.locator('#menuHome').isVisible(), `${bad}: the first page`);
      assert.deepEqual(await b.page.evaluate(() => [location.search, location.hash]), ['', ''], `${bad}: the address cleaned`);
      await openBoard(b.page);
      assert.deepEqual(await board(b.page).spots(), ['YOU', 'COMPUTER 1', '+', '', '', '', '', ''], `${bad}: the plain board`);
      assert.deepEqual(b.errors, []);
    } finally { await b.ctx.close(); }
  }
});

test('no CHALLENGE A FRIEND after the tutorial', async () => {
  const d = await newGame(DESKTOP, 0, 4242, { tutorial: true });
  try {
    await winGame(d.page);
    assert.equal(await d.page.locator('#result').textContent(), 'VICTORY');
    assert.ok(await d.page.locator('#btnChallenge').isHidden(), 'a guided game is not a challenge');
  } finally { await d.close(); }
});
