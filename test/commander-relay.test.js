// The commander's relay (site/commander/): one game's turn loop (one turn in flight; what arrives meanwhile goes as one
// turn, typed orders never dropped), its limits (a player's daily games, the month's cap, the kill switch), the model's
// call (streamed lines, the reply's blocks kept whole, the history append-only so the cache holds, the cost counted),
// the game object waking from storage with its conversation, and the system prompt and terms version kept in step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Session, mockBrain, LIMITS } from '../site/commander/session.js';
import { sessionPorts } from '../site/commander/ports.js';
import { settings } from '../site/commander/config.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { CommanderGame } from '../site/commander/do.js';
import { memoryStorage, call } from '../site/commander/rpc.js';
import { modelBrain, costUsd, lineSplitter, requestBody, API_URL } from '../site/commander/model.js';
import { promptModule, systemPrompt } from '../site/commander/prompt-build.mjs';
import { TERMS_VERSION } from '../site/commander/terms.js';
import SYSTEM from '../site/commander/prompt.js';
import { HEADER } from './fixtures/commander-header.js';

const GAME = '0123456789abcdef';
const hello = (o = {}) => JSON.stringify({ t: 'hello', proto: 1, build: 'b', game: GAME, people: 'kingdom', level: 'easy', map: 8, size: 128, ...o });
const turn = (n, o = {}) => JSON.stringify({ t: 'turn', n, at: '0:00', lines: [], header: HEADER, why: 'minute', ...o });

/** A brain whose turns end when the test says: `turns` records what each was given; `release()` ends the oldest. */
function heldBrain() {
  const turns = [], gates = [];
  return {
    mock: true, turns,
    release: () => gates.shift()(),
    async *turn(arg) {
      turns.push(arg);
      await new Promise(r => gates.push(r));
      yield { line: { say: `turn ${turns.length}` } };
      yield { done: { content: null, usage: null, usd: 0 } };
    },
  };
}
const tick = () => new Promise(r => setImmediate(r));

function session(brain, ports = {}) {
  const out = [];
  const s = new Session({ send: (m) => out.push(m), ports: { brain, hello: async () => ({ ok: true, today: { games: 1, limit: 5 } }), allow: async () => ({ ok: true }), spent: async () => {}, ...ports } });
  return { s, out };
}

test('one turn in flight: what arrives meanwhile goes as one turn, every typed order kept, lines in order', async () => {
  const brain = heldBrain(), { s, out } = session(brain);
  await s.receive(hello());
  assert.deepEqual(out.shift(), { t: 'ready', mock: true, today: { games: 1, limit: 5 } });
  await s.receive(turn(0, { why: 'start', lines: ['0:00 ! a'] }));
  await tick();
  assert.equal(brain.turns.length, 1, 'the first turn runs');
  await s.receive(turn(1, { why: 'typed', typed: 'train 5 knights', lines: ['0:10 ! b'] }));
  await s.receive(turn(2, { why: 'minute', lines: ['1:00 ! c'], header: { ...HEADER, gold: 77 } }));
  await s.receive(turn(3, { why: 'typed', typed: 'stop', lines: ['1:05 !! d'] }));
  await s.receive(turn(4, { why: 'wake', lines: ['1:06 !! e'] }));
  await tick();
  assert.equal(brain.turns.length, 1, 'still one turn in flight');
  brain.release();
  await tick(); await tick();
  assert.equal(brain.turns.length, 2, 'the waiting turns go as one');
  const second = brain.turns[1];
  assert.deepEqual(second.typed, ['train 5 knights', 'stop'], 'every typed order, in order');
  const user = second.messages.at(-1).content;
  assert.match(user, /^== turn 2 at 0:00 \(the player spoke\)/);
  assert.match(user, /player: "train 5 knights"\nplayer: "stop"/);
  assert.ok(user.indexOf('0:10 ! b') < user.indexOf('1:00 ! c') && user.indexOf('1:00 ! c') < user.indexOf('1:06 !! e'), 'the lines in the order they came');
  assert.match(user, /you: Kingdom, gold 500/, 'the latest header (turn 4 carried the first header again)');
  brain.release();
  await s.idle();
  const kinds = out.map(m => `${m.t}${m.n ?? ''}`);
  assert.deepEqual(kinds, ['line0', 'done0', 'line4', 'done1', 'done2', 'done3', 'done4'], 'the reply under the latest turn, a done for each');
});

test('protocol errors are told and survived; hello first, the game ended refuses turns', async () => {
  const { s, out } = session(mockBrain);
  await s.receive('nope');
  await s.receive(turn(0));
  await s.receive(hello({ proto: 2 }));
  await s.receive(hello({ game: 'xyz' }));
  assert.deepEqual(out.map(m => m.code), ['proto', 'proto', 'proto', 'proto']);
  out.length = 0;
  await s.receive(hello());
  await s.receive(turn(0, { typed: 'x'.repeat(LIMITS.typed + 1) }));
  await s.receive(turn(0, { lines: Array(LIMITS.lines + 1).fill('a') }));
  assert.deepEqual(out.map(m => m.t + (m.code ?? '')), ['ready', 'errorproto', 'errorproto']);
  await s.receive(JSON.stringify({ t: 'end', result: 'won', at: '9:00' }));
  out.length = 0;
  await s.receive(turn(1));
  assert.deepEqual(out, [{ t: 'error', code: 'proto', message: 'the game ended' }]);
});

test('the mock answers a game start and a typed order with lines the client\'s adapter takes', async () => {
  const { s, out } = session(mockBrain);
  await s.receive(hello());
  await s.receive(turn(1, { why: 'start' }));
  await s.idle();
  const lines = out.filter(m => m.t === 'line').map(m => m.line);
  assert.match(lines[0].say, /^Opening/);
  assert.ok(lines.some(l => l.build === 'Barracks' && l.at[0] === 30), 'a Barracks at a header site');
  assert.ok(lines.some(l => l.produce) && lines.some(l => l.wave));
  out.length = 0;
  await s.receive(turn(2, { why: 'typed', typed: 'barracks by the east mine' }));
  await s.idle();
  assert.ok(out.some(m => m.t === 'line' && m.line.build === 'Barracks' && m.line.pos === 0), 'the typed building, by the header\'s names');
  // with the data tables built, every line goes through the client's adapter
  const data = await import('../src/engine/pkg/data.js').then(m => m.default, () => null);
  if (data) {
    const { adapt, vocabulary } = await import('../src/client/commander/adapter.js');
    const ctx = { vocab: vocabulary(data, 'kingdom'), mines: HEADER.mines, buildings: HEADER.buildings, home: HEADER.starts[0], groups: {} };
    for (const l of [...lines, ...out.filter(m => m.t === 'line').map(m => m.line)]) assert.equal(adapt(l, ctx).error, undefined, JSON.stringify(l));
  }
});

/** The objects in memory, and ports over them, as the Node server has them. */
function objects(envOver = {}) {
  const env = { COMMANDER_SECRET: 's', COMMANDER_DAILY_GAMES: '2', COMMANDER_MONTHLY_USD: '1', ...envOver };
  const player = new CommanderPlayer({ storage: memoryStorage() }), budget = new CommanderBudget({ storage: memoryStorage() }, env);
  return { env, player, budget, ports: (o = {}) => sessionPorts({ s: settings(env), player, budget, ...o }) };
}

test('limits: a player\'s games a day (counted once per game), the kill switch, the month\'s cap', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 15, 12) });
  const o = objects();
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const p = o.ports();
  assert.deepEqual(await p.hello({ game: 'a'.repeat(16) }), { ok: true, today: { games: 1, limit: 2 } });
  assert.deepEqual(await p.hello({ game: 'a'.repeat(16) }), { ok: true, today: { games: 1, limit: 2 } }, 'a reconnect counts nothing');
  assert.equal((await p.hello({ game: 'b'.repeat(16) })).ok, true);
  assert.deepEqual(await p.hello({ game: 'c'.repeat(16) }), { ok: false, code: 'limit', today: { games: 2, limit: 2 } });
  t.mock.timers.tick(12 * 3600 * 1000);
  assert.equal((await p.hello({ game: 'c'.repeat(16) })).ok, true, 'a new UTC day');
  // the session tells the client and closes at a refused hello
  const closed = [], { s, out } = session(mockBrain, { hello: p.hello });
  s.close = (code, why) => closed.push([code, why]);
  await s.receive(hello({ game: 'd'.repeat(16) }));
  await s.receive(hello({ game: 'e'.repeat(16) }));
  assert.equal(out.at(-1).code, 'limit');
  assert.deepEqual(closed, [[4002, 'limit']]);
  // the kill switch
  o.env.COMMANDER_OFF = '1';
  assert.deepEqual(await o.ports().hello({ game: 'a'.repeat(16) }), { ok: false, code: 'off' });
  assert.deepEqual(await call(o.budget, 'check'), { ok: false, code: 'off' });
  delete o.env.COMMANDER_OFF;
  // the cap: $1 this month
  assert.deepEqual(await call(o.budget, 'check'), { ok: true });
  await call(o.budget, 'spend', { usd: 0.6 });
  assert.deepEqual(await call(o.budget, 'check'), { ok: true });
  await call(o.budget, 'spend', { usd: 0.5 });
  assert.deepEqual(await call(o.budget, 'check'), { ok: false, code: 'cap' });
  t.mock.timers.tick(20 * 86400 * 1000);
  assert.deepEqual(await call(o.budget, 'check'), { ok: true }, 'a new month');
  o.env.COMMANDER_MONTHLY_USD = '0';
  assert.deepEqual(await call(o.budget, 'check'), { ok: false, code: 'cap' }, 'a cap of 0 refuses every call');
});

/** A fake Messages API: each call answers the next of `replies` (SSE text), recording the request. */
function fakeApi(replies) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const text = replies.shift();
    if (typeof text === 'number') return new Response('{}', { status: text });
    return new Response(new ReadableStream({
      start(c) { for (let i = 0; i < text.length; i += 7) c.enqueue(new TextEncoder().encode(text.slice(i, i + 7))); c.close(); },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, calls };
}
const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
function reply(lines, usage = { input_tokens: 100, cache_read_input_tokens: 4000, cache_creation_input_tokens: 300, output_tokens: 50 }) {
  const text = lines.join('\n');
  return ev('message_start', { message: { model: 'claude-sonnet-5-5', usage: { ...usage, output_tokens: 1 } } })
    + ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } })
    + ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '' } })
    + ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig==' } })
    + ev('content_block_stop', { index: 0 })
    + ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
    + ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: text.slice(0, 10) } })
    + ev('ping', {})
    + ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: text.slice(10) } })
    + ev('content_block_stop', { index: 1 })
    + ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: usage.output_tokens } })
    + ev('message_stop', {});
}

test('the model: streamed JSON lines, the request cached and keyed, the reply kept whole, its cost counted', async () => {
  const api = fakeApi([
    reply(['{"say":"Opening."}', '```', '{"id":1,"train":"Villager","n":4}', 'Some prose', '[1,2]']),
    reply(['{"op":"pause"}']),
    500,
  ]);
  const o = objects({ ANTHROPIC_API_KEY: 'test-key', COMMANDER_MONTHLY_USD: '5' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const out = [], s = new Session({ send: (m) => out.push(m), ports: o.ports({ fetch: api.fetch }) });
  assert.equal(s.ports.brain.mock, false);
  await s.receive(hello());
  assert.deepEqual(out.shift(), { t: 'ready', mock: false, today: { games: 1, limit: 2 } });
  await s.receive(turn(1, { why: 'start' }));
  await s.idle();
  assert.deepEqual(out.filter(m => m.t === 'line').map(m => m.line), [{ say: 'Opening.' }, { id: 1, train: 'Villager', n: 4 }]);
  assert.deepEqual(out.at(-1), { t: 'done', n: 1, usage: { input: 400, cached: 4000, output: 50 } });
  const [first] = api.calls;
  assert.equal(first.url, API_URL);
  assert.equal(first.init.headers['x-api-key'], 'test-key');
  assert.equal(first.init.headers['anthropic-version'], '2026-10-21');
  assert.equal(first.body.model, 'claude-sonnet-5-5');
  assert.deepEqual(first.body.output_config, { effort: 'low' });
  assert.equal(first.body.stream, true);
  assert.deepEqual(first.body.cache_control, { type: 'ephemeral' }, 'the conversation cached');
  assert.deepEqual(first.body.system, [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }]);
  assert.equal(first.body.messages.length, 1);
  // the second turn: the history as sent before, then the reply whole (its thinking block and signature), then the new
  // turn, with the lines that were not JSON told back
  await s.receive(turn(2));
  await s.idle();
  const second = api.calls[1].body.messages;
  assert.deepEqual(second.slice(0, 1), first.body.messages, 'append-only: the cache holds');
  assert.deepEqual(second[1], { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig==' },
    { type: 'text', text: '{"say":"Opening."}\n```\n{"id":1,"train":"Villager","n":4}\nSome prose\n[1,2]' }] });
  assert.match(second[2].content, /patches: line error: not one JSON object: Some prose \| line error: not one JSON object: \[1,2\]/);
  // the cost: input 100 x $2 + cache reads 4000 x $0.10 + writes 300 x $2.50 + output 50 x $10, per million
  const usd = (100 * 2 + 4000 * 0.1 + 300 * 2.5 + 50 * 10) / 1e6;
  assert.ok(Math.abs((await call(o.budget, 'status')).usd - 2 * usd) < 1e-12);
  const row = await call(o.player, 'get');
  assert.deepEqual([row.usage.turns, row.usage.input, row.usage.cacheRead, row.usage.cacheWrite, row.usage.output], [2, 200, 8000, 600, 100]);
  // a failure: told, nothing added to the history
  out.length = 0;
  await s.receive(turn(3));
  await s.idle();
  assert.deepEqual(out, [{ t: 'error', code: 'model', message: 'The model answered 500.' }, { t: 'done', n: 3 }]);
  assert.equal(s.history.length, 4);
  // the cap reached: refused before any call
  o.env.COMMANDER_MONTHLY_USD = '0';
  out.length = 0;
  await s.receive(turn(4));
  await s.idle();
  assert.equal(out[0].code, 'cap');
  assert.equal(api.calls.length, 3);
});

test('the model\'s prices and the line splitter', () => {
  const u = { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 };
  assert.equal(costUsd('claude-sonnet-5-5', u), 2 + 0.1 + 2.5 + 10);
  assert.equal(costUsd('claude-opus-5-5', u), 4 + 0.2 + 5 + 20);
  assert.equal(costUsd('some-other-model', u), costUsd('claude-opus-5-5', u), 'an unknown model at the dearest');
  const sp = lineSplitter();
  assert.deepEqual(sp.push('{"a":1}\n{"b"'), [{ line: { a: 1 } }]);
  assert.deepEqual(sp.push(':2}\n\n'), [{ line: { b: 2 } }]);
  assert.deepEqual(sp.push('{"c":3}'), []);
  assert.deepEqual(sp.end(), [{ line: { c: 3 } }]);
  const b = requestBody({ model: 'm', effort: 'low', system: 'S', messages: [] });
  assert.equal(b.max_tokens, 16000);
  assert.equal(b.thinking, undefined, 'adaptive thinking by default; effort is the control');
});

test('the game object sleeps and wakes with its conversation, and forgets it when the game ends', async () => {
  const api = fakeApi([reply(['{"say":"one"}']), reply(['{"say":"two"}'])]);
  const o = objects({ ANTHROPIC_API_KEY: 'k', COMMANDER_MONTHLY_USD: '5' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const env = { ...o.env, COMMANDER_PLAYER: { idFromName: k => k, get: () => o.player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => o.budget } };
  const storage = memoryStorage(), state = { storage, getWebSockets: () => [] };
  await storage.put('player', 'f'.repeat(64));
  const realFetch = globalThis.fetch;
  globalThis.fetch = api.fetch;
  try {
    const sent = [], ws = { send: (m) => sent.push(JSON.parse(m)), close() {} };
    let game = new CommanderGame(state, env);
    await game.webSocketMessage(ws, hello());
    await game.webSocketMessage(ws, turn(1));
    assert.ok(sent.some(m => m.t === 'line' && m.line.say === 'one'));
    assert.ok(await storage.getAlarm() > Date.now(), 'forgotten later unless the game goes on');
    game = new CommanderGame(state, env); // (it slept: a new instance, the same storage)
    await game.webSocketMessage(ws, turn(2));
    assert.ok(sent.some(m => m.t === 'line' && m.line.say === 'two'));
    assert.equal(api.calls[1].body.messages.length, 3, 'the conversation came back from storage');
    assert.deepEqual(api.calls[1].body.messages[0], api.calls[0].body.messages[0]);
    await game.webSocketMessage(ws, JSON.stringify({ t: 'end', result: 'won', at: '12:00' }));
    assert.deepEqual([...storage.data.keys()].sort(), ['player'], 'the conversation deleted at the end');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the system prompt is PROMPT.md\'s (node site/commander/prompt-build.mjs), and the terms version is wrangler.toml\'s', () => {
  assert.equal(readFileSync(new URL('../site/commander/prompt.js', import.meta.url), 'utf8'), promptModule(),
    'site/commander/prompt.js is stale: run node site/commander/prompt-build.mjs');
  assert.match(SYSTEM, /^# Commander\n/);
  assert.doesNotMatch(SYSTEM, /## Lab play/);
  assert.match(SYSTEM, /## Live play\n/);
  assert.equal(systemPrompt('# A\n\n## Lab play\n\nx\n'), '# A\n\n## Live play\n\nA player commands this seat with you. A turn may start with `player:` lines, their orders in their own words: carry\nthem out with plan edits, and answer each with one short `say`. With no orders, play on.\n');
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  assert.equal(/^COMMANDER_TERMS_VERSION = "([^"]+)"/m.exec(toml)?.[1], TERMS_VERSION);
  assert.equal(settings({}).termsVersion, TERMS_VERSION);
  assert.equal(/^COMMANDER_MODEL = "([^"]+)"/m.exec(toml)?.[1], settings({}).model);
});
