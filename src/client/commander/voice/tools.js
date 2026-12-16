// The voice commander's tools, provider-neutral (JSON Schema; each provider converts them): `plan_edit` takes the text
// commander's JSON lines (adapter.js, taught in claude/commander-lab/PROMPT.md) and applies each through `planEdit`;
// `details` answers a question about the game from the header (details.js). `runTool` runs a call against a game
// handle and returns the result the model reads, plus what was applied (for the runner's measures).
//
// The game handle: { ctx() (adapter.js's context, with a fresh header), apply(wire) ("" or the sim's refusal),
//   header() (the commander header object), status() (the plan status object) }.
import { adapt } from '../adapter.js';
import { details, TOPICS } from './details.js';

export const TOOLS = [
  {
    name: 'plan_edit',
    description: 'Change the plan: one JSON object per line, exactly as the commander rules teach (an item inserts it, '
      + '"op" edits, ids are yours and never reused). Each line comes back ok, refused with the reason, or an error to fix. '
      + 'Speak instead of sending "say" lines.',
    parameters: {
      type: 'object',
      properties: {
        lines: { type: 'array', items: { type: 'string' }, description: 'JSON lines, e.g. {"id":3,"train":"Knight","n":5}' },
      },
      required: ['lines'],
    },
  },
  {
    name: 'details',
    description: 'Look something up before you act or answer: workers (where they mine), army (your groups and labels), '
      + 'enemy (their army last seen, units in sight with ids, buildings you know), sites (free building spots near a '
      + 'place, for a kind), buildings (yours, with ids and queues), income (gold, mining rate, places), plan (your items '
      + 'and their states), mines (ids, roles, gold, workers). Sight only: what your seat sees and remembers.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: TOPICS },
        near: { type: 'string', description: 'A place: a mine role ("their natural"), "your main base", or "tx,ty"' },
        kind: { type: 'string', description: 'For sites: the building kind, e.g. "Barracks"' },
      },
      required: ['topic'],
    },
  },
];

/** A plan_edit call's lines: a list of strings or objects, or one string of lines. */
function linesOf(args) {
  const v = args?.lines ?? args?.edits;
  if (typeof v === 'string') return v.split('\n').map(s => s.trim()).filter(Boolean);
  if (Array.isArray(v)) return v.map(x => typeof x === 'string' ? x.trim() : JSON.stringify(x)).filter(Boolean);
  return null;
}

/** The short name of a line's item for the result: "#3", "cancel #3", "clear". */
function label(o) {
  if (!o || typeof o !== 'object') return null;
  const op = o.op ?? 'insert';
  if (op === 'insert') return o.id !== undefined ? `#${o.id}` : null;
  return o.id !== undefined ? `${op} #${o.id}` : op;
}

/**
 * Run one tool call. Returns `{result, applied}`: `result` the plain object the model reads; `applied` the wire edits
 * the sim took ([{wire, line}]), and `rows` each line as the lab's patches record it ({line, error|refused|say}).
 */
export function runTool({ name, args }, game) {
  if (name === 'details') {
    const r = details(args ?? {}, game.header(), game.status());
    return { result: r, applied: [], rows: [] };
  }
  if (name !== 'plan_edit') return { result: { error: `no tool "${name}" (plan_edit, details)` }, applied: [], rows: [] };
  const lines = linesOf(args);
  if (!lines?.length) return { result: { error: 'lines: a list of JSON lines' }, applied: [], rows: [] };
  const results = [], applied = [], rows = [];
  for (const [i, line] of lines.entries()) {
    let o = null;
    try { o = JSON.parse(line); } catch { /* adapt says so */ }
    const what = label(o) ?? `line ${i + 1}`;
    const r = adapt(line, game.ctx());
    if (r.say !== undefined) {
      results.push(`${what}: say lines are not needed, speak instead`);
      rows.push({ line, say: r.say });
    } else if (r.error) {
      results.push(`${what} error: ${r.error}`);
      rows.push({ line, error: r.error });
    } else {
      const why = game.apply(r.wire);
      results.push(why ? `${what} refused: ${why}` : `${what} ok`);
      rows.push(why ? { line, refused: why } : { line });
      if (!why) applied.push({ wire: r.wire, line });
    }
  }
  const ok = rows.filter(r => !r.error && !r.refused && r.say === undefined).length;
  return { result: { results, ok, notOk: rows.length - ok }, applied, rows };
}
