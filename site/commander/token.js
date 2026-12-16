// The player's key and sign-in cookie, both from COMMANDER_SECRET (WebCrypto HMAC-SHA-256, the Worker's and Node's):
//   key:    hex HMAC(secret, "sub:" + Google's sub): names the player's Durable Object; the sub itself goes nowhere else
//   cookie: `ebc` = base64url(JSON {k: key, g: generation, e: expiry s}) "." base64url(HMAC(secret, "ebc:" + payload)),
//           HttpOnly, Secure, SameSite=Lax, Path=/api/commander, 30 days. Signing out bumps the player's generation (a
//           copy of the old cookie no longer signs in); deleting the player removes the row it names.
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

/** A player's key from Google's `sub`. */
export async function playerKey(secret, sub) { return hex(await hmac(secret, 'sub:' + sub)); }

/** Constant-time equality of two strings. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The cookie's value for player `k` at generation `g`. */
export async function sign(secret, k, g, now = Date.now()) {
  const payload = b64url(enc.encode(JSON.stringify({ k, g, e: Math.floor(now / 1000) + COOKIE_DAYS * 86400 })));
  return payload + '.' + b64url(await hmac(secret, 'ebc:' + payload));
}

/** `{k, g, e}` (key, generation, expiry in s) from a cookie value, or null (unsigned, tampered or expired). */
export async function verify(secret, value, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 512) return null;
  const [payload, mac, extra] = value.split('.');
  if (!payload || !mac || extra !== undefined) return null;
  if (!same(mac, b64url(await hmac(secret, 'ebc:' + payload)))) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    if (typeof o.k !== 'string' || !/^[0-9a-f]{64}$/.test(o.k) || !Number.isInteger(o.g) || !(o.e > now / 1000)) return null;
    return { k: o.k, g: o.g, e: o.e };
  } catch { return null; }
}

/** A sign-in nonce (GET /api/commander/nonce, given to Google's sign-in as its `nonce`, back in the ID token): a random
 *  id and its expiry, signed; good for NONCE_S seconds and once (the player's object records it used, players.js). */
export const NONCE_S = 600;
export async function makeNonce(secret, now = Date.now()) {
  const id = b64url(crypto.getRandomValues(new Uint8Array(16))), exp = Math.floor(now / 1000) + NONCE_S;
  return `${id}.${exp}.${b64url(await hmac(secret, 'nonce:' + id + '.' + exp))}`;
}
/** `{id, exp}` from a nonce made here and not expired, or null. */
export async function checkNonce(secret, value, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const [id, exp, mac, extra] = value.split('.');
  if (!id || !exp || !mac || extra !== undefined || !/^\d+$/.test(exp)) return null;
  if (!same(mac, b64url(await hmac(secret, 'nonce:' + id + '.' + exp)))) return null;
  return Number(exp) > now / 1000 ? { id, exp: Number(exp) } : null;
}

/** The `ebc` cookie's value in a request's Cookie header, or null. */
export function readCookie(req) {
  for (const part of (req.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

/** Set-Cookie for a signed-in player, and for signing out. */
export const setCookie = (value) => `${COOKIE}=${value}; Max-Age=${COOKIE_DAYS * 86400}; Path=${PATH}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = () => `${COOKIE}=; Max-Age=0; Path=${PATH}; HttpOnly; Secure; SameSite=Lax`;
