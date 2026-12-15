// The OpenAI key for live voice runs, read in code from its one file (the owner's go-ahead, Dec 15: OpenAI only, this
// file only). It returns the value to the client constructor and nothing else: never printed, logged, written or put
// in an error message. Nothing else under ~/.config/ebbfall is read.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const FILE = join(homedir(), '.config/ebbfall/openai.env');

export function openaiKey() {
  let text;
  try { text = readFileSync(FILE, 'utf8'); } catch { throw Error('openai key: ~/.config/ebbfall/openai.env is not readable'); }
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?OPENAI_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
    if (m) {
      const v = m[1].replace(/^(['"])(.*)\1$/, '$2');
      if (v) return v;
    }
  }
  throw Error('openai key: no OPENAI_API_KEY line in ~/.config/ebbfall/openai.env');
}
