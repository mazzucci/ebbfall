// The commander's spend on model calls, shared by the lab and the voice agent: one append-only ledger outside any
// worktree, `~/.local/state/ebbfall/commander-spend.jsonl`, a JSON line per charge `{at, who, run, usd, model}`, summed on
// read. A line under 4 KB written by one `appendFileSync` is atomic on Linux, so concurrent writers need no lock. A
// ledger that cannot be read (missing, unreadable, a malformed line) stops play: it is never counted as $0.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LEDGER = join(homedir(), '.local', 'state', 'ebbfall', 'commander-spend.jsonl');
export const LIMIT_USD = 45;

/** The ledger's total, or throws why it cannot be read. */
export function ledgerTotal(path = LEDGER) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    throw Error(`spend ledger ${path} cannot be read (${e.code ?? e.message}): play stops rather than count it as $0`);
  }
  let total = 0;
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    let usd;
    try { usd = JSON.parse(line).usd; } catch { usd = NaN; }
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) {
      throw Error(`spend ledger ${path} line ${i + 1} is malformed: play stops rather than guess`);
    }
    total += usd;
  }
  return total;
}

export class Ledger {
  constructor({ path = LEDGER, limit = LIMIT_USD, who = 'lab' } = {}) {
    Object.assign(this, { path, limit, who });
  }
  /** Everything charged, by the lab and the voice agent; throws if the ledger cannot be read. */
  total() { return ledgerTotal(this.path); }
  /** `{ok}` if a call costing up to `next` USD may go, else `{ok: false, why}`. */
  check(next = 0) {
    let total;
    try { total = this.total(); } catch (e) { return { ok: false, why: e.message }; }
    return total + next <= this.limit ? { ok: true, total }
      : { ok: false, why: `spend guard: $${total.toFixed(4)} spent, a call of up to $${next.toFixed(4)} would pass $${this.limit}` };
  }
  /** One charge, appended in a single write. */
  add(run, usd, model) {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify({ at: new Date().toISOString(), who: this.who, run, usd: Math.round(usd * 1e6) / 1e6, model }) + '\n');
  }
}

/** Create the ledger with the spend counted before it existed (once: refuses if the file is there). */
export function migrate(entries, path = LEDGER) {
  mkdirSync(dirname(path), { recursive: true });
  const lines = entries.map(e => JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n').join('');
  appendFileSync(path, lines, { flag: 'wx' });
}
