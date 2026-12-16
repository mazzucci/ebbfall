// The commander's endpoints (site/commander/routes.js) through the site's Worker, its objects in memory: config, a
// Google sign-in with a token signed by a key made here and served as Google's JWKS, the cookie set, read, cleared and
// outdone by signing out, a stale terms version, delete removing the row, the kill switch and no secret as off, no
// client id as 503. Google's ID token checks (signature, aud, iss, exp, iat), the key cache. The scrubber. And the
// Node server (tools/commander-server.mjs): a fake sign-in and the mock answering over a real WebSocket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import worker from '../site/worker.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage } from '../site/commander/rpc.js';
import { googleVerifier, JWKS_URL, TokenError } from '../site/commander/google.js';
import { playerKey, sign, verify } from '../site/commander/token.js';
import { scrub, gameRecord } from '../site/commander/scrub.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { startCommanderServer } from '../tools/commander-server.mjs';
import { HEADER } from './fixtures/commander-header.js';

const ORIGIN = 'https://ebbfall.com', CLIENT = '123-abc.apps.googleusercontent.com';
const b64url = (b) => Buffer.from(b).toString('base64url');

/** An RSA key pair as Google's would be, `kid` named. */
async function rsaKey(kid) {
  const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.publicKey);
  return { kid, privateKey: k.privateKey, jwk: { kty: 'RSA', kid, alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e } };
}
/** An ID token signed with `key`. */
async function idToken(key, claims = {}, head = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...head }));
  const p = b64url(JSON.stringify({ iss: 'https://accounts.google.com', aud: CLIENT, sub: '1098765', email: 'ada@example.com', email_verified: true,
    name: 'Ada', picture: 'https://example.com/p.png', given_name: 'Ada', iat: now - 10, exp: now + 3600, ...claims }));
  const s = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(h + '.' + p)));
  return `${h}.${p}.${s}`;
}
/** The key the Worker's tests sign with (the Worker keeps Google's keys per isolate, as it should: one key for them all). */
const workerKey = rsaKey('g1');

/** Google's JWKS served by a fake fetch, counting fetches. */
function jwks(keys, maxAge = 3600) {
  const f = async (url) => {
    f.count++;
    assert.equal(url, JWKS_URL);
    return Response.json({ keys: keys.map(k => k.jwk) }, { headers: { 'Cache-Control': `public, max-age=${maxAge}, must-revalidate` } });
  };
  f.count = 0;
  return f;
}

test('ID tokens: a good one gives sub, email and name only; a bad signature, audience, issuer or time is refused', async t => {
  const key = await rsaKey('k1'), other = await rsaKey('k1');
  let now = Date.now();
  const get = jwks([key]), v = googleVerifier({ clientId: CLIENT, fetch: get, now: () => now });
  assert.deepEqual(await v(await idToken(key)), { sub: '1098765', email: 'ada@example.com', name: 'Ada' }, 'every other claim dropped');
  assert.deepEqual(await v(await idToken(key, { iss: 'accounts.google.com' })), { sub: '1098765', email: 'ada@example.com', name: 'Ada' });
  const refused = async (token, why) => assert.rejects(v(token), (e) => e instanceof TokenError && e.message === why, why);
  await refused(await idToken(other), 'bad signature');
  const good = await idToken(key), [h, p, s] = good.split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  await refused(`${h}.${b64url(JSON.stringify({ ...claims, sub: 'someone-else' }))}.${s}`, 'bad signature');
  await refused(await idToken(key, { aud: 'another-client' }), 'wrong audience');
  await refused(await idToken(key, { iss: 'https://evil.example.com' }), 'wrong issuer');
  await refused(await idToken(key, { exp: Math.floor(now / 1000) - 120 }), 'expired');
  await refused(await idToken(key, { iat: Math.floor(now / 1000) + 600 }), 'issued in the future');
  await refused(await idToken(key, { email_verified: false }), 'email not verified');
  await refused(await idToken(key, { email_verified: undefined }), 'email not verified');
  await refused(await idToken(key, { email: undefined }), 'email not verified');
  await refused(await idToken(key, {}, { alg: 'HS256' }), 'not RS256');
  await refused(await idToken(key, {}, { kid: 'nope' }), 'unknown key');
  await refused('a.b', 'malformed token');
  await refused(`${h}.${p}.${s}.x`, 'malformed token');
  assert.rejects(googleVerifier({ clientId: '' })(good), /no client id/);
  // the keys kept for their max-age: one fetch so far (an unknown kid within a minute of it fetches nothing)
  assert.equal(get.count, 1);
  now += 61 * 1000;
  await refused(await idToken(key, {}, { kid: 'nope2' }), 'unknown key');
  assert.equal(get.count, 2, 'an unknown kid a minute on: fetched again (a rotation)');
  await refused(await idToken(key, {}, { kid: 'nope3' }), 'unknown key');
  assert.equal(get.count, 2, 'not again within the minute');
  now += 3601 * 1000;
  await v(await idToken(key, { iat: Math.floor(now / 1000) - 5, exp: Math.floor(now / 1000) + 3600 }));
  assert.equal(get.count, 3, 'fetched again once the max-age passed');
});

test('the cookie: signed, tamper-proof, expiring', async () => {
  const k = await playerKey('secret', 'sub-1');
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.notEqual(k, await playerKey('other secret', 'sub-1'));
  const c = await sign('secret', k, 3);
  assert.deepEqual(await verify('secret', c), { k, g: 3 });
  assert.equal(await verify('other secret', c), null);
  const [p, m] = c.split('.');
  assert.equal(await verify('secret', `${b64url(JSON.stringify({ k, g: 4, e: 9e9 }))}.${m}`), null);
  assert.equal(await verify('secret', c, Date.now() + 31 * 86400 * 1000), null, 'expired after 30 days');
  assert.equal(await verify('secret', p), null);
});

/** The Worker's environment with its commander objects in memory, Google's keys from `get`. */
function environment(over = {}) {
  const players = new Map(), budget = new CommanderBudget({ storage: memoryStorage() }, null);
  const env = {
    COMMANDER_SECRET: 'test secret', COMMANDER_CLIENT_ID: CLIENT, COMMANDER_TERMS_VERSION: TERMS_VERSION, COMMANDER_DAILY_GAMES: '5',
    COMMANDER_MONTHLY_USD: '0', COMMANDER_ALLOW: 'all', ...over, players,
    COMMANDER_PLAYER: { idFromName: k => k, get(k) { if (!players.has(k)) players.set(k, new CommanderPlayer({ storage: memoryStorage() })); return players.get(k); } },
    COMMANDER_BUDGET: { idFromName: k => k, get: () => budget },
    closed: [],
    COMMANDER_GAME: { idFromName: k => k, get: (k) => ({ fetch: async (req) => { env.closed.push([k, new URL(req.url).pathname]); return Response.json(true); } }) },
  };
  budget.env = env;
  return env;
}
const api = (env, path, { method = 'GET', body, cookie, origin = ORIGIN } = {}) => worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, {
  method, headers: { ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), 'CF-Connecting-IP': '192.0.2.7' },
  body: body === undefined ? undefined : JSON.stringify(body),
}), env);
const cookieOf = (res) => /^ebc=([^;]*)/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];

test('sign-in through the Worker: config, the cookie set and read, terms, updates, sign-out and delete', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const env = environment();
  const config = await (await api(env, 'config')).json();
  assert.deepEqual(config, { clientId: CLIENT, termsVersion: TERMS_VERSION, termsUrl: '/docs/terms/commander/', privacyUrl: '/docs/about/#privacy', mock: true, enabled: true, allow: 'all' });
  assert.equal((await api(env, 'me')).status, 401);
  const credential = await idToken(key);
  // the checkboxes and the terms version first
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential, terms: TERMS_VERSION, updates: false } })).status, 400);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: 'old', updates: false } })).status, 400);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: credential + 'x', adult: true, terms: TERMS_VERSION } })).status, 401);
  assert.equal((await api(env, 'signin', { method: 'POST', origin: 'https://evil.example.com', body: { credential, adult: true, terms: TERMS_VERSION } })).status, 403);
  const res = await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: TERMS_VERSION, updates: true } });
  assert.equal(res.status, 200);
  const set = res.headers.get('Set-Cookie');
  assert.match(set, /^ebc=[\w-]+\.[\w-]+; Max-Age=2592000; Path=\/api\/commander; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const player = { name: 'Ada', email: 'ada@example.com', updates: true, termsVersion: TERMS_VERSION, termsCurrent: true, today: { games: 0, limit: 5 } };
  assert.deepEqual(await res.json(), { player });
  // the row: what the terms list, and nothing else of the token
  assert.equal(env.players.size, 1);
  const [[k, obj]] = [...env.players];
  assert.equal(k, await playerKey('test secret', '1098765'), 'named by the HMAC of the sub');
  const row = await obj.get();
  assert.deepEqual(Object.keys(row).sort(), ['adult', 'email', 'gen', 'name', 'signup', 'sub', 'terms', 'today', 'todayUsage', 'updates', 'usage']);
  assert.equal(row.sub, '1098765');
  assert.doesNotMatch(JSON.stringify(row), /picture|given_name|example\.com\/p/);
  const cookie = 'ebc=' + cookieOf(res);
  assert.deepEqual(await (await api(env, 'me', { cookie })).json(), { player });
  // updates off; a new terms version: termsCurrent false until accepted again
  assert.equal((await (await api(env, 'updates', { method: 'POST', cookie, body: { updates: false } })).json()).player.updates, false);
  env.COMMANDER_TERMS_VERSION = 'v2';
  assert.equal((await (await api(env, 'me', { cookie })).json()).player.termsCurrent, false);
  assert.equal((await api(env, 'terms', { method: 'POST', cookie, body: { terms: TERMS_VERSION, adult: true } })).status, 400);
  assert.equal((await (await api(env, 'terms', { method: 'POST', cookie, body: { terms: 'v2', adult: true } })).json()).player.termsCurrent, true);
  // sign-out clears the cookie, and the old cookie no longer signs in
  const out = await api(env, 'signout', { method: 'POST', cookie });
  assert.equal(out.headers.get('Set-Cookie'), 'ebc=; Max-Age=0; Path=/api/commander; HttpOnly; Secure; SameSite=Lax');
  assert.deepEqual(env.closed, [[k, '/close']], 'the live game closed and dropped');
  assert.equal((await api(env, 'me', { cookie })).status, 401);
  // sign in again (the same row), then delete: the row and its counters gone, the cookie cleared
  const again = await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: 'v2' } });
  const cookie2 = 'ebc=' + cookieOf(again);
  assert.equal((await obj.get()).signup, row.signup, 'the same player');
  const del = await api(env, 'delete', { method: 'POST', cookie: cookie2 });
  assert.equal(del.status, 200);
  assert.match(del.headers.get('Set-Cookie'), /^ebc=; Max-Age=0/);
  assert.equal(await obj.get(), null);
  assert.equal(obj.storage.data.size, 0, 'nothing left of the player');
  assert.equal((await api(env, 'me', { cookie: cookie2 })).status, 401);
  assert.equal(env.closed.length, 2, 'delete closes the live game too');
  // a new signup after the delete: a cookie from before it does not sign in
  const third = await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: 'v2' } });
  assert.equal(third.status, 200);
  assert.equal((await api(env, 'me', { cookie: cookie2 })).status, 401, 'the old cookie stays dead');
  assert.equal((await api(env, 'me', { cookie })).status, 401);
  // the WebSocket: refused without a cookie (in Node, as an error response: no WebSocketPair here)
  const ws = await worker.fetch(new Request(`${ORIGIN}/api/commander/ws`, { headers: { Upgrade: 'websocket', Origin: ORIGIN } }), env);
  assert.equal(ws.status, 401);
});

test('off: the kill switch and no secret answer off, no client id refuses sign-in, an object out of reach a 503', async () => {
  for (const over of [{ COMMANDER_OFF: '1' }, { COMMANDER_SECRET: '' }]) {
    const env = environment(over);
    assert.equal((await (await api(env, 'config')).json()).enabled, false);
    for (const [path, method] of [['me', 'GET'], ['signin', 'POST'], ['updates', 'POST']]) {
      const res = await api(env, path, { method, body: method === 'POST' ? {} : undefined });
      assert.equal(res.status, 503, `${path} ${JSON.stringify(over)}`);
      assert.equal((await res.json()).error, 'off');
    }
  }
  // under the kill switch (the secret set), leaving still works
  assert.equal((await api(environment({ COMMANDER_OFF: 'true' }), 'signout', { method: 'POST' })).status, 200);
  const res = await api(environment({ COMMANDER_CLIENT_ID: '' }), 'signin', { method: 'POST', body: { credential: 'x', adult: true, terms: TERMS_VERSION } });
  assert.equal(res.status, 503);
  assert.match((await res.json()).message, /client id/);
  const env = environment();
  env.COMMANDER_PLAYER = { idFromName: () => { throw new Error('gone'); } };
  const cookie = 'ebc=' + await sign('test secret', 'a'.repeat(64), 0);
  assert.equal((await api(env, 'me', { cookie })).status, 503);
  assert.equal((await api(env, 'nope')).status, 404);
});

test('the scrubber: email addresses and phone numbers out, game talk kept', () => {
  assert.equal(scrub('mail me at ada.l+rts@example.co.uk now'), 'mail me at [email] now');
  assert.equal(scrub('ada at gmail dot com'), '[email]');
  assert.equal(scrub('call +1 (617) 555-0142 or 617.555.0142 or 06 12 34 56 78'), 'call [phone] or [phone] or [phone]');
  for (const keep of ['build a barracks at 40,60', 'attack at 3:42', 'train 12 knights', 'hold [42, 117] r 10', 'waves of 20 at 8:30, cap 60', 'game 2026-12-15'])
    assert.equal(scrub(keep), keep);
  const r = gameRecord({ game: GAME_ID, setup: { people: 'kingdom', level: 'easy', map: 8, size: 128, build: 'b', name: 'Ada', email: 'a@b.co' },
    turns: [{ n: 1, at: '0:00', why: 'typed', typed: ['email me a@b.co'], lines: [], reply: [] }], result: 'won' });
  assert.deepEqual(r.turns[0].typed, ['email me [email]']);
  assert.doesNotMatch(JSON.stringify(r), /Ada|a@b\.co/);
});
const GAME_ID = 'fedcba9876543210';

test('the Node server: a fake sign-in, then the mock answering a game over the WebSocket', async t => {
  const server = startCommanderServer({ port: 0, fakeGoogle: true });
  const port = await server.ready;
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}/api/commander/`;
  assert.deepEqual(await (await fetch(base + 'config')).json(), { clientId: 'fake', termsVersion: TERMS_VERSION, termsUrl: '/docs/terms/commander/', privacyUrl: '/docs/about/#privacy', mock: true, enabled: true, allow: 'all', fakeGoogle: true });
  const origin = `http://127.0.0.1:${port}`;
  const signin = await fetch(base + 'signin', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify({
    credential: 'fake:' + JSON.stringify({ sub: 'e2e-1', email: 'tester@example.com', name: 'Tester' }), adult: true, terms: TERMS_VERSION, updates: false }) });
  assert.equal(signin.status, 200);
  const cookie = 'ebc=' + cookieOf(signin);
  assert.equal((await fetch(base + 'signin', { method: 'POST', headers: { Origin: origin }, body: JSON.stringify({ credential: 'not fake', adult: true, terms: TERMS_VERSION }) })).status, 401);
  const open = (headers) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/commander/ws`, { headers });
    const got = [];
    ws.on('message', (d) => { got.push(JSON.parse(d)); ws.emit('got'); });
    ws.on('open', () => resolve({ ws, got }));
    ws.on('error', () => {});
  });
  const until = async (c, pred) => { while (!pred(c.got)) await new Promise(r => c.ws.once('got', r)); };
  // no cookie: told and closed
  const anon = await open({ Origin: origin });
  await until(anon, g => g.length >= 1);
  assert.equal(anon.got[0].code, 'auth');
  const c = await open({ Origin: origin, Cookie: cookie });
  c.ws.send(JSON.stringify({ t: 'hello', proto: 1, build: 'test', game: GAME_ID, people: 'kingdom', level: 'easy', map: 8, size: 128 }));
  await until(c, g => g.some(m => m.t === 'ready'));
  assert.deepEqual(c.got.find(m => m.t === 'ready'), { t: 'ready', mock: true, today: { games: 1, limit: 5 } });
  c.ws.send(JSON.stringify({ t: 'turn', n: 0, at: '0:00', lines: [], header: HEADER, why: 'start' }));
  await until(c, g => g.some(m => m.t === 'done'));
  const lines = c.got.filter(m => m.t === 'line');
  assert.ok(lines.length >= 5 && lines.every(m => m.n === 0));
  assert.match(lines[0].line.say, /^Opening/);
  c.ws.send(JSON.stringify({ t: 'results', n: 0, results: lines.map(m => ({ line: m.line, ok: true })) }));
  c.ws.send(JSON.stringify({ t: 'turn', n: 1, at: '0:20', lines: ['0:20 ! Cottage done'], header: HEADER, why: 'typed', typed: 'stop' }));
  await until(c, g => g.filter(m => m.t === 'done').length >= 2);
  assert.ok(c.got.some(m => m.t === 'line' && m.n === 1 && m.line.op === 'pause'));
  // a second tab: the first is told busy and closed
  const tab = await open({ Origin: origin, Cookie: cookie });
  await until(c, g => g.some(m => m.code === 'busy'));
  tab.ws.close();
  c.ws.close();
});

test('fact (c): from Google only the name, email and sub are kept; the picture and every other claim dropped', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const v = googleVerifier({ clientId: CLIENT, fetch: jwks([key]) });
  assert.deepEqual(Object.keys(await v(await idToken(key, { locale: 'en', hd: 'example.com' }))).sort(), ['email', 'name', 'sub']);
  const env = environment();
  await api(env, 'signin', { method: 'POST', body: { credential: await idToken(key), adult: true, terms: TERMS_VERSION } });
  const stored = JSON.stringify([...[...env.players.values()][0].storage.data.values()]);
  assert.doesNotMatch(stored, /picture|p\.png|given_name/);
});

test('fact (d): the commander logs nothing, so its requests leave no IP beyond Cloudflare\'s own; none is stored', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const logged = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, m, (...a) => logged.push([m, ...a]));
  const IP = '203.0.113.77';
  const env = environment();
  const call = (path, o = {}) => worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, { method: o.method ?? 'GET',
    headers: { Origin: ORIGIN, 'CF-Connecting-IP': IP, ...(o.cookie ? { Cookie: o.cookie } : {}) }, body: o.body && JSON.stringify(o.body) }), env);
  const res = await call('signin', { method: 'POST', body: { credential: await idToken(key), adult: true, terms: TERMS_VERSION } });
  const cookie = 'ebc=' + cookieOf(res);
  await call('config'); await call('me', { cookie });
  await call('signin', { method: 'POST', body: { credential: 'garbage', adult: true, terms: TERMS_VERSION } });
  await worker.fetch(new Request(`${ORIGIN}/api/commander/ws`, { headers: { Upgrade: 'websocket', Origin: ORIGIN, 'CF-Connecting-IP': IP } }), env);
  await call('updates', { method: 'POST', cookie, body: { updates: true } });
  // a game through the session and the objects, the mock answering
  const { Session } = await import('../site/commander/session.js');
  const { sessionPorts } = await import('../site/commander/ports.js');
  const { settings } = await import('../site/commander/config.js');
  const [[, obj]] = [...env.players];
  const s = new Session({ send: () => {}, ports: sessionPorts({ s: settings(env), player: obj, budget: env.COMMANDER_BUDGET.get() }) });
  await s.receive(JSON.stringify({ t: 'hello', proto: 1, build: 'b', game: GAME_ID, people: 'kingdom', level: 'easy', map: 8, size: 128 }));
  await s.receive(JSON.stringify({ t: 'turn', n: 0, at: '0:00', lines: [], header: HEADER, why: 'start' }));
  await s.receive('not json');
  await s.idle();
  await call('signout', { method: 'POST', cookie });
  assert.deepEqual(logged, [], 'nothing logged on any commander path');
  const everything = JSON.stringify([...env.players.values()].flatMap(p => [...p.storage.data.values()]));
  assert.ok(!everything.includes(IP), 'no address stored');
});

test('owner-only through the Worker: config says the mode, never who; an unverified email never signs in, so never matches', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const owner = 'ada@example.com';
  const env = environment({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: owner });
  const res = await api(env, 'config');
  const text = await res.text();
  assert.equal(JSON.parse(text).allow, 'owner');
  assert.ok(!text.includes(owner) && !text.toLowerCase().includes('owner@'), 'the owner never in config');
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: await idToken(key, { email_verified: false }), adult: true, terms: TERMS_VERSION } })).status, 401);
  // anyone may sign in under owner-only (the flow can be tested), the row made
  const other = await api(env, 'signin', { method: 'POST', body: { credential: await idToken(key, { sub: 'other', email: 'bo@example.com' }), adult: true, terms: TERMS_VERSION } });
  assert.equal(other.status, 200);
});
