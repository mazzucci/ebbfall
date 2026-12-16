// A commander game that is left, goes silent or runs out of time stops costing money (site/commander/do.js): a page
// leaving (its beacon, or its socket closed "leaving") stops the model calls at once and keeps the game COMMANDER_BYE_
// GRACE_S for a hello to resume it, uncounted, then ends it; a silence past COMMANDER_SILENT_S abandons it (calls stopped,
// the socket closed 4100, resumable); COMMANDER_GAME_MAX_MIN ends the commander's driving (`maxtime`, final); a page
// reloaded carries its game on uncounted (`prev`); each refusal has its own code; config tells the client the numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../site/worker.js';
import { CommanderGame } from '../site/commander/do.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage, call } from '../site/commander/rpc.js';
import { playerKey, sign } from '../site/commander/token.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { CLOSE } from '../site/commander/session.js';
import { HEADER } from './fixtures/commander-header.js';

const ORIGIN = 'https://ebbfall.com', GAME = '0123456789abcdef', OTHER = 'fedcba9876543210';
const hello = (o = {}) => JSON.stringify({ t: 'hello', proto: 1, build: 'b', game: GAME, people: 'kingdom', level: 1, map: 8, size: 128, ...o });
const turn = (n, o = {}) => JSON.stringify({ t: 'turn', n, at: '0:00', lines: [], header: HEADER, why: 'start', ...o });
const oev = (d) => `data: ${JSON.stringify(d)}\n\n`;

/** A game object on a signed-in player; `calls`: the OpenAI brain on a fake API that answers when `release()` says
 *  (counting its requests), else the mock. */
async function setup(t, { calls = false, envOver = {} } = {}) {
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {});
  const api = { requests: 0, aborted: 0, pending: [], bodies: [] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('openai')) throw new Error('no network here');
    api.requests++;
    api.bodies.push(String(init?.body ?? ''));
    if (api.failNext) { api.failNext = false; return new Response('{}', { status: 500 }); }
    if (api.split) {
      // (one line out at once, the rest when released: a call caught mid-stream)
      api.split = false;
      const line = api.lineText ?? '{"id":7,"train":"Knight","n":5}', rest = '{"say":"Five knights coming."}', enc = new TextEncoder();
      let release;
      api.pending.push(() => release());
      return new Response(new ReadableStream({
        async start(c) {
          c.enqueue(enc.encode(oev({ type: 'response.created', response: { model: 'm' } }) + oev({ type: 'response.output_text.delta', delta: line + '\n' })));
          await new Promise(r => { release = r; });
          if (api.thenFail) { api.thenFail = false; c.error(new Error('the stream broke')); return; }
          c.enqueue(enc.encode(oev({ type: 'response.output_text.delta', delta: rest }) + oev({ type: 'response.output_text.done', text: line + '\n' + rest })
            + 'data: [DONE]\n\n' + oev({ type: 'response.completed', response: { model: 'm', status: 'completed', usage: { input_tokens: 100, output_tokens: 10 } } })));
          c.close();
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    }
    await new Promise((resolve, reject) => {
      api.pending.push(resolve);
      init?.signal?.addEventListener('abort', () => { api.aborted++; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    });
    const text = '{"say":"On it."}';
    return new Response(oev({ type: 'response.created', response: { model: 'm' } }) + oev({ type: 'response.output_text.delta', delta: text })
      + oev({ type: 'response.output_text.done', text }) + 'data: [DONE]\n\n'
      + oev({ type: 'response.completed', response: { model: 'm', status: 'completed', usage: { input_tokens: 100, output_tokens: 10 } } }),
    { headers: { 'content-type': 'text/event-stream' } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  api.release = () => { for (const r of api.pending.splice(0)) r(); };
  const env = { COMMANDER_SECRET: 'secret', COMMANDER_ALLOW: 'all', COMMANDER_DAILY_GAMES: '5',
    ...(calls ? { COMMANDER_CALLS: 'on', COMMANDER_MONTHLY_USD: '5', OPENAI_API_KEY: 'sk-test' } : {}), ...envOver };
  const key = await playerKey('secret', 'sub-1');
  const player = new CommanderPlayer({ storage: memoryStorage() });
  await call(player, 'signin', { sub: 'sub-1', name: 'A', email: 'a@example.com', terms: TERMS_VERSION, updates: false });
  const att = { key, g: (await call(player, 'get')).gen, e: Math.floor(Date.now() / 1000) + 3600 };
  const budget = new CommanderBudget({ storage: memoryStorage() }, env);
  const games = new Map();
  Object.assign(env, {
    COMMANDER_PLAYER: { idFromName: k => k, get: () => player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => budget },
    COMMANDER_GAME: { idFromName: k => k, get: () => games.get('g') },
  });
  const ws = { sent: [], closes: [], send(m) { ws.sent.push(JSON.parse(m)); }, close(code, reason) { ws.closes.push([code, reason]); }, deserializeAttachment: () => att };
  const state = { storage: memoryStorage(), getWebSockets: () => [ws] };
  let clock = 0;
  const make = () => { const g = new CommanderGame(state, env); g.now = () => Date.now() + clock; games.set('g', g); return g; };
  const today = async () => (await call(player, 'get')).today?.games ?? 0;
  return { env, api, key, att, ws, state, make, today, player, later: (ms) => { clock += ms; }, storage: state.storage };
}
const errors = (ws) => ws.sent.filter(m => m.t === 'error').map(m => m.code);

test('config tells the client the game\'s numbers (wrangler vars, these defaults)', async () => {
  const env = { COMMANDER_SECRET: 's' };
  const c = await (await worker.fetch(new Request(`${ORIGIN}/api/commander/config`), env)).json();
  assert.deepEqual([c.pingS, c.silentS, c.hiddenS, c.idleS, c.idleGraceS, c.gameMaxMin, c.byeGraceS], [20, 60, 120, 600, 60, 60, 30]);
  const set = await (await worker.fetch(new Request(`${ORIGIN}/api/commander/config`), { ...env, COMMANDER_SILENT_S: '90', COMMANDER_GAME_MAX_MIN: '45' })).json();
  assert.deepEqual([set.silentS, set.gameMaxMin], [90, 45]);
  const toml = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  for (const [k, v] of [['PING_S', 20], ['SILENT_S', 60], ['HIDDEN_S', 120], ['IDLE_S', 600], ['IDLE_GRACE_S', 60], ['GAME_MAX_MIN', 60], ['BYE_GRACE_S', 30]]) {
    assert.match(toml, new RegExp(`^COMMANDER_${k} = "${v}"$`, 'm'), k);
  }
  assert.deepEqual(CLOSE, { auth: 1, limit: 2, cap: 3, off: 4, busy: 5, proto: 6, notopen: 7, terms: 8, maxtime: 9, abandoned: 100 });
});

test('a silence past the limit: the call under way stopped, no more model calls, the socket closed 4100; a hello resumes it, uncounted', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  assert.equal(await x.today(), 1);
  const running = g.webSocketMessage(x.ws, turn(1));
  while (!x.api.requests) await new Promise(r => setTimeout(r, 5)); // (the model asked: a call in flight)
  assert.ok(await x.storage.getAlarm(), 'the game\'s check is set');
  x.later(61000);
  await g.alarm(); // (the instance holding the call: a call under way keeps the object awake)
  await running.catch(() => {});
  assert.equal(x.api.aborted, 1, 'the call under way stopped');
  assert.ok(errors(x.ws).includes('abandoned'));
  assert.deepEqual(x.ws.closes.at(-1), [4100, 'abandoned']);
  const asked = x.api.requests;
  await g.alarm(); x.later(120000); await g.alarm();
  assert.equal(x.api.requests, asked, 'no model call after');
  // the player comes back: the same game, resumed, not counted again
  const h = x.make();
  await h.webSocketMessage(x.ws, hello({ seen: 0 }));
  assert.equal(x.ws.sent.at(-1).t === 'ready' || x.ws.sent.some(m => m.t === 'ready'), true);
  assert.equal(await x.today(), 1, 'resumed, uncounted');
  assert.equal(await x.storage.get('abandoned'), undefined);
});

test('a ping the runtime answered counts as life: no abandon while the client pings', async t => {
  const x = await setup(t);
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  x.later(61000);
  x.state.getWebSocketAutoResponseTimestamp = () => new Date(Date.now() + 61000 - 5000);
  await x.make().alarm();
  assert.ok(!errors(x.ws).includes('abandoned'));
  x.state.getWebSocketAutoResponseTimestamp = () => null;
  await x.make().alarm();
  assert.ok(errors(x.ws).includes('abandoned'));
});

test('the commander\'s time up: maxtime told and closed 4009, no more calls, a resume refused the same way', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  const first = g.webSocketMessage(x.ws, turn(1));
  while (!x.api.requests) await new Promise(r => setTimeout(r, 5));
  x.later(60 * 60000 + 1000);
  await g.alarm();
  await first.catch(() => {});
  assert.ok(errors(x.ws).includes('maxtime'));
  assert.deepEqual(x.ws.closes.at(-1), [4009, 'maxtime']);
  assert.equal(x.api.aborted, 1);
  const n = x.ws.sent.length;
  await x.make().webSocketMessage(x.ws, hello());
  assert.deepEqual(x.ws.sent.slice(n).map(m => m.code), ['maxtime'], 'a resume refused');
  assert.equal(x.api.requests, 1);
});

test('a page leaving: calls stopped at once; a hello within the grace resumes, uncounted; a reload carries the game on (prev), uncounted', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  const first = g.webSocketMessage(x.ws, turn(1));
  while (!x.api.requests) await new Promise(r => setTimeout(r, 5));
  await g.fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game: GAME }) }));
  await first.catch(() => {});
  assert.equal(x.api.aborted, 1, 'the call under way stopped at once');
  assert.ok(await x.storage.get('byeUntil'));
  x.later(20000);
  await x.make().alarm();
  assert.ok(await x.storage.get('meta'), 'kept within the grace');
  const h = x.make();
  await h.webSocketMessage(x.ws, hello());
  assert.equal(await x.today(), 1, 'the same game resumed, uncounted');
  assert.equal(await x.storage.get('byeUntil'), undefined);
  // a reload: a new game id, the old one as `prev`: a new conversation, not counted; its time the old game's
  const started = (await x.storage.get('meta')).started;
  await h.webSocketMessage(x.ws, hello({ game: OTHER, prev: GAME }));
  assert.equal(await x.today(), 1, 'carried on, uncounted');
  assert.equal((await x.storage.get('meta')).setup.game, OTHER);
  assert.equal((await x.storage.get('meta')).started, started, 'the commander\'s time runs on');
  // a `prev` naming no game held counts as ever
  await h.webSocketMessage(x.ws, hello({ game: 'aaaaaaaaaaaaaaaa', prev: 'bbbbbbbbbbbbbbbb' }));
  assert.equal(await x.today(), 2);
});

test('a page left and not back: the game ends after the grace, with no model call after the bye; a close "leaving" is a bye too', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  const first = g.webSocketMessage(x.ws, turn(1));
  while (!x.api.requests) await new Promise(r => setTimeout(r, 5));
  await g.webSocketClose(x.ws, 1000, 'leaving');
  x.state.getWebSockets = () => []; // (a closed socket: the runtime lists it no more)
  await first.catch(() => {});
  assert.equal(x.api.aborted, 1);
  x.later(31000);
  await x.make().alarm();
  assert.equal(await x.storage.get('meta'), undefined, 'the game ended');
  assert.equal(x.api.requests, 1, 'no model call after the bye');
  // a hello now is a new game, counted
  x.state.getWebSockets = () => [x.ws];
  await x.make().webSocketMessage(x.ws, hello());
  assert.equal(await x.today(), 2);
});

test('the bye route: the cookie\'s player only, this site only, a 16-hex game at most 64 bytes; always 204', async t => {
  const x = await setup(t);
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  const cookie = 'ebc=' + await sign('secret', x.key, x.att.g);
  const bye = (body, { c = cookie, origin = ORIGIN } = {}) => worker.fetch(new Request(`${ORIGIN}/api/commander/bye`, {
    method: 'POST', body, headers: { Origin: origin, 'Content-Type': 'text/plain', ...(c ? { Cookie: c } : {}) } }), x.env);
  assert.equal((await bye(JSON.stringify({ game: GAME }), { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await bye(JSON.stringify({ game: GAME }), { c: null })).status, 204);
  assert.equal(await x.storage.get('byeUntil'), undefined, 'no cookie: nothing');
  assert.equal((await bye(JSON.stringify({ game: OTHER }))).status, 204);
  assert.equal(await x.storage.get('byeUntil'), undefined, 'not the live game: nothing');
  assert.equal((await bye('x'.repeat(65))).status, 204);
  assert.equal((await bye(JSON.stringify({ game: GAME }))).status, 204);
  assert.ok(await x.storage.get('byeUntil'), 'the live game leaving');
});

test('each refusal its own code: new terms are `terms` (4008), at the socket and on a frame', async t => {
  const x = await setup(t);
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  x.env.COMMANDER_TERMS_VERSION = 'next';
  await x.make().webSocketMessage(x.ws, turn(1));
  assert.deepEqual([errors(x.ws).at(-1), ...x.ws.closes.at(-1)], ['terms', 4008, 'terms']);
  const cookie = 'ebc=' + await sign('secret', x.key, x.att.g);
  const res = await worker.fetch(new Request(`${ORIGIN}/api/commander/ws`, { headers: { Upgrade: 'websocket', Origin: ORIGIN, Cookie: cookie } }), x.env);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'terms');
});

test('orders in a halted turn are never lost: the turn taken back, sent again at the resume, each order landing once', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  // turn 1's order fails at the model: carried to the next turn
  x.api.failNext = true;
  await g.webSocketMessage(x.ws, turn(1, { why: 'typed', typed: 'scout the north' }));
  // turn 2's order is under way when the page leaves; turn 3 waits behind it
  const second = g.webSocketMessage(x.ws, turn(2, { why: 'typed', typed: 'train five knights' }));
  while (x.api.requests < 2) await new Promise(r => setTimeout(r, 5));
  // (each frame's handler waits for the session to go idle: not awaited while a call is held)
  const third = g.webSocketMessage(x.ws, turn(3, { why: 'typed', typed: 'hold the ridge' }));
  await new Promise(r => setTimeout(r, 20));
  await g.fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game: GAME }) }));
  await Promise.all([second.catch(() => {}), third.catch(() => {})]);
  assert.ok(!x.ws.sent.some(m => m.t === 'done' && (m.n === 2 || m.n === 3)), 'no done for the halted turns');
  // back within the grace: told the last turn taken, the client sends again what is above it
  x.ws.sent.length = 0;
  const h = g; // (back within seconds: the same instance, its game in memory)
  await h.webSocketMessage(x.ws, hello({ seen: 0 }));
  const ready = x.ws.sent.find(m => m.t === 'ready');
  assert.equal(ready.turn, 1, 'turns 2 and 3 taken back');
  let settled = false;
  const both = Promise.all([h.webSocketMessage(x.ws, turn(2, { why: 'typed', typed: 'train five knights' })),
    h.webSocketMessage(x.ws, turn(3, { why: 'typed', typed: 'hold the ridge' }))]).finally(() => { settled = true; });
  while (!settled) { x.api.release(); await new Promise(r => setTimeout(r, 5)); }
  await both;
  // (each request's own new turn: its last input; the history repeats earlier turns as it should)
  const asked = x.api.bodies.slice(2).map(b => JSON.stringify(JSON.parse(b).input.at(-1))).join('\n');
  for (const order of ['scout the north', 'train five knights', 'hold the ridge']) {
    assert.equal(asked.split(order).length - 1, 1, `${order}: once`);
  }
  assert.ok(x.ws.sent.some(m => m.t === 'done' && m.n === 3), 'answered now');
});

test('out of time with no socket: the live game marked too; a grace that ends while a socket is open again keeps the game; a gap told', async t => {
  const x = await setup(t);
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  x.state.getWebSockets = () => [];
  x.later(61 * 60000);
  await g.alarm();
  assert.equal(g.session.meta.maxed, true, 'in memory');
  assert.equal((await x.storage.get('meta')).maxed, true, 'and stored');
  // the grace's end re-checked: a socket open again keeps the game
  const y = await setup(t);
  const h = y.make();
  await h.webSocketMessage(y.ws, hello());
  await h.fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game: GAME }) }));
  y.ws.readyState = 1;
  y.later(31000);
  await y.make().alarm();
  assert.ok(await y.storage.get('meta'), 'a socket open: not ended');
  // a resume past what the outbox keeps: the numbers missed told
  const z = await setup(t);
  const k = z.make();
  await k.webSocketMessage(z.ws, hello());
  const meta = await z.storage.get('meta');
  await z.storage.put('meta', { ...meta, seq: 100, outbox: [{ t: 'done', n: 9, s: 99 }, { t: 'done', n: 10, s: 100 }] });
  z.ws.sent.length = 0;
  await z.make().webSocketMessage(z.ws, hello({ seen: 40 }));
  assert.deepEqual(z.ws.sent.filter(m => m.t !== 'ready').map(m => m.t === 'gap' ? `gap ${m.from}-${m.to}` : `s${m.s}`), ['gap 41-98', 's99', 's100']);
  z.ws.sent.length = 0;
  await z.make().webSocketMessage(z.ws, hello({ seen: 98 }));
  assert.ok(!z.ws.sent.some(m => m.t === 'gap'), 'nothing missed: no gap');
});

test('a turn halted once its lines started going out runs to its end: answered once, never asked again, its reply in the history', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  x.api.split = true;
  const first = g.webSocketMessage(x.ws, turn(1, { why: 'typed', typed: 'train five knights' }));
  while (!x.ws.sent.some(m => m.t === 'line')) await new Promise(r => setTimeout(r, 5));
  // the page leaves with the line out
  await g.fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game: GAME }) }));
  assert.equal(x.api.aborted, 0, 'not cut');
  x.api.release();
  await first;
  assert.ok(x.ws.sent.some(m => m.t === 'done' && m.n === 1), 'answered');
  // back: turn 1 is not taken back, so nothing asks the model again
  x.ws.sent.length = 0;
  await g.webSocketMessage(x.ws, hello({ seen: 0 }));
  assert.equal(x.ws.sent.find(m => m.t === 'ready').turn, 1);
  await g.webSocketMessage(x.ws, turn(1, { why: 'typed', typed: 'train five knights' })); // (a client resending anyway: its done again, nothing more)
  assert.equal(x.api.requests, 1, 'the model asked once');
  const lines = x.ws.sent.filter(m => m.t === 'line').map(m => JSON.stringify(m.line));
  assert.equal(lines.filter(l => l.includes('"train":"Knight"')).length, 1, 'the line replayed once from the outbox, for the client that missed it');
  const history = [...(await x.storage.list({ prefix: 'h:' })).values()];
  assert.ok(JSON.stringify(history).includes('Knight'), 'its reply in the history: the model knows what it ordered');
});

test('a call that fails after its lines went out: the turn stands as answered that far, its reply in the history, its orders not given twice', async t => {
  const x = await setup(t, { calls: true });
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  x.api.split = true; x.api.thenFail = true;
  x.api.lineText = '{"id":7,"train":"Knight","n":5,"say":"for ada@example.com"}';
  const first = g.webSocketMessage(x.ws, turn(1, { why: 'typed', typed: 'train five knights' }));
  while (!x.ws.sent.some(m => m.t === 'line')) await new Promise(r => setTimeout(r, 5));
  x.api.release();
  await first;
  assert.ok(x.ws.sent.some(m => m.t === 'error' && m.code === 'model'), 'told');
  assert.ok(x.ws.sent.some(m => m.t === 'done' && m.n === 1), 'answered that far');
  // the next turn: the order not given again; the model reads what it ordered
  let settled = false;
  const next = g.webSocketMessage(x.ws, turn(2, { why: 'minute' })).finally(() => { settled = true; });
  while (!settled) { x.api.release(); await new Promise(r => setTimeout(r, 5)); }
  await next;
  const body = JSON.parse(x.api.bodies[1]);
  assert.ok(!JSON.stringify(body.input.at(-1)).includes('train five knights'), 'the order not carried into the next turn');
  assert.ok(JSON.stringify(body.input).includes('\\"train\\":\\"Knight\\"'), 'its partial reply in the history the model reads');
  const kept = JSON.stringify([...(await x.storage.list({ prefix: 'h:' })).values()]);
  assert.ok(kept.includes('Knight') && !kept.includes('ada@example.com'), 'kept scrubbed');
  // a call that fails before any line: its order carried, as ever
  const y = await setup(t, { calls: true });
  const h = y.make();
  await h.webSocketMessage(y.ws, hello());
  y.api.failNext = true;
  await h.webSocketMessage(y.ws, turn(1, { why: 'typed', typed: 'scout the north' }));
  let done2 = false;
  const n2 = h.webSocketMessage(y.ws, turn(2, { why: 'minute' })).finally(() => { done2 = true; });
  while (!done2) { y.api.release(); await new Promise(r => setTimeout(r, 5)); }
  await n2;
  assert.ok(JSON.stringify(JSON.parse(y.api.bodies[1]).input.at(-1)).includes('scout the north'), 'carried');
});
