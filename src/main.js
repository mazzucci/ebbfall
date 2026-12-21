// The game: wires the sim (Rust/WASM via src/engine) to the client, runs the fixed-step loop, handles start/end screens.
// Loaded by src/boot.js behind the menu (the renderer waits for its art, and the sim for its WASM, below); the menu and
// the lobby call in through `game`.
import { counters, startFields } from './metrics/counters.js';
import { recordFinished } from './training/recorder.js';
import * as engine from './engine/index.js';
import { G, DT, TILE, BUILDINGS, idx, resetGame, resetGameForSeat, resetGameSeats, step, advance, mirror, setResources, foes, enemies, FACTIONS, UNITS } from './engine/index.js';
import { resize, render, renderTerrain, centerOn, ping, boom, deathY, hitY, healFx, castFx, muzzleFx, muzzleFlash, meleeHit, tierHit, tierMuzzle, cam, view, toWorld, nearView, ALLY, FOE, zoomLimit, startZoom, startOn, showFog, teamLayers, drawOrder, effectsShown, dyingShown, sitesShown, groundShown, shakeNow, rangeShown, targetsMarked, ghostHeadShown, rallyShown, unitTop, bldgArtTop, seatTint, spotTint, showBars, portrait } from './client/gl/render.js';
import { updateHud, invalidateCard, cardItems, myFaction, aName } from './client/hud.js';
import { $, ui, toast, setHint, setSelection } from './client/ui.js';
import { bindInput, camKeys, drag, input, stopGlide, placementReceipt } from './client/input.js';
import { sfx, audio, audioState, renderSfx, gameSound } from './client/audio.js';
import { simPingKind } from './client/pings.js';
import { fx, burst, updateFx } from './client/fx.js';
import { initTools, updateTools, onAttacked, resetTools } from './client/tools.js';
import { resetMemory } from './client/memory.js';
import { initPause, gamePaused, paused, closePause, roomPaused, roomResumed } from './client/pause.js';
import { updateClock, clock } from './client/clock.js';
import { launchPage, showMenu, recordResult, setup, menu, playedChallenge, boardScene } from './client/menu.js';
import { versus } from './client/challenge.js';
import { note } from './client/note.js';
import { initLieutenant, resetLieutenant, syncLieutenant, updateLieutenant } from './client/lieutenant.js';
import { initCommander, resetCommander, syncCommander, updateCommander, commanderFrame, commanderAction, endCommander, commanderSel, commanderGhost, commanderShown, commanderPin } from './client/commander/commander.js';
import { wake, screenAwake } from './client/wake-lock.js';
import { initHelp, closeHelp } from './client/help.js';
import { initShare, showShare } from './client/share.js';
import { MAP_KINDS, onlineMap } from './client/maps.js';
import { levelOf } from './engine/util.js';
import { setSpots, MUZZLE_SMOKE, MUZZLE_FLASH, MELEE_PUFF, inReach, impactOf, hitTier, HIT_LOOK, towerOf, mouthOf } from './client/look.js';
import { startTutorial, tutorialCombat, updateTutorial } from './client/tutorial.js';
import { groupHintGame } from './client/grouphint.js';
import { initLeaveDialog, armLeaveGuard, disarmLeaveGuard, enterFullscreen, isFull, pageFullscreenWorks } from './client/screen.js';
import { online, stopOnline, wantRematch, theyWant, wantLine } from './client/online.js';
import { sparSetup } from './client/sparring.js';
import { sparFrame, currentPlan, startPlan, pumpClaude, endClaude, watching, watchCapped } from './client/claude.js';

await engine.ready; // (the WASM: loading since src/boot.js imported the engine, alongside the art)

audio.view = () => ({ x: cam.x, y: cam.y, w: view.w / cam.zoom, h: view.h / cam.zoom }); // sounds are placed by the camera
/** Sounds of things in the fog are not heard (the player cannot see them either). */
const seen = (e) => engine.allRevealed() || G.vis[idx(Math.floor(e.x / TILE), Math.floor(e.y / TILE))] > 0; // (allRevealed: a staged shot)

let started = false;
// The device test (?bench: src/client/bench.js, loaded only then) plays a game of its own through `begin`, on nobody's
// record, and times the loop's phases while `probe.on`.
const BENCH = new URLSearchParams(location.search).has('bench');
const probe = { on: false, lap() {} };
const overlay = () => !$('start').hidden || !$('leave').hidden || !$('options').hidden || !$('end').hidden || !$('homeTip').hidden;
// (an online game runs on under the menu and the leave dialog: only the relay stops a shared game; every game runs on
// under the help sheet, help.js)
const running = () => started && !G.over && (online.playing || (!overlay() && !paused()));
input.enabled = () => started && !overlay() && !paused();

/** Start a game on the map and against the opponents chosen in the menu: one AI (the duel, as always), or two to seven,
 *  each for itself or in teams (the seats in team order, this player seat 0), each AI at its own difficulty. */
function newGame() {
  const g = setup(); // (the menu's choices, or the guided first game's)
  stopOnline(); endClaude();
  // A challenge's setup came from someone's link: the sim checks it too (linked.rs) before it is played.
  if (menu.challenge && !menu.tutorial && engine.checkLinked(g)) {
    menu.challenge = null; menu.challenger = ''; started = false; $('end').hidden = true; showMenu('menuHome'); note("That challenge can't be played", true);
    return;
  }
  setSpots(g.spots); // (each player in its spot's color)
  // A plan (play against Claude, claude.js): on the first AI seat against ours; watching, a duel of two AIs, the plan on
  // seat 0 (our people) against Hard (the first AI's people), nobody's orders taken.
  const plan = menu.tutorial ? null : currentPlan();
  if (plan?.spar) Object.assign(g, sparSetup(plan, g.map));
  const races = plan?.watch ? g.races.slice(0, 2) : g.races;
  const foe = g.players > 2 ? g.ai.findIndex((a, s) => s > 0 && a && (!g.teams.length || g.teams[s] !== g.teams[0])) : 1;
  const levels = plan?.spar ? g.diffs : [2, 2];
  const info = { map: { name: g.name, size: g.size }, mapSeed: g.seed, mapKind: g.kind, levels,
    peoples: races.map(r => FACTIONS[r]?.name ?? r) };
  const planned = () => startPlan(plan ? (plan.watch ? 0 : foe) : null, info, !!plan);
  if (plan?.watch) begin(() => { resetGameSeats(g.seed, 2, g.kind, g.side, races, [], [true, true], 0, g.size, levels); planned(); });
  else if (g.players > 2) begin(() => { resetGameSeats(g.seed, g.diff, g.kind, g.side, g.races, g.teams, g.ai, 0, g.size, g.diffs); planned(); });
  else begin(() => { resetGame(g.seed, g.diff, g.kind, g.side, g.race, g.enemyRace, g.size); planned(); });
  const mode = menu.tutorial ? 'tutorial' : menu.challenge ? 'challenge' : 'single';
  if (!plan?.watch) counters.start(startFields(mode, G, engine.MW, g.ai, g.diffs, g.diff), () => G.time);
}

/** An online game: the room's setup, from this side's seat (online.js); its AI seats run in every client's game. */
function newOnlineGame(setup, seat, races) {
  const m = onlineMap(setup);
  menu.tutorial = false; menu.challenge = null; menu.challenger = ''; setSpots(setup.spots); // (a challenge's PLAY THEM LIVE is over once a room plays) // (each player in its spot's color: the room's setup says, alike on every client)
  // (races: a RANDOM seat already drawn, online.js)
  const ai = setup.ai || [], diffs = (setup.diffs || []).map(levelOf), diff = levelOf(setup.diff ?? 1);
  begin(() => resetGameForSeat(m.seed, m.kind, setup.side, races, seat, { teams: setup.teams || [], ai, diff, diffs, size: m.size }));
  counters.start(startFields('online', G, m.size, ai, diffs, diff), () => G.time);
}

function begin(reset) {
  closeHelp(); $('options').hidden = true; ended = false; outSaid = false;
  reset();
  resetLieutenant(!online.playing && !watching());
  // The commander: solo games against the computer only (not online, the guided game, a watched or planned game, the
  // device test); off unless OPTIONS turned it on.
  const solo = !online.playing && !watching() && !menu.tutorial && !BENCH && !currentPlan();
  resetCommander(solo, solo ? { map: setup().map, size: setup().size } : {});
  audio.voice = G.factions[G.me]; // (the announcer speaks in this side's race's voice)
  setSelection([]); ui.groups = {}; fx.list = []; invalidateCard(); resetTools(); resetMemory(); stopGlide();
  renderTerrain();
  // Start over the base: a phone at 1 (the units read), a desktop with the base and the ground round it in its window,
  // both on the map (gl/render.js `startZoom`, `startOn`); the wheel or a pinch zooms.
  cam.zoom = startZoom(); const core = G.bldgs.find(b => b.team === G.me); startOn(core.x + 40, core.y);
  $('end').hidden = true; $('start').hidden = true; started = true; setHint(); gameSound(true); // (the wind bed: on the game's first sound)
  groupHintGame(menu.tutorial); // (one more game on this device's count: the group hint comes back after a few)
  startTutorial(menu.tutorial); // (the guided first game's checklist replaces the opening tip)
  // (the Expedition has no population: a grid for everything it runs, from its Substations)
  if (!menu.tutorial && !watching()) toast(myFaction().grid ? `Mine thorium for energy. Build ${aName(BUILDINGS[myFaction().supply].name)} to expand the grid: energy builds things; the grid keeps them running.`
    : `Mine gold. Build ${aName(BUILDINGS[myFaction().supply].name)} before your population is full.`);
  armLeaveGuard({
    onRestart: () => { closePause(true); giveUp(); newGame(); },
    onLeave: quitToTitle,
    onResume: () => { last = performance.now(); },
  });
}

/** Leave the current game for the title screen (the next back gesture then really leaves the page). */
/** Leaving (or restarting) a game in progress gives it up: a defeat on this device's record (the pause card says so). */
function giveUp() {
  counters.stop(); endCommander('left');
  if (online.playing) { if (started && !G.over) online.net?.leave(); return; } // (an online game: the relay concedes for us at once; not on the vs-AI record)
  const gaveUp = started && !ended && !G.over && !menu.tutorial && !BENCH && !watching();
  endClaude(); // (a planned game left: its summary to the page)
  if (gaveUp) {
    recordResult(false, G.factions[G.me], G.diff);
    engine.concede(); // Leaving or restarting is a terminal order on this tick.
    recordFinished(engine.liveGame(), 'conceded', menu.map);
  }
}
function quitToTitle() {
  disarmLeaveGuard();
  const solo = !online.playing && !menu.tutorial;
  giveUp(); stopOnline(); // (a leaving Net closes itself once its leave is out)
  resetLieutenant(false); resetCommander(false);
  started = false; closePause(); $('end').hidden = true; closeHelp(); $('options').hidden = true; showMenu(solo ? launchPage : 'menuHome');
}

/** A shot fired or a blow struck (the shooter stands at the event's spot, a building at its center): a kind with
 *  muzzle smoke (look.js MUZZLE_SMOKE, the Cannon) leaves its puff at its barrel's mouth, one with a muzzle flash
 *  (MUZZLE_FLASH) flashes at its gun's mouth, and a melee blow glints on its target (MELEE_PUFF: with a puff of dust). */
function muzzle(e) {
  if (!nearView(e.x, e.y)) return;
  const at = (o) => Math.abs(o.x - e.x) < 1 && Math.abs(o.y - e.y) < 1;
  const u = G.units.find(at);
  if (!u) { const b = G.bldgs.find(b => b.done && MUZZLE_FLASH[b.type] && at(b)); if (b) muzzleFlash(e.x, e.y, b.aim, MUZZLE_FLASH[b.type]); return; }
  if (MUZZLE_SMOKE[u.type]) muzzleFx(e.x, e.y, u.face, MUZZLE_SMOKE[u.type]);
  if (MUZZLE_FLASH[u.type]) muzzleFlash(e.x, e.y, u.face, MUZZLE_FLASH[u.type]);
  if (u.d.weapon?.melee) { const t = meleeTarget(u); if (t) { const tier = hitTier(u.d.weapon); const p = meleeHit(u, t, MELEE_PUFF[u.type]); if (tier !== 'light') tierHit(p.x, p.y, tier, null, true, p.feet); } }
  else tierMuzzle(e.x, e.y, u.face, hitTier(u.d.weapon, !!UNITS[shotTarget(u)?.type]?.air), mouthOf(u.type)); // (how hard it hits what it fires at: a heavy or siege gun's big flash)
}
/** What a shooter fires at, as far as the client knows: its order's target, else (held, or guarding) the nearest enemy
 *  in its reach; null when none is known (its flash then goes by its ground damage). The `fire` event names no target. */
function shotTarget(u) {
  if (inReach(u)) return u.task.target;
  let best = null, bd = Infinity;
  for (const o of G.units) { if (!enemies(u.team, o.team) || o.inside || o.dead || !inReach(u, o)) continue; const d = Math.hypot(o.x - u.x, o.y - u.y); if (d < bd) { bd = d; best = o; } }
  return best;
}
/** The walker a shot landed on, if the client has it: the nearest live walker whose body holds the hit's ground point
 *  (the sim lands a shot on its target's point as of that tick; a walker on the move has stepped on by the time the
 *  mirror reads it, so its radius and a tick's stride, not the exact point). None for a flyer's hit (`air` says so), a
 *  building's or a spot's, or a target that fell. */
function struckWalker(e) {
  let best = null, bd = Infinity;
  for (const u of G.units) {
    if (u.dead || UNITS[u.type]?.air) continue;
    const d = Math.hypot(u.x - e.x, u.y - e.y); if (d < bd && d <= u.r + 6) { bd = d; best = u; }
  }
  return best ? best.type : null;
}
/** How hard a shot that landed hits (look.js hitTier): by its shooter's weapon, a unit's or its people's tower's
 *  (a building's shot carries no shooter kind), against what it struck (`air`: a flyer, its air damage); a repairer's
 *  welding (no shot) 'light'. Read from the data each time. */
function shotTier(e) {
  if (!e.proj) return 'light';
  return hitTier(e.by ? UNITS[e.by]?.weapon : BUILDINGS[towerOf(e.people, FACTIONS, BUILDINGS)]?.weapon, !!e.air);
}
/** What a melee blow struck: the unit's target, else (held in place, the sim's Hold: no target in its task) the
 *  nearest enemy in its reach. */
function meleeTarget(u) {
  if (inReach(u)) return u.task.target;
  let best = null, bd = Infinity;
  for (const o of [...G.units, ...G.bldgs]) {
    if (!enemies(u.team, o.team) || o.inside || !inReach(u, o)) continue;
    const d = Math.hypot(o.x - u.x, o.y - u.y); if (d < bd) { bd = d; best = o; }
  }
  return best;
}
/** Turn sim events into client effects. */
function drainEvents() {
  tutorialCombat(G.events);
  for (const [i, e] of G.events.entries()) {
    if (e.t === 'sfx') sfx(e.name);
    else if (e.t === 'placement') placementReceipt(e);
    else if (e.t === 'toast') toast(e.msg, e.bad);
    else if (e.t === 'ping') ping(e.x, e.y, simPingKind(G.events, i));
    else if (e.t === 'burst') { if (nearView(e.x, e.y)) burst(e.x, deathY(e.y, e.unit), e.team === G.me ? ALLY : FOE, e.n); boom(e.x, e.y, e.r, G.factions[e.team], e.unit); if (seen(e)) sfx('boom', e); } // (debris on screen only, where the death plays: a Balloon's up where it flew)
    else if (e.t === 'hit') { const tier = shotTier(e); tierHit(e.x, hitY(e.y, e.air, e.air ? null : struckWalker(e)), tier, impactOf(e)); if (seen(e)) sfx('hit', { ...e, weight: HIT_LOOK[tier].weight }); } // (on a flyer or a walker: up on its body; its look and sound by how hard it hits what it hit)
    else if (e.t === 'fire') { sfx(e.w, e); muzzle(e); }
    else if (e.t === 'cast') { sfx(e.ability, e); castFx(e.x, e.y, e.ability); }
    else if (e.t === 'heal') healFx(e.x, e.y, e.tx, e.ty, e.mend);
    else if (e.t === 'attacked') onAttacked(e);
    else if (e.t === 'commander') commanderAction(e); // (an action the commander announced: visible play)
  }
  G.events.length = 0;
}

/** This side's allies (the other seats of its team). */
const allies = () => G.teams.map((_, s) => s).filter(s => s !== G.me && !enemies(G.me, s));
/** This side's game is over: the game is, or every seat of its team is out (a free-for-all goes on without it). */
const myGameOver = () => G.over || (G.out[G.me] && allies().every(s => G.out[s]));
/** The game's length in whole seconds, as the top bar's clock shows it (cut, not rounded): one time for the end card's
 *  lines and the challenge link it sends. */
const gameSecs = () => Math.floor(G.time);
/** The end card's line under the result: what ended the game, in the sim's words (`G.outWhy`: a seat's last
 *  building fell, or it had nothing left to fight with and no gold to train more, or it conceded). */
function endLine(win) {
  const after = ' after ' + clock(gameSecs()) + '.'; // (m:ss, as the top bar's clock and a challenge say it)
  const mine = allies();
  if (mine.length) { // (a team game: the team's result; online, the friends on it by name)
    const names = online.playing ? mine.map(s => online.names[s]).filter(n => n && n !== 'the AI') : [];
    return `Your team ${win ? 'wins' : 'lost'}${names.length ? ` with ${names.join(' and ')}` : ''}` + after;
  }
  const myWhy = G.outWhy[G.me], helpless = 'could no longer field a fighter';
  if (G.teams.length > 2) { // (free for all, or alone against a team or several: nobody in particular beat this side, nor lost to it)
    return (win ? 'The last one standing' : myWhy === 'conceded' ? 'You conceded' : myWhy === 'helpless' ? `You ${helpless}` : 'Your last building fell') + after;
  }
  // A duel: online, the other side has a name (a friend's, as typed in the lobby). "Conceded" is said only of an enemy.
  const them = online.playing ? online.names[foes()[0]] || '' : '';
  if (G.conceded === G.me) return (them ? `You conceded to ${them}` : 'You conceded') + after;
  if (G.conceded >= 0) return `${them || 'The enemy'} conceded` + after;
  if (win) return (G.outWhy[foes()[0]] === 'helpless' ? `${them || 'The enemy'} ${helpless}` : `${them ? them + "'s" : 'Their'} last building fell`) + after;
  return (myWhy === 'helpless' ? `You ${helpless}` : `Your last building fell${them ? ' to ' + them : ''}`) + after;
}

function endGame() {
  resetLieutenant(false);
  endCommander(G.outWhy[G.me] === 'conceded' || G.conceded === G.me ? 'conceded' : G.over && G.winner === G.teams[G.me] ? 'won' : 'lost');
  const watched = watching(); endClaude(); // (a planned game's summary to the page)
  closePause(); setSelection([]); updateHud(); // (a console frozen mid-"Training" would sit under the result)
  const win = G.over && G.winner === G.teams[G.me]; // (the winner is a team; out of a game that goes on: lost)
  $('result').textContent = watched && !G.over ? 'TIME' : win ? 'VICTORY' : 'DEFEAT'; $('result').className = win ? 'win' : 'lose'; // (a watched game at its cap: nobody won)
  $('endSub').textContent = endLine(win);
  const map = online.playing ? onlineMap(online.setup) : setup();
  $('endMap').innerHTML = `<b>${map.name}</b>: ${MAP_KINDS[map.kind].story}`; // the map's secret, told at the end
  $('btnAgain').textContent = online.playing ? 'LEAVE ROOM' : 'NEW GAME'; // (online: this room, and its rematch, are left)
  $('btnAgain').title = online.playing ? 'Back to the menu: out of this room' : 'Back to the menu, for another map or opponent';
  // A game against the computer, won or lost (not conceded): its challenge link, with the result (after a challenge's:
  // theirs beside it).
  const conceded = G.outWhy[G.me] === 'conceded' || G.conceded === G.me;
  const solo = !online.playing && !BENCH && !watched && !menu.tutorial && !conceded, secs = Math.max(1, gameSecs()); // (the line above's time, to the second)
  showShare(solo ? playedChallenge(win, secs) : null, solo && !!menu.challenge);
  $('endVs').hidden = !(solo && menu.challenge);
  $('endVs').textContent = solo && menu.challenge ? versus(win, secs, menu.challenge, menu.challenger) : ''; // (only the result and the time)
  if (online.playing) online.net?.over(); // (the relay stops the clock once both games are over)
  rematchButton(theyWant(), online.rematch);
  disarmLeaveGuard();
  $('end').hidden = false; queueMicrotask(() => ($('btnChallenge').classList.contains('big') ? $('btnChallenge') : $('btnRematch')).focus()); sfx(win ? 'done' : 'boom'); gameSound(false); // (the wind fades out under the result)
  const result = G.outWhy[G.me] === 'conceded' || G.conceded === G.me ? 'conceded' : win ? 'won' : 'lost';
  counters.end(result);
  if (!online.playing && !menu.tutorial && !BENCH && !watched) {
    recordResult(win, G.factions[G.me], G.diff);
    recordFinished(engine.liveGame(), result, map.map);
  }
}
/** The end card's REMATCH: alone, the same game again; online, another in the same room once the others want it too
 *  (`theyWant`: someone else does; `iWant`: this side asked), and none once someone has left. */
let theyWantRematch = false;
function rematchButton(theyWant, iWant) {
  const b = $('btnRematch'); theyWantRematch = theyWant;
  b.hidden = online.playing && (online.gone.size > 0 || online.dead);
  b.textContent = !online.playing ? 'REMATCH' : iWant ? 'WAITING…' : theyWant ? 'REMATCH?' : 'REMATCH';
  b.classList.toggle('on', online.playing && theyWant && !iWant); // (they asked: the button calls)
  b.classList.toggle('wait', online.playing && iWant); // (asked: a quiet button, a tap takes it back)
  b.title = !online.playing ? 'The same map and opponent again' : iWant ? 'Tap again to take it back' : 'Another game in this room, once everyone wants one';
}

// ---- screens ----
$('btnAgain').addEventListener('click', () => { const solo = !online.playing && !menu.tutorial; $('end').hidden = true; started = false; if (online.playing) online.net?.leave(); stopOnline(); showMenu(solo ? launchPage : 'menuHome'); }); // back to the menu: a new map, or the same opponent again (online: the room is left, and the friend told)
$('btnRematch').addEventListener('click', () => { sfx('select'); if (online.playing) rematchButton(theyWantRematch, wantRematch()); else { enterFullscreen(); newGame(); } }); // (alone: full screen again on a touch screen, as START; online, READY does) the same map, seed, races and difficulty; online, another game in the room
initLeaveDialog(); initTools(); initShare(); initLieutenant(); initCommander();
initPause();
/** What the menu (menu.js) and the lobby (online.js) call, through src/boot.js, once this module has loaded. */
export const game = {
  newGame, newOnlineGame, quitToTitle, syncOptions: () => { syncLieutenant(); if (started) syncCommander(); }, started: () => started, // (in a game: a new version waits, src/boot.js)
  room: () => { counters.stop(); $('end').hidden = true; started = false; }, // (a rematch: from the end card back to the room)
  pause: roomPaused, resume: roomResumed, // (a room pause: the pause card on every side)
  rematch: (they, iWant) => {
    if ($('end').hidden) return; // (the end card reads the room's wishes when it comes up)
    if (they && !theyWantRematch && !iWant) toast(wantLine());
    rematchButton(they, iWant);
  },
};
// Online, a hidden desktop tab gets no frames, so its turns run from a slow timer instead (online.js wakes the socket of
// a page that comes back into view).
setInterval(() => {
  if (!document.hidden || !started) return;
  // Chromium may suspend animation frames on another batch worker's page.
  if (!online.playing) {
    if (running() && sparFrame()) {
      drainEvents();
      finishGameIfDue();
    }
    return;
  }
  const waiting = online.net.pump(); // (also after the game: heartbeats, for a rematch)
  if (G.over) return;
  for (let i = 0; i < waiting && advance(); i++) online.net.ticked(); // (mirrored once, below)
  drainEvents();
}, 250);
initHelp(() => !!myFaction().grid, gamePaused); // the ? and the pause card's HOW TO PLAY (help.js)

// ---- loop ----
let last = performance.now(), acc = 0, hudTimer = 0, ended = false, outSaid = false, drawn = -Infinity;
function finishGameIfDue() {
  if (started && !ended && (myGameOver() || watchCapped())) { ended = true; drainEvents(); endGame(); } // (a watched game ends at its cap too) // (once a game: `ended` resets in newGame)
  else if (started && !ended && G.out[G.me] && !outSaid) { outSaid = true; toast('You are out: your team fights on', true, true); } // (an ally still in: watch it)
}
function loop(now) {
  if (probe.on) probe.lap('start', now);
  const el = Math.min(0.1, (now - last) / 1000); last = now;
  if (input.enabled()) camKeys(el);
  if (running() && sparFrame()) {
    acc = 0; drainEvents();
  } else if (running()) {
    acc += el; let n = 0;
    // Online: the relay's turns in, our orders out; behind by more than a few ticks, run faster to catch up.
    const waiting = online.playing ? online.net.pump() : 0, max = waiting > 9 ? 30 : 5;
    while ((acc >= DT || n < waiting - 9) && n++ < max) {
      if (!advance()) { acc = Math.min(acc, DT); break; } // (its turn is not in yet; the client's mirror of the world catches up once, after the steps)
      acc = Math.max(0, acc - DT); if (online.playing) online.net.ticked(); // (catch-up steps are not charged to the clock)
    }
    if (acc > DT * 5) acc = 0;
    mirror(); // (this frame's ticks into G, once)
    if (probe.on) probe.lap('steps');
    drainEvents();
  }
  pumpClaude(); // (a planned game's check-ins to an embedding page: claude.js)
  // Checked every frame, not only while running: the game can end between frames too.
  if (online.playing && G.over) online.net?.pump(); // (the game is over, the room is not: still here, for a rematch)
  finishGameIfDue();
  updateFx(el);
  if (started) commanderFrame(now); // (the commander's turns, its camera and its drawn cursor)
  if (probe.on) probe.lap('events');
  // At most 60 frames a second (a 120 Hz phone would draw every frame twice as often for nothing: the world moves 30
  // times a second), and 20 under a card that stops the game (pause, leave, help, end).
  const draw = started && now - drawn >= (running() ? 12 : 50);
  if (draw) { drawn = now; render(commanderSel(ui.sel), commanderGhost(ui.place), drag); }
  if (probe.on) probe.lap('render', draw);
  // The screen kept awake while a game runs in view (single player, online, the guided game, the commander's): not
  // paused, not under a card, not over, not at the menu (src/client/wake-lock.js `screenAwake`). The page hidden, no
  // frames come, and wake-lock.js lets the lock go itself.
  hudTimer += el; if (hudTimer > 0.12) { hudTimer = 0; wake.set('game', screenAwake({ started, over: G.over, card: overlay(), paused: paused() })); if (started) { updateHud(); updateClock(); updateTools(); updateLieutenant(); updateCommander(); updateTutorial(); } }
  if (probe.on) probe.lap('end');
  requestAnimationFrame(loop);
}

new ResizeObserver(resize).observe(document.getElementById('stage'));
// A handle for debugging in the console and for scripted playtests (single player: nothing here is secret).
window.endfall = { G, map: engine.map, ui, cam, view, get zoomMin() { return zoomLimit(); }, get startZoom() { return startZoom(); }, toWorld, centerOn, setResources, engine, cardItems, online, teamLayers, drawOrder, effects: effectsShown, dying: dyingShown, sites: sitesShown, ground: groundShown, shake: shakeNow, rangeShown, targetsMarked, ghostHeadShown, rallyShown, unitTop, bldgArtTop, seatTint, spotTint, portrait, fog: showFog, bars: showBars, sound: audio, renderSfx,
  // Tools only (the trailer, tools/trailer): each seat's color by board spot (look.js setSpots: [1, 0] paints our seat
  // in seat 1's color and seat 1 in ours), the pieces drawn again in them.
  paint: (spots) => { setSpots(spots); renderTerrain(); },
  // Tests only: a board on Customize, gaps the editor cannot make too (menu.js boardScene).
  board: boardScene,
  draw: () => { updateHud(); updateClock(); updateTools(); render(ui.sel, ui.place, drag); },
  commander: () => commanderShown(), // (what the commander shows now: tests read it; the plan itself is engine.planStatus())
  commanderPin, // (a scene set up for a screenshot: the commander's cursor resting at a world point)
  hud: () => updateHud(), // (the console and the card for the selection now, nothing drawn on the map: the tests' reads of the HUD, which queue no GPU work) // (tools/view-capture.mjs: one frame now; under a held clock the same instant again)
  skip: (seconds) => { for (let i = 0; i < seconds * 30 && !G.over; i++) step(DT); },
  // What a device check reads back (tools/devices, the cross-engine e2e): sound, full screen, the page's errors.
  // `fullscreenEnabled`: whether the page may go full screen at all (the browser's word: not on iPhone Safari);
  // `pageFullscreen`: whether the game takes it there (screen.js `pageFullscreenWorks`: not on iPad or iPhone).
  status: () => ({ audio: audioState(), muted: audio.muted, fullscreen: isFull(), fullscreenEnabled: !!(document.fullscreenEnabled || document.webkitFullscreenEnabled), pageFullscreen: pageFullscreenWorks, errors: (window.endfallErrors || []).slice() }) };
bindInput(); resize(); requestAnimationFrame(loop);
if (BENCH) import('./client/bench.js').then(b => b.initBench(probe, { begin, running, started: () => started, stop: () => { started = false; gameSound(false); disarmLeaveGuard(); } }))
  .catch(e => toast(`The device test could not load: ${e.message}`, true)); // (the menu stays: the game itself works)
