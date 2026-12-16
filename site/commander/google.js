// Google Sign-In's ID token (a JWT from Google Identity Services) checked here, with WebCrypto alone: its RS256
// signature against Google's published keys (the JWKS, fetched and kept as long as its Cache-Control max-age says),
// `aud` the configured client id, `iss` Google's, `exp` not past, `iat` not in the future. Only `sub`, `email` and
// `name` come out: every other claim is dropped here, never stored or logged.
export const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const SKEW = 60; // seconds of clock difference allowed either way
const MAX_TOKEN = 8 * 1024;

export class TokenError extends Error {}
const no = (why) => { throw new TokenError(why); };

const dec = new TextDecoder();
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const part = (s) => { try { return JSON.parse(dec.decode(unb64url(s))); } catch { return no('malformed token'); } };

/**
 * A verifier for `clientId`. `fetch` and `now` (ms) are for the tests. The keys are cached per verifier (one per Worker
 * isolate) until their max-age passes; a token naming a key not in the cache refetches once (Google rotates keys).
 */
export function googleVerifier({ clientId, fetch: get = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  let cache = null, loaded = -Infinity; // {keys: Map kid -> CryptoKey, until: ms}; when last fetched
  async function load() {
    const res = await get(JWKS_URL);
    if (!res.ok) no('no Google keys');
    const { keys = [] } = await res.json();
    const age = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
    const map = new Map();
    for (const k of keys) {
      if (k.kty !== 'RSA' || !k.kid || (k.alg && k.alg !== 'RS256')) continue;
      map.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    loaded = now();
    cache = { keys: map, until: loaded + (age ? Number(age[1]) * 1000 : 0) };
    return cache;
  }
  async function key(kid) {
    const fresh = !(cache && cache.until > now());
    // (stale keys serve while Google's cannot be fetched)
    let c = fresh ? await load().catch((e) => { if (cache) return cache; throw e; }) : cache;
    // a key newer than the cache (Google rotates them): fetched again, at most once a minute (a made-up kid cannot
    // make every request fetch)
    if (!c.keys.has(kid) && !fresh && now() - loaded > 60000) c = await load();
    return c.keys.get(kid) ?? null;
  }
  /** `{sub, email, name}` from a valid token; throws TokenError otherwise. */
  return async function verify(token) {
    if (!clientId) no('no client id');
    if (typeof token !== 'string' || token.length > MAX_TOKEN) no('malformed token');
    const [h, p, s, extra] = token.split('.');
    if (!h || !p || !s || extra !== undefined) no('malformed token');
    const head = part(h);
    if (!head || typeof head !== 'object' || head.alg !== 'RS256' || typeof head.kid !== 'string') no('not RS256');
    const k = await key(head.kid);
    if (!k) no('unknown key');
    let sig;
    try { sig = unb64url(s); } catch { no('malformed token'); }
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, sig, new TextEncoder().encode(h + '.' + p));
    if (!ok) no('bad signature');
    const c = part(p), t = now() / 1000;
    if (!c || typeof c !== 'object') no('malformed token');
    if (c.aud !== clientId) no('wrong audience');
    if (!ISSUERS.includes(c.iss)) no('wrong issuer');
    if (typeof c.exp !== 'number' || c.exp + SKEW < t) no('expired');
    if (typeof c.iat !== 'number' || c.iat - SKEW > t || c.iat > c.exp) no('issued in the future');
    if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) no('no subject');
    // (a verified email only: every stored email is verified, the owner check compares them; Google sends this flag)
    if (c.email_verified !== true || typeof c.email !== 'string' || !c.email) no('email not verified');
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    return { sub: c.sub, email: str(c.email, 254), name: str(c.name, 100) };
  };
}
