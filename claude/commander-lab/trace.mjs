// Braintrust tracing for the lab's model play, over its HTTP API (no SDK): one span per game in the project
// "ebbfall-commander" (made on first use), a child span per model call. Fire and forget: every request has a short
// timeout and every failure is swallowed (counted, never thrown), so tracing can never break a game. The key comes
// from keys.mjs and goes only into the Authorization header.
import { randomUUID } from 'node:crypto';

export const API = 'https://api.braintrust.dev/v1';
export const PROJECT = 'ebbfall-commander';
const TIMEOUT_MS = 4000;

export class Tracer {
  /** The key, private: never enumerated, serialized or inspected with the tracer. */
  #key;
  /** `key` null or `enabled` false: a tracer that does nothing. */
  constructor({ key, enabled = true, fetchImpl = fetch, project = PROJECT } = {}) {
    this.#key = key;
    Object.assign(this, { fetchImpl, project, on: !!(key && enabled), pending: [], failures: 0 });
    this.projectId = null;
  }

  async post(path, body) {
    const res = await this.fetchImpl(API + path, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.#key}` }, body: JSON.stringify(body) });
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    return res.json();
  }

  /** The project's id, made or found once. */
  project_() {
    this.projectId ??= this.post('/project', { name: this.project }).then(p => p.id);
    return this.projectId;
  }

  /** Insert events in the background. */
  send(events) {
    if (!this.on) return;
    const p = this.project_().then(id => this.post(`/project_logs/${id}/insert`, { events }))
      .catch(() => { this.failures++; });
    this.pending.push(p);
  }

  /** The game's span: `meta` goes into its metadata, with mode lab and a random game id. Returns the game id. */
  startGame(meta) {
    this.gameId = randomUUID();
    this.root = randomUUID();
    this.started = Date.now() / 1000;
    this.send([{ id: this.root, span_id: this.root, root_span_id: this.root, span_parents: [],
      span_attributes: { name: `commander lab game ${meta.label ?? ''}`.trim(), type: 'task' },
      input: meta, metadata: { ...meta, game_id: this.gameId, mode: 'lab' }, tags: ['lab', meta.model].filter(Boolean),
      metrics: { start: this.started } }]);
    return this.gameId;
  }

  /** A model call's span under the game's. */
  call({ turn, model, effort, why, input, reply, results, latency, tokens, cost, error, start, end }) {
    const id = randomUUID();
    this.send([{ id, span_id: id, root_span_id: this.root, span_parents: [this.root],
      span_attributes: { name: `turn ${turn}`, type: 'llm' }, input, output: reply, error: error ?? undefined,
      metadata: { game_id: this.gameId, mode: 'lab', model, effort: effort ?? 'default', why, turn, results,
        latency_first_line_ms: latency.first, latency_last_line_ms: latency.last, latency_total_ms: latency.total,
        cost_usd: cost, cached_tokens: tokens.cached, cache_write_tokens: tokens.written, reasoning_tokens: tokens.reasoning },
      metrics: { start, end, prompt_tokens: tokens.input, completion_tokens: tokens.output, tokens: tokens.input + tokens.output } }]);
  }

  /** The game's end, merged into its span. */
  endGame(output, meta = {}) {
    this.send([{ id: this.root, _is_merge: true, output, metadata: meta, metrics: { end: Date.now() / 1000 } }]);
  }

  /** Wait for what is in flight, at most `ms`. */
  async flush(ms = 6000) {
    if (!this.pending.length) return;
    await Promise.race([Promise.allSettled(this.pending), new Promise(r => setTimeout(r, ms).unref?.())]);
  }
}
