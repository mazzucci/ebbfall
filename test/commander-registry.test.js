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

const ORIGIN = 'https://ebbfall.com', CLIENT = '123-abc.apps.googleusercontent.com';
const b64url = (b) => Buffer.from(b).toString('base64url');

/** D1's API over an SQLite database in memory: prepare, bind, batch (a transaction), every statement recorded. */
function fakeD1({ fail = () => false } = {}) {
  const sql = new DatabaseSync(':memory:'), log = [];
  const stmt = (text, args = []) => ({ text, args, bind: (...a) => stmt(text, a) });
  return {
    log, sql,
    prepare: (text) => stmt(text),
    async batch(stmts) {
      for (const s of stmts) log.push(s.text.trim().split(/\s+/).slice(0, 3).join(' '));
      if (fail(stmts)) throw new Error('D1 unavailable');
      sql.exec('BEGIN');
      try { for (const s of stmts) sql.prepare(s.text).run(...s.args); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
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
  const res = await api(env, 'signin', { method: 'POST', cookie: `ebn=${binding}`, body: { credential: await idToken({ nonce, ...claims }), adult: true, terms: TERMS_VERSION, updates } });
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
  for (const s of db.log) assert.match(s, /^(CREATE TABLE IF|INSERT INTO accounts|DELETE FROM accounts)$/, `only writes: ${s}`);
});
