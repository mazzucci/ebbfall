// The embedded runner's Start button uses the usual seat and postMessage channel.
// No renderer, art loader or animation frame owns this game.
import { ready } from '../engine/index.js';
import { setup } from './menu.js';
import { startSparGame, endClaude } from './claude.js';
import { runFast } from './spar-watch.js';

await ready;
let started = false;
export const game = {
  started: () => started,
  async newGame() {
    if (started) return;
    started = true;
    const clock = startSparGame(setup().map);
    document.getElementById('start').hidden = true;
    await runFast(clock);
    endClaude();
    started = false;
  },
};
