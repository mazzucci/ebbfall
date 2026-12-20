import test from 'node:test';
import assert from 'node:assert/strict';
import { queries, stats } from '../tools/stats.mjs';

const env = { CF_ACCOUNT_ID: 'private-account', CF_API_TOKEN: 'private-token' };
test('help needs no credentials or network; errors disclose no credentials or response body', async () => {
  const offline = () => assert.fail('unexpected fetch');
  assert.match(await stats(['--help'], {}, offline), /CF_ACCOUNT_ID and CF_API_TOKEN/);
  await assert.rejects(stats([], {}, offline), /Set CF_ACCOUNT_ID/);
  await assert.rejects(stats([], env, () => new Response(env.CF_API_TOKEN, { status: 403 })), { message: 'Analytics query funnel failed (HTTP 403).' });
});

test('seven-day weighted report counts second starts and separates later-day devices from repeat starts', async () => {
  const data = [
    [{ event: 'start', total: '10' }, { event: 'end', total: '4' }, { event: 'left', total: 3 },
      { event: 'challenge_back', total: '2' }, { event: 'challenge_opened', total: '6' }, { event: 'challenge_live', total: '1' }],
    [{ games: '2', age: '0', total: '3' }, { games: '2', age: '1', total: 2 }, { games: '6+', age: '31+', total: 5 }],
    [{ source: 'itch', device: 'phone', total: '10' }], [{ kind: 'wasm', build: 'abcdef0', total: '4' }],
    [{ event: 'challenge_shared', mode: '', via: 'game', total: '5' }, { event: 'challenge_shared', mode: '', via: 'now', total: '3' },
      { event: 'start', mode: 'challenge', via: '', total: '4' }, { event: 'start', mode: 'online', via: '', total: '2' }, { event: 'start', mode: 'single', via: '', total: '4' }],
  ];
  const sql = [];
  const report = await stats([], env, (url, init) => {
    assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/private-account/analytics_engine/sql');
    assert.equal(init.headers.Authorization, 'Bearer private-token');
    assert.equal(init.method, 'POST');
    assert.match(init.body, /SUM\(_sample_interval\).*FROM ebbfall_games WHERE timestamp >= NOW\(\) - INTERVAL '7' DAY.*FORMAT JSON$/);
    sql.push(init.body);
    return Response.json({ data: data.shift() });
  });
  assert.match(queries.returns, /blob7 AS games, blob5 AS age/);
  assert.match(queries.sources, /blob4 AS source, blob3 AS device/);
  assert.match(queries.errors, /blob13 AS kind, blob1 AS build/);
  assert.match(queries.friends, /blob8 AS mode, blob15 AS via/);
  assert.equal(sql.length, 5);
  assert.match(report, /sent after a game\t5\n.*before playing\t3\n.*sent back\t2\n.*links opened\t6\n.*accepted \(games started\)\t4\nOnline games started\t2\n.*from a challenge\t1/);
  assert.match(report, /Ends \/ starts\t40.0%/);
  assert.match(report, /Second games\t5/);
  assert.match(report, /second game was on a later day\t2/);
  assert.match(report, /repeat per device\)\t7/);
  assert.match(report, /itch\tphone\t10/);
  assert.match(report, /wasm\tabcdef0\t4/);
  assert.doesNotMatch(report, /private-/);
  assert.match(await stats([], env, () => Response.json({ data: [] })), /Ends \/ starts\tn\/a/);
});
