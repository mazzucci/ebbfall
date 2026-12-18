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

/** The game's timing in config (wrangler's defaults). */
const TIMING = { pingS: 20, silentS: 60, hiddenS: 120, idleS: 600, idleGraceS: 60, gameMaxMin: 60, byeGraceS: 30 };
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
  assert.deepEqual(await v(await idToken(key, { nonce: 'n1' })), { sub: '1098765', email: 'ada@example.com', name: 'Ada', nonce: 'n1' }, 'every other claim dropped (the nonce only for the sign-in to check)');
  assert.deepEqual(await v(await idToken(key, { iss: 'accounts.google.com' })), { sub: '1098765', email: 'ada@example.com', name: 'Ada', nonce: '' });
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
  const v = await verify('secret', c);
  assert.deepEqual([v.k, v.g], [k, 3]);
  assert.ok(Math.abs(v.e - (Date.now() / 1000 + 30 * 86400)) < 5, 'its expiry, for the socket');
  assert.equal(await verify('other secret', c), null);
  const [p, m] = c.split('.');
  assert.equal(await verify('secret', `${b64url(JSON.stringify({ k, g: 4, e: 9e9 }))}.${m}`), null);
  assert.equal(await verify('secret', c, Date.now() + 31 * 86400 * 1000), null, 'expired after 30 days');
  assert.equal(await verify('secret', p), null);
});

test('the session key: v2 cookies under COMMANDER_SESSION_KEY, v1 under COMMANDER_SECRET without one, v1 kept to its expiry', async () => {
  const k = await playerKey('secret', 'sub-1'), day = 86400 * 1000, now = Date.now();
  const before = { session: '', legacy: 'secret' }, after = { session: 'session key', legacy: 'secret' };
  const ended = { ...after, v1Until: Math.floor(now / 1000) + 7 * 86400 };
  // no session key: the cookie as before (v1, COMMANDER_SECRET's), and a string means just that
  const v1 = await sign(before, k, 3, now);
  assert.equal(v1.split('.').length, 2);
  assert.equal(v1, await sign('secret', k, 3, now));
  assert.equal((await verify(before, v1, now)).v, 1);
  // the key set: new cookies are v2, signed by it; the v1 one still signs in until its own 30 days are up
  const v2 = await sign(after, k, 3, now);
  assert.match(v2, /^v2\.[\w-]+\.[\w-]+$/);
  assert.deepEqual(await verify(after, v2, now), { k, g: 3, e: Math.floor(now / 1000) + 30 * 86400, v: 2 });
  assert.equal((await verify(after, v1, now + 29 * day)).v, 1, 'a v1 cookie is good to the end of its 30 days');
  assert.equal(await verify(after, v1, now + 30 * day + 1000), null, 'and no longer');
  // a v2 cookie is the session key's alone: not COMMANDER_SECRET's, not a rotated key's, not without the key
  assert.equal(await verify(before, v2, now), null);
  assert.equal(await verify({ session: 'rotated', legacy: 'secret' }, v2, now), null);
  assert.equal(await verify({ session: 'secret', legacy: 'secret' }, v1.replace(/^/, 'v2.'), now), null, 'a v1 cookie relabelled v2');
  assert.equal(await verify(after, v2.slice(3), now), null, 'a v2 cookie with its label cut');
  const [, p2, m2] = v2.split('.');
  assert.equal(await verify(after, `v2.${b64url(JSON.stringify({ k, g: 4, e: 9e9 }))}.${m2}`, now), null);
  assert.equal(await verify(after, `v3.${p2}.${m2}`, now), null);
  // a v1 cookie that claims to outlast any cookie signed now (made with COMMANDER_SECRET after the key was set) is refused
  const far = (await sign(before, k, 3, now + 60 * day));
  assert.ok(await verify(before, far, now), 'without a session key, as before');
  assert.equal(await verify(after, far, now), null);
  // COMMANDER_V1_UNTIL ends v1 beside the key: good before it, refused after, a v2 cookie untouched; no end without a key
  assert.ok(await verify(ended, v1, now + 6 * day));
  assert.equal(await verify(ended, v1, now + 8 * day), null);
  assert.ok(await verify(ended, v2, now + 8 * day));
  assert.ok(await verify({ ...before, v1Until: ended.v1Until }, v1, now + 8 * day), 'without a session key the cut-off means nothing');
});

test('the session key through the Worker: setting it signs nobody out, and rotating it keeps every account', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const env = environment();
  const signin = async () => api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: TERMS_VERSION } });
  const res = await signin();
  const old = 'ebc=' + cookieOf(res);
  assert.equal(old.split('.').length, 2, 'without COMMANDER_SESSION_KEY: a v1 cookie, as before');
  const legacyNonce = (await (await api(env, 'nonce')).json()).nonce;
  assert.equal(legacyNonce.split('.').length, 3, 'and a v1 nonce');
  // the PM sets the key: the v1 cookie still signs in, a new sign-in gets a v2 cookie, the same account
  env.COMMANDER_SESSION_KEY = 'short';
  assert.equal(cookieOf(await signin()).split('.').length, 2, 'a key under 32 characters counts as unset');
  env.COMMANDER_SESSION_KEY = 'the session key, 32 characters or more';
  assert.equal((await api(env, 'me', { cookie: old })).status, 200, 'the v1 cookie still signs in');
  const nonce = (await (await api(env, 'nonce')).json()).nonce;
  assert.match(nonce, /^v2\./, 'nonces are v2');
  const res2 = await signin();
  assert.equal(res2.status, 200);
  const fresh = 'ebc=' + cookieOf(res2);
  assert.match(fresh, /^ebc=v2\./);
  assert.equal(env.players.size, 1, 'the same account (its object named by COMMANDER_SECRET)');
  assert.equal((await api(env, 'me', { cookie: fresh })).status, 200);
  // rotating the key: v2 cookies signed with the old one sign in no more; signing in again finds the same account
  env.COMMANDER_SESSION_KEY = 'a rotated key, 32 characters or more';
  assert.equal((await api(env, 'me', { cookie: fresh })).status, 401);
  assert.equal((await signin()).status, 200);
  assert.equal(env.players.size, 1);
  // COMMANDER_V1_UNTIL past: the old v1 cookie and v1 nonces refused; signing in again still finds the account
  env.COMMANDER_V1_UNTIL = '2026-01-01T00:00:00Z';
  assert.equal((await api(env, 'me', { cookie: old })).status, 401);
  assert.equal((await signin()).status, 200);
  assert.equal(env.players.size, 1);
  delete env.COMMANDER_V1_UNTIL;
  // the key unset again (a rollback): v2 cookies refused, v1 ones as before
  delete env.COMMANDER_SESSION_KEY;
  assert.equal((await api(env, 'me', { cookie: fresh })).status, 401);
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
// (a sign-in's credential from signinToken carries its browser's nonce cookie: sent along, as the browser would)
const api = (env, path, { method = 'GET', body, cookie, origin = ORIGIN } = {}) => {
  const cookies = [cookie, body?.credential?.binding ? `ebn=${body.credential.binding}` : null].filter(Boolean).join('; ');
  return worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, {
    method, headers: { ...(origin ? { Origin: origin } : {}), ...(cookies ? { Cookie: cookies } : {}), 'CF-Connecting-IP': '192.0.2.7' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
};
const cookieOf = (res) => /^ebc=([^;]*)/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];
/** An ID token for a sign-in: carrying a nonce the Worker made (GET nonce), as Google's sign-in does, with the
 *  browser's `ebn` cookie that GET set (as `.binding`: api() sends it). */
async function signinToken(env, key, claims = {}) {
  const res = await api(env, 'nonce');
  const { nonce } = await res.json();
  const binding = /^ebn=([^;]*)/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];
  return Object.assign(new String(await idToken(key, { nonce, ...claims })), { binding }); // (a string, with its cookie)
}

test('sign-in through the Worker: config, the cookie set and read, terms, updates, sign-out and delete', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const env = environment();
  const config = await (await api(env, 'config')).json();
  assert.deepEqual(config, { clientId: CLIENT, termsVersion: TERMS_VERSION, termsUrl: '/docs/terms/commander/', privacyUrl: '/docs/about/#privacy', mock: true, enabled: true, allow: 'all', listed: false, voice: false, ...TIMING });
  assert.equal((await api(env, 'me')).status, 401);
  const credential = await signinToken(env, key);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: await idToken(key), adult: true, terms: TERMS_VERSION } })).status, 401, 'no nonce: refused');
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: await idToken(key, { nonce: 'made.up.here' }), adult: true, terms: TERMS_VERSION } })).status, 401, 'a nonce not made here: refused');
  const elsewhere = await signinToken(env, key);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: String(elsewhere), adult: true, terms: TERMS_VERSION } })).status, 401, 'a real nonce, but not this browser\'s cookie: refused');
  const nonceRes = await api(env, 'nonce');
  assert.match(nonceRes.headers.get('Set-Cookie'), /^ebn=[\w-]{43}; Max-Age=600; Path=\/api\/commander; HttpOnly; Secure; SameSite=Strict$/);
  // the checkboxes and the terms version first
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential, terms: TERMS_VERSION, updates: false } })).status, 400);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: 'old', updates: false } })).status, 400);
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: credential + 'x', adult: true, terms: TERMS_VERSION } })).status, 401);
  assert.equal((await api(env, 'signin', { method: 'POST', origin: 'https://evil.example.com', body: { credential, adult: true, terms: TERMS_VERSION } })).status, 403);
  const res = await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: TERMS_VERSION, updates: true } });
  assert.equal(res.status, 200);
  const [set, nonceGone, more] = res.headers.getSetCookie();
  assert.match(set, /^ebc=[\w-]+\.[\w-]+; Max-Age=2592000; Path=\/api\/commander; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(nonceGone, 'ebn=; Max-Age=0; Path=/api/commander; HttpOnly; Secure; SameSite=Strict', 'the nonce\'s cookie cleared');
  assert.equal(more, undefined);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const player = { name: 'Ada', email: 'ada@example.com', updates: true, termsVersion: TERMS_VERSION, termsCurrent: true, today: { games: 0, limit: 5 } };
  assert.deepEqual(await res.json(), { player });
  // the row: what the terms list, and nothing else of the token
  assert.equal(env.players.size, 1);
  const [[k, obj]] = [...env.players];
  assert.equal(k, await playerKey('test secret', '1098765'), 'named by the HMAC of the sub');
  const row = await obj.get();
  assert.deepEqual(Object.keys(row).sort(), ['adult', 'email', 'gen', 'lastSignin', 'name', 'signup', 'sub', 'terms', 'today', 'todayUsage', 'updates', 'usage']);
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
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential, adult: true, terms: 'v2' } })).status, 401, 'the credential copied: used already');
  const again = await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: 'v2' } });
  const cookie2 = 'ebc=' + cookieOf(again);
  assert.equal((await obj.get()).signup, row.signup, 'the same player');
  const del = await api(env, 'delete', { method: 'POST', cookie: cookie2 });
  assert.equal(del.status, 200);
  assert.match(del.headers.get('Set-Cookie'), /^ebc=; Max-Age=0/);
  assert.equal(await obj.get(), null);
  assert.deepEqual([...obj.storage.data.keys()], ['nonces'], 'nothing left of the player but the used nonces (random ids, until they expire)');
  assert.doesNotMatch(JSON.stringify([...obj.storage.data.values()]), /Ada|ada@example\.com|1098765/);
  assert.equal((await api(env, 'me', { cookie: cookie2 })).status, 401);
  assert.equal(env.closed.length, 2, 'delete closes the live game too');
  // a new signup after the delete: a cookie from before it does not sign in
  const third = await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: 'v2' } });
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
  assert.deepEqual(await (await fetch(base + 'config')).json(), { clientId: 'fake', termsVersion: TERMS_VERSION, termsUrl: '/docs/terms/commander/', privacyUrl: '/docs/about/#privacy', mock: true, enabled: true, allow: 'all', listed: true, voice: false, ...TIMING, fakeGoogle: true });
  const origin = `http://127.0.0.1:${port}`;
  const nonceGot = await fetch(base + 'nonce'), nonceRes = await nonceGot.json(), nonceCookie = nonceGot.headers.getSetCookie()[0].split(';')[0];
  const signin = await fetch(base + 'signin', { method: 'POST', body: JSON.stringify({
    credential: 'fake:' + JSON.stringify({ sub: 'e2e-1', email: 'tester@example.com', name: 'Tester', nonce: nonceRes.nonce }), adult: true, terms: TERMS_VERSION, updates: false }),
    headers: { Origin: origin, Cookie: nonceCookie } });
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
  // (each wait bounded: a message that never comes fails the test, never holds the file open)
  const until = async (c, pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (!pred(c.got)) {
      if (Date.now() > end) throw new Error('timed out waiting for the socket');
      await new Promise(r => { const t = setTimeout(r, 50); c.ws.once('got', () => { clearTimeout(t); r(); }); });
    }
  };
  // no cookie: told and closed
  const anon = await open({ Origin: origin });
  const anonClosed = new Promise(r => anon.ws.on('close', (code) => r(code)));
  await until(anon, g => g.length >= 1);
  assert.equal(anon.got[0].code, 'auth');
  assert.equal(await anonClosed, 4001, 'closed with the refusal\'s own code, as the Worker does');
  const c = await open({ Origin: origin, Cookie: cookie });
  c.ws.send(JSON.stringify({ t: 'hello', proto: 1, build: 'test', game: GAME_ID, people: 'kingdom', level: 'easy', map: 8, size: 128 }));
  await until(c, g => g.some(m => m.t === 'ready'));
  assert.deepEqual(c.got.find(m => m.t === 'ready'), { t: 'ready', mock: true, today: { games: 1, limit: 5 }, turn: 0, seq: 0, resumed: false });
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
  assert.deepEqual(Object.keys(await v(await idToken(key, { locale: 'en', hd: 'example.com' }))).sort(), ['email', 'name', 'nonce', 'sub'], '(the nonce: checked, used once, never kept)');
  const env = environment();
  await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: TERMS_VERSION } });
  const stored = JSON.stringify([...[...env.players.values()][0].storage.data.values()]);
  assert.doesNotMatch(stored, /picture|p\.png|given_name/);
});

test('fact (d): the commander logs nothing about a player, so its requests leave no IP beyond Cloudflare\'s own; none is stored', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const logged = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, m, (...a) => logged.push([m, ...a]));
  const IP = '203.0.113.77';
  const env = environment();
  const call = (path, o = {}) => {
    const cookies = [o.cookie, o.body?.credential?.binding ? `ebn=${o.body.credential.binding}` : null].filter(Boolean).join('; ');
    return worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, { method: o.method ?? 'GET',
      headers: { Origin: ORIGIN, 'CF-Connecting-IP': IP, ...(cookies ? { Cookie: cookies } : {}) }, body: o.body && JSON.stringify(o.body) }), env);
  };
  const res = await call('signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: TERMS_VERSION } });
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
  // (the diagnostic lines, log.js: a bad frame here; never an address, a name, an email, a Google id or a key)
  const lines = logged.map(l => l.slice(1).join(' '));
  for (const line of lines) {
    assert.match(line, /^commander /, line);
    assert.ok(!line.includes(IP) && !line.includes('@') && !line.includes('1098765') && !line.includes(await playerKey('test secret', '1098765')), line);
  }
  assert.deepEqual(lines.map(l => l.split(' ')[1]), ['proto'], 'one line: the bad frame');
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
  assert.equal((await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key, { email_verified: false }), adult: true, terms: TERMS_VERSION } })).status, 401);
  // anyone may sign in under owner-only (the flow can be tested), the row made
  const other = await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key, { sub: 'other', email: 'bo@example.com' }), adult: true, terms: TERMS_VERSION } });
  assert.equal(other.status, 200);
});

test('review 1 and 12: only the routes route (no inherited names, no cookie echoed); the origin must match scheme and all', async () => {
  const env = environment();
  for (const path of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    for (const method of ['GET', 'POST']) {
      const res = await worker.fetch(new Request(`${ORIGIN}/api/commander/${path}`, { method, headers: { Origin: ORIGIN, Cookie: 'ebc=SECRET-COOKIE' } }), env);
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.ok(![...res.headers.values()].some(v => v.includes('SECRET-COOKIE')) && !(await res.text()).includes('SECRET-COOKIE'), `${path}: no cookie echoed`);
    }
  }
  const res = await worker.fetch(new Request(`${ORIGIN}/api/commander/signout`, { method: 'POST', headers: { Origin: 'http://ebbfall.com' } }), env);
  assert.equal(res.status, 403, 'http:// is not this site');
});

test('review 7: nonces are made here, bound to the browser that asked, expire, and are good once', async () => {
  const { makeNonce, checkNonce } = await import('../site/commander/token.js');
  const { nonce: n, binding } = await makeNonce('s');
  assert.ok(await checkNonce('s', n, binding));
  assert.equal(await checkNonce('s', n, (await makeNonce('s')).binding), null, 'another browser\'s cookie');
  assert.equal(await checkNonce('s', n, undefined), null, 'no cookie');
  assert.equal(await checkNonce('other', n, binding), null);
  assert.equal(await checkNonce('s', n, binding, Date.now() + 601 * 1000), null, 'expired after ten minutes');
  assert.equal(await checkNonce('s', n.replace(/^./, c => (c === 'A' ? 'B' : 'A')), binding), null);
  const p = new CommanderPlayer({ storage: memoryStorage() });
  const { id, exp } = await checkNonce('s', n, binding);
  assert.equal(await p.useNonce({ id, exp }), true);
  assert.equal(await p.useNonce({ id, exp }), false);
  // with COMMANDER_SESSION_KEY: v2 nonces, its own; a v1 nonce (made before the key was set) good for its ten minutes
  const keys = { session: 'k2', legacy: 's' };
  const { nonce: n2, binding: b2 } = await makeNonce(keys);
  assert.match(n2, /^v2\./);
  assert.ok(await checkNonce(keys, n2, b2));
  assert.equal(await checkNonce('s', n2, b2), null, 'not COMMANDER_SECRET\'s');
  assert.equal(await checkNonce({ session: 'other', legacy: 's' }, n2, b2), null);
  assert.equal(await checkNonce(keys, n2.slice(3), b2), null, 'its label cut');
  assert.ok(await checkNonce(keys, n, binding), 'a v1 nonce while it lasts');
  assert.equal(await checkNonce(keys, n, binding, Date.now() + 601 * 1000), null);
  const late = await makeNonce('s', Date.now() + 3600 * 1000);
  assert.equal(await checkNonce(keys, late.nonce, late.binding), null, 'a v1 nonce that outlasts a fresh one');
  assert.equal(await checkNonce({ ...keys, v1Until: Math.floor(Date.now() / 1000) - 1 }, n, binding), null, 'past COMMANDER_V1_UNTIL');
});

test('review 13: Google\'s keys: one fetch for concurrent misses, a back-off after a failure, stale keys never past a day', async () => {
  const key = await rsaKey('j1');
  let now = Date.now(), count = 0, down = false;
  const get = async () => { count++; await new Promise(r => setTimeout(r, 5)); if (down) throw new Error('down');
    return Response.json({ keys: [key.jwk] }, { headers: { 'Cache-Control': 'max-age=60' } }); };
  const v = googleVerifier({ clientId: CLIENT, fetch: get, now: () => now });
  const tokens = await Promise.all(Array.from({ length: 5 }, () => idToken(key)));
  await Promise.all(tokens.map(tk => v(tk)));
  assert.equal(count, 1, 'one fetch for five sign-ins at once');
  down = true;
  now += 120 * 1000; // (the max-age past: refetch fails, the keys of two minutes ago serve)
  await v(await idToken(key, { iat: Math.floor(now / 1000) - 5, exp: Math.floor(now / 1000) + 600 }));
  assert.equal(count, 2);
  await v(await idToken(key, { iat: Math.floor(now / 1000) - 5, exp: Math.floor(now / 1000) + 600 }));
  assert.equal(count, 2, 'backed off: no fetch within 30 s of a failure');
  now += 25 * 3600 * 1000;
  await assert.rejects(v(await idToken(key, { iat: Math.floor(now / 1000) - 5, exp: Math.floor(now / 1000) + 600 })), /no Google keys|down/, 'keys a day old never serve (Google down: refused)');
});

test('recheck 1 and 5: a non-owner\'s socket is refused at attach under owner-only; GET nonce is rate-limited', async t => {
  const key = await workerKey, realFetch = globalThis.fetch;
  globalThis.fetch = jwks([key]);
  t.after(() => { globalThis.fetch = realFetch; });
  const { socketAuth } = await import('../site/commander/routes.js');
  const { settings } = await import('../site/commander/config.js');
  const env = environment({ COMMANDER_ALLOW: 'owner', COMMANDER_OWNER: 'sub:not-this-one' });
  const res = await api(env, 'signin', { method: 'POST', body: { credential: await signinToken(env, key), adult: true, terms: TERMS_VERSION } });
  const cookie = 'ebc=' + cookieOf(res);
  const deps = { players: (k) => env.COMMANDER_PLAYER.get(k) };
  const req = new Request(`${ORIGIN}/api/commander/ws`, { headers: { Upgrade: 'websocket', Origin: ORIGIN, Cookie: cookie } });
  assert.equal((await socketAuth(req, env, settings(env), deps)).code, 'notopen');
  env.COMMANDER_ALLOW = 'all';
  assert.ok((await socketAuth(req, env, settings(env), deps)).key, 'under all: attached');
  env.COMMANDER_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await api(env, 'nonce')).status, 429);
});
