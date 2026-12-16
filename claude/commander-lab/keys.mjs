// API keys for the lab's model play, each read only from its own file under ~/.config/ebbfall/ (never the
// environment), and handed to the one client that needs it. Nothing here prints, logs or stores a key; `redact` scrubs
// one from any text that may carry it (an HTTP error body, an exception) before that text goes anywhere.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The file each key lives in. */
const FILES = { OPENAI_API_KEY: 'openai.env', BRAINTRUST_API_KEY: 'braintrust.env' };
export const KEY_DIR = join(homedir(), '.config', 'ebbfall');

/** The value of `name` from its file (`NAME=value`, optional `export` and quotes), or null if the file or line is
 *  missing. Errors never carry the file's contents. */
export function loadKey(name, dir = KEY_DIR) {
  const file = FILES[name];
  if (!file) throw Error(`No key file for ${name}`);
  let text;
  try { text = readFileSync(join(dir, file), 'utf8'); } catch { return null; }
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, '$2') || null;
  }
  return null;
}

/** `text` with each secret, and anything shaped like an API key, replaced by [redacted]. */
export function redact(text, ...secrets) {
  let s = String(text ?? '');
  for (const k of secrets) if (k) s = s.split(k).join('[redacted]');
  return s.replace(/\b(?:sk|bt|sess)-[A-Za-z0-9_-]{8,}/g, '[redacted]');
}
