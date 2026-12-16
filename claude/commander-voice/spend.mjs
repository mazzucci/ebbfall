// Live spend: one shared, append-only ledger for both commander harnesses (the lab's and this one), outside any
// worktree: ~/.local/state/ebbfall/commander-spend.jsonl, one JSON line per charge {at, who, run, usd, model}, summed
// on read. A charge is the provider's reported usage priced at the published rates (src/client/commander/voice/server.js,
// openai-brain.mjs: developers.openai.com/api/docs/pricing), or an estimate when a response reported none (aborted
// or failed). The runaway guard stops a run once the sum reaches $45 (the owner's, Dec 16) or the run its own cap.
// A ledger that can't be read (missing, unreadable, a line that doesn't parse) stops the run: it never counts as $0,
// and this code never creates it (the lab's migration does). target/voice/spend.json is only a per-run report.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LEDGER = join(homedir(), '.local/state/ebbfall/commander-spend.jsonl');
export const REPORT_FILE = 'target/voice/spend.json';
export const GUARD = 45;

/** The ledger's sum; throws when it can't be read or a line isn't a charge. */
export function ledgerSum(file = LEDGER) {
  const text = readFileSync(file, 'utf8');
  let sum = 0;
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    const usd = Number(JSON.parse(line).usd);
    if (!Number.isFinite(usd)) throw Error(`spend ledger: line ${i + 1} has no usd`);
    sum += usd;
  }
  return Math.round(sum * 1e6) / 1e6;
}

export class Spend {
  /**
   * @param {object} o  @param {string} o.label the run's name (the ledger's `run`)  @param {number} [o.runCap]
   * @param {string} [o.ledger]  @param {string} [o.report] the local per-run report  @param {number} [o.guard]
   */
  constructor({ label = 'run', runCap = Infinity, ledger = LEDGER, report = REPORT_FILE, guard = GUARD, who = 'voice' } = {}) {
    Object.assign(this, { label, runCap, ledger, report, guard, who });
    this.everything; // (throws now, before any spend, if the ledger can't be read)
    this.run = { label, started: new Date().toISOString(), usd: 0, responses: 0, estimated: 0 };
    this.saveReport();
  }

  /** The shared sum (throws if unreadable). */
  get everything() {
    try { return ledgerSum(this.ledger); } catch (e) { throw Error(`spend ledger unreadable (${this.ledger}): ${e.message.slice(0, 80)}; not running`); }
  }

  get total() { return this.run.usd; }
  get cap() { return this.guard; }

  /** Over the guard or the run's cap; an unreadable ledger is over. */
  get over() {
    try { return this.everything >= this.guard || this.run.usd >= this.runCap; } catch { return true; }
  }

  /** Charge `usd` (a reported cost, or `estimated`); true when the run must stop. */
  add(usd, { model = null, estimated = false } = {}) {
    if (!(usd > 0)) return this.over;
    const line = { at: new Date().toISOString(), who: this.who, run: this.label, usd: Math.round(usd * 1e8) / 1e8, model };
    if (estimated) line.estimated = true;
    // (append only to a ledger that exists: this code never starts a new one, which would read as $0)
    if (!existsSync(this.ledger)) return true;
    try { appendFileSync(this.ledger, JSON.stringify(line) + '\n'); } catch { return true; }
    this.run.usd = Math.round((this.run.usd + usd) * 1e6) / 1e6;
    this.run.responses++;
    if (estimated) this.run.estimated++;
    this.saveReport();
    return this.over;
  }

  /** The local per-run report (not the ledger). */
  saveReport() {
    try {
      const prev = existsSync(this.report) ? JSON.parse(readFileSync(this.report, 'utf8')) : { runs: [] };
      const runs = (prev.runs ?? []).filter(r => !(r.label === this.run.label && r.started === this.run.started));
      mkdirSync(dirname(this.report), { recursive: true });
      writeFileSync(this.report, JSON.stringify({ note: 'per-run report; the ledger is ' + this.ledger, runs: [...runs, this.run] }, null, 1) + '\n');
    } catch { /* a report only */ }
  }
}
