// A match and its child decisions share one trace ID. Keep engine ticks separate from span timestamps.
import { randomBytes } from 'node:crypto';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const id = n => randomBytes(n).toString('hex');
const nanos = ms => String(BigInt(ms) * 1_000_000n);
export class MatchTrace {
  constructor(config) {
    this.match = { name: 'ebbfall.match', trace_id: id(16), span_id: id(8), match_id: config.match_id,
      start_time_unix_nano: nanos(Date.now()), settings: { ...config }, build_id: null, map: null, map_seed: null,
      game_seed: config.seed, factions: null, levels: null, opening_plan: null, terminal_tick: null, state_hash: null };
    this.decisions = [];
  }

  event(kind, data, at = Date.now()) {
    const match = this.match;
    if (kind === 'spar_order') {
      const d = this.decisions.find(d => d.round === data.round);
      if (d) d.attempts.push({ ...data, at, ...(data.error && { accepted: false, applied_tick: null }) });
      return;
    }
    if (kind !== 'game') return;
    switch (data.type) {
      case 'ebbfall:ready': match.build_id = data.build; match.commit = data.commit ?? null; break;
      case 'ebbfall:start':
        Object.assign(match, { map: { ...data.map, kind: data.map_kind, side: 0 }, map_seed: data.map_seed,
          game_seed: data.seed, factions: data.peoples, levels: data.levels, opening_plan: data.plan, opening_adjustments: data.adjusted });
        break;
      case 'ebbfall:decision':
        this.decisions.push({ name: 'ebbfall.decision', trace_id: match.trace_id, span_id: id(8),
          parent_span_id: match.span_id, match_id: match.match_id, start_time_unix_nano: nanos(at),
          round: data.round, trigger: data.trigger, observed_tick: data.tick, digest: data.digest, attempts: [], request_id: null,
          order: null, reason: null, status: 'open', applied_tick: null, adjusted: [], plan: data.digest.plan,
          latency_ms: null, usage: null });
        break;
      case 'ebbfall:receipt': {
        const d = this.decisions.find(d => d.round === data.round);
        if (!d) return;
        const a = d.attempts.find(a => a.request_id === data.request_id && a.accepted === undefined);
        if (a) Object.assign(a, { accepted: data.ok, applied_tick: data.ok ? data.tick : null, plan: data.plan,
          ...(data.error && { error: data.error }), adjusted: data.adjusted });
        if (['accepted', 'missed'].includes(d.status)) return;
        Object.assign(d, { request_id: data.request_id ?? null, order: a ? { fields: a.fields, intents: a.intents } : null,
          reason: a?.reason ?? null, actor: a?.actor ?? (a ? 'agent' : null), status: data.missed ? 'missed' : data.ok ? 'accepted' : 'refused',
          applied_tick: data.ok ? data.tick : null, adjusted: data.adjusted, plan: data.plan, end_time_unix_nano: nanos(at),
          latency_ms: at - Number(BigInt(d.start_time_unix_nano) / 1_000_000n) });
        if (data.ok && d.observed_tick === 0) {
          match.opening_plan = data.plan; match.opening_adjustments = data.adjusted;
        }
        break;
      }
      case 'ebbfall:end':
        Object.assign(match, { result: data.result, terminal_tick: data.tick, state_hash: data.state_hash,
          terminal_digest: data.digest, end_time_unix_nano: nanos(at) });
    }
  }

  save(dir, error) {
    const m = this.match;
    if (error) { m.failure = String(error.message || error); m.result ??= 'failure'; }
    m.end_time_unix_nano ??= nanos(Date.now());
    for (const d of this.decisions) {
      if (d.status === 'open') d.status = 'interrupted';
      d.end_time_unix_nano ??= m.end_time_unix_nano;
    }
    this.write(dir);
  }

  write(dir) {
    const m = this.match;
    const rows = [m, ...this.decisions];
    const lines = [`# Match ${m.match_id}`, '', `${m.settings.as} vs ${m.settings.vs} on ${m.map?.name ?? 'unknown map'}. Game seed ${m.game_seed}. Result **${m.result ?? 'running'}**, tick ${m.terminal_tick ?? 'unknown'}.`];
    if (m.failure) lines.push('', m.failure);
    for (const [i,d] of this.decisions.entries()) {
      const next = this.decisions[i+1]?.digest ?? m.terminal_digest;
      lines.push('', `- **${d.digest.at} · tick ${d.observed_tick}** (${d.trigger?.join(', ') ?? 'scheduled'}) — ${d.digest.you.bank} ${d.digest.you.money_name}, army worth ${d.digest.you.army.value}, enemy army in sight worth ${d.digest.enemy.in_sight.army_value}.`,
        `  ${d.actor === 'budget' ? 'Budget pass' : d.status}: ${d.order ? [d.order.fields, ...d.order.intents].filter(Boolean).join(' ') || 'pass' : 'no order'}. ${d.reason ?? ''}${d.applied_tick !== null ? ' Applied at tick ' + d.applied_tick + '.' : ''}${d.adjusted.length ? ' Adjusted: ' + d.adjusted.join(', ') + '.' : ''}`);
      if (next) lines.push(`  By ${next.at}: ${next.why.join(', ') || 'no key event'}. Trained ${JSON.stringify(next.since_last.trained)}, lost ${next.since_last.lost.value}, killed ${next.since_last.killed.value} in value.`);
    }
    for (const [ext, content] of [['jsonl', rows.map(x => JSON.stringify(x)).join('\n')], ['md', lines.join('\n')]]) {
      const path = join(dir, m.match_id + '.' + ext);
      writeFileSync(path + '.tmp', content + '\n');
      renameSync(path + '.tmp', path);
    }
  }
}

export function batchSummary(traces) {
  const finished = traces.filter(t => t.match.terminal_tick != null);
  const count = r => traces.filter(t => t.match.result === r).length;
  return { wins: count('won'), losses: count('lost'), timeouts: count('timeout'),
    failures: traces.filter(t => t.match.failure).length, missed_decisions: traces.flatMap(t => t.decisions).filter(d => d.status === 'missed').length,
    mean_length_seconds: finished.length ? finished.reduce((n,t) => n+t.match.terminal_tick,0)/finished.length/30 : null };
}

export function receipt(d) {
  return { trigger: d.trigger, status: d.status, request_id: d.request_id, applied_tick: d.applied_tick, adjusted: d.adjusted, plan: d.plan };
}
