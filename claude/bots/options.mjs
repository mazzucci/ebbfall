import { DEFAULT_MAP, MAPS, mapById } from '../../src/client/maps.js';
import { profiles } from './profile.mjs';

export function mapIndex(value) {
  const name = value.trim().toLowerCase();
  const random = /^random(?: (96|128)(?:x\1)?)?$/.exec(name);
  if (/^random 64(x64)?$/.test(name) || name === 'open plains') throw Error('64x64 maps are gone; bots play 96x96 or 128x128: ' + value);
  const map = random
    ? MAPS.find(m => m.random && m.size === Number(random[1] ?? mapById(DEFAULT_MAP).size))
    : MAPS.find(m => !m.random && m.name.toLowerCase() === name);
  if (!map) throw Error('Unknown bot map "' + value + '". Choose a 96x96 or 128x128 map.');
  return map.id;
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
    ticks:integer(v.ticks ?? 54000,1,0xffffffff)};
}
