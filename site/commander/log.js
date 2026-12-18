// The commander's diagnostic lines for Workers observability (`wrangler tail`, the dashboard): one line each,
// `commander <event> k=v ...`. Never the player's words, a name, an email, a Google id, an address, a key or a token:
// the player at most as `p`, the first 8 hex digits of the player key (itself an HMAC of the Google id); free text (an
// error's message, a close reason) redacted (scrub.js `redact`, the traces' policy too: credentials, IP addresses, emails,
// phone numbers) and cut short.
import { redact } from './scrub.js';

/** Free text fit for a log line: redacted, printable, at most `n` characters. */
export function clean(t, n = 160) {
  return redact(String(t ?? '')).replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}

/** The player as a log may name them: the player key's first 8 hex digits, or '-' (checked here, so logged as it is). */
export const who = (key) => ({ tag: typeof key === 'string' && /^[0-9a-f]{64}$/.test(key) ? key.slice(0, 8) : '-' });

/** An error as log fields: its name and its message, cleaned. */
export const errorFields = (e) => ({ error: clean(e?.name ?? typeof e, 40), message: clean(e?.message ?? e, 200) });

/** One line: `commander <event> k=v ...` (numbers, booleans and null as they are; text cleaned and quoted). */
export function logLine(event, fields = {}, level = 'log') {
  const parts = Object.entries(fields).filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === 'number' || typeof v === 'boolean' || v === null ? v : JSON.stringify(v?.tag ?? clean(v))}`);
  try { console[level](`commander ${event}${parts.length ? ' ' + parts.join(' ') : ''}`); } catch { /* no console */ }
}
