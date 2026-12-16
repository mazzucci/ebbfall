// The owner-only stage (COMMANDER_ALLOW = "owner", the default): until the commander opens to all, model and mock
// turns run only for the owner, Stelian, so he can test it live first; anyone may still sign in (the flow is tested,
// the row made). The owner is a dashboard secret, COMMANDER_OWNER, never in git (the repo is public): his Google
// account's email, plain or as `sha256:<hex>` of the email lowercased. It is compared, trimmed and case-insensitively,
// with the signed-in player's email (every stored email is verified: sign-in refuses an unverified one). No secret: no
// owner. config says only the mode, never who.

const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** Constant-time equality of two strings. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Whether `email` is the owner's, by the secret `owner` (plain, or `sha256:<hex>`). */
export async function isOwner(owner, email) {
  const o = typeof owner === 'string' ? owner.trim() : '', e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!o || !e) return false;
  const hashed = /^sha256:([0-9a-f]{64})$/i.exec(o);
  if (hashed) return same(hashed[1].toLowerCase(), hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e))));
  return same(o.toLowerCase(), e);
}
