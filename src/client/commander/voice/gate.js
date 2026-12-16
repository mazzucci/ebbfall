// The command gate: every plan edit from the voice layer or the brain passes here on its way to `planEdit`, so the
// order of speech and edits stays safe.
//
// - Epoch: bumps when the player starts speaking (and on stop and cancel). Work started in an older epoch (a brain
//   request, a tool call) is refused "superseded" when it lands: the player has said something since. Edits already
//   applied stay (a cough never cancels standing orders).
// - Idempotency: each operation carries a key (a request id and the line's index); a key seen before is skipped
//   "duplicate", so a retry can't train ten more Knights. A batch rolled back forgets its keys, so it can be retried.
// - Plan version: counts accepted edits. `editQueue` with a stale `version` is refused whole ("stale"): re-read first.
// - `editQueue` modes: "each" (every line on its own) or "all" (all lines checked by the adapter first, none applied if
//   one is malformed; a sim refusal midway cancels the batch's own inserts again: replaces and cancels already made
//   cannot be undone and are reported).
// - Undo: each order's batch is remembered with how to take it back: its inserts cancelled, its replaces replaced back
//   with the item as it was (the gate keeps the last body it applied for each item). An order that changed no items
//   (a stop, a hand-back) is remembered too, so "cancel that" after it does nothing and says so, instead of undoing
//   the order before.
//
// The game handle is tools.js's: { ctx(), apply(wire) }.
import { adapt } from '../adapter.js';

const OP_INSERT = 2, OP_REPLACE = 3, OP_CANCEL = 4;

export class CommandGate {
  constructor(game) {
    this.game = game;
    this.epoch = 0;
    this.version = 0;
    this.keys = new Set();
    this.batches = [];
    /** The item numbers (`[id, when..., body...]`) last applied for each item id: what a replace is undone to. */
    this.bodies = new Map();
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

  /** Apply one wire edit, keeping the item bodies current; "" or the sim's refusal. */
  applyWire(wire, at, epoch, batch) {
    const why = this.game.apply(wire);
    if (why) return why;
    this.version++;
    this.log.push({ at, epoch, batch, wire: Array.from(wire) });
    if (wire[0] === OP_INSERT || wire[0] === OP_REPLACE) {
      if (wire[0] === OP_REPLACE && wire[2] !== wire[1]) this.bodies.delete(wire[1]);
      this.bodies.set(wire[2], Array.from(wire.slice(2)));
    }
    if (wire[0] === OP_CANCEL) this.bodies.delete(wire[1]);
    return '';
  }

  /**
   * A batch of JSON lines (the text commander's format) at `epoch`.
   * @param {{lines: string[], epoch: number, key: string, version?: number, mode?: 'each'|'all', order?: boolean, at?: number, what?: string}} b
   * @returns {{status: 'ok'|'partial'|'refused'|'superseded'|'stale'|'error', results: string[], items: number[]}}
   */
  editQueue({ lines, epoch, key, version, mode = 'each', order = false, at = 0, what = null }) {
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
    const results = [], items = [], undo = [], keys = [];
    let failed = false, applied = 0;
    for (const [i, { line, r }] of adapted.entries()) {
      const k = `${key}/${i}`;
      if (this.keys.has(k)) { this.stats.duplicates++; results.push(`line ${i + 1} duplicate (already applied)`); continue; }
      if (r.say !== undefined) { results.push(`line ${i + 1}: say lines are not needed`); continue; }
      if (r.error) { this.stats.errors++; failed = true; results.push(`line ${i + 1} error: ${r.error}`); continue; }
      if (mode === 'all' && failed) { results.push(`line ${i + 1} not applied`); continue; }
      // (the adapter's context reads the plan, which earlier lines of this batch changed: adapt again just before)
      const wire = i === 0 ? r.wire : (adapt(line, this.game.ctx()).wire ?? r.wire);
      // (how to take it back: an insert is cancelled; a replace goes back to the item as it was, if the gate saw it)
      const back = wire[0] === OP_INSERT ? { cancel: wire[2] }
        : wire[0] === OP_REPLACE ? { restore: wire[2], to: this.bodies.get(wire[1]) ?? null, was: wire[1] } : null;
      const why = this.applyWire(wire, at, epoch, key);
      if (why) {
        this.stats.refused++;
        failed = true;
        results.push(`line ${i + 1} refused: ${why}`);
        continue;
      }
      this.keys.add(k);
      keys.push(k);
      this.stats.applied++;
      applied++;
      if (back) undo.push(back);
      if (wire[0] === OP_INSERT || wire[0] === OP_REPLACE) items.push(wire[2]);
      results.push(`line ${i + 1} ok`);
    }
    if (mode === 'all' && failed && applied) {
      // take this batch's inserts back out, and forget its keys so a retry of it can apply
      for (const u of undo) if (u.cancel !== undefined && !this.applyWire(Float64Array.from([OP_CANCEL, u.cancel]), at, epoch, key)) this.stats.rolledBack++;
      for (const k of keys) this.keys.delete(k);
      return { status: 'refused', results: [...results, `rolled back: ${items.map(i => '#' + i).join(', ')}`], items: [] };
    }
    if (order && (applied || !failed)) this.batches.push({ key, undo, epoch, what });
    const status = !applied ? (failed ? 'refused' : 'ok') : failed ? 'partial' : 'ok';
    return { status, results, items };
  }

  /** Take the last order back: its inserts cancelled, its replaces restored. Bumps the epoch: its results in flight are
   *  dropped. An order that changed no items is undone as nothing, and says so. */
  cancelLast(at = 0) {
    this.bump('cancel');
    const b = this.batches.pop();
    if (!b) return { status: 'refused', results: ['nothing to cancel'], items: [] };
    if (!b.undo.length) return { status: 'ok', results: [`nothing to undo: the last order${b.what ? ` (${b.what})` : ''} changed no items`], items: [] };
    const out = [], touched = [];
    for (const u of [...b.undo].reverse()) {
      if (u.cancel !== undefined) {
        const why = this.applyWire(Float64Array.from([OP_CANCEL, u.cancel]), at, this.epoch, 'cancel');
        out.push(why ? `#${u.cancel}: ${why}` : `#${u.cancel} cancelled`);
        touched.push(u.cancel);
      } else if (u.to) {
        const why = this.applyWire(Float64Array.from([OP_REPLACE, u.restore, ...u.to]), at, this.epoch, 'cancel');
        out.push(why ? `#${u.restore}: ${why}` : `#${u.was} restored`);
        touched.push(u.was);
      } else out.push(`#${u.was}: changed by an order the gate did not see first; left as it is`);
    }
    return { status: 'ok', results: out, items: touched };
  }

  /** Stop: the plan paused at once (the announced action dropped, plan units stop). Bumps the epoch. Remembered as an
   *  order with nothing to undo. */
  stop(at = 0) {
    this.bump('stop');
    const why = this.applyWire(Float64Array.from([7]), at, this.epoch, 'stop');
    if (!why) this.batches.push({ key: `stop-${this.epoch}`, undo: [], epoch: this.epoch, what: 'stop' });
    return { status: why ? 'refused' : 'ok', results: [why || 'paused'], items: [] };
  }
}
