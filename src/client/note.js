// A short note over every screen, a moment (the menu, the lobby, the end card: a toast of the game's would be under
// them): "Link copied", "Ana joined the room". A live region (index.html #menuNote), so a screen reader says it too.
import { $ } from './ui.js';

let timer = 0;
/** Show `text` for `ms` (`bad`: in the warning color). */
export function note(text, bad = false, ms = 2600) {
  const el = $('menuNote');
  el.textContent = text; el.classList.toggle('bad', !!bad); el.hidden = false;
  clearTimeout(timer); timer = setTimeout(() => { el.hidden = true; }, ms);
}
