// Cloudflare Access's token on every request, checked in the Worker (the staging Worker's, staging.js: defense in depth
// behind the Access application on its hostname). Access adds `Cf-Access-Jwt-Assertion` to each request it lets through
// (a page, an API call, a WebSocket's upgrade), an RS256 JWT signed by the team's keys, published at
// https://<team>.cloudflareaccess.com/cdn-cgi/access/certs. Checked here with WebCrypto alone: the signature against
// those keys (kept as long as their Cache-Control says, an hour without one, a minute at least and a day at most; a
// key that will not import is skipped, the others kept), `aud` holding the application's AUD tag, `iss` the team's
// address, `exp` not past and `nbf` (when there) not in the future. The team and the tag are vars (ACCESS_TEAM_DOMAIN,
// ACCESS_AUD): without either, nothing passes. Nothing is logged.
export const HEADER = 'Cf-Access-Jwt-Assertion';
const SKEW = 60; // seconds of clock difference allowed either way
const MAX_TOKEN = 16 * 1024;
// keys kept without a max-age; at least (max-age=0 must not mean a fetch on every request); at most
const TTL = 3600 * 1000, MIN_TTL = 60 * 1000, MAX_TTL = 24 * 3600 * 1000;
const BACKOFF = 30000; // after a failed fetch of the keys, this long before the next
const REFETCH = 60000; // a token naming a key not in the cache refetches at most this often (a made-up kid cannot make every request fetch)

export class AccessError extends Error {}
const no = (why) => { throw new AccessError(why); };

const dec = new TextDecoder();
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const part = (s) => { try { return JSON.parse(dec.decode(unb64url(s))); } catch { return no('malformed token'); } };

/** The team's address from ACCESS_TEAM_DOMAIN (`team.cloudflareaccess.com`, with or without https://), or null. */
export function teamOrigin(domain) {
  const host = String(domain ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/+$/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(host) ? `https://${host}` : null;
}

/**
 * A verifier for the team at `domain` and the application `aud`: `verify(token)` gives the token's claims or throws
 * AccessError. `fetch` and `now` (ms) are for the tests. Keys are cached per verifier (one per isolate).
 */
export function accessVerifier({ domain, aud, fetch: get = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  const iss = teamOrigin(domain), certs = iss && `${iss}/cdn-cgi/access/certs`;
  let cache = null, loaded = -Infinity, failedAt = -Infinity, loading = null;
  const load = () => (loading ??= (async () => {
    try {
      const res = await get(certs);
      if (!res.ok) no('no Access keys');
      const { keys = [] } = await res.json();
      const map = new Map();
      for (const k of Array.isArray(keys) ? keys : []) {
        if (k?.kty !== 'RSA' || typeof k.kid !== 'string' || (k.alg && k.alg !== 'RS256')) continue;
        try {
          map.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true },
            { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
        } catch { /* (one key that will not import: the others still serve) */ }
      }
      const age = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
      loaded = now();
      cache = { keys: map, until: loaded + Math.min(Math.max(age ? Number(age[1]) * 1000 : TTL, MIN_TTL), MAX_TTL) };
      return cache;
    } catch (e) {
      failedAt = now();
      throw e;
    } finally {
      loading = null;
    }
  })());
  async function key(kid) {
    let c = cache;
    if (!c || c.until <= now()) {
      // (expired: fetched again, but after a failure not before BACKOFF; meanwhile keys within MAX_TTL still serve)
      const usable = c && now() - loaded < MAX_TTL ? c : null;
      if (now() - failedAt < BACKOFF) c = usable ?? no('no Access keys');
      else c = await load().catch((e) => { if (usable) return usable; throw e; });
    } else if (!c.keys.has(kid) && now() - loaded > REFETCH && now() - failedAt >= BACKOFF) {
      c = await load().catch(() => c); // (a key newer than the cache: Access rotates them)
    }
    return c.keys.get(kid) ?? null;
  }
  return async function verify(token) {
    if (!iss || typeof aud !== 'string' || !aud.trim()) no('Access is not configured');
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN) no('no token');
    const [h, p, s, extra] = token.split('.');
    if (!h || !p || !s || extra !== undefined) no('malformed token');
    const head = part(h);
    if (head?.alg !== 'RS256' || typeof head.kid !== 'string') no('not RS256');
    const k = await key(head.kid);
    if (!k) no('unknown key');
    let sig;
    try { sig = unb64url(s); } catch { no('malformed token'); }
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, sig, new TextEncoder().encode(h + '.' + p)))) no('bad signature');
    const c = part(p), t = now() / 1000;
    if (!c || typeof c !== 'object') no('malformed token');
    const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!auds.includes(aud.trim())) no('wrong audience');
    if (c.iss !== iss) no('wrong issuer');
    if (typeof c.exp !== 'number' || c.exp + SKEW < t) no('expired');
    if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf - SKEW > t)) no('not yet valid');
    return c;
  };
}

let current = null;
/** Whether `req` carries a valid Access token for `env`'s team and application (one verifier per isolate and setting). */
export async function accessAllowed(req, env) {
  const domain = env.ACCESS_TEAM_DOMAIN || '', aud = env.ACCESS_AUD || '';
  if (!teamOrigin(domain) || !aud.trim()) return false;
  if (current?.domain !== domain || current?.aud !== aud) current = { domain, aud, verify: accessVerifier({ domain, aud }) };
  try { await current.verify(req.headers.get(HEADER)); return true; } catch { return false; }
}
