// Drive the two AI seats through the recorded tick. A plain local world keeps seat zero's own fog
// available, while watch() and startReplay() expose the union of both seats' sight.
import { G, resetGameSeats, setGameSeed, setPlan, planDelta, advance } from '../../engine/core.js';

export function startTrace({ match, races, changes }, warn) {
  const { map, levels, terminal_tick } = match;
  resetGameSeats(match.map_seed, 2, map.kind, map.side, races, [], [true, true], 0, map.size, levels);
  setGameSeed(match.game_seed);
  const error = setPlan(0, match.opening_plan);
  if (error) warn(`Opening plan could not be applied. ${error}`);
  let next = 0, tick = 0;
  return function advanceTo(target) {
    const end = Math.min(target, terminal_tick);
    while (tick <= end) {
      while (next < changes.length && changes[next].tick === tick) {
        const error = planDelta(0, changes[next++].code);
        if (error) warn(`Order at tick ${tick} could not be applied. ${error}`);
      }
      if (tick === end) break;
      advance();
      tick++;
    }
    G.events.length = 0; // Sync once per batch, then discard the play-only sounds and alerts.
  };
}
