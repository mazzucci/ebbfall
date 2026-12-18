// The staging Worker (site/staging.js, site/wrangler.staging.toml; ARCHITECTURE.md "Staging"): the live site's config
// and Worker never reach it or its fake sign-in; its config (its own hostname, never linked, its approved vars, the rest
// as production's); Cloudflare Access's token checked on every request (site/access.js: a local RSA key and a fake
// certs endpoint); and the staging entry itself: everything refused without Access, the files with the site's headers,
// the fake sign-in beside Google's, the live site's own routes not found. (The bundles wrangler would upload: CI's
// build job, site/bundle-check.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import staging from '../site/staging.js';
import worker from '../site/worker.js';
import { accessVerifier, accessAllowed, teamOrigin, HEADER, AccessError } from '../site/access.js';
import { FAKE_SIGNIN_MARKER, fakeVerify } from '../site/fake-signin.js';
import { TokenError } from '../site/commander/google.js';
import { SECURITY } from '../site/cache.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage } from '../site/commander/rpc.js';
import { TERMS_VERSION } from '../site/commander/terms.js';
import { fakeVerify as serverFakeVerify } from '../tools/commander-server.mjs';
import { parseEnv, parseSetCookie, onOrigin, warnIfNotStaging } from '../tools/staging-signin.mjs';
import { assetsBinding } from './cloudflare-assets.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const PROD = read('../site/wrangler.toml'), STAGING = read('../site/wrangler.staging.toml');
/** A config's [vars], as an object (`KEY = "value"` lines up to the next table). */
function vars(toml) {
  const at = toml.indexOf('\n[vars]');
  assert.ok(at >= 0, 'a [vars] table');
  const rest = toml.slice(at + 7), end = rest.search(/^\[/m);
  return Object.fromEntries([...(end < 0 ? rest : rest.slice(0, end)).matchAll(/^([A-Z_][A-Z0-9_]*) = "([^"]*)"/gm)].map(m => [m[1], m[2]]));
}
const SECRETS = ['COMMANDER_SECRET', 'COMMANDER_SESSION_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'BRAINTRUST_API_KEY', 'COMMANDER_OWNER', 'STAGING_KEY'];

test('the live site never reaches staging: wrangler.toml names neither its entry nor its config, and worker.js imports neither the fake sign-in nor its marker', () => {
  assert.doesNotMatch(PROD, /staging|fake-signin|access\.js/i, 'wrangler.toml');
  assert.match(PROD, /^main = "worker\.js"$/m);
  // every module worker.js reaches through its static imports (relative ones: the bundle's own code)
  const seen = new Set(), todo = [fileURLToPath(new URL('../site/worker.js', import.meta.url))];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    assert.ok(!src.includes(FAKE_SIGNIN_MARKER), `${file} holds the fake sign-in's marker`);
    for (const m of src.matchAll(/(?:^|[\s;])(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]|import\s*\(?\s*['"](\.[^'"]+)['"]/gm)) todo.push(join(dirname(file), m[1] ?? m[2]));
  }
  assert.ok(seen.size > 20, `worker.js's imports walked (${seen.size} modules)`);
  for (const f of ['staging.js', 'fake-signin.js', 'access.js']) {
    assert.ok(![...seen].some(p => p.endsWith(`/site/${f}`)), `worker.js reaches site/${f}`);
  }
});

test('wrangler.staging.toml: ebbfall-staging at staging.ebbfall.com only, every request through the Worker, the commander\'s objects and registry of its own', async () => {
  assert.match(STAGING, /^name = "ebbfall-staging"$/m);
  assert.match(STAGING, /^main = "staging\.js"$/m);
  assert.match(STAGING, /^workers_dev = false$/m);
  assert.match(STAGING, /^preview_urls = false$/m);
  assert.deepEqual([...STAGING.matchAll(/pattern = "([^"]+)"/g)].map(m => m[1]), ['staging.ebbfall.com'], 'one hostname');
  assert.match(STAGING, /\{ pattern = "staging\.ebbfall\.com", custom_domain = true \}/);
  assert.doesNotMatch(STAGING, /zone_name|ebbfall\.com\/\*/, 'no route over the live site');
  assert.match(STAGING, /^run_worker_first = true$/m, 'every request, files too, checked for Access');
  assert.match(STAGING, /^directory = "\.\.\/dist"$/m);
  for (const t of ['kv_namespaces', 'send_email', 'analytics_engine_datasets']) assert.doesNotMatch(STAGING, new RegExp(`\\[\\[${t}\\]\\]`), t);
  // one D1, the registry's, in a database of its own (never the live site's commander-accounts)
  assert.equal([...STAGING.matchAll(/^\[\[d1_databases\]\]$/gm)].length, 1);
  assert.match(STAGING, /\[\[d1_databases\]\]\nbinding = "COMMANDER_ACCOUNTS"\ndatabase_name = "commander-accounts-staging"\ndatabase_id = "9bfcfcb2-47f5-412b-8207-79f22cb747c9"/);
  const SITE_TOML = read('../site/wrangler.toml');
  const prodId = /database_id = "([^"]+)"/.exec(SITE_TOML)?.[1];
  assert.ok(prodId && !STAGING.includes(prodId), 'staging never binds the live registry');
  // the Durable Objects: the classes bound are the entry's exports, and one migration makes them
  const named = [...STAGING.matchAll(/^class_name = "(\w+)"/gm)].map(m => m[1]);
  assert.deepEqual(named, ['CommanderPlayer', 'CommanderBudget', 'CommanderGame']);
  assert.deepEqual(Object.keys(await import('../site/staging.js')).sort(), [...named, 'default'].sort(), 'staging.js exports its handler and those classes only');
  assert.deepEqual(JSON.parse(/^new_sqlite_classes = (\[.*\])$/m.exec(STAGING)[1]), named);
  assert.equal([...STAGING.matchAll(/^\[\[migrations\]\]$/gm)].length, 1);
  const ids = (t) => [...t.matchAll(/^namespace_id = "(\d+)"/gm)].map(m => m[1]);
  assert.deepEqual(ids(STAGING), ['1901']);
  assert.ok(!ids(PROD).includes('1901'), 'the rate limit counted apart from the live site\'s');
});

test('staging\'s vars: the approved ones, Access\'s application, no secret, and every other as the live site\'s', () => {
  const s = vars(STAGING), p = vars(PROD);
  for (const k of SECRETS) assert.doesNotMatch(STAGING, new RegExp(`^\\s*"?${k}"?\\s*=`, 'm'), `${k}: a secret, never a var`);
  const APPROVED = { COMMANDER_MONTHLY_USD: '10', COMMANDER_CALLS: 'on', COMMANDER_ALLOW: 'all', COMMANDER_LISTED: 'on', COMMANDER_VOICE: 'on', COMMANDER_TRACE: 'on', BRAINTRUST_PROJECT: 'ebbfall-commander-staging' };
  for (const [k, v] of Object.entries(APPROVED)) assert.equal(s[k], v, k);
  // the Access application on staging.ebbfall.com (its team's keys and issuer, its AUD tag)
  assert.equal(s.ACCESS_TEAM_DOMAIN, 'twilight-feather-2de9.cloudflareaccess.com');
  assert.equal(s.ACCESS_AUD, '8ebea9026890d064204f3d5b2e633812d327616b17214b11a1dbb0d4a7e4b525');
  assert.equal(teamOrigin(s.ACCESS_TEAM_DOMAIN), 'https://twilight-feather-2de9.cloudflareaccess.com');
  assert.equal(p.ACCESS_TEAM_DOMAIN, undefined);
  for (const [k, v] of Object.entries(p)) {
    if (k in APPROVED) continue;
    assert.equal(s[k], v, `${k}: staging as the live site (add it to site/wrangler.staging.toml with the live value)`);
  }
});

// --- Cloudflare Access's token ---

const TEAM = 'ebbfall-test.cloudflareaccess.com', ISS = `https://${TEAM}`, AUD = 'app-aud-tag', CERTS = `${ISS}/cdn-cgi/access/certs`;
const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const b64url = (b) => Buffer.from(b).toString('base64url');
const newKey = () => crypto.subtle.generateKey({ ...ALG, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']);
const jwk = async (k, kid) => ({ ...(await crypto.subtle.exportKey('jwk', k.publicKey)), kid, alg: 'RS256', use: 'sig' });
// (made once, at the first use: no top-level await, which would register the tests below late)
let made = null;
const setup = () => (made ??= (async () => {
  const keys = { main: await newKey(), other: await newKey() };
  return { keys, body: { keys: [await jwk(keys.main, 'k1')], public_cert: { kid: 'k1', cert: '' }, public_certs: [] } };
})());
const keys = { main: 'main', other: 'other' };
/** An Access token: signed by `key` (the published one by default) under `kid`, these claims over valid ones. */
async function token(claims = {}, { key = keys.main, kid = 'k1' } = {}) {
  const pair = (await setup()).keys[key];
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, sub: 'svc', type: 'app', iat: now, nbf: now, exp: now + 600, ...claims }));
  const sig = await crypto.subtle.sign(ALG.name, pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
/** A certs endpoint: the team's keys (after `before`, any others), counted; `maxAge`: its Cache-Control's. */
function certs({ before = [], maxAge = 600 } = {}) {
  const get = async (url) => {
    get.calls.push(String(url));
    if (String(url) !== CERTS) return new Response('no', { status: 404 });
    const body = (await setup()).body;
    return Response.json({ ...body, keys: [...before, ...body.keys] }, { headers: { 'Cache-Control': `max-age=${maxAge}` } });
  };
  get.calls = [];
  return get;
}

test('Access\'s token: a valid one passes; a wrong audience, issuer or signature, an expiry, a future nbf or none at all fails', async () => {
  const get = certs(), verify = accessVerifier({ domain: TEAM, aud: AUD, fetch: get });
  assert.equal((await verify(await token())).sub, 'svc');
  assert.equal((await verify(await token({ aud: AUD }))).sub, 'svc', 'aud as a string too');
  assert.deepEqual(get.calls, [CERTS], 'the keys fetched once, then kept');
  const now = Math.floor(Date.now() / 1000);
  const refused = {
    'a wrong audience': await token({ aud: ['another-app'] }),
    'a wrong issuer': await token({ iss: 'https://other-team.cloudflareaccess.com' }),
    'another key\'s signature': await token({}, { key: keys.other }),
    'an unknown key': await token({}, { key: keys.other, kid: 'k9' }),
    'an expired token': await token({ exp: now - 120 }),
    'no expiry': await token({ exp: undefined }),
    'a token not valid yet': await token({ nbf: now + 600 }),
    'a tampered body': (await token()).replace(/\.([^.]+)\./, (_, b) => `.${b64url(JSON.stringify({ ...JSON.parse(Buffer.from(b, 'base64url')), sub: 'x' }))}.`),
    'HS256': `${b64url(JSON.stringify({ alg: 'HS256', kid: 'k1' }))}.${b64url('{}')}.${b64url('x')}`,
    'no token': undefined,
    'an empty one': '',
    'garbage': 'a.b',
  };
  for (const [why, t] of Object.entries(refused)) await assert.rejects(verify(t), AccessError, why);
  // misconfigured: nothing passes
  for (const o of [{ domain: '', aud: AUD }, { domain: TEAM, aud: '' }, { domain: 'evil.example.com', aud: AUD }]) {
    await assert.rejects(accessVerifier({ ...o, fetch: certs() })(await token()), AccessError, JSON.stringify(o));
  }
  assert.equal(teamOrigin('https://Ebbfall-Test.cloudflareaccess.com/'), ISS);
  assert.equal(teamOrigin('ebbfall.com'), null);
  // the keys unreachable: refused, not thrown past the check
  const down = accessVerifier({ domain: TEAM, aud: AUD, fetch: async () => new Response('', { status: 500 }) });
  await assert.rejects(down(await token()));
});

test('Access\'s keys: kept for their max-age, fetched again after it or for a newer key (at most once a minute)', async () => {
  let t = Date.now();
  const get = certs(), verify = accessVerifier({ domain: TEAM, aud: AUD, fetch: get, now: () => t });
  await verify(await token());
  t += 30 * 1000;
  await assert.rejects(verify(await token({}, { key: keys.other, kid: 'k2' })), AccessError);
  assert.equal(get.calls.length, 1, 'an unknown key within a minute of the fetch: no refetch');
  t += 60 * 1000;
  await assert.rejects(verify(await token({}, { key: keys.other, kid: 'k2' })), AccessError);
  assert.equal(get.calls.length, 2, 'then fetched again once');
  t += 600 * 1000;
  await verify(await token({ iat: Math.floor(t / 1000), nbf: Math.floor(t / 1000), exp: Math.floor(t / 1000) + 60 }));
  assert.equal(get.calls.length, 3, 'past max-age: fetched again');
});

test('Access\'s keys: one that will not import leaves the others; max-age=0 still keeps them a minute', async () => {
  const bad = [{ kty: 'RSA', kid: 'k0', alg: 'RS256', n: '!!', e: 'AQAB' }, { kty: 'RSA', kid: 'k00', n: 'AQAB' }, null, 'x'];
  assert.equal((await accessVerifier({ domain: TEAM, aud: AUD, fetch: certs({ before: bad }) })(await token())).sub, 'svc');
  let t = Date.now();
  const get = certs({ maxAge: 0 }), verify = accessVerifier({ domain: TEAM, aud: AUD, fetch: get, now: () => t });
  for (let i = 0; i < 5; i++) { await verify(await token()); t += 10 * 1000; }
  assert.equal(get.calls.length, 1, 'five tokens over 50 s: one fetch');
  t += 20 * 1000;
  await verify(await token());
  assert.equal(get.calls.length, 2, 'past the minute: fetched again');
});

// --- the staging entry ---

const ORIGIN = 'https://staging.ebbfall.com';
const PAGE = Buffer.from('<!doctype html><title>Ebbfall</title>');
/** Staging's environment: Access's vars, the commander's objects in memory, a page in the assets. */
function environment(over = {}) {
  const players = new Map(), budget = new CommanderBudget({ storage: memoryStorage() }, null);
  const env = {
    ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD,
    COMMANDER_SECRET: 'staging test secret', COMMANDER_CLIENT_ID: 'client.apps.googleusercontent.com', COMMANDER_TERMS_VERSION: TERMS_VERSION,
    COMMANDER_MONTHLY_USD: '0', COMMANDER_ALLOW: 'all', COMMANDER_LISTED: 'on',
    COMMANDER_PLAYER: { idFromName: k => k, get(k) { if (!players.has(k)) players.set(k, new CommanderPlayer({ storage: memoryStorage() })); return players.get(k); } },
    COMMANDER_BUDGET: { idFromName: k => k, get: () => budget },
    COMMANDER_GAME: { idFromName: k => k, get: () => ({ fetch: async () => Response.json(true) }) },
    ASSETS: assetsBinding((p) => (p === '/' ? PAGE : null), () => 'text/html; charset=utf-8'),
    ...over,
  };
  budget.env = env;
  return env;
}
/** The certs endpoint as the Worker's global fetch, while `fn` runs. */
async function withCerts(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = certs();
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const ask = async (handler, env, path, { method = 'GET', headers = {}, body, access = true } = {}) => handler.fetch(new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { Origin: ORIGIN, 'CF-Connecting-IP': '192.0.2.9', ...(access ? { [HEADER]: typeof access === 'string' ? access : await token() } : {}), ...headers },
}), env);

test('the staging entry refuses everything without a valid Access token, or with Access\'s vars unset', () => withCerts(async () => {
  const paths = ['/', '/api/commander/config', '/api/commander/nonce', '/docs/media/x.mp4', '/nope'];
  for (const over of [{ ACCESS_TEAM_DOMAIN: '' }, { ACCESS_AUD: '' }, { ACCESS_TEAM_DOMAIN: undefined, ACCESS_AUD: undefined }]) {
    for (const path of paths) assert.equal((await ask(staging, environment(over), path)).status, 403, `${path} with ${JSON.stringify(over)}`);
  }
  const env = environment();
  for (const path of paths) assert.equal((await ask(staging, env, path, { access: false })).status, 403, `${path}: no token`);
  assert.equal((await ask(staging, env, '/', { access: await token({ aud: ['other'] }) })).status, 403, 'another application\'s token');
  const ws = await ask(staging, env, '/api/commander/ws', { access: false, headers: { Upgrade: 'websocket' } });
  assert.equal(ws.status, 403, 'the socket\'s upgrade too');
  const res = await ask(staging, env, '/', { access: false });
  for (const [k, v] of Object.entries(SECURITY)) assert.equal(res.headers.get(k), v, `the refusal's ${k}`);
}));

test('the staging entry with Access: the files with the site\'s headers, the Worker\'s answers, the live site\'s own routes not found', () => withCerts(async () => {
  const env = environment();
  const page = await ask(staging, env, '/');
  assert.equal(page.status, 200);
  assert.equal(await page.text(), PAGE.toString());
  for (const [k, v] of Object.entries(SECURITY)) assert.equal(page.headers.get(k), v, k);
  assert.equal(page.headers.get('Cache-Control'), 'no-cache', 'the page\'s, as _headers gives it');
  const lost = await ask(staging, env, '/no-such-page', { headers: { 'Sec-Fetch-Mode': 'navigate' } });
  assert.equal(lost.status, 302, 'not a file: the site\'s Worker (a page load goes to the game)');
  assert.equal(new URL(lost.headers.get('Location')).pathname, '/');
  for (const path of ['/m', '/api/feedback', '/api/training/enroll']) assert.equal((await ask(staging, env, path, { method: 'POST', body: {} })).status, 404, path);
  const config = await (await ask(staging, env, '/api/commander/config')).json();
  assert.equal(config.enabled, true);
  assert.equal(config.listed, true);
  assert.equal(config.fakeGoogle, undefined, 'the page offers Google\'s button: the fake sign-in is for agents\' requests');
  assert.equal(config.staging, undefined, 'no deployed ref named when the deploy gave none');
  const named = await (await ask(staging, { ...env, STAGING_REF: 'commander-characters@1a2b3c4' }, '/api/commander/config')).json();
  assert.equal(named.staging, 'commander-characters@1a2b3c4', 'the Staging workflow\'s deploy names its ref');
}));

test('the commander\'s sign-in on staging takes the fake credential (and Google\'s); the live site\'s Worker refuses it', () => withCerts(async () => {
  const env = environment();
  const signin = async (handler, credential, cookies = '') => {
    const n = await ask(handler, env, '/api/commander/nonce');
    const { nonce } = await n.json();
    const ebn = /^ebn=([^;]*)/.exec(n.headers.get('Set-Cookie') ?? '')?.[1];
    const cred = typeof credential === 'function' ? credential(nonce) : credential;
    return ask(handler, env, '/api/commander/signin', { method: 'POST', headers: { Cookie: [`ebn=${ebn}`, cookies].filter(Boolean).join('; ') },
      body: { credential: cred, adult: true, terms: TERMS_VERSION, updates: false } });
  };
  const fake = (nonce) => 'fake:' + JSON.stringify({ sub: 'agent-1', email: 'agent@example.com', name: 'Staging agent', nonce });
  const res = await signin(staging, fake);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).player.name, 'Staging agent');
  const ebc = /(?:^|, )ebc=([^;]*)/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];
  assert.ok(ebc, 'the session cookie');
  const me = await ask(staging, env, '/api/commander/me', { headers: { Cookie: `ebc=${ebc}` } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).player.email, 'agent@example.com');
  // any other credential goes to Google's verifier (a malformed one: refused before any key is fetched)
  assert.equal((await signin(staging, 'not.a-google.token')).status, 401);
  // the live site's Worker: Google's only
  assert.equal((await signin(worker, fake)).status, 401, 'worker.js never takes a fake credential');
}));

test('the fake sign-in: the local server\'s and staging\'s one verifier; the helper\'s parsing', () => {
  assert.equal(serverFakeVerify, fakeVerify, 'tools/commander-server.mjs uses site/fake-signin.js');
  assert.deepEqual(fakeVerify('fake:{"sub":"1","email":"a@example.com","name":"A","nonce":"n"}'), { sub: '1', email: 'a@example.com', name: 'A', nonce: 'n' });
  for (const t of ['eyJ.x.y', 'fake:{', 'fake:{"sub":""}', 7]) assert.throws(() => fakeVerify(t), TokenError, String(t));
  assert.deepEqual(parseEnv('# rotated\nCF_ACCESS_CLIENT_ID=abc.access\nexport CF_ACCESS_CLIENT_SECRET="s e"\n\nSTAGING_URL = \'https://x\'\n'),
    { CF_ACCESS_CLIENT_ID: 'abc.access', CF_ACCESS_CLIENT_SECRET: 's e', STAGING_URL: 'https://x' });
  const warned = [];
  for (const u of ['https://staging.ebbfall.com/', 'https://staging.ebbfall.com', 'https://staging.example.com/', 'http://staging.ebbfall.com/']) warnIfNotStaging(u, (m) => warned.push(m));
  assert.equal(warned.length, 2, 'a warning for each address but staging\'s own');
  assert.ok(warned.every(m => !/secret|CF_ACCESS/i.test(m)));
  // stagingContext's one origin (its Playwright side: test/e2e/staging-context.e2e.mjs)
  for (const u of ['https://staging.ebbfall.com/', 'wss://staging.ebbfall.com/api/commander/ws', new URL('https://staging.ebbfall.com/x?y')]) assert.equal(onOrigin(u, ORIGIN), true, String(u));
  for (const u of ['http://staging.ebbfall.com/', 'ws://staging.ebbfall.com/', 'https://accounts.google.com/gsi/client', 'https://staging.ebbfall.com.evil.example/', 'https://staging.ebbfall.com:8443/', 'data:text/plain,x', 'nonsense']) assert.equal(onOrigin(u, ORIGIN), false, String(u));
  assert.deepEqual(parseSetCookie('ebc=v1.v2; HttpOnly; Secure; SameSite=Lax; Path=/api/commander; Max-Age=60', 'staging.ebbfall.com', 1000e3),
    { name: 'ebc', value: 'v1.v2', domain: 'staging.ebbfall.com', path: '/api/commander', expires: 1060, httpOnly: true, secure: true, sameSite: 'Lax' });
});

test('accessAllowed: the header from the request, one verifier per setting', () => withCerts(async () => {
  const req = async (t) => new Request(ORIGIN, { headers: t ? { [HEADER]: t } : {} });
  assert.equal(await accessAllowed(await req(await token()), { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD }), true);
  assert.equal(await accessAllowed(await req(await token()), { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'other' }), false);
  assert.equal(await accessAllowed(await req(null), { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD }), false);
  assert.equal(await accessAllowed(await req(await token()), {}), false);
}));
