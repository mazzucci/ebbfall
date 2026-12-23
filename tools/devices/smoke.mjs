// The device smoke: on each device, the first page, SINGLE PLAYER, START GAME, the game, the sound and full-screen
// buttons, an army selected with ARMY (optional: a screenshot of the selection rings and health bars), and what the
// page says of itself (window.endfall: the audio context, full screen, its errors). Screenshots and
// summary.json go to --out. Exits 1 when a device failed (it could not start a game, or the page had errors).
//   node tools/devices/smoke.mjs --devices ipad,iphone,pixel --url https://ebbfall.com/ --backend local --out devices-out
// Backends (drivers.mjs): browserstack (the default when BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY are set),
// simulator (iOS, through Appium), emulator (Android, through adb), local (Playwright's WebKit or Chromium; the default
// otherwise). See README.md.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DEVICES } from './devices.mjs';
import { openDriver, defaultBackend } from './drivers.mjs';

const { values: o } = parseArgs({ options: {
  devices: { type: 'string', default: process.env.DEVICES || Object.keys(DEVICES).join(',') },
  url: { type: 'string', default: process.env.DEVICES_URL || 'https://ebbfall.com/' },
  backend: { type: 'string', default: process.env.DEVICES_BACKEND || defaultBackend() },
  out: { type: 'string', default: process.env.DEVICES_OUT || 'devices-out' },
} });
mkdirSync(o.out, { recursive: true });

// What the page says of itself. Builds before endfall.status() (2026-10-28) answer from the DOM, without the audio.
// `fullscreenEnabled`: whether this page may go full screen at all (no on iPhone Safari), whatever the button shows.
// `pageFullscreen`: whether the game takes the page full screen (not on iPad or iPhone: the button opens a card there).
const STATUS = `(function () {
  var e = window.endfall, b = document.getElementById('btnFull'), s = document.getElementById('btnSound');
  var st = e && typeof e.status === 'function' ? e.status() : { audio: 'unknown', muted: null, fullscreen: !!(document.fullscreenElement || document.webkitFullscreenElement), errors: (window.endfallErrors || []).slice() };
  st.started = !!(e && e.G && e.G.units.length > 0);
  st.fullscreenElement = document.fullscreenElement ? document.fullscreenElement.tagName : (document.webkitFullscreenElement ? document.webkitFullscreenElement.tagName : null);
  st.fullscreenButton = !!b && !b.hidden; st.soundButton = s ? s.getAttribute('aria-pressed') : null;
  var start = document.getElementById('start');
  var end = document.getElementById('end');
  st.menuShown = !!start && !start.hidden; st.endCard = !!end && !end.hidden; // (a slow device's game can be lost before the last taps)
  st.toasts = Array.prototype.map.call(document.querySelectorAll('#msg .toast'), function (t) { return t.textContent; });
  if (st.fullscreenEnabled === undefined) st.fullscreenEnabled = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); // (older builds)
  st.viewport = [innerWidth, innerHeight, devicePixelRatio]; st.userAgent = navigator.userAgent;
  st.coarsePointer = matchMedia('(any-pointer: coarse)').matches; // (the page shows SELECT, HOME and ARMY on one at once)
  return st;
})()`;
// A build without its own error capture (before endfall.status()): catch what goes wrong from the menu on.
const CATCH = `(function () {
  if (window.endfallErrors) return false;
  window.endfallErrors = [];
  var keep = function (m) { if (endfallErrors.length < 20) endfallErrors.push(String(m)); };
  addEventListener('error', function (e) { keep(e.message || String(e.error)); });
  addEventListener('unhandledrejection', function (e) { keep('unhandled rejection: ' + ((e.reason && e.reason.message) || e.reason)); });
  return true;
})()`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/** Backends whose iPad and iPhone have an audio device: the sound must run there once switched on. */
const AUDIBLE = ['simulator', 'browserstack'];

async function waitFor(d, expr, ms, what) {
  const until = Date.now() + ms;
  for (;;) {
    try { if (await d.eval(expr)) return; } catch (e) { if (process.env.DEVICES_DEBUG) console.log(`  (${what}: ${e.message.split("\n")[0]})`); } // (the page is loading)
    if (Date.now() > until) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(500);
  }
}

// The army (optional step): six fighters of this side's first two kinds set down beside its headquarters (the debug
// handle, as the e2e tests set a scene), the camera on them; then ARMY selects them through the UI.
const ARMY = `(function () {
  var e = window.endfall, G = e.G, eng = e.engine, f = eng.FACTIONS[G.factions[G.me]];
  var hq = G.bldgs.find(function (b) { return b.team === G.me && b.type === f.hq; });
  var kinds = f.buildBasic.concat(f.buildAdvanced).reduce(function (a, k) { return a.concat(eng.BUILDINGS[k].trains || []); }, [])
    .filter(function (k) { return !eng.UNITS[k].worker && !eng.UNITS[k].air; });
  var cx = eng.WW / 2 - hq.x, cy = eng.WH / 2 - hq.y, n = Math.hypot(cx, cy) || 1, x = hq.x + cx / n * 150, y = hq.y + cy / n * 150, ids = [];
  for (var i = 0; i < 6; i++) { var id = eng.debugSpawn(G.me, kinds[i < 3 ? 0 : Math.min(1, kinds.length - 1)], x + (i % 3 - 1) * 36, y + (i < 3 ? -26 : 26)); if (id) ids.push(id); }
  e.centerOn(x, y);
  return ids.length;
})()`;

/** A warning: an annotation on the run's page on GitHub Actions, a line otherwise. */
const warn = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::warning title=Devices::${msg.replace(/[\r\n]+/g, ' ')}` : `  warning: ${msg}`);

/** Tap `css` and wait for `expr`; a tap that changes nothing in 30 s is retried as a script's click (and said so: the
 *  device took the touch but the page did not act on it, worth a look on the real thing). */
async function press(d, css, expr, ms, what) {
  await d.tap(css);
  try { await waitFor(d, expr, Math.min(ms, 30000), what); return {}; } catch (e) { if (ms <= 30000 || !d.scriptClick) throw e; }
  warn(`${d.device || 'the device'}: the tap on ${css} changed nothing in 30 s; a script's click went on (a dropped tap on a simulator; on a real device, worth a look)`);
  await d.scriptClick(css);
  await waitFor(d, expr, ms - 30000, what);
  return { nativeTapIgnored: true };
}

async function smoke(key) {
  const r = { device: key, label: DEVICES[key].label, backend: o.backend, url: o.url, ok: false, steps: [], screenshots: [], session: null, status: {} };
  let d;
  const shot = async (name) => { const f = `${key}-${name}.png`; writeFileSync(join(o.out, f), await d.screenshot()); r.screenshots.push(f); };
  const step = async (name, fn) => {
    const t = Date.now(), s = { name, ok: false, ms: 0 };
    r.steps.push(s);
    try { s.result = await fn(); s.ok = true; } catch (e) { s.error = e.message.split('\n')[0]; throw e; } finally { s.ms = Date.now() - t; }
  };
  try {
    await step('open the device', async () => { d = await openDriver(o.backend, key, { url: o.url }); r.on = d.device || DEVICES[key].label; });
    await step('the first page', async () => {
      await d.goto(o.url);
      await waitFor(d, `!!window.endfall && !!document.getElementById('btnSolo') && !document.getElementById('menuHome').hidden`, 180000, 'the menu');
      // A test device, not a player: the anonymous counts leave out this one (src/metrics: endfall.dev), as the game's own
      // console line does; its game would otherwise count as a player's start (the Devices runs of December 2026 did).
      await d.eval(`(() => { try { localStorage.setItem('endfall.dev', '1'); } catch (e) { /* private mode */ } return true; })()`);
      await d.eval(CATCH);
      await shot('1-menu');
    });
    await step('SINGLE PLAYER', () => press(d, '#btnSolo', `document.getElementById('menuHome').hidden`, 60000, 'the single-player page'));
    await step('START GAME', async () => {
      const button = await d.eval("document.getElementById('menuSolo').hidden") ? '#btnBasicPlay' : '#btnStart';
      const how = await press(d, button, `!!(window.endfall && endfall.G && endfall.G.units.length > 0)`, 180000, 'the game');
      await sleep(3000); // (a few frames drawn)
      await shot('2-game');
      return { ...how, ...(await d.eval(STATUS)) };
    });
    await step('the sound button', async () => {
      const sound = (v) => `document.getElementById('btnSound').getAttribute('aria-pressed') === '${v}'`;
      const a = await press(d, '#btnSound', sound('false'), 40000, 'the sound button to read off'); const off = await d.eval(STATUS);
      const b = await press(d, '#btnSound', sound('true'), 40000, 'the sound button to read on'); const on = await d.eval(STATUS);
      // (press() has waited for each switch; read back, the button and, where the build says, the sound itself)
      if (off.soundButton !== 'false' || on.soundButton !== 'true') throw new Error(`the sound button read ${off.soundButton}, then ${on.soundButton}`);
      if (off.muted !== null && (off.muted !== true || on.muted !== false)) throw new Error(`muted read ${off.muted}, then ${on.muted}`);
      // iPad and iPhone: the sound is on and the device has taken the taps as the user's, so the audio runs (WebKit
      // opens it only in a touch's end, a click or a key: audio.js). The simulator has the Mac's audio device and
      // says 'running' (Devices run of 2026-10-28); Playwright's own WebKit on Linux has none (local: not checked).
      // A tap that fell back to a script's click (here or before) is no gesture of the user's: then a silent context is
      // only a warning.
      if (DEVICES[key].platform === 'ios' && AUDIBLE.includes(o.backend) && on.audio !== 'unknown') {
        const scripted = a.nativeTapIgnored || b.nativeTapIgnored || r.steps.some(x => x.result && x.result.nativeTapIgnored);
        try {
          await waitFor(d, `window.endfall.status().audio === 'running'`, 10000, 'the audio to run after the sound was switched on');
          on.audio = 'running';
        } catch {
          const msg = `the audio read ${(await d.eval(STATUS)).audio} after the sound was switched on, not running`;
          if (!scripted) throw new Error(msg);
          warn(`${d.device || 'the device'}: ${msg}, but a tap fell back to a script's click (no gesture of the user's): not failed`);
        }
      }
      return { ...((a.nativeTapIgnored || b.nativeTapIgnored) ? { nativeTapIgnored: true } : {}), off: { muted: off.muted, audio: off.audio }, on: { muted: on.muted, audio: on.audio } };
    });
    await step('the full-screen button', async () => {
      const before = await d.eval(STATUS);
      if (!(before.pageFullscreen ?? before.fullscreenEnabled)) { // (iPhone and iPad: the game does not take the page full screen; the button opens the Add to Home Screen card)
        if (!before.fullscreenButton) return { enabled: false, shown: false, fullscreen: before.fullscreen };
        await d.tap('#btnFull'); const card = await d.eval(`!document.getElementById('homeTip').hidden`); await shot('3-home-screen-card');
        await d.tap('#btnHomeTipOk');
        if (!card) throw new Error('the full-screen button did not open the Add to Home Screen card');
        return { enabled: false, shown: true, card, fullscreen: before.fullscreen };
      }
      // (each tap given up to 10 s to change it: leaving and entering full screen animate, slowly on a simulator)
      const after = async (was) => { await waitFor(d, `!!(document.fullscreenElement || document.webkitFullscreenElement) !== ${was}`, 10000, 'full screen to change').catch(() => {}); return d.eval(STATUS); };
      await d.tap('#btnFull'); const a = await after(before.fullscreen); await shot('3-full-screen-toggled');
      await d.tap('#btnFull'); const b = await after(a.fullscreen);
      return { enabled: true, shown: before.fullscreenButton, before: before.fullscreen, afterTap: a.fullscreen, afterSecondTap: b.fullscreen };
    });
    // Optional: the army selected, so the selection rings and the health bars show on the device; never fails it.
    try {
      await step('the army selected (optional)', async () => {
        const n = await d.eval(ARMY);
        if (!n) throw new Error('no fighter could be set down');
        // SELECT, HOME and ARMY show on a touch screen: at once where the page matches (any-pointer: coarse), else at
        // the first touch on the map. Chrome on the Devices workflow's Android emulator gave neither: no coarse pointer
        // (the buttons absent from its screenshots), and Playwright's taps there are a mouse's clicks (its context has
        // no touch), so ARMY stayed hidden and the click waited for it in vain (2026-11-21). Then a finger's touch on the
        // map, above the army, shows them, as on a phone.
        const hidden = `document.getElementById('btnArmy').hidden`, seen = {};
        if (await d.eval(hidden)) {
          if (!d.touch) throw new Error('ARMY is hidden (the page saw no touch screen) and this driver cannot touch the map');
          await d.touch('#game', 0.5, 0.15);
          await waitFor(d, `!${hidden}`, 10000, 'ARMY to show after a touch on the map');
          seen.shownByTouch = true;
        }
        const selected = `window.endfall.ui.sel.length >= ${n}`;
        let how;
        try { how = await press(d, '#btnArmy', selected, 40000, 'ARMY to select the army'); } catch (e) {
          // (shown but the tap did not land, e.g. something over it: a script's click, said so)
          if (!d.scriptClick || await d.eval(selected)) throw e;
          warn(`${d.device || key}: the tap on ARMY failed (${e.message.split('\n')[0]}); a script's click went on`);
          await d.scriptClick('#btnArmy'); await waitFor(d, selected, 10000, 'ARMY to select the army');
          how = { nativeTapIgnored: true };
        }
        await sleep(1500); // (a few frames drawn)
        await shot('4-army');
        return { ...how, ...seen, spawned: n, selected: await d.eval('window.endfall.ui.sel.length') };
      });
    } catch (e) { warn(`${d.device || key}: the army step: ${e.message.split('\n')[0]} (optional: not failed)`); }
    r.status = await d.eval(STATUS);
    r.ok = r.status.started && r.status.errors.length === 0;
    const ignored = r.steps.filter(x => x.result && x.result.nativeTapIgnored).map(x => x.name);
    if (ignored.length) r.note = `the device's tap did nothing on ${ignored.join(', ')}: a script's click went on`;
    if (!r.ok) r.reason = r.status.errors.length ? `page errors: ${r.status.errors.join(' | ')}` : 'no game running at the end';
  } catch (e) {
    r.reason = e.message.split('\n')[0];
    try { if (d) { await shot('failed'); r.status = await d.eval(STATUS); } } catch { /* the device is gone */ }
  } finally {
    if (d) {
      r.session = await d.link().catch(() => null);
      await d.finish(r.ok, r.ok ? 'smoke passed' : r.reason);
      await d.close().catch(() => {});
    }
  }
  return r;
}

const results = [];
for (const key of o.devices.split(',').map(s => s.trim()).filter(Boolean)) {
  if (!DEVICES[key]) { console.error(`unknown device ${key}: one of ${Object.keys(DEVICES).join(', ')}`); process.exitCode = 2; continue; }
  console.log(`${key}: ${o.backend}, ${o.url}`);
  const r = await smoke(key);
  results.push(r);
  console.log(`${key}: ${r.ok ? 'PASS' : 'FAIL'}${r.on ? ` on ${r.on}` : ''}${r.reason ? `: ${r.reason}` : ''}${r.note ? ` (${r.note})` : ''}`);
  console.log(`  audio ${r.status.audio}, full screen ${r.status.fullscreen}, errors ${JSON.stringify(r.status.errors || [])}${r.session ? `\n  session ${r.session}` : ''}`);
}
writeFileSync(join(o.out, 'summary.json'), JSON.stringify({ date: new Date().toISOString(), url: o.url, backend: o.backend, results }, null, 2) + '\n');
// On GitHub Actions, a table on the run's page too, with each session's link.
if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const rows = results.map(r => `| ${cell(r.on || r.label)} | ${r.ok ? 'pass' : `**fail**: ${cell(r.reason)}`}${r.note ? ` (${cell(r.note)})` : ''} | ${cell(r.status.audio)} | ${cell(r.status.fullscreen)} | ${cell((r.status.errors || []).join('; ') || 'none')} | ${r.session ? `[session](${r.session})` : ''} |`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [`### Devices: ${o.backend}, ${o.url}`, '', '| Device | Result | Audio | Full screen | Page errors | Link |', '|---|---|---|---|---|---|', ...rows, ''].join('\n') + '\n');
}
if (results.some(r => !r.ok)) process.exitCode = 1;
