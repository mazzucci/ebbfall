import { DEFAULT_MAP, MAPS, SIZES, mapById } from '../../src/client/maps.js';
import { mulberry } from '../../src/engine/util.js';
import { prepareWasmPrices } from '../../crates/endfall-lab/experiment.mjs';
import { profiles } from './profile.mjs';

export function mapIndex(value) {
  const name = value.trim().toLowerCase();
  if (name.startsWith('id:')) {
    const map = /^id:(\d+)$/.exec(name);
    if (map && mapById(Number(map[1]))) return Number(map[1]);
    throw Error('Unknown bot map ID: ' + value);
  }
  const random = /^random(?: (96|128)(?:x\1)?)?$/.exec(name);
  if (/^random 64(x64)?$/.test(name) || name === 'open plains') throw Error('64x64 maps are gone; bots play 96x96 or 128x128: ' + value);
  const map = random
    ? MAPS.find(m => m.random && m.size === Number(random[1] ?? mapById(DEFAULT_MAP).size))
    : MAPS.find(m => !m.random && m.name.toLowerCase() === name);
  if (!map) throw Error('Unknown bot map "' + value + '". Choose a 96x96 or 128x128 map.');
  return map.id;
}

// MapKind order in the sim. Its EtherStorm character is called Heartland in player text.
const kinds = ['Standard','DeepFields','Heartland','OpenPlains','Labyrinth','Barren'];

export function resolveBotMap(value) {
  const spec = value.trim();
  if (!spec.startsWith('kind:')) return mapById(mapIndex(spec));
  const [,character,size,seed,...extra] = spec.split(':');
  const kind = kinds.indexOf(character);
  if (extra.length || kind < 0 || !['96','128'].includes(size) || !/^\d+$/.test(seed) || Number(seed) > 0xffffffff) {
    throw Error('Invalid bot map "' + spec + '". Expected kind:<name>:<96|128>:<uint32 seed>, with name ' + kinds.join(', ') + '.');
  }
  return {name:`kind:${character}:${size}:${Number(seed)}`,kind,size:Number(size),seed:Number(seed)};
}

export function botMapLabel(map) {
  return map.random ? 'Random ' + map.size : map.name;
}

export function duelStarts(size,seed,swap = false) {
  const count = SIZES.find(m => m.size === size).seats;
  const draw = (mulberry(seed)() * 2 ** 32) >>> 0;
  // sim map::seat_starts rotates by side % count, then rotates the seats by (side / count) % 2.
  // Toggling the count bit trades the two occupied starts on both supported (power-of-two) rings.
  const side = swap ? (draw ^ count) >>> 0 : draw;
  const first = (side % count + (Math.floor(side / count) % 2) * count / 2) % count;
  return {side, starts:[first, (first + count / 2) % count]};
}

export function integer(value, min, max) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw Error('Integer outside allowed range: ' + value);
  return n;
}

export function profileName(name) {
  if (!Object.hasOwn(profiles,name)) throw Error('Unknown bot profile: ' + name);
  return name;
}

export function matchOptions(v) {
  return {profile:profileName(v.profile ?? 'master'), deadline:integer(v.deadline ?? 200,1,60000),
    ticks:integer(v.ticks ?? 54000,1,0xffffffff),
    prices:v.prices === undefined ? undefined : prepareWasmPrices(v.prices)};
}
