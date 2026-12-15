// The live runs' spend ledger: every live run adds its cost (from the Realtime usage events, priced with
// server/realtime.mjs's usageCost: developers.openai.com/api/docs/pricing) to a running total in
// target/voice/spend.json, and stops hard once the total reaches the cap ($10, the owner's) or the run's own cap.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SPEND_FILE = 'target/voice/spend.json';
export const TOTAL_CAP = 10;

export class Spend {
  constructor({ file = SPEND_FILE, cap = TOTAL_CAP, runCap = Infinity, label = 'run' } = {}) {
    this.file = file;
    this.cap = cap;
    this.runCap = runCap;
    const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { total: 0, runs: [] };
    this.prev = prev;
    this.run = { label, started: new Date().toISOString(), usd: 0, responses: 0 };
    prev.runs.push(this.run);
    this.save();
  }

  get total() { return this.prev.total; }
  get remaining() { return Math.min(this.cap - this.prev.total, this.runCap - this.run.usd); }
  get over() { return this.remaining <= 0; }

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
