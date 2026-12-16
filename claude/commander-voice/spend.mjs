// The live runs' spend ledger: every live run adds its cost (the Realtime usage events and the brain's responses,
// priced with server/realtime.mjs: developers.openai.com/api/docs/pricing) to target/voice/spend.json, per run. A
// runaway guard stops a run at once when this ledger and the commander lab's (read only; the lab reads ours too)
// together reach $45 (the owner's, Dec 16), or when the run reaches its own cap.
//   target/voice/spend.json: {total, runs: [{label, started, usd, responses}]}
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SPEND_FILE = 'target/voice/spend.json';
export const SHARED_FILES = ['/home/mazzucci/projects/ebbfall-commander-lab/target/commander-lab/spend.json'];
export const GUARD = 45;

/** Another ledger's total: its `total`, else the sum of its runs' `usd` (0 when absent or unreadable). */
export function ledgerTotal(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof j.total === 'number') return j.total;
    return (j.runs ?? []).reduce((n, r) => n + (Number(r.usd) || 0), 0);
  } catch { return 0; }
}

export class Spend {
  constructor({ file = SPEND_FILE, guard = GUARD, shared = SHARED_FILES, runCap = Infinity, label = 'run' } = {}) {
    Object.assign(this, { file, guard, shared, runCap });
    const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { total: 0, runs: [] };
    this.prev = prev;
    this.run = { label, started: new Date().toISOString(), usd: 0, responses: 0 };
    prev.runs.push(this.run);
    this.save();
  }

  get total() { return this.prev.total; }
  /** Ours and the shared ledgers' (read fresh: the lab spends at the same time). */
  get everything() { return Math.round((this.prev.total + this.shared.reduce((n, f) => n + ledgerTotal(f), 0)) * 1e6) / 1e6; }
  get cap() { return this.guard; }
  get over() { return this.everything >= this.guard || this.run.usd >= this.runCap; }

  add(usd) {
    this.run.usd = Math.round((this.run.usd + usd) * 1e6) / 1e6;
    this.run.responses++;
    this.prev.total = Math.round((this.prev.total + usd) * 1e6) / 1e6;
    this.save();
    return this.over;
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.prev, null, 1) + '\n');
  }
}
