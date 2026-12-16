// Braintrust tracing for voice runs (the owner's go-ahead, Dec 16): project "ebbfall-commander", one root span per game
// (a random game id, mode "voice-lab"), child spans for each voice response, each brain call and each utterance's
// latency chain. Only text: transcripts, tool calls, edits and their results, latencies, tokens, cost, model; never
// audio. Fire and forget: events are batched and posted with a short timeout, and a failure only counts, never breaks
// a run. REST: POST https://api.braintrust.dev/v1/project (get or create by name), then
// POST /v1/project_logs/{project_id}/insert {events} (docs.braintrust.dev/reference/api/Logs).
import { randomBytes } from 'node:crypto';

const API = 'https://api.braintrust.dev/v1';
const hex = (n = 16) => randomBytes(n).toString('hex');

export class Tracer {
  /** A tracer for `project`, or null when it can't start (no key, no network): tracing is never in the way. */
  static async create({ key, project = 'ebbfall-commander', api = API, fetch = globalThis.fetch, timeoutMs = 3000 } = {}) {
    const t = new Tracer({ key, api, fetch, timeoutMs });
    try {
      const r = await t.post('/project', { name: project });
      if (!r?.id) return null;
      t.projectId = r.id;
      t.timer = setInterval(() => t.flush(), 5000);
      t.timer.unref?.();
      return t;
    } catch { return null; }
  }

  constructor({ key, api, fetch, timeoutMs }) {
    Object.assign(this, { key, api, fetchFn: fetch, timeoutMs });
    this.queue = [];
    this.sent = 0;
    this.failed = 0;
  }

  async post(path, body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const r = await this.fetchFn(`${this.api}${path}`, { method: 'POST', signal: ctrl.signal,
        headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw Error(`braintrust ${r.status}`);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  /** The game's root span. */
  game({ name = 'voice game', input, metadata, tags = ['voice-lab'], start = Date.now() / 1000 }) {
    const id = hex();
    const root = { id, span_id: id, root_span_id: id, gameId: hex(8) };
    this.queue.push({ id, span_id: id, root_span_id: id, span_attributes: { name, type: 'task' }, input,
      metadata: { ...metadata, gameId: root.gameId, mode: 'voice-lab' }, tags, metrics: { start } });
    return root;
  }

  /** A child span, logged whole (start and end known). */
  span(parent, { name, type = 'task', input, output, metadata, metrics = {}, error }) {
    const id = hex();
    const ev = { id, span_id: id, root_span_id: parent.root_span_id, span_parents: [parent.span_id],
      span_attributes: { name, type }, input, output, metadata, metrics };
    if (error) ev.error = String(error);
    this.queue.push(ev);
    return { id, span_id: id, root_span_id: parent.root_span_id };
  }

  /** Fields merged into a logged span (the game's result at its end). */
  update(span, fields) {
    this.queue.push({ id: span.id, _is_merge: true, ...fields });
  }

  /** Send what is queued; never throws. */
  async flush() {
    if (!this.queue.length || !this.projectId) return;
    const events = this.queue.splice(0);
    try {
      await this.post(`/project_logs/${this.projectId}/insert`, { events });
      this.sent += events.length;
    } catch { this.failed += events.length; }
  }

  async close() {
    clearInterval(this.timer);
    await this.flush();
  }
}
