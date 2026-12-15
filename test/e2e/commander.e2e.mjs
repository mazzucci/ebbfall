// The commander through the real UI (src/client/commander/), on a landscape phone and a desktop: turned on in OPTIONS,
// the sign-in sheet with its required box (Google's script stood in for), the Lieutenant hidden meanwhile; an order
// typed in the box, Claude's acknowledgment, the plan changing (read through the debug handle) and the units acting,
// the drawn cursor at work; a unit selected takes control ("You drive"), the chip hands it back; sign out and delete my
// data in OPTIONS; and the toggle explaining that the commander is not available yet. The relay is a stub in this file
// (its HTTP calls and its socket routed in the page, the socket answered by the shared mock model, commander/mock.js)
// until the relay's Node server (tools/commander-server.mjs --fake-google) lands. Screenshots of each size go to
// target/commander-shots/.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, newGame, browserContext, baseUrl, DESKTOP, PHONE } from './harness.mjs';
import { mockTransport } from '../../src/client/commander/mock.js';

before(start);
after(stop);
const shots = new URL('../../target/commander-shots/', import.meta.url);
/** Wait until `fn()` (here, in Node: the stub relay's state) holds, `what` in the failure. */
async function eventually(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (fn()) return;
  assert.fail(`timed out: ${what}`);
}

/** Google Identity Services, stood in for: its button calls back with a credential the stub relay takes. */
const FAKE_GIS = `window.google = { accounts: { id: {
  initialize(o) { this.o = o; },
  renderButton(el) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ib'; b.id = 'fakeGoogle';
    b.textContent = 'Sign in with Google';
    b.addEventListener('click', () => this.o.callback({ credential: 'fake-google-credential', select_by: 'btn' }));
    el.appendChild(b);
  },
} } };`;

/**
 * The relay, stubbed for one page: /api/commander/* as the protocol has it (config, me, signin, terms, updates,
 * signout, delete) and its socket answered by the mock model. `relay.calls` lists what reached it, `relay.frames` the
 * client's socket frames.
 */
async function stubRelay(page, { enabled = true, signedIn = false } = {}) {
  const relay = { enabled, signedIn, updates: false, deleted: false, calls: [], frames: [], terms: 3 };
  const player = () => ({ name: 'Test Player', email: 'test@example.com', updates: relay.updates, termsVersion: relay.terms, termsCurrent: true, today: { games: 0, limit: 5 } });
  await page.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_GIS }));
  await page.route(/\/api\/commander\/(config|me|signin|terms|updates|signout|delete)$/, async (r) => {
    const req = r.request(), path = new URL(req.url()).pathname.split('/').pop(), body = req.postDataJSON?.() ?? null;
    relay.calls.push(`${req.method()} ${path}${body ? ' ' + JSON.stringify(body) : ''}`);
    const json = (status, data) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === 'config') return json(200, { clientId: relay.enabled ? 'test-client.apps.googleusercontent.com' : '', termsVersion: relay.terms, termsUrl: '/docs/terms/commander/', mock: true, enabled: relay.enabled });
    if (path === 'me') return relay.signedIn ? json(200, { player: player() }) : json(401, { error: 'auth' });
    if (path === 'signin') {
      if (body?.adult !== true || body?.terms !== relay.terms) return json(400, { error: 'terms' });
      if (body.credential !== 'fake-google-credential') return json(401, { error: 'auth' });
      relay.signedIn = true; relay.updates = body.updates === true;
      return json(200, { player: player() });
    }
    if (!relay.signedIn) return json(401, { error: 'auth' });
    if (path === 'updates') { relay.updates = body.updates === true; return json(200, { player: player() }); }
    if (path === 'terms') return json(200, { player: player() });
    if (path === 'signout') { relay.signedIn = false; return json(200, {}); }
    if (path === 'delete') { relay.signedIn = false; relay.deleted = true; return json(200, {}); }
    return json(404, {});
  });
  await page.routeWebSocket(/\/api\/commander\/ws$/, (ws) => {
    const model = mockTransport({ gap: 40 });
    model.listen((m) => { if (m.t !== 'open') ws.send(JSON.stringify(m)); });
    ws.onMessage((text) => { const m = JSON.parse(String(text)); relay.frames.push(m); model.send(m); });
    ws.onClose(() => model.close());
  });
  return relay;
}

for (const [size, device, race, unit, prod] of [
  ['phone', PHONE, 'vael', 'sellswords', 'recruiting post'],
  ['desktop', DESKTOP, 'humans', 'archers', 'barracks'],
]) {
  const capture = async (page, name) => {
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: fileURLToPath(new URL(`${size}-${name}.png`, shots)) });
  };

  test(`Commander on ${size}: on in OPTIONS through the sign-in's required box, the Lieutenant hidden, then sign out and delete my data`, async () => {
    const d = await newGame(device, 0, 17, { ai: false, race, nativeView: true, init: () => { Element.prototype.requestFullscreen = async function () {}; localStorage.setItem('endfall.lieutenant', 'on'); } });
    const page = d.page, press = (loc) => (d.touch ? loc.tap() : loc.click());
    const relay = await stubRelay(page);
    const chip = (k) => page.locator(`[data-k="${k}"]`);
    const options = async () => { await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions')); };
    const back = async () => { await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume')); };
    try {
      assert.ok(await page.locator('#btnLieutenant').isVisible(), 'the Lieutenant, on in OPTIONS');
      assert.equal(await page.locator('#cmdBar').isVisible(), false, 'the commander: off by default');
      await options();
      const row = page.locator('[data-setting="commander"]');
      await row.getByText('Needs a Google sign-in').waitFor();
      assert.deepEqual(relay.calls, [], 'nothing asked before it is turned on');
      await press(chip('commander:on'));
      // the sheet, in the card: Google's button locked until the required box is ticked; updates unticked
      await page.locator('#cmdSignin').waitFor();
      assert.equal(await page.locator('#optionsList').isVisible(), false);
      await page.locator('#fakeGoogle').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#cmdUpdates').isChecked(), false, 'updates: unticked');
      assert.equal(await page.locator('#cmdAdult').isChecked(), false);
      assert.equal(await page.locator('#cmdGoogle').getAttribute('aria-disabled'), 'true');
      await capture(page, 'signin');
      // a press on the locked button says what is missing, and sends nothing
      const g = await page.locator('#cmdGoogle').boundingBox();
      if (d.touch) await d.tapAt(g.x + 20, g.y + g.height / 2); else await page.mouse.click(g.x + 20, g.y + g.height / 2);
      await page.locator('#cmdSigninError').getByText('18 or older').waitFor();
      assert.equal(relay.calls.some(c => c.startsWith('POST signin')), false);
      await press(page.locator('#cmdAdult'));
      assert.equal(await page.locator('#cmdGoogle').getAttribute('aria-disabled'), 'false');
      await press(page.locator('#fakeGoogle'));
      await row.getByText('Signed in as Test Player').waitFor();
      assert.ok(relay.calls.includes('POST signin {"credential":"fake-google-credential","adult":true,"terms":3,"updates":false}'), relay.calls.join('\n'));
      assert.equal(await chip('commander:on').getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#cmdSignin').isVisible(), false);
      assert.match(await page.locator('[data-setting="lieutenant"]').innerText(), /Hidden while the commander is on/);
      await capture(page, 'options-on');
      await back();
      await page.locator('#cmdChip').waitFor();
      assert.equal(await page.locator('#btnLieutenant').isVisible(), false, 'the Lieutenant hidden while the commander is on');
      await page.waitForFunction(() => endfall.commander().ready);
      assert.equal(relay.frames[0].t, 'hello');
      assert.equal(relay.frames[0].people, race === 'vael' ? 'expedition' : 'kingdom');
      assert.match(relay.frames[0].game, /^[0-9a-f]{16}$/);
      // off again: the bar goes, the Lieutenant comes back
      await options();
      await press(chip('commander:off'));
      await back();
      await page.locator('#cmdBar').waitFor({ state: 'hidden' });
      assert.ok(await page.locator('#btnLieutenant').isVisible());
      assert.equal(await d.eval(() => endfall.engine.planStatus().on), false, 'the plan off in the sim');
      // the account: the updates choice, delete my data asked twice (KEEP), sign out
      await options();
      await press(chip('commanderUpdates:on'));
      await page.waitForFunction(() => document.querySelector('[data-k="commanderUpdates:on"]')?.getAttribute('aria-checked') === 'true');
      assert.ok(relay.calls.includes('POST updates {"updates":true}'));
      await capture(page, 'account');
      await press(page.locator('#btnCmdDelete'));
      await row.getByText(/for good/).waitFor();
      await press(page.locator('#btnCmdDeleteNo'));
      assert.equal(relay.deleted, false);
      await press(page.locator('#btnCmdSignOut'));
      await row.getByText('Signed out.').waitFor();
      assert.equal(relay.signedIn, false);
      assert.equal(await page.locator('#btnCmdDelete').count(), 0, 'signed out: no account controls');
      // on again: signed in again through the sheet, then the data deleted for good
      await press(chip('commander:on'));
      await page.locator('#fakeGoogle').waitFor({ state: 'attached' });
      await press(page.locator('#cmdAdult'));
      await press(page.locator('#fakeGoogle'));
      await row.getByText('Signed in as Test Player').waitFor();
      await press(page.locator('#btnCmdDelete'));
      await row.getByText(/for good/).waitFor();
      await press(page.locator('#btnCmdDeleteYes'));
      await row.getByText('Your commander data is deleted.').waitFor();
      assert.ok(relay.deleted && relay.calls.includes('POST delete {}'));
      assert.equal(await chip('commander:off').getAttribute('aria-checked'), 'true', 'off once deleted');
      assert.equal(await page.locator('#btnCmdDelete').count(), 0);
      await back();
      // (the browser logs the relay's 401 for /me before anyone signed in: the protocol's answer, not a fault)
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally {
      await d.close();
    }
  });

  test(`Commander on ${size}: a typed order acknowledged and acted on, the cursor at work, a selected unit takes control and the chip hands it back`, async () => {
    // (a device that signed in before: OPTIONS asks who it is)
    const debug = size === 'desktop'; // (the queue's panel on the desktop; the phone's shots show the game alone)
    const d = await newGame(device, 0, 17, { ai: false, race, nativeView: true, query: debug ? '&commander=debug' : '', init: () => { Element.prototype.requestFullscreen = async function () {}; localStorage.setItem('endfall.commanderAccount', '1'); } });
    const page = d.page, press = (loc) => (d.touch ? loc.tap() : loc.click());
    const relay = await stubRelay(page, { signedIn: true });
    const turns = () => relay.frames.filter(m => m.t === 'turn');
    try {
      await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
      await page.locator('[data-setting="commander"]').getByText('Signed in as Test Player').waitFor();
      await press(page.locator('[data-k="commander:on"]'));
      await page.waitForFunction(() => document.querySelector('[data-k="commander:on"]')?.getAttribute('aria-checked') === 'true');
      await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
      await page.waitForFunction(() => endfall.commander().ready);
      await d.grant(3000, 0); // (gold to spend: the opening's builds go out at once, each with a builder to box)
      await page.locator('#cmdChip').getByText('Claude drives').waitFor();
      // the opening: the start turn, the mock's lines applied, its say shown as Claude's
      await page.locator('.toast.claude').getByText('Opening').waitFor();
      assert.equal(turns()[0].why, 'start'); assert.ok(turns()[0].header?.starts, 'the header with the turn');
      await eventually(() => relay.frames.some(m => m.t === 'results' && m.n === 1), 'the start turn\'s results');
      assert.ok(await d.eval(() => endfall.engine.planStatus().items.length >= 5), 'the opening in the plan');
      if (debug) {
        await page.locator('#cmdDebug').waitFor();
        assert.match(await page.locator('#cmdDebug').innerText(), /commander drives/);
      } else assert.equal(await page.locator('#cmdDebug').count(), 0, 'no queue on screen without ?commander=debug');
      // the cursor mid-action, in real time as a player sees it: a build's selection box round its builder when one is
      // caught (a builder waits for a free worker: timing), else the cursor at work on any action
      const caught = (box) => page.waitForFunction((box) => { const p = endfall.commander().play; return p?.acting && p.cursor && (!box || p.box); }, box, { timeout: box ? 45000 : 30000 });
      await caught(true).catch(() => caught(false));
      await capture(page, 'cursor');
      // (a build's ghost on its tile as the cursor carries it there: a moment of 0.2 s, shot when it is caught)
      if (await page.waitForFunction(() => endfall.commander().play?.ghost, null, { timeout: 20000 }).then(() => true, () => false)) await capture(page, 'ghost');
      await press(page.locator('#btnHelp'));
      assert.ok(await page.locator('#helpCommander').isVisible(), 'the help says how to talk to it');
      await press(page.locator('#btnHelpClose'));
      // an order typed in the box
      await press(page.locator('#btnOrder'));
      await page.locator('#cmdText').waitFor();
      await page.locator('#cmdText').fill(`train 2 ${unit}`);
      await capture(page, 'order-box');
      await page.locator('#cmdText').press('Enter');
      await page.locator('#cmdForm').waitFor({ state: 'hidden' });
      await eventually(() => turns().at(-1)?.why === 'typed', 'the typed turn');
      const typed = turns().at(-1);
      assert.equal(typed.why, 'typed'); assert.equal(typed.typed, `train 2 ${unit}`);
      await page.locator('.toast.claude').getByText(/Training 2/).waitFor();
      await page.waitForFunction((u) => endfall.engine.planStatus().items.some(i => i.kind === 'train' && i.what.toLowerCase().includes(u.slice(0, 5))), unit);
      await eventually(() => relay.frames.some(m => m.t === 'results' && m.n === typed.n && m.results.length >= 2), 'the typed turn\'s results back to the relay');
      // the units act: the opening's production building goes up, by the commander's orders
      assert.ok(await d.skipUntil((p) => endfall.G.bldgs.some(b => b.team === endfall.G.me && b.d.name.toLowerCase() === p), prod, { seconds: 240, step: 2 }), `a ${prod} raised by the plan`);
      await capture(page, 'acting');
      // a unit of ours selected through the UI takes control
      const worker = await d.eval(() => endfall.G.units.find(u => u.team === endfall.G.me && u.d.worker && !u.inside)?.id ?? endfall.G.units.find(u => u.team === endfall.G.me && u.d.worker).id);
      await d.clickEntity(worker);
      await page.locator('#cmdChip').getByText('You drive').waitFor();
      assert.equal(await d.eval(() => endfall.engine.planStatus().driver), 'player');
      await capture(page, 'you-drive');
      // the chip hands it back: the drive edit and a handback turn
      const before = turns().length;
      await press(page.locator('#cmdChip'));
      await page.locator('#cmdChip').getByText('Claude drives').waitFor();
      assert.equal(await d.eval(() => endfall.engine.planStatus().driver), 'commander');
      await eventually(() => turns().length === before + 1, 'the handback turn');
      assert.equal(turns().at(-1).why, 'handback');
      // the camera and a pan by the player: left alone
      await d.eval(() => endfall.centerOn(endfall.G.units[0].x + 600, endfall.G.units[0].y));
      await page.waitForFunction(() => endfall.commander().camera.userAt > 0);
      assert.deepEqual(d.errors, []);
    } finally {
      await d.close();
    }
  });
}

test('Commander: the toggle says it is not available yet when the relay says it is off', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage();
  try {
    const relay = await stubRelay(page, { enabled: false });
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.locator('#btnOptions').click();
    const row = page.locator('[data-setting="commander"]');
    await row.getByText('Needs a Google sign-in').waitFor();
    assert.deepEqual(relay.calls, [], 'nothing asked on a device that never used it');
    await page.locator('[data-k="commander:on"]').click();
    await row.getByText("isn't available yet").waitFor();
    assert.equal(await page.locator('[data-k="commander:off"]').getAttribute('aria-checked'), 'true', 'stays off');
    assert.equal(await page.locator('#cmdSignin').isVisible(), false, 'no sign-in');
    assert.deepEqual(relay.calls, ['GET config'], 'only the config asked');
  } finally {
    await ctx.close();
  }
});
