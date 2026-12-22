// PLAY A FRIEND (the menu's second mode) and the challenge screen. The page: your name (the one the rooms use, store.js
// `playerName`; a challenge carries its first word if that is a first name, firstname.js), then two ways: SEND A
// CHALLENGE (Simple and Customize in their send mode, menu.js `setSending`: PLAY IT FIRST, or SEND NOW) and PLAY LIVE
// NOW (online.js's rooms, as they were; only where a relay is known). A challenge link (`?vs=CODE`, its sender's first
// name in `#by=`) opens the challenge screen: who sent it, the map, the sides, the level and the sender's result, then
// ACCEPT THE CHALLENGE (the same map, seed, starts and levels, single player) or PLAY THEM LIVE (a room of this
// player's, online.js `playLive`: never the challenge's seed or any other value of the link, only its map, which the
// relay checks as any host's pick). The link's parameter and fragment leave the address once read; nothing is saved.
import { $ } from './ui.js';
import { sfx } from './audio.js';
import { counters } from '../metrics/counters.js';
import { PARAM, decode, mapOf, yourSide, against, theirResult, challengeTitle } from './challenge.js';
import { nameFromHash } from './firstname.js';
import { filled } from './seats.js';
import { playerName, cleanName } from './store.js';
import { refreshShareAs } from './shareas.js';
import { menu, page, launch, setSending, drawPreview } from './menu.js';
import { ready } from '../engine/index.js';
import { relayUrl, openLobby, playLive } from './online.js';

/** Wire PLAY A FRIEND's page and the challenge screen. */
export function initFriend() {
  const go = (id, focus) => { sfx('select'); page(id); $(id).querySelector(focus)?.focus({ preventScroll: true }); };
  $('btnOnline').addEventListener('click', () => { loadName(); $('friendLive').hidden = !relayUrl(); go('menuFriend', 'h2'); });
  for (const t of ['change', 'blur']) $('friendName').addEventListener(t, saveName);
  $('btnOnlineBack').addEventListener('click', loadName); // (back from the lobby: the name as it left it)
  $('friendName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('friendName').blur(); });
  $('btnFriendBack').addEventListener('click', () => { saveName(); go('menuHome', '#btnOnline'); });
  $('btnSendChallenge').addEventListener('click', () => { saveName(); setSending(true); go('menuBasic', 'h2'); });
  $('btnLive').addEventListener('click', () => { saveName(); sfx('select'); openLobby('menuFriend'); });
  $('btnChAccept').addEventListener('click', () => launch('menuChallenge'));
  $('btnChLive').addEventListener('click', () => { if (menu.challenge) { sfx('select'); playLive(menu.challenge.map); } });
  $('btnChBack').addEventListener('click', () => { menu.challenge = null; menu.challenger = ''; go('menuHome', '#btnOnline'); });
  ready.then(() => { const c = menu.challenge; if (c) drawPreview($('chPreview'), c.map, mapOf(c).seed, mapOf(c).kind); }, () => {}); // (the map, once the sim can draw it)
}

/** The name field shows the name this device remembers; leaving it remembers it (the lobby's field reads the same). */
function loadName() { $('friendName').value = playerName.get(); }
function saveName() { if (cleanName($('friendName').value) !== playerName.get()) { playerName.set($('friendName').value); refreshShareAs(); } }

/** A challenge link (`?vs=CODE`, `#by=NAME`): its screen, counted (a good code only: the game's count, never the
 *  Worker's, which link crawlers reach too); the parameter and the fragment leave the address once read (good or not:
 *  a code that is not a good one is the plain menu). */
export function takeChallenge() {
  const q = new URLSearchParams(location.search);
  if (!q.has(PARAM)) return;
  const c = decode(q.get(PARAM)), by = c ? nameFromHash(location.hash) : '';
  q.delete(PARAM); history.replaceState(history.state, '', `${location.pathname}${q.toString() ? `?${q}` : ''}`);
  if (!c) return;
  counters.challengeOpened();
  const m = mapOf(c);
  Object.assign(menu, { challenge: c, challenger: by, board: c.spots.map(r => r && { ...r }), players: filled(c.spots).length, map: c.map, size: m.size, seed: m.seed, kind: m.kind, name: m.name, side: c.side });
  showChallenge();
}

/** `el` saying `text`, the name `by` at its start set apart (a <bdi>: a name written right to left keeps the line's
 *  order); as text, never markup. */
function say(el, text, by) {
  if (!by || !text.startsWith(by)) { el.textContent = text; return; }
  const line = document.createElement('span'), b = document.createElement('bdi'); b.textContent = by;
  line.append(b, text.slice(by.length)); el.replaceChildren(line); // (one span: a flex title keeps the space after the name)
}
/** The challenge screen for `menu.challenge`: every word from the code's values, and the sender's first name. */
export function showChallenge() {
  const c = menu.challenge, by = menu.challenger, m = mapOf(c);
  say($('chTitle'), challengeTitle(by), by);
  say($('chResult'), theirResult(c, by), by);
  $('chMap').textContent = m.name;
  $('chYou').textContent = yourSide(c);
  $('chAgainst').textContent = against(c);
  $('btnChLive').hidden = !relayUrl();
  drawPreview($('chPreview'), c.map, m.seed, m.kind);
  page('menuChallenge');
}
