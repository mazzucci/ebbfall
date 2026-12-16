// The commander's diagnostic lines (site/commander/log.js) from the game object (do.js) and the session: a new
// instance, every socket close (its code, reason, side, the game's age and turns), a socket error, each exception in a
// handler or the session; and the close traced as a row under the game's span. None ever carries the player's words,
// a name, an email, a Google id, an address or a key: the player at most as the key's first 8 hex digits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommanderGame } from '../site/commander/do.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage, call } from '../site/commander/rpc.js';
import { playerKey } from '../site/commander/token.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { clean, who, logLine } from '../site/commander/log.js';
import { HEADER } from './fixtures/commander-header.js';

const GAME = '0123456789abcdef';
const hello = () => JSON.stringify({ t: 'hello', proto: 1, build: 'b', game: GAME, people: 'kingdom', level: 1, map: 8, size: 128 });
const turn = (n, o = {}) => JSON.stringify({ t: 'turn', n, at: '0:00', lines: [], header: HEADER, why: 'start', ...o });

async function setup(t, envOver = {}) {
  const logged = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, m, (...a) => logged.push(a.join(' ')));
  const rows = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/project')) return Response.json({ id: 'proj' });
    if (String(url).includes('/insert')) { rows.push(...JSON.parse(init.body).events); return Response.json({}); }
    throw new Error('no network here');
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { COMMANDER_SECRET: 'secret', COMMANDER_ALLOW: 'all', COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt-key-secret', BRAINTRUST_PROJECT: 'p', ...envOver };
  const key = await playerKey('secret', 'sub-1');
  const player = new CommanderPlayer({ storage: memoryStorage() });
  await call(player, 'signin', { sub: 'sub-1', name: 'Ada', email: 'ada@example.com', terms: TERMS_VERSION, updates: false });
  const att = { key, g: (await call(player, 'get')).gen, e: Math.floor(Date.now() / 1000) + 3600 };
  const budget = new CommanderBudget({ storage: memoryStorage() }, env);
  Object.assign(env, { COMMANDER_PLAYER: { idFromName: k => k, get: () => player }, COMMANDER_BUDGET: { idFromName: k => k, get: () => budget } });
  const ws = { send() {}, close(code, reason) { ws.closedWith = [code, reason]; }, deserializeAttachment: () => att };
  const state = { storage: memoryStorage(), getWebSockets: () => [ws] };
  return { logged, rows, env, key, ws, state, make: () => new CommanderGame(state, env) };
}
const clear = (x) => (line) => {
  for (const bad of ['ada@example.com', 'Ada', 'sub-1', x.key, '203.0.113', 'bt-key-secret', 'hold the ridge']) assert.ok(!line.includes(bad), `${bad} in: ${line}`);
};

test('a new instance, a client\'s close (code, reason, age, turns) and its trace row; after a sleep too', async t => {
  const x = await setup(t);
  const g = x.make();
  assert.equal(x.logged[0], `commander game object up p="${x.key.slice(0, 8)}" sockets=1`);
  await g.webSocketMessage(x.ws, hello());
  await g.webSocketMessage(x.ws, turn(1, { typed: 'hold the ridge' }));
  await g.webSocketClose(x.ws, 1006, 'gone from 203.0.113.9, ada@example.com');
  const line = x.logged.find(l => l.startsWith('commander socket closed'));
  assert.match(line, new RegExp(`^commander socket closed p="${x.key.slice(0, 8)}" side="client" code=1006 reason="gone from \\[ip\\], \\S+" ageS=\\d+ turns=1$`));
  // the same after a sleep: a new instance reads the game back
  const g2 = x.make();
  await g2.webSocketClose(x.ws, 1001, 'away');
  assert.match(x.logged.filter(l => l.startsWith('commander socket closed')).at(-1), /side="client" code=1001 reason="away" ageS=\d+ turns=1$/);
  const closes = x.rows.filter(r => r.span_attributes?.name === 'commander socket closed');
  assert.equal(closes.length, 2, 'each close traced');
  assert.equal(closes[0].output.code, 1006);
  assert.match(closes[0].output.reason, /^gone from \[ip\], /);
  assert.equal(closes[0].input.side, 'client');
  assert.equal(closes[0].metadata.turns, 1);
  assert.equal(closes[0].root_span_id, x.rows.find(r => r.span_attributes?.name === 'commander game').span_id);
  assert.doesNotMatch(JSON.stringify(closes), /ada@example\.com|203\.0\.113/, 'the row is scrubbed too');
  x.logged.forEach(clear(x));
});

test('the server\'s closes say which path: another tab, a sign-out, a refusal', async t => {
  const x = await setup(t);
  const g = x.make();
  await g.webSocketMessage(x.ws, hello());
  // another tab: the old socket closed busy
  // (a request-like object: Node's Request drops Upgrade; the pair the runtime makes is not here, so the call throws after)
  await g.fetch({ url: 'https://do/', method: 'GET', headers: new Headers({ Upgrade: 'websocket', 'X-Commander-Player': x.key, 'X-Commander-Sign-In': '1.2' }) }).catch(() => {});
  // a sign-out
  await g.fetch(new Request('https://do/close', { method: 'POST' }));
  const sides = x.logged.filter(l => l.startsWith('commander socket closed')).map(l => /side="([^"]+)" code=(\d+)/.exec(l).slice(1).join(' '));
  assert.deepEqual(sides, ['server:replaced 4005', 'server:signout 4001']);
  // a refusal: the owner-only stage refuses the player on the next frame
  const y = await setup(t);
  const h = y.make();
  await h.webSocketMessage(y.ws, hello());
  y.env.COMMANDER_ALLOW = 'owner';
  await y.make().webSocketMessage(y.ws, turn(1)); // (a new instance reads the settings again, as after a sleep)
  assert.ok(y.logged.some(l => /^commander socket closed .*side="server:refused" code=4007 reason="notopen"/.test(l)), y.logged.join('\n'));
  [...x.logged, ...y.logged].forEach(clear(x));
});

test('exceptions: in a handler (logged, then thrown as before), in the session, a socket error; nothing personal', async t => {
  const x = await setup(t);
  // (a socket with no player on it, the object holding no other)
  const broken = { ...x.ws, deserializeAttachment: () => { throw new Error('no attachment for ada@example.com'); } };
  const g = new CommanderGame({ storage: memoryStorage(), getWebSockets: () => [] }, x.env);
  await assert.rejects(g.webSocketMessage(broken, hello()));
  assert.ok(x.logged.some(l => /^commander exception where="webSocketMessage" p="-" error="Error" message="no player on this socket"$/.test(l)), x.logged.join('\n'));
  const g2 = x.make();
  await g2.webSocketMessage(x.ws, 'not json');
  assert.ok(x.logged.some(l => /^commander proto where="session" error="Error" message="not JSON"$/.test(l)), x.logged.join('\n'));
  g2.webSocketError(x.ws, new Error('reset by 203.0.113.9'));
  assert.ok(x.logged.some(l => /^commander socket error p="[0-9a-f]{8}" error="Error" message="reset by \[ip\]"$/.test(l)), x.logged.join('\n'));
  x.logged.forEach(clear(x));
});

test('the log\'s own cleaning: emails, phones, addresses, keys and tokens out; printable and short', () => {
  assert.equal(clean('ada@example.com from 2001:db8::1 and 10.0.0.1 with sk-proj-abc123 and Bearer xyz.abc and sk-proj-****abcd'),
    clean('[email] from [ip] and [ip] with [key] and Bearer [key] and [key]').replace('[email]', clean('ada@example.com')));
  assert.doesNotMatch(clean('ada@example.com 10.0.0.1 sk-abcdef Bearer t0ken'), /ada@|10\.0\.0\.1|sk-abc|t0ken/);
  assert.equal(clean('a\n\tb\u0000c'.repeat(100)).length <= 160, true);
  assert.deepEqual(who('f'.repeat(64)), { tag: 'ffffffff' });
  assert.deepEqual(who('ada@example.com'), { tag: '-' });
  const out = [];
  const orig = console.log; console.log = (s) => out.push(s);
  try { logLine('x', { n: 1, ok: true, none: null, skip: undefined, text: 'a "q"' }); } finally { console.log = orig; }
  assert.deepEqual(out, ['commander x n=1 ok=true none=null text="a \\"q\\""']);
});
