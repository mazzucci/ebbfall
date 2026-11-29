import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { options } from '../claude/challenge/spar/options.mjs';
import { strategyAt } from '../claude/challenge/spar/strategy.mjs';
import { seatTools } from '../claude/challenge/spar/tools.mjs';
import { codexArgs, codexResult, seatModel } from '../claude/challenge/spar/codex.mjs';
import { newTokens } from '../claude/challenge/spar/agent.mjs';
import { parseMatch, matchInput, batchInput, batchReport } from '../claude/challenge/spar/review.mjs';
import { braintrustExporter, otlpPayload } from '../claude/challenge/spar/braintrust.mjs';

// Original match record and rounds 1, 2 and 20 of milestone 1's real Expedition–Hard match.
const log = readFileSync(new URL('./fixtures/sparring/hard-excerpt.jsonl', import.meta.url), 'utf8');
const trace = parseMatch(log);
const cwd = '/tmp/empty seat', catalog = '/tmp/restricted-model.json';
const transport = { command: '/usr/bin/node', args: ['/checkout with spaces/mcp.mjs'],
  env: { EBBFALL_SEAT_TOOLS: '1', EBBFALL_SEAT_ROUND: '8', EBBFALL_SEAT_SOCKET: '/tmp/private/seat.sock' } };

test('strategy assignment follows game index even if workers start later games first', () => {
  const { strategies } = options(['--agent', 'codex', '--effort', 'medium', '--strategies', 'rush, expand-wide,free']);
  assert.deepEqual([3, 1, 2, 0, 4].map(i => strategyAt(strategies, i)), ['rush', 'expand-wide', 'free', 'rush', 'expand-wide']);
  assert.deepEqual(options(['--strategy', 'tech-first']).strategies, ['tech-first']);
  assert.deepEqual(options([]).strategies, ['free']);
  assert.equal(options([]).agent, 'claude');
  for (const args of [['--strategy', 'rush,free'], ['--strategies', 'rush,'], ['--strategy', 'unknown'],
    ['--strategy', 'free', '--strategies', 'rush'], ['--effort', 'low'], ['--agent', 'codex', '--effort', 'max']]) {
    assert.throws(() => options(args));
  }
});

test('the Codex catalog removes shell, patch, REPL and experimental tools from the chosen model', () => {
  const models = [{ slug: 'a' }, { slug: 'b', context_window: 64000, shell_type: 'unified_exec',
    apply_patch_tool_type: 'freeform', tool_mode: 'code_mode_only', experimental_supported_tools: ['clock'] }];
  const entry = seatModel(models, 'b');
  assert.equal(entry.context_window, 64000);
  assert.equal(entry.shell_type, 'disabled');
  assert.equal(entry.apply_patch_tool_type, null);
  assert.equal(entry.node_repl_disabled, true);
  assert.deepEqual(entry.experimental_supported_tools, []);
  assert.equal(seatModel(models, 'another-model').slug, 'another-model');
});

test('Codex builds isolated argv, resumes only the match thread and registers exactly the seat tools', () => {
  const args = codexArgs({ cwd, catalog, model: 'gpt-6.2-astra', effort: 'high', transport });
  assert.deepEqual(args.slice(0, 2), ['exec', '--ignore-user-config']);
  for (const [flag, value] of [['--sandbox','read-only'], ['--cd', cwd], ['--model','gpt-6.2-astra']]) {
    assert.equal(args[args.indexOf(flag) + 1], value);
  }
  for (const v of ['approval_policy="never"', 'model_reasoning_effort="high"', 'shell_tool', 'view_image', '--json']) assert.ok(args.includes(v));
  const server = args.find(v => v.startsWith('mcp_servers='));
  assert.ok(server.startsWith('mcp_servers={ebbfall={'));
  assert.ok(server.includes('enabled_tools=' + JSON.stringify(seatTools.map(t => t.name))));
  assert.ok(server.includes('EBBFALL_SEAT_ROUND="8"'));
  assert.ok(!args.includes('resume'));
  assert.deepEqual(codexArgs({ cwd, catalog, transport, thread: 'this-match' }).slice(-3), ['resume', 'this-match', '-']);
  const coach = codexArgs({ cwd, catalog });
  assert.deepEqual(coach.filter(v => v.startsWith('mcp_servers=')), ['mcp_servers={}']);
  assert.ok(coach.includes('--ephemeral'));
});

test('Codex reads turn usage and the final answer, and rejects unexpected tools', () => {
  const usage = { input_tokens: 90, cached_input_tokens: 87, output_tokens: 4 };
  const rows = [{ type: 'thread.started', thread_id: 'one' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'report' } }, { type: 'turn.completed', usage }];
  const events = extra => [...extra, ...rows].map(e => JSON.stringify(e)).join('\n');
  assert.deepEqual(codexResult(events([])), { thread: 'one', message: 'report', completed: true, usage });
  assert.equal(newTokens(usage), 7);
  const tool = { type: 'item.completed', item: { type: 'mcp_tool_call', server: 'ebbfall', tool: 'submit_order' } };
  assert.equal(codexResult(events([tool]), transport).completed, true);
  assert.equal(codexResult(events([tool])).completed, false);
  assert.equal(codexResult(events([{ ...tool, item: { type: 'command_execution' } }]), transport).completed, false);
  assert.equal(codexResult(JSON.stringify(rows[0])).usage, undefined);
  assert.deepEqual(codexResult(events([]) + '\n{"type":', transport, true).usage, usage);
});

test('coach receives each decision, original match record, all attempts and the last observed interval', () => {
  const lines = matchInput(trace).split('\n').filter(s => s.startsWith('{')).map(s => JSON.parse(s));
  const [header, ...rounds] = lines;
  assert.deepEqual(header.match, trace.match);
  assert.deepEqual(rounds.map(r => [r.round, r.game_time]), [[1, '0:00'], [2, '0:30'], [20, '9:30']]);
  for (const [index, r] of rounds.entries()) {
    const d = trace.decisions[index];
    for (const k of ['reason','order','attempts','digest','actor']) assert.deepEqual(r[k], d[k]);
    for (const k of ['request_id','status','adjusted','applied_tick','plan']) assert.deepEqual(r.receipt[k], d[k]);
  }
  assert.equal(header.match.terminal_digest.at, '9:53');
  assert.equal(header.match.result, 'lost');
  assert.throws(() => parseMatch(log.replace('"name":"ebbfall.decision"', '"name":"other"')));
});

test('batch counts actual outcomes and ranks leads by distinct supporting games', () => {
  const games = [['a', 'expedition', 'rush', 'won'], ['b', 'expedition', 'rush', 'won'],
    ['c', 'kingdom', 'balanced', 'lost'], ['d', 'kingdom', undefined, 'timeout']];
  const reviews = games.map(([match_id, side, strategy, result]) => ({ report: 'round 2 at 0:30', match: {
    match_id, settings: { as: side, strategy }, result } }));
  assert.ok(batchInput(reviews).includes('"result":"timeout"'));
  const groups = { winning_strategies: [{ finding: 'Early pressure', matches: ['b', 'a'] }],
    designer_leads: [{ finding: 'Early tech', matches: ['a', 'a'] }, { finding: 'Close battles', matches: ['a', 'c'] }] };
  const md = batchReport(reviews, JSON.stringify(groups));
  assert.ok(md.includes('| expedition | rush | 2 | 0 | 0 | 0 |'));
  assert.ok(md.includes('| kingdom | unassigned | 0 | 0 | 1 | 0 |'));
  assert.ok(md.indexOf('Close battles') < md.indexOf('Early tech'));
  assert.ok(md.includes('1 match** — Early tech'));
  groups.winning_strategies[0].matches = ['c'];
  assert.throws(() => batchReport(reviews, JSON.stringify(groups)));
});

test('OTLP/HTTP payload preserves raw IDs, wall times, typed metrics, receipt, usage and coach text', () => {
  const scope = otlpPayload(trace, 'review').resourceSpans[0];
  assert.deepEqual(scope.resource.attributes, [{ key: 'service.name', value: { stringValue: 'ebbfall-sparring' } }]);
  const [root, ...children] = scope.scopeSpans[0].spans;
  const attrs = s => Object.fromEntries(s.attributes.map(a => [a.key, a.value]));
  assert.equal(root.spanId, trace.match.span_id);
  assert.equal(root.traceId.length, 32);
  assert.equal(root.parentSpanId, undefined);
  assert.equal(attrs(root)['ebbfall.coach'].stringValue, 'review');
  assert.equal(children.length, trace.decisions.length);
  for (const [i, child] of children.entries()) {
    const d = trace.decisions[i], a = attrs(child);
    assert.equal(child.traceId, root.traceId);
    assert.equal(child.parentSpanId, root.spanId);
    assert.equal(child.spanId, d.span_id);
    assert.equal(child.startTimeUnixNano, d.start_time_unix_nano);
    assert.equal(child.endTimeUnixNano, d.end_time_unix_nano);
    assert.equal(a['ebbfall.reason'].stringValue, d.reason);
    assert.deepEqual(JSON.parse(a['ebbfall.order'].stringValue), d.order);
    assert.equal(JSON.parse(a['ebbfall.receipt'].stringValue).status, d.status);
    assert.deepEqual(JSON.parse(a['ebbfall.usage'].stringValue), d.usage);
    assert.deepEqual(a['ebbfall.latency_ms'], { intValue: String(d.latency_ms) });
  }
});

test('export defaults to off, and missing credentials produce one notice per invocation', async () => {
  const notices = [];
  const send = () => assert.fail('unexpected network call');
  for (const enabled of [false, true]) {
    const exportMatch = braintrustExporter(enabled, {}, send, m => notices.push(m));
    await exportMatch(trace);
    await exportMatch(trace);
  }
  assert.equal(notices.length, 1);
  await braintrustExporter(false, { BRAINTRUST_API_KEY: 'fixture' }, send)(trace);
  await braintrustExporter(true, { BRAINTRUST_API_KEY: 'fixture' }, async (url, request) => {
    assert.equal(url, 'https://api.braintrust.dev/otel/v1/traces');
    assert.equal(request.headers['x-bt-parent'], 'project_name:ebbfall-sparring');
    assert.ok(request.headers.Authorization === 'Bearer fixture');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.ok(!request.body.includes('fixture'));
    return new Response('{}');
  })(trace);
});
