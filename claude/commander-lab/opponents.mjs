// What the computer opponent does at each menu level, by its people: printed in turn 1 so PROMPT.md stays level-neutral.
// Behavior, wave windows and sizes from the sim's tuning (data/diff.rs, profile.rs, opening.rs, style.rs, ai/: each
// level draws one of its people's two openings per game); times and unit shares are medians from the balance lab
// (`npm run lab -- report --levels Easy,Medium,Hard --sizes 128`, 120 games, each level against itself, commit abe9e7a4,
// Dec 2026). Wave sizes are in units. Update both when the AI's tuning changes.
export const OPPONENTS = {
  easy: {
    Kingdom: 'Easy Kingdom: about 8 Villagers, one Barracks and one Watchtower; natural from 9:00. No early raid. First'
      + ' wave at 8:00 or 9:00 of 5 Guards and Archers (first attack about 8:55), then one more unit a wave every 80 s'
      + ' (up to 12), never retreating. Blacksmith about 6:45, Stables about 13:40, Workshop about 14:20, Knights or'
      + ' Cannons only after 20:00. No research. 40 actions a minute.',
    Expedition: 'Easy Expedition: about 7 Bots, one Recruiting post and one Sentry mast, Lab about 3:50; natural from'
      + ' 9:00. No early raid. First wave at 8:00 of 3 Sellswords or at 9:30 of 4 units (first attack about 8:55), then'
      + ' one more unit a wave every 80 s (up to 12), never retreating. Drones and Buggies only from 10:00-13:00, Uplink'
      + ' about 12:40, Androids or Rovers after 20:00 if at all. No research. 40 actions a minute.',
  },
  medium: {
    Kingdom: 'Medium Kingdom: 11 Villagers, two or three Barracks, two Watchtowers. No opening raid; Riders raid'
      + ' workers after its first wave. First wave of 8 between 6:00 and 8:30, or of 12 with Ballistas between 8:00 and'
      + ' 9:30 (first attack about 7:00); then 9, 11, ... every 60 s, falling back below 40%. Mostly Guards and Archers;'
      + ' Blacksmith about 12:20 in 7 games of 10, Workshop or Knights rarely before 14:00. Upgrades from 7:00. About 60'
      + ' actions a minute.',
    Expedition: 'Medium Expedition: 9 Bots, expands early (from 7:00, or once it has 9 Bots), Lab about 4:50, Uplink about'
      + ' 5:55, Portal about 7:40. No opening raid. First wave of 7 with Drones between 5:30 and 8:00, or of 5 with an'
      + ' Android between 7:00 and 10:00 (first attack about 7:10); then 6-7 more every 60 s, growing by 1-2, falling'
      + ' back below 40%. Mostly Sellswords, Drones and Buggies; first Android or Rover about 9:30. About 60 actions a'
      + ' minute.',
  },
  hard: {
    Kingdom: 'Hard Kingdom: 11 Villagers a mine, Barracks added while they are busy (up to 4); natural from 10:00. No'
      + ' opening raid; after its first wave, harass squads of up to 6 fast units. First wave of 10 Guards and Archers'
      + ' between 4:00 and 5:30, or of 14 mostly Archers between 6:00 and 6:30 (first attack about 6:15); then 11, 14,'
      + ' ... every 50 s, a third sent at an expansion; it pulls back when outmatched and turns back from a stronger'
      + ' army. Mostly Guards and Archers; Blacksmith about 11:20, Workshop about 13:20, Knights or Cannons about 15:00'
      + ' in 4 games of 10. It answers Drones with Ballistas and towers, Buggies with Cannons. 120 actions a minute.',
    Expedition: 'Hard Expedition: 9 Bots a mine, expands early (once it has 9 Bots), Sentry masts from 1:40 (2-3), Lab'
      + ' about 4:55, Portal about 7:40, Uplink about 8:15. No opening raid. First wave of 10 with Buggies between 6:30'
      + ' and 8:00 (it may switch to 16 Buggies at 8:30-9:30 if you expanded and look weak), or of 5 with a Rover between'
      + ' 6:00 and 9:00 (first attack about 6:30-8:50); then 7 more, growing by 2, every 50 s; it pulls back when'
      + ' outmatched. Mostly Sellswords, Drones and Buggies; first Android or Rover about 8:50. It answers Cannons with'
      + ' Rovers and Androids. 120 actions a minute.',
  },
};

/** The opponent line for a game's settings: the computer's level and people. */
export function opponentLine(settings, people) {
  return OPPONENTS[settings.vs]?.[people] ?? `${settings.vs} computer (${people})`;
}
