// The commander's diagnostic lines for Workers observability (`wrangler tail`, the dashboard): one line each,
// `commander <event> k=v ...`. Never the player's words, a name, an email, a Google id, an address, a key or a token:
// the player at most as `p`, the first 8 hex digits of the player key (itself an HMAC of the Google id); free text (an
// error's message, a close reason) scrubbed (emails, phone numbers, IP addresses, anything key-like) and cut short.
import { scrub } from './scrub.js';

/** Free text fit for a log line: scrubbed, printable, at most `n` characters. */
export function clean(t, n = 160) {
  // (addresses and keys first: the scrubber would read an address's digits as a phone number)
  const masked = String(t ?? '').replace(/Bearer\s+\S+/gi, 'Bearer [key]').replace(/\b(sk|rk|ek)-[\w*.-]{3,}/g, '[key]')
    .replace(/\*{3,}\w*/g, '[key]').replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '[ip]').replace(/\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}\b/gi, '[ip]');
  return scrub(masked).replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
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
