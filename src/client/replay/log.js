// A saved sparring trace has one match followed by its decisions. Read only the replay inputs.
import { FACTIONS, DIFF } from '../../engine/constants.js';
import { MAP_KINDS, SIZES } from '../maps.js';

const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const pair = (values, valid) => Array.isArray(values) && values.length === 2 && values.every(valid);
const race = name => Object.keys(FACTIONS).find(k => k === name || FACTIONS[k].name === name);

export function parseTrace(text) {
  const rows = text.trim().split(/\r?\n/).filter(line => line.trim()).map((line, i) => {
    try { return JSON.parse(line); }
    catch { throw new Error(`Invalid JSON on line ${i + 1}.`); }
  });
  const [match, ...decisions] = rows;
  if (match?.name !== 'ebbfall.match') throw new Error('Choose a sparring JSONL file that begins with a match record.');
  const { map } = match;
  if (!uint(match.map_seed) || !uint(match.game_seed) || !uint(map?.kind) || !MAP_KINDS[map.kind] ||
      !SIZES.some(s => s.size === map.size) || ![0, 1].includes(map.side) ||
      !pair(match.factions, race) || !pair(match.levels, n => uint(n) && n < DIFF.length) ||
      typeof match.opening_plan !== 'string' || !match.opening_plan.length)
    throw new Error('The match is missing a supported map, seeds, factions, levels or opening plan.');
  if (match.openings != null && !pair(match.openings, n => n === null || typeof n === 'string' && n.length > 0))
    throw new Error('The match names its openings as neither a name nor null for each seat.');
  if (!uint(match.terminal_tick) || !uint(match.state_hash) || typeof match.result !== 'string' || !match.result)
    throw new Error('This log is incomplete. A finished match record needs a terminal tick, state hash and result.');

  const changes = [];
  for (const [i, d] of decisions.entries()) {
    if (d?.name !== 'ebbfall.decision' || d.match_id !== match.match_id || !uint(d.observed_tick) ||
        d.observed_tick > match.terminal_tick || !['accepted', 'refused', 'missed', 'interrupted'].includes(d.status))
      throw new Error(`Invalid decision on line ${i + 2}.`);
    if (d.order != null && (typeof d.order.fields !== 'string' || !Array.isArray(d.order.intents) ||
        !d.order.intents.every(x => typeof x === 'string')))
      throw new Error(`Invalid order on line ${i + 2}.`);
    if (d.status !== 'accepted') continue;
    if (!d.order || !uint(d.applied_tick) || d.applied_tick < d.observed_tick || d.applied_tick > match.terminal_tick)
      throw new Error(`Missing order or invalid applied tick on line ${i + 2}.`);
    // Tick zero's receipt is already in opening_plan. Only later non-pass orders change the sim.
    const { fields, intents } = d.order;
    if (d.applied_tick && (fields || intents.length)) {
      const code = intents.length ? [fields || '1', ...intents.map(i => 'x' + i)].join('.') : fields;
      changes.push({ tick: d.applied_tick, code });
    }
  }
  return { match, races: match.factions.map(race), decisions: decisions.sort((a, b) => a.observed_tick - b.observed_tick),
    changes: changes.sort((a, b) => a.tick - b.tick) };
}
