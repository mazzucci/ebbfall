// The optional Expedition opening on Dust Quarter. The checklist follows the ordinary Easy game.
import { G, stopUnit, visibleEnt } from '../engine/index.js';
import { $, ui, playerSel, toast } from './ui.js';
import { portrait } from './gl/render.js';
import { sfx } from './audio.js';

const owns = (e) => e.team === G.me;
const built = (type) => G.bldgs.some(b => owns(b) && b.type === type && b.done);
const fighter = (u) => u.kind === 'unit' && !u.d.worker && u.d.weapon?.dmg > 0;
const trainButtons = (type) => G.bldgs.some(b => owns(b) && b.queue.includes(type)) ? [] : ['t_' + type];
const buildButtons = (type) => {
  if (ui.place) return [];
  if (G.bldgs.some(b => owns(b) && b.type === type && !b.done)) return ['resume'];
  if (ui.mode === 'build2') return ['build1'];
  return ui.mode === 'build' ? ['b_' + type] : ['build'];
};

let current = null, startingBots, lastEnergy, warned;
const mine = {
  text: 'Send Bots to the thorium mine to collect energy.',
  pic: ['unit', 'lumen'],
  want: () => lastEnergy === null && ui.mode !== 'gather' ? ['gather', '#resShard'] : ['#resShard'],
  done() {
    if (lastEnergy === null) return false;
    const energy = G.res[G.me][0], rose = energy > lastEnergy;
    lastEnergy = energy;
    return rose;
  },
};
const fight = {
  text: 'Attack the Kingdom: select your army and send it at their base.',
  pic: ['unit', 'prism'],
  want() {
    if (ui.mode === 'attack' || G.units.some(u => owns(u) && fighter(u) && ['amove', 'attack'].includes(u.task.t))) return [];
    return playerSel().some(fighter) ? ['attack'] : ['#btnArmy'];
  },
};
const steps = [
  { text: 'Select the Data center and train a Bot.', pic: ['unit', 'lumen'], want: () => trainButtons('lumen'),
    done: () => G.units.some(u => owns(u) && u.type === 'lumen' && !startingBots.has(u.id)) },
  mine,
  { text: 'Select a Bot and build a Recruiting post.', pic: ['bldg', 'siphon'], want: () => buildButtons('siphon'), done: () => built('siphon') },
  { text: 'Train a Sellsword at the Recruiting post.', pic: ['unit', 'prism'], want: () => trainButtons('prism'),
    done: () => G.units.some(u => owns(u) && u.type === 'prism') },
  { text: 'Build a Substation to raise the grid limit (places used/total).', pic: ['bldg', 'substation'],
    want: () => ['#resSup', ...buildButtons('substation')], done: () => built('substation') },
  fight,
];

/** Starting workers and new Bots already mine. Count an explicit order and a subsequent rise in the bank. */
export function tutorialMineOrder() {
  if (current === mine) lastEnergy = G.res[G.me][0];
}

/** In this Expedition–Kingdom duel, 'blade' fires when an Expedition melee blow lands.
 *  Ranged hits identify the shooter's seat and unit kind (absent for a tower). */
export function tutorialCombat(events) {
  if (current === fight && events.some(e =>
    (e.t === 'fire' && e.w === 'blade') || (e.t === 'hit' && e.team === G.me && e.by))) {
    clearPulse();
    sfx('done');
    show(null);
    toast('Tutorial complete. Keep playing or return to the menu.');
  }
}

function show(step) {
  current = step;
  $('tut').hidden = !step;
  if (step) $('tut').innerHTML = `<span class="pic">${portrait(...step.pic, 26)}</span><span class="t">${step.text}</span><b>${steps.indexOf(step) + 1}/${steps.length}</b>`;
}
function clearPulse() { for (const el of document.querySelectorAll('.pulse')) el.classList.remove('pulse'); }

export function startTutorial(on) {
  lastEnergy = null; warned = false;
  clearPulse();
  show(on ? steps[0] : null);
  if (!on) return;
  const bots = G.units.filter(u => owns(u) && u.type === 'lumen');
  startingBots = new Set(bots.map(u => u.id));
  stopUnit(bots[0]); // Leave one at the Data center for the player's first mine order.
}

export function updateTutorial() {
  if (!current) return;
  clearPulse();
  if (G.over) { show(null); return; }
  if (!warned && current !== fight && G.units.some(u => !owns(u) && fighter(u) && visibleEnt(u))) {
    warned = true;
    toast('The Kingdom is preparing to attack.', true);
  }
  while (current.done?.()) {
    sfx('done');
    show(steps[steps.indexOf(current) + 1]);
  }
  for (const id of current.want()) {
    const el = id.startsWith('#') ? document.querySelector(id) : document.querySelector(`#cmd button[data-id="${id}"]`);
    el?.classList.add('pulse');
  }
}
