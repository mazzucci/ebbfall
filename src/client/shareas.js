// The line under each place a challenge is sent (index.html `.shareAs`: the end card's CHALLENGE A FRIEND and CHALLENGE
// THEM BACK; Simple's and Customize's SEND NOW and PLAY IT FIRST in Send a challenge's mode): whose name the link carries
// ("Shared as Ștefan": share.js puts it in the link's fragment) and a switch to send it without ("Without my name"),
// remembered on this device (store.js `shareAnon`). With no first name remembered there is no line: the link goes
// without one, as ever. Built as text, never markup; a name written right to left keeps the line's order (a <bdi>).
import { firstNameOf } from './firstname.js';
import { playerName, shareAnon } from './store.js';

/** Show (`on`: a challenge can be sent from its screen now) or hide the line `el`; every line then says the same. */
export function showShareAs(el, on) { el.dataset.on = on ? '1' : ''; render(el); }
/** Every line again (the name or the switch changed). */
export function refreshShareAs() { for (const el of document.querySelectorAll('.shareAs')) render(el); }

function render(el) {
  const name = firstNameOf(playerName.get());
  el.hidden = !el.dataset.on || !name;
  if (el.hidden) return;
  if (!el.firstChild) {
    // (one label, the whole line: a tap anywhere on it flips the switch, a finger high)
    const label = document.createElement('label'), said = document.createElement('span'), opt = document.createElement('span'), box = document.createElement('input');
    said.className = 'shareAsSaid'; opt.className = 'shareAsOpt';
    box.type = 'checkbox'; box.setAttribute('aria-label', 'Without my name'); // (its name: the switch's words alone)
    box.addEventListener('change', () => { shareAnon.set(box.checked); refreshShareAs(); });
    opt.append(box, 'Without my name');
    label.append(said, opt);
    el.append(label);
  }
  const anon = shareAnon.get(), said = el.querySelector('.shareAsSaid');
  if (anon) said.textContent = 'Shared with no name';
  else { const b = document.createElement('bdi'); b.textContent = name; said.replaceChildren('Shared as ', b); }
  el.querySelector('input').checked = anon;
}
