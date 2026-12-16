// The owner-only stage (COMMANDER_ALLOW = "owner", the default): until the commander opens to all, model and mock
// turns run only for the owner, Stelian, so he can test it live first; anyone may still sign in (the flow is tested,
// the row made). The owner is a dashboard secret, COMMANDER_OWNER, never in git (the repo is public): his Google
// account's id as `sub:<id>` (recommended: an email address can change hands while Google still calls it verified),
// or his email, plain or as `sha256:<hex>` of the email lowercased, compared trimmed and case-insensitively (every
// stored email is verified: sign-in refuses an unverified one). No secret: no owner. config says only the mode, never
// who. The rule is checked at every socket's attach and before every frame and turn, so a change of mode reaches live
// games.

const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** Constant-time equality of two strings. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Whether the player (`{email, sub}`, or an email alone) is the owner, by the secret `owner` (`sub:<id>`, an email,
 *  or `sha256:<hex>` of one). */
export async function isOwner(owner, who) {
  const o = typeof owner === 'string' ? owner.trim() : '';
  const { email, sub } = typeof who === 'string' ? { email: who } : (who ?? {});
  if (!o) return false;
  if (/^sub:/i.test(o)) return typeof sub === 'string' && sub.length > 0 && same(o.slice(4).trim(), sub);
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!e) return false;
  const hashed = /^sha256:([0-9a-f]{64})$/i.exec(o);
  if (hashed) return same(hashed[1].toLowerCase(), hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e))));
  return same(o.toLowerCase(), e);
}
