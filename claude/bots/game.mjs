import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wasmPricePackage } from '../../crates/endfall-lab/experiment.mjs';

const shipped = fileURLToPath(new URL('../../src/engine/pkg/', import.meta.url));
const engines = new Map();
export const peoples = ['Kingdom', 'Expedition'];

export function loadEngine(prices) {
  const pkg = prices ? wasmPricePackage(prices) : shipped;
  if (!engines.has(pkg)) {
    const wasm = readFileSync(join(pkg, 'endfall_sim_bg.wasm'));
    const sim = createRequire(import.meta.url)(join(pkg, 'endfall_sim.js'));
    sim.initSync({ module: wasm });
    const build = { sim: sim.version(), wasmSha256: createHash('sha256').update(wasm).digest('hex'), node: process.version, api: 1 };
    engines.set(pkg, { Game: sim.Game, schema: JSON.parse(sim.schemaJson()), build });
  }
  return engines.get(pkg);
}

export function botSeed(seed, seat) {
  return createHash('sha256').update('ebbfall-bot-v1/' + seed + '/' + seat).digest().readUInt32LE();
}
export function createGame(setup, Game = loadEngine(setup.prices).Game) {
  const { map, map_seed, game_seed, seat, factions, levels, ai } = setup;
  const races = factions.map(f => typeof f === 'number' ? f : peoples.indexOf(f));
  if (races.some(r => !Number.isInteger(r) || !peoples[r])) throw Error('Unknown replay faction');
  const g = Game.withSeats(map_seed, levels[1], map.kind, map.side, races, [], ai, seat, map.size);
  const error = g.setGameSeed(game_seed);
  if (error) throw Error(error);
  return g;
}
