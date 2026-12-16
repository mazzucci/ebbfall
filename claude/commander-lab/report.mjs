// The lab's report over game directories: per game the result, game time, turns used, patches accepted and refused
// (refusal reasons tallied), the bytes of turn output (the token proxy: bytes / 4), the sim's order-to-action timing and
// how it was played (measures.mjs); and `samples`, a few turns per game with their wake lines and replies.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clock } from './game.mjs';
import { measures, sampleTurns, streamOf } from './measures.mjs';

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
/** The p-th quantile (0..1) of numbers, nearest rank. */
const quantile = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
};
const secs = (ticks) => ticks === null ? null : Math.round(ticks / 3) / 10;

/** A reason without its particulars (ids, quoted words, numbers), so like refusals tally together. */
const reasonOf = (s) => s.replace(/"[^"]*"/g, '"…"').replace(/\(.*\)/g, '(…)').replace(/#?\d+/g, 'N').slice(0, 90);

/** A model-played game's calls (calls.jsonl): the model, its cost, latency per turn and tokens; null for other games. */
function modelOf(dir) {
  const path = join(dir, 'calls.jsonl');
  if (!existsSync(path)) return null;
  const calls = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  if (!calls.length) return null;
  const failedPath = join(dir, 'calls.failed.jsonl');
  const failed = existsSync(failedPath) ? readFileSync(failedPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const sum = (k) => calls.reduce((a, c) => a + (c.tokens?.[k] ?? 0), 0);
  const s = (x) => x === null ? null : Math.round(x / 100) / 10;
  // latency in seconds, over all calls and per urgency (urgent: a `!!` turn; background: the rest)
  const lat = (cs) => {
    const ms = (k) => cs.map(c => c.latency?.[k]).filter(x => x !== null && x !== undefined);
    return { calls: cs.length, effort: [...new Set(cs.map(c => c.effort))].join('/'),
      firstLine: { median: s(quantile(ms('first'), 0.5)), p90: s(quantile(ms('first'), 0.9)) },
      lastLine: { median: s(quantile(ms('last'), 0.5)), p90: s(quantile(ms('last'), 0.9)) } };
  };
  const all = lat(calls);
  const by = Object.fromEntries(['urgent', 'background'].map(w => [w, lat(calls.filter(c => c.why === w))]).filter(([, v]) => v.calls));
  return { name: calls[0].model, effort: all.effort, calls: calls.length, failed: failed.length,
    cost: Math.round([...calls, ...failed].reduce((a, c) => a + (c.cost ?? 0), 0) * 1e4) / 1e4,
    firstLine: all.firstLine, lastLine: all.lastLine, by,
    tokens: { input: sum('input'), cached: sum('cached'), output: sum('output'), reasoning: sum('reasoning') } };
}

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
  // the sim's share of order to action: a turn's patches applied, its first item's action announced, then carried out
  const samples = rows.flatMap(r => r.timing ?? []);
  const toAnnounce = samples.map(t => t.announced - t.applied), toAction = samples.map(t => t.at - t.announced);
  const timing = { samples: samples.length,
    announce: { median: secs(quantile(toAnnounce, 0.5)), p90: secs(quantile(toAnnounce, 0.9)) },
    action: { median: secs(quantile(toAction, 0.5)), p90: secs(quantile(toAction, 0.9)) } };
  const tick = result?.tick ?? rows.at(-1)?.tick ?? 0;
  return { play: measures(rows, tick), model: modelOf(dir), dir, settings: file.settings, result: result?.result ?? 'playing', how: result?.how ?? null, tick,
    at: clock(tick), turns: file.turns.length, accepted: patches.filter(p => !p.refused && !p.error && p.say === undefined).length,
    refused: refused.length, said: patches.filter(p => p.say !== undefined).length,
    reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1])),
    bytes: { median: median(bytes), max: Math.max(0, ...bytes), total: bytes.reduce((a, b) => a + b, 0) }, timing };
}

const counts = (o) => Object.entries(o).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';

/** The play measures as a few lines. */
function playLines(p) {
  const a = p.actions, w = p.wakes;
  return [
    `  edits: ${counts(p.patchKinds)} | items: ${counts(p.itemTypes)}`,
    `  plan changes ${p.changesPerMinute}/min, longest quiet ${p.longestQuiet} turns | !! wakes ${w.total}, replies changing`
      + ` the plan ${w.changed} (${w.share === null ? '-' : Math.round(w.share * 100) + '%'})`,
    `  actions ${a.total} (${a.perMinute}/min, peak ${a.peakMinute} in a minute), from standing items`
      + ` ${a.standingShare === null ? '-' : Math.round(a.standingShare * 100) + '%'}`,
    `  first attack to first change (s): ${p.attacks.length ? p.attacks.map(x => `${x.place} ${x.response ?? 'none'}`).join('; ')
      + ` | median ${p.attackResponse ?? '-'}` : 'no attacks'}`,
  ];
}

/** A few turns per game, readable: each turn's wake lines and the reply to it as sent, with how each line went. */
export function samples(dirs, n = 5) {
  const out = [];
  for (const dir of dirs) {
    const rows = readFileSync(join(dir, 'turns.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    out.push(`=== ${dir}`);
    for (const { i, why } of sampleTurns(rows, n)) {
      const r = rows[i], reply = rows[i + 1];
      out.push(`--- turn ${r.turn} at ${clock(r.tick)}: ${why}`);
      const you = r.output.split('\n').find(l => l.startsWith('you: '));
      if (you) out.push(you);
      const lines = streamOf(r);
      out.push(lines.length ? 'wake lines:' : 'wake lines: none (the minute ran out)');
      out.push(...lines.map(l => '  ' + l.line));
      const plan = r.output.split('\n').filter(l => /^(plan|  #)/.test(l));
      out.push(...plan);
      if (!reply) { out.push('reply: none (the game ended)'); continue; }
      out.push(reply.patches.length ? 'reply:' : 'reply: (empty)');
      for (const p of reply.patches) {
        const how = p.say !== undefined ? 'said' : p.error ? `error: ${p.error}` : p.refused ? `refused: ${p.refused}` : 'ok';
        out.push(`  ${p.line}  -> ${how}`);
      }
    }
  }
  return out.join('\n') + '\n';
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
    const t = g.timing;
    if (t.samples) {
      out.push(`  order to announced action (s): median ${t.announce.median}, p90 ${t.announce.p90}; announced to carried out:`
        + ` median ${t.action.median}, p90 ${t.action.p90} (${t.samples} turns)`);
    }
    for (const [k, n] of Object.entries(g.reasons)) out.push(`  ${n}x ${k}`);
    out.push(...playLines(g.play));
    const m = g.model;
    if (m) {
      out.push(`  model ${m.name} (effort ${m.effort}): ${m.calls} calls${m.failed ? `, ${m.failed} failed` : ''}, $${m.cost} |`
        + ` first line s median ${m.firstLine.median}, p90 ${m.firstLine.p90}; last line median ${m.lastLine.median},`
        + ` p90 ${m.lastLine.p90} | tokens in ${m.tokens.input} (cached ${m.tokens.cached}), out ${m.tokens.output}`
        + ` (reasoning ${m.tokens.reasoning})`);
      for (const [w, v] of Object.entries(m.by ?? {})) {
        out.push(`    ${w} (effort ${v.effort}): ${v.calls} calls | first line s median ${v.firstLine.median}, p90 ${v.firstLine.p90};`
          + ` last line median ${v.lastLine.median}, p90 ${v.lastLine.p90}`);
      }
    }
  }
  out.push(`${all.wins}/${all.decided} won of ${games.length} games`);
  return out.join('\n') + '\n';
}
