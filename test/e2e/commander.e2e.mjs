// The commander through the real UI (src/client/commander/), on a landscape phone and a desktop, against the relay's own
// local server (tools/commander-server.mjs with its fake sign-in; the harness proxies /api/commander to it, socket and
// all, as Vite's dev server does): turned on in OPTIONS, the sign-in sheet with its required box, the Lieutenant hidden
// meanwhile; an order typed in the box, Claude's acknowledgment (the relay's mock model), the plan changing (read through
// the debug handle) and the units acting, the drawn cursor at work; a unit selected takes control ("You drive"), the
// chip hands it back; the updates choice, sign out and delete my data in OPTIONS; the toggle explaining that the
// commander is not available yet; no toggle where the config does not list it (production), not even by a link. Screenshots of each size go to target/commander-shots/.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, start, stop, newGame, browserContext, baseUrl, anyHere, site, DESKTOP, PHONE } from './harness.mjs';
import { startCommanderServer } from '../../tools/commander-server.mjs';

let relayServer;
/** A local relay (`env`: the Worker's vars), its address for the harness's proxy. */
async function relayAt(env = {}) {
  const s = startCommanderServer({ port: 0, fakeGoogle: true, env: { COMMANDER_DAILY_GAMES: '50', ...env } });
  const port = await s.ready;
  return { server: s, url: `http://127.0.0.1:${port}` };
}
before(async () => {
  await start();
  if (!(await anyHere())) return; // (none of its tests in this shard: no relay)
  relayServer = await relayAt();
  site.commander = relayServer.url;
});
after(async () => { site.commander = null; await relayServer?.server.close(); await stop(); });
const shots = new URL('../../target/commander-shots/', import.meta.url);
/** Wait until `fn()` (here, in Node: what the page sent the relay) holds, `what` in the failure. */
async function eventually(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (fn()) return;
  assert.fail(`timed out: ${what}`);
}

/** What the page asks of the relay: `calls` ("POST signin {...}"), `answers` ("signin 200"), `frames` (the client's
 *  socket frames, parsed). */
function watchRelay(page) {
  const relay = { calls: [], answers: [], frames: [] };
  const api = (u) => { const p = new URL(u).pathname; return p.startsWith('/api/commander/') && !p.endsWith('/ws') ? p.split('/').pop() : null; };
  page.on('request', (r) => { const k = api(r.url()); if (k) relay.calls.push(`${r.method()} ${k}${r.postData() ? ' ' + r.postData() : ''}`); });
  page.on('response', (r) => { const k = api(r.url()); if (k) relay.answers.push(`${k} ${r.status()}`); });
  page.on('websocket', (ws) => {
    if (!ws.url().endsWith('/api/commander/ws')) return;
    ws.on('framesent', (f) => { try { relay.frames.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } });
  });
  return relay;
}
/** A local relay at the owner's test stage (its own COMMANDER_ALLOW): turns for the owner only, who is not the local
 *  test account; the harness proxies to it while `fn` runs. */
async function ownerStage(fn) {
  const owner = await relayAt({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: 'owner@example.com' });
  site.commander = owner.url;
  try { return await fn(); } finally { site.commander = relayServer.url; await owner.server.close(); }
}
/** Sign in through the sheet: ON, the required box, the local server's sign-in button. */
async function signIn(page, press, then = 'Signed in as Local player') {
  await press(page.locator('[data-k="commander:on"]'));
  await page.locator('#cmdFakeGoogle').waitFor({ state: 'attached' });
  await press(page.locator('#cmdAdult'));
  await press(page.locator('#cmdFakeGoogle'));
  await page.locator('[data-setting="commander"]').getByText(then).waitFor();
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
    const relay = watchRelay(page);
    const chip = (k) => page.locator(`[data-k="${k}"]`);
    const options = async () => { await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions')); };
    const back = async () => { await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume')); };
    try {
      assert.ok(await page.locator('#btnLieutenant').isVisible(), 'the Lieutenant, on in OPTIONS');
      assert.equal(await page.locator('#cmdBar').isVisible(), false, 'the commander: off by default');
      await options();
      const row = page.locator('[data-setting="commander"]');
      await row.waitFor();
      assert.equal(await row.locator('.line').count(), 0, 'off: no line, as the Lieutenant');
      assert.deepEqual(relay.calls, ['GET config'], 'only the config (whether to offer it) before it is turned on');
      await press(chip('commander:on'));
      // the sheet, in the card: Google's button locked until the required box is ticked; updates unticked
      await page.locator('#cmdSignin').waitFor();
      assert.equal(await page.locator('#optionsList').isVisible(), false);
      await page.locator('#cmdFakeGoogle').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#cmdUpdates').isChecked(), false, 'updates: unticked');
      // the approved wording (v3): the required box with its two links, the optional one, the small print; no provider
      // named (the privacy page names them), and no name for the commander but "the commander"
      assert.equal((await page.locator('label:has(#cmdAdult)').innerText()).trim(), "I'm 18 or older, I agree to the Terms, and I've read the Privacy notice.");
      assert.equal((await page.locator('label:has(#cmdUpdates)').innerText()).trim(), 'Send me occasional updates about Ebbfall by email.');
      assert.match(await page.locator('#cmdTermsLink').getAttribute('href'), /\/docs\/terms\/commander\/$/);
      assert.equal(await page.locator('#cmdPrivacyLink').getAttribute('href'), './docs/about/#privacy');
      assert.match(await page.locator('#cmdSignin .cmd-small').innerText(), /^The commander is an AI\. The game and what you type or say to it are sent to AI providers\..*don't share personal details with it\.$/s);
      assert.doesNotMatch(await page.locator('#cmdSignin .cmd-small').innerText(), /OpenAI|Anthropic|Braintrust/, 'providers named on the privacy page only');
      assert.doesNotMatch(await page.locator('#cmdSignin').innerText(), /Claude/);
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
      await press(page.locator('#cmdFakeGoogle'));
      await row.getByText('Signed in as Local player').waitFor();
      assert.ok(relay.calls.some(c => /^POST signin \{"credential":"fake:\{.*\}","adult":true,"terms":.+,"updates":false\}$/.test(c)), relay.calls.join('\n'));
      assert.ok(relay.answers.includes('signin 200'), relay.answers.join(' '));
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
      assert.ok(Number.isInteger(relay.frames[0].level) && relay.frames[0].level >= 0 && relay.frames[0].level <= 3, `level ${relay.frames[0].level}`);
      assert.ok(Number.isInteger(relay.frames[0].map) && relay.frames[0].map >= 0 && relay.frames[0].map <= 63, `map ${relay.frames[0].map}`);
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
      assert.equal(relay.calls.some(c => c.startsWith('POST delete')), false, 'KEEP: nothing deleted');
      await press(page.locator('#btnCmdSignOut'));
      await row.getByText('Signed out.').waitFor();
      assert.ok(relay.answers.includes('signout 200'));
      assert.equal(await page.locator('#btnCmdDelete').count(), 0, 'signed out: no account controls');
      // on again: signed in again through the sheet, then the data deleted for good
      await signIn(page, press);
      await press(page.locator('#btnCmdDelete'));
      await row.getByText(/for good/).waitFor();
      await press(page.locator('#btnCmdDeleteYes'));
      await row.getByText('Your commander data is deleted.').waitFor();
      assert.ok(relay.calls.includes('POST delete {}') && relay.answers.includes('delete 200'));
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
    const debug = size === 'desktop'; // (the queue's panel on the desktop; the phone's shots show the game alone)
    const d = await newGame(device, 0, 17, { ai: false, race, nativeView: true, query: debug ? '&commander=debug' : '', init: () => { Element.prototype.requestFullscreen = async function () {}; } });
    const page = d.page, press = (loc) => (d.touch ? loc.tap() : loc.click());
    const relay = watchRelay(page);
    const turns = () => relay.frames.filter(m => m.t === 'turn');
    try {
      await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
      await signIn(page, press);
      await page.waitForFunction(() => document.querySelector('[data-k="commander:on"]')?.getAttribute('aria-checked') === 'true');
      await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
      await page.waitForFunction(() => endfall.commander().ready);
      // (the trains the commander makes, each as it is made: the HUD then, and its queue a moment after; one the world
      // refuses when due, no gold yet, drops, as any action does)
      await page.evaluate(() => {
        const presses = window.__trainPresses = [];
        let last = null, before = null;
        const look = () => {
          const p = endfall.commander().play, s = endfall.ui.sel;
          // (the queue as the cursor heads for the unit's button, once an action: before the sim carries the train out)
          if (p?.step?.startsWith('press:t_') && before?.act !== p.started && !(p.pressed?.at >= p.started)) {
            const b = s.length === 1 && s[0].kind === 'bldg' ? s[0] : null;
            if (b) before = { act: p.started, bldg: b.id, len: b.queue.length };
          }
          if (p?.pressed?.id?.startsWith('t_') && p.pressed.at !== last && presses.length < 12) {
            last = p.pressed.at;
            const b = s.length === 1 && s[0].kind === 'bldg' ? s[0] : null, btn = document.querySelector(`#cmd [data-id="${p.pressed.id}"]`);
            const r = { id: p.pressed.id, bldg: b?.id ?? null, mine: b?.team === endfall.G.me, name: b?.d.name ?? null, before: before?.bldg === b?.id ? before.len : null,
              panel: document.getElementById('selName').textContent, button: !!btn, pressedShown: !!btn?.classList.contains('cmd-press'), queued: null };
            presses.push(r);
            const t = performance.now();
            const wait = () => { const q = endfall.G.bldgs.find(x => x.id === r.bldg)?.queue ?? []; if (r.before !== null && q.length > r.before && q.some(k => 't_' + k === r.id)) r.queued = true; else if (performance.now() - t > 1500) r.queued = false; else requestAnimationFrame(wait); };
            wait();
          }
          requestAnimationFrame(look);
        };
        look();
      });
      await d.grant(3000, 0); // (gold to spend: the opening's builds go out at once, each with a builder to box)
      await page.locator('#cmdChip').getByText('Commander drives').waitFor();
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
      // visible play drives the real HUD: a train's building selected (its panel and command card), the cursor on the
      // unit's button, the button pressed, then the unit in the building's queue (recorded as it happens, from the
      // start: the opening's trains)
      // (one made through the HUD: its building of ours selected, the panel naming it, the unit's button on the card and
      // pressed, the unit then in its queue)
      const pressed = await page.waitForFunction(() => window.__trainPresses.find(r => r.bldg && r.mine && r.button && r.pressedShown && r.panel === r.name && r.queued) ?? null, null, { timeout: 60000 })
        .then(h => h.jsonValue(), async () => assert.fail(`no train made through the HUD: ${JSON.stringify(await page.evaluate(() => window.__trainPresses))}`));
      assert.match(pressed.id, /^t_/);
      await capture(page, 'train-press'); // (the HUD a moment after: the building still selected, the cursor on its card)
      // the commander's selection is lent, never the player's to order by accident: a tap or a click on open ground with
      // its units up selects nothing there (no move: an order would take control), and it keeps driving
      const spot = await d.eval(() => {
        const G = endfall.G, h = G.bldgs.find(b => b.team === G.me && b.d.hq);
        for (let r = 220; r < 700; r += 40) for (let a = 0; a < 6.28; a += 0.35) {
          const x = h.x + Math.cos(a) * r, y = h.y + Math.sin(a) * r;
          if (G.units.every(u => Math.hypot(u.x - x, u.y - y) > 90) && G.bldgs.every(b => Math.hypot(b.x - x, b.y - y) > 160) && endfall.map.nodes.every(n => Math.hypot(n.x - x, n.y - y) > 140)) return { x, y };
        }
        return null;
      });
      assert.ok(spot, 'open ground near home');
      const rallies = () => d.eval(() => JSON.stringify(endfall.G.bldgs.filter(b => b.team === endfall.G.me).map(b => b.rally && [b.rally.x, b.rally.y])));
      // (its units selected, the case that orders: a building's left click or tap never does)
      const lentUnits = () => page.waitForFunction(() => endfall.ui.sel.length > 0 && endfall.ui.sel.every(e => e.kind === 'unit' && e.team === endfall.G.me) && endfall.engine.planStatus().driver === 'commander', null, { timeout: 45000 });
      // (the selection as the tap or click lands, read then: the commander may select anew between our wait and it)
      await page.evaluate(() => addEventListener('pointerdown', () => { window.__selAtTap = endfall.ui.sel.map(e => e.kind); }, true));
      const onLent = async (act, what) => {
        for (let i = 0; i < 6; i++) {
          await lentUnits();
          await act();
          await page.waitForTimeout(400);
          assert.equal(await d.eval(() => endfall.engine.planStatus().driver), 'commander', `${what} on the ground: still the commander driving`);
          if ((await page.evaluate(() => window.__selAtTap)).every(k => k === 'unit')) return;
        }
        assert.fail(`${what}: never landed while the commander's units were selected`);
      };
      const rallied = await rallies();
      await onLent(() => d.clickWorld(spot.x, spot.y), d.touch ? 'a tap' : 'a click');
      assert.equal(await rallies(), rallied, 'no rally point set');
      if (!d.touch) await onLent(() => d.rightClickWorld(spot.x, spot.y), 'a right click');
      // (a build's ghost on its tile as the cursor carries it there: its last step, shot when it is caught)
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
      await page.waitForTimeout(800); // (an action the commander had in flight: dropped, never selecting over the player)
      assert.deepEqual(await d.eval(() => endfall.ui.sel.map(e => e.id)), [worker], "the HUD shows the player's own selection");
      await capture(page, 'you-drive');
      // the chip hands it back: the drive edit and a handback turn
      const before = turns().length;
      await press(page.locator('#cmdChip'));
      await page.locator('#cmdChip').getByText('Commander drives').waitFor();
      assert.equal(await d.eval(() => endfall.engine.planStatus().driver), 'commander');
      await eventually(() => turns().length === before + 1, 'the handback turn');
      assert.equal(turns().at(-1).why, 'handback');
      // a pan by the player: noticed, and the camera left where the player put it while the commander keeps acting
      const userAt = await d.eval(() => endfall.commander().camera.userAt);
      await d.eval(() => { const h = endfall.G.bldgs.find(b => b.team === endfall.G.me && b.d.hq); endfall.centerOn(h.x + 900, h.y + 600); });
      await page.waitForFunction((t) => endfall.commander().camera.userAt > t, userAt);
      const cam = await d.eval(() => ({ x: endfall.cam.x, y: endfall.cam.y }));
      await d.grant(3000, 0);
      await page.waitForTimeout(2000);
      assert.deepEqual(await d.eval(() => ({ x: endfall.cam.x, y: endfall.cam.y })), cam, 'hands off for a while after the player moved it');
      assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
    } finally {
      await d.close();
    }
  });
}

test('Commander: the toggle says it is not available yet when the relay says it is off', async () => {
  const ctx = await browserContext(DESKTOP), page = await ctx.newPage(), off = await relayAt({ COMMANDER_OFF: '1' });
  site.commander = off.url;
  try {
    const relay = watchRelay(page);
    await page.goto(baseUrl(), { waitUntil: 'networkidle' });
    await page.locator('#btnOptions').click();
    const row = page.locator('[data-setting="commander"]');
    await row.waitFor();
    assert.deepEqual(relay.calls, ['GET config'], 'only the config on a device that never used it');
    await page.locator('[data-k="commander:on"]').click();
    await row.getByText("isn't available yet").waitFor();
    assert.equal(await page.locator('[data-k="commander:off"]').getAttribute('aria-checked'), 'true', 'stays off');
    assert.equal(await page.locator('#cmdSignin').isVisible(), false, 'no sign-in');
    assert.deepEqual(relay.calls, ['GET config'], 'only the config asked');
  } finally {
    site.commander = relayServer.url;
    await ctx.close(); await off.server.close();
  }
});

test("Commander's listing: no toggle where the config does not list it (production), not by ?commander=1, not kept by being on; listed (staging, this machine): shown", async () => {
  /** OPTIONS opened on `url` in `page`: whether the commander's toggle is there once the config was read. */
  const options = async (page, relay, url) => {
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('#btnOptions').click();
    await eventually(() => relay.answers.includes('config 200'), 'the config read');
    await page.locator('[data-setting="lieutenant"]').waitFor();
    await page.waitForTimeout(300); // (the config's answer drawn)
    relay.answers.length = 0;
    return await page.locator('[data-setting="commander"]').count() > 0;
  };
  const unlisted = await relayAt({ COMMANDER_LISTED: 'off' });
  site.commander = unlisted.url;
  const ctx = await browserContext(DESKTOP);
  try {
    const page = await ctx.newPage(), relay = watchRelay(page);
    assert.equal(await options(page, relay, baseUrl()), false, 'not listed: no toggle');
    assert.equal(await options(page, relay, `${baseUrl()}?commander=1`), false, 'not by a link');
    assert.equal(await options(page, relay, baseUrl()), false, 'nothing kept from it');
    // a device that had it on (before it was unlisted): off once the config is read, at the page's load, no toggle
    const was = await ctx.browser().newContext(DESKTOP);
    try {
      await was.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('endfall.commander', 'on'); sessionStorage.setItem('seeded', '1'); } });
      const p2 = await was.newPage(), r2 = watchRelay(p2);
      await p2.goto(baseUrl(), { waitUntil: 'networkidle' });
      await eventually(() => r2.calls.includes('GET config'), 'the config read at load');
      await p2.waitForFunction(() => localStorage.getItem('endfall.commander') === 'off');
      assert.equal(await options(p2, r2, baseUrl()), false, 'and no toggle');
    } finally { await was.close(); }
  } finally { site.commander = relayServer.url; await ctx.close(); await unlisted.server.close(); }
  // the owner stage: no toggle either, whatever the link
  await ownerStage(async () => {
    const c = await browserContext(DESKTOP);
    try {
      const page = await c.newPage(), relay = watchRelay(page);
      assert.equal(await options(page, relay, `${baseUrl()}?commander=1`), false, 'the owner stage: no toggle');
    } finally { await c.close(); }
  });
  // listed (the default here, as on staging): shown
  const c = await browserContext(DESKTOP);
  try {
    const page = await c.newPage(), relay = watchRelay(page);
    assert.equal(await options(page, relay, baseUrl()), true, 'listed: the toggle');
  } finally { await c.close(); }
});

test("Commander: a relay that is not open yet ('notopen') is told kindly and turns the commander off", async () => {
  // (the owner's stage, and the local test account is not the owner: its game's hello is refused, `notopen`, 4007; the
  // page told the relay is open, so its toggle shows, as a relay whose stage changed under an open page)
  await ownerStage(async () => {
  const d = await newGame(DESKTOP, 0, 17, { ai: false, race: 'humans', nativeView: true });
  const page = d.page, press = (loc) => loc.click();
  await page.route(/\/api\/commander\/config$/, async (r) => { const res = await r.fetch(); return r.fulfill({ response: res, json: { ...(await res.json()), allow: 'all' } }); });
  try {
    await press(page.locator('#btnPause')); await press(page.locator('#btnPauseOptions'));
    // (signed in, the commander starts in the game under the card: the relay refuses it, said in the card at once,
    // often before "Signed in as" was ever drawn)
    await signIn(page, press, "The commander isn't open yet.");
    assert.equal(await page.locator('[data-k="commander:off"]').getAttribute('aria-checked'), 'true', 'turned off');
    await press(page.locator('#btnOptionsClose')); await press(page.locator('#btnResume'));
    await page.locator('.toast').getByText("The commander isn't open yet.").waitFor();
    // (the bar keeps only the red dot, saying why)
    await page.locator('#cmdChip').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#cmdNet span').innerText(), 'Not open yet');
    assert.equal(await d.eval(() => endfall.engine.planStatus().on), false, 'the plan off: the seat is the player\'s');
    assert.deepEqual(d.errors.filter(e => !/status of 401/.test(e)), []);
  } finally {
    await d.close();
  }
  });
});
