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
import { openaiBrain, openaiBody, OPENAI_URL } from '../site/commander/openai.js';
import { tracer, BRAINTRUST_API } from '../site/commander/trace.js';
import { gameRecord } from '../site/commander/scrub.js';
import { promptModule, systemPrompt } from '../site/commander/prompt-build.mjs';
import { TERMS_VERSION } from '../site/commander/terms.js';
import SYSTEM from '../site/commander/prompt.js';
import { HEADER } from './fixtures/commander-header.js';

const GAME = '0123456789abcdef';
/** Model calls on, through Anthropic's provider. */
const ANTHROPIC = { COMMANDER_PROVIDER: 'anthropic', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5' };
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

/** A frame without its resume number (`s`: the numbering has its own test). */
const plain = ({ s: _s, ...m }) => m;
function session(brain, ports = {}) {
  const out = [];
  const s = new Session({ send: (m) => out.push(plain(m)), ports: { brain, hello: async () => ({ ok: true, today: { games: 1, limit: 5 } }), reserve: async () => ({ ok: true }), settle: async () => {}, ...ports } });
  return { s, out };
}

test('one turn in flight: what arrives meanwhile goes as one turn, every typed order kept, lines in order', async () => {
  const brain = heldBrain(), { s, out } = session(brain);
  await s.receive(hello());
  assert.deepEqual(out.shift(), { t: 'ready', mock: true, today: { games: 1, limit: 5 }, turn: 0, seq: 0, resumed: false });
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
  const env = { COMMANDER_SECRET: 's', COMMANDER_DAILY_GAMES: '2', COMMANDER_MONTHLY_USD: '1', COMMANDER_ALLOW: 'all', ...envOver };
  const player = new CommanderPlayer({ storage: memoryStorage() }), budget = new CommanderBudget({ storage: memoryStorage() }, env);
  return { env, player, budget, ports: (o = {}) => sessionPorts({ s: settings(env), player, budget, ...o }) };
}

test('limits: a player\'s games a day (a reconnect counts nothing), the kill switch, the month\'s cap', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 15, 12) });
  const o = objects();
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const p = o.ports();
  assert.deepEqual(await p.hello({ game: 'a'.repeat(16) }), { ok: true, today: { games: 1, limit: 2 } });
  assert.deepEqual(await p.hello({ game: 'a'.repeat(16), resume: true }), { ok: true, today: { games: 1, limit: 2 } }, 'a reconnect counts nothing');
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
  // the cap: $1 this month; calls reserve before they go out (concurrent ones too) and settle after, once
  assert.deepEqual(await call(o.budget, 'check'), { ok: true });
  const [r1, r2, r3] = await Promise.all(['a', 'b', 'c'].map(id => call(o.budget, 'reserve', { id, usd: 0.4 })));
  assert.deepEqual([r1.ok, r2.ok, r3.ok], [true, true, false], 'the third would pass the cap: refused, though nothing is spent yet');
  await call(o.budget, 'settle', { id: 'a', usd: 0.1 });
  await call(o.budget, 'settle', { id: 'a', usd: 0.1 });
  assert.equal((await call(o.budget, 'status')).usd, 0.1, 'a settlement repeated changes nothing');
  assert.deepEqual(await call(o.budget, 'reserve', { id: 'd', usd: 0.4 }), { ok: true }, 'a settled call frees what it held beyond its cost');
  await call(o.budget, 'settle', { id: 'b', usd: null });
  assert.equal(Math.round((await call(o.budget, 'status')).usd * 100) / 100, 0.5, 'no cost given: the reservation stands as the charge');
  // a reservation never settled (its object went away) is charged in full after an hour
  t.mock.timers.tick(3601 * 1000);
  const st = await call(o.budget, 'status');
  assert.equal(Math.round(st.usd * 100) / 100, 0.9);
  assert.equal(st.reserved, 0);
  await call(o.budget, 'settle', { id: 'd', usd: 0 });
  assert.equal(Math.round((await call(o.budget, 'status')).usd * 100) / 100, 0.9, 'a late settlement after the charge changes nothing');
  assert.deepEqual(await call(o.budget, 'reserve', { id: 'e', usd: 0.2 }), { ok: false, code: 'cap' });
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
  const o = objects({ ...ANTHROPIC, ANTHROPIC_API_KEY: 'test-key' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: o.ports({ fetch: api.fetch }) });
  assert.equal(s.ports.brain.mock, false);
  await s.receive(hello());
  assert.deepEqual(out.shift(), { t: 'ready', mock: false, today: { games: 1, limit: 2 }, turn: 0, seq: 0, resumed: false });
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
  assert.equal(first.body.model, 'claude-sonnet-5-5', 'the provider\'s default model');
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
  const o = objects({ ...ANTHROPIC, ANTHROPIC_API_KEY: 'k' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const env = { ...o.env, COMMANDER_PLAYER: { idFromName: k => k, get: () => o.player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => o.budget } };
  const storage = memoryStorage(), state = { storage, getWebSockets: () => [] };
  const att = { key: 'f'.repeat(64), g: (await call(o.player, 'get')).gen, e: Date.now() / 1000 + 3600 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = api.fetch;
  try {
    const sent = [], ws = { send: (m) => sent.push(JSON.parse(m)), close() {}, deserializeAttachment: () => att };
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
    assert.deepEqual([...storage.data.keys()], [], 'everything deleted at the end');
    assert.ok(!JSON.stringify([...storage.data.values()]).includes(att.key), 'the player\'s key never stored');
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
  // (the version moves only under the change policy: site/commander/terms.js, ARCHITECTURE.md "the terms version")
  assert.equal(/^COMMANDER_TERMS_VERSION = "([^"]+)"/m.exec(toml)?.[1], TERMS_VERSION);
  assert.equal(settings({}).termsVersion, TERMS_VERSION);
  assert.equal(/^COMMANDER_MODEL = "([^"]+)"/m.exec(toml)?.[1], settings({}).model);
  assert.equal(settings({}).model, 'gpt-6.1-terra');
  assert.equal(settings({}).provider, 'openai');
  assert.deepEqual(settings({}).efforts, { urgent: 'none', background: 'none' }, 'none for every turn (the lab\'s games)');
  assert.equal(/^COMMANDER_EFFORT_URGENT = "([^"]+)"/m.exec(toml)?.[1], 'none');
  assert.equal(/^COMMANDER_EFFORT_BACKGROUND = "([^"]+)"/m.exec(toml)?.[1], 'none');
  assert.deepEqual(settings({ COMMANDER_PROVIDER: 'anthropic', COMMANDER_EFFORT_URGENT: 'none' }).efforts, { urgent: 'low', background: 'low' }, 'Anthropic\'s provider has no none');
  assert.deepEqual(settings({ COMMANDER_EFFORT_URGENT: 'medium', COMMANDER_EFFORT_BACKGROUND: 'bogus' }).efforts, { urgent: 'medium', background: 'none' });
  assert.equal(settings({ COMMANDER_PROVIDER: 'anthropic' }).model, 'claude-sonnet-5-5');
});

// The review's findings, each kept fixed.

test('a game id used again after its end counts as a new game; an end mid-turn stores nothing and runs nothing more', async () => {
  const o = objects({ COMMANDER_DAILY_GAMES: '1' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const brain = heldBrain(), saves = [], clears = [];
  const ports = { ...o.ports(), brain, save: async (m, added) => saves.push([structuredClone(m), added.length]), clear: async () => clears.push(1) };
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports });
  await s.receive(hello());
  await s.receive(turn(0));
  await s.receive(turn(1, { typed: 'queued' }));
  await tick();
  saves.length = 0;
  await s.receive(JSON.stringify({ t: 'end', result: 'lost', at: '5:00' }));
  brain.release();
  await s.idle();
  assert.equal(brain.turns.length, 1, 'the waiting turn never ran');
  assert.deepEqual(saves, [], 'nothing stored after the end');
  assert.ok(!out.some(m => m.t === 'line' || m.t === 'done'), 'nothing told of the dropped turn');
  out.length = 0;
  await s.receive(hello());
  assert.equal(out[0].code, 'limit', 'the same id again is a new game: over the day\'s one');
});

test('the patch reports, a failed turn\'s typed orders and an empty reply survive; a done always goes', async () => {
  let calls = 0;
  const seen = [];
  const brain = {
    mock: false,
    async *turn({ messages, typed }) {
      seen.push({ messages: structuredClone(messages), typed });
      calls++;
      if (calls === 1) throw new Error('network');
      if (calls === 2) { yield { line: { id: 1, train: 'Villager', n: 1 } }; yield { done: { content: [{ type: 'text', text: '  \n' }], usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, usd: 0 } }; return; }
      yield { done: { content: [{ type: 'text', text: '{"say":"ok"}' }], usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, usd: 0 } };
    },
  };
  const saved = [];
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: { brain, hello: async () => ({ ok: true }), reserve: async () => ({ ok: true }),
    settle: async () => { throw new Error('budget unreachable'); }, save: async (m, added) => saved.push([structuredClone(m), added]) } });
  await s.receive(hello());
  await s.receive(turn(0, { typed: 'build a castle', why: 'typed' }));
  await s.idle();
  assert.deepEqual(out.slice(-2).map(m => m.t + (m.code ?? '')), ['errormodel', 'done']);
  await s.receive(turn(1));
  await s.idle();
  assert.deepEqual(seen[1].typed, ['build a castle'], 'the failed turn\'s order carried to the next');
  assert.equal(out.at(-1).t, 'done', 'a done though the budget was out of reach');
  assert.deepEqual(s.history.map(h => h.role), ['user'], 'an empty reply adds no assistant message');
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1, train: 'Villager', n: 1 }, ok: false, reason: 'no Castle' }] }));
  assert.deepEqual(saved.at(-1)[0].results, [{ label: '#1', refused: 'no Castle' }], 'the reports saved at once (the object may sleep)');
  await s.receive(turn(2));
  await s.idle();
  assert.match(seen[2].messages.at(-1).content, /patches: #1 refused: no Castle/);
  assert.deepEqual(seen[2].messages.map(m => m.role), ['user', 'user'], 'the history as it was, the new turn last');
});

test('a turn\'s text stays under its cap, the oldest stream lines left out first', async () => {
  const brain = heldBrain(), { s } = session(brain);
  await s.receive(hello());
  await s.receive(turn(0, { lines: Array.from({ length: 400 }, (_, i) => `0:${String(i % 60).padStart(2, '0')} ! line ${i} ` + 'x'.repeat(200)) }));
  await tick();
  const text = brain.turns[0].messages.at(-1).content;
  assert.ok(text.length <= LIMITS.turnText, `${text.length}`);
  assert.match(text, /stream: \(\d+ earlier lines left out\)/);
  assert.match(text, /line 399 /, 'the newest kept');
  assert.match(text, /you: Kingdom/, 'the header kept');
  brain.release();
  await s.idle();
});

test('the game object: a reconnect mid-turn takes the turn over; sign-out closes it and keeps nothing', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const api = fakeApi([reply(['{"say":"late"}'])]);
  const slow = async (...a) => { await gate; return api.fetch(...a); };
  const o = objects({ ...ANTHROPIC, ANTHROPIC_API_KEY: 'k' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const env = { ...o.env, COMMANDER_PLAYER: { idFromName: k => k, get: () => o.player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => o.budget } };
  const storage = memoryStorage(), sockets = [], state = { storage, getWebSockets: () => sockets };
  const att = { key: 'f'.repeat(64), g: (await call(o.player, 'get')).gen, e: Date.now() / 1000 + 3600 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = slow;
  try {
    const sock = () => { const ws = { got: [], send: (m) => ws.got.push(JSON.parse(m)), close() { ws.closed = true; }, deserializeAttachment: () => att }; return ws; };
    const a = sock(), b = sock(), game = new CommanderGame(state, env);
    await game.webSocketMessage(a, hello());
    const running = game.webSocketMessage(a, turn(1));
    await tick();
    const back = game.webSocketMessage(b, hello()); // (the phone came back: the same game)
    await tick();
    release();
    await Promise.all([running, back]);
    assert.ok(b.got.some(m => m.t === 'line' && m.line.say === 'late') && b.got.some(m => m.t === 'done' && m.n === 1), 'the new socket gets the rest');
    assert.equal(game.session.history.length, 2);
    assert.equal(storage.data.get('length'), 2, 'stored once');
    sockets.push(b);
    const res = await game.fetch(new Request('https://do/close', { method: 'POST' }));
    assert.equal(res.status, 200);
    assert.equal(b.got.at(-1).code, 'auth');
    assert.ok(b.closed);
    assert.equal(storage.data.size, 0, 'nothing kept');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a fallback: its attempts\' usage summed at the dearest price, the declined thinking left out of the echo', async () => {
  const sse = ev('message_start', { message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 10, output_tokens: 1 } } })
    + ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } })
    + ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'a' } })
    + ev('content_block_stop', { index: 0 })
    + ev('content_block_start', { index: 1, content_block: { type: 'fallback', from: { model: 'claude-sonnet-5-5' }, to: { model: 'claude-sonnet-5' } } })
    + ev('content_block_stop', { index: 1 })
    + ev('content_block_start', { index: 2, content_block: { type: 'text', text: '' } })
    + ev('content_block_delta', { index: 2, delta: { type: 'text_delta', text: '{"say":"hi"}' } })
    + ev('content_block_stop', { index: 2 })
    + ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5, iterations: [
      { type: 'message', input_tokens: 10, output_tokens: 3 }, { type: 'fallback_message', input_tokens: 10, output_tokens: 5 }] } })
    + ev('message_stop', {});
  const api = fakeApi([sse]);
  const brain = modelBrain({ apiKey: 'k', model: 'claude-sonnet-5-5', effort: 'low', system: 'S', fetch: api.fetch });
  let done;
  for await (const o of brain.turn({ messages: [{ role: 'user', content: 'x' }] })) if (o.done) done = o.done;
  assert.deepEqual(done.usage, { input: 20, cacheRead: 0, cacheWrite: 0, output: 8 });
  assert.equal(done.usd, costUsd('claude-opus-5-5', done.usage));
  assert.deepEqual(done.content.map(b => b.type), ['fallback', 'text']);
});

// OpenAI's provider, the guards on model calls, the secrets, tracing, and the terms' facts.

const oev = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
function oreply(lines, usage = { input_tokens: 5000, input_tokens_details: { cached_tokens: 3000, cache_write_tokens: 1500 }, output_tokens: 80 }) {
  const text = lines.join('\n');
  return oev({ type: 'response.created', response: { model: 'gpt-6.1-terra' } })
    + oev({ type: 'response.output_text.delta', delta: text.slice(0, 9) })
    + oev({ type: 'response.output_text.delta', delta: text.slice(9) })
    + oev({ type: 'response.output_text.done', text })
    + 'data: [DONE]\n\n' + oev({ type: 'response.completed', response: { model: 'gpt-6.1-terra', status: 'completed', usage } });
}
const OPENAI = { OPENAI_API_KEY: 'sk-test', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5' };

test('OpenAI: the Responses API streamed, instructions first, the history appended, usage at the default model\'s prices', async () => {
  const api = fakeApi([oreply(['{"say":"Opening."}', '{"id":1,"train":"Villager","n":4}']), oreply(['{"op":"pause"}'])]);
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: o.ports({ fetch: api.fetch }) });
  await s.receive(hello());
  assert.equal(out.shift().mock, false);
  await s.receive(turn(1, { why: 'start' }));
  await s.idle();
  assert.deepEqual(out.filter(m => m.t === 'line').map(m => m.line), [{ say: 'Opening.' }, { id: 1, train: 'Villager', n: 4 }]);
  const [first] = api.calls;
  assert.equal(first.url, OPENAI_URL);
  assert.equal(first.init.headers.authorization, 'Bearer sk-test');
  assert.deepEqual(Object.keys(first.body).sort(), ['input', 'instructions', 'max_output_tokens', 'model', 'prompt_cache_options', 'reasoning', 'store', 'stream']);
  assert.equal(first.body.model, 'gpt-6.1-terra', 'the bake-off\'s pick');
  assert.equal(first.body.instructions, SYSTEM, 'the stable prefix first');
  assert.deepEqual(first.body.prompt_cache_options, { mode: 'implicit', ttl: '30m' });
  assert.deepEqual(first.body.reasoning, { effort: 'none' }, 'the start: an urgent turn, at none');
  assert.equal(first.body.store, false);
  await s.receive(turn(2));
  await s.idle();
  const second = api.calls[1].body.input;
  assert.deepEqual(second.slice(0, 1), first.body.input, 'append-only');
  assert.deepEqual(second[1], { role: 'assistant', content: '{"say":"Opening."}\n{"id":1,"train":"Villager","n":4}' });
  // 5000 input: 3000 read, 1500 written, 500 plain; 80 out
  const usd = (500 * 1.00 + 3000 * 0.05 + 1500 * 1.25 + 80 * 5.00) / 1e6; // ($1 in, $0.05 cached, writes 1.25x input, $5 out)
  assert.ok(Math.abs((await call(o.budget, 'status')).usd - 2 * usd) < 1e-12);
  assert.deepEqual(out.at(-1), { t: 'done', n: 2, usage: { input: 2000, cached: 3000, output: 80 } });
  assert.ok(Math.abs(costUsd('gpt-6.1-terra', { input: 5e4, cacheRead: 5e4, cacheWrite: 5e4, output: 1e6 }) - (0.05 + 0.0025 + 0.0625 + 5)) < 1e-12);
  assert.equal(costUsd('gpt-6-luna', { input: 300000, cacheRead: 0, cacheWrite: 0, output: 0 }), 300000 * 0.20 / 1e6, 'long context past 272K');
  // a failed response: told, its usage counted, nothing in the history
  const bad = fakeApi([oev({ type: 'response.failed', response: { error: { code: 'server_error' }, usage: { input_tokens: 10, output_tokens: 0 } } })]);
  const b = openaiBrain({ apiKey: 'k', model: 'gpt-6-luna', effort: 'low', system: 'S', fetch: bad.fetch });
  await assert.rejects(async () => { for await (const x of b.turn({ messages: [] })) void x; }, (e) => e.message === 'the model failed: server_error' && e.usage.input === 10);
  assert.equal(openaiBody({ model: 'm', effort: 'low', system: 'S', messages: [{ role: 'assistant', content: [{ type: 'thinking' }, { type: 'text', text: 'x' }] }] }).input[0].content, 'x');
});

test('no model call while either guard is closed: calls off, a cap of 0, or no key; the mock answers', async () => {
  for (const [env, calls] of [
    [{ OPENAI_API_KEY: 'sk', COMMANDER_MONTHLY_USD: '5' }, false], // calls unset (the live site's default)
    [{ OPENAI_API_KEY: 'sk', COMMANDER_CALLS: 'off', COMMANDER_MONTHLY_USD: '5' }, false],
    [{ OPENAI_API_KEY: 'sk', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '0' }, false],
    [{ OPENAI_API_KEY: 'sk', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '' }, false], // (no cap set: 0)
    [{ COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5', ANTHROPIC_API_KEY: 'k' }, false], // (OpenAI's key missing)
    [{ OPENAI_API_KEY: 'sk', COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5' }, true],
  ]) {
    let fetched = 0;
    const api = fakeApi([oreply(['{"say":"x"}'])]);
    const spy = async (...a) => { fetched++; return api.fetch(...a); };
    const o = objects(env);
    await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
    const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: o.ports({ fetch: spy }) });
    const realFetch = globalThis.fetch;
    globalThis.fetch = spy; // (and nothing reaches the network some other way)
    try {
      await s.receive(hello());
      await s.receive(turn(1, { why: 'start' }));
      await s.idle();
    } finally { globalThis.fetch = realFetch; }
    assert.equal(fetched, calls ? 1 : 0, JSON.stringify(env));
    assert.equal(out[0].mock, !calls);
    assert.equal(settings(o.env).mock, !calls);
    if (!calls) assert.ok(out.some(m => m.t === 'line' && /^Opening/.test(m.line.say ?? '')), 'the mock answered');
  }
  // the live site's vars (Stelian's test, Dec 16): calls on under a $20 monthly cap, no more; the mock without the key
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  const v = (k) => new RegExp(`^${k} = "([^"]*)"`, 'm').exec(toml)?.[1];
  assert.equal(v('COMMANDER_CALLS'), 'on');
  assert.ok(Number(v('COMMANDER_MONTHLY_USD')) > 0 && Number(v('COMMANDER_MONTHLY_USD')) <= 20, 'a monthly cap of at most $20');
  assert.equal(settings({ COMMANDER_SECRET: 's', OPENAI_API_KEY: 'sk', COMMANDER_CALLS: v('COMMANDER_CALLS'), COMMANDER_MONTHLY_USD: v('COMMANDER_MONTHLY_USD') }).mock, false);
  assert.equal(settings({ COMMANDER_SECRET: 's', COMMANDER_CALLS: v('COMMANDER_CALLS'), COMMANDER_MONTHLY_USD: v('COMMANDER_MONTHLY_USD') }).mock, true, 'no key: the mock');
});

test('the secrets are never vars: no deploy defines COMMANDER_SECRET, COMMANDER_SESSION_KEY, OPENAI_API_KEY, BRAINTRUST_API_KEY, ANTHROPIC_API_KEY or COMMANDER_OWNER', () => {
  const SECRETS = ['COMMANDER_SECRET', 'COMMANDER_SESSION_KEY', 'OPENAI_API_KEY', 'BRAINTRUST_API_KEY', 'ANTHROPIC_API_KEY', 'COMMANDER_OWNER'];
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  for (const k of SECRETS) assert.doesNotMatch(toml, new RegExp(`^\\s*"?${k}"?\\s*=`, 'm'), `wrangler.toml defines ${k}: a var would shadow the secret`);
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  for (const k of SECRETS) {
    assert.doesNotMatch(ci, new RegExp(`--var[ =]["']?${k}`), `ci.yml passes ${k} as a var`);
    assert.doesNotMatch(ci, new RegExp(`secret put ${k}`), `ci.yml sets ${k}: the dashboard holds it`);
  }
});

/** A fake Braintrust: records every row inserted. */
function fakeBraintrust() {
  const rows = [], bodies = [];
  const fetch = async (url, init) => {
    bodies.push(init.body);
    assert.equal(init.headers.authorization, 'Bearer bt-key');
    if (url === BRAINTRUST_API + '/project') return Response.json({ id: 'proj-1', name: JSON.parse(init.body).name });
    assert.equal(url, BRAINTRUST_API + '/project_logs/proj-1/insert');
    rows.push(...JSON.parse(init.body).events);
    return Response.json({ row_ids: [] });
  };
  return { fetch, rows, bodies };
}

test('tracing: off by default; on, a span per game and per turn, results merged, every string scrubbed, no account data', async () => {
  assert.equal(tracer(settings({ BRAINTRUST_API_KEY: 'bt' })), null, 'off unless COMMANDER_TRACE is on');
  assert.equal(tracer(settings({ COMMANDER_TRACE: 'on' })), null, 'off without the key');
  const bt = fakeBraintrust();
  const o = objects({ ...OPENAI, COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt-key', BRAINTRUST_PROJECT: 'ebbfall-commander-test' });
  await call(o.player, 'signin', { sub: 'google-sub-123', name: 'Ada Lovelace', email: 'ada@example.com', terms: TERMS_VERSION, updates: false });
  const tr = tracer(settings(o.env), { fetch: bt.fetch });
  const api = fakeApi([oreply(['{"say":"Mailing you at ada@example.com, call +1 617 555 0142."}', '{"id":1,"train":"Villager","n":4}'])]);
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: o.ports({ fetch: api.fetch, trace: tr }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'typed', typed: 'my email is ada@example.com, train villagers' }));
  await s.idle();
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1, train: 'Villager', n: 4 }, ok: false, reason: 'no gold' }] }));
  await tr.flush();
  assert.equal(JSON.parse(bt.bodies[0]).name, 'ebbfall-commander-test', 'the project by its configured name');
  const [game, turnRow, merge] = bt.rows;
  assert.deepEqual(game.span_attributes, { name: 'commander game', type: 'task' });
  assert.equal(game.metadata.game, GAME);
  assert.equal(game.metadata.mode, 'live');
  assert.equal(game.span_id, game.root_span_id);
  assert.deepEqual(turnRow.span_parents, [game.span_id]);
  assert.equal(turnRow.root_span_id, game.span_id);
  assert.equal(turnRow.metadata.model, 'gpt-6.1-terra');
  assert.deepEqual(turnRow.input.player, ['my email is [email], train villagers'], 'the player\'s words scrubbed');
  assert.match(turnRow.output.lines[0], /\[email\], call \[phone\]/, 'the model\'s own words scrubbed');
  assert.ok(turnRow.metrics.end >= turnRow.metrics.start && turnRow.metrics.tokens === 5080 && turnRow.metrics.estimated_cost > 0);
  assert.deepEqual(merge, { id: turnRow.id, span_id: turnRow.id, root_span_id: game.span_id, _is_merge: true,
    output: { results: [{ label: '#1', ok: false, reason: 'no gold' }] } }, 'each line by its label: the line itself is in the turn\'s row');
  const all = bt.bodies.join('\n');
  for (const secret of ['Ada', 'ada@example.com', 'google-sub-123', '555 0142']) assert.ok(!all.includes(secret), `no ${secret} in any trace`);
  // a Braintrust down or hanging never holds a game up
  const down = tracer(settings(o.env), { fetch: async () => { throw new Error('down'); } });
  const s2 = new Session({ send: () => {}, ports: o.ports({ fetch: fakeApi([oreply(['{"say":"x"}'])]).fetch, trace: down }) });
  await s2.receive(hello({ game: 'a'.repeat(16) }));
  await s2.receive(turn(1));
  await s2.idle();
  await down.flush();
});

// The terms' five facts (the account and commander terms, 2026-12-16).

test('fact (a): a game record keeps speech as its transcript\'s text, never audio', () => {
  const r = gameRecord({ game: GAME, setup: { people: 'kingdom', level: 'easy', map: 8, size: 128, build: 'b' }, result: 'won',
    turns: [{ n: 1, at: '0:10', why: 'typed', typed: ['train 5 knights'], said: [{ text: 'attack their natural', audio: 'UklGRiQAAABXQVZF', pcm: new Uint8Array(8) }, 'stop'],
      audio: 'UklGRiQAAABXQVZF', lines: ['0:10 ! Barracks done'], reply: ['{"say":"ok"}'] }] });
  assert.deepEqual(r.turns[0].said, ['attack their natural', 'stop']);
  assert.deepEqual(Object.keys(r.turns[0]).sort(), ['at', 'lines', 'n', 'reply', 'said', 'typed', 'why']);
  assert.doesNotMatch(JSON.stringify(r), /audio|pcm|UklGR/);
});

test('fact (b): nothing links a game to the player: no game id in the player\'s row or counters', async () => {
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const api = fakeApi([oreply(['{"say":"x"}'])]);
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: api.fetch }) });
  await s.receive(hello());
  await s.receive(turn(1));
  await s.idle();
  const row = await call(o.player, 'get');
  assert.equal(row.today.games, 1);
  assert.equal(row.usage.turns, 1);
  assert.ok(!JSON.stringify(row).includes(GAME), 'the game id is not in the row');
  assert.ok(!JSON.stringify([...o.player.storage.data.values()]).includes(GAME));
});

test('fact (e): the scrub runs before storage on every path, the model\'s own replies included', async () => {
  const api = fakeApi([oreply(['{"say":"Noted: ada@example.com and 617-555-0142."}'])]);
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const stored = [];
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: api.fetch, save: async (m, added) => stored.push(JSON.stringify([m, added])) }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'typed', typed: 'reach me at ada@example.com or +44 20 7946 0958', lines: ['0:05 ! email bob@example.org'] }));
  await s.idle();
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 2 }, ok: false, reason: 'tell carol@example.net' }] }));
  // a turn whose model call fails keeps its order for the next (stored as carry): scrubbed too
  const failing = new Session({ send: () => {}, ports: o.ports({ fetch: async () => { throw new Error('x'); }, save: async (m, added) => stored.push(JSON.stringify([m, added])) }) });
  await failing.receive(hello({ game: 'b'.repeat(16) }));
  await failing.receive(turn(1, { typed: 'dan@example.com' }));
  await failing.idle();
  const all = stored.join('\n') + JSON.stringify(s.history) + api.calls.map(c => c.init.body).join('\n');
  for (const pii of ['ada@example.com', '7946', 'bob@example.org', 'carol@example.net', 'dan@example.com', '555-0142']) assert.ok(!all.includes(pii), `${pii} stored or sent`);
  assert.match(all, /reach me at \[email\] or \[phone\]/);
  assert.match(JSON.stringify(s.history.at(-1)), /Noted: \[email\] and \[phone\]/, 'the model\'s reply scrubbed before the history keeps it');
});

test('neutral naming: nothing the relay says to a player, nor its live-play note or turn text, names Claude', async () => {
  const { MESSAGES } = await import('../site/commander/session.js');
  for (const m of Object.values(MESSAGES)) assert.doesNotMatch(m, /Claude/);
  const live = SYSTEM.slice(SYSTEM.indexOf('## Live play'));
  assert.doesNotMatch(live, /Claude/);
  const brain = heldBrain(), { s, out } = session(brain);
  await s.receive(hello());
  await s.receive(turn(0, { why: 'handback' }));
  await tick();
  assert.doesNotMatch(brain.turns[0].messages.at(-1).content.split('\n')[0], /Claude/);
  assert.match(brain.turns[0].messages.at(-1).content, /the player handed back: you drive/);
  brain.release();
  await s.idle();
  for (const m of out) assert.doesNotMatch(JSON.stringify(m), /Claude/);
});

test('effort by urgency: a background turn at its effort, an urgent one switching by an appended item; the history append-only', async () => {
  const api = fakeApi([oreply(['{"say":"a"}']), oreply(['{"say":"b"}']), oreply(['{"say":"c"}'])]);
  const o = objects({ ...OPENAI, COMMANDER_EFFORT_BACKGROUND: 'low' }); // (the default is none for both: this shows the switch)
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: api.fetch }) });
  await s.receive(hello());
  for (const [n, why, typed] of [[1, 'minute'], [2, 'typed', 'stop'], [3, 'minute']]) {
    await s.receive(turn(n, { why, ...(typed ? { typed } : {}) }));
    await s.idle();
  }
  const bodies = api.calls.map(c => c.body);
  assert.ok(bodies.every(b => b.reasoning.effort === 'low'), 'the top-level effort never changes (the cached prefix holds)');
  const kinds = (b) => b.input.map(i => i.type === 'configuration_update' ? `effort:${i.reasoning.effort}` : i.role);
  assert.deepEqual(kinds(bodies[0]), ['user']);
  assert.deepEqual(kinds(bodies[1]), ['user', 'assistant', 'effort:none', 'user'], 'the urgent turn at none');
  assert.deepEqual(kinds(bodies[2]), ['user', 'assistant', 'effort:none', 'user', 'assistant', 'effort:low', 'user']);
  for (let i = 1; i < bodies.length; i++) assert.deepEqual(bodies[i].input.slice(0, bodies[i - 1].input.length), bodies[i - 1].input, 'append-only');
});

/** A fetch whose first call (the background one) reasons silently until aborted (or, `line`: streams a line first and
 *  answers when `release()` is called); later calls answer at once. */
function heldModel({ line = false } = {}) {
  const calls = [];
  let release;
  const fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      return new Response(new ReadableStream({
        start(c) {
          if (line) c.enqueue(new TextEncoder().encode(oev({ type: 'response.output_text.delta', delta: '{"say":"slow thought"}\n' })));
          release = () => { c.enqueue(new TextEncoder().encode(oev({ type: 'response.completed', response: { model: 'gpt-6.1-terra-2026-12-01', usage: { input_tokens: 10, output_tokens: 5 } } }))); c.close(); };
          init.signal.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        },
      }), { status: 200 });
    }
    return fakeApi([oreply(['{"say":"right away"}'])]).fetch(url, init);
  };
  return { fetch, calls, release: () => release() };
}

test('an urgent turn cuts a background call short while it reasons: aborted, an estimate charged, nothing of it in the history', async () => {
  const o = objects({ ...OPENAI, COMMANDER_EFFORT_BACKGROUND: 'low' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const m = heldModel();
  const out = [], s = new Session({ send: (x) => out.push(x), ports: o.ports({ fetch: m.fetch }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'minute', lines: ['1:00 . state'] }));
  while (!m.calls.length) await tick();
  const t0 = Date.now();
  await s.receive(turn(2, { why: 'typed', typed: 'attack now', lines: ['1:05 !! attacked'] }));
  await s.idle();
  assert.ok(Date.now() - t0 < 1000, 'answered at once, not after the background call');
  assert.equal(m.calls.length, 2);
  assert.deepEqual(m.calls[0].reasoning, { effort: 'low' }, 'the background call was at the background effort');
  assert.deepEqual(m.calls[1].input.map(i => i.type ?? i.role), ['user'], 'the cut call left nothing in the history');
  assert.deepEqual(m.calls[1].reasoning, { effort: 'none' }, 'the urgent effort (the conversation\'s first turn now)');
  assert.match(m.calls[1].input.at(-1).content, /^== turn 1 /, 'the urgent turn takes the cut one\'s number');
  assert.match(m.calls[1].input.at(-1).content, /player: "attack now"/);
  assert.ok(m.calls[1].input.at(-1).content.indexOf('1:05 !! attacked') > 0);
  assert.deepEqual(out.filter(x => x.t === 'done').map(x => x.n), [1, 2], 'a done for both turns, after the urgent answer');
  assert.ok(!out.some(x => x.t === 'error'), 'no error for the cut call');
  assert.equal(s.history.length, 2, 'the urgent turn and its reply only');
  const st = await call(o.budget, 'status');
  assert.equal(st.calls, 2);
  assert.ok(st.usd > (2000 * 5) / 1e6, 'the cut call\'s estimate charged, its unseen reasoning included');
});

test('once a background call\'s first line is out it is never cut: the urgent turn waits for it, and the model knows its reply', async () => {
  const o = objects({ ...OPENAI, COMMANDER_EFFORT_BACKGROUND: 'low' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const m = heldModel({ line: true });
  const out = [], s = new Session({ send: (x) => out.push(x), ports: o.ports({ fetch: m.fetch }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'minute' }));
  while (!out.some(x => x.t === 'line')) await tick();
  await s.receive(turn(2, { why: 'typed', typed: 'attack now' }));
  await tick();
  assert.equal(m.calls.length, 1, 'not cut');
  m.release();
  await s.idle();
  assert.equal(m.calls.length, 2);
  assert.deepEqual(m.calls[1].input.slice(0, 2).map(i => i.role), ['user', 'assistant'], 'the first reply is in the history');
  assert.equal(m.calls[1].input[1].content, '{"say":"slow thought"}');
  // priced by the requested model though the provider named a dated snapshot
  assert.ok(Math.abs((await call(o.budget, 'status')).usd - (costUsd('gpt-6.1-terra', { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 })
    + costUsd('gpt-6.1-terra', { input: 500, cacheRead: 3000, cacheWrite: 1500, output: 80 }))) < 1e-12);
});

test('an urgent turn arriving during the budget check cuts the background turn before any call; prices by snapshot names', async () => {
  const { priceModel } = await import('../site/commander/prices.js');
  assert.equal(priceModel('gpt-6.1-terra-2026-12-01', 'gpt-6-luna'), 'gpt-6.1-terra');
  assert.equal(priceModel('gpt-6.1-terra', 'x'), 'gpt-6.1-terra');
  assert.equal(priceModel('something-new', 'gpt-6-luna'), 'gpt-6-luna');
  assert.equal(priceModel('something-new', 'unknown'), null);
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const api = fakeApi([oreply(['{"say":"urgent"}'])]);
  let openGate;
  const gate = new Promise(r => { openGate = r; });
  const ports = o.ports({ fetch: api.fetch });
  const reserve = ports.reserve;
  let checks = 0;
  ports.reserve = async (a) => { if (checks++ === 0) await gate; return reserve(a); };
  const out = [], s = new Session({ send: (x) => out.push(x), ports });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'minute' }));
  await tick();
  await s.receive(turn(2, { why: 'wake', lines: ['1:05 !! attacked'] }));
  openGate();
  await s.idle();
  assert.equal(api.calls.length, 1, 'only the urgent call went out');
  assert.match(api.calls[0].body.input.at(-1).content, /1:05 !! attacked/);
  assert.deepEqual(out.filter(x => x.t === 'done').map(x => x.n), [1, 2]);
});

test('results the client sends before a turn\'s trace row exists go into that row', async () => {
  const bt = fakeBraintrust();
  const o = objects({ ...OPENAI, COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt-key', BRAINTRUST_PROJECT: 'p' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const tr = tracer(settings(o.env), { fetch: bt.fetch });
  const m = heldModel({ line: true });
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: m.fetch, trace: tr }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'minute' }));
  while (!m.calls.length) await tick();
  await tick();
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { say: 'x' }, ok: true }, { line: { id: 3 }, ok: false, reason: 'no gold' }] }));
  m.release();
  await s.idle();
  await tr.flush();
  const row = bt.rows.find(r => r.span_attributes?.name === 'commander turn');
  assert.deepEqual(row.output.results, [{ label: 'say', ok: true }, { label: '#3', ok: false, reason: 'no gold' }]);
});

test('a trace row covering several client turns keeps every turn\'s results: each merge sends the whole list', async () => {
  const bt = fakeBraintrust();
  const o = objects({ ...OPENAI, COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt-key', BRAINTRUST_PROJECT: 'p' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const tr = tracer(settings(o.env), { fetch: bt.fetch });
  const m = heldModel();
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: m.fetch, trace: tr }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'minute' }));
  while (!m.calls.length) await tick();
  await s.receive(turn(2, { why: 'minute' })); // (2 and 3 wait together: one turn, one row, for both)
  await s.receive(turn(3, { why: 'minute' }));
  m.release();
  await s.idle();
  await s.receive(JSON.stringify({ t: 'results', n: 2, results: [{ line: { id: 1 }, ok: true }] }));
  await s.receive(JSON.stringify({ t: 'results', n: 3, results: [{ line: { id: 2 }, ok: false, reason: 'no gold' }] }));
  await tr.flush();
  const row = bt.rows.filter(r => r.span_attributes?.name === 'commander turn').find(r => r.metadata?.n?.length === 2 || JSON.stringify(r.metadata ?? {}).includes('[2,3]'));
  const merges = bt.rows.filter(r => r._is_merge && r.output?.results && (!row || r.id === row.id));
  assert.equal(merges.length, 2, 'a merge per report');
  assert.deepEqual(merges.at(-1).output.results, [{ label: '#1', ok: true }, { label: '#2', ok: false, reason: 'no gold' }], 'the last merge holds both reports');
});

test('the start is urgent: it cuts nothing short itself but is never cut, and with the defaults every turn runs at none', async () => {
  const { URGENT } = await import('../site/commander/session.js');
  assert.deepEqual(URGENT.sort(), ['handback', 'start', 'typed', 'wake']);
  const api = fakeApi([oreply(['{"say":"a"}']), oreply(['{"say":"b"}'])]);
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const s = new Session({ send: () => {}, ports: o.ports({ fetch: api.fetch }) });
  await s.receive(hello());
  await s.receive(turn(1, { why: 'start' }));
  await s.idle();
  await s.receive(turn(2, { why: 'minute' }));
  await s.idle();
  assert.ok(api.calls.every(c => c.body.reasoning.effort === 'none' && !c.body.input.some(i => i.type === 'configuration_update')));
});

// The owner-only stage (COMMANDER_ALLOW, COMMANDER_OWNER: owner.js). The owner here is made up.

const OWNER = 'owner@example.com';
const sha = async (t) => 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');

test('the owner: plain or hashed, trimmed and case-insensitive; no secret, no owner', async () => {
  const { isOwner } = await import('../site/commander/owner.js');
  assert.equal(await isOwner(OWNER, 'owner@example.com'), true);
  assert.equal(await isOwner('  Owner@Example.COM ', ' OWNER@example.com'), true);
  assert.equal(await isOwner(await sha(OWNER), 'Owner@Example.com'), true, 'the hashed form');
  assert.equal(await isOwner((await sha(OWNER)).toUpperCase().replace('SHA256', 'sha256'), OWNER), true);
  assert.equal(await isOwner(await sha(OWNER), 'someone@example.com'), false);
  assert.equal(await isOwner(OWNER, 'someone@example.com'), false);
  assert.equal(await isOwner('', OWNER), false, 'no secret: nobody');
  assert.equal(await isOwner(undefined, OWNER), false);
  assert.equal(await isOwner(OWNER, ''), false);
  assert.equal(settings({}).allow, 'owner', 'owner-only by default');
  assert.equal(settings({ COMMANDER_ALLOW: 'all' }).allow, 'all');
  assert.equal(settings({ COMMANDER_ALLOW: 'everyone' }).allow, 'owner', 'anything else: owner-only');
  assert.equal(settings({}).listed, false, 'the toggle unlisted by default (no toggle at all)');
  assert.equal(settings({ COMMANDER_LISTED: 'on' }).listed, true);
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  // the live site (Stelian's test, Dec 16): everyone signed in may play, but the toggle is not listed (no toggle at all: Stelian tests on staging)
  assert.match(toml.slice(toml.indexOf('[vars]')), /^COMMANDER_ALLOW = "all"$/m, 'everyone on the live site, under [vars]');
  assert.match(toml.slice(toml.indexOf('[vars]')), /^COMMANDER_LISTED = "off"$/m, 'not listed on the live site, under [vars]');
});

test('owner-only: anyone else is refused (notopen) before any turn or count; the owner plays; all lets everyone', async () => {
  const play = async (env, email) => {
    const o = objects(env);
    await call(o.player, 'signin', { sub: '1', name: 'A', email, terms: TERMS_VERSION, updates: false });
    let turns = 0;
    const brain = { ...mockBrain, async *turn(a) { turns++; yield* mockBrain.turn(a); } };
    const out = [], closed = [];
    const s = new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: { ...o.ports(), brain } });
    await s.receive(hello());
    await s.receive(turn(1, { why: 'start' }));
    await s.idle();
    return { out, closed, turns, row: await call(o.player, 'get') };
  };
  const refused = await play({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: OWNER }, 'someone@example.com');
  assert.deepEqual(refused.out[0], { t: 'error', code: 'notopen', message: "The commander isn't open yet." });
  assert.deepEqual(refused.closed, [4007]);
  assert.equal(refused.turns, 0, 'no turn of any brain ran');
  assert.equal(refused.row.today.games, 0, 'nothing counted');
  assert.ok(refused.row, 'signed in all the same: the row exists');
  const owner = await play({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: await sha(OWNER) }, 'Owner@example.com');
  assert.equal(owner.out[0].t, 'ready');
  assert.equal(owner.turns, 1, 'the owner plays (the mock, with the call switches closed)');
  const nobody = await play({ COMMANDER_ALLOW: 'owner' }, OWNER);
  assert.equal(nobody.out[0].code, 'notopen', 'no COMMANDER_OWNER: nobody is the owner');
  const all = await play({ COMMANDER_ALLOW: 'all', COMMANDER_OWNER: OWNER }, 'someone@example.com');
  assert.equal(all.out[0].t, 'ready');
  assert.equal(all.turns, 1);
  // the other guards still apply under all: off is off
  const off = await play({ COMMANDER_ALLOW: 'all', COMMANDER_OFF: '1' }, OWNER);
  assert.equal(off.out[0].code, 'off');
});

// The security review's findings (Codex, Dec 16), each kept fixed.

test('review 2: a settlement lost leaves the reservation standing; review 4: cut calls count, a turn number buys one answer', async () => {
  const o = objects({ ...OPENAI, COMMANDER_EFFORT_BACKGROUND: 'low' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const api = fakeApi([oreply(['{"say":"a"}']), oreply(['{"say":"b"}'])]);
  const ports = o.ports({ fetch: api.fetch });
  const settle = ports.settle;
  let lose = true;
  ports.settle = async (a) => { if (lose) throw new Error('budget unreachable'); return settle(a); };
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports });
  await s.receive(hello());
  await s.receive(turn(1));
  await s.idle();
  const st = await call(o.budget, 'status');
  assert.ok(st.reserved > 0 && st.usd === 0, 'the reservation stands, nothing lost');
  lose = false;
  // the same turn number again: its done, no second call
  out.length = 0;
  await s.receive(turn(1));
  await s.receive(turn(0));
  await s.idle();
  assert.deepEqual(out, [{ t: 'done', n: 1 }, { t: 'done', n: 0 }]);
  assert.equal(api.calls.length, 1);
  // every call counts against the game's limit, cut ones too
  assert.equal(s.meta.calls, 1);
  const m = heldModel();
  const s2 = new Session({ send: () => {}, ports: o.ports({ fetch: m.fetch }) });
  await s2.receive(hello({ game: 'c'.repeat(16) }));
  await s2.receive(turn(1, { why: 'minute' }));
  while (!m.calls.length) await tick();
  await s2.receive(turn(2, { why: 'typed', typed: 'go' }));
  await s2.idle();
  assert.equal(s2.meta.calls, 2, 'the cut call and the urgent one');
  assert.equal(s2.meta.turns, 1, 'one turn answered');
});

test('review 5: a stream ending without its last event is incomplete: an error, the estimate charged, nothing kept', async () => {
  const cut = oev({ type: 'response.output_text.delta', delta: '{"say":"half' });
  const api = fakeApi([cut]);
  const o = objects(OPENAI);
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const out = [], s = new Session({ send: (m) => out.push(plain(m)), ports: o.ports({ fetch: api.fetch }) });
  await s.receive(hello());
  await s.receive(turn(1));
  await s.idle();
  assert.deepEqual(out.filter(m => m.t === 'error'), [{ t: 'error', code: 'model', message: 'The model stopped early.' }]);
  assert.equal(s.history.length, 0);
  assert.ok((await call(o.budget, 'status')).usd > 0, 'charged the estimate, never nothing');
  // Anthropic's: no message_stop
  const a = reply(['{"say":"x"}']).replace(/event: message_stop[^\n]*\ndata: [^\n]*\n\n$/, '');
  const brain = modelBrain({ apiKey: 'k', model: 'claude-sonnet-5-5', effort: 'low', system: 'S', fetch: fakeApi([a]).fetch });
  await assert.rejects(async () => { for await (const x of brain.turn({ messages: [{ role: 'user', content: 'x' }] })) void x; },
    (e) => e.message === 'the model stopped early' && e.usage.output >= 2000);
});

test('review 6: a socket\'s sign-in is checked before every turn: signed out, expired or new terms, the turn is refused and the socket closed', async () => {
  for (const change of ['signout', 'expired', 'terms', 'deleted']) {
    const o = objects();
    await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
    const auth = { g: (await call(o.player, 'get')).gen, e: Date.now() / 1000 + 3600 };
    let turns = 0;
    const brain = { ...mockBrain, async *turn(x) { turns++; yield* mockBrain.turn(x); } };
    const out = [], closed = [];
    const s = new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: { ...o.ports({ auth: () => auth }), brain } });
    await s.receive(hello());
    await s.receive(turn(1));
    await s.idle();
    assert.equal(turns, 1);
    if (change === 'signout') await call(o.player, 'signout');
    if (change === 'expired') auth.e = Date.now() / 1000 - 1;
    if (change === 'terms') o.env.COMMANDER_TERMS_VERSION = 'next';
    if (change === 'deleted') await call(o.player, 'remove');
    // (the settings are read when the ports are made: new terms reach a new session's ports)
    const s2 = change === 'terms' ? new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: { ...o.ports({ auth: () => auth }), brain }, state: { meta: s.meta, history: [] } }) : s;
    await s2.receive(turn(2));
    await s2.idle();
    assert.equal(turns, 1, `${change}: no turn ran`);
    // (new terms have their own code, so the client asks for them again: `terms`, 4008)
    const code = change === 'terms' ? 'terms' : 'auth';
    assert.equal(out.at(-1).t === 'done' ? out.at(-2).code : out.at(-1).code, code, change);
    assert.deepEqual(closed, [change === 'terms' ? 4008 : 4001], change);
  }
});

test('review 8: a whole frame is checked before it changes anything; waiting turns, repeated and unsent reports are bounded', async () => {
  const brain = heldBrain(), { s, out } = session(brain);
  await s.receive(hello());
  await s.receive(turn(1));
  await tick();
  for (let n = 2; n < 2 + LIMITS.waitingTurns; n++) await s.receive(turn(n));
  out.length = 0;
  await s.receive(turn(100));
  assert.deepEqual(out.map(m => m.code), ['proto'], `at most ${LIMITS.waitingTurns} turns wait`);
  brain.release(); await tick(); brain.release();
  await s.idle();
  const before = JSON.stringify(s.meta.results);
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1 }, ok: false, reason: 'x' }, { ok: 'nope' }] }));
  assert.equal(JSON.stringify(s.meta.results), before, 'a bad frame changed nothing');
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1 }, ok: false, reason: 'no gold' }] }));
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1 }, ok: false, reason: 'again' }] }));
  await s.receive(JSON.stringify({ t: 'results', n: 9999, results: [{ line: { id: 1 }, ok: false, reason: 'never sent' }] }));
  assert.deepEqual(s.meta.results.slice(-1), [{ label: '#1', refused: 'no gold' }], 'one report a turn, only for turns sent');
  assert.equal(s.meta.results.length, 1);
});

test('review 9 and 11: the scrubber stays cheap on long words; phones side by side and long runs go; edit labels from a list', async () => {
  const { scrub } = await import('../site/commander/scrub.js');
  // (800 KB of worst cases: the old patterns took seconds on a fraction of it, these take tens of milliseconds; the
  // bound leaves room for a busy machine)
  const long = 'a'.repeat(400000), t0 = Date.now();
  scrub(long + '@x ' + long.replace(/a/g, 'b.') + '@x at x dot');
  assert.ok(Date.now() - t0 < 1500, `scrubbed in ${Date.now() - t0} ms`);
  assert.equal(scrub('call 617 555 0142 617 555 0143 now'), 'call [phone] now');
  assert.equal(scrub('id 1234567890123456789'), 'id [phone]');
  const brain = heldBrain(), { s } = session(brain);
  await s.receive(hello({ build: 'Ada Lovelace +1 617 555 0142', level: '+1 617 555 0142', map: 6175550142 }));
  assert.deepEqual(s.meta.setup, { game: GAME, people: 'kingdom', them: null, level: null, map: null, size: 128 }, 'no client label kept; the level and map only as the game\'s numbers');
  await s.receive(turn(1));
  await tick(); brain.release(); await s.idle();
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { op: 'ada@example.com', id: 2 }, ok: false, reason: 'r' }] }));
  assert.deepEqual(s.meta.results.at(-1), { label: 'edit #2', refused: 'r' }, 'an op not on the list: "edit"');
});

test('review 10: at a game\'s end the game object keeps nothing, the player\'s key never stored beside the game', async () => {
  const o = objects();
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const env = { ...o.env, COMMANDER_PLAYER: { idFromName: k => k, get: () => o.player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => o.budget } };
  const storage = memoryStorage(), state = { storage, getWebSockets: () => [] };
  const att = { key: 'e'.repeat(64), g: (await call(o.player, 'get')).gen, e: Date.now() / 1000 + 3600 };
  const ws = { send() {}, close() {}, deserializeAttachment: () => att };
  const game = new CommanderGame(state, env);
  await game.webSocketMessage(ws, hello());
  await game.webSocketMessage(ws, turn(1));
  assert.ok(storage.data.has('meta'));
  assert.ok(!JSON.stringify([...storage.data.entries()]).includes(att.key), 'the key not in storage while the game runs');
  await game.webSocketMessage(ws, JSON.stringify({ t: 'end', result: 'left', at: '3:00' }));
  assert.equal(storage.data.size, 0);
  assert.equal(await storage.getAlarm(), null);
});

test('review 3: deleting keeps the day\'s game count to the end of the UTC day, then it goes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16, 10) });
  const o = objects({ COMMANDER_DAILY_GAMES: '1' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const p = o.ports();
  assert.equal((await p.hello({})).ok, true);
  await call(o.player, 'remove');
  assert.deepEqual([...o.player.storage.data.keys()], ['quota'], 'only the day\'s count');
  assert.doesNotMatch(JSON.stringify([...o.player.storage.data.values()]), /a@example\.com|"A"|"1"/);
  assert.equal(await o.player.storage.getAlarm(), Date.UTC(2026, 11, 17), 'gone at the end of the UTC day');
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  assert.deepEqual(await p.hello({}), { ok: false, code: 'limit', today: { games: 1, limit: 1 } }, 'a new sign-up the same day continues the count');
  await call(o.player, 'remove');
  t.mock.timers.tick(14 * 3600 * 1000);
  await o.player.alarm();
  assert.equal(o.player.storage.data.size, 0, 'the next day: nothing');
});

test('review 14: the dev server refuses a fake sign-in with paid calls, however it is started', async () => {
  const { startCommanderServer } = await import('../tools/commander-server.mjs');
  assert.throws(() => startCommanderServer({ port: 0, fakeGoogle: true, env: { COMMANDER_CALLS: 'on', OPENAI_API_KEY: 'sk', COMMANDER_MONTHLY_USD: '5' } }), /do not go together/);
});

// The security recheck (Codex, at 91001ce2), each kept fixed. (Items about state saved before a fix do not apply: the
// commander never ran in production, so no such state exists.)

test('recheck 1 and 2: the owner rule holds on every turn (a switch from all to owner reaches a live game); the owner pinned by sub', async () => {
  const { isOwner } = await import('../site/commander/owner.js');
  assert.equal(await isOwner('sub:1234567', { sub: '1234567', email: 'x@example.com' }), true);
  assert.equal(await isOwner(' sub:1234567 ', { sub: '7654321', email: 'x@example.com' }), false);
  assert.equal(await isOwner('sub:1234567', { email: 'x@example.com' }), false, 'a sub rule never matches by email');
  assert.equal(await isOwner('sub:', { sub: '' }), false);
  const o = objects({ COMMANDER_ALLOW: 'all', COMMANDER_OWNER: 'sub:owner-sub' });
  await call(o.player, 'signin', { sub: 'someone', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  let turns = 0;
  const brain = { ...mockBrain, async *turn(x) { turns++; yield* mockBrain.turn(x); } };
  const out = [], closed = [], s = new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: { ...o.ports(), brain } });
  await s.receive(hello());
  await s.receive(turn(1));
  await s.idle();
  assert.equal(turns, 1);
  o.env.COMMANDER_ALLOW = 'owner'; // (a new deploy's vars: the next ports read them)
  const s2 = new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: { ...o.ports(), brain }, state: { meta: s.meta, history: [] } });
  await s2.receive(turn(2));
  await s2.idle();
  assert.equal(turns, 1, 'no turn for a non-owner once the mode is owner');
  assert.ok(out.some(m => m.code === 'notopen'));
  assert.deepEqual(closed, [4007]);
  // the owner by sub plays on
  const own = objects({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: 'sub:owner-sub' });
  await call(own.player, 'signin', { sub: 'owner-sub', name: 'O', email: 'o@example.com', terms: TERMS_VERSION, updates: false });
  const o2 = [], s3 = new Session({ send: (m) => o2.push(m), ports: own.ports() });
  await s3.receive(hello());
  assert.equal(o2[0].t, 'ready');
});

test('recheck 8: an expired or revoked socket can send nothing more: no results, no end', async () => {
  const o = objects();
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const auth = { g: (await call(o.player, 'get')).gen, e: Date.now() / 1000 + 3600 };
  const out = [], closed = [], s = new Session({ send: (m) => out.push(plain(m)), close: (c) => closed.push(c), ports: o.ports({ auth: () => auth }) });
  await s.receive(hello());
  await s.receive(turn(1));
  await s.idle();
  auth.e = Date.now() / 1000 - 1;
  out.length = 0;
  await s.receive(JSON.stringify({ t: 'results', n: 1, results: [{ line: { id: 1 }, ok: false, reason: 'x' }] }));
  assert.deepEqual(out.map(m => m.code), ['auth']);
  assert.deepEqual(closed, [4001]);
  assert.equal(s.meta.results.length, 0, 'the report changed nothing');
});

test('recheck 6 and 7: a reservation covers any one call (2.5 characters a token, the whole reply); a last event without usage charges the estimate', async () => {
  const { reservation } = await import('../site/commander/ports.js');
  const s = settings({});
  assert.equal(reservation(s, 25000), costUsd('gpt-6.1-terra', { input: Math.ceil((25000 + SYSTEM.length) / 2.5), cacheRead: 0, cacheWrite: 0, output: 16000 }));
  const noUsage = oev({ type: 'response.output_text.delta', delta: '{"say":"x"}\n' }) + oev({ type: 'response.completed', response: { model: 'gpt-6.1-terra', status: 'completed' } });
  const brain = openaiBrain({ apiKey: 'k', model: 'gpt-6.1-terra', effort: 'none', system: 'S', fetch: fakeApi([noUsage]).fetch });
  let done;
  for await (const x of brain.turn({ messages: [{ role: 'user', content: 'x'.repeat(4000) }] })) if (x.done) done = x.done;
  assert.ok(done.usage.input >= 1000 && done.usage.output >= 2000, 'the estimate, not zero');
  assert.ok(done.usd > 0);
  const failedNoUsage = oev({ type: 'response.failed', response: { error: { code: 'server_error' } } });
  const b2 = openaiBrain({ apiKey: 'k', model: 'gpt-6.1-terra', effort: 'none', system: 'S', fetch: fakeApi([failedNoUsage]).fetch });
  await assert.rejects(async () => { for await (const x of b2.turn({ messages: [{ role: 'user', content: 'x' }] })) void x; }, (e) => e.usage.output >= 2000);
});

test('recheck 3: the day\'s count and the used nonces expire each at its own time; midnight never clears a live nonce', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16, 23, 55) });
  const o = objects({ COMMANDER_DAILY_GAMES: '3' });
  await call(o.player, 'signin', { sub: '1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  await o.ports().hello({});
  const exp = Math.floor(Date.now() / 1000) + 600; // (ten minutes: past midnight)
  assert.equal(await call(o.player, 'useNonce', { id: 'n1', exp }), true);
  await call(o.player, 'remove');
  assert.equal(await o.player.storage.getAlarm(), Date.UTC(2026, 11, 17), 'midnight first');
  t.mock.timers.tick(5 * 60 * 1000 + 1000);
  await o.player.alarm();
  assert.deepEqual([...o.player.storage.data.keys()], ['nonces'], 'the day\'s count gone, the nonce kept');
  assert.equal(await call(o.player, 'useNonce', { id: 'n1', exp }), false, 'still used');
  assert.equal(await o.player.storage.getAlarm(), exp * 1000 + 1000, 'next: the nonce\'s own expiry');
  t.mock.timers.tick(6 * 60 * 1000);
  await o.player.alarm();
  assert.equal(o.player.storage.data.size, 0);
});

test('a reconnect: lines and dones numbered, the turn the relay last took told, what came after `seen` sent again in order; a ping answered', async () => {
  const brain = { mock: true, async *turn() { yield { line: { say: 'reach me at ada@example.com' } }; yield { line: { id: 3, train: 'Guard' } }; yield { done: { content: null, usage: null, usd: 0 } }; } };
  const out = [], saved = [];
  const s = new Session({ send: (m) => out.push(m), ports: { brain, hello: async () => ({ ok: true, today: { games: 1, limit: 5 } }), reserve: async () => ({ ok: true }), settle: async () => {},
    save: async (m) => saved.push(JSON.stringify(m)) } });
  await s.receive(hello()); await s.idle();
  assert.equal(out.shift().turn, 0);
  await s.receive(turn(1, { why: 'start' })); await s.idle();
  const frames = out.splice(0);
  assert.deepEqual(frames.map(f => [f.t, f.s]), [['line', 1], ['line', 2], ['done', 3]]);
  assert.equal(frames[0].line.say, 'reach me at ada@example.com', 'sent to the player as said');
  assert.ok(saved.length && !saved.join('').includes('ada@example.com'), 'the copy kept is scrubbed');
  // the client had frame 1 only: the rest again, in order, after `ready` (which says turn 1 was taken)
  await s.receive(hello({ seen: 1 })); await s.idle();
  const again = out.splice(0);
  assert.deepEqual(again[0], { t: 'ready', mock: true, today: { games: 1, limit: 5 }, turn: 1, seq: 3, resumed: true });
  assert.deepEqual(again.slice(1).map(f => [f.t, f.s]), [['line', 2], ['done', 3]]);
  // a turn number already taken is answered done, numbered, never run again
  await s.receive(turn(1, { why: 'start' })); await s.idle();
  assert.deepEqual(out.splice(0).map(f => [f.t, f.n, f.s]), [['done', 1, 4]]);
  await s.receive(JSON.stringify({ t: 'ping' })); await s.idle();
  assert.deepEqual(out.splice(0), [{ t: 'pong' }]);
  assert.ok((s.meta.outbox ?? []).length <= LIMITS.outbox);
});
