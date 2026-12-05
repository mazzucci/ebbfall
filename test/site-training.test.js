import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import worker, { TrainingBudget } from '../site/worker.js';

const origin = 'https://ebbfall.com';
const secret = randomBytes(32);
const key = secret.toString('hex');
const hash = createHash('sha256').update(secret).digest('hex');
const record = {
  setup: { map: 5, kind: 1, size: 96, side: 0, seed: 2940, gameSeed: null, diff: 1, seats: [false, true],
    peoples: ['humans', 'vael'], teams: [0, 1], levels: [1, 1], plans: [] },
  commands: [{ tick: 10, seat: 0, wire: [0, 91, 33.5, 14] }], deltas: [], ticks: 3600,
  result: 'won', build: 'a'.repeat(40), device: 'phone', input: 'touch',
};

function budget() {
  const data = new Map();
  let last = Promise.resolve();
  const storage = {
    get: k => structuredClone(data.get(k)), put: (k, v) => data.set(k, structuredClone(v)),
    delete: k => data.delete(k), setAlarm() {},
    transaction(fn) { last = last.then(() => fn(storage)); return last; },
  };
  return new TrainingBudget({ storage });
}
function environment() {
  const rows = new Map(), budgets = new Map();
  return {
    rows, TRAINING: {
      get: async k => rows.get(k)?.value ?? null,
      put: async (k, value, options) => rows.set(k, { value, ...options }),
    },
    TRAINING_BUDGET: { idFromName: k => k, get(k) {
      if (!budgets.has(k)) budgets.set(k, budget());
      return budgets.get(k);
    } },
    TRAINING_ENROLL_LIMIT: { limit: async () => ({ success: true }) },
  };
}
const post = (env, path, body, headers = {}) => worker.fetch(new Request(origin + '/api/training/' + path,
  { method: 'POST', headers: { Origin: origin, ...headers }, body, duplex: 'half' }), env);
const enroll = (env, hash) => post(env, 'enroll', JSON.stringify({ hash }));
const game = (env, body = gzipSync(JSON.stringify(record)), token = key) => post(env, 'games', body,
  { Authorization: 'Bearer ' + token, 'CF-Connecting-IP': '192.0.2.44', 'User-Agent': 'my phone', Cookie: 'name=Someone' });

test('enrollment stores only a pending hash for seven days and cannot authorize an upload', async () => {
  const env = environment();
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await enroll(env, hash)).status, 204);
  const pending = env.rows.get('pending:' + hash);
  assert.deepEqual(Object.keys(pending).sort(), ['expiration', 'value']);
  assert.equal(pending.value, '');
  assert.ok(Math.abs(pending.expiration - now - 7 * 86400) <= 1);
  assert.equal((await game(env)).status, 403);
  await env.TRAINING.put('allow:' + hash, '');
  assert.equal((await game(env, undefined, hash)).status, 403, 'the pending hash is not a bearer key');
  assert.equal((await game(env)).status, 204, 'an empty allow value approves the device');
  env.rows.delete('allow:' + hash);
  assert.equal((await game(env)).status, 403, 'removing the allow key revokes uploads');
  assert.deepEqual(env.rows.get('pending:' + hash), pending);
  assert.equal((await enroll(env, 'bad')).status, 403);
});

test('concurrent enrollments stay within 20 pending and the per-address limiter can refuse before storage', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1) });
  const env = environment();
  const hashes = Array.from({ length: 21 }, (_, i) => i.toString(16).padStart(64, '0'));
  const results = await Promise.all(hashes.map(h => enroll(env, h)));
  assert.equal(results.filter(r => r.status === 204).length, 20);
  assert.equal(results.filter(r => r.status === 429).length, 1);
  assert.equal(env.rows.size, 20);
  const existing = [...env.rows.keys()][0].slice(8);
  assert.equal((await enroll(env, existing)).status, 204, 'existing device can reopen setup');
  env.TRAINING_ENROLL_LIMIT.limit = async () => ({ success: false });
  assert.equal((await enroll(env, existing)).status, 429);
  t.mock.timers.tick(7 * 86400000);
  env.TRAINING_ENROLL_LIMIT.limit = async () => ({ success: true });
  assert.equal((await enroll(env, 'f'.repeat(64))).status, 204, 'expired slots become available again');
});

test('approved games retain the replay and four metadata fields for 90 days', async () => {
  const env = environment();
  await env.TRAINING.put('allow:' + hash, 'approved');
  assert.equal((await enroll(env, hash)).status, 204);
  assert.equal(env.rows.has('pending:' + hash), false, 'approved devices bypass pending enrollment');
  assert.equal((await game(env)).status, 204);
  const [[name, row]] = [...env.rows].filter(([k]) => k.startsWith('game:'));
  assert.match(name, /^game:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:[0-9a-f]{6}$/);
  assert.equal(row.expirationTtl, 90 * 86400);
  assert.deepEqual(JSON.parse(row.value), record);
  assert.deepEqual(row.metadata, { device: hash.slice(0, 8), build: record.build, result: 'won', minutes: 2 });
  for (const extra of [{ name: 'Someone' }, { setup: { ...record.setup, id: key } },
    { commands: [{ ...record.commands[0], name: 'Someone' }] }, { device: 'my phone' }]) {
    assert.equal((await game(env, gzipSync(JSON.stringify({ ...record, ...extra })))).status, 403);
  }
  assert.equal(env.rows.size, 2);
});

test('streamed bodies over 2 MiB are rejected without a Content-Length', async () => {
  const env = environment();
  await env.TRAINING.put('allow:' + hash, '1');
  const stream = new ReadableStream({ start(ctrl) {
    ctrl.enqueue(new Uint8Array(2 * 1024 * 1024)); ctrl.enqueue(Uint8Array.of(1)); ctrl.close();
  } });
  assert.equal((await game(env, stream)).status, 413);
  assert.equal((await game(env, 'invalid gzip')).status, 403);
  assert.deepEqual([...env.rows.keys()], ['allow:' + hash]);
});

test('60 games per UTC day per device, including concurrent requests at the boundary', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 23) });
  const env = environment();
  await env.TRAINING.put('allow:' + hash, '1');
  for (let i = 0; i < 59; i++) assert.equal((await game(env)).status, 204);
  assert.deepEqual((await Promise.all([game(env), game(env)])).map(r => r.status).sort(), [204, 429]);
  const other = randomBytes(32);
  await env.TRAINING.put('allow:' + createHash('sha256').update(other).digest('hex'), '1');
  assert.equal((await game(env, undefined, other.toString('hex'))).status, 204);
  t.mock.timers.tick(3600000);
  assert.equal((await game(env)).status, 204);
});
