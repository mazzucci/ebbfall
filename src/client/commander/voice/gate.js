// The command gate: every plan edit from the voice layer or the brain passes here on its way to `planEdit`, so the
// order of speech and edits stays safe.
//
// - Epoch: bumps when the player starts speaking (and on stop and cancel). Work started in an older epoch (a brain
//   request, a tool call) is refused "superseded" when it lands: the player has said something since. Edits already
//   applied stay (a cough never cancels standing orders).
// - Idempotency: each operation carries a key (a request id and the line's index); a key seen before is skipped
//   "duplicate", so a retry can't train ten more Knights.
// - Plan version: counts accepted edits. `editQueue` with a stale `version` is refused whole ("stale"): re-read first.
// - `editQueue` modes: "each" (every line on its own) or "all" (all lines checked by the adapter first, none applied if
//   one is malformed; a sim refusal midway cancels the batch's own inserts again: replaces and cancels already made
//   cannot be undone and are reported).
// - Batches: each accepted batch from a player's order is remembered, so `cancelLast` can take its inserts back out.
//
// The game handle is tools.js's: { ctx(), apply(wire) }.
import { adapt } from '../adapter.js';

const OP_INSERT = 2, OP_REPLACE = 3;

export class CommandGate {
  constructor(game) {
    this.game = game;
    this.epoch = 0;
    this.version = 0;
    this.keys = new Set();
    this.batches = [];
    this.stats = { applied: 0, refused: 0, errors: 0, superseded: 0, duplicates: 0, stale: 0, rolledBack: 0 };
    /** Every applied edit: {at, epoch, batch, wire} (the measures' "nothing after a cancel" check reads it). */
    this.log = [];
  }

  /** The player started speaking, stopped the plan, or cancelled: older work is superseded. */
  bump(why) {
    this.epoch++;
    this.lastBump = { epoch: this.epoch, why };
    return this.epoch;
  }

  /**
   * A batch of JSON lines (the text commander's format) at `epoch`.
   * @param {{lines: string[], epoch: number, key: string, version?: number, mode?: 'each'|'all', order?: boolean, at?: number}} b
   * @returns {{status: 'ok'|'partial'|'refused'|'superseded'|'stale'|'error', results: string[], items: number[]}}
   */
  editQueue({ lines, epoch, key, version, mode = 'each', order = false, at = 0 }) {
    if (epoch !== this.epoch) {
      this.stats.superseded++;
      return { status: 'superseded', results: [`superseded: the player spoke since (epoch ${epoch}, now ${this.epoch})`], items: [] };
    }
    if (version !== undefined && version !== this.version) {
      this.stats.stale++;
      return { status: 'stale', results: [`stale: the plan changed (version ${version}, now ${this.version}): read it again`], items: [] };
    }
    const adapted = lines.map(line => ({ line, r: adapt(line, this.game.ctx()) }));
    if (mode === 'all' && adapted.some(a => a.r.error)) {
      this.stats.errors += adapted.filter(a => a.r.error).length;
      return { status: 'error', results: adapted.map((a, i) => a.r.error ? `line ${i + 1} error: ${a.r.error}` : `line ${i + 1} not applied`), items: [] };
    }
    const results = [], items = [], applied = [];
    let failed = false;
    for (const [i, { line, r }] of adapted.entries()) {
      const k = `${key}/${i}`;
      if (this.keys.has(k)) { this.stats.duplicates++; results.push(`line ${i + 1} duplicate (already applied)`); continue; }
      if (r.say !== undefined) { results.push(`line ${i + 1}: say lines are not needed`); continue; }
      if (r.error) { this.stats.errors++; failed = true; results.push(`line ${i + 1} error: ${r.error}`); continue; }
      if (mode === 'all' && failed) { results.push(`line ${i + 1} not applied`); continue; }
      // (the adapter's context reads the plan, which earlier lines of this batch changed: adapt again just before)
      const wire = i === 0 ? r.wire : (adapt(line, this.game.ctx()).wire ?? r.wire);
      const why = this.game.apply(wire);
      if (why) {
        this.stats.refused++;
        failed = true;
        results.push(`line ${i + 1} refused: ${why}`);
        continue;
      }
      this.keys.add(k);
      this.version++;
      this.stats.applied++;
      applied.push(wire);
      this.log.push({ at, epoch, batch: key, wire: Array.from(wire) });
      if (wire[0] === OP_INSERT || wire[0] === OP_REPLACE) items.push(wire[2]);
      results.push(`line ${i + 1} ok`);
    }
    if (mode === 'all' && failed && items.length) {
      // take this batch's inserts back out
      for (const id of items) if (!this.game.apply(Float64Array.from([4, id]))) this.stats.rolledBack++;
      return { status: 'refused', results: [...results, `rolled back: ${items.map(i => '#' + i).join(', ')}`], items: [] };
    }
    if (order && items.length) this.batches.push({ key, items, epoch });
    const status = !applied.length ? (failed ? 'refused' : 'ok') : failed ? 'partial' : 'ok';
    return { status, results, items };
  }

  /** Take the last order's inserted items back out (cancel edits). Bumps the epoch: its results in flight are dropped. */
  cancelLast(at = 0) {
    this.bump('cancel');
    const b = this.batches.pop();
    if (!b) return { status: 'refused', results: ['nothing to cancel'], items: [] };
    const out = [];
    for (const id of b.items) {
      const why = this.game.apply(Float64Array.from([4, id]));
      out.push(why ? `#${id}: ${why}` : `#${id} cancelled`);
      if (!why) { this.version++; this.log.push({ at, epoch: this.epoch, batch: 'cancel', wire: [4, id] }); }
    }
    return { status: 'ok', results: out, items: b.items };
  }

  /** Stop: the plan paused at once (the announced action dropped, plan units stop). Bumps the epoch. */
  stop(at = 0) {
    this.bump('stop');
    const why = this.game.apply(Float64Array.from([7]));
    if (!why) { this.version++; this.log.push({ at, epoch: this.epoch, batch: 'stop', wire: [7] }); }
    return { status: why ? 'refused' : 'ok', results: [why || 'paused'], items: [] };
  }
}
