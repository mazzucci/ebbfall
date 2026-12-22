// The end card's CHALLENGE A FRIEND, after a game against the computer, won or lost (not online, not the guided game,
// not a watched game or the device test): the challenge link of the game just played with its result (challenge.js;
// its card in a chat: site/preview.js), through the device's share sheet where it has one (phones), else copied with a
// note (sharelink.js). After a challenge's game it is CHALLENGE THEM BACK: the same game, with this player's result.
// SEND NOW (menu.js) sends a challenge not played yet the same way. The sender's first name, if the name this device
// remembers starts with one (firstname.js), rides in the link's fragment, unless the player chose "Without my name" on
// the line under the buttons, which says whose name goes (shareas.js). No image of its own: the link's card is the
// picture.
import { $ } from './ui.js';
import { sfx } from './audio.js';
import { link, shareText } from './challenge.js';
import { senderName } from './firstname.js';
import { playerName, shareAnon } from './store.js';
import { showShareAs } from './shareas.js';
import { sendLink } from './sharelink.js';
import { counters } from '../metrics/counters.js';

let mine = null, back = false;

/** The end card's button for challenge `c` (null hides it); `isBack`: after a challenge's game (CHALLENGE THEM BACK). */
export function showShare(c, isBack = false) {
  const b = $('btnChallenge');
  mine = c; back = !!c && isBack; b.hidden = !c;
  b.textContent = back ? 'CHALLENGE THEM BACK' : 'CHALLENGE A FRIEND';
  b.title = back ? 'Send them this game back, with your result' : 'Send a friend this game, with your result';
  // After a challenge's game, sending it back is the card's call to action; REMATCH steps down beside it.
  b.classList.toggle('big', back); $('btnRematch').classList.toggle('big', !back);
  showShareAs($('endShareAs'), !!c);
}
export function initShare() { $('btnChallenge').addEventListener('click', () => { if (!mine) return; sfx('select'); shareChallenge(mine, back ? 'back' : 'game'); }); }

/** Send challenge `c` (`via`: 'game', 'now' or 'back', for its count); counted once it went out (shared or copied). */
export async function shareChallenge(c, via) {
  const url = link(c, location.origin, location.pathname, senderName(playerName.get(), shareAnon.get()));
  const how = await sendLink({ title: 'Ebbfall', text: shareText(c), url });
  if (how === 'shared' || how === 'copied') counters.challengeShared(via);
}
