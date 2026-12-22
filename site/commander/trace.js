// Tracing commander games to Braintrust (COMMANDER_TRACE on, BRAINTRUST_API_KEY a secret, BRAINTRUST_PROJECT the
// project's name), over its HTTP API from the Worker (no SDK: the Workers runtime runs plain fetch, and two calls are
// all this needs):
//   POST https://api.braintrust.dev/v1/project            {name}  -> {id}   (gets or creates the project; kept per isolate)
//   POST https://api.braintrust.dev/v1/project_logs/{id}/insert  {events: [...]}
// The traces are for debugging the commander and judging how well it understood the player's orders. One span per game
// (a `task` row: the random game id, mode "live", the setup, the provider and model), one child span per brain turn (an
// `llm` row: what the model read, the player's orders, the model's lines, its tokens, cost, latency and model), the
// lines' results merged into it when the client reports them (each line by its label: the line itself is in the turn's
// row), the voice's call and what it heard and said, and the socket's close. Rows are built here field by field, so
// nothing else gets in (test/commander-redact.test.js pins every field of every kind of row); each free-text field is
// one the traces' purpose needs (its reason beside it, below), cut to a length (TEXT) and redacted (scrub.js `redact`:
// credentials, IP addresses, emails, phone numbers). No name, email, Google id or player key is ever in a row. Fire and
// forget: each request has a 2-second timeout (a first row also looks the project up: two) and its failure is dropped;
// rows go one after another; nothing waits on them but the object's idle time, after the client has its answer
// (`flush`).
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

/** The longest each free-text field goes (characters), and how many of a list. */
export const TEXT = { turn: 16 * 1024, order: 520, orders: 40, line: 1000, lines: 200, notJson: 200, notJsons: 16, error: 200,
  label: 40, reason: 200, results: 64, transcript: 1000, why: 60, closeReason: 60 };
/** `v` as text, redacted, at most `n` characters: redacted whole, then cut, so a secret across the cut is found (the
 *  bound only stops a runaway input: every caller's text is far shorter, session.js and voice.js cut it first). */
const text = (v, n) => redact(String(v ?? '').slice(0, 4 * n + 4096)).slice(0, n);
const list = (v, most, n) => (Array.isArray(v) ? v.slice(0, most).map(x => text(x, n)) : []);
/** The model's turn text without the player's order lines (`player: "..."`, `player (spoken): "..."`: session.js
 *  `text`): the orders go once, as the row's `player`, in the same order. */
const ORDER_LINE = /^player(?: \(spoken\))?: "/;
const withoutOrders = (t) => String(t ?? '').split('\n').filter(l => !ORDER_LINE.test(l)).join('\n');
/** A line's result as traced: its label (session.js `label`: "say", "#3", "cancel #2"), whether it went, why not. */
const resultRows = (rs) => (Array.isArray(rs) ? rs.slice(0, TEXT.results) : []).map(r => ({ label: text(r?.label, TEXT.label), ok: !!r?.ok,
  ...(r?.reason ? { reason: text(r.reason, TEXT.reason) } : {}) }));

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
    turn(root, { game, ns, why, text: turnText, typed, lines, bad, error, usage, usd, model, start, end, results = [] }) {
      const span = newId(), rs = resultRows(results);
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [root],
        span_attributes: { name: 'commander turn', type: 'llm' },
        input: {
          turn: text(withoutOrders(turnText), TEXT.turn), // what the model read (the game's state, its stream, the plan, the reports): what an order was understood against
          player: list(typed, TEXT.orders, TEXT.order), // the player's orders, typed or spoken (up to 20 carried and 20 new, "(spoken) " before 500): what was asked
        },
        output: {
          lines: list((lines ?? []).map(l => JSON.stringify(l)), TEXT.lines, TEXT.line), // the model's lines (orders, plan edits, what it said): what it understood
          notJson: list(bad, TEXT.notJsons, TEXT.notJson), // its lines that were not JSON: the format's failures, to debug
          ...(error ? { error: text(error, TEXT.error) } : {}), // why the turn failed (ours or the provider's message)
          ...(rs.length ? { results: rs } : {}) },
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
    voiceEvent(root, call, { game, kind, text: said, usd, usage, at }) {
      const span = newId(), heard = kind === 'heard';
      // heard: the player's words as transcribed, before the voice turned them into an order; reply: what the voice said back
      const transcript = { transcript: text(said, TEXT.transcript) };
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [call], span_attributes: { name: heard ? 'voice heard' : 'voice reply', type: 'llm' },
        ...(heard ? { input: transcript } : { output: transcript }),
        metadata: { game, mode: 'live', kind: heard ? 'heard' : 'reply' }, metrics: { start: secs(at), end: secs(at), estimated_cost: usd,
          ...(usage ? { prompt_tokens: usage.input_tokens ?? 0, completion_tokens: usage.output_tokens ?? 0, tokens: usage.total_tokens ?? 0 } : {}) } }]);
    },
    /** The call's end, merged into its span. */
    voiceEnd(root, call, { why, usd, end }) {
      // (why it ended: ours, voice.js's hang-up reasons)
      send([{ id: call, span_id: call, root_span_id: root, _is_merge: true, output: { ended: text(why, TEXT.why) }, metrics: { end: secs(end), estimated_cost: usd } }]);
    },
    /** The client's results for a turn's lines, merged into its span. */
    results(root, span, results) {
      // (a refusal's reason: why the game would not carry an order out)
      send([{ id: span, span_id: span, root_span_id: root, _is_merge: true, output: { results: resultRows(results) } }]);
    },
    /** The game's socket closed: a row under its span with the code, the reason, who closed it and the game's age and
     *  turns (no text of the player's). */
    closed(root, { game, code, reason, side, ageS, turns }) {
      const span = newId(), t = secs(now());
      // (who closed it and why: ours, or the browser's close reason, to debug dropped games)
      send([{ id: span, span_id: span, root_span_id: root, span_parents: [root], span_attributes: { name: 'commander socket closed', type: 'function' },
        input: { side: text(side, TEXT.why) }, output: { code, reason: text(reason, TEXT.closeReason) }, metadata: { game, mode: 'live', ageS, turns }, metrics: { start: t, end: t } }]);
    },
    /** Until the rows sent so far are posted or dropped (each within its timeout). */
    async flush() { await Promise.allSettled([...pending]); },
  };
}
