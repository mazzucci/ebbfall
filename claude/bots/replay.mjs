// Fresh Game, original setup and recorded wire commands only. Commands on the terminal tick count.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGame, loadEngine } from './game.mjs';
const input = createReadStream(process.argv[2]);
const lines = createInterface({input});
const {value:line} = await lines[Symbol.asyncIterator]().next();
lines.close();
input.destroy();
const match = JSON.parse(line);
if (match.name !== 'ebbfall.match') throw Error('Expected a match header');
const { Game, build } = loadEngine(match.prices);
if (match.build_id !== build.wasmSha256) throw Error('Replay requires the recorded WASM build');
if (match.bot_versions?.some(v => v.sourceArchived === false)) {
  console.warn('Source archive was skipped for this run. Replaying recorded commands.');
}
const game = createGame(match, Game);
// Each computer seat's opening as recorded (older logs draw it again); any switch it made happens again by itself.
if (match.openings != null && !Array.isArray(match.openings)) throw Error('Expected openings as an array');
for (const [seat,name] of (match.openings ?? []).entries()) {
  const error = name == null ? '' : game.setAiOpening(seat,String(name));
  if (error) throw Error('Recorded opening: ' + error);
}
function advance(tick) {
  if (!Number.isSafeInteger(tick) || tick < game.tick() || tick > match.terminal_tick) throw Error('Invalid command tick');
  game.advanceBot(tick);
  if (game.tick() !== tick) throw Error('Replay ended early');
}
for (const {tick,seat,wire} of match.commands) {
  advance(tick);
  game.replayBotCommand(seat,wire);
}
advance(match.terminal_tick);
const hash = game.stateHash();
if (hash !== match.state_hash) throw Error('Replay hash ' + hash + ' differs from recorded ' + match.state_hash);
console.log(JSON.stringify({tick:game.tick(),hash,commands:match.commands.length,winner:game.botWinner()}));
game.free();
