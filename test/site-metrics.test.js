import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../site/worker.js';

const origin = 'https://ebbfall.com';
const common = { build: 'ab012cd', input: 'touch', device: 'phone', source: 'itch', age: '1', days: '2', games: '3-5' };
const start = { ...common, event: 'start', mode: 'tutorial', size: 96, seats: 2, teams: 2, people: 'vael', computers: '0h' };
function workerTest() {
  const points = [], keys = [];
  const env = { METRICS: { writeDataPoint: point => points.push(point) },
    METRICS_LIMIT: { async limit({ key }) { keys.push(key); return { success: true }; } } };
  const post = (body = JSON.stringify(start), headers = {}, method = 'POST') => worker.fetch(new Request(origin + '/m', {
    method, headers: { Origin: origin, 'CF-Connecting-IP': '203.0.113.7', ...headers },
    body: method === 'POST' ? body : undefined, duplex: 'half',
  }), env);
  return { env, post, points, keys };
}

test('exact site and itch frame origins, CORS on drops and preflight, POST only', async () => {
  const { post, keys, points } = workerTest();
  for (const from of [origin, 'https://www.ebbfall.com', 'https://html-classic.itch.zone', 'https://game-3.itch.zone']) {
    for (const method of ['OPTIONS', 'GET', 'POST']) {
      const res = await post(undefined, { Origin: from }, method);
      assert.equal(res.status, 204);
      assert.equal(await res.text(), '');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), from);
      assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
      assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'POST');
      assert.equal(res.headers.get('Vary'), 'Origin');
    }
  }
  for (const from of ['', 'null', 'https://itch.zone', 'https://itch.io', 'http://bad.itch.zone',
    'https://itch.zone.example', 'https://evilitch.zone', 'https://a.itch.zone.evil', 'https://a.itch.zone:81',
    'https://a.itch.zone/evil', 'https://user@a.itch.zone', 'https://ebbfall.com.attacker.test', 'http://localhost']) {
    const res = await post(undefined, { Origin: from });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null, from);
  }
  assert.equal(keys.length, 4);
  assert.equal(points.length, 4);
});

test('only schema fields occupy the fixed columns; headers and other request data never reach the dataset', async () => {
  const { post, points, keys } = workerTest();
  const privateHeaders = { Cookie: 'sid=secret', 'User-Agent': 'my browser fingerprint', Referer: 'https://ebbfall.com/?room=SECRET' };
  for (const fields of [start, { ...common, event: 'end', result: 'won', minutes: '2-5', mode: 'challenge' },
    { ...common, event: 'end', result: 'lost', minutes: '2-5' }, // (a copy of the game from before `end` had its mode)
    { ...common, event: 'left', minutes: '40+' }, { ...common, event: 'error', kind: 'load', message: 'Failed to fetch' },
    { ...common, event: 'challenge_shared', via: 'now' }, { ...common, event: 'challenge_back' },
    { ...common, event: 'challenge_opened' }, { ...common, event: 'challenge_live' }]) {
    assert.equal((await post(JSON.stringify(fields), privateHeaders)).status, 204);
  }
  const prefix = ['ab012cd', 'touch', 'phone', 'itch', '1', '2', '3-5'];
  const point = (event, rest, doubles) => ({ indexes: [event], blobs: [...prefix, ...rest], doubles });
  const none = ['', '', '', '', '', '', '', ''];
  assert.deepEqual(points, [
    point('start', ['tutorial', 'vael', '0h', '', '', '', '', ''], [96, 2, 2]),
    point('end', ['challenge', '', '', 'won', '2-5', '', '', ''], [0, 0, 0]),
    point('end', ['', '', '', 'lost', '2-5', '', '', ''], [0, 0, 0]),
    point('left', ['', '', '', '', '40+', '', '', ''], [0, 0, 0]),
    point('error', ['', '', '', '', '', 'load', 'Failed to fetch', ''], [0, 0, 0]),
    point('challenge_shared', ['', '', '', '', '', '', '', 'now'], [0, 0, 0]),
    point('challenge_back', none, [0, 0, 0]),
    point('challenge_opened', none, [0, 0, 0]),
    point('challenge_live', none, [0, 0, 0]),
  ]);
  assert.deepEqual(keys, Array(9).fill('203.0.113.7'));
});

test('2 KB streamed byte cap accepts the boundary and cancels the stream on overflow', async () => {
  const { post, points } = workerTest();
  const json = JSON.stringify(start);
  await post(json.padEnd(2048));
  let cancelled = false;
  const stream = new ReadableStream({
    start(c) { c.enqueue(Buffer.from(json)); c.enqueue(Buffer.from(' '.repeat(2049 - json.length))); },
    cancel() { cancelled = true; },
  });
  assert.equal((await post(stream, { 'Content-Length': '8' })).status, 204);
  assert.equal(cancelled, true);
  await post(json, { 'Content-Length': '2049' });
  await post(Buffer.from([0xff]));
  assert.equal(points.length, 1);
});

test('limits precede the body; unavailable bindings and missing addresses fail closed', async () => {
  const { post, env, points } = workerTest();
  let n = 0;
  env.METRICS_LIMIT.limit = async ({ key }) => { assert.equal(key, '2001:db8:1:2'); return { success: ++n < 2 }; };
  const ip = { 'CF-Connecting-IP': '2001:db8:1:2::9' };
  assert.equal((await post(undefined, ip)).status, 204);
  const refused = await post(undefined, ip);
  assert.equal(refused.status, 204);
  assert.equal(refused.headers.get('Access-Control-Allow-Origin'), origin);
  await post(undefined, { 'CF-Connecting-IP': '' });
  assert.equal(n, 2);
  env.METRICS_LIMIT.limit = () => { throw Error('unavailable'); };
  assert.equal((await post()).status, 204);
  let reads = 0;
  const req = new Request(origin + '/m', { method: 'POST', headers: { Origin: origin, ...ip }, body: '{}' });
  Object.defineProperty(req, 'body', { get() { reads++; return null; } });
  await worker.fetch(req, env);
  assert.equal(reads, 0, 'the limiter is checked before reading any bytes');
  delete env.METRICS_LIMIT;
  assert.equal((await post()).status, 204);
  assert.equal(points.length, 1);
});

test('missing, unknown, out-of-range and identifying fields are dropped with identical replies', async () => {
  const { post, points } = workerTest();
  const error = { ...common, event: 'error', kind: 'js', message: '' };
  for (const event of [null, {}, [], ['start'], ...['end', '__proto__', 'toString', ['start']].map(value => ({ ...start, event: value })),
    { ...start, ip: 'secret' }, { ...start, userAgent: 'secret' }, { ...start, name: 'name' }, { ...start, mode: 'room' },
    { ...start, seats: 2.5 }, { ...start, seats: 8 }, { ...start, computers: '0h1v' }, { ...start, teams: 3 }, { ...start, size: 192 }, { ...start, computers: '3v' },
    { ...start, computers: '1v1h1v' }, { ...start, games: 1 }, { ...start, days: '7' }, { ...start, age: '2026-01-01' },
    { ...start, source: 'abc?token=x' }, { ...start, source: 'x'.repeat(17) }, { ...start, build: 'secret' },
    { ...start, input: undefined }, { ...error, kind: 'chat' }, { ...error, message: 'a private player name' },
    { ...error, message: 'https://x?secret' }, { ...error, message: 'x'.repeat(121) }, { ...error, message: 'Failed to fetch' }]) {
    const res = await post(JSON.stringify(event));
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
    assert.equal(points.length, 0, JSON.stringify(event));
  }
});

test('the deployed worker binds the counters dataset and its own minute limiter', () => {
  const config = readFileSync(new URL('../site/wrangler.toml', import.meta.url), 'utf8');
  assert.match(config, /\[\[analytics_engine_datasets\]\]\s+binding = "METRICS"\s+dataset = "ebbfall_games"/);
  assert.match(config, /\[\[ratelimits\]\]\s+name = "METRICS_LIMIT"\s+namespace_id = "1103"\s+simple = \{ limit = 60, period = 60 \}/);
});
