// The lab's report over game directories: per game the result, game time, turns used, patches accepted and refused
// (refusal reasons tallied) and the bytes of turn output (the token proxy: bytes / 4).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clock } from './game.mjs';

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
/** A reason without its particulars (ids, quoted words, numbers), so like refusals tally together. */
const reasonOf = (s) => s.replace(/"[^"]*"/g, '"…"').replace(/\(.*\)/g, '(…)').replace(/#?\d+/g, 'N').slice(0, 90);

/** One game directory's numbers. */
export function summarize(dir) {
  const file = JSON.parse(readFileSync(join(dir, 'game.json'), 'utf8'));
  const rows = readFileSync(join(dir, 'turns.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const result = existsSync(join(dir, 'result.json')) ? JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) : null;
  const patches = rows.flatMap(r => r.patches);
  const refused = patches.filter(p => p.refused || p.error);
  const reasons = {};
  for (const p of refused) {
    const k = (p.error ? 'adapter: ' : 'sim: ') + reasonOf(p.error ?? p.refused);
    reasons[k] = (reasons[k] ?? 0) + 1;
  }
  const bytes = rows.map(r => Buffer.byteLength(r.output));
  const tick = result?.tick ?? rows.at(-1)?.tick ?? 0;
  return { dir, settings: file.settings, result: result?.result ?? 'playing', how: result?.how ?? null, tick,
    at: clock(tick), turns: file.turns.length, accepted: patches.filter(p => !p.refused && !p.error && p.say === undefined).length,
    refused: refused.length, said: patches.filter(p => p.say !== undefined).length,
    reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1])),
    bytes: { median: median(bytes), max: Math.max(0, ...bytes), total: bytes.reduce((a, b) => a + b, 0) } };
}

export function report(dirs, { json = false } = {}) {
  const games = dirs.map(summarize);
  const done = games.filter(g => g.result !== 'playing');
  const all = { games, wins: done.filter(g => g.result === 'win').length, decided: done.length,
    medianBytes: median(games.map(g => g.bytes.median)) };
  if (json) return JSON.stringify(all, null, 1) + '\n';
  const out = [];
  for (const g of games) {
    const s = g.settings;
    out.push(`${g.dir}: ${g.result}${g.how === 'timeout' ? ' (timeout)' : ''} at ${g.at}, ${g.turns} turns`
      + ` | ${s.people} vs ${s.vs}, seed ${s.seed}, ${s.mapName}`);
    out.push(`  patches ${g.accepted} ok, ${g.refused} refused, ${g.said} said | bytes/turn median ${g.bytes.median},`
      + ` max ${g.bytes.max}, total ${g.bytes.total} (~${Math.round(g.bytes.total / 4)} tokens)`);
    for (const [k, n] of Object.entries(g.reasons)) out.push(`  ${n}x ${k}`);
  }
  out.push(`${all.wins}/${all.decided} won of ${games.length} games`);
  return out.join('\n') + '\n';
}
