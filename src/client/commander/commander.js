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
import { $, ui, toast, selectWatch, setSelection, lent } from '../ui.js';
import { updateHud } from '../hud.js';
import { buildPages, myFaction } from '../cards.js';
import { input, drag } from '../input.js';
import { marker } from '../fx.js';
import { commanderOn } from '../options.js';
import { accountLapsed, commanderNotOpen, commanderConfig } from './account.js';
import { micToggle } from './mic.js';
import { unlockAudio, voiceAudio, sfx } from '../audio.js';
import { alerts } from '../tools.js';
import { Bubble } from './bubble.js';
import { greetingFor } from './characters.js';
import { store } from '../store.js';
import { wake } from '../wake-lock.js';
import { Guard, guardConfig, GUARD } from './guard.js';
import { paused, togglePause } from '../pause.js';
import { vocabulary } from './adapter.js';
import { relayBase, socketUrl, mockAsked, debugAsked } from './api.js';
import { socketTransport, ERRORS } from './transport.js';
import { TurnLoop, TICK_RATE, gameId, contextOf } from './turns.js';
import { dotOf, refusal, lastConnected } from './net.js';
import { chipState, selectionTakes, TAKE } from './driver.js';
import { CameraDirector } from './camera.js';
import { VisiblePlay } from './play.js';
import './commander.css';

/** The people's keys as the relay names them. */
const PEOPLE = { humans: 'kingdom', vael: 'expedition' };
/** A `!!` within this long makes an action urgent (its camera may ping the minimap first), as an attack is. */
const URGENT_TICKS = 15 * TICK_RATE;
const mockModule = mockAsked() ? import('./mock.js') : null;

let mic = null, vocab = null, bubble = null, lastWarning = null;
/** The link as the dot shows it: the loop's status, the last refusal (red), the last time it was up, orders waiting. */
let net = { status: 'connecting', refused: null, lastLive: 0, queued: 0 };
/** This tab's live game id, kept for a refresh: its hello says `prev`, so the relay counts it as the same play. */
const LIVE_KEY = 'endfall.commanderLiveGame';
const liveGame = { get: () => { try { return sessionStorage.getItem(LIVE_KEY); } catch { return null; } },
  set: (id) => { try { if (id) sessionStorage.setItem(LIVE_KEY, id); else sessionStorage.removeItem(LIVE_KEY); } catch { /* private mode */ } } };
let guard = null, hiddenTimer = 0;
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
export const commanderShown = () => ({ voice: mic?.shown() ?? null, head: bubble ? { state: bubble.state(), side: bubble.portrait.dataset.side ?? null, shown: !bubble.box.hidden } : null, warning: lastWarning, awake: wake.reasons(), net: { ...dotOf(net), status: net.status, lastLive: net.lastLive, queued: net.queued }, active, drives, turns: loop?.n ?? 0, ready: !!loop?.ready, play: play?.shown() ?? null, camera: director ? { userAt: director.userAt, panning: !!director.target } : null });

/** Whether the commander runs in this game (main.js keeps the screen awake while it does and the game runs). */
export const commanderActive = () => active;

/** A new game (or none: `ok` false): solo, not the guided game, not a watched or planned one (main.js decides).
 *  `about`: `{map, size}` for the relay's hello. */
export function resetCommander(ok, about = {}) {
  if (active) { loop?.end('left'); stopUi(); }
  if (!ok) liveGame.set(null);
  clearNet();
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
  liveGame.set(null); // (over: a refresh now starts a new game)
  if (!active) { clearNet(); return; }
  loop?.end(result === 'conceded' ? 'left' : result);
  clearNet(); stopUi();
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
  // (a refresh of a game this tab had live: `prev`, so the relay can take it for the same play, not a new game)
  const id = gameId(), prev = liveGame.get();
  // (`them`: the first foe's people, so a mirror game names both sides right)
  const them = PEOPLE[G.factions[foes()[0]]];
  const hello = { build: typeof __SIM_BUILD__ === 'string' ? __SIM_BUILD__ : 'dev', people: PEOPLE[me] ?? me, ...(them ? { them } : {}), level, map, size: info.size ?? engine.MW,
    ...(prev && /^[0-9a-f]{16}$/.test(prev) ? { prev } : {}) };
  vocab = vocabulary(data, me);
  net = { status: 'connecting', refused: null, lastLive: 0, queued: 0 };
  guard = new Guard(GUARD, Date.now());
  // (the relay's timings: the heartbeat, a hidden tab's and an absent player's limits)
  commanderConfig().then((c) => {
    if (token !== starts) return;
    const g = guardConfig(c);
    guard.cfg = g;
    if (loop) { loop.pingMs = g.pingS * 1000; if (loop.ready) loop.heartbeat(true); }
    // (the mic: offered once the config says voice is on; never with the in-page mock)
    if (active && !mockModule) { mic.show(true, c?.voice === true); if (c?.voice === true) greetOnce(); }
  }, () => {});
  const make = (connect) => {
    if (token !== starts || !active) return;
    const l = loop = new TurnLoop({
      game, connect, hello, id, vocab, pingMs: guard.cfg.pingS * 1000,
      onSay: (text) => toast(String(text).slice(0, 220), false, true, 'claude', 4500),
      onStatus: ({ state, queued }) => {
        if (l !== loop) return;
        net.status = state; net.queued = queued;
        // (the relay hangs up the voice with any socket it loses, and a link set aside runs nothing: the player taps it on)
        if (state === 'reconnecting') mic.hangUp(VOICE_OFF.link);
        else if (state === 'parked') mic.hangUp(VOICE_OFF.parked);
        if (state === 'live') { net.lastLive = Date.now(); net.refused = null; liveGame.set(id); }
        drawNet();
      },
      onError: (code, message, started, closed = false) => {
        if (l !== loop) return; // (an earlier game's)
        // (a malformed frame once the game runs is this client's fault, not the player's: nothing to tell them)
        if (code === 'proto' && started) { console.warn('commander relay:', message); return; }
        // (a failed answer: the link holds, the plan carries on: said once)
        if (code === 'model') { toast(ERRORS.model, true, true, '', 5000); return; }
        // (the relay set an unattended game aside, 4100: not a refusal; the link resumes it, amber meanwhile)
        if (code === 'abandoned') return;
        // (a busy with no close: the relay could not check or reserve just then; the link holds: told only. Another tab
        // taking the game is the 4005 close that follows it)
        if (code === 'busy' && !closed) { toast(message || 'The commander is busy just now: try again soon.', true, true, '', 5000); return; }
        // (a game's own turn cap, mid-game: not the day's games)
        if (code === 'limit' && started) code = 'gamelimit';
        // a refusal (or a start that never answered): the dot goes red with its own reason, never "not connected"
        net.refused = { code, message: code === 'closed' ? '' : message };
        mic.hangUp(VOICE_OFF.stopped); // (the relay hangs it up with the game; said now, in its own words)
        toast(refusal(code, message).detail, true, true, '', 5000);
        drawNet();
        // (never heard back: nothing in the plan, so the player gets the seat back at once)
        if (!started) { engine.planEdit([1]); stopUi(); }
        // (signed out elsewhere, the sign-in lapsed or the terms changed: off, so turning it on in OPTIONS asks again)
        if (code === 'auth' || code === 'terms') accountLapsed(refusal(code, message).detail);
        // (not open to this player yet, the owner's test stage: off)
        if (code === 'notopen') commanderNotOpen();
      },
      onGap: () => toast("Some of the commander's messages were missed while the link was down.", false, true, '', 5000),
      onReady: () => { if (l === loop && !l.started) toast('The commander plays your side. Type an order, or select a unit to take over.', false, true, '', 4500); },
    });
    loop.open();
  };
  if (mockModule) mockModule.then(m => make(() => m.mockTransport()), () => {
    if (token !== starts || !active) return;
    toast('The practice commander could not load.', true, true); engine.planEdit([1]); stopUi();
  });
  else make(() => socketTransport(socketUrl(relayBase())));
  play ??= new VisiblePlay({ root: $('stage'), cam, view, mark: marker, hud: playHud });
  director = new CameraDirector({ cam, view, clamp: clampCam, ping: (x, y) => ping(x, y, 'notice') });
  $('cmdBar').hidden = false; $('helpCommander').hidden = false; openBox(false);
  // (the mic: off at each game's start, offered once the relay's config says voice is on)
  mic.reset(); mic.show(false, false); bubble?.clear(); lastWarning = null;
  // (the side's character: its head at the bottom right, beside the bubble; its cursor and ground ring in its light)
  const people = PEOPLE[me] ?? me;
  bubble?.character(people); bubble?.show(); play.side(people);
  for (const id of ['cmdChip', 'btnOrder']) $(id).hidden = false;
  drawNet();
  if (debugAsked()) debugPanel().hidden = false;
  updateCommander();
}

/** The commander stopped in this game: its bar goes, unless a refusal's red dot is still to be read (then the dot alone
 *  stays, with its reason and details). */
function stopUi() {
  active = false; drives = null;
  mic?.show(false, false); // (the voice off and the mic let go: the game's end, the commander off, a sign-out)
  const keep = !!net.refused;
  $('cmdBar').hidden = !keep; $('helpCommander').hidden = true; openBox(false);
  for (const id of ['cmdChip', 'btnOrder']) $(id).hidden = keep;
  play?.clear(); letGo(); bubble?.clear(); director = null;
  if (debugEl) debugEl.hidden = true;
  drawNet();
}

/** A new game or the end: no dot, nothing refused. */
function clearNet() {
  net = { status: 'connecting', refused: null, lastLive: 0, queued: 0 };
  showNetInfo(false);
  if (!active) $('cmdBar').hidden = true;
}

/** The dot on the chip: its color and short label, and its details when open. */
function drawNet() {
  const d = dotOf(net), b = $('cmdNet');
  b.dataset.state = d.state;
  const label = b.querySelector('span');
  if (label.textContent !== d.label) label.textContent = d.label;
  const name = d.state === 'live' ? 'connected' : d.label.toLowerCase();
  b.setAttribute('aria-label', `Commander connection: ${name}. Details.`); b.title = d.state === 'live' ? 'Connected' : d.label;
  if (!$('cmdNetInfo').hidden) fillNetInfo(d);
}
function fillNetInfo(d = dotOf(net)) {
  const box = $('cmdNetInfo');
  box.querySelector('.net-state').textContent = d.state === 'live' ? 'Connected' : d.label;
  box.querySelector('.net-detail').textContent = d.detail;
  const when = lastConnected(net.lastLive, Date.now());
  box.querySelector('.net-when').textContent = when ? (d.state === 'live' ? `Connected since ${when.split(',')[0]}.` : `Last connected: ${when}.`) : 'Not connected yet.';
  const r = $('cmdNetRetry');
  r.hidden = !d.retry; r.textContent = d.retry === 'here' ? 'PLAY HERE' : 'RETRY';
}
function showNetInfo(open) {
  $('cmdNetInfo').hidden = !open; $('cmdNet').setAttribute('aria-expanded', String(open));
  if (open) fillNetInfo();
}
/** The details' button: try the link again now, take the game back to this tab, or start the commander again. */
function retryNet() {
  const d = dotOf(net);
  if (d.retry === 'here' && loop?.started) { net.refused = null; loop.revive(); }
  else if (loop?.parked) { guard?.input(Date.now()); loop.unpark(); }
  else if (loop && !loop.stopped) loop.reconnectNow();
  else { net.refused = null; if (active) stopUi(); clearNet(); syncCommander(); }
  drawNet();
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
  // (the player drives now, by an order given: what is selected is theirs to use, never let go under them)
  if (st.drives !== drives) { if (st.drives === 'player') { play.clear(); chosen = null; paged = false; } drives = st.drives; }
  if (debugEl && !debugEl.hidden) debugEl.textContent = debugText(status);
  if (!$('cmdNetInfo').hidden) fillNetInfo(); // (its "last connected" kept current)
  if (mic.on() && paused()) mic.hangUp(VOICE_OFF.paused); // (nothing heard or said while the game waits)
  watchAbsence();
}

/** The guards, at the HUD's pace: "Still there?" while the commander drives an untouched game, then the game paused and
 *  the link set aside; picked up again (the same game) once the game runs and the page is in view. */
function watchAbsence() {
  if (!guard || !loop || loop.stopped) { showIdle(null); return; }
  const act = guard.check(Date.now(), { drives, paused: paused() });
  if (act?.park && !loop.parked) parkFor(act.park);
  showIdle(act?.ask ?? null);
  if (loop.parked && !act?.park && !document.hidden && !paused()) loop.unpark();
}

/** The game paused and the link set aside (`why`: 'hidden' or 'idle'): nothing runs or costs while nobody is there. */
function parkFor(why) {
  if (!paused()) togglePause();
  loop?.park();
  showIdle(null);
  if (why === 'idle') toast('Paused: the commander waits for you. Play on to pick it up again.', false, true, '', 6000);
}

/** The commander's bar running low (the order box, or "Still there?", up): the head steps aside on a short screen
 *  (bubble.css), so they are never under it. */
const tight = () => $('hud').classList.toggle('cmd-tight', !$('cmdForm').hidden || !$('cmdIdle').hidden);

function showIdle(seconds) {
  const box = $('cmdIdle');
  if (seconds === null) { if (!box.hidden) { box.hidden = true; tight(); } return; }
  if (box.hidden) { box.hidden = false; tight(); }
  const t = `Still there? The commander pauses in ${seconds} s.`;
  const p = box.querySelector('p');
  if (p.textContent !== t) p.textContent = t;
}

/** The renderer's selection: the player's, else the commander's while it selects (its rings, never the HUD's card). */
export const commanderSel = (sel) => (active && !sel.length && drives !== 'player' ? play.sel() : sel);
/** The renderer's ghost: the player's placement, else the building the commander is placing. */
export const commanderGhost = (place) => place || (active && drives !== 'player' ? play.ghost() : null);

/** The order box: open (focused) or closed. */
function openBox(open) {
  const f = $('cmdForm');
  f.hidden = !open; $('btnOrder').setAttribute('aria-expanded', String(open));
  tight();
  if (open) $('cmdText').focus(); else if (document.activeElement === $('cmdText')) $('cmdText').blur();
}

function send() {
  const text = $('cmdText').value;
  if (!text.trim()) { openBox(false); return; }
  const sent = loop?.typed(text);
  if (sent) { $('cmdText').value = ''; openBox(false); }
  // (waiting for the link: kept, and said so; it goes once, when the commander is back)
  if (sent === 'queued') toast(net.status === 'connecting' ? 'Connecting: your order goes as soon as the commander is ready.' : 'Reconnecting: your order goes as soon as the commander is back.', false, true);
  // (refused: why, in the refusal's own words)
  else if (!sent) toast(net.refused ? refusal(net.refused.code, net.refused.message).detail : 'The commander is not running in this game.', true, true);
}

function takeOrGive() {
  if (!active) return;
  const st = chipState(engine.planStatus());
  if (!st) return;
  if (st.drives === 'player') { const why = loop?.handback(); if (why) toast(why, true, true); }
  else { engine.planEdit(TAKE); play.clear(); letGo(); if (director) director.target = null; }
  updateCommander();
}

/** The HUD as visible play drives it (play.js): the commander's selection made for real (the rings, the panel and the
 *  command card show it), the card's build pages, its buttons. Never over a selection the player made in the last 4 s
 *  (a look at an enemy or a mine while the commander drives), nor over an order or a placement the player armed. The
 *  selection is lent (ui.js `lent`): a tap or a click on the map selects what it hits, as with nothing selected, and the
 *  card's letter keys order nothing; a tap on its card's buttons is the player's order. */
const LOOK_MS = 4000;
let pickedAt = -Infinity, chosen = null, paged = false;
const looking = () => performance.now() - pickedAt < LOOK_MS;
const ours = () => !!chosen && ui.sel.length > 0 && ui.sel.every(e => chosen.has(e.kind + e.id));
// (an order or a placement the player armed on it: theirs now)
const armed = () => !!ui.place || (!!ui.mode && !paged);
const commanderDrives = () => active && engine.planStatus()?.driver !== 'player';
lent.fn = () => active && drives !== 'player' && ours() && !armed();
const playHud = {
  sel: () => ui.sel,
  select(list) {
    if (looking() || armed() || !commanderDrives()) return;
    setSelection(list); chosen = new Set(list.map(e => e.kind + e.id)); paged = false; updateHud();
  },
  mode(m) {
    if (looking() || !chosen || !ours() || (m && armed()) || !commanderDrives()) return;
    if (m) { ui.mode = m; paged = true; } else if (paged) { ui.mode = null; paged = false; }
    updateHud();
  },
  button: (id) => document.querySelector(`#cmd [data-id="${CSS.escape(id)}"]`),
  advanced: (key) => buildPages(myFaction()).advanced.includes(key),
};
/** The commander's selection and build page let go (it stopped, or the player took control by the chip): never left
 *  behind for the player to wonder at. A selection the player made themselves stays. */
function letGo() {
  const mine = ours();
  if (paged && /^build/.test(ui.mode || '')) ui.mode = null;
  chosen = null; paged = false;
  if (mine) setSelection([]);
  updateHud();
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
  fresh: () => engine.commanderHeader(), // (the game now, for questions)
  status: () => engine.planStatus(),
  ctx: () => contextOf(vocab, loop?.headers.get(loop.n) ?? null, engine.planStatus()),
  apply: (wire) => engine.planEdit(wire) ?? '',
  unitTile: (id) => { const u = G.units.find(x => x.id === id && x.team === G.me); return u ? [Math.floor(u.x / 32), Math.floor(u.y / 32)] : null; },
};

/** The voice hung up: why, and that a tap turns it on again. */
const VOICE_OFF = {
  paused: 'Voice off while paused: tap the mic to talk again.',
  hidden: 'Voice off while the page was hidden: tap the mic to talk again.',
  parked: 'Voice off while the commander waits: tap the mic to talk again.',
  link: 'Voice off: the link to the commander dropped. Tap the mic once it is back.',
  stopped: 'Voice off: the commander stopped in this game.',
};

/** Why a tap on the mic cannot start the voice now, or '': the game paused, or no link to the commander yet. */
function voiceRefused() {
  if (loop?.stopped) return VOICE_OFF.stopped;
  if (paused()) return 'Resume the game to talk to the commander.';
  if (!loop?.ready || loop.parked) return 'Voice waits for the commander to connect: try again in a moment.';
  return '';
}

/** The first game with voice on this device: the commander's greeting in the bubble (the player's language; never in
 *  its history) and the mic's one pulse. Remembered, so never again. */
const GREETED = 'commanderGreeted';
function greetOnce() {
  if (store.get(GREETED) === '1' || !mic.shown().offered || mic.shown().inApp) return;
  store.set(GREETED, '1');
  bubble?.say(greetingFor(navigator.languages?.length ? navigator.languages : [navigator.language]), { keep: false });
  const b = $('btnMic');
  b.classList.remove('cmd-greet'); void b.offsetWidth; b.classList.add('cmd-greet');
  b.addEventListener('animationend', () => b.classList.remove('cmd-greet'), { once: true });
}

/** Tests and screenshots: the cursor resting at a world point (a scene set up). */
export const commanderPin = (x, y) => play?.pin({ x, y });

/** The voice's line (speech in, text out): in the bubble beside the portrait (bubble.js); a warning bold, with a ping on
 *  the minimap at its place (the tile the header names, else the game's own last attack if fresh) and a short cue. */
function showLine(text, { warning = false, tile = null } = {}) {
  if (!active) return; // (a late line from a voice just stopped: the game's commander is off)
  bubble?.say(text, { warning });
  if (!warning) return;
  const fresh = alerts.last && performance.now() - alerts.last.t < 15000 ? alerts.last : null;
  const at = tile ? { x: (tile[0] + 0.5) * engine.TILE, y: (tile[1] + 0.5) * engine.TILE } : fresh;
  if (at) ping(at.x, at.y, 'danger');
  sfx('cue');
  lastWarning = { text, ping: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null };
}

/** Wire the chip, the order box and the selection watch once. */
export function initCommander() {
  bubble = new Bubble({ host: $('hud') });
  mic = micToggle({
    button: $('btnMic'), line: $('cmdVoice'), unlock: unlockAudio, wake, refuse: voiceRefused, onState: (s) => bubble?.listening(s === 'live'),
    load: () => import('./voice-run.js'),
    runDeps: () => ({ callUrl: relayBase() + '/api/commander/voice/call', getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
      supported: () => !!navigator.mediaDevices?.getUserMedia && typeof RTCPeerConnection === 'function',
      game: voiceGame, loop, audio: { voiceAudio }, show: showLine,
      // (the game's rules for the voice's answers: the page's own tables)
      tables: () => ({ units: engine.UNITS, buildings: engine.BUILDINGS, upgrades: engine.UPGRADES, factions: engine.FACTIONS }),
      present: () => guard?.input(Date.now()) }), // (the player talking: there, as a tap or a key says)
  });
  // (the page hidden or left: the mic let go, the call ended; the player taps it on again)
  document.addEventListener('visibilitychange', () => { if (document.hidden) mic.hangUp(VOICE_OFF.hidden); });
  addEventListener('pagehide', () => mic.stop());
  $('cmdChip').addEventListener('click', takeOrGive);
  $('cmdNet').addEventListener('click', () => showNetInfo($('cmdNetInfo').hidden));
  $('cmdNetRetry').addEventListener('click', retryNet);
  // (back in view, or back online: a link waiting to be tried again is tried at once; hidden: the guard's clock, and the
  // link set aside once it has been hidden for long, frames being stopped meanwhile)
  document.addEventListener('visibilitychange', () => {
    const now = Date.now();
    clearTimeout(hiddenTimer);
    if (!document.hidden) { guard?.hidden(false, now); guard?.input(now); loop?.reconnectNow(); return; }
    if (!guard || !loop || loop.stopped) return;
    guard.hidden(true, now);
    hiddenTimer = setTimeout(() => { if (document.hidden && guard?.check(Date.now(), { drives, paused: paused() })?.park === 'hidden') parkFor('hidden'); }, guard.cfg.hiddenS * 1000 + 50);
  });
  addEventListener('online', () => loop?.reconnectNow());
  // (the player there: a tap, a click, a key or the wheel resets the idle clock and answers "Still there?")
  for (const t of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(t, () => guard?.input(Date.now()), { capture: true, passive: true });
  $('cmdIdleHere').addEventListener('click', () => guard?.input(Date.now()));
  // leaving the page (closed, a refresh, another site: never unload, which breaks the back-forward cache): the link
  // closed as leaving and a bye sent, so the relay stops its calls at once and keeps the game a while for a refresh;
  // back from the back-forward cache: resumed, the same game
  addEventListener('pagehide', () => {
    if (!loop || loop.stopped || !loop.started) return;
    loop.park('leaving');
    try { navigator.sendBeacon?.(relayBase() + '/api/commander/bye', new Blob([JSON.stringify({ game: loop.id })], { type: 'text/plain' })); } catch { /* best effort */ }
  });
  addEventListener('pageshow', (e) => { if (e.persisted && loop?.parked) loop.unpark(); });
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
    // (the player's own selection: visible play leaves it be a while; the commander's is no longer what shows)
    pickedAt = performance.now(); chosen = null; paged = false;
    if (!active || drives === 'player' || !selectionTakes(engine.planStatus(), ui.sel, G.me)) return;
    engine.planEdit(TAKE); play.clear(); if (director) director.target = null; updateCommander();
  };
}
