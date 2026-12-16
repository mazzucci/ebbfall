// The commander in OPTIONS: its toggle ("Commander (experimental)", off by default, next to the Lieutenant's), and once
// signed in the account's controls: the updates choice, Sign out and Delete my data (asked twice). Turning it on is the
// only way to the sign-in (signin.js); every other mode stays loginless. With `?commanderMock=1` the in-page mock
// answers and nobody signs in. No engine and no renderer here: OPTIONS is part of the menu's small graph.
import { $ } from '../ui.js';
import { chipRow } from '../seats.js';
import { store } from '../store.js';
import { audio, setBattleSound } from '../audio.js';
import { accountApi, available, mockAsked, offered } from './api.js';
import { openSignin, closeSignin, initSignin } from './signin.js';
import './account.css';

const api = accountApi();
/** What OPTIONS knows: the relay's config (null until asked; `failed` if it could not be read), the signed-in player
 *  (null: none known), a note to show once (signed out, deleted), a delete waiting for its confirmation, a call out. */
export const account = { tried: false, config: null, asked: false, failed: false, offline: false, player: null, note: '', confirm: false, busy: false };

let on = store.get('commander') === 'on' ? 'on' : 'off';
/** The relay is open to every player: not the owner stage. */
const open = (c) => !c || c.allow !== 'owner';
export const NOT_OPEN = "The commander isn't open yet.";
/** Whether the player has the commander on (it plays in solo games only: main.js and commander.js decide where). */
export const commanderOn = () => on === 'on';
let changed = () => {}, redraw = () => {};
function setOn(value) { if (on === value) return; on = value; store.set('commander', value); changed(); }

/** The config, once a page when read (a failed read is asked again next time; calls at once share the one in flight).
 *  It says whether the commander can be offered at all. */
let asking = null;
/** The relay's config, read once a page (shared): the game reads its timings, and whether voice is offered. */
export const commanderConfig = () => config();
function config() {
  if (account.config) return Promise.resolve(account.config);
  return asking ??= api.config().then((r) => {
    asking = null;
    account.asked = true; account.failed = !r.ok; account.offline = r.status === 0;
    account.config = r.ok && r.data ? r.data : null;
    // (a commander left on where it is no longer offered, not listed: off, never playing without its toggle)
    if (account.config && on === 'on' && !mockAsked() && !offered(account.config)) setOn('off');
    return account.config;
  });
}
// (on from an earlier visit: the config read at once, so a page where it is not offered turns it off before a game)
if (on === 'on' && !mockAsked()) config();
/** The config was read and says the commander is not to be offered (off, or no client id): not a failed read. */
const refusedByConfig = () => account.asked && !account.failed && !available(account.config);

/** Whether this device signed in to the commander (so OPTIONS asks who is signed in when it opens; a device that never
 *  did asks nothing until the commander is turned on). */
const known = () => store.get('commanderAccount') === '1';
const remember = (yes) => store.set('commanderAccount', yes ? '1' : '0');

/** The relay said the commander is not open to this player yet (`notopen`): off, with a line saying so. */
export function commanderNotOpen() { account.note = NOT_OPEN; setOn('off'); redraw(); }

/** The sign-in lapsed or the terms changed (OPTIONS found it, or the relay refused the game's socket): signed out
 *  here, the commander off, so turning it on asks again. */
export function accountLapsed(note = 'Signed out: turn the commander on to sign in again.') {
  account.player = null; remember(false); account.note = note;
  setOn('off'); redraw();
}

/** Who is signed in, asked anew (never trusted from earlier in this page): the player, null when nobody is, or
 *  undefined when it could not be asked. */
async function whoIs() {
  const me = await api.me();
  if (me.ok && me.data?.player) return me.data.player;
  return me.status === 401 ? null : undefined;
}

/** OPTIONS opened: the config (whether to offer the toggle at all), and who is signed in (only where the commander was
 *  used: on, or signed in before). */
async function look() {
  if (mockAsked()) return;
  const shownBefore = shown(), c = await config();
  if (shown() !== shownBefore) redraw();
  if (!(known() || on === 'on')) return;
  if (!available(c)) { if (refusedByConfig() && on === 'on') setOn('off'); redraw(); return; } // (a failed read changes nothing)
  const player = await whoIs();
  if (player === undefined) return;
  if (player === null) { if (on === 'on' || account.player) accountLapsed(); else { account.player = null; remember(false); redraw(); } return; }
  account.player = player;
  if (player.termsCurrent === false && on === 'on') accountLapsed('The commander terms changed: turn it on to read and accept them.');
  else redraw();
}

async function turnOn() {
  account.note = ''; account.tried = true;
  if (mockAsked()) { setOn('on'); redraw(); return; }
  account.busy = true; redraw();
  try {
    const c = await config();
    if (!available(c)) return;
    if (!open(c)) { account.note = NOT_OPEN; return; }
    let player = await whoIs();
    if (player === undefined) { account.note = "Couldn't reach the commander: check your connection and try again."; return; }
    if (player && player.termsCurrent === false) player = await openSignin('terms', c, api).then(p => p && { ...player, ...p, termsCurrent: true });
    else if (!player) player = await openSignin('signin', c, api);
    if (player) { account.player = player; remember(true); setOn('on'); }
  } finally { account.busy = false; redraw(); }
}

/** Whether OPTIONS offers the toggle now (api.js `offered`). */
const shown = () => offered(account.config, { mock: mockAsked() });

function lineText() {
  if (mockAsked()) return on === 'on' ? 'On for solo games, answered by a practice stand-in in this page: no sign-in.' : 'Practice mode: a stand-in answers in this page, no sign-in.';
  // (said once the player tried to turn it on, or while it is on: not on every opening of OPTIONS)
  if (account.asked && !available(account.config) && (account.tried || on === 'on')) {
    return account.offline ? "The commander isn't available right now: check your connection." : "The commander isn't available yet.";
  }
  if (account.note) return account.note;
  if (account.busy) return 'Checking…';
  const who = account.player ? ` Signed in as ${account.player.name || account.player.email || 'you'}.` : '';
  if (on === 'on') return `On in solo games: the commander plays your side while you type orders; select a unit to take over.${who}`;
  // (off: no line, as the Lieutenant's row; turning it on explains it in the sign-in sheet)
  return who.trim();
}

/** The account's controls once signed in: UPDATES, SIGN OUT and DELETE MY DATA (a second press confirms). */
function controls() {
  const p = account.player;
  if (!p || mockAsked()) return null;
  const box = document.createElement('div'); box.className = 'cmd-account';
  const upd = document.createElement('div'); upd.className = 'opt';
  const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = 'UPDATES';
  upd.append(lbl, chipRow([['on', 'ON'], ['off', 'OFF']], p.updates ? 'on' : 'off', 'Commander updates', async (k) => {
    const r = await api.updates(k === 'on');
    if (r.ok) p.updates = k === 'on'; else account.note = 'That did not save. Try again later.';
    redraw('commanderUpdates');
  }, { name: 'commanderUpdates' }));
  const row = document.createElement('div'); row.className = 'cmd-buttons';
  const button = (id, text, fn, cls = 'ib') => { const b = document.createElement('button'); b.className = cls; b.id = id; b.textContent = text; b.addEventListener('click', fn); return b; };
  if (account.confirm) {
    const line = document.createElement('div'); line.className = 'line'; line.textContent = 'Delete your commander account and its counters for good? Your games stay on this device.';
    row.append(button('btnCmdDeleteYes', 'DELETE EVERYTHING', async () => {
      const r = await api.remove();
      account.confirm = false;
      if (r.ok) { account.player = null; remember(false); account.note = 'Your commander data is deleted.'; setOn('off'); }
      else account.note = 'That did not work. Try again later.';
      redraw('commander');
    }, 'ib danger'), button('btnCmdDeleteNo', 'KEEP', () => { account.confirm = false; redraw('commander'); }));
    box.append(upd, line, row);
    return box;
  }
  row.append(button('btnCmdSignOut', 'SIGN OUT', async () => {
    await api.signout();
    account.player = null; remember(false); account.note = 'Signed out.'; setOn('off'); redraw('commander');
  }), button('btnCmdDelete', 'DELETE MY DATA', () => { account.confirm = true; redraw(); }));
  box.append(upd, ...(account.config?.voice === true ? [battleRow()] : []), row);
  return box;
}

/** The game's sound while the voice's mic is open (audio.js `battle`): low by default, so the voice does not take the
 *  battle for the player's words. Moved by hand, applied at once (the card not drawn again: a drag goes on). */
function battleRow() {
  const row = document.createElement('div'); row.className = 'opt cmd-battle';
  const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = 'BATTLE SOUND WHILE TALKING';
  const range = document.createElement('input');
  Object.assign(range, { type: 'range', id: 'cmdBattle', min: '0', max: '100', step: '5', value: String(Math.round(audio.battle * 100)) });
  range.setAttribute('aria-label', 'Battle sound while talking'); // (its name: never the percentage beside it)
  const out = document.createElement('output'); out.htmlFor = 'cmdBattle';
  const show = () => { out.textContent = `${range.value}%`; range.setAttribute('aria-valuetext', `${range.value}% of the game's sound while the mic is on`); };
  range.addEventListener('input', () => { setBattleSound(range.value); show(); });
  show();
  row.append(lbl, range, out);
  return row;
}

/** The commander's OPTIONS setting (options.js draws it): `rerender(focus)` draws the card again, `onChange` tells the
 *  game (the Lieutenant hides while it is on). */
export function commanderSetting(rerender, onChange) {
  redraw = rerender; changed = onChange;
  initSignin();
  return {
    name: 'commander', label: 'COMMANDER (EXPERIMENTAL)', choices: () => [['on', 'ON'], ['off', 'OFF']], value: () => on,
    shown,
    pick(value) { if (value === 'on') turnOn(); else { closeSignin(); account.note = ''; setOn('off'); } },
    line: lineText,
    extra: controls,
    // (a note from last time is shown once: one set while OPTIONS was closed, a game's "not open yet", waits for it)
    open: () => { if (account.noteSeen) account.note = ''; account.noteSeen = !!account.note; account.confirm = false; look(); },
    close: () => { closeSignin(); if (account.note) account.noteSeen = true; }, // (a note shown while it was open: seen)
  };
}
