// The commander's spending: one global Durable Object (named 'global') holding this UTC month's spend in USD against
// COMMANDER_MONTHLY_USD (0: every model call refused; the mock costs nothing and is not counted), and the kill switch,
// COMMANDER_OFF. Every model call reserves a conservative amount first, atomically (the month's spend, plus every
// reservation outstanding, plus this one, must stay within the cap), and settles it with the call's reported cost after,
// by the call's id, once (a settlement repeated changes nothing). A reservation never settled (the object that made the
// call went away) is charged in full after an hour: a call never runs that long, and a lost settlement never frees
// money. One small record, as TrainingBudget's.
//
// It also keeps the account registry's leftovers (registry.js): a player's row DELETE MY DATA could not delete after
// the player's object was gone (D1 down), its key alone (the HMAC key, nothing else) on a list the alarm works through
// until D1 takes every delete, with a back-off; one log line per failure, the key's first 8 hex digits only.
import { serve } from './rpc.js';
import { settings } from './config.js';
import { registry } from './registry.js';

// (one storage key an entry: a `forget` landing while the alarm waits on D1 is never written over)
const RETRY = 'retry:', RETRY_FIRST_MS = 30 * 1000, RETRY_MAX_MS = 3600 * 1000, RETRY_CAP = 10000;

const month = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
const STALE_MS = 3600 * 1000;
const SETTLED_KEPT = 500;

export class CommanderBudget {
  constructor(state, env) { this.storage = state.storage; this.env = env || {}; }
  fetch(req) { return serve(this, req, ['check', 'reserve', 'settle', 'status', 'forget']); }

  /** A registry row to delete, kept until D1 takes it (the alarm tries, at once and then with a back-off). */
  async forget({ key } = {}) {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return { ok: false };
    if (!(await this.storage.get(RETRY + key))) {
      // (a list that long means D1 has been down a long while: refused, loudly, rather than growing without end)
      if ((await this.storage.list({ prefix: RETRY })).size >= RETRY_CAP) {
        console.error(`commander registry retry list full p="${key.slice(0, 8)}" cap=${RETRY_CAP}`);
        return { ok: false, code: 'full' };
      }
      await this.storage.put(RETRY + key, { tries: 0, next: Date.now() });
    }
    await this.storage.setAlarm(Date.now());
    return { ok: true };
  }

  /** The registry's leftovers deleted, each when its time comes; those D1 refuses again tried later (doubling, at most
   *  an hour apart). */
  async alarm() {
    const reg = registry(this.env.COMMANDER_ACCOUNTS ?? null), now = Date.now();
    for (const [name, r] of await this.storage.list({ prefix: RETRY })) {
      if (r.next > now) continue;
      const key = name.slice(RETRY.length);
      try {
        await reg.remove(key);
        await this.storage.delete(name);
      } catch {
        const tries = r.tries + 1;
        await this.storage.put(name, { tries, next: now + Math.min(RETRY_FIRST_MS * 2 ** (tries - 1), RETRY_MAX_MS) });
        console.log(`commander registry delete failed p="${key.slice(0, 8)}" tries=${tries}`);
      }
    }
    // (the next one due; entries forgotten meanwhile set their own alarm)
    const left = [...(await this.storage.list({ prefix: RETRY })).values()];
    if (left.length) await this.storage.setAlarm(Math.min(...left.map(r => r.next)));
  }

  /** The record now: this month's settled spend, the reservations outstanding (stale ones charged), the ids settled. */
  async record() {
    const r = (await this.storage.get('budget')) ?? {};
    const now = Date.now(), out = { month: month(), usd: 0, calls: 0, reserved: r.reserved ?? {}, settled: r.settled ?? [] };
    if (r.month === out.month) { out.usd = r.usd ?? 0; out.calls = r.calls ?? 0; }
    for (const [id, x] of Object.entries(out.reserved)) {
      if (now - x.at > STALE_MS) { out.usd += x.usd; out.calls++; delete out.reserved[id]; out.settled.push(id); }
    }
    out.settled = out.settled.slice(-SETTLED_KEPT);
    return out;
  }

  held(r) { return r.usd + Object.values(r.reserved).reduce((n, x) => n + x.usd, 0); }

  /** May a model call go out now: `{ok: true}`, or `{ok: false, code: 'off' | 'cap'}` (nothing reserved). */
  async check() {
    const s = settings(this.env);
    if (s.off) return { ok: false, code: 'off' };
    return this.held(await this.record()) < s.monthlyUsd ? { ok: true } : { ok: false, code: 'cap' };
  }

  /** Reserve `usd` for call `id` if the cap allows it: `{ok}` or `{ok: false, code}`. */
  async reserve({ id, usd }) {
    const s = settings(this.env);
    if (s.off) return { ok: false, code: 'off' };
    if (typeof id !== 'string' || !id || !(usd >= 0) || !Number.isFinite(usd)) return { ok: false, code: 'cap' };
    return this.storage.transaction(async () => {
      const r = await this.record();
      if (this.held(r) + usd > s.monthlyUsd) { await this.storage.put('budget', r); return { ok: false, code: 'cap' }; }
      r.reserved[id] = { usd, at: Date.now() };
      await this.storage.put('budget', r);
      return { ok: true };
    });
  }

  /** Settle call `id` at its reported cost (0: it never went out); once per id. */
  async settle({ id, usd }) {
    if (typeof id !== 'string' || !id) return this.status();
    const cost = Number.isFinite(usd) && usd >= 0 ? usd : null;
    return this.storage.transaction(async () => {
      const r = await this.record();
      if (!r.settled.includes(id)) {
        const held = r.reserved[id];
        delete r.reserved[id];
        // (no cost given: the reservation stands as the charge)
        const charge = cost ?? held?.usd ?? 0;
        r.usd += charge;
        if (charge > 0) r.calls++;
        r.settled = [...r.settled, id].slice(-SETTLED_KEPT);
        await this.storage.put('budget', r);
      }
      return { month: r.month, usd: r.usd, calls: r.calls };
    });
  }

  async status() {
    const s = settings(this.env), r = await this.record();
    return { month: r.month, usd: r.usd, calls: r.calls, reserved: Object.values(r.reserved).reduce((n, x) => n + x.usd, 0), cap: s.monthlyUsd, off: s.off };
  }
}
