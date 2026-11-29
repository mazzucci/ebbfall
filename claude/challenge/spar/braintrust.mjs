import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
import { receipt } from './trace.mjs';

// Only the exporter sees file credentials. Never source a shell or modify process.env.
export function braintrustConfig(env, read = () => readFileSync(join(homedir(), '.config/ebbfall/braintrust.env'), 'utf8')) {
  let file = {};
  if (!env.BRAINTRUST_API_KEY || !env.BRAINTRUST_PROJECT_ID) {
    try { file = parseEnv(read()); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read Braintrust configuration'); }
  }
  const get = k => env[k] || file[k];
  return { key: get('BRAINTRUST_API_KEY'), project: get('BRAINTRUST_PROJECT_ID'),
    otlp: get('BRAINTRUST_OTLP_URL'), api: get('BRAINTRUST_API_URL') };
}

function attributes(fields) {
  return Object.entries(fields).filter(([, v]) => v != null).map(([key, v]) => {
    let value;
    if (Number.isSafeInteger(v)) value = { intValue: String(v) };
    else if (typeof v === 'number') value = { doubleValue: v };
    else value = { stringValue: typeof v === 'string' ? v : JSON.stringify(v) };
    return { key, value };
  });
}

function span(row, fields) {
  return { traceId: row.trace_id, spanId: row.span_id, ...(row.parent_span_id && { parentSpanId: row.parent_span_id }),
    name: row.name, kind: 1, startTimeUnixNano: row.start_time_unix_nano, endTimeUnixNano: row.end_time_unix_nano,
    attributes: attributes(fields) };
}

function payload(spans) {
  return { resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'ebbfall-sparring' }) },
    scopeSpans: [{ scope: { name: 'ebbfall.sparring' }, spans }] }] };
}

function tokensIn(usage) {
  // Claude reports cache reads and writes separately. Codex already includes cached input.
  if (!Number.isFinite(usage?.input_tokens)) return null;
  return usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

export function otlpPayload({ match, decisions }, review) {
  const s = match.settings;
  const usage = [match.preflight_usage, ...decisions.map(d => d.usage)].filter(Boolean);
  const metadata = { type: 'match', batch_id: s.batch_id, match_id: match.match_id,
    agent: s.stub ? 'stub' : s.agent ?? 'claude', model: s.stub ? null : s.model ?? 'backend default',
    effort: s.stub ? null : s.effort ?? (s.agent === 'codex' ? 'backend default' : null), strategy: s.strategy ?? 'unassigned',
    side: s.as, opponent_level: s.vs, map: match.map, map_seed: match.map_seed, game_seed: match.game_seed,
    decide: s.decide ?? 'every', decision: s.decision, checkin: s.checkin ?? null, deadline: s.deadline,
    build_id: match.build_id, commit: match.commit ?? null, result: match.result, terminal_tick: match.terminal_tick,
    game_length_seconds: match.terminal_tick == null ? null : match.terminal_tick / 30,
    decisions: decisions.length, missed_decisions: decisions.filter(d => d.status === 'missed').length,
    tokens_in: usage.reduce((n, u) => n + (tokensIn(u) ?? 0), 0), tokens_out: usage.reduce((n, u) => n + (u.output_tokens ?? 0), 0),
    new_tokens: match.new_tokens, ...review?.metadata };
  const root = span(match, { 'braintrust.metadata': metadata, 'braintrust.scores': review?.scores });
  const children = decisions.map(d => span(d, { 'braintrust.input_json': d.digest,
    'ebbfall.round': d.round, 'ebbfall.observed_tick': d.observed_tick,
    'ebbfall.trigger': d.trigger ?? [d.observed_tick === 0 ? 'opening' : 'check-in'],
    'ebbfall.reason': d.reason, 'ebbfall.order': d.order, 'ebbfall.actor': d.actor, 'ebbfall.receipt': receipt(d),
    'ebbfall.attempts': d.attempts, 'ebbfall.latency_ms': d.latency_ms, 'ebbfall.usage': d.usage,
    'gen_ai.usage.input_tokens': tokensIn(d.usage), 'gen_ai.usage.output_tokens': d.usage?.output_tokens }));
  return payload([root, ...children]);
}

export function batchPayload(batchId, matches, summary, counts, start, end) {
  const ids = matches.map(m => m.trace_id);
  // Reviewing the same set again addresses the same summary trace.
  const hash = createHash('sha256').update(JSON.stringify([batchId, [...ids].sort()])).digest('hex');
  const row = { name: 'ebbfall.batch_summary', trace_id: hash.slice(0, 32), span_id: hash.slice(32, 48),
    start_time_unix_nano: String(BigInt(start) * 1000000n), end_time_unix_nano: String(BigInt(end) * 1000000n) };
  return payload([span(row, { 'braintrust.metadata': { type: 'batch_summary', batch_id: batchId, match_trace_ids: ids, counts },
    'braintrust.output': summary })]);
}

export function braintrustExporter(enabled, env = process.env, send = fetch, log = console.error, read) {
  const config = enabled && braintrustConfig(env, read);
  if (!config?.key || !config.project) {
    if (enabled) log('Braintrust export skipped. Set BRAINTRUST_API_KEY and BRAINTRUST_PROJECT_ID.');
    return { match: async () => {}, coach: async () => {}, batch: async () => {} };
  }
  const { key, project } = config;
  if (!/^[a-zA-Z0-9-]+$/.test(project)) throw new Error('Invalid Braintrust project ID');
  const api = config.api || (config.otlp ? new URL(config.otlp).origin : 'https://api.braintrust.dev');
  const endpoint = config.otlp || new URL('/otel/v1/traces', api).href;
  async function post(url, body) {
    let response;
    try {
      response = await send(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json', 'x-bt-parent': 'project_id:' + project },
        body: JSON.stringify(body) });
    } catch { throw new Error('Braintrust export failed to connect'); }
    if (!response.ok) throw new Error('Braintrust export failed (HTTP ' + response.status + ')');
    let reply;
    try { const body = await response.text(); reply = body && JSON.parse(body); }
    catch { throw new Error('Invalid Braintrust response'); }
    if (Number(reply?.partialSuccess?.rejectedSpans) > 0) throw new Error('Braintrust rejected spans');
    return reply;
  }
  return {
    match: trace => post(endpoint, otlpPayload(trace)),
    batch: (...args) => post(endpoint, batchPayload(...args)),
    async coach(trace, review) {
      // REST merges address the stored row id, which is distinct from the two OTLP ids.
      const { trace_id, span_id } = trace.match;
      if (!/^[0-9a-f]{32}$/.test(trace_id) || !/^[0-9a-f]{16}$/.test(span_id)) throw new Error('Invalid match span IDs');
      const query = `SELECT id FROM project_logs('${project}') WHERE root_span_id = '${trace_id}' AND span_id = '${span_id}' LIMIT 1`;
      const rows = await post(new URL('/btql', api).href, { query });
      if (!Array.isArray(rows?.data)) throw new Error('Invalid Braintrust span lookup');
      if (!rows.data.length) return post(endpoint, otlpPayload(trace, review)); // coach-only export
      const id = rows.data[0].id;
      if (typeof id !== 'string' || !id) throw new Error('Missing Braintrust row ID');
      return post(new URL('/v1/project_logs/' + project + '/insert', api).href, { events: [{
        id, root_span_id: trace_id, span_id, _is_merge: true, metadata: review.metadata, scores: review.scores,
      }] });
    },
  };
}
