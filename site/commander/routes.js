// The commander's HTTP endpoints under /api/commander/ (ARCHITECTURE.md "Commander", the relay protocol), the same in
// the site's Worker (worker.js, its objects through `workerDeps`) and the Node server (its objects in memory):
//   GET  config     {clientId, termsVersion, termsUrl, privacyUrl, mock, enabled, allow: "owner"|"all", listed, voice,
//                    pingS, silentS, hiddenS, idleS, idleGraceS, gameMaxMin, byeGraceS}
//   GET  nonce      {nonce, expiresIn: 600}: for Google's sign-in (its `nonce`); the ID token must carry it, once
//   POST signin     {credential, adult: true, terms, updates} -> {player} and the cookie (token.js)
//   GET  me         {player}, or 401
//   POST terms      {terms, adult: true} -> {player} (accepting a new version)
//   POST updates    {updates} -> {player}
//   POST signout    clears the cookie (and every copy of it: the player's generation moves on), ends a live game
//   POST bye        {game} as text (sendBeacon on pagehide): the live game stops its calls and waits byeGraceS; 204
//   POST delete     deletes the player's row and counters, ends a live game and its conversation, clears the cookie
//   GET  ws         the game's WebSocket (cookie required): to the player's game object (do.js)
//   POST voice/call a voice call for the live game: the browser's SDP offer (application/sdp) in, OpenAI's answer SDP
//                   and Location (the call id) out (do.js, voice.js); as the socket is checked, and the call guards
// Off (the kill switch, or no COMMANDER_SECRET): everything but config answers 503 `off`; signing out and deleting still
// work under the kill switch while the secret is set. No client id: sign-in answers 503. Nothing here logs.
import { settings } from './config.js';
import { call } from './rpc.js';
import { playerKey, sign, verify, readCookie, setCookie, clearCookie, makeNonce, checkNonce, NONCE_S, NONCE_COOKIE, setNonceCookie, clearNonceCookie } from './token.js';
import { TokenError, googleVerifier } from './google.js';
import { playerView } from './players.js';
import { MESSAGES, CLOSE } from './session.js';
import { isOwner } from './owner.js';
import { registry } from './registry.js';
import { readCapped } from '../body.js';
import { addressKey } from '../../relay/limits.js';

export const PREFIX = '/api/commander/';
const MAX_BODY = 16 * 1024;

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});
const error = (status, code, message) => json(status, { error: code, message });
const off = () => error(503, 'off', MESSAGES.off);

/** A same-origin request: its Origin (sent with every POST and WebSocket) is this site's, scheme, host and port. */
function sameOrigin(req) {
  const origin = req.headers.get('Origin');
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(req.url).origin; } catch { return false; }
}

async function body(req) {
  const raw = await readCapped(req, MAX_BODY).catch(() => null);
  if (raw === null) return null;
  try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

/** At most this many sign-ins (and their nonces) a minute from one address (the binding, where there is one; sockets
 *  need a signed-in player already, and many players share an address behind a carrier's NAT). */
async function limited(req, env) {
  if (!env.COMMANDER_LIMIT) return false;
  const key = addressKey(req.headers.get('CF-Connecting-IP')) || 'unknown';
  return !(await env.COMMANDER_LIMIT.limit({ key })).success;
}

/** The signed-in player: `{key, row}` from the cookie, or null (none, tampered, expired, signed out or deleted). */
export async function signedIn(req, s, deps) {
  const c = await verify(s.secret, readCookie(req));
  if (!c) return null;
  const row = await call(deps.players(c.k), 'get');
  if (!row || row.gen !== c.g) return null;
  return { key: c.k, row, g: c.g, e: c.e };
}

/** The response to a request under PREFIX. `deps`: `{players(key), budget(), verify(token), games(key)?}`. */
export async function commander(req, env, deps) {
  const s = settings(env), path = new URL(req.url).pathname.slice(PREFIX.length);
  const method = req.method;
  if (path === 'config' && (method === 'GET' || method === 'HEAD')) {
    return json(200, { clientId: s.clientId, termsVersion: s.termsVersion, termsUrl: s.termsUrl, privacyUrl: s.privacyUrl, mock: s.mock, enabled: s.enabled,
      allow: s.allow, listed: s.listed, voice: voiceOpen(s, deps), ...s.timing, ...deps.extraConfig }); // (the mode only, never who the owner is)
  }
  if (path === 'ws') return socket(req, env, s, deps);
  if (path === 'voice/call') return voiceCall(req, env, s, deps);
  // a sign-in's nonce: for Google's sign-in (`nonce`), back in its ID token, good once, for ten minutes, and only in
  // this browser (its `ebn` cookie)
  if (path === 'nonce' && method === 'GET') {
    if (!s.secret || s.off) return off();
    if (await limited(req, env)) return error(429, 'busy', 'Too many sign-ins: try again in a minute.');
    const { nonce, binding } = await makeNonce(s.secret);
    return json(200, { nonce, expiresIn: NONCE_S }, { 'Set-Cookie': setNonceCookie(binding) });
  }
  // (own entries only: a path naming an inherited property, "constructor", "__proto__", "toString", is not a route)
  const route = ROUTES.get(path);
  if (!route || method !== (path === 'me' ? 'GET' : 'POST')) return error(404, 'not-found', 'Not found');
  if (method === 'POST' && !sameOrigin(req)) return error(403, 'origin', 'Not from this site');
  const leaving = path === 'signout' || path === 'delete';
  if (!s.secret || (s.off && !leaving)) return off();
  return route(req, env, s, deps);
}

/** A sign-in's answer, whatever it is, clears the nonce's browser cookie (one sign-in per nonce). */
async function signin(req, env, s, deps) {
  const res = await signinAnswer(req, env, s, deps);
  res.headers.append('Set-Cookie', clearNonceCookie());
  return res;
}

async function signinAnswer(req, env, s, deps) {
  if (!s.clientId) return error(503, 'unconfigured', 'Sign-in is not set up yet (no Google client id).');
  if (await limited(req, env)) return error(429, 'busy', 'Too many sign-ins: try again in a minute.');
  const b = await body(req);
  if (!b) return error(400, 'bad-request', 'A JSON body');
  if (b.adult !== true) return error(400, 'adult', 'You must be 18 or older.');
  if (b.terms !== s.termsVersion) return error(400, 'terms', 'Accept the current commander terms.');
  let who;
  try { who = await deps.verify(b.credential); } catch (e) {
    if (e instanceof TokenError) return error(401, 'auth', 'Google sign-in did not check out: try again.');
    throw e;
  }
  // the token must carry a nonce this server made, unexpired and never used: a copied credential signs in nobody again
  const nonce = await checkNonce(s.secret, who.nonce, readCookie(req, NONCE_COOKIE));
  if (!nonce) return error(401, 'auth', 'Google sign-in did not check out: try again.');
  const key = await playerKey(s.secret, who.sub);
  if (!(await call(deps.players(key), 'useNonce', nonce))) return error(401, 'auth', 'That sign-in was used already: sign in again.');
  // (the choice about emails before this sign-in: a write that misses fails the sign-in only when the registry may
  // still say yes against a no given now)
  const before = await call(deps.players(key), 'get').catch(() => null);
  const row = await call(deps.players(key), 'signin', { sub: who.sub, email: who.email, name: who.name, terms: s.termsVersion, updates: b.updates === true });
  // (best effort, the next /me puts it right; new players and those who said no already sign in whatever D1 does)
  if (!(await saved(deps, key, row)) && before?.updates && !row.updates) return unsaved();
  return json(200, { player: playerView(row, s) }, { 'Set-Cookie': setCookie(await sign(s.secret, key, row.gen)) });
}

async function me(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  if (!p) return error(401, 'auth', MESSAGES.auth);
  // (the row made, or put right after a sign-in or terms write that missed, once an isolate; best effort)
  await registryOf(deps).ensure(p.key, p.row).catch(() => {});
  return json(200, { player: playerView(p.row, s) });
}

async function terms(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  if (!p) return error(401, 'auth', MESSAGES.auth);
  const b = await body(req);
  if (!b || b.adult !== true) return error(400, 'adult', 'You must be 18 or older.');
  if (b.terms !== s.termsVersion) return error(400, 'terms', 'Accept the current commander terms.');
  const row = await call(deps.players(p.key), 'accept', { terms: s.termsVersion });
  await saved(deps, p.key, row); // (best effort: new terms never lock a player out; the next /me puts the row right)
  return json(200, { player: playerView(row, s) });
}

async function updates(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  if (!p) return error(401, 'auth', MESSAGES.auth);
  const b = await body(req);
  if (!b || typeof b.updates !== 'boolean') return error(400, 'bad-request', '{updates: true or false}');
  const row = await call(deps.players(p.key), 'setUpdates', { updates: b.updates });
  // (the choice about update emails reaches the registry, or the request fails: an opt-out is never lost)
  if (!(await saved(deps, p.key, row))) return unsaved();
  return json(200, { player: playerView(row, s) });
}

/** The page is leaving (the client's sendBeacon on pagehide): `{game}` as text, at most 64 bytes. The player's live
 *  game, if it is that one, stops its model calls and its voice at once and waits COMMANDER_BYE_GRACE_S for the page
 *  to come back (a hello resumes it), then ends. Always 204: a beacon reads no answer. */
async function bye(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  if (!p || !deps.games) return new Response(null, { status: 204 });
  const raw = await readCapped(req, 64).catch(() => null);
  let game = null;
  try { game = JSON.parse(raw ?? '')?.game; } catch { /* not ours */ }
  if (typeof game === 'string' && /^[0-9a-f]{16}$/.test(game)) {
    await deps.games(p.key).fetch(new Request('https://do/bye', { method: 'POST', body: JSON.stringify({ game }) })).catch(() => {});
  }
  return new Response(null, { status: 204 });
}

async function signout(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  if (p) {
    // (the live game first: should it fail, the cookie still works and signing out again finishes the job)
    await deps.endGame?.(p.key);
    await call(deps.players(p.key), 'signout');
  }
  return json(200, {}, { 'Set-Cookie': clearCookie() });
}

async function remove(req, env, s, deps) {
  const p = await signedIn(req, s, deps);
  // (a cookie that no longer signs in, expired or from before a sign-out elsewhere, deletes nothing: told so)
  if (!p) return error(401, 'auth', 'Sign in again to delete your data.');
  await deps.endGame?.(p.key); // (first, as for signing out: retryable with the same cookie)
  // the registry's row next, in this request: should it fail, nothing else is deleted yet and the player tries again
  try { await registryOf(deps).remove(p.key); } catch { return error(503, 'busy', 'Your data could not be deleted just now: try again.'); }
  await call(deps.players(p.key), 'remove');
  // and again once the player's object is gone: a /me or a sign-in elsewhere in between may have written the row back
  // (tried a few times; then the key handed to the budget object, whose alarm deletes it once D1 takes it: the player's
  // data is deleted, the leftover is ours)
  if (!(await removedAgain(deps, p.key))) {
    const queued = await call(deps.budget(), 'forget', { key: p.key }).then(r => r?.ok).catch(() => false);
    if (!queued) return json(503, { error: 'busy', message: 'Your data is deleted, but our account list could not be updated just now: write to us through Feedback and we will remove it.' }, { 'Set-Cookie': clearCookie() });
  }
  return json(200, {}, { 'Set-Cookie': clearCookie() });
}

/** The registry's row deleted, tried three times: whether it took. */
async function removedAgain(deps, key, waits = [0, 200, 800]) {
  for (const ms of waits) {
    if (ms) await new Promise(r => setTimeout(r, ms));
    try { await registryOf(deps).remove(key); return true; } catch { /* again */ }
  }
  return false;
}

/**
 * Who may open the game's socket: `{key}`, or `{code, message}` (auth, off, busy). Shared with the Node server, which
 * holds its sockets itself.
 */
export async function socketAuth(req, env, s = settings(env), deps) {
  if (!s.enabled) return { code: 'off', message: MESSAGES.off };
  if (!sameOrigin(req)) return { code: 'auth', message: 'Not from this site.' };
  const p = await signedIn(req, s, deps);
  if (!p) return { code: 'auth', message: MESSAGES.auth };
  if (p.row.terms.version !== s.termsVersion) return { code: 'terms', message: MESSAGES.terms };
  // the owner-only stage, at every attach (a reconnect to a live game included)
  if (s.allow !== 'all' && !(await isOwner(s.owner, p.row))) return { code: 'notopen', message: MESSAGES.notopen };
  return { key: p.key, g: p.g, e: p.e };
}

async function socket(req, env, s, deps) {
  if (req.headers.get('Upgrade') !== 'websocket') return error(426, 'upgrade', 'A WebSocket');
  const a = await socketAuth(req, env, s, deps);
  if (a.code) return refusedSocket(a);
  const headers = new Headers(req.headers);
  headers.set('X-Commander-Player', a.key); // (the Worker's own: any the client sent is overwritten)
  headers.set('X-Commander-Sign-In', `${a.g}.${a.e}`);
  return deps.games(a.key).fetch(new Request(req.url, { headers }));
}

/**
 * A voice call for the player's live game: checked as the game's socket is (on, this origin, signed in, the terms, the
 * owner-only stage), then the call guards (model calls on, a cap above 0, OpenAI's key: the voice is always paid),
 * then rate-limited with the sign-ins; the SDP offer then goes to the player's game object, which makes the call.
 */
/** Whether a voice call may start here (config's `voice`, for the client's toggle): the commander on, the voice's switch,
 *  the model-call guards and its key, on the site's Worker (the Node server has no game objects). The player's own
 *  checks (sign-in, owner-only, the day's spend) still come at the call. */
const voiceOpen = (s, deps) => s.enabled && s.voice.allowed && !!deps.games;
async function voiceCall(req, env, s, deps) {
  if (req.method !== 'POST') return error(404, 'not-found', 'Not found');
  if (!(req.headers.get('Content-Type') || '').startsWith('application/sdp')) return error(415, 'bad-request', 'An SDP offer (application/sdp).');
  const a = await socketAuth(req, env, s, deps);
  if (a.code) return error(a.code === 'off' ? 503 : a.code === 'notopen' ? 403 : 401, a.code, a.message);
  if (!s.voice.allowed) return error(503, 'off', 'Voice is switched off for now.');
  if (!deps.games) return error(503, 'off', "Voice runs on the site's Worker only.");
  if (await limited(req, env)) return error(429, 'busy', 'Too many calls: try again in a minute.');
  const sdp = await readCapped(req, 32 * 1024).catch(() => null);
  if (!sdp) return error(400, 'bad-request', 'An SDP offer, at most 32 KB.');
  return deps.games(a.key).fetch(new Request('https://do/voice', { method: 'POST', body: sdp,
    headers: { 'Content-Type': 'application/sdp', 'X-Commander-Player': a.key, 'X-Commander-Sign-In': `${a.g}.${a.e}` } }));
}

/** A refusal the client can read: the socket opened, the error said, the socket closed. */
function refusedSocket({ code, message }) {
  if (typeof WebSocketPair === 'undefined') return error(code === 'off' ? 503 : 401, code, message); // (Node: no pair)
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.send(JSON.stringify({ t: 'error', code, message }));
  server.close(4000 + (CLOSE[code] ?? CLOSE.auth), code);
  return new Response(null, { status: 101, webSocket: client });
}

let verifier = null, accountsOf = null;
/** The registry over this deploy's D1 binding, kept per isolate (its rows made sure of, once). */
const accounts = (db) => { if (!accountsOf || accountsOf.db !== db) accountsOf = { db, reg: registry(db ?? null) }; return accountsOf.reg; };
/** The Worker's objects: each player's, the budget, each player's game; Google's keys cached per isolate. */
export function workerDeps(env) {
  const s = settings(env);
  if (verifier?.clientId !== s.clientId) verifier = { clientId: s.clientId, verify: googleVerifier({ clientId: s.clientId }) };
  return {
    players: (key) => env.COMMANDER_PLAYER.get(env.COMMANDER_PLAYER.idFromName(key)),
    budget: () => env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')),
    games: (key) => env.COMMANDER_GAME.get(env.COMMANDER_GAME.idFromName(key)),
    // (signed out or deleted: the live game closed and its conversation deleted)
    endGame: (key) => env.COMMANDER_GAME.get(env.COMMANDER_GAME.idFromName(key)).fetch(new Request('https://do/close', { method: 'POST' })),
    registry: accounts(env.COMMANDER_ACCOUNTS),
    verify: (token) => verifier.verify(token),
  };
}

/** The POST routes and `me`, by path: a Map, so only these names route. */
const ROUTES = new Map([['signin', signin], ['me', me], ['terms', terms], ['updates', updates], ['signout', signout], ['delete', remove], ['bye', bye]]);

/** The account registry (registry.js) of these deps; one that does nothing without a binding. */
const noRegistry = registry(null);
const registryOf = (deps) => deps.registry ?? noRegistry;
/** The player's row written to the registry: whether it took. */
async function saved(deps, key, row) {
  try { await registryOf(deps).put(key, row); return true; } catch { return false; }
}
const unsaved = () => error(503, 'busy', 'Your account could not be saved just now: try again.');
