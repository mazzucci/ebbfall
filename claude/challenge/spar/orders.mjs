// The server owns request identity. The game owns the deadline, tick and canonical receipt.
import { longPoll } from '../lib/long-poll.mjs';
import { INTENTS, CODE_MAX, codeError } from '../lib/common.mjs';

export function orderError({ fields, intents, reason, request_id, round }) {
  if (typeof request_id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(request_id)) return 'Invalid request_id';
  if (!Number.isSafeInteger(round) || round < 1) return 'Invalid round';
  const text = typeof reason === 'string' && reason.trim();
  if (!text || [...text].length > 140 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return 'Give a short reason (1–140 characters on one line)';
  if (typeof fields !== 'string' || (fields && codeError(fields)) || fields.split('.').some(f => f.startsWith('x'))) return 'Use a plan code for fields and list intents separately';
  if (!Array.isArray(intents) || intents.some(i => !INTENTS.includes(i))) return 'Unknown or missing intents';
  if (round === 1 && intents.length) return 'Opening plans take fields only';
  if (orderCode({ fields, intents }).length > CODE_MAX) return 'Order exceeds the plan code limit';
}

const orderCode = ({ fields, intents }) => intents.length ? [fields || '1', ...intents.map(i => 'x' + i)].join('.') : fields;
export class SparSeat {
  constructor(id, send, record) {
    this.id = id; this.send = send; this.record = record;
    this.phase = 'menu'; this.plan = '1'; this.updates = []; this.requests = new Map();
  }

  async tool(body, polls, connection) {
    if (body.tool === 'read_state' && body.match_id === this.id) return { ok: true, ...this.state() };
    if (body.tool === 'submit_order') return this.submit(body);
    if (body.tool === 'wait_for_update') {
      const { after_cursor: cursor, timeout_s: wait } = body;
      if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(wait) || wait < 0 || wait > 60) return { ok: false, error: 'Invalid cursor or timeout' };
      const update = await longPoll(polls, () => this.updates[cursor], wait * 1000, connection);
      return update ? { ok: true, cursor: cursor + 1, ...update } : { ok: true, cursor, kind: 'timeout' };
    }
    return { ok: false, error: 'Unknown seat tool or match' };
  }

  state() {
    return { match_id: this.id, phase: this.phase, round: this.round ?? null, tick: this.tick ?? null,
      trigger: this.trigger, digest: this.digest ?? null, plan: this.plan };
  }

  game(m) {
    if (m.type === 'ebbfall:decision') {
      this.trigger = m.trigger;
      this.phase = 'decision'; this.round = m.round; this.tick = m.tick; this.digest = m.digest; this.plan = m.digest.plan;
      this.updates.push({ kind: 'decision', ...this.state(), expires: m.expires });
    } else if (m.type === 'ebbfall:end') {
      this.phase = 'end'; this.tick = m.tick; this.digest = m.digest;
      this.updates.push({ kind: 'end', match_id: this.id, tick: m.tick, result: m.result });
    } else if (m.type === 'ebbfall:receipt') {
      if (m.missed && this.pending?.round === m.round) {
        const pending = this.pending;
        pending.resolve({ ...this.reply(false, 'Decision expired'), trigger: m.trigger, round: m.round, request_id: pending.request_id });
        delete pending.resolve;
        this.pending = null;
      }
      if ((m.missed || m.ok) && m.round === this.round) this.phase = 'advancing';
      this.plan = m.plan;
      const entry = this.requests.get(m.request_id);
      if (entry?.resolve && entry.round === m.round) {
        const result = { ...this.reply(m.ok, m.error), round: m.round, request_id: m.request_id, tick: m.tick,
          applied_tick: m.ok ? m.tick : null, trigger: m.trigger, adjusted: m.adjusted };
        entry.resolve(result);
        delete entry.resolve;
        this.pending = null;
      }
    }
  }

  reply(ok, error, round) {
    return { ok, trigger: this.updates[round - 1]?.trigger, status: ok ? 'accepted' : 'refused', applied_tick: null, plan: this.plan, adjusted: [], ...(error && { error }) };
  }

  submit(body) {
    if (body.match_id !== this.id) return this.reply(false, 'Unknown match');
    const { round, request_id, fields, intents } = body;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : body.reason;
    const order = { round, request_id, fields, intents, reason };
    if (body.actor === 'budget') order.actor = 'budget';
    const key = JSON.stringify(order);
    const prior = this.requests.get(request_id);
    if (prior) {
      if (key === prior.key) return prior.receipt;
      const error = 'Request ID already used for another order';
      this.record('spar_order', { ...order, error });
      return { ...this.reply(false, error, round), round, request_id };
    }
    let error = orderError(order);
    if (body.assigned_round !== undefined && body.assigned_round !== round) error = 'This call belongs to another round';
    else if (this.phase !== 'decision' || round !== this.round) error = 'Decision is closed';
    else if (this.pending) error = 'Another order is in flight';
    this.record('spar_order', { ...order, ...(error && { error }) });
    const entry = { round, request_id, key };
    if (error) entry.receipt = { ...this.reply(false, error, round), round, request_id };
    else {
      entry.receipt = new Promise(resolve => { entry.resolve = resolve; });
      this.pending = entry;
    }
    if (typeof request_id === 'string') this.requests.set(request_id, entry);
    if (!error && !this.send({ send: { type: 'ebbfall:order', round, request_id, code: orderCode(order) } })) {
      entry.resolve({ ...this.reply(false, 'Game page disconnected', round), round, request_id });
      delete entry.resolve;
      this.pending = null;
    }
    return entry.receipt;
  }
}
