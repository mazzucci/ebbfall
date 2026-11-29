import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Game, initSync, schemaJson, version } from '../../src/engine/pkg/endfall_sim.js';

const wasm = readFileSync(new URL('../../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url));
initSync({ module: wasm });
export const build = { sim: version(), wasmSha256: createHash('sha256').update(wasm).digest('hex'), node: process.version, api: 1 };
export const peoples = ['Kingdom', 'Expedition'];
export const schema = JSON.parse(schemaJson());
export function botSeed(seed, seat) {
  return createHash('sha256').update('ebbfall-bot-v1/' + seed + '/' + seat).digest().readUInt32LE();
}
export function createGame(setup) {
  const { map, map_seed, game_seed, seat, factions, levels, ai } = setup;
  const races = factions.map(f => typeof f === 'number' ? f : peoples.indexOf(f));
  if (races.some(r => !Number.isInteger(r) || !peoples[r])) throw Error('Unknown replay faction');
  const g = Game.withSeats(map_seed, levels[1], map.kind, map.side, races, [], ai, seat, map.size);
  const error = g.setGameSeed(game_seed);
  if (error) throw Error(error);
  return g;
}
