import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../tools/training-games.mjs';

test('KV reader paginates game keys, downloads JSON, and keeps credentials out of output', async () => {
  const env = { CF_ACCOUNT_ID: 'a'.repeat(32), CF_API_TOKEN: 'test credential' };
  const key = 'game:2026-12-05T12:00:00.000Z:abcdef', output = [], urls = [];
  const send = async (path, opts) => {
    const url = new URL(path);
    urls.push(url);
    assert.equal(opts.headers.Authorization, 'Bearer ' + env.CF_API_TOKEN);
    if (url.pathname.includes('/values/')) return Response.json({ result: 'won' });
    return Response.json({ success: true, result: [{ name: key }], result_info: { cursor: urls.length === 1 ? 'a+b' : '' } });
  };
  const print = s => output.push(s);
  await run(['--help'], {}, send, print);
  assert.equal(urls.length, 0);
  await run(['list'], env, send, print);
  assert.equal(urls[0].searchParams.get('prefix'), 'game:');
  assert.equal(urls[1].searchParams.get('cursor'), 'a+b');
  await run(['get', key], env, send, print);
  assert.ok(urls[2].pathname.endsWith('/values/' + encodeURIComponent(key)));
  assert.deepEqual(JSON.parse(output.at(-1)), { result: 'won' });
  assert.ok(Object.values(env).every(value => !output.join('\n').includes(value)));
  await assert.rejects(run(['get', 'pending:abc'], env, send, print), /Invalid arguments/);
});

test('approve and revoke write and delete only the full device allow key', async () => {
  const env = { CF_ACCOUNT_ID: 'b'.repeat(32), CF_API_TOKEN: 'test credential' };
  const hash = 'ab'.repeat(32), calls = [];
  const send = async (url, opts) => {
    calls.push({ url, ...opts });
    return Response.json({ success: true });
  };
  for (const action of ['approve', 'revoke']) {
    for (const args of [[], [hash.slice(0, 16)], ['z'.repeat(64)], ['pending:' + hash], [hash, 'extra']]) {
      await assert.rejects(run([action, ...args], env, send), /Invalid arguments/);
    }
    await run([action, hash.toUpperCase()], env, send);
  }
  assert.deepEqual(calls.map(c => c.method), ['PUT', 'DELETE']);
  assert.equal(typeof calls[0].body, 'string');
  assert.equal(calls[1].body, undefined);
  for (const call of calls) {
    assert.equal(call.url, `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/storage/kv/namespaces/573d669bff1544758636d895ec01cacc/values/allow%3A${hash}`);
    assert.equal(call.headers.Authorization, 'Bearer ' + env.CF_API_TOKEN);
    assert.equal(call.redirect, 'error');
  }
  await assert.rejects(run(['approve', hash], env, async () => new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(run(['revoke', hash], env, async () => Response.json({ success: false })), /Could not revoke/);
});
