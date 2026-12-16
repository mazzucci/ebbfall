// The fake Google sign-in: a made-up credential, `fake:{"sub":"1","email":"a@example.com","name":"A","nonce":N}`, in
// place of a Google ID token (N from GET /api/commander/nonce, as a real sign-in's: good once, with that request's `ebn`
// cookie). Two users only: the local commander server under --fake-google (tools/commander-server.mjs, loopback only)
// and the staging Worker (staging.js, behind Cloudflare Access), for agents. Never the site's Worker: worker.js never
// imports this module, which test/site-staging.test.js checks through worker.js's imports and CI through the bundle
// wrangler would upload (site/bundle-check.mjs: FAKE_SIGNIN_MARKER found in the staging bundle, never in the site's).
import { TokenError } from './commander/google.js';

/** A string found only in this module's code: the bundle check looks for it. */
export const FAKE_SIGNIN_MARKER = 'ebbfall-fake-signin-6d1c3f';

/** Whether `token` is a fake credential (the staging Worker's verifier sends it here, any other to Google's). */
export const isFake = (token) => typeof token === 'string' && token.startsWith('fake:');

/** The fake Google: `fake:` and the claims as JSON; `{sub, email, name, nonce}`, or a TokenError. */
export function fakeVerify(token) {
  if (!isFake(token)) throw new TokenError(`${FAKE_SIGNIN_MARKER}: not a fake credential`);
  let c;
  try { c = JSON.parse(token.slice(5)); } catch { throw new TokenError('malformed fake credential'); }
  if (typeof c?.sub !== 'string' || !c.sub) throw new TokenError('no subject');
  return { sub: c.sub, email: String(c.email ?? ''), name: String(c.name ?? ''), nonce: String(c.nonce ?? '') };
}
