// The commander's account registry (site/commander/registry.js) through the Worker's routes, over a D1 stand-in on
// SQLite itself (node:sqlite: the same SQL D1 runs): the row made at sign-in and the last sign-in moved at each, the
// updates choice and the terms written (or the request failing, never a lost opt-out), /me making a missing row once,
// DELETE MY DATA deleting it in the same request (a failure fails the request, the player's data kept for the retry),
// and nothing but those writes ever touching the binding: no route reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../site/worker.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage } from '../site/commander/rpc.js';
import { JWKS_URL } from '../site/commander/google.js';
import { playerKey } from '../site/commander/token.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { registry, accounts, SCHEMA } from '../site/commander/registry.js';
import { sessionPorts } from '../site/commander/ports.js';
import { settings } from '../site/commander/config.js';
import { call } from '../site/commander/rpc.js';

const ORIGIN = 'https://ebbfall.com', CLIENT = '123-abc.apps.googleusercontent.com';
const b64url = (b) => Buffer.from(b).toString('base64url');

/** D1's API over an SQLite database in memory: prepare, bind, batch (a transaction), every statement recorded. */
function fakeD1({ fail = () => false, after = async () => {} } = {}) {
  const sql = new DatabaseSync(':memory:'), log = [];
  // (D1's ways to read, or to run outside a batch: each recorded and refused, so a route using one shows in the log)
  const refuse = (how) => () => { log.push(`READ ${how}`); throw new Error(`the registry is never read (${how})`); };
  const stmt = (text, args = []) => ({ text, args, bind: (...a) => stmt(text, a), first: refuse('first'), all: refuse('all'), run: refuse('run'), raw: refuse('raw') });
  return {
    log, sql,
    prepare: (text) => stmt(text),
    exec: refuse('exec'), dump: refuse('dump'),
    async batch(stmts) {
      for (const s of stmts) log.push(s.text.trim().split(/\s+/).slice(0, 3).join(' '));
      if (fail(stmts)) throw new Error('D1 unavailable');
      sql.exec('BEGIN');
      try { for (const s of stmts) sql.prepare(s.text).run(...s.args); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
      await after(stmts);
      return stmts.map(() => ({ success: true }));
    },
    rows: () => { try { return sql.prepare('SELECT * FROM accounts ORDER BY key').all(); } catch { return []; } }, // (no table yet: no rows)
  };
}

const key = await (async () => {
  const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.publicKey);
  return { kid: 'r1', privateKey: k.privateKey, jwk: { kty: 'RSA', kid: 'r1', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e } };
})();
async function idToken(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT' }));
  const p = b64url(JSON.stringify({ iss: 'https://accounts.google.com', aud: CLIENT, sub: 'g-1', email: 'ada@example.com', email_verified: true,
    name: 'Ada', iat: now - 10, exp: now + 3600, ...claims }));
  return `${h}.${p}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(h + '.' + p)))}`;
}

function environment(db) {
  const players = new Map(), budget = new CommanderBudget({ storage: memoryStorage() }, null);
  const env = {
    COMMANDER_SECRET: 'test secret', COMMANDER_CLIENT_ID: CLIENT, COMMANDER_TERMS_VERSION: TERMS_VERSION, COMMANDER_ALLOW: 'all',
    COMMANDER_ACCOUNTS: db, players, closed: [],
    COMMANDER_PLAYER: { idFromName: k => k, get(k) { if (!players.has(k)) players.set(k, new CommanderPlayer({ storage: memoryStorage() })); return players.get(k); } },
    COMMANDER_BUDGET: { idFromName: k => k, get: () => budget },
    COMMANDER_GAME: { idFromName: k => k, get: (k) => ({ fetch: async () => { env.closed.push(k); return Response.json(true); } }) },
  };
  budget.env = env;
  return env;
}
const api = (env, path, { method = 'GET', body, cookie } = {}) => worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, {
  method, headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
}), env);
async function signIn(env, claims = {}, updates = false) {
  const n = await api(env, 'nonce');
  const { nonce } = await n.json();
  const binding = /^ebn=([^;]*)/.exec(n.headers.get('Set-Cookie'))[1];
  const res = await api(env, 'signin', { method: 'POST', cookie: `ebn=${binding}`, body: { credential: await idToken({ nonce, ...claims }), adult: true, terms: env.COMMANDER_TERMS_VERSION, updates } });
  return { res, cookie: 'ebc=' + /^ebc=([^;]*)/.exec(res.headers.getSetCookie()[0] ?? '')?.[1] };
}

test('the registry: made at sign-in, the last sign-in moved at each, the updates choice and the terms written, deleted with the data', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { assert.equal(url, JWKS_URL); return Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } }); };
  t.after(() => { globalThis.fetch = realFetch; });
  const db = fakeD1(), env = environment(db), k = await playerKey('test secret', 'g-1');
  const first = await signIn(env, {}, true);
  assert.equal(first.res.status, 200);
  let [row] = db.rows();
  assert.equal(row.key, k, 'keyed by the player key (the HMAC of the Google id), never the id itself');
  assert.deepEqual([row.name, row.email, row.updates, row.terms_version], ['Ada', 'ada@example.com', 1, TERMS_VERSION]);
  assert.ok(row.first_signup && row.last_signin && row.terms_at);
  assert.deepEqual([row.status, row.requested_at, row.approved_at], ['approved', row.first_signup, row.first_signup], 'access: approved at the first sign-up');
  const access = [row.status, row.requested_at, row.approved_at];
  assert.doesNotMatch(JSON.stringify(db.rows()), /g-1/, 'no Google id in the registry');
  await new Promise(r => setTimeout(r, 5));
  const again = await signIn(env, { name: 'Ada L.' });
  [row] = db.rows();
  assert.equal(row.name, 'Ada L.');
  assert.ok(row.last_signin > row.first_signup, 'the last sign-in moved, the first kept');
  // the updates choice: off
  assert.equal((await api(env, 'updates', { method: 'POST', cookie: again.cookie, body: { updates: false } })).status, 200);
  assert.equal(db.rows()[0].updates, 0);
  // a terms acceptance
  env.COMMANDER_TERMS_VERSION = 'next';
  assert.equal((await api(env, 'terms', { method: 'POST', cookie: again.cookie, body: { terms: 'next', adult: true } })).status, 200);
  assert.equal(db.rows()[0].terms_version, 'next');
  assert.deepEqual([db.rows()[0].status, db.rows()[0].requested_at, db.rows()[0].approved_at], access, 'never overwritten by an upsert');
  db.sql.exec("UPDATE accounts SET status = 'pending', approved_at = NULL"); // (a later flow's own change: kept too)
  await signIn(env, { name: 'Ada' });
  assert.deepEqual([db.rows()[0].status, db.rows()[0].approved_at], ['pending', null]);
  env.COMMANDER_TERMS_VERSION = TERMS_VERSION;
  // DELETE MY DATA: the row gone in the same request
  env.COMMANDER_TERMS_VERSION = 'next';
  assert.equal((await api(env, 'delete', { method: 'POST', cookie: again.cookie })).status, 200);
  assert.deepEqual(db.rows(), []);
});

test('D1 down never refuses a sign-in or new terms (the next /me puts the row right), but an opt-out it missed fails the request', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  let down = false;
  const db = fakeD1({ fail: () => down }), env = environment(db);
  const first = await signIn(env, {}, true);
  const before = db.rows()[0];
  await new Promise(r => setTimeout(r, 5));
  down = true;
  // a sign-in with updates on: signed in all the same
  const again = await signIn(env, { name: 'Ada L.' }, true);
  assert.equal(again.res.status, 200, 'D1 down: still signed in');
  assert.equal(db.rows()[0].last_signin, before.last_signin, '(the registry missed it)');
  // a sign-in saying no to emails after a yes: the registry might still say yes, so the sign-in fails and the player
  // tries again; a new player, or one who said no already, signs in whatever D1 does
  assert.equal((await signIn(env, {}, false)).res.status, 503);
  assert.equal((await signIn(env, { sub: 'g-new', email: 'new@example.com' }, false)).res.status, 200, 'a new player');
  assert.equal((await signIn(env, { sub: 'g-new', email: 'new@example.com' }, false)).res.status, 200, 'no before, no now');
  // new terms: accepted all the same, never locked out
  env.COMMANDER_TERMS_VERSION = 'next';
  assert.equal((await api(env, 'terms', { method: 'POST', cookie: again.cookie, body: { terms: 'next', adult: true } })).status, 200);
  assert.equal(db.rows()[0].terms_version, TERMS_VERSION, '(the registry missed it)');
  // D1 back: the next /me in the same isolate (whose registry made the row before) puts it right, the sign-in's time
  // and the terms included
  down = false;
  assert.equal((await api(env, 'me', { cookie: again.cookie })).status, 200);
  const row = db.rows()[0];
  assert.equal(row.name, 'Ada', 'the name the last sign-in gave');
  assert.equal(row.terms_version, 'next');
  assert.ok(row.last_signin > before.last_signin, 'the missed sign-in time put right');
  assert.equal(row.first_signup, before.first_signup);
  void first;
});

test('a write that fails fails the request: no lost opt-out, no row outliving a deletion; the retry finishes it', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  let down = false;
  const db = fakeD1({ fail: () => down }), env = environment(db);
  const { cookie } = await signIn(env, {}, true);
  down = true;
  const opt = await api(env, 'updates', { method: 'POST', cookie, body: { updates: false } });
  assert.equal(opt.status, 503, 'the opt-out not recorded everywhere: the player is told to try again');
  assert.equal(db.rows()[0].updates, 1);
  const del = await api(env, 'delete', { method: 'POST', cookie });
  assert.equal(del.status, 503);
  assert.equal(db.rows().length, 1);
  assert.equal((await api(env, 'me', { cookie })).status, 200, 'nothing deleted: the player can try again');
  down = false;
  assert.equal((await api(env, 'delete', { method: 'POST', cookie })).status, 200);
  assert.deepEqual(db.rows(), []);
  assert.equal((await api(env, 'me', { cookie })).status, 401);
});

test('DELETE MY DATA with a cookie that no longer signs in (from before a sign-out elsewhere): 401, nothing deleted', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  const db = fakeD1(), env = environment(db);
  const here = await signIn(env), there = await signIn(env);
  assert.equal((await api(env, 'signout', { method: 'POST', cookie: there.cookie })).status, 200);
  const res = await api(env, 'delete', { method: 'POST', cookie: here.cookie });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'auth', message: 'Sign in again to delete your data.' });
  assert.equal(db.rows().length, 1, 'the row kept');
  const k = await playerKey('test secret', 'g-1');
  assert.ok(await env.COMMANDER_PLAYER.get(k).get(), 'the player kept');
});

test('a deletion the row cannot outlive: a /me in between brings it back, the delete after the player\'s object removes it again', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  let env, cookie, interleave = true;
  // (right after the first delete lands, another device's /me runs in another isolate, its registry its own: the
  // player's object still there, it puts the row back)
  const db = fakeD1({ after: async (stmts) => {
    if (interleave && stmts.some(s => /^DELETE/.test(s.text))) {
      interleave = false;
      assert.equal((await api({ ...env, COMMANDER_ACCOUNTS: { ...db } }, 'me', { cookie })).status, 200);
      assert.equal(db.rows().length, 1, 'back');
    }
  } });
  env = environment(db);
  ({ cookie } = await signIn(env));
  assert.equal((await api(env, 'delete', { method: 'POST', cookie })).status, 200);
  assert.deepEqual(db.rows(), [], 'deleted after all');
});

test('the last delete failing: the player\'s deletion done all the same, the key queued in the budget object, its alarm deleting the row once D1 is back', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  const logged = [];
  t.mock.method(console, 'log', (...a) => logged.push(a.join(' ')));
  // (the first delete takes; every later one fails until D1 comes back, and a /me in between brought the row back)
  let deletes = 0, down = false, env;
  const db = fakeD1({
    fail: (stmts) => stmts.some(s => /^DELETE/.test(s.text)) && down,
    after: async (stmts) => {
      if (stmts.some(s => /^DELETE/.test(s.text)) && deletes++ === 0) {
        await api({ ...env, COMMANDER_ACCOUNTS: { ...db } }, 'me', { cookie });
        down = true;
      }
    },
  });
  env = environment(db);
  const k = await playerKey('test secret', 'g-1');
  const { cookie } = await signIn(env);
  const res = await api(env, 'delete', { method: 'POST', cookie });
  assert.equal(res.status, 200, 'the player\'s data deleted: the leftover is ours');
  assert.match(res.headers.get('Set-Cookie') ?? '', /^ebc=;/);
  assert.equal(db.rows().length, 1, 'the row still there for now');
  const budget = env.COMMANDER_BUDGET.get();
  const queued = async () => [...(await budget.storage.list({ prefix: 'retry:' })).entries()];
  assert.deepEqual((await queued()).map(([name]) => name), [`retry:${k}`], 'its key queued, nothing else');
  assert.ok(await budget.storage.getAlarm(), 'an alarm set');
  // D1 still down: the alarm tries, fails, logs one line with the key's prefix only, and backs off
  await budget.alarm();
  assert.equal(db.rows().length, 1);
  assert.deepEqual(logged, [`commander registry delete failed p="${k.slice(0, 8)}" tries=1`]);
  assert.ok(!logged.join().includes(k), 'never the whole key');
  const r = (await queued())[0][1];
  assert.ok(r.next > Date.now() + 20000, 'backed off');
  // D1 back, the time come: the row deleted, the list gone
  down = false;
  await budget.storage.put(`retry:${k}`, { ...r, next: Date.now() });
  await budget.alarm();
  assert.deepEqual(db.rows(), []);
  assert.deepEqual(await queued(), []);
  // (a key not a player key is refused)
  assert.deepEqual(await budget.forget({ key: 'ada@example.com' }), { ok: false });
  // a forget landing while the alarm waits on D1 is kept (one storage key an entry)
  const other = 'b'.repeat(64);
  await budget.storage.put(`retry:${'c'.repeat(64)}`, { tries: 0, next: Date.now() });
  const slow = { ...db, batch: async (stmts) => { await budget.forget({ key: other }); return db.batch(stmts); } };
  budget.env = { ...budget.env, COMMANDER_ACCOUNTS: slow };
  await budget.alarm();
  assert.deepEqual((await queued()).map(([name]) => name), [`retry:${other}`], 'the one queued meanwhile kept');
  // a full list refuses, loudly
  t.mock.method(console, 'error', (...a) => logged.push(a.join(' ')));
  for (let i = 0; i < 10000; i++) await budget.storage.put(`retry:${i.toString(16).padStart(64, '0')}`, { tries: 0, next: Date.now() + 1e9 });
  assert.deepEqual(await budget.forget({ key: 'd'.repeat(64) }), { ok: false, code: 'full' });
  assert.match(logged.at(-1), /^commander registry retry list full p="dddddddd" cap=10000$/);
});

test('/me makes a missing row once; no route but those writes ever touches the binding, and none reads it', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  const db = fakeD1(), env = environment(db);
  // an account from before the registry: signed in with no binding
  const before = environment(null);
  const { cookie } = await signIn(before);
  env.players = before.players;
  env.COMMANDER_PLAYER = before.COMMANDER_PLAYER;
  assert.deepEqual(db.rows(), []);
  assert.equal((await api(env, 'me', { cookie })).status, 200);
  assert.equal(db.rows().length, 1, '/me made the missing row');
  assert.equal(db.rows()[0].status, 'approved');
  assert.equal(db.rows()[0].requested_at, db.rows()[0].first_signup);
  const made = db.log.length;
  await api(env, 'me', { cookie });
  assert.equal(db.log.length, made, 'once per isolate, not every call');
  // every route, and what reached the binding
  db.log.length = 0;
  await api(env, 'config');
  await api(env, 'nonce');
  await worker.fetch(new Request(`${ORIGIN}/api/commander/ws`, { headers: { Upgrade: 'websocket', Origin: ORIGIN, Cookie: cookie } }), env).catch(() => {});
  await api(env, 'signout', { method: 'POST', cookie });
  assert.deepEqual(db.log, [], 'config, nonce, the socket and sign-out touch nothing');
  const { cookie: c2 } = await signIn(env);
  await api(env, 'updates', { method: 'POST', cookie: c2, body: { updates: true } });
  await api(env, 'terms', { method: 'POST', cookie: c2, body: { terms: TERMS_VERSION, adult: true } });
  await api(env, 'me', { cookie: c2 });
  await api(env, 'delete', { method: 'POST', cookie: c2 });
  assert.ok(db.log.length > 0);
  for (const s of db.log) assert.match(s, /^(CREATE TABLE IF|INSERT INTO accounts|DELETE FROM accounts|UPDATE accounts SET|ALTER TABLE accounts)$/, `only writes: ${s}`);
});

test('a stale /me never says yes to emails over a fresh no: its upsert leaves the updates choice alone', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  const db = fakeD1(), env = environment(db);
  const { cookie } = await signIn(env, {}, true);
  assert.equal((await api(env, 'updates', { method: 'POST', cookie, body: { updates: false } })).status, 200);
  assert.equal(db.rows()[0].updates, 0);
  // a /me in another isolate that read the row before the opt-out
  const { registry } = await import('../site/commander/registry.js');
  const k = await playerKey('test secret', 'g-1'), row = await env.COMMANDER_PLAYER.get(k).get();
  await registry(db).ensure(k, { ...row, updates: true, name: 'Ada (stale)' });
  assert.equal(db.rows()[0].updates, 0, 'the no kept');
  assert.equal(db.rows()[0].name, 'Ada (stale)', '(the rest put right as it read it)');
  // a new row from /me takes the choice as it stands
  await registry(db).ensure('e'.repeat(64), { name: 'B', email: 'b@example.com', signup: 'x', updates: true });
  assert.equal(db.rows().find(r => r.key === 'e'.repeat(64)).updates, 1);
});

test('last_seen: /me backfills it, once a UTC day (most calls touch nothing), a new day moves it; last_signin stays the sign-in\'s', async t => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  t.after(() => { globalThis.fetch = realFetch; });
  const db = fakeD1(), env = environment(db);
  const { cookie } = await signIn(env);
  const signedIn = db.rows()[0].last_signin;
  assert.equal(db.rows()[0].last_seen, null, 'a sign-in is not a use');
  // the backfill: the next /me
  assert.equal((await api(env, 'me', { cookie })).status, 200);
  const seen = db.rows()[0].last_seen;
  assert.match(seen, /^\d{4}-\d\d-\d\dT/);
  assert.equal(db.rows()[0].last_signin, signedIn, 'last_signin kept for sign-ins');
  // the same day: no statement at all from this isolate
  const before = db.log.length;
  await api(env, 'me', { cookie });
  await api(env, 'me', { cookie });
  assert.equal(db.log.length, before, 'cached for the day: D1 untouched');
  // another isolate the same day: one guarded write that changes nothing
  const k = await playerKey('test secret', 'g-1'), other = registry(db);
  assert.equal(await other.touch(k, new Date(Date.parse(seen) + 1000)), true);
  assert.equal(db.rows()[0].last_seen, seen, 'the same UTC day: left as it was');
  // the next day: moved
  const tomorrow = new Date(Date.parse(seen) + 86400000);
  assert.equal(await other.touch(k, tomorrow), true);
  assert.equal(db.rows()[0].last_seen, tomorrow.toISOString());
  assert.equal(await other.touch(k, tomorrow), false, 'and cached for that day');
});

test('last_seen at a game\'s start: once a day, no write when the day is already written; best effort, the game going on whatever D1 does', async t => {
  const db = fakeD1(), env = environment(db);
  const k = await playerKey('test secret', 'g-2');
  const player = env.COMMANDER_PLAYER.get(k);
  await call(player, 'signin', { sub: 'g-2', name: 'B', email: 'b@example.com', terms: TERMS_VERSION, updates: false });
  await registry(db).put(k, await player.get());
  const reg = accounts(db);
  const ports = sessionPorts({ s: settings(env), player, budget: env.COMMANDER_BUDGET.get(), seen: () => reg.touch(k) });
  const settle = () => new Promise(r => setTimeout(r, 20));
  assert.equal((await ports.hello({ resume: false })).ok, true);
  await settle();
  assert.ok(db.rows()[0].last_seen, 'seen at its first game');
  const before = db.log.length;
  assert.equal((await ports.hello({ resume: false })).ok, true);
  assert.equal((await ports.hello({ resume: true })).ok, true);
  await settle();
  assert.equal(db.log.length, before, 'the same day: no write');
  // D1 down: the game starts all the same
  const down = fakeD1({ fail: () => true });
  const ports2 = sessionPorts({ s: settings(env), player, budget: env.COMMANDER_BUDGET.get(), seen: () => registry(down).touch(k) });
  assert.equal((await ports2.hello({ resume: false })).ok, true);
  await settle();
});

test('the last_seen column: added to a table made before it, its rows kept; on a table that has it, the ALTER changes nothing', async () => {
  // a table as the live one was made, before last_seen
  const old = fakeD1();
  old.sql.exec(`CREATE TABLE accounts (key TEXT PRIMARY KEY, name TEXT, email TEXT, first_signup TEXT, last_signin TEXT,
    updates INTEGER NOT NULL DEFAULT 0, terms_version TEXT, terms_at TEXT, status TEXT, requested_at TEXT, approved_at TEXT)`);
  old.sql.exec(`INSERT INTO accounts (key, name, email, updates) VALUES ('${'a'.repeat(64)}', 'A', 'a@example.com', 1)`);
  const at = new Date('2026-12-16T10:00:00Z');
  assert.equal(await registry(old).touch('a'.repeat(64), at), true);
  assert.deepEqual([old.rows()[0].name, old.rows()[0].updates, old.rows()[0].last_seen], ['A', 1, at.toISOString()]);
  // a table made with it (SCHEMA): the ALTER refused as a duplicate, quietly; the write goes on
  const fresh = fakeD1();
  fresh.sql.exec(SCHEMA);
  fresh.sql.exec(`INSERT INTO accounts (key, name, email) VALUES ('${'b'.repeat(64)}', 'B', 'b@example.com')`);
  assert.equal(await registry(fresh).touch('b'.repeat(64), at), true);
  assert.equal(fresh.rows()[0].last_seen, at.toISOString());
  assert.ok(fresh.log.includes('ALTER TABLE accounts'), 'tried, and refused as a duplicate');
  // a second isolate on the old table, now altered: the same
  assert.equal(await registry(old).touch('a'.repeat(64), new Date('2026-12-17T10:00:00Z')), true);
  assert.equal(old.rows()[0].last_seen, '2026-12-17T10:00:00.000Z');
});
