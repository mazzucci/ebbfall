// Keys for live voice runs, read in code from their own files (the owner's go-ahead, Dec 15 and 16): OPENAI_API_KEY
// from ~/.config/ebbfall/openai.env and BRAINTRUST_API_KEY from ~/.config/ebbfall/braintrust.env, nothing else there.
// Each value goes back to its one caller (the client constructor, the tracer) and nowhere else: never printed, logged,
// written or put in an error message.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIR = join(homedir(), '.config/ebbfall');

function readKey(file, name) {
  let text;
  try { text = readFileSync(join(DIR, file), 'utf8'); } catch { throw Error(`key: ~/.config/ebbfall/${file} is not readable`); }
  for (const line of text.split('\n')) {
    const m = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*?)\\s*$`).exec(line);
    if (m) {
      const v = m[1].replace(/^(['"])(.*)\1$/, '$2');
      if (v) return v;
    }
  }
  throw Error(`key: no ${name} line in ~/.config/ebbfall/${file}`);
}

export const openaiKey = () => readKey('openai.env', 'OPENAI_API_KEY');
export const braintrustKey = () => readKey('braintrust.env', 'BRAINTRUST_API_KEY');
