import { parseArgs } from 'node:util';
import { MAPS, DEFAULT_MAP, mapById, retiredMap } from '../../../src/client/maps.js';
import { factions, LEVELS } from '../../../src/client/sparring.js';

export function options(args) {
  const defaults = { games: 1, as: 'expedition', vs: 'hard', decision: 30, seed: 1, parallel: 2, ceiling: 150000,
    map: DEFAULT_MAP, deadline: 120, cap: 1800 };
  const strings = Object.fromEntries(Object.keys(defaults).map(k => [k, { type: 'string' }]));
  const { values } = parseArgs({ args, options: { ...strings, stub: { type: 'boolean' } } });
  const o = { ...defaults, ...values };
  if (!factions.includes(o.as) || !LEVELS.includes(o.vs)) throw new Error('Choose --as expedition|kingdom and --vs easy|medium|hard');
  if (!/^\d+$/.test(o.map)) o.map = MAPS.find(m => m.name.toLowerCase() === String(o.map).toLowerCase())?.id;
  if (retiredMap(Number(o.map))) o.map = DEFAULT_MAP;
  if (!mapById(Number(o.map))) throw new Error('Unknown --map ID or menu name');
  o.map = Number(o.map);
  for (const [key, max] of Object.entries({ games: Number.MAX_SAFE_INTEGER, parallel: Number.MAX_SAFE_INTEGER, decision: 1800, seed: 0xffffffff,
    ceiling: Number.MAX_SAFE_INTEGER, deadline: 3600, cap: 1800 })) {
    const min = key === 'seed' ? 0 : 1;
    if (!/^\d+$/.test(o[key]) || +o[key] < min || +o[key] > max) throw new Error(`--${key} must be an integer from ${min} to ${max}`);
    o[key] = Number(o[key]);
  }
  return o;
}
