// The start menu, a page of its own: first the two modes (single player, multiplayer: online.js's lobby, where a relay
// is known), How to play, About (a page: who made it, the source, the version), PLAY OFFLINE (offline.js), TUTORIAL (the
// guided game: always there, a small button beside OPTIONS; one menu for everyone, Stelian, Nov 20: a player who knows
// the genre is not pushed at a tutorial) and the record.
// Single player remembers which setup view the player chose. Basic offers a duel or plays the saved match.
// Customize opens the board with eight spots, the races, teams, AI levels and the map. Both start the same game.
// A setup link opens the basic view, a challenge or plan opens Customize, and a room link opens the lobby.
// The maps (maps.js): fixed ones with made-up names and hidden characters (the default is the standard map at 96x96,
// the others are surprises to discover in play), and a random map generated each time; the end screen tells the story.
// The 64x64 maps are hidden: never listed, never a fallback (a saved one opens the default); a challenge link naming
// one plays it, listed while it is the map chosen.
// The board (races, sides, levels) and the map are remembered on this device. A challenge link (`?vs=`, SHARE after a
// victory: challenge.js) opens the single-player page on its setup, its seed and starts too, with a line that says so;
// it is not remembered: the player's own saved setup is back on the next visit, and the first change to the board or
// the map makes the setup theirs (saved, as every change is) and the challenge an ordinary game. A plan link (`?plan=`,
// play against Claude: plan.js, claude.js) sets the AI's plan for the games of this visit (its first enemy AI seat
// plays it, on Hard; `&watch=1`: the person watches it play the built-in Hard), with a line that says so; not saved.
import { initBasic } from './basic.js';
import { takeBasicLink } from './basic-link.js';
import { mapPreview, ready } from '../engine/index.js';
import { $ } from './ui.js';
import { sfx, gameSound } from './audio.js';
import { enterFullscreen, releaseLandscape } from './screen.js';
import { store } from './store.js';
import { initOffline } from './offline.js';
import { initOptions } from './options.js';
import { initFeedbackLinks } from './feedback.js';
import { MAPS, DEFAULT_MAP, RANDOM_KINDS, MAX_PLAYERS, mapName, mapNoteOf, fits, fitMap, offered, mapLabel, seatsOf, teamList } from './maps.js';
import { PARAM, decode, encode, fromSetup, mapOf, line } from './challenge.js';
import { PARAM as PLAN, WATCH, SEED, fromSearch, line as planLine } from './plan.js';
import { initClaude, currentPlan } from './claude.js';
import { RACES, startSetup, legacyRows, oneTeam, validRows, seatColor, seatName, newAi, canRemove, removeAt, sideChoices, sideColor, filled, firstEmpty, tokenEl, emptySpot, seatSheet, sheetDialog, narrow } from './seats.js';


/** `board`: the eight spots, null when empty, you in spot 0, the AIs in others ({ race ('random' too), side number
 *  `team`, an AI's `diff` }); `players`: how many (2 to 8). Drawn at START GAME, in seat order (seats.js `arrange`: your
 *  side first, you first): `races` (a RANDOM one drawn), `ai`, `teams` (an id per seat, empty: free for all), `diffs`
 *  (each AI's; empty: all at `diff`), `diff`, the hardest AI's (the record's), and `spots`, each seat's spot (its
 *  color); `race`, `enemyRace`: seat 0's and seat 1's (a duel's two). */
export const menu = { challenge: null, tutorial: false, diff: 0, seed: MAPS[DEFAULT_MAP].seed, kind: MAPS[DEFAULT_MAP].kind, map: DEFAULT_MAP, name: MAPS[DEFAULT_MAP].name, size: MAPS[DEFAULT_MAP].size, side: 0, race: 'humans', enemyRace: 'humans', board: [], players: 2, races: ['humans', 'humans'], ai: [false, true], teams: [], diffs: [], spots: [] };
/** A race for this game: the one chosen, or either at random. */
const draw = (k) => (k === 'random' ? RACES[Math.random() < 0.5 ? 0 : 1] : k);
/** ?seed=N in the URL plays a random-slot map of that seed, standard character: the first random slot, the hidden
 *  64x64 one, unless ?map= names another (tests use both). */
const urlSeed = ((q) => (q.has('plan') ? null : q.get('seed')))(new URLSearchParams(location.search)); // (with a plan, the game's own seed: plan.js)
/** ?map=N in the URL opens on map N, a hidden one too (tests use it: the 64x64 maps and the Lake are in no list). */
const urlMap = ((q) => (/^\d{1,3}$/.test(q ?? '') && MAPS[+q] ? +q : null))(new URLSearchParams(location.search).get('map'));

/** Pick map `i` (remembered); the random one draws a new seed and a hidden character each time it is chosen or played.
 *  (A challenge's map, seed and starts are its own: picking one makes the setup the player's.) */
function choose(i) {
  const m = MAPS[i];
  menu.challenge = null; menu.map = i; menu.size = m.size; store.set('map', String(i));
  // Where the seats sit round the map's starts, drawn each game (?seed= keeps it fixed): on a two-start map, which of
  // the two bases is ours (as always); more starts, any turn of the ring (the sim takes it modulo).
  menu.side = urlSeed !== null ? 0 : seatsOf(i) === 2 ? (Math.random() < 0.5 ? 0 : 1) : (Math.random() * 2 ** 32) >>> 0;
  if (!m.random) Object.assign(menu, { seed: m.seed, kind: m.kind, name: m.name });
  else if (urlSeed !== null) Object.assign(menu, { seed: (+urlSeed) >>> 0, kind: m.kind ?? 0, name: mapName((+urlSeed) >>> 0) });
  else { const seed = (Math.random() * 1e9) >>> 0; Object.assign(menu, { seed, kind: m.kind ?? Math.floor(Math.random() * RANDOM_KINDS), name: mapName(seed) }); }
}

/** The map list into `sel` (a <select>): every map offered (no hidden one: maps.js `offered`), its name and the players
 *  it seats ("Iron Compass · up to 8"), those with fewer starts than `players` there but not to be chosen; `on` chosen
 *  (a hidden map, a challenge's or an old room's, listed too while it is); `pick(i)` when another is. The options are
 *  made again only when the players or the hidden map listed change (a lobby arriving while the list is open leaves it
 *  open). */
export function mapSelect(sel, players, on, pick) {
  const key = `${players}:${offered(on) ? '' : on}`;
  if (sel.dataset.key !== key) {
    const shown = MAPS.flatMap((_, i) => (offered(i) || i === on ? [i] : []));
    sel.replaceChildren(...shown.map((i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = mapLabel(i); o.disabled = !fits(i, players); return o; }));
    sel.dataset.key = key;
  }
  if (sel.value !== String(on)) sel.value = String(on);
  sel.onchange = () => { sfx('select'); pick(+sel.value); };
}
function renderMaps() {
  mapSelect($('mapSel'), menu.players, menu.map, (i) => {
    choose(i); renderMaps();
    // (a map with a line of its own, the Shore's: said in the footer a moment)
    mapNote = MAPS[i].line ? mapNoteOf(i) : ''; clearTimeout(noteTimer); renderNote();
    if (mapNote) noteTimer = setTimeout(() => { mapNote = ''; renderNote(); }, 6000);
  });
  drawPreview($('mapPreview'), menu.map, menu.seed, menu.kind);
}

// The board: eight fixed spots (seats.js), YOU in the first, an AI in any other, each with its color (its own in the
// game), its race, level and side; the lowest empty spot a dashed + AI (a new AI on a side of its own), the rest faint.
// A token opens its seat's sheet: race, an AI's level and side, REMOVE (not the last enemy). The spots never move; a
// player removed, the AIs after it move up a spot each and the sides are numbered again without the gap (seats.js
// `removeAt`). Everyone on one side: START GAME waits, and says why. More players than the map has starts: the
// smallest map that seats them instead, in the list, with no note (a line that came and went moved START GAME).
/** The board with none saved on this device: you against one AI on Easy, the AI the other people (you the Expedition
 *  against the Kingdom: a newcomer's first game shows both, not a mirror, and starts on the people the guided game does
 *  not, so the faction switch is not the only way to meet it); or what the menu before the board saved (its own keys:
 *  `race`, `enemy`, `diff`, `players`, `teams`). */
const defaultRows = () => {
  const players = +store.get('players'), num = (k) => (store.get(k) === null ? null : +store.get(k)), race = store.get('race') ?? RACES[1];
  const other = RACES[race === RACES[1] ? 0 : 1];
  return legacyRows({ race, enemy: store.get('enemy') ?? other, diff: num('diff'), players, teams: teamList(players, store.get('teams')) }, MAX_PLAYERS);
};
let renderBasic;
let soloPage = store.get('soloView') === 'menuSolo' ? 'menuSolo' : 'menuBasic';
export let launchPage = soloPage;

let editing = -1, sheet = null, mapNote = '', noteTimer = 0; // (the seat whose sheet is open; the dialog it opens in; the map's note)
function setBoard(board) {
  if (menu.challenge) { menu.challenge = null; store.set('map', String(menu.map)); } // (the setup is the player's now: its map too)
  menu.board = board; menu.players = filled(board).length; store.set('seats', JSON.stringify(board));
  if (!fits(menu.map, menu.players)) { choose(fitMap(menu.map, menu.players)); mapNote = ''; clearTimeout(noteTimer); } // (the last map's line, if any, goes with it)
  renderMaps(); // (the list: which maps seat them)
  renderSeats(); sfx('select');
}
/** The footer's note: the map just picked's line (the Shore's), why START GAME waits, or the challenge it plays. */
function renderNote() {
  const plan = currentPlan(), lines = [menu.challenge && line(menu.challenge), plan && planLine(plan.watch)].filter(Boolean);
  $('btnBasic').hidden = !!(menu.challenge || plan);
  $('soloNote').textContent = mapNote || (oneTeam(menu.board) ? 'Everyone is on one side' : lines.join(' · '));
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
    : emptySpot(i === free ? [{ label: '+ SEAT', title: 'A computer player on a side of its own', k: 'add', on: add }] : []))));
  if (focus) box.querySelector(`[data-k="${focus}"]`)?.focus();
  $('btnStart').disabled = oneTeam(board);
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

// A map's thumbnail at its size: rock, gold mines, water and every start (a Random map: a question mark). The canvas is
// drawn a pixel per tile (64 or 96 across) and shown at one size. The sim draws the map: until its WASM is in (the menu
// comes first, src/boot.js), a plain ground, the map drawn when it is.
const PREVIEW = ['#2a3442', '#7d8796', '#e8c04a', '#a24a2c', '#f5a524', '#3f6f7e', '#1f3a63']; // (ground, rock, gold mines, 3 unused (a mine shaft once), starts, shallows, deep water: the minimap's colors, gl/render.js)
let simReady = false;
ready.then(() => { simReady = true; if (!$('start').hidden) renderMaps(); }, () => {});
export function drawPreview(cv, i, seed, kind) {
  const g = cv.getContext('2d'), m = MAPS[i], n = m.size;
  cv.width = n; cv.height = n;
  if (!simReady && !m.random) { g.fillStyle = PREVIEW[0]; g.fillRect(0, 0, n, n); return; }
  if (m.random) {
    g.fillStyle = PREVIEW[0]; g.fillRect(0, 0, n, n);
    g.fillStyle = '#8294aa'; g.font = `bold ${n * 0.6}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('?', n / 2, n / 2 + 2);
    cv.title = 'A new map every time'; return;
  }
  const tiles = mapPreview(seed, kind, n), img = g.createImageData(n, n);
  const rgb = PREVIEW.map(h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16)));
  for (let t = 0; t < tiles.length; t++) img.data.set([...rgb[tiles[t]], 255], t * 4);
  g.putImageData(img, 0, 0);
  cv.title = m.name;
}

export function initMenu({ onStart }) {
  // The first page's backdrop (the plain floor and the field) under the other menu pages too (owner, 2026-11-03).
  // Without the first page's own source, `low` (its band is lower than theirs, under the poster and the buttons). Each
  // copy is made whole in a template (an inert document: nothing loads there) and comes into the page as it will stay,
  // so its image is chosen once: a copy changed in the page starts on one image and drops it for another.
  const copy = document.createElement('template');
  copy.innerHTML = $('menuHome').querySelector('.backdrop').outerHTML; copy.content.querySelector('source.low')?.remove();
  for (const id of ['menuBasic', 'menuSolo', 'onlineJoin', 'onlineRoom']) $(id).appendChild(copy.content.cloneNode(true));
  // The board (remembered on this device; a setup that is not a good one: you and an AI), and the map (the last one
  // chosen, if it seats them; else the smallest offered that does; a hidden one, or none yet: the default; ?map=: that
  // one; ?seed=: a random one).
  let saved = null; try { saved = JSON.parse(store.get('seats')); } catch { /* none, or not ours */ }
  menu.board = validRows(saved, MAX_PLAYERS) || defaultRows(); menu.players = filled(menu.board).length;
  const last = store.get('map') === null ? -1 : +store.get('map');
  choose(fitMap(urlMap ?? (urlSeed !== null ? MAPS.findIndex(m => m.random) : offered(last) ? last : DEFAULT_MAP), menu.players));
  const url = new URL(location.href);
  const linked = takeBasicLink(url);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  renderBasic = initBasic(menu, setBoard, linked);
  if (linked) page('menuBasic');
  takeChallenge(); renderMaps(); renderSeats();
  $('btnTutorial').addEventListener('click', () => { sfx('select'); enterFullscreen(); menu.tutorial = true; onStart(); });
  const start = (event) => { // each game draws our starting base (a random map, RANDOM races: one per seat)
    if (oneTeam(menu.board)) return;
    launchPage = event.currentTarget.closest('.page').id;
    sfx('select'); enterFullscreen(); menu.tutorial = false; if (!menu.challenge) choose(menu.map); // (a challenge: its own seed and starts)
    Object.assign(menu, startSetup(menu.board, draw)); // (the record counts a game at its hardest AI's level: `diff`)
    menu.race = menu.races[0]; menu.enemyRace = menu.races[1]; onStart();
  };
  $('btnStart').addEventListener('click', start);
  $('btnBasicPlay').addEventListener('click', start);
  const navigate = (id, focus) => {
    sfx('select'); page(id);
    $(id).querySelector(focus).focus({ preventScroll: true });
  };
  const openSolo = () => {
    const id = menu.challenge || currentPlan() ? 'menuSolo' : soloPage;
    navigate(id, 'h2');
  };
  for (const [button, id] of [['btnCustomize', 'menuSolo'], ['btnBasic', 'menuBasic']]) {
    $(button).addEventListener('click', () => {
      soloPage = id; store.set('soloView', id); openSolo();
    });
  }
  $('btnSolo').addEventListener('click', openSolo);
  for (const id of ['btnSoloBack', 'btnBasicBack']) $(id).addEventListener('click', () => navigate('menuHome', '#btnSolo'));
  // (Learn more: the docs home, from the first page's footer line, in a new tab: index.html #menuLinks; beside it,
  // Send feedback, and the help sheet's, to the docs' form with this copy's details: feedback.js)
  const build = typeof __SIM_BUILD__ === 'string' ? __SIM_BUILD__ : 'dev';
  showStamp(build);
  initFeedbackLinks(build);
  initClaude({ plan: takePlan(), build }); // (a plan link, and an embedding page's channel: claude.js)
  renderNote();
  initOffline(build); // PLAY OFFLINE (offline.js)
  initOptions(); // OPTIONS, here and on the pause card (options.js)
}

/** A challenge link (`?vs=CODE`): its setup on the single-player page, the line saying so, nothing saved; the
 *  parameter leaves the address once read (good or not: a code that is not a good one is the plain menu). */
function takeChallenge() {
  const q = new URLSearchParams(location.search);
  if (!q.has(PARAM)) return;
  const c = decode(q.get(PARAM));
  q.delete(PARAM); history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
  if (!c) return;
  const m = mapOf(c);
  Object.assign(menu, { challenge: c, board: c.spots.map(r => r && { ...r }), players: filled(c.spots).length, map: c.map, size: m.size, seed: m.seed, kind: m.kind, name: m.name, side: c.side });
  page('menuSolo');
}
/** A plan link (`?plan=CODE`, `&watch=1`): the plan for this visit's games (null: none), the single-player page opened;
 *  the parameters leave the address once read (good or not). */
function takePlan() {
  const q = new URLSearchParams(location.search);
  if (!q.has(PLAN)) return null;
  const p = fromSearch(location.search);
  q.delete(PLAN); q.delete(WATCH); q.delete(SEED); history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
  if (p) page('menuSolo');
  return p;
}
/** The challenge of the game just won in `secs` (the menu's setup, as START GAME seated it), or null (the guided game). */
export const wonChallenge = (secs) => (menu.tutorial ? null : fromSetup(menu, secs));
/** Where a reload should land while a challenge is set (the player has not changed it): its link (an update of the game
 *  reloads the menu: src/boot.js), else ''. */
export function pendingChallenge() {
  const plan = currentPlan();
  if (!menu.challenge && !plan) return '';
  const q = new URLSearchParams(location.search); // (the address's other parameters kept: ?seed=, ?relay=)
  if (menu.challenge) q.set(PARAM, encode(menu.challenge));
  if (plan) { q.set(PLAN, plan.code); if (plan.watch) q.set(WATCH, '1'); if (plan.seed !== null && plan.seed !== undefined) q.set(SEED, String(plan.seed)); }
  return `${location.origin}${location.pathname}?${q}${location.hash}`;
}

/** The game to start: the menu's choices, or the guided first game's own (Easy, the first map, Ashen Basin: a hidden
 *  64x64 map, the guided game's own; the Kingdom against the Kingdom). */
export function setup() {
  if (!menu.tutorial) return { ...menu };
  const m = MAPS[0];
  return { ...menu, diff: 0, seed: m.seed, kind: m.kind, name: m.name, size: m.size, side: 0, race: 'humans', enemyRace: 'humans', players: 2, races: ['humans', 'humans'], ai: [false, true], teams: [], diffs: [], spots: [] };
}

function page(id) {
  if (id === 'menuBasic') renderBasic();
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
