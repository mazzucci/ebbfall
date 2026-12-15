// The commander's spending: one global Durable Object (named 'global') holding this UTC month's spend in USD, summed
// from each model reply's usage at the model's prices (model.js), against COMMANDER_MONTHLY_USD (0: every model call
// refused); and the kill switch, COMMANDER_OFF (the whole feature off). Like TrainingBudget, one small record. The mock
// costs nothing and is not counted. A check comes before each model call and the spend after it, so calls already in
// flight when the cap is reached may pass it by their own cost (cents).
import { serve } from './rpc.js';
import { settings } from './config.js';

const month = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);

export class CommanderBudget {
  constructor(state, env) { this.storage = state.storage; this.env = env || {}; }
  fetch(req) { return serve(this, req, ['check', 'spend', 'status']); }

  async spent() {
    const r = await this.storage.get('month');
    return r?.month === month() ? r : { month: month(), usd: 0, calls: 0 };
  }

  /** May a model call go out now: `{ok: true}`, or `{ok: false, code: 'off' | 'cap'}`. */
  async check() {
    const s = settings(this.env);
    if (s.off) return { ok: false, code: 'off' };
    const r = await this.spent();
    return r.usd < s.monthlyUsd ? { ok: true } : { ok: false, code: 'cap' };
  }

  /** Add a reply's cost. */
  async spend({ usd }) {
    if (!(usd >= 0) || !Number.isFinite(usd)) return this.spent();
    return this.storage.transaction(async () => {
      const r = await this.spent();
      const next = { month: r.month, usd: r.usd + usd, calls: r.calls + 1 };
      await this.storage.put('month', next);
      return next;
    });
  }

  async status() { const s = settings(this.env); return { ...(await this.spent()), cap: s.monthlyUsd, off: s.off }; }
}
