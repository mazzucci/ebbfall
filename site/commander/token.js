// The player's key, and the sign-in cookie and nonce (WebCrypto HMAC-SHA-256, the Worker's and Node's), from two keys:
//   key:    hex HMAC(COMMANDER_SECRET, "sub:" + Google's sub): names the player's Durable Object; the sub itself goes
//           nowhere else. COMMANDER_SECRET is never rotated: every account's object is named by it.
//   cookie: `ebc` = "v2." base64url(JSON {k: key, g: generation, e: expiry s}) "." base64url(HMAC(COMMANDER_SESSION_KEY,
//           "ebc:v2." + payload)), HttpOnly, Secure, SameSite=Lax, Path=/api/commander, 30 days (COOKIE_DAYS). Signing
//           out bumps the player's generation (a copy of the old cookie no longer signs in); deleting the player removes
//           the row it names. COMMANDER_SESSION_KEY signs cookies and nonces only, so it can be rotated (everyone signs
//           in again; no account is lost).
// The legacy version (v1, no prefix: payload "." HMAC(COMMANDER_SECRET, "ebc:" + payload); nonces likewise) is what a
// Worker without COMMANDER_SESSION_KEY signs, so a deploy without it works as before. Once the key is set, new cookies
// and nonces are v2, and a v1 one is still accepted, checked with COMMANDER_SECRET, until its own expiry (30 days for a
// cookie, ten minutes for a nonce; a v1 cookie claiming a later expiry than a fresh one's is refused): the key's arrival
// signs nobody out. COMMANDER_V1_UNTIL (a date) ends that: past it, beside a session key, no v1 cookie or nonce is
// accepted (whoever holds COMMANDER_SECRET could otherwise mint fresh v1 ones). Set it 30 days after the key, when no
// genuine v1 cookie is left; the v1 branch can then be dropped from the code.
export const COOKIE = 'ebc';
export const COOKIE_DAYS = 30;
const PATH = '/api/commander';

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hex = (bytes) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

const keys = new Map(); // secret -> CryptoKey (one secret per deploy)
async function hmac(secret, text) {
  let k = keys.get(secret);
  if (!k) {
    k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keys.set(secret, k);
  }
  return crypto.subtle.sign('HMAC', k, enc.encode(text));
}

/** A player's key from Google's `sub` (COMMANDER_SECRET's). */
export async function playerKey(secret, sub) { return hex(await hmac(secret, 'sub:' + sub)); }

/**
 * The signing keys from settings (config.js): `session` (COMMANDER_SESSION_KEY, '' while unset) signs v2 cookies and
 * nonces, `legacy` (COMMANDER_SECRET) signs v1 ones while there is no session key and checks them until `v1Until`
 * (COMMANDER_V1_UNTIL, epoch seconds; 0: no end) once there is one. A string stands for COMMANDER_SECRET alone (no
 * session key: v1 only).
 */
export const signingKeys = (s) => ({ session: s.sessionKey || '', legacy: s.secret || '', v1Until: s.v1Until || 0 });
const keysOf = (keys) => (typeof keys === 'string' ? { session: '', legacy: keys, v1Until: 0 }
  : { session: keys?.session || '', legacy: keys?.legacy || '', v1Until: keys?.v1Until || 0 });
/** Whether a v1 cookie or nonce may still be checked: always without a session key; beside one, until v1Until. */
const v1Open = ({ session, legacy, v1Until }, now) => !!legacy && !(session && v1Until && now / 1000 > v1Until);
const V2 = 'v2';

/** Constant-time equality of two strings. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The cookie's value for player `k` at generation `g`: v2 under the session key, v1 under COMMANDER_SECRET without one. */
export async function sign(keys, k, g, now = Date.now()) {
  const { session, legacy } = keysOf(keys);
  const payload = b64url(enc.encode(JSON.stringify({ k, g, e: Math.floor(now / 1000) + COOKIE_DAYS * 86400 })));
  if (session) return `${V2}.${payload}.` + b64url(await hmac(session, `ebc:${V2}.` + payload));
  if (!legacy) throw new Error('no signing key');
  return payload + '.' + b64url(await hmac(legacy, 'ebc:' + payload));
}

/** `{k, g, e, v}` (key, generation, expiry in s, version) from a cookie value, or null (unsigned, tampered, expired, or
 *  of a version no key here checks). */
export async function verify(keys, value, now = Date.now()) {
  const ks = keysOf(keys), { session, legacy } = ks;
  if (typeof value !== 'string' || value.length > 512) return null;
  const parts = value.split('.');
  let payload, mac, v;
  if (parts.length === 3 && parts[0] === V2) {
    [, payload, mac] = parts;
    if (!session || !payload || !mac || !same(mac, b64url(await hmac(session, `ebc:${V2}.` + payload)))) return null;
    v = 2;
  } else if (parts.length === 2) {
    [payload, mac] = parts;
    if (!v1Open(ks, now) || !payload || !mac || !same(mac, b64url(await hmac(legacy, 'ebc:' + payload)))) return null;
    v = 1;
  } else return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    if (typeof o.k !== 'string' || !/^[0-9a-f]{64}$/.test(o.k) || !Number.isInteger(o.g) || !(o.e > now / 1000)) return null;
    // (a v1 cookie beside a session key: only as long as a genuine one, signed at most now, can last)
    if (v === 1 && session && !(o.e <= now / 1000 + COOKIE_DAYS * 86400)) return null;
    return { k: o.k, g: o.g, e: o.e, v };
  } catch { return null; }
}

/**
 * A sign-in nonce (GET /api/commander/nonce, given to Google's sign-in as its `nonce`, back in the ID token), bound to
 * the browser that asked for it: a random `binding` goes to that browser alone in the `ebn` cookie (HttpOnly, Secure,
 * SameSite=Strict, ten minutes), and the nonce's id is the SHA-256 of it; the nonce is the id and its expiry, signed.
 * The sign-in needs the token's nonce and the cookie that hashes to it, unexpired and never used (the player's object
 * records it, players.js): a copied credential signs in nobody, in another browser or later.
 */
export const NONCE_S = 600;
export const NONCE_COOKIE = 'ebn';
const sha = async (text) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
export async function makeNonce(keys, now = Date.now()) {
  const { session, legacy } = keysOf(keys);
  if (!session && !legacy) throw new Error('no signing key');
  const binding = b64url(crypto.getRandomValues(new Uint8Array(32))), id = await sha(binding), exp = Math.floor(now / 1000) + NONCE_S;
  const nonce = session ? `${V2}.${id}.${exp}.${b64url(await hmac(session, `nonce:${V2}.` + id + '.' + exp))}`
    : `${id}.${exp}.${b64url(await hmac(legacy, 'nonce:' + id + '.' + exp))}`;
  return { nonce, binding };
}
/** `{id, exp}` from a nonce made here (v2 under the session key, or v1 under COMMANDER_SECRET, as cookies), not expired,
 *  and bound to `binding` (the browser's `ebn` cookie), or null. */
export async function checkNonce(keys, value, binding, now = Date.now()) {
  const ks = keysOf(keys), { session, legacy } = ks;
  if (typeof value !== 'string' || value.length > 200 || typeof binding !== 'string' || !binding || binding.length > 100) return null;
  const parts = value.split('.'), v2 = parts.length === 4 && parts[0] === V2;
  if (!v2 && parts.length !== 3) return null;
  const [id, exp, mac] = v2 ? parts.slice(1) : parts;
  if (!id || !exp || !mac || !/^\d+$/.test(exp)) return null;
  const key = v2 ? session : v1Open(ks, now) ? legacy : '';
  if (!key || !same(mac, b64url(await hmac(key, (v2 ? `nonce:${V2}.` : 'nonce:') + id + '.' + exp)))) return null;
  if (!v2 && session && !(Number(exp) <= now / 1000 + NONCE_S)) return null; // (as a v1 cookie's: no longer than a fresh one)
  if (!same(id, await sha(binding))) return null;
  return Number(exp) > now / 1000 ? { id, exp: Number(exp) } : null;
}
export const setNonceCookie = (binding) => `${NONCE_COOKIE}=${binding}; Max-Age=${NONCE_S}; Path=${PATH}; HttpOnly; Secure; SameSite=Strict`;
export const clearNonceCookie = () => `${NONCE_COOKIE}=; Max-Age=0; Path=${PATH}; HttpOnly; Secure; SameSite=Strict`;

/** A cookie's value in a request's Cookie header (the `ebc` sign-in cookie by default), or null. */
export function readCookie(req, name = COOKIE) {
  for (const part of (req.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Set-Cookie for a signed-in player, and for signing out. */
export const setCookie = (value) => `${COOKIE}=${value}; Max-Age=${COOKIE_DAYS * 86400}; Path=${PATH}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = () => `${COOKIE}=; Max-Age=0; Path=${PATH}; HttpOnly; Secure; SameSite=Lax`;
