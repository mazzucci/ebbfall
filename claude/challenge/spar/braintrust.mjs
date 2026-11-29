import { receipt } from './trace.mjs';

// OTLP/HTTP JSON. Trace IDs are hex and 64-bit timestamps and integer values are decimal strings.
function attributes(fields) {
  return Object.entries(fields).filter(([, v]) => v != null).map(([key, v]) => {
    let value;
    if (Number.isSafeInteger(v)) value = { intValue: String(v) };
    else if (typeof v === 'boolean') value = { boolValue: v };
    else value = { stringValue: typeof v === 'string' ? v : JSON.stringify(v) };
    return { key, value };
  });
}

function span(row, fields) {
  return { traceId: row.trace_id, spanId: row.span_id, ...(row.parent_span_id && { parentSpanId: row.parent_span_id }),
    name: row.name, kind: 1, startTimeUnixNano: row.start_time_unix_nano, endTimeUnixNano: row.end_time_unix_nano,
    attributes: attributes(fields) };
}

export function otlpPayload({ match, decisions }, report) {
  const root = span(match, { 'ebbfall.match_id': match.match_id, 'ebbfall.side': match.settings.as,
    'ebbfall.opponent': match.settings.vs, 'ebbfall.strategy': match.settings.strategy, 'ebbfall.result': match.result,
    'ebbfall.seed': match.game_seed, 'ebbfall.terminal_tick': match.terminal_tick, 'ebbfall.new_tokens': match.new_tokens,
    'ebbfall.agent': match.settings.agent, 'gen_ai.request.model': match.settings.model, 'ebbfall.coach': report });
  const children = decisions.map(d => span(d, { 'ebbfall.round': d.round, 'ebbfall.observed_tick': d.observed_tick,
    'ebbfall.reason': d.reason, 'ebbfall.order': d.order, 'ebbfall.actor': d.actor, 'ebbfall.receipt': receipt(d),
    'ebbfall.attempts': d.attempts, 'ebbfall.latency_ms': d.latency_ms, 'ebbfall.usage': d.usage,
    'gen_ai.usage.input_tokens': d.usage?.input_tokens, 'gen_ai.usage.output_tokens': d.usage?.output_tokens }));
  return { resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'ebbfall-sparring' }) },
    scopeSpans: [{ scope: { name: 'ebbfall.sparring' }, spans: [root, ...children] }] }] };
}

export function braintrustExporter(enabled, env = process.env, send = fetch, log = console.error) {
  if (enabled && !env.BRAINTRUST_API_KEY) log('Braintrust export skipped. BRAINTRUST_API_KEY is unset.');
  if (!enabled || !env.BRAINTRUST_API_KEY) return async () => {};
  return async (trace, report) => {
    let response;
    try {
      response = await send(env.BRAINTRUST_OTLP_URL || 'https://api.braintrust.dev/otel/v1/traces', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + env.BRAINTRUST_API_KEY, 'content-type': 'application/json',
          'x-bt-parent': 'project_name:' + (env.BRAINTRUST_PROJECT || 'ebbfall-sparring') },
        body: JSON.stringify(otlpPayload(trace, report)),
      });
    } catch { throw new Error('Braintrust export failed to connect'); }
    if (!response.ok) throw new Error('Braintrust export failed (HTTP ' + response.status + ')');
    const body = await response.text();
    let reply;
    try { reply = body && JSON.parse(body); } catch { throw new Error('Invalid OTLP response'); }
    if (Number(reply?.partialSuccess?.rejectedSpans) > 0) throw new Error('Braintrust rejected spans');
  };
}
