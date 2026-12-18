// Tracing commander games to Braintrust (COMMANDER_TRACE on, BRAINTRUST_API_KEY a secret, BRAINTRUST_PROJECT the
// project's name), over its HTTP API from the Worker (no SDK: the Workers runtime runs plain fetch, and three kinds of
// row are all this needs):
//   POST https://api.braintrust.dev/v1/project            {name}  -> {id}   (gets or creates the project; kept per isolate)
//   POST https://api.braintrust.dev/v1/project_logs/{id}/insert  {events: [...]}
// One span per game (a `task` row: the random game id, mode "live", the setup, the provider and model), and one child
// span per brain turn (an `llm` row: the turn's text and the player's words in, the reply's lines out, its tokens, cost,
// latency and model), the lines' results (refusals included) merged into it when the client reports them. Every string
// of its input and output goes through scrub.js `redact` first (credentials, IP addresses, emails, phone numbers); no name, email, Google id or player key is ever in a row. Fire and forget: each call
// request has a 2-second timeout (a first row also looks the project up: two) and its failure is dropped; rows go one
// after another; nothing waits on them but the object's idle time, after the client has its answer (`flush`).
import { redact } from './scrub.js';

export const BRAINTRUST_API = 'https://api.braintrust.dev/v1';
const TIMEOUT_MS = 2000;
const projects = new Map(); // name -> Promise<id> (per isolate)

/** `v` with every string redacted (credentials, IP addresses, emails, phone numbers), arrays and objects walked. */
export function scrubDeep(v) {
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) return v.map(scrubDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x)]));
  return v;
}

const newId = () => crypto.randomUUID();

/** A tracer for settings `s` (config.js), or null when tracing is off. `fetch` and `now` (ms) for the tests. */
export function tracer(s, { fetch: get = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  if (!s.trace || !s.traceKey || !s.traceProject) return null;
  const pending = new Set();
  const post = (path, body) => get(BRAINTRUST_API + path, {
    method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `Bearer ${s.traceKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const project = () => {
    if (!projects.has(s.traceProject)) {
      const p = post('/project', { name: s.traceProject }).then(r => (r.ok ? r.json() : null)).then(j => j?.id ?? null);
      projects.set(s.traceProject, p.catch(() => null));
      p.then(id => { if (!id) projects.delete(s.traceProject); }, () => projects.delete(s.traceProject));
    }
    return projects.get(s.traceProject);
  };
  // (one after another: a results merge never lands before the row it merges into)
  let queue = Promise.resolve();
  const send = (events) => {
    const p = queue = queue.then(async () => {
      const id = await project();
      if (!id) return;
      // (the free text redacted: input and output; ids and figures as they are)
      await post(`/project_logs/${encodeURIComponent(id)}/insert`, { events: events.map(e => ({ ...e, ...('input' in e ? { input: scrubDeep(e.input) } : {}), ...('output' in e ? { output: scrubDeep(e.output) } : {}) })) });
    }).catch(() => { /* dropped: tracing never breaks a game */ }).finally(() => pending.delete(p));
    pending.add(p);
  };
  const secs = (ms) => ms / 1000;
  return {
    /** A new game's span; returns its id (kept with the game). */
    game(setup) {
      const span = newId();
      send([{ id: span, span_id: span, root_span_id: span, span_attributes: { name: 'commander game', type: 'task' },
        input: { people: setup.people, level: setup.level, map: setup.map, size: setup.size },
        metadata: { game: setup.game, mode: 'live', provider: s.mock ? 'mock' : s.provider, model: s.mock ? 'mock' : s.model }, // (no client label)
        metrics: { start: secs(now()) } }]);
      return span;
    },
    /** A brain turn under the game's span; returns its id (the results are merged into it). */
    turn(root, { game, ns, why, text, typed, lines, bad, error, usage, usd, model, start, end, results = [] }) {
      const span = newId();
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [root],
        span_attributes: { name: 'commander turn', type: 'llm' },
        input: { turn: text, player: typed }, output: { lines: lines.map(l => JSON.stringify(l)), notJson: bad, ...(error ? { error } : {}),
          ...(results.length ? { results } : {}) },
        metadata: { game, mode: 'live', n: ns, why, model, provider: model === 'mock' ? 'mock' : s.provider },
        metrics: { start: secs(start), end: secs(end), ...(usage ? { prompt_tokens: usage.input + usage.cacheRead + usage.cacheWrite,
          prompt_cached_tokens: usage.cacheRead, prompt_cache_creation_tokens: usage.cacheWrite, completion_tokens: usage.output,
          tokens: usage.input + usage.cacheRead + usage.cacheWrite + usage.output, estimated_cost: usd } : {}) } }]);
      return span;
    },
    /** A voice call under the game's span; returns its id. */
    voiceCall(root, { game, model }) {
      const span = newId();
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [root], span_attributes: { name: 'voice call', type: 'task' },
        metadata: { game, mode: 'live', model, provider: 'openai' }, metrics: { start: secs(now()) } }]);
      return span;
    },
    /** What the call heard or said (transcripts only, never audio), its usage and cost, under the call's span. */
    voiceEvent(root, call, { game, kind, text, usd, usage, at }) {
      const span = newId();
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [call], span_attributes: { name: kind === 'heard' ? 'voice heard' : 'voice reply', type: 'llm' },
        ...(kind === 'heard' ? { input: { transcript: text } } : { output: { transcript: text } }),
        metadata: { game, mode: 'live', kind }, metrics: { start: secs(at), end: secs(at), estimated_cost: usd,
          ...(usage ? { prompt_tokens: usage.input_tokens ?? 0, completion_tokens: usage.output_tokens ?? 0, tokens: usage.total_tokens ?? 0 } : {}) } }]);
    },
    /** The call's end, merged into its span. */
    voiceEnd(root, call, { why, usd, end }) {
      send([{ id: call, span_id: call, root_span_id: root, _is_merge: true, output: { ended: why }, metrics: { end: secs(end), estimated_cost: usd } }]);
    },
    /** The client's results for a turn's lines, merged into its span. */
    results(root, span, results) {
      send([{ id: span, span_id: span, root_span_id: root, _is_merge: true, output: { results } }]);
    },
    /** The game's socket closed: a row under its span with the code, the reason, who closed it and the game's age and
     *  turns (no text of the player's). */
    closed(root, { game, code, reason, side, ageS, turns }) {
      const span = newId(), t = secs(now());
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [root], span_attributes: { name: 'commander socket closed', type: 'function' },
        input: { side }, output: { code, reason }, metadata: { game, mode: 'live', ageS, turns }, metrics: { start: t, end: t } }]);
    },
    /** Until the rows sent so far are posted or dropped (each within its timeout). */
    async flush() { await Promise.allSettled([...pending]); },
  };
}
