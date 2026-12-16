// Sign an agent in to the commander on staging (https://staging.ebbfall.com/, site/staging.js; ARCHITECTURE.md
// "Staging") with the staging Worker's fake sign-in, through Cloudflare Access with the agents' service token, and
// keep the session in a Playwright storage state file (the commander's `ebc` cookie; Access sets none for a service
// token). Prints the file's path and who signed in, never a cookie or a credential.
//
//   node tools/staging-signin.mjs [--sub agent] [--name "Staging agent"] [--email agent@example.com] [--out FILE] [--url URL]
//
// The service token comes from ~/.config/ebbfall/staging.env (CF_ACCESS_CLIENT_ID=..., CF_ACCESS_CLIENT_SECRET=...,
// one per line, written by the rotation job), or the environment's variables of those names; STAGING_URL there or
// --url for another address. The state file (default ~/.cache/ebbfall/staging-state.json) is written 0600: it signs
// in as that player for 30 days, so it stays out of the repo and out of logs. Each --sub is its own player (its own
// day's games: COMMANDER_DAILY_GAMES).
//
// A game in a headless browser (playwright-core, as test/e2e): `stagingContext(browser)`, below, and nothing else.
// Access wants the service token on every request to staging, the commander's WebSocket upgrade included, and
// staging's Access organization has strict service token authentication (on for every organization made since
// 2026-10-05, ours on 2026-12-16): Access sets no CF_Authorization cookie for a service token and ignores one sent with
// it, so no cookie can carry the socket. Playwright's route() never sees a WebSocket, so the only way the token reaches
// the upgrade is the context's extraHTTPHeaders, which Chromium puts on every request, to any host. So the context
// lets nothing leave for any other host: every other request is aborted before it is sent (route), every other
// WebSocket closed unopened (routeWebSocket), and service workers blocked (their fetches would pass the routes). The
// state file signs the commander in, so OPTIONS, COMMANDER ON turns it on without Google:
//
//   import { chromium } from 'playwright-core';
//   import { stagingContext } from './tools/staging-signin.mjs';
//   const browser = await chromium.launch();
//   const context = await stagingContext(browser);   // (Playwright's context options as a second argument: viewport, ...)
//   const page = await context.newPage();
//   await page.goto('https://staging.ebbfall.com/');
//   // then as test/e2e/commander.e2e.mjs: a solo game, pause, OPTIONS, [data-k="commander:on"] ("Signed in as ..."),
//   // back to the game, an order in the box; window.endfall.planStatus() and commanderStream() read what it does
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const URL_DEFAULT = 'https://staging.ebbfall.com';
export const ENV_FILE = join(homedir(), '.config', 'ebbfall', 'staging.env');
export const STATE = join(homedir(), '.cache', 'ebbfall', 'staging-state.json');

/** KEY=VALUE lines (# comments, optional quotes, optional `export `), as an object. */
export function parseEnv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** The staging settings: staging.env's, under the environment's. Never printed. */
export function stagingEnv() {
  let file = {};
  try { file = parseEnv(readFileSync(ENV_FILE, 'utf8')); } catch { /* none */ }
  const pick = (k) => process.env[k] || file[k] || '';
  return { clientId: pick('CF_ACCESS_CLIENT_ID'), clientSecret: pick('CF_ACCESS_CLIENT_SECRET'), url: pick('STAGING_URL') };
}

/** The service token's two headers, for every request to staging (Playwright's extraHTTPHeaders). */
export function accessHeaders(e = stagingEnv()) {
  if (!e.clientId || !e.clientSecret) throw new Error(`no CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (in ${ENV_FILE} or the environment)`);
  return { 'CF-Access-Client-Id': e.clientId, 'CF-Access-Client-Secret': e.clientSecret };
}

/** A warning (stderr) before the service token goes to an address that is not staging's (--url, STAGING_URL, `origin`). */
export function warnIfNotStaging(origin, log = console.error) {
  if (new URL(origin).origin !== URL_DEFAULT) log(`staging-signin: warning: ${new URL(origin).origin} is not ${URL_DEFAULT}; Access's service token goes there`);
}

/** Whether `url` (a URL or a string; ws: and wss: as http: and https:) is on `origin`. */
export function onOrigin(url, origin) {
  try {
    const u = new URL(String(url));
    const scheme = { 'ws:': 'http:', 'wss:': 'https:' }[u.protocol] ?? u.protocol;
    return `${scheme}//${u.host}` === new URL(origin).origin;
  } catch { return false; }
}

/**
 * A Playwright context for staging (see the header): the service token on every request (extraHTTPHeaders: the only
 * way it reaches the WebSocket's upgrade), every request and WebSocket to any other host stopped before it leaves,
 * service workers blocked, and the sign-in's state file (when there is one). `options`: Playwright's context options,
 * and `origin`, `state`, `headers` for another address, file or token.
 */
export async function stagingContext(browser, { origin, state = STATE, headers, ...options } = {}) {
  const own = new URL(origin || stagingEnv().url || URL_DEFAULT).origin;
  if (!headers) warnIfNotStaging(own);
  const context = await browser.newContext({
    ...options,
    ...(state && existsSync(state) ? { storageState: state } : {}),
    serviceWorkers: 'block',
    extraHTTPHeaders: { ...options.extraHTTPHeaders, ...(headers ?? accessHeaders()) },
  });
  await context.route((url) => !onOrigin(url, own), (route) => route.abort('blockedbyclient'));
  await context.routeWebSocket((url) => !onOrigin(url, own), (ws) => ws.close({ code: 1008, reason: 'not staging' }));
  return context;
}

/** One Set-Cookie header as a Playwright cookie for `host`. */
export function parseSetCookie(header, host, now = Date.now()) {
  const [pair, ...attrs] = header.split(';');
  const eq = pair.indexOf('=');
  const c = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: host, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
  for (const a of attrs) {
    const [k, v = ''] = a.split('=').map(s => s.trim());
    const key = k.toLowerCase();
    if (key === 'path') c.path = v || '/';
    else if (key === 'max-age') c.expires = Math.floor(now / 1000) + Number(v);
    else if (key === 'expires' && c.expires === -1) { const t = Date.parse(v); if (Number.isFinite(t)) c.expires = Math.floor(t / 1000); }
    else if (key === 'httponly') c.httpOnly = true;
    else if (key === 'secure') c.secure = true;
    else if (key === 'samesite') c.sameSite = { strict: 'Strict', lax: 'Lax', none: 'None' }[v.toLowerCase()] ?? 'Lax';
    else if (key === 'domain' && v) c.domain = v.replace(/^\./, '');
  }
  return c;
}

/** A small cookie jar over fetch: cookies by name (one host), each request with the Access headers and this origin. */
function client(base, headers) {
  const jar = new Map(), host = new URL(base).hostname;
  async function req(path, { method = 'GET', body } = {}) {
    const cookie = [...jar.values()].filter(c => c.value && (c.expires === -1 || c.expires > Date.now() / 1000) && ('/' + path.replace(/^\//, '')).startsWith(c.path))
      .map(c => `${c.name}=${c.value}`).join('; ');
    const res = await fetch(new URL(path, base), {
      method, redirect: 'manual',
      headers: { ...headers, Origin: new URL(base).origin, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const h of res.headers.getSetCookie()) { const c = parseSetCookie(h, host); jar.set(c.name, c); }
    if (res.status >= 300 && res.status < 400) throw new Error(`${method} ${path}: ${res.status}, a redirect (Access refused the service token?)`);
    if (res.status === 403) throw new Error(`${method} ${path}: 403 (Access, or the Worker's own check of Access's token)`);
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status}${data?.error ? ` ${data.error}` : ''}`);
    return data;
  }
  return { req, jar };
}

/** Sign in as `who` on `base`; writes the storage state to `out`. Returns `{player, out}`. */
export async function stagingSignin({ base, headers, who, out = STATE }) {
  const { req, jar } = client(base, headers);
  const config = await req('/api/commander/config');
  if (!config?.enabled) throw new Error('the commander is off on staging (no COMMANDER_SECRET yet?)');
  const { nonce } = await req('/api/commander/nonce');
  const credential = 'fake:' + JSON.stringify({ ...who, nonce });
  await req('/api/commander/signin', { method: 'POST', body: { credential, adult: true, terms: config.termsVersion, updates: false } });
  const { player } = await req('/api/commander/me');
  const cookies = [...jar.values()].filter(c => c.value && c.name !== 'ebn'); // (the nonce's is spent)
  if (!cookies.some(c => c.name === 'ebc')) throw new Error('signed in, but no session cookie came back');
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  writeFileSync(out, JSON.stringify({ cookies, origins: [] }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(out, 0o600);
  return { player, out };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error('usage: node tools/staging-signin.mjs [--sub S] [--name N] [--email E] [--out FILE] [--url URL]');
    o[argv[i].slice(2)] = argv[++i];
  }
  return o;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const o = args(process.argv.slice(2)), e = stagingEnv();
    const base = (o.url || e.url || URL_DEFAULT).replace(/\/+$/, '') + '/';
    warnIfNotStaging(base);
    const sub = o.sub || 'staging-agent';
    const who = { sub, email: o.email || `${sub}@example.com`, name: o.name || 'Staging agent' };
    const { player, out } = await stagingSignin({ base, headers: accessHeaders(e), who, out: o.out || STATE });
    console.log(`signed in on ${new URL(base).origin} as ${player?.name || sub} (sub ${sub}); session in ${out}`);
  } catch (err) {
    console.error('staging-signin: ' + err.message);
    process.exit(1);
  }
}
