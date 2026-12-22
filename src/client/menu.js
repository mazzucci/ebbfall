// The start menu, a page of its own: first the two modes (single player, PLAY A FRIEND: friend.js, a challenge to send
// or online.js's rooms, where a relay is known), How to play, About (a page: who made it, the source, the version), PLAY OFFLINE (offline.js), TUTORIAL (the
// guided game: always there, a small button beside OPTIONS; one menu for everyone, Stelian, Nov 20: a player who knows
// the genre is not pushed at a tutorial) and the record.
// Single player opens a remembered Simple duel. Customize edits a temporary board for this visit.
// A setup link opens Simple, a challenge its own screen (friend.js), a plan its board, and a room link the lobby.
// Send a challenge (PLAY A FRIEND) opens Simple and Customize in its own mode (`menu.sending`): PLAY IT FIRST plays the
// game (its end card sends it, share.js), SEND NOW sends it at once, not played.
// Back keeps a custom draft for this visit. New game returns to the setup that launched the game.
import { clearSparParams, sparParams, sparSetup } from './sparring.js';
import { initBasic } from './basic.js';
import { takeBasicLink } from './basic-link.js';
import { mapPreview, ready } from '../engine/index.js';
import { $ } from './ui.js';
import { sfx, gameSound } from './audio.js';
import { enterFullscreen, releaseLandscape } from './screen.js';
import { store } from './store.js';
import { initOffline } from './offline.js';
import { initFeedbackLinks } from './feedback.js';
import { MAPS, DEFAULT_MAP, RANDOM_KINDS, mapName, startsOf, fits, fitMap, mapLabel, mapById, retiredMap } from './maps.js';
import { PARAM, encode, fromSetup } from './challenge.js';
import { byHash } from './firstname.js';
import { initFriend, takeChallenge } from './friend.js';
import { shareChallenge } from './share.js';
import { showShareAs } from './shareas.js';
import { PARAM as PLAN, WATCH, SEED, fromSearch, line as planLine } from './plan.js';
import { initClaude, currentPlan, clearPlan } from './claude.js';
import { RACES, legacyRows, startSetup, oneTeam, seatColor, seatName, newAi, canRemove, removeAt, sideChoices, sideColor, filled, firstEmpty, tokenEl, emptySpot, seatSheet, sheetDialog, narrow } from './seats.js';

const defaultMap = mapById(DEFAULT_MAP);

/** `board`: the eight spots, null when empty, you in spot 0, the AIs in others ({ race ('random' too), side number
 *  `team`, an AI's `diff` }); `players`: how many (2 to 8). Drawn at START GAME, in seat order (seats.js `arrange`: your
 *  side first, you first): `races` (a RANDOM one drawn), `ai`, `teams` (an id per seat, empty: free for all), `diffs`
 *  (each AI's; empty: all at `diff`), `diff`, the hardest AI's (the record's), and `spots`, each seat's spot (its
 *  color); `race`, `enemyRace`: seat 0's and seat 1's (a duel's two). */
export const menu = { challenge: null, challenger: '', sending: false, tutorial: false, diff: 0, seed: defaultMap.seed, kind: defaultMap.kind, map: DEFAULT_MAP, name: defaultMap.name, size: defaultMap.size, side: 0, race: 'humans', enemyRace: 'humans', board: [], players: 2, races: ['humans', 'humans'], ai: [false, true], teams: [], diffs: [], spots: [] };
/** A race for this game: the one chosen, or either at random. */
const draw = (k) => (k === 'random' ? RACES[Math.random() < 0.5 ? 0 : 1] : k);
/** A seed alone selects the first random map with fixed starts. */
const urlSeed = ((q) => (q.has('plan') || q.get('spar') === '1' ? null : q.get('seed')))(new URLSearchParams(location.search)); // (with a plan, the game's own seed: plan.js)
/** An explicit retired map resolves to the default, including when a seed is supplied. */
const mapParam = new URLSearchParams(location.search).get('map');
const urlMap = /^\d{1,3}$/.test(mapParam) ? (mapById(+mapParam)?.id ?? (retiredMap(+mapParam) ? DEFAULT_MAP : null)) : null;

let mapNotice = '', mapNoticeTimer;

/** Pick map `i`; the random one draws a new seed and a hidden character each time it is chosen or played.
 *  (A challenge's map, seed and starts are its own: picking one makes the setup the player's.) */
function choose(i) {
  mapNotice = ''; clearTimeout(mapNoticeTimer);
  const m = mapById(i);
  menu.challenge = null; menu.map = i; menu.size = m.size;
  menu.side = urlSeed !== null ? 0 : (Math.random() * 2 ** 32) >>> 0;
  if (!m.random) Object.assign(menu, { seed: m.seed, kind: m.kind, name: m.name });
  else if (urlSeed !== null) Object.assign(menu, { seed: (+urlSeed) >>> 0, kind: m.kind ?? 0, name: mapName((+urlSeed) >>> 0) });
  else { const seed = (Math.random() * 1e9) >>> 0; Object.assign(menu, { seed, kind: m.kind ?? Math.floor(Math.random() * RANDOM_KINDS), name: mapName(seed) }); }
}

export function mapSelect(sel, players, on, pick) {
  // A linked game or restored room can be on a map the picker no longer offers.
  const legacy = mapById(on)?.replacement !== undefined;
  const key = legacy ? `${players}/${on}` : String(players);
  if (sel.dataset.key !== key) {
    const shown = MAPS.map(m => m.id);
    sel.replaceChildren(...shown.map((i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = mapLabel(i); o.disabled = !fits(i, players); return o; }));
    if (legacy) {
      const current = new Option(mapLabel(on), String(on));
      current.hidden = current.disabled = true;
      sel.add(current);
    }
    sel.dataset.key = key;
  }
  if (sel.value !== String(on)) sel.value = String(on);
  sel.onchange = () => { sfx('select'); pick(+sel.value); };
}
function renderMaps() {
  mapSelect($('mapSel'), menu.players, menu.map, (i) => {
    choose(i); renderMaps(); renderNote();
  });
  drawPreview($('mapPreview'), menu.map, menu.seed, menu.kind);
}

// The board: eight fixed spots (seats.js), YOU in the first, an AI in any other, each with its color (its own in the
// game), its race, level and side; the lowest empty spot a dashed + AI (a new AI on a team of its own), the rest faint.
// A token opens its seat's sheet: race, an AI's level and side, REMOVE (not the last enemy). The spots never move; a
// player removed, the AIs after it move up a spot each and the sides are numbered again without the gap (seats.js
// `removeAt`). Everyone on one side: START GAME waits, and says why. More players than the map has starts: the
// smallest map that seats them instead, in the list, with no note (a line that came and went moved START GAME).
export let launchPage = 'menuBasic';

let editing = -1, sheet = null;
function setBoard(board) {
  menu.challenge = null;
  menu.board = board; menu.players = filled(board).length;
  mapNotice = ''; clearTimeout(mapNoticeTimer);
  if (!fits(menu.map, menu.players)) {
    choose(fitMap(menu.map, menu.players));
    mapNotice = `${mapById(menu.map).name} fits ${menu.players} players.`;
    mapNoticeTimer = setTimeout(() => { mapNotice = ''; renderNote(); }, 4000);
  }
  renderMaps(); // (the list: which maps seat them)
  renderSeats(); sfx('select');
}
/** The footer's note: why START GAME waits, or the plan it plays. */
function renderNote() {
  const plan = currentPlan(), lines = [mapNotice, plan && (plan.spar ? `SPARRING · ${plan.spar.faction} vs ${plan.spar.opponent}` : planLine(plan.watch))].filter(Boolean);
  $('soloNote').textContent = oneTeam(menu.board) ? 'Everyone is on one team' : lines.join(' · ');
}
/** A spot's player as the board shows it (seats.js `tokenEl`'s view). */
const viewOf = (board, i) => ({ name: seatName(i), race: board[i].race, diff: i ? board[i].diff : null, side: board[i].team, sideColor: sideColor(board, board[i].team), me: !i });
function renderSeats() {
  const board = menu.board, box = $('soloBoard'), short = narrow.matches, free = firstEmpty(board);
  const focus = document.activeElement?.closest?.('#soloBoard') ? document.activeElement.dataset.k : null; // (kept on a redraw)
  const add = () => { // (the focus goes to the new token)
    const had = box.contains(document.activeElement); setBoard(board.map((r, i) => (i === free ? newAi(board) : r)));
    if (had) box.querySelector(`[data-k="tok${free}"]`)?.focus();
  };
  box.replaceChildren(...board.map((r, i) => (r ? tokenEl(viewOf(board, i), seatColor(i), { short, on: i === editing, onOpen: () => openSheet(i), k: `tok${i}` })
    : emptySpot(i === free ? [{ label: '+ Computer', title: 'A computer player on a team of its own', k: 'add', on: add }] : []))));
  if (focus) box.querySelector(`[data-k="${focus}"]`)?.focus();
  $('btnStart').disabled = $('btnSoloSend').disabled = oneTeam(board);
  renderNote(); renderSheet();
}
function openSheet(i) { editing = i; renderSeats(); sfx('select'); $('soloSheet').querySelector('.chips .on')?.focus(); }
function closeSheet(focusOn = editing) {
  if (editing < 0) return;
  editing = -1; renderSeats();
  ($('soloBoard').querySelector(`[data-k="tok${focusOn}"]`) || $('btnStart')).focus();
}
/** The open seat's sheet (none: closed), redrawn after each change with the focus where it was. */
function renderSheet() {
  sheet ||= sheetDialog($('soloSheet'));
  const i = editing, board = menu.board;
  if (i < 0 || !board[i]) { sheet.close(); return; }
  const host = $('soloSheet'), focus = host.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const set = (k, v) => setBoard(board.map((r, j) => (j === i ? { ...r, [k]: v } : r))), r = board[i];
  sheet.show(seatSheet(viewOf(board, i), seatColor(i), {
    sub: i ? 'computer player' : 'your seat', team: r.team, sides: sideChoices(board), onDone: () => closeSheet(),
    onRace: (v) => set('race', v), onSide: (v) => set('team', v), ...(i ? { onDiff: (v) => set('diff', v) } : {}),
    buttons: canRemove(board, i) ? [{ label: 'REMOVE', title: `Remove ${seatName(i)}`, k: 'remove', ghost: true, on: () => { editing = -1; setBoard(removeAt(board, i)); ($('soloBoard').querySelector('[data-k="add"]') || $('btnStart')).focus(); } }] : [],
  }), () => closeSheet());
  if (focus) (host.querySelector(`[data-k="${focus}"]`) || host.querySelector(`[data-k^="${focus.split(':')[0]}:"].on`) || host.querySelector('[data-k="done"]')).focus();
}
narrow.addEventListener?.('change', () => { if (menu.board.length) renderSeats(); });

// One pixel per terrain tile. Mines keep their gold footprint; a pale, dark-rimmed
// circle marks every possible start, including empty seats.
const terrainRGBA = [0x41573e, 0x92958c, 0xffe181, 0x41573e, 0x41573e, 0x54939a, 0x325a80]
  .map(rgb => [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255]);
let simReady = false;
ready.then(() => { simReady = true; if (!$('start').hidden) renderMaps(); }, () => {});
export function drawPreview(cv, i, seed, kind) {
  const g = cv.getContext('2d'), m = mapById(i), n = m.size;
  cv.width = n; cv.height = n;
  cv.toggleAttribute('data-random', !!m.random);
  cv.title = m.random ? 'A new map every time' : m.name;
  cv.setAttribute('aria-label', m.random ? 'Random map, generated at game start' : m.name + ' terrain, mines and possible starts');
  if (m.random || !simReady) {
    g.fillStyle = '#2a3442'; g.fillRect(0, 0, n, n);
    if (m.random) {
      g.fillStyle = '#aebbcb'; g.font = `bold ${n * 0.5}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('?', n / 2, n * 0.40);
      g.font = `bold ${n * 0.13}px sans-serif`; g.fillText('Random', n / 2, n * 0.74);
    }
    return;
  }
  const tiles = mapPreview(seed, kind, n), img = g.createImageData(n, n);
  for (let t = 0; t < tiles.length; t++) img.data.set(terrainRGBA[tiles[t]], t * 4);
  g.putImageData(img, 0, 0);
  for (const { tx, ty } of startsOf(tiles, n, n)) {
    g.beginPath(); g.arc(tx, ty, n / 44, 0, Math.PI * 2);
    g.fillStyle = '#bcf8df'; g.fill();
    g.lineWidth = 1; g.strokeStyle = '#29483e'; g.stroke();
  }
}

export function initMenu({ onStart }) {
  const url = new URL(location.href);
  const linked = takeBasicLink(url);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  const duel = initBasic(linked);
  // Explicit map and seed URLs select Advanced maps.
  const urlBoardMap = urlMap ?? (urlSeed !== null ? MAPS.find(m => m.random).id : null);
  const defaultBoardMap = mapById(Number(store.get('map')))?.replacement ?? DEFAULT_MAP;
  let boardMap = linked ? DEFAULT_MAP : urlBoardMap ?? defaultBoardMap;
  let draft = null;
  function resetDuel(map) {
    menu.board = duel(); menu.players = 2;
    choose(map);
  }
  resetDuel(DEFAULT_MAP);
  if (linked) page('menuBasic');
  $('btnTutorial').addEventListener('click', () => { sfx('select'); enterFullscreen(); menu.tutorial = true; onStart(); });
  /** The game a page's choices make, seated (each draws our starting base: a random map, RANDOM races, one per seat);
   *  false while everyone is on one side. A challenge keeps its seed and starts. */
  seat = (at) => {
    if (at === 'menuBasic') {
      clearPlan(); resetDuel(DEFAULT_MAP);
    } else {
      if (oneTeam(menu.board)) return false;
      if (!menu.challenge) choose(menu.map);
    }
    Object.assign(menu, startSetup(menu.board, draw)); // (the record counts a game at its hardest AI's level: `diff`)
    menu.race = menu.races[0]; menu.enemyRace = menu.races[1];
    return true;
  };
  launch = (at) => {
    if (!seat(at)) return;
    launchPage = at;
    sfx('select'); enterFullscreen(); menu.tutorial = false;
    onStart();
  };
  const start = (event) => launch(event.currentTarget.closest('.page').id);
  $('btnStart').addEventListener('click', start);
  $('btnBasicPlay').addEventListener('click', start);
  // SEND NOW: the page's game, seated as PLAY IT FIRST would seat it, sent without a result.
  const sendNow = (event) => {
    if (!seat(event.currentTarget.closest('.page').id)) return;
    sfx('select');
    const c = fromSetup(menu, 'none');
    if (c) shareChallenge(c, 'now');
  };
  $('btnSendNow').addEventListener('click', sendNow);
  $('btnSoloSend').addEventListener('click', sendNow);
  const navigate = (id, focus) => {
    sfx('select'); page(id);
    $(id).querySelector(focus).focus({ preventScroll: true });
  };
  $('btnSolo').addEventListener('click', () => { setSending(false); navigate('menuBasic', 'h2'); });
  $('btnCustomize').addEventListener('click', () => {
    if (draft) {
      menu.board = draft.board; menu.players = filled(draft.board).length;
      choose(draft.map);
    } else resetDuel(boardMap);
    renderMaps(); renderSeats();
    navigate('menuSolo', 'h2');
  });
  $('btnSoloBack').addEventListener('click', () => {
    if (!menu.challenge && !currentPlan()) draft = { board: menu.board, map: menu.map };
    boardMap = defaultBoardMap;
    clearPlan(); resetDuel(DEFAULT_MAP);
    navigate('menuBasic', '#btnCustomize');
  });
  $('btnBasicBack').addEventListener('click', () => {
    if (!menu.sending) { navigate('menuHome', '#btnSolo'); return; }
    setSending(false); navigate('menuFriend', '#btnSendChallenge');
  });
  // (Learn more: the docs home, from the first page's footer line, in a new tab: index.html #menuLinks; beside it,
  // Send feedback, and the help sheet's, to the docs' form with this copy's details: feedback.js)
  const build = typeof __SIM_BUILD__ === 'string' ? __SIM_BUILD__ : 'dev';
  showStamp(build);
  initFeedbackLinks(build);
  initFriend(); takeChallenge(); // (PLAY A FRIEND's page; a challenge link: its own screen, friend.js)
  const plan = takePlan();
  if (plan && !menu.challenge) choose(urlBoardMap ?? DEFAULT_MAP);
  if (plan?.spar) {
    const { races, diffs } = sparSetup(plan, menu.map);
    menu.board = legacyRows({ race: races[0], enemy: races[1], diff: diffs[1], players: 2 });
  }
  initClaude({ plan, build }); // (a plan link, and an embedding page's channel: claude.js)
  renderMaps(); renderSeats();
  initOffline(build); // PLAY OFFLINE (offline.js)
}

/** A plan link (`?plan=CODE`, `&watch=1`): the plan for this visit's games (null: none), the single-player page opened;
 *  the parameters leave the address once read (good or not). */
function takePlan() {
  const q = new URLSearchParams(location.search);
  if (!q.has(PLAN) && !q.has('spar')) return null;
  const p = fromSearch(location.search);
  clearSparParams(q);
  q.delete(PLAN); q.delete(WATCH); q.delete(SEED); history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
  if (p) page('menuSolo');
  return p;
}
/** The challenge of the game just played (the menu's setup, as START GAME seated it), `won` or lost in `secs`, or null
 *  (the guided game). */
export const playedChallenge = (won, secs) => (menu.tutorial ? null : fromSetup(menu, won ? 'won' : 'lost', secs));
/** Tests and tools only (main.js's debug handle): board `spots` on Customize, gaps the editor cannot make too, on map
 *  `map` (a scene to set up; a challenge link opens its own screen now). */
export function boardScene(spots, map = DEFAULT_MAP) {
  setSending(false); choose(map);
  menu.board = Array.from({ length: 8 }, (_, i) => spots[i] ?? null); menu.players = filled(menu.board).length;
  renderMaps(); renderSeats(); page('menuSolo'); $('start').hidden = false;
}
/** Seat (`seat`) and start (`launch`) the game of page `at` (initMenu sets them). */
let seat = () => false;
export let launch = () => {};
/** Send a challenge's mode on Simple and Customize (or off): PLAY IT FIRST and SEND NOW in their footers, their titles. */
export function setSending(on) {
  menu.sending = on;
  for (const id of ['btnSendNow', 'btnSoloSend']) $(id).hidden = !on;
  for (const id of ['basicShareAs', 'soloShareAs']) showShareAs($(id), on); // (whose name the link carries, shareas.js)
  // (a tap in the menu calls a waiting start off first, its LOADING… gone, boot.js; a game that could not load keeps RELOAD)
  for (const id of ['btnBasicPlay', 'btnStart']) if ($(id).textContent !== 'RELOAD') $(id).textContent = on ? 'PLAY IT FIRST' : 'Play';
  $('basicTitle').textContent = on ? 'Send a challenge' : 'Choose your side';
  const solo = $('menuSolo').querySelector('h2'); solo.dataset.plain ??= solo.textContent; // (Customize's own title, index.html)
  solo.textContent = on ? 'SEND A CHALLENGE' : solo.dataset.plain;
  $('start').classList.toggle('sending', on);
}
/** Where a reload should land while a challenge is set (the player has not changed it): its link (an update of the game
 *  reloads the menu: src/boot.js), else ''. */
export function pendingChallenge() {
  const plan = currentPlan();
  if (!menu.challenge && !plan) return '';
  const q = new URLSearchParams(location.search); // (the address's other parameters kept: ?seed=, ?relay=)
  if (menu.challenge) q.set(PARAM, encode(menu.challenge));
  if (plan?.spar) for (const [key,value] of Object.entries(sparParams(plan.spar))) q.set(key,value);
  if (plan) { q.set(PLAN, plan.code); if (plan.watch) q.set(WATCH, '1'); if (plan.seed !== null && plan.seed !== undefined) q.set(SEED, String(plan.seed)); }
  return `${location.origin}${location.pathname}?${q}${menu.challenge && menu.challenger ? byHash(menu.challenger) : location.hash}`;
}

/** The menu's choices, or the tutorial's fixed Easy duel on Dust Quarter. */
export function setup() {
  if (!menu.tutorial) return { ...menu };
  return {
    ...menu, map: DEFAULT_MAP, diff: 0, seed: defaultMap.seed, kind: defaultMap.kind, name: defaultMap.name, size: defaultMap.size, side: 0,
    players: 2, race: 'vael', enemyRace: 'humans', races: ['vael', 'humans'],
    ai: [false, true], teams: [], diffs: [], spots: [],
  };
}

export function page(id) {
  for (const p of document.querySelectorAll('#start .page')) p.hidden = p.id !== id;
}
/** Back to the menu: its first page, or `at` (after a game against the AI: the single player page, one tap from the next). */
export function showMenu(at = 'menuHome') { gameSound(false); renderMaps(); renderSeats(); page(at); $('start').hidden = false; releaseLandscape(); } // (the wind out: a game's only; an installed app: the menu turns with the phone again)

// The player's record on this device, per race and difficulty: [won, lost] (the race played: a Random one's draw).
// Kept, not shown (owner, 2026-11-04: the first page shows the game, not a tally).
const records = () => { try { const r = JSON.parse(store.get('record')); return r && typeof r === 'object' ? r : {}; } catch { return {}; } };
const tally = (r, k) => Array.isArray(r[k]) && r[k].length === 2 ? r[k].map(n => +n || 0) : [0, 0]; // (whatever else is stored)
/** Count a finished game for the race and difficulty it was played at. */
export function recordResult(win, race, diff) {
  const r = records(), k = `${race}:${diff}`, [w, l] = tally(r, k);
  r[k] = win ? [w + 1, l] : [w, l + 1]; store.set('record', JSON.stringify(r));
}
/** The build stamp at the foot of the first page: the last game update (vite.config.js: the newest commit that changed
 *  what ships, not a CI one) and its date, in the player's own locale and time zone ("Updated Nov 4, 2026 · b8f7b2d";
 *  "dev" without git): an old copy (a cache) tells itself from the latest deployment. Its title, and `data-build`, add
 *  the Version (`build`: the sim's build, which online play compares). */
function showStamp(build) {
  const commit = typeof __COMMIT__ === 'string' ? __COMMIT__ : 'dev', short = commit === 'dev' ? 'dev' : commit.slice(0, 7);
  const at = typeof __COMMIT_DATE__ === 'string' && __COMMIT_DATE__ ? new Date(__COMMIT_DATE__) : null;
  const date = at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const stamp = $('buildStamp');
  stamp.textContent = short === 'dev' || !date ? 'dev' : `Updated ${date} · ${short}`;
  stamp.title = short === 'dev' || !date ? `Version ${build}` : `The last game update: ${date}, commit ${short}. Version ${build}`;
  stamp.dataset.build = build;
}
