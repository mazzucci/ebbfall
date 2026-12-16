// The commander in a game (experimental, off by default, solo games only; ARCHITECTURE.md, "Commander"): the plan
// turned on for the player's seat, the turn loop to the relay (turns.js; the in-page mock with ?commanderMock=1), the
// typed-order box, the chip that says who drives, visible play (play.js: the drawn cursor, the selection box, the ripple
// or the ghost) and its camera (camera.js). The plan itself stays hidden; `?commander=debug` shows its queue in a small
// panel. main.js calls in: `initCommander`, `resetCommander` at a game's start, `commanderFrame` each frame,
// `commanderAction` for each `commander` event, `updateCommander` at the HUD's pace, `endCommander` at the end.
import * as engine from '../../engine/index.js';
import { G, foes } from '../../engine/index.js';
import data from '../../engine/pkg/data.js';
import { cam, view, clampCam, ping } from '../gl/render.js';
import { $, ui, toast, selectWatch } from '../ui.js';
import { input, drag } from '../input.js';
import { marker } from '../fx.js';
import { commanderOn } from '../options.js';
import { accountLapsed, commanderNotOpen, commanderConfig } from './account.js';
import { micToggle } from './mic.js';
import { unlockAudio, duck, voiceAudio } from '../audio.js';
import { vocabulary } from './adapter.js';
import { relayBase, socketUrl, mockAsked, debugAsked } from './api.js';
import { socketTransport, ERRORS } from './transport.js';
import { TurnLoop, TICK_RATE, contextOf } from './turns.js';
import { chipState, selectionTakes, TAKE } from './driver.js';
import { CameraDirector } from './camera.js';
import { VisiblePlay } from './play.js';
import './commander.css';

/** The people's keys as the relay names them. */
const PEOPLE = { humans: 'kingdom', vael: 'expedition' };
/** A `!!` within this long makes an action urgent (its camera may ping the minimap first), as an attack is. */
const URGENT_TICKS = 15 * TICK_RATE;
const mockModule = mockAsked() ? import('./mock.js') : null;

let mic = null, vocab = null;
let eligible = false, info = {}, active = false, loop = null, play = null, director = null, drives = null, starts = 0, debugEl = null, lastFrame = 0;

const game = {
  tick: () => G.tick,
  stream: () => engine.commanderStream(),
  wake: () => engine.commanderWake(),
  header: () => engine.commanderHeader(),
  status: () => engine.planStatus(),
  edit: (wire) => engine.planEdit(wire) ?? '',
};

/** What the commander shows now (the debug handle's read for the tests): whether it runs, who drives, the turns sent
 *  and whether the relay is ready, and what visible play draws. */
export const commanderShown = () => ({ voice: mic?.shown() ?? null, active, drives, turns: loop?.n ?? 0, ready: !!loop?.ready, play: play?.shown() ?? null, camera: director ? { userAt: director.userAt, panning: !!director.target } : null });

/** A new game (or none: `ok` false): solo, not the guided game, not a watched or planned one (main.js decides).
 *  `about`: `{map, size}` for the relay's hello. */
export function resetCommander(ok, about = {}) {
  if (active) { loop?.end('left'); stopUi(); }
  eligible = ok; info = about;
  syncCommander();
}

/** OPTIONS turned it on or off: start or stop it in the game under the pause card. */
export function syncCommander() {
  const want = eligible && commanderOn() && !G.over;
  if (want && !active) start();
  else if (!want && active) { engine.planEdit([1]); loop?.end('left'); stopUi(); }
}

/** The game is over (`result`: won, lost or conceded) or left. */
export function endCommander(result) {
  if (!active) return;
  loop?.end(result === 'conceded' ? 'left' : result);
  stopUi();
}

function start() {
  const why = engine.planEdit([0]);
  if (why) { toast(`The commander could not start: ${why}`, true, true); return; }
  active = true; drives = null; loop = null;
  const token = ++starts, me = G.factions[G.me];
  const levels = foes().map(s => engine.diffOf(s)).filter(d => d >= 0);
  // (the relay takes the computer's level and the map's id as whole numbers, 0-3 and 0-63, and drops anything else)
  const level = Math.min(3, Math.max(0, ...levels.filter(Number.isInteger)));
  const map = Number.isInteger(info.map) && info.map >= 0 && info.map <= 63 ? info.map : null;
  const hello = { build: typeof __SIM_BUILD__ === 'string' ? __SIM_BUILD__ : 'dev', people: PEOPLE[me] ?? me, level, map, size: info.size ?? engine.MW };
  vocab = vocabulary(data, me);
  const make = (connect) => {
    if (token !== starts || !active) return;
    const l = loop = new TurnLoop({
      game, connect, hello, vocab,
      onSay: (text) => toast(String(text).slice(0, 220), false, true, 'claude', 4500),
      onError: (code, message, started) => {
        if (l !== loop) return; // (an earlier game's)
        // (a malformed frame once the game runs is this client's fault, not the player's: nothing to tell them)
        if (code === 'proto' && started) { console.warn('commander relay:', message); return; }
        // (the relay's own words for a refusal, written for players: a day's games used, a game's turns used, another
        // tab; ours for a failed answer or a lost link)
        const theirs = !['model', 'proto', 'closed', 'notopen'].includes(code) && typeof message === 'string' && message.length > 0 && message.length <= 160;
        toast(theirs ? message : ERRORS[code] ?? 'The commander had a problem. Your plan carries on.', true, true, '', 5000);
        // (never heard back: nothing in the plan, so the player gets the seat back at once)
        if (!started) { engine.planEdit([1]); stopUi(); }
        // (signed out elsewhere, the sign-in lapsed or the terms changed: off, so turning it on in OPTIONS asks again)
        if (code === 'auth') accountLapsed(theirs ? message : undefined);
        // (not open to this player yet, the owner's test stage: off)
        if (code === 'notopen') commanderNotOpen();
      },
      onReady: () => { if (l === loop && !l.started) toast('The commander plays your side. Type an order, or select a unit to take over.', false, true, '', 4500); },
    });
    loop.open();
  };
  if (mockModule) mockModule.then(m => make(() => m.mockTransport()), () => {
    if (token !== starts || !active) return;
    toast('The practice commander could not load.', true, true); engine.planEdit([1]); stopUi();
  });
  else make(() => socketTransport(socketUrl(relayBase())));
  play ??= new VisiblePlay({ root: $('stage'), cam, view, mark: marker });
  director = new CameraDirector({ cam, view, clamp: clampCam, ping: (x, y) => ping(x, y, 'notice') });
  $('cmdBar').hidden = false; $('helpCommander').hidden = false; openBox(false);
  // (the mic: off at each game's start, offered once the relay's config says voice is; never with the in-page mock)
  mic.reset(); mic.show(false, false);
  if (!mockModule) commanderConfig().then((c) => { if (token === starts && active) mic.show(true, c?.voice === true); }, () => {});
  if (debugAsked()) debugPanel().hidden = false;
  updateCommander();
}

function stopUi() {
  active = false; drives = null;
  mic?.show(false, false); // (the voice off and the mic let go: the game's end, the commander off, a sign-out)
  $('cmdBar').hidden = true; $('helpCommander').hidden = true; openBox(false);
  play?.clear(); director = null;
  if (debugEl) debugEl.hidden = true;
}

/** Each frame (`now` ms): the turn loop, the camera, visible play. */
export function commanderFrame(now) {
  if (!active) return;
  const dt = Math.min(0.1, lastFrame ? (now - lastFrame) / 1000 : 0); lastFrame = now;
  loop?.frame(document.hidden);
  director.watch(now, drag.down);
  director.update(dt, now);
  play.frame(now);
}

/** A `commander` event (an action announced for our seat). */
export function commanderAction(e) {
  if (!active || drives === 'player') return;
  const now = performance.now();
  play.action(e, now, G.tick);
  if (e.kind === 'other') return;
  director.aim(e.x, e.y, e.kind === 'attack' || G.tick - (loop?.lastWake ?? -Infinity) < URGENT_TICKS, now);
}

/** At the HUD's pace: the chip (who drives), the debug panel. */
export function updateCommander() {
  if (!active) return;
  const status = engine.planStatus(), st = chipState(status);
  if (!st) return;
  const c = $('cmdChip');
  if (c.textContent !== st.text) c.textContent = st.text;
  if (c.getAttribute('aria-label') !== st.label) { c.setAttribute('aria-label', st.label); c.title = st.label; }
  c.classList.toggle('you', st.drives === 'player'); c.classList.toggle('held', !!st.paused);
  if (st.drives !== drives) { if (st.drives === 'player') play.clear(); drives = st.drives; }
  if (debugEl && !debugEl.hidden) debugEl.textContent = debugText(status);
}

/** The renderer's selection: the player's, else the commander's while it selects (its rings, never the HUD's card). */
export const commanderSel = (sel) => (active && !sel.length && drives !== 'player' ? play.sel() : sel);
/** The renderer's ghost: the player's placement, else the building the commander is placing. */
export const commanderGhost = (place) => place || (active && drives !== 'player' ? play.ghost() : null);

/** The order box: open (focused) or closed. */
function openBox(open) {
  const f = $('cmdForm');
  f.hidden = !open; $('btnOrder').setAttribute('aria-expanded', String(open));
  if (open) $('cmdText').focus(); else if (document.activeElement === $('cmdText')) $('cmdText').blur();
}

function send() {
  const text = $('cmdText').value;
  if (!text.trim()) { openBox(false); return; }
  if (loop?.typed(text)) { $('cmdText').value = ''; openBox(false); }
  else toast('The commander is not connected yet. Try again in a moment.', true, true);
}

function takeOrGive() {
  if (!active) return;
  const st = chipState(engine.planStatus());
  if (!st) return;
  if (st.drives === 'player') { const why = loop?.handback(); if (why) toast(why, true, true); }
  else { engine.planEdit(TAKE); play.clear(); if (director) director.target = null; }
  updateCommander();
}

/** The plan as the debug panel shows it (`?commander=debug`): who drives, then each item and why it waits. */
export function debugText(s) {
  if (!s?.on) return 'commander off';
  const head = `${s.driver} drives${s.paused ? ', paused' : ''} · ${s.actions?.minute ?? 0} actions this minute`;
  const items = (s.items ?? []).map(it => `#${it.id} ${it.state}${it.reason ? ` (${it.reason})` : ''}: ${it.what}`);
  const recent = (s.recent ?? []).slice(-3).map(it => `  #${it.id} ${it.state}${it.reason ? ` (${it.reason})` : ''}`);
  return [head, ...items, ...(recent.length ? ['recent:', ...recent] : [])].join('\n');
}
function debugPanel() {
  if (debugEl) return debugEl;
  debugEl = document.createElement('pre'); debugEl.id = 'cmdDebug'; debugEl.setAttribute('aria-label', 'Commander plan (debug)');
  $('stage').appendChild(debugEl);
  return debugEl;
}

/** The game as the voice's gate and its own orders read it (voice-run.js): the header last sent to the relay (its
 *  group labels), the plan now, edits, a unit's tile. */
const voiceGame = {
  header: () => loop?.headers.get(loop.n) ?? null,
  status: () => engine.planStatus(),
  ctx: () => contextOf(vocab, loop?.headers.get(loop.n) ?? null, engine.planStatus()),
  apply: (wire) => engine.planEdit(wire) ?? '',
  unitTile: (id) => { const u = G.units.find(x => x.id === id && x.team === G.me); return u ? [Math.floor(u.x / 32), Math.floor(u.y / 32)] : null; },
};

/** Wire the chip, the order box and the selection watch once. */
export function initCommander() {
  mic = micToggle({
    button: $('btnMic'), line: $('cmdVoice'), unlock: unlockAudio,
    load: () => import('./voice-run.js'),
    runDeps: () => ({ callUrl: relayBase() + '/api/commander/voice/call', getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
      supported: () => !!navigator.mediaDevices?.getUserMedia && typeof RTCPeerConnection === 'function',
      game: voiceGame, loop, audio: { duck, voiceAudio } }),
  });
  // (the page hidden or left: the mic let go, the call ended; the player taps it on again)
  document.addEventListener('visibilitychange', () => { if (document.hidden) mic.stop(); });
  addEventListener('pagehide', () => mic.stop());
  $('cmdChip').addEventListener('click', takeOrGive);
  $('btnOrder').addEventListener('click', () => openBox($('cmdForm').hidden));
  $('cmdForm').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  $('cmdText').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); openBox(false); } });
  // Enter (a keyboard, nothing else focused for typing) opens the box, as a chat key in a game.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !active || !$('cmdForm').hidden || !input.enabled()) return;
    if (/^(INPUT|TEXTAREA|BUTTON|SELECT|A)$/.test(e.target.tagName)) return;
    e.preventDefault(); openBox(true);
  });
  selectWatch.fn = () => {
    if (!active || drives === 'player' || !selectionTakes(engine.planStatus(), ui.sel, G.me)) return;
    engine.planEdit(TAKE); play.clear(); if (director) director.target = null; updateCommander();
  };
}
