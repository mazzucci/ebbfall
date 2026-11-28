// Basic single-player setup edits the same spots as the board. Spot zero is always the player.
import { $ } from './ui.js';
import { DIFF_NAMES, duelOpponent, legacyRows, oneTeam, raceTitle } from './seats.js';
import { MAPS } from './maps.js';

export function initBasic(menu, setBoard, linked) {
  const choices = $('basicChoices');
  function render() {
    const { board, players } = menu;
    const foe = board[duelOpponent(board)];
    const blocked = oneTeam(board);
    $('basicTitle').textContent = foe ? 'Choose your side' : 'Your saved match';
    choices.hidden = !foe;
    $('btnResetDuel').hidden = !!foe;
    $('btnBasicPlay').disabled = blocked;
    const match = foe ? `vs Computer ${raceTitle(foe.race)} · ${DIFF_NAMES[foe.diff]}` : `Custom match · ${players} seats`;
    $('basicSummary').textContent = `${match} · ${MAPS[menu.map].name}${blocked ? ' · Everyone is on one side' : ''}`;
    $('basicSummary').hidden = !!foe; // (a plain duel shows its cards and level instead; a custom match keeps its summary)
    if (!foe) return;
    for (const radio of choices.querySelectorAll('[name="basicRace"]')) {
      radio.checked = radio.value === board[0].race;
      radio.parentElement.querySelector('.sideRole').textContent = radio.checked ? 'You' : 'Computer';
    }
    for (const radio of choices.querySelectorAll('[name="basicLevel"]')) radio.checked = +radio.value === foe.diff;
  }

  function select({ race, diff }) {
    const { board } = menu;
    const enemy = duelOpponent(board);
    if (enemy < 0 || (race == null && diff == null)) return;
    const next = board.slice();
    if (race && race !== board[0].race) {
      next[0] = { ...board[0], race };
      next[enemy] = { ...board[enemy], race: board[0].race };
    }
    if (diff != null) next[enemy] = { ...next[enemy], diff };
    setBoard(next);
  }
  if (linked) select(linked);
  choices.addEventListener('change', ({ target }) => {
    select(target.name === 'basicRace' ? { race: target.value } : { diff: Number(target.value) });
    render();
  });
  $('btnResetDuel').addEventListener('click', () => {
    const race = menu.board[0].race === 'humans' ? 'humans' : 'vael';
    setBoard(legacyRows({ race, enemy: race === 'vael' ? 'humans' : 'vael', diff: 0, players: 2 }));
    render();
    choices.querySelector(':checked').focus();
  });
  return render;
}
