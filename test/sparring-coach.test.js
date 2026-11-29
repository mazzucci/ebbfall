import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { options } from '../claude/challenge/spar/options.mjs';
import { strategyAt } from '../claude/challenge/spar/strategy.mjs';
import { seatTools } from '../claude/challenge/spar/tools.mjs';
import { codexArgs, codexResult, seatModel } from '../claude/challenge/spar/codex.mjs';
import { newTokens } from '../claude/challenge/spar/agent.mjs';
import { parseMatch, matchReview, matchInput, batchInput, batchReport } from '../claude/challenge/spar/review.mjs';
import { braintrustConfig, braintrustExporter, batchPayload, otlpPayload } from '../claude/challenge/spar/braintrust.mjs';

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

const findings = { apparent_strategy:'Rush', turning_point:'Round 20', what_went_well:'Mining',
  what_went_badly:'Lost production', balance_leads:'Check timing', fun_leads:'Early fights' };
const scores = { intent_matched_outcome:0.25, strategy_coherence:0.75 };
const review = matchReview(trace.match, JSON.stringify({ ...findings, scores }));
test('coach findings and scores are validated and victory comes directly from the game', () => {
  assert.deepEqual(review.metadata, findings);
  assert.deepEqual(review.scores, { agent_won:0, ...scores });
  assert.equal(matchReview({ result:'won' }, JSON.stringify({ ...findings, scores })).scores.agent_won,1);
  for (const bad of [null, 1.1, '0.5', -1]) {
    assert.throws(() => matchReview(trace.match, JSON.stringify({ ...findings, scores:{ ...scores, strategy_coherence:bad } })));
  }
  assert.throws(() => matchReview(trace.match, JSON.stringify({ ...findings, balance_leads:'', scores })));
});

const spans = payload => payload.resourceSpans[0].scopeSpans[0].spans;
const attrs = span => Object.fromEntries(span.attributes.map(a => [a.key, a.value]));
test('OTLP preserves parentage, frozen input, game and model metadata, receipts, times and usage', () => {
  const updated = structuredClone(trace);
  Object.assign(updated.match.settings, { agent:'codex', model:'test', effort:'medium', strategy:'rush',
    decide:'events', decision:15, checkin:60 });
  updated.decisions[1].trigger = ['your wave is fighting'];
  updated.match.commit = 'built-commit';
  const scope = otlpPayload(updated, review).resourceSpans[0];
  assert.deepEqual(scope.resource.attributes, [{ key: 'service.name', value: { stringValue: 'ebbfall-sparring' } }]);
  const [root, ...children] = scope.scopeSpans[0].spans;
  assert.equal(root.spanId, trace.match.span_id);
  assert.equal(root.traceId.length, 32);
  assert.equal(root.parentSpanId, undefined);
  const meta = JSON.parse(attrs(root)['braintrust.metadata'].stringValue);
  const m = trace.match;
  assert.deepEqual(meta, { type:'match', match_id:m.match_id, agent:'codex', model:'test', effort:'medium',
    strategy:'rush', side:m.settings.as, opponent_level:m.settings.vs, map:m.map, map_seed:m.map_seed, game_seed:m.game_seed,
    decide:'events', decision:15, checkin:60, deadline:m.settings.deadline, build_id:m.build_id, commit:'built-commit',
    result:m.result, terminal_tick:m.terminal_tick, game_length_seconds:m.terminal_tick/30, decisions:3, missed_decisions:0,
    tokens_in:[m.preflight_usage,...trace.decisions.map(d=>d.usage)].filter(Boolean).reduce((n,u)=>n+u.input_tokens+(u.cache_creation_input_tokens??0)+(u.cache_read_input_tokens??0),0),
    tokens_out:[m.preflight_usage,...trace.decisions.map(d=>d.usage)].filter(Boolean).reduce((n,u)=>n+u.output_tokens,0),
    new_tokens:m.new_tokens, ...findings });
  assert.deepEqual(JSON.parse(attrs(root)['braintrust.scores'].stringValue), review.scores);
  assert.deepEqual(JSON.parse(attrs(children[1])['ebbfall.trigger'].stringValue), updated.decisions[1].trigger);
  assert.equal(children.length, trace.decisions.length);
  for (const [i, child] of children.entries()) {
    const d = trace.decisions[i], a = attrs(child);
    assert.deepEqual(JSON.parse(a['braintrust.input_json'].stringValue), d.digest);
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

test('export configuration reads only when needed, preserves environment precedence and stays private', async () => {
  const nope = () => assert.fail('unexpected file or network access');
  await braintrustExporter(false, {}, nope, nope, nope).match(trace);
  const notices = [];
  const disabled = braintrustExporter(true, {}, nope, m => notices.push(m), () => '');
  await disabled.match(trace);
  await disabled.coach(trace, review);
  assert.equal(notices.length,1);
  const file = () => '# local settings\nexport BRAINTRUST_PROJECT_ID="from-file"\nBRAINTRUST_API_KEY=placeholder';
  assert.equal(braintrustConfig({ BRAINTRUST_API_KEY:'in-memory' },file).project,'from-file');
  assert.ok(braintrustConfig({ BRAINTRUST_API_KEY:'in-memory' },file).key === 'in-memory');
  assert.ok(braintrustConfig({ BRAINTRUST_PROJECT_ID:'env-project' },file).key === 'placeholder');
});

test('exports route to one project, merge the existing root, and give the batch its own trace', async () => {
  const calls = [];
  let existing = true;
  const send = async (url, request) => {
    calls.push({ url, body:JSON.parse(request.body) });
    assert.equal(request.headers['x-bt-parent'], 'project_id:project');
    assert.ok(request.headers.Authorization === 'Bearer placeholder');
    assert.ok(!request.body.includes('placeholder'));
    return Response.json(url.endsWith('/btql') ? { data:existing ? [{ id:'stored-row' }] : [] } : {});
  };
  const exporter = braintrustExporter(true, { BRAINTRUST_PROJECT_ID:'project', BRAINTRUST_API_KEY:'placeholder' },send);
  await exporter.match(trace);
  await exporter.coach(trace,review);
  assert.equal(calls[0].url,'https://api.braintrust.dev/otel/v1/traces');
  assert.ok(calls[1].body.query.includes(trace.match.span_id) && calls[1].body.query.includes(trace.match.trace_id));
  assert.equal(calls[2].url,'https://api.braintrust.dev/v1/project_logs/project/insert');
  assert.deepEqual(calls[2].body.events,[{ id:'stored-row', _is_merge:true, root_span_id:trace.match.trace_id,
    span_id:trace.match.span_id, metadata:findings, scores:review.scores }]);
  existing = false;
  await exporter.coach(trace,review);
  const [root,...children] = spans(calls[4].body);
  assert.equal(children.length,trace.decisions.length);
  assert.equal(root.spanId,trace.match.span_id);
  assert.deepEqual(JSON.parse(attrs(root)['braintrust.scores'].stringValue),review.scores);
  const args = ['my-batch',[trace.match],'Coach summary',{ matches:1, losses:1 },10,20];
  await exporter.batch(...args);
  const [summary] = spans(calls.at(-1).body);
  assert.equal(summary.parentSpanId,undefined);
  assert.notEqual(summary.traceId,root.traceId);
  assert.equal(attrs(summary)['braintrust.output'].stringValue,'Coach summary');
  assert.deepEqual(JSON.parse(attrs(summary)['braintrust.metadata'].stringValue),{
    type:'batch_summary', batch_id:'my-batch', match_trace_ids:[root.traceId], counts:{ matches:1, losses:1 } });
  assert.deepEqual(spans(batchPayload(...args)),[summary]);
});
