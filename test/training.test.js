import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildRecord, gzip } from '../src/training/record.js';
import { recordingMode } from '../src/training/recorder.js';
import { trainingQueue } from '../src/training/queue.js';
import { KEY, QUEUE } from '../src/training/key.js';
import { validRecord } from '../site/training-schema.js';

const wasm = new URL('../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url);
for (const [map, seed, kind, size] of [[5, 2940, 1, 96], [10, 2, 4, 128]]) {
  test(`training replay on map ID ${map} reproduces the seats, plans and terminal order to the same state hash`, {
    skip: !existsSync(wasm) && 'WASM not built',
  }, async () => {
    const sim = await import('../src/engine/pkg/endfall_sim.js');
    sim.initSync({ module: readFileSync(wasm) });
    const game = sim.Game.withSeats(seed, 1, kind, 2, [0, 1, 1, 0], [0, 0, 1, 1], [0, 1, 1, 1], 0, size, [1, 0, 1, 2]);
    game.setGameSeed(424242);
    assert.equal(game.setPlan(2, '1.w14'), '');
    game.advanceBot(4);
    game.setRetreat(false);
    assert.equal(game.planDelta(2, '1.xhold'), '');
    game.advanceBot(400);
    game.concede();
    const record = buildRecord(game, 'conceded', { input: 'mouse', device: 'desktop', source: 'private', map, build: 'dev' });
    assert.equal(validRecord(record), true);
    assert.deepEqual(record.commands.map(c => [c.tick, c.seat]), [[4, 0], [400, 0]]);
    assert.deepEqual(record.deltas, [{ tick: 4, seat: 2, code: '1.xhold' }]);
    assert.ok(!JSON.stringify(record).includes('private'));
    const s = record.setup;
    assert.deepEqual([s.map, s.seed, s.kind, s.size], [map, seed, kind, size]);
    const replay = sim.Game.withSeats(s.seed, s.diff, s.kind, s.side, s.peoples.map(p => ['humans', 'vael'].indexOf(p)),
      s.teams, s.seats.map(Number), 0, s.size, s.levels);
    replay.setGameSeed(s.gameSeed);
    for (const p of s.plans) assert.equal(replay.setPlan(p.seat, p.code), '');
    for (let tick = 0; tick <= record.ticks; tick++) {
      for (const c of record.commands.filter(c => c.tick === tick)) replay.replayBotCommand(c.seat, c.wire);
      for (const d of record.deltas.filter(d => d.tick === tick)) replay.planDelta(d.seat, d.code);
      if (tick < record.ticks) replay.step();
    }
    assert.equal(replay.stateHash(), game.stateHash());
    game.startLockstep();
    assert.equal(game.replayInputs(true), undefined);
    game.free();
    replay.free();
  });
}

test('webdrivers require the loopback override and benchmarks stay excluded', () => {
  const w = { location: { hostname: 'localhost', search: '?__ebbfallTestTraining=true' }, navigator: { webdriver: true } };
  assert.equal(recordingMode(w), null);
  w.__ebbfallTestTraining = true;
  assert.equal(recordingMode(w), 'test');
  w.location.search = '?bench';
  assert.equal(recordingMode(w), null);
  w.location.hostname = 'ebbfall.com';
  w.location.search = '';
  assert.equal(recordingMode(w), null);
  w.navigator.webdriver = false;
  assert.equal(recordingMode(w), 'play');
});

test('gzip preserves every field and floating-point wire value', async () => {
  const payload = { commands: [{ tick: 134, seat: 0, wire: [1, 2, 14.123456789, 4.375] }] };
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await gzip(payload)))), payload);
});

function storage() {
  const items = new Map([[KEY, 'enrolled']]);
  return { getItem: k => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: k => items.delete(k) };
}

test('retry keeps the newest five failures across loads, sends with keepalive, and removes only successes', async () => {
  const store = storage();
  const queue = trainingQueue(store, async () => { throw new Error('offline'); });
  await Promise.all(Array.from({ length: 7 }, (_, i) => queue.submit('enrolled', Uint8Array.of(i).buffer)));
  assert.equal(JSON.parse(store.getItem(QUEUE)).length, 5);
  const seen = [];
  const fresh = trainingQueue(store, async (url, init) => {
    assert.equal(url, '/api/training/games');
    assert.equal(init.headers.Authorization, 'Bearer enrolled');
    assert.equal(init.keepalive, true);
    const id = new Uint8Array(init.body)[0];
    seen.push(id);
    return new Response(null, { status: id === 4 ? 429 : 204 });
  });
  await fresh.submit('enrolled', Uint8Array.of(7).buffer);
  await fresh.retry('enrolled');
  assert.deepEqual(seen, [7, 2, 3, 4, 5, 6]);
  assert.equal(JSON.parse(store.getItem(QUEUE)).length, 1);
  await trainingQueue(store, async () => new Response(null, { status: 204 })).retry('enrolled');
  assert.equal(store.getItem(QUEUE), null);
});

test('a large replay retries in the foreground and turning off cancels queued work', async () => {
  const store = storage(), calls = [];
  const queue = trainingQueue(store, async (_url, { keepalive }) => {
    calls.push(keepalive);
    return new Response(null, { status: keepalive ? 403 : 204 });
  });
  await queue.submit('enrolled', new ArrayBuffer(70000));
  await queue.retry('enrolled');
  assert.deepEqual(calls, [true, false]);
  assert.equal(store.getItem(QUEUE), null);
  store.removeItem(KEY);
  await queue.submit('enrolled', new ArrayBuffer(10));
  assert.equal(store.getItem(QUEUE), null);
  assert.equal(calls.length, 2);
});
