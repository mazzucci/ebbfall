// Simple remembers a duel. Customize and Play each get a fresh board made from that choice.
import { $ } from './ui.js';
import { sfx } from './audio.js';
import { duelOpponent, legacyRows, validRows } from './seats.js';
import { store } from './store.js';

const opponent = race => race === 'vael' ? 'humans' : 'vael';

function savedBoard(raw) {
  if (raw !== null) {
    try { return validRows(JSON.parse(raw)); } catch { return null; }
  }
  // Before the board, the menu stored each field separately. Its two-player games were always opponents.
  const players = store.get('players');
  if (players !== null && Number(players) !== 2) return null;
  const race = store.get('race') ?? 'vael';
  return validRows([{ race, team: 0 }, { race: store.get('enemy') ?? opponent(race), team: 1, diff: Number(store.get('diff')) }]);
}

export function initBasic(linked) {
  const raw = store.get('seats');
  const saved = savedBoard(raw);
  const enemy = saved ? duelOpponent(saved) : -1;
  let race = linked?.race ?? (enemy >= 0 ? saved[0].race : 'vael');
  let diff = linked?.diff ?? (enemy >= 0 ? saved[enemy].diff : 0);
  const duel = () => legacyRows({ race, enemy: opponent(race), diff, players: 2 });
  // Keep the existing storage format. Only the canonical two-seat duel is written.
  const initial = JSON.stringify(duel());
  if (initial !== raw && (raw !== null || linked?.race || linked?.diff != null)) store.set('seats', initial);

  const choices = $('basicChoices');
  function render() {
    for (const radio of choices.querySelectorAll('[name="basicRace"]')) {
      radio.checked = radio.value === race;
      radio.parentElement.querySelector('.sideRole').textContent = radio.checked ? 'You' : 'Computer';
    }
    for (const radio of choices.querySelectorAll('[name="basicLevel"]')) radio.checked = +radio.value === diff;
  }
  choices.addEventListener('change', ({ target }) => {
    if (target.name === 'basicRace') race = target.value;
    else diff = Number(target.value);
    store.set('seats', JSON.stringify(duel()));
    render(); sfx('select');
  });
  render();
  return duel;
}
