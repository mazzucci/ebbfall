// The lab's spend on model calls: a ledger in target/commander-lab/spend.json (the voice agent's shape: {total, runs:
// [{label, started, usd, responses}]}) and a runaway guard over it plus the voice agent's own ledger, so both count
// against one limit.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const LEDGER = join(root, 'target', 'commander-lab', 'spend.json');
export const VOICE_LEDGER = '/home/mazzucci/projects/ebbfall-voice-commander/target/voice/spend.json';
export const LIMIT_USD = 45;

const read = (path) => {
  if (!existsSync(path)) return { total: 0, runs: [] };
  try { const j = JSON.parse(readFileSync(path, 'utf8')); return { total: Number(j.total) || 0, runs: j.runs ?? [] }; }
  catch { return { total: 0, runs: [], unreadable: true }; }
};

export class Ledger {
  constructor({ path = LEDGER, others = [VOICE_LEDGER], limit = LIMIT_USD } = {}) {
    Object.assign(this, { path, others, limit });
  }
  /** All spend counted against the limit: ours and the others' (read afresh each time). */
  total() {
    return read(this.path).total + this.others.reduce((s, p) => s + read(p).total, 0);
  }
  /** Whether a call costing up to `next` USD may go: false once it would pass the limit. A ledger that cannot be read
   *  stops play (it may hide spend). */
  allows(next = 0) {
    if ([this.path, ...this.others].some(p => read(p).unreadable)) return false;
    return this.total() + next <= this.limit;
  }
  /** A run's entry, created on its first spend. */
  add(label, usd) {
    const j = read(this.path);
    let run = j.runs.find(r => r.label === label);
    if (!run) { run = { label, started: new Date().toISOString(), usd: 0, responses: 0 }; j.runs.push(run); }
    run.usd = Math.round((run.usd + usd) * 1e6) / 1e6;
    run.responses++;
    j.total = Math.round(j.runs.reduce((s, r) => s + r.usd, 0) * 1e6) / 1e6;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify({ total: j.total, runs: j.runs }, null, 1) + '\n');
    return run.usd;
  }
}
