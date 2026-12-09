// Device settings. Back or Escape returns
// focus to the menu or Pause button that opened the card.
import { $, modalCards } from './ui.js';
import { chipRow } from './seats.js';
import { SCHEMES, scheme, setScheme, offered, MOUSE, mouseMode, setMouse } from './controls.js';
import { store } from './store.js';
import { counters } from '../metrics/counters.js';

const POINTER_OPTIONS = [
  { name: 'controls', label: 'CONTROLS', choices: () => Object.entries(SCHEMES).map(([k, v]) => [k, v.chip]),
    value: scheme, pick: setScheme, line: () => SCHEMES[scheme()].line },
  { name: 'mouse', label: 'MOUSE', choices: () => Object.entries(MOUSE).map(([k, v]) => [k, v.chip]),
    value: mouseMode, pick: setMouse, line: () => MOUSE[mouseMode()].line },
];

const onOff = () => [['on', 'ON'], ['off', 'OFF']];
const COUNTS = { name: 'counts', label: 'GAME COUNTS', choices: onOff,
  value: counters.setting, pick: counters.set, line: () => 'Anonymous counts of games played, to improve Ebbfall: no ID, nothing about you.' };

let lieutenant = store.get('lieutenant') === 'on' ? 'on' : 'off';
export const lieutenantOn = () => lieutenant === 'on';

/** Draw the rows; `focus`: the name of the row whose lit chip takes the focus (its chips are made anew). */
function render(settings, focus = '') {
  const list = $('optionsList'); list.replaceChildren();
  for (const o of settings) {
    const row = document.createElement('div'); row.className = 'setting';
    const opt = document.createElement('div'); opt.className = 'opt';
    const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = o.label;
    const title = o.label[0] + o.label.slice(1).toLowerCase();
    const ctl = chipRow(o.choices(), o.value(), title, (k) => { o.pick(k); render(settings, o.name); }, { name: o.name });
    opt.append(lbl, ctl);
    row.append(opt);
    if (o.line) {
      const line = document.createElement('div'); line.className = 'line'; line.textContent = o.line(); row.append(line);
    }
    list.appendChild(row);
    if (focus === o.name) ctl.querySelector('[aria-checked="true"]')?.focus();
  }
}

let opener = null;
export const optionsOpen = () => !$('options').hidden;
function openOptions(settings) {
  opener = document.activeElement; render(settings);
  $('options').hidden = false;
  ($('optionsList').querySelector('[aria-checked="true"]') || $('btnOptionsClose')).focus();
}
let settle = () => {};
function closeOptions() {
  $('options').hidden = true; settle(); // (the page under it out of `inert` now, so the focus can go back)
  if (opener?.isConnected && opener.offsetParent !== null) opener.focus(); opener = null;
}

/** Wire the card and its two buttons (the menu's and the pause card's). */
export function initOptions(onLieutenantChange) {
  const settings = [...(offered() ? POINTER_OPTIONS : []), COUNTS, {
    name: 'lieutenant', label: 'LIEUTENANT (EXPERIMENTAL)', choices: onOff, value: () => lieutenant,
    line: () => 'Experimental features are off by default and may change or go away at any time.',
    pick(value) { lieutenant = value; store.set('lieutenant', value); onLieutenantChange(); },
  }];
  settle = modalCards(['leave', 'options']); // (Tab stays in the card)
  for (const id of ['btnOptions', 'btnPauseOptions']) {
    const button = $(id);
    button.hidden = false;
    button.addEventListener('click', () => openOptions(settings));
  }
  $('btnOptionsClose').addEventListener('click', closeOptions);
  // Esc closes it, before anything under it (the pause card) sees the key.
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('leave').hidden && optionsOpen()) { e.preventDefault(); e.stopImmediatePropagation(); closeOptions(); } }, true);
}
