import { parseArgs } from 'node:util';
import { MAPS, DEFAULT_MAP } from '../../../src/client/maps.js';
import { decisionDefaults, factions, LEVELS } from '../../../src/client/sparring.js';
import { strategyList } from './strategy.mjs';

export function validateAgent(o) {
  if (!['claude', 'codex'].includes(o.agent)) throw new Error('Choose --agent claude|codex');
  if (o.model !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(o.model)) throw new Error('Invalid --model name');
  if (o.effort !== undefined && (o.agent !== 'codex' || !['low', 'medium', 'high'].includes(o.effort))) {
    throw new Error('--effort low|medium|high applies to the Codex backend');
  }
}

export function options(args) {
  const defaults = { games: 1, as: 'expedition', vs: 'hard', ...decisionDefaults, seed: 1, parallel: 4, ceiling: 150000,
    agent: 'claude', map: DEFAULT_MAP, deadline: 120, cap: 1800 };
  const strings = Object.fromEntries(Object.keys(defaults).map(k => [k, { type: 'string' }]));
  const { values } = parseArgs({ args, options: { ...strings,
    ...Object.fromEntries(['model', 'effort', 'strategy', 'strategies'].map(k => [k, { type: 'string' }])),
    watch: { type: 'boolean' }, headed: { type: 'boolean' }, braintrust: { type: 'boolean' }, stub: { type: 'boolean' } } });
  const o = { ...defaults, ...values };
  o.watch = !!(values.watch || values.headed);
  if (o.watch && values.parallel === undefined) o.parallel = 2;
  if (!['events', 'every'].includes(o.decide)) throw new Error('Choose --decide every|events');
  validateAgent(o);
  o.strategies = strategyList(values.strategy, values.strategies);
  if (!factions.includes(o.as) || !LEVELS.includes(o.vs)) throw new Error('Choose --as expedition|kingdom and --vs easy|medium|hard');
  if (!/^\d+$/.test(o.map)) o.map = MAPS.findIndex(m => m.name.toLowerCase() === String(o.map).toLowerCase());
  for (const [key, max] of Object.entries({ games: Number.MAX_SAFE_INTEGER, parallel: Number.MAX_SAFE_INTEGER, decision: 1800, checkin: 1800, seed: 0xffffffff,
    ceiling: Number.MAX_SAFE_INTEGER, map: MAPS.length-1, deadline: 3600, cap: 1800 })) {
    const min = ['map','seed'].includes(key) ? 0 : 1;
    if (!/^\d+$/.test(o[key]) || +o[key] < min || +o[key] > max) throw new Error(`--${key} must be an integer from ${min} to ${max}`);
    o[key] = Number(o[key]);
  }
  return o;
}
