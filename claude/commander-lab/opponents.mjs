// What the computer opponent does at each menu level, by its people: printed in turn 1 so PROMPT.md stays level-neutral.
// Facts from the sim (data/diff.rs, profile.rs, opening.rs, style.rs, ai/: each level draws one of its people's two
// openings per game), with building times measured in AI-vs-AI duels at the same level (18 games on maps 8, 9 and 14,
// seeds 21-23; Dec 2026). Wave sizes are in units. Update when the AI's tuning changes.
export const OPPONENTS = {
  easy: {
    Kingdom: 'Easy Kingdom: about 8 Villagers, one Barracks, a Market and a Watchtower by 3:30, Blacksmith 5:00-8:30;'
      + ' natural about 10:30. No early raid. First wave at 8:00 or 9:00 of 5 Guards and Archers, then one more unit a'
      + ' wave every 80 s (up to 12), never retreating. Riders and siege only from 10:00-13:00; no research. 40 actions a'
      + ' minute.',
    Expedition: 'Easy Expedition: about 7 Bots, one Recruiting post, Sentry mast and Lab by 4:00; natural about 10:30.'
      + ' No early raid. First wave at 8:00 of 3 Sellswords or at 9:30 of 4 units, then one more unit a wave every'
      + ' 80 s (up to 12), never retreating. Factory units only from 10:00-13:00; no research. 40 actions a minute.',
  },
  medium: {
    Kingdom: 'Medium Kingdom: 11 Villagers, two or three Barracks, Market by 3:30, Blacksmith 6:40-12:40, Workshop'
      + ' after; it rarely expanded before 15:00. No opening raid; Riders raid workers after its first wave. First wave'
      + ' of 8 between 6:00 and 8:30, or of 12 with Ballistas and two Watchtowers between 8:00 and 9:30; then 9, 11,'
      + ' ... every 60 s, falling back below 40%. Knights allowed from 8:00, upgrades from 7:00. About 60 actions a minute.',
    Expedition: 'Medium Expedition: 9 Bots, natural by about 3:40, Lab 4:20-5:00, Uplink about 5:30, then Factory'
      + ' (5:40) or Portal (7:30). No opening raid. First wave of 7 with Drones between 5:30 and 8:00, or of 5 with an'
      + ' Android between 7:00 and 10:00; then 6-7 more every 60 s, growing by 1-2, falling back below 40%. Upgrades'
      + ' from 7:00. About 60 actions a minute.',
  },
  hard: {
    Kingdom: 'Hard Kingdom: 11 Villagers a mine, Barracks added while they are busy (up to 4), Market about 3:25,'
      + ' Watchtower 3:50 or 11:00, Blacksmith about 11:20, Workshop about 13:20. No opening raid; after its first wave'
      + ' harass squads of up to 6 fast units. First wave of 10 Guards and Archers between 4:00 and 5:30, or of 14'
      + ' mostly Archers between 6:00 and 6:30; then 11, 14, ... every 50 s, a third sent at an expansion; it pulls back'
      + ' when outmatched and turns back from a stronger army. It answers Drones with Ballistas and towers, Buggies with'
      + ' Cannons. 120 actions a minute.',
    Expedition: 'Hard Expedition: 9 Bots a mine (about 20 by 5:00), natural by about 3:50, Sentry masts from 1:40 (2-3),'
      + ' Lab about 4:55, then Factory (4:20) and Uplink (6:00), or a Portal (7:40-9:30). No opening raid. First wave'
      + ' of 10 with Buggies between 6:30 and 8:00 (it may switch to 16 Buggies at 8:30-9:30 if you expanded and look'
      + ' weak), or of 5 with a Rover between 6:00 and 9:00; then 7 more, growing by 2, every 50 s; it pulls back when'
      + ' outmatched. It answers Cannons with Rovers and Androids. 120 actions a minute.',
  },
};

/** The opponent line for a game's settings: the computer's level and people. */
export function opponentLine(settings, people) {
  return OPPONENTS[settings.vs]?.[people] ?? `${settings.vs} computer (${people})`;
}
