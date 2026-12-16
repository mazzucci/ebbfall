// The lab's model play (claude/commander-lab/play.mjs and its modules) without live calls: keys read only from their
// files and never leaked, the streamed Responses API parsed from a recorded body, cost at the listed prices, the shared
// spend guard, Braintrust tracing that never breaks a game, and a whole short game against a fake model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';
const root = new URL('../target/commander-lab/', import.meta.url).pathname;
const tmp = (name) => { const d = `${root}test-${process.pid}-${name}`; rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };

const KEY = 'sk-test-0123456789abcdefABCDEF', BT = 'bt-test-9876543210zyxwv';
const enc = new TextEncoder();
/** A recorded streamed reply, cut into awkward chunks. */
function sse(text, usage, { split = 7 } = {}) {
  const frames = [
    { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
    ...text.match(/[\s\S]{1,11}/g).map(delta => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.output_text.done', text },
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed', usage } },
  ];
  const body = frames.map(f => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join('');
  return (async function* () { for (let i = 0; i < body.length; i += split) yield enc.encode(body.slice(i, i + split)); })();
}
const USAGE = { input_tokens: 5000, input_tokens_details: { cached_tokens: 3000, cache_write_tokens: 1000 },
  output_tokens: 700, output_tokens_details: { reasoning_tokens: 500 }, total_tokens: 5700 };

test('keys come only from their files, and are redacted from any text', async () => {
  const { loadKey, redact } = await import('../claude/commander-lab/keys.mjs');
  const dir = tmp('keys');
  try {
    assert.equal(loadKey('OPENAI_API_KEY', dir), null, 'no file: null');
    writeFileSync(join(dir, 'openai.env'), `# a comment\nexport OPENAI_API_KEY="${KEY}"\nOTHER=1\n`);
    writeFileSync(join(dir, 'braintrust.env'), `BRAINTRUST_API_KEY=${BT}\n`);
    assert.equal(loadKey('OPENAI_API_KEY', dir), KEY);
    assert.equal(loadKey('BRAINTRUST_API_KEY', dir), BT);
    assert.throws(() => loadKey('HOME', dir), /No key file/);
    process.env.OPENAI_API_KEY = 'sk-from-the-environment-ignored';
    try {
      writeFileSync(join(dir, 'openai.env'), 'NOTHING=1\n');
      assert.equal(loadKey('OPENAI_API_KEY', dir), null, 'never the environment');
    } finally { delete process.env.OPENAI_API_KEY; }
    assert.equal(redact(`Incorrect API key provided: ${KEY}.`, KEY), 'Incorrect API key provided: [redacted].');
    assert.doesNotMatch(redact('key sk-proj-abcdefghij12345 and bt-abcdefghij'), /sk-proj|bt-abcdef/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a streamed reply: its text, first and last line times, tokens and cost', async () => {
  const { respond, tokensOf, costOf, ENDPOINT } = await import('../claude/commander-lab/openai.mjs');
  let clock = 0, sent;
  const fetchImpl = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return { ok: true, status: 200, body: (async function* () { for await (const c of sse('{"say":"hi"}\n{"op":"pause"}\n', USAGE)) { clock += 10; yield c; } })() };
  };
  const r = await respond({ key: KEY, model: 'gpt-6-luna', effort: 'low', instructions: 'rules', fetchImpl, cacheKey: 'k',
    input: [{ role: 'user', content: 'turn 1' }], now: () => clock });
  assert.equal(sent.url, ENDPOINT);
  assert.equal(sent.init.headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual([sent.body.model, sent.body.instructions, sent.body.stream, sent.body.store, sent.body.reasoning, sent.body.prompt_cache_key],
    ['gpt-6-luna', 'rules', true, false, { effort: 'low' }, 'k']);
  assert.equal(r.text, '{"say":"hi"}\n{"op":"pause"}\n');
  assert.equal(r.status, 'completed');
  assert.ok(r.firstLineMs > 0 && r.firstLineMs < r.lastLineMs && r.lastLineMs <= r.totalMs, JSON.stringify(r));
  const t = tokensOf(r.usage);
  assert.deepEqual(t, { input: 5000, cached: 3000, written: 1000, written12h: 0, output: 700, reasoning: 500 });
  // luna: 1000 plain at $0.10, 3000 cached at $0.01, 1000 written at 1.25 x $0.10, 700 out at $0.50 (per 1M)
  assert.equal(Math.round(costOf('gpt-6-luna', t) * 1e9), Math.round((1000 * 0.10 + 3000 * 0.01 + 1000 * 0.125 + 700 * 0.50) * 1e3));
  assert.equal(Math.round(costOf('gpt-6.1-terra', t) * 1e9), Math.round((1000 * 1 + 3000 * 0.05 + 1000 * 1.25 + 700 * 5) * 1e3));
  assert.throws(() => costOf('gpt-unknown', t), /No price/);
});

test('a failed call says why without the key', async () => {
  const { respond } = await import('../claude/commander-lab/openai.mjs');
  const bad = await respond({ key: KEY, model: 'gpt-6-luna', instructions: '', input: [], fetchImpl: async () => ({ ok: false,
    status: 429, text: async () => JSON.stringify({ error: { code: 'insufficient_quota', message: `quota for ${KEY} exceeded` } }) }) });
  assert.equal(bad.code, 'insufficient_quota');
  assert.match(bad.error, /HTTP 429 insufficient_quota/);
  assert.doesNotMatch(bad.error, new RegExp(KEY));
  const down = await respond({ key: KEY, model: 'gpt-6-luna', instructions: '', input: [], fetchImpl: async () => { throw Error(`connect to ${KEY}`); } });
  assert.equal(down.status, 'network');
  assert.doesNotMatch(down.error, new RegExp(KEY));
});

test('one shared append-only spend ledger: summed on read, never $0 when unreadable, migrated once', async () => {
  const { Ledger, ledgerTotal, migrate } = await import('../claude/commander-lab/spend.mjs');
  const dir = tmp('ledger');
  try {
    const path = join(dir, 'commander-spend.jsonl');
    const l = new Ledger({ path, limit: 45 });
    assert.match(l.check(0).why, /cannot be read .*never|cannot be read/, 'a missing ledger stops play');
    migrate([{ who: 'voice', run: 'pre-migration', usd: 0.034111, model: 'mixed' }], path);
    assert.throws(() => migrate([{ who: 'voice', run: 'pre-migration', usd: 1 }], path), /EEXIST/, 'migrated once only');
    l.add('g1', 3, 'gpt-6-luna');
    new Ledger({ path, who: 'voice' }).add('v1', 1.5, 'gpt-realtime');
    const lines = readFileSync(path, 'utf8').trim().split('\n').map(x => JSON.parse(x));
    assert.deepEqual(lines.map(x => [x.who, x.run, x.usd, x.model]),
      [['voice', 'pre-migration', 0.034111, 'mixed'], ['lab', 'g1', 3, 'gpt-6-luna'], ['voice', 'v1', 1.5, 'gpt-realtime']]);
    assert.ok(lines.every(x => typeof x.at === 'string'));
    assert.equal(Math.round(ledgerTotal(path) * 1e6), 4534111);
    assert.ok(l.check(40.4).ok && !l.check(40.5).ok);
    assert.match(l.check(40.5).why, /spend guard/);
    writeFileSync(path, readFileSync(path, 'utf8') + '{"usd": "lots"}\n');
    assert.match(l.check(0).why, /line 4 is malformed/, 'a malformed line stops play');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the pre-call estimate: the request at the input price plus the most output at the output price', async () => {
  const { estimateOf, MAX_OUTPUT } = await import('../claude/commander-lab/openai.mjs');
  const input = [{ role: 'user', content: 'x'.repeat(7000) }];
  const chars = 'rules'.length + JSON.stringify(input).length;
  const want = (Math.ceil(chars / 3.5) * 1.00 + MAX_OUTPUT * 5.00) / 1e6;
  assert.equal(estimateOf('gpt-6.1-terra', { instructions: 'rules', input }), want);
  assert.ok(estimateOf('gpt-6-luna', { instructions: 'rules', input }) < want / 9);
});

test('tracing sends a game span and call spans, and its failures never throw', async () => {
  const { Tracer } = await import('../claude/commander-lab/trace.mjs');
  const sent = [];
  const ok = async (url, init) => { sent.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return { ok: true, status: 200, json: async () => (url.endsWith('/project') ? { id: 'p1' } : {}) }; };
  const t = new Tracer({ key: BT, fetchImpl: ok });
  const id = t.startGame({ label: 'g', model: 'gpt-6-luna', seed: 1 });
  t.call({ turn: 1, model: 'gpt-6-luna', input: 'turn', reply: '{"op":"pause"}', results: [{ line: 'x', refused: 'No' }],
    latency: { first: 1, last: 2, total: 3 }, tokens: { input: 10, cached: 0, written: 0, output: 5, reasoning: 1 }, cost: 0.1, start: 1, end: 2 });
  t.endGame({ result: 'win' });
  await t.flush();
  assert.equal(sent.filter(s => s.url.endsWith('/project')).length, 1, 'the project is made once');
  const events = sent.filter(s => s.url.includes('/project_logs/p1/insert')).flatMap(s => s.body.events);
  const [game, call, end] = events;
  assert.deepEqual(game.span_parents, []);
  assert.equal(game.metadata.mode, 'lab');
  assert.equal(game.metadata.game_id, id);
  assert.deepEqual(call.span_parents, [game.span_id]);
  assert.equal(call.span_attributes.type, 'llm');
  assert.deepEqual(call.metadata.results, [{ line: 'x', refused: 'No' }]);
  assert.equal(call.metrics.prompt_tokens, 10);
  assert.ok(end._is_merge && end.id === game.id);
  assert.ok(sent.every(s => s.auth === `Bearer ${BT}` && !JSON.stringify(s.body).includes(BT)));
  // a dead endpoint: nothing thrown, failures counted; no key or disabled: nothing sent
  const dead = new Tracer({ key: BT, fetchImpl: async () => { throw Error('down'); } });
  dead.startGame({}); dead.call({ turn: 1, latency: {}, tokens: { input: 0, output: 0 } }); dead.endGame({});
  await dead.flush();
  assert.ok(dead.failures >= 1);
  let calls = 0;
  for (const off of [new Tracer({ key: null, fetchImpl: async () => { calls++; } }), new Tracer({ key: BT, enabled: false, fetchImpl: async () => { calls++; } })]) {
    off.startGame({}); off.endGame({}); await off.flush();
  }
  assert.equal(calls, 0);
});

test('play: a short game against a fake model, its calls, spend and trace, and the guard', { skip }, async () => {
  const { play } = await import('../claude/commander-lab/play.mjs');
  const { Ledger } = await import('../claude/commander-lab/spend.mjs');
  const { summarize } = await import('../claude/commander-lab/report.mjs');
  const dir = `${root}test-${process.pid}-play`, ledgerDir = tmp('play-ledger');
  rmSync(dir, { recursive: true, force: true });
  const replies = [
    '{"say":"Opening."}\n{"id":1,"train":"Villager","n":4}\n{"id":2,"produce":{"from":"Barracks","mix":{"Guard":1}}}\n{"id":3,"train":"Bot"}\n',
    'Here is my plan:\n{"op":"cancel","id":9}\n',
    '',
  ];
  const requests = [], traces = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    if (!url.startsWith('https://api.openai.com/')) {
      traces.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => (url.endsWith('/project') ? { id: 'p1' } : {}) };
    }
    requests.push(JSON.parse(init.body));
    return { ok: true, status: 200, body: sse(replies[Math.min(n++, replies.length - 1)] || '\n', USAGE) };
  };
  try {
    const ledgerPath = join(ledgerDir, 'spend.jsonl');
    writeFileSync(ledgerPath, '');
    const ledger = new Ledger({ path: ledgerPath, limit: 45 });
    const r = await play(dir, { model: 'openai:gpt-6-luna', effort: 'low', fetchImpl, keys: { openai: KEY, braintrust: BT },
      ledger, turns: 3, seed: 11, people: 'kingdom', vs: 'easy', size: 128, log: () => {} });
    assert.equal(r.calls, 3);
    // the conversation is append-only: each request's input begins with the one before it, the rules as instructions
    assert.equal(requests[0].input.length, 1);
    for (let i = 1; i < requests.length; i++) {
      assert.deepEqual(requests[i].input.slice(0, requests[i - 1].input.length), requests[i - 1].input);
      assert.equal(requests[i].input.length, requests[i - 1].input.length + 2);
      assert.equal(requests[i].instructions, requests[0].instructions);
    }
    assert.match(requests[0].instructions, /^# Commander/);
    assert.doesNotMatch(requests[0].input[0].content, /^(rules|answer): /m);
    assert.match(requests[0].input[0].content, /^opponent: Easy Expedition/m);
    // calls.jsonl, the turns' results, the ledger
    const calls = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(calls.map(c => c.turn), [1, 2, 3]);
    assert.ok(calls.every(c => c.model === 'gpt-6-luna' && c.effort === 'low' && c.tokens.input === 5000 && c.cost > 0));
    const turns = readFileSync(join(dir, 'turns.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(turns[1].patches.find(p => /"Bot"/.test(p.line)).error.includes('not one of the Kingdom'), true);
    assert.ok(turns[2].patches.some(p => p.error?.startsWith('not JSON')), 'prose in a reply is an adapter error');
    assert.ok(turns[2].patches.some(p => p.refused === 'No item #9'));
    const charges = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(charges.length, 3);
    assert.ok(charges.every(c => c.who === 'lab' && c.model === 'gpt-6-luna'));
    assert.ok(Math.abs(charges.reduce((a, c) => a + c.usd, 0) - calls.reduce((a, c) => a + c.cost, 0)) < 1e-5);
    // the trace: a game span, a call span a turn with its results
    const events = traces.filter(t => t.events).flatMap(t => t.events);
    assert.equal(events.filter(e => e.span_attributes?.type === 'llm').length, 3);
    assert.ok(events.find(e => e.span_attributes?.name === 'turn 2').metadata.results.some(x => x.error));
    // the report knows the model
    const m = summarize(dir).model;
    assert.deepEqual([m.name, m.calls, m.tokens.reasoning], ['gpt-6-luna', 3, 1500]);
    // no key anywhere in the game's files or the ledger
    for (const f of [...readdirSync(dir).map(f => join(dir, f)), ledgerPath]) {
      const text = readFileSync(f, 'utf8');
      assert.ok(!text.includes(KEY) && !text.includes(BT), f);
    }
    // resumed, it goes on from where it stopped; at the limit it stops before calling
    const r2 = await play(dir, { model: 'openai:gpt-6-luna', effort: 'low', fetchImpl, keys: { openai: KEY, braintrust: null },
      ledger: new Ledger({ path: ledgerPath, limit: 0.0001 }), log: () => {} });
    assert.match(r2.stopped, /spend guard/);
    assert.equal(r2.calls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(ledgerDir, { recursive: true, force: true });
  }
});

test('play stops on a quota error, keeps the game resumable and logs nothing secret', { skip }, async () => {
  const { play } = await import('../claude/commander-lab/play.mjs');
  const { Ledger } = await import('../claude/commander-lab/spend.mjs');
  const dir = `${root}test-${process.pid}-quota`, ledgerDir = tmp('quota-ledger');
  rmSync(dir, { recursive: true, force: true });
  try {
    const out = [];
    const r = await play(dir, { model: 'openai:gpt-6.1-terra', keys: { openai: KEY, braintrust: null }, trace: false,
      ledger: new Ledger({ path: join(ledgerDir, 'spend.jsonl') }), seed: 11, log: (s) => out.push(s),
      fetchImpl: async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: { code: 'insufficient_quota', message: `no credit (${KEY})` } }) }) });
    assert.match(r.stopped, /cannot be read/, 'no ledger: no call');
    writeFileSync(join(ledgerDir, 'spend.jsonl'), '');
    const r1 = await play(dir, { model: 'openai:gpt-6.1-terra', keys: { openai: KEY, braintrust: null }, trace: false,
      ledger: new Ledger({ path: join(ledgerDir, 'spend.jsonl') }), log: (s) => out.push(s),
      fetchImpl: async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: { code: 'insufficient_quota', message: `no credit (${KEY})` } }) }) });
    assert.match(r1.stopped, /insufficient_quota/);
    assert.equal(readFileSync(join(ledgerDir, 'spend.jsonl'), 'utf8'), '', 'a refused request costs nothing');
    assert.equal(r1.calls, 1);
    assert.ok(!existsSync(join(dir, 'calls.jsonl')) && existsSync(join(dir, 'calls.failed.jsonl')));
    // a stream that breaks with no usage is charged the estimate, and so is a timeout
    const broken = await play(dir, { model: 'openai:gpt-6.1-terra', keys: { openai: KEY, braintrust: null }, trace: false,
      ledger: new Ledger({ path: join(ledgerDir, 'spend.jsonl') }), log: () => {}, turns: 2, fetchImpl: async () => ({ ok: true,
        status: 200, body: (async function* () { yield enc.encode('data: {"type":"response.output_text.delta","delta":"{"}\n'); throw Error('reset'); })() }) });
    const failed = readFileSync(join(dir, 'calls.failed.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(failed.slice(1).every(c => c.estimated && c.cost > 0.05), 'terra at 16000 output tokens: over $0.08 each');
    const charges = readFileSync(join(ledgerDir, 'spend.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(charges.length, 2);
    assert.ok(broken.calls === 2);
    for (const text of [...out, readFileSync(join(dir, 'calls.failed.jsonl'), 'utf8')]) assert.ok(!text.includes(KEY));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(ledgerDir, { recursive: true, force: true });
  }
});

test('nits: echoed bad values are cut to 80 characters, a long say is cut to 300, the tracer hides its key', { skip }, async () => {
  const A = await import('../src/client/commander/adapter.js');
  const { Tracer } = await import('../claude/commander-lab/trace.mjs');
  assert.equal(A.show('x'.repeat(500)).length, 80);
  assert.equal(A.show({ a: 1 }), '{"a":1}');
  assert.equal(A.adapt(JSON.stringify({ say: 'y'.repeat(1000) }), {}).say.length, 300);
  assert.equal(A.adapt('{"say":"short"}', {}).say, 'short');
  const vocab = A.vocabulary((await import('../src/engine/pkg/data.js')).default, 'kingdom');
  assert.ok(A.adapt(JSON.stringify({ id: 3, train: 'z'.repeat(5000) }), { vocab }).error.length < 300);
  const t = new Tracer({ key: BT, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.ok(!Object.keys(t).includes('key') && !JSON.stringify(t).includes(BT) && !(await import('node:util')).inspect(t).includes(BT));
});

test('the brain is provider-neutral, and a turn is urgent on a !! line', async () => {
  const { makeBrain, parseModel, urgencyOf } = await import('../claude/commander-lab/brain.mjs');
  assert.deepEqual(parseModel('openai:gpt-6.1-terra'), { provider: 'openai', model: 'gpt-6.1-terra' });
  assert.throws(() => parseModel('anthropic:claude'), /No brain for provider anthropic/);
  assert.throws(() => parseModel('openai:gpt-unknown'), /No price/);
  const b = makeBrain('openai:gpt-6-luna', { keys: { openai: KEY }, fetchImpl: async () => ({ ok: true, status: 200, body: sse('{"op":"pause"}\n', USAGE) }) });
  assert.equal(b.name, 'openai:gpt-6-luna');
  assert.ok(b.estimate({ instructions: 'x', input: [] }) > 0);
  const r = await b.reply({ instructions: 'x', input: [], effort: 'none' });
  assert.deepEqual([r.text, r.status, r.tokens.input, r.estimated, r.refused], ['{"op":"pause"}\n', 'completed', 5000, false, false]);
  assert.ok(r.cost > 0 && r.latency.total >= 0);
  assert.equal(urgencyOf('stream:\n  1:00 ! idle: home 3 Guards at your main base\nyou: ...'), 'background');
  assert.equal(urgencyOf('stream:\n  7:22 !! attacked: your main base by 2 Guards\nyou: ...'), 'urgent');
  assert.equal(urgencyOf('you: ...', { order: true }), 'urgent');
});

test('play with an urgent and a background effort records why and sends each turn its effort', { skip }, async () => {
  const { play } = await import('../claude/commander-lab/play.mjs');
  const { Ledger } = await import('../claude/commander-lab/spend.mjs');
  const { urgencyOf } = await import('../claude/commander-lab/brain.mjs');
  const dir = `${root}test-${process.pid}-split`, ledgerDir = tmp('split-ledger');
  rmSync(dir, { recursive: true, force: true });
  const sent = [];
  try {
    const ledgerPath = join(ledgerDir, 'spend.jsonl');
    writeFileSync(ledgerPath, '');
    // a failing item at once makes the next turn urgent: build on an unexplored tile
    const replies = ['{"id":1,"build":"Cottage","at":[1,1]}\n', '{"op":"pause"}\n', '{"op":"resume"}\n'];
    await play(dir, { model: 'openai:gpt-6.1-terra', effortUrgent: 'none', effortBackground: 'low', trace: false,
      keys: { openai: KEY, braintrust: null }, ledger: new Ledger({ path: ledgerPath }), turns: 3, seed: 11, log: () => {},
      fetchImpl: async (url, init) => { const b = JSON.parse(init.body); sent.push(b); return { ok: true, status: 200, body: sse(replies[sent.length - 1], USAGE) }; } });
    const calls = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const turns = readFileSync(join(dir, 'turns.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    for (const [i, c] of calls.entries()) {
      assert.equal(c.why, urgencyOf(turns[i].output), `turn ${i + 1}`);
      assert.equal(c.effort, c.why === 'urgent' ? 'none' : 'low');
      assert.deepEqual(sent[i].reasoning, { effort: c.effort });
    }
    assert.equal(calls[0].why, 'background', 'the first turn has no !! line');
    assert.equal(calls[1].why, 'urgent', 'the failed build wakes it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(ledgerDir, { recursive: true, force: true });
  }
});

test('unset, both efforts are none; --effort sets both and the split flags one each', async () => {
  const { effortsOf } = await import('../claude/commander-lab/play.mjs');
  assert.deepEqual(effortsOf({}), { urgent: 'none', background: 'none' });
  assert.deepEqual(effortsOf({ effort: 'low' }), { urgent: 'low', background: 'low' });
  assert.deepEqual(effortsOf({ effort: 'low', effortBackground: 'medium' }), { urgent: 'low', background: 'medium' });
});
