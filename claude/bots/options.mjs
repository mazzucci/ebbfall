import { DEFAULT_MAP, MAPS, offered } from '../../src/client/maps.js';
import { profiles } from './profile.mjs';

export function mapIndex(value) {
  const name = value.trim().toLowerCase();
  const random = /^random(?: (64|96|128)(?:x\1)?)?$/.exec(name);
  const index = random
    ? MAPS.findIndex(m => m.name === 'Random' && m.size === Number(random[1] ?? MAPS[DEFAULT_MAP].size))
    : MAPS.findIndex(m => m.name.toLowerCase() === name);
  if (name === 'open plains' || MAPS[index]?.size === 64) throw Error('64x64 maps are disabled for bots: ' + value);
  if (!offered(index)) throw Error('Unknown bot map "' + value + '". Choose an offered 96x96 or 128x128 map.');
  return index;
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
