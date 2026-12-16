// The voice prototype's live-run pieces without the network: the Braintrust tracer (claude/commander-voice/trace.mjs),
// the OpenAI text brain over the Responses API (openai-brain.mjs) and the spend ledger's runaway guard (spend.mjs),
// each against a fake fetch or files under target/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { Tracer } from '../claude/commander-voice/trace.mjs';
import { OpenAIBrain, brainInput, textCost } from '../claude/commander-voice/openai-brain.mjs';
import { Spend, ledgerTotal } from '../claude/commander-voice/spend.mjs';

/** A fetch that records requests and answers from `reply(url, body)`. */
function fakeFetch(reply) {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, headers: init.headers });
    const r = reply(url, body);
    return { ok: r.status === undefined || r.status < 300, status: r.status ?? 200, json: async () => r.json ?? r };
  };
  f.calls = calls;
  return f;
}

test('the tracer: the project by name, a game span with children, a merged result, and failures never thrown', async () => {
  const fetch = fakeFetch((url) => url.endsWith('/project') ? { id: 'p1' } : { row_ids: [] });
  const t = await Tracer.create({ key: 'k', fetch, api: 'http://bt' });
  assert.equal(t.projectId, 'p1');
  assert.deepEqual(fetch.calls[0].body, { name: 'ebbfall-commander' });
  const root = t.game({ input: { seed: 1 }, metadata: { provider: 'mock' } });
  const child = t.span(root, { name: 'brain', type: 'llm', input: { orders: ['train 2 villagers'] }, output: { status: 'ok' }, metrics: { start: 1, end: 2 } });
  t.update(root, { output: { result: 'win' } });
  await t.close();
  const ins = fetch.calls[1];
  assert.equal(ins.url, 'http://bt/project_logs/p1/insert');
  assert.equal(ins.headers.Authorization, 'Bearer k');
  const [r, c, m] = ins.body.events;
  assert.equal(r.metadata.mode, 'voice-lab');
  assert.match(r.metadata.gameId, /^[0-9a-f]{16}$/);
  assert.deepEqual([c.root_span_id, c.span_parents], [root.span_id, [root.span_id]]);
  assert.equal(c.span_attributes.type, 'llm');
  assert.equal(child.root_span_id, root.root_span_id);
  assert.deepEqual([m.id, m._is_merge, m.output.result], [root.id, true, 'win']);
  assert.ok(!JSON.stringify(ins.body).includes('pcm'), 'no audio');
  // a failing service: counted, not thrown
  const bad = await Tracer.create({ key: 'k', fetch: async () => { throw Error('down'); } });
  assert.equal(bad, null);
  const t2 = await Tracer.create({ key: 'k', api: 'http://bt', fetch: fakeFetch((url) => url.endsWith('/project') ? { id: 'p' } : { status: 500 }) });
  t2.game({});
  await t2.close();
  assert.equal(t2.failed, 1);
});

const HEADER = { at: '1:00', people: 'Kingdom', money: 'gold', gold: 120, income: 300, places: '8/12', workers: 8, army: 0, research: [],
  map: { w: 128, h: 128 }, starts: [{ seat: 0, who: 'you', people: 'Kingdom', tx: 9, ty: 40 }], landmarks: [],
  mines: [{ id: 1, role: 'your main', at: 'your main base', tx: 8, ty: 48, walk: 5, gold: 1000, workers: 8 }],
  buildings: [{ id: 193, name: 'Castle', tx: 9, ty: 40, done: true, queue: 0 }], enemy: { units: [], buildings: [], army: null },
  groups: {}, sites: { Barracks: [{ tx: 14, ty: 34, at: 'your main base' }] } };
const STATUS = { on: true, driver: 'commander', paused: false, actions: { minute: 1, perMinute: 150 },
  items: [{ id: 104, kind: 'produce', what: 'produce Guard', state: 'waiting', reason: 'needs gold' }], recent: [{ id: 120, what: 'x', state: 'done' }] };

test('the OpenAI brain: one Responses request with strict output, the orders, header, plan and next id in; lines, say and cost out', async () => {
  const fetch = fakeFetch(() => ({ output: [{ type: 'message', content: [{ type: 'output_text',
    text: JSON.stringify({ lines: ['{"id":121,"build":"Barracks","at":[14,34]}', 7], say: '' }) }] }],
    usage: { input_tokens: 3000, output_tokens: 200, total_tokens: 3200, input_tokens_details: { cached_tokens: 2000 } } }));
  const b = new OpenAIBrain({ model: 'gpt-6-luna', apiKey: 'k', rules: '# Commander\n\n## Lab play\n\nno\n\n## Peoples\n\nyes\n', fetch, api: 'http://oa' });
  const req = { orders: [{ id: 'o1', text: 'Build a barracks by the east mine.' }, { id: 'o2', text: 'No, the other mine.' }],
    news: ['Game 0:58. Barracks finished at your main base.'], retry: null, header: HEADER, status: STATUS, why: 'order' };
  const res = await b.think(req);
  const call = fetch.calls[0];
  assert.equal(call.url, 'http://oa/v1/responses');
  assert.equal(call.body.model, 'gpt-6-luna');
  assert.equal(call.body.store, false);
  assert.equal(call.body.text.format.type, 'json_schema');
  assert.equal(call.body.text.format.strict, true);
  assert.doesNotMatch(call.body.instructions, /## Lab play/);
  assert.match(call.body.instructions, /## How you are called/);
  assert.match(call.body.input, /orders \(oldest first\):\n {2}"Build a barracks by the east mine\."\n {2}"No, the other mine\."/);
  assert.match(call.body.input, /next id: 121/);
  assert.match(call.body.input, /Castle/);
  assert.deepEqual(res.lines, ['{"id":121,"build":"Barracks","at":[14,34]}']);
  assert.deepEqual(res.says, []);
  assert.equal(b.nextId, 122);
  assert.equal(Math.round(res.costUsd * 1e7) / 1e7, Math.round(((1000 * 0.10 + 2000 * 0.01 + 200 * 0.50) / 1e6) * 1e7) / 1e7);
  assert.equal(textCost('unknown', {}), 0);
  assert.match(brainInput({ orders: [], news: [], why: 'clock', header: HEADER, status: STATUS }, 5), /^no order: your minute/);
  const failing = new OpenAIBrain({ model: 'gpt-6-luna', apiKey: 'k', rules: '#', api: 'http://oa',
    fetch: fakeFetch(() => ({ status: 429, json: { error: { code: 'insufficient_quota' } } })) });
  await assert.rejects(failing.think(req), /429 insufficient_quota/);
});

test('the runaway guard counts the lab\'s ledger with ours', () => {
  const dir = new URL('../target/voice/test-spend-' + process.pid + '/', import.meta.url).pathname;
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(dir + 'lab.json', JSON.stringify({ runs: [{ usd: 20 }, { usd: 4.5 }] }));
    assert.equal(ledgerTotal(dir + 'lab.json'), 24.5);
    assert.equal(ledgerTotal(dir + 'missing.json'), 0);
    const s = new Spend({ file: dir + 'ours.json', shared: [dir + 'lab.json'], guard: 45, runCap: 100 });
    assert.equal(s.add(10), false);
    assert.equal(s.everything, 34.5);
    assert.equal(s.add(10.5), true, 'ours 20.5 + the lab 24.5 reach 45');
    const again = new Spend({ file: dir + 'ours.json', shared: [dir + 'lab.json'] });
    assert.equal(again.over, true);
    assert.equal(again.prev.runs.length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
