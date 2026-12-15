// The commander's model: the Claude Messages API over fetch (no SDK in the Worker), streamed. The system prompt
// (prompt.js: claude/commander-lab/PROMPT.md's text) and the conversation so far are cached: an explicit breakpoint on
// the system prompt and the request's automatic one on the conversation's last block, which moves forward as turns
// are appended (append-only: every earlier byte stays the same, so each turn reads the history from the cache and
// writes only what it added). The reply's text is split into lines as it streams; each complete JSON line goes to the
// client at once. The reply's content blocks are kept whole (thinking blocks with their signatures, a fallback's) for
// the next request's history. Unused while no ANTHROPIC_API_KEY is set: the session answers from the mock and nothing
// calls out.
export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
// refusals: the API re-runs a declined request on its default fallback model inside the same call
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 90000;

/** USD per million tokens: input, output, cache reads, cache writes (5 minutes: 1.25x input). */
export const PRICES = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.20, cacheWrite: 5 },
};
const DEAREST = PRICES['claude-opus-5-5'];

/** A reply's usage (`{input, cacheRead, cacheWrite, output}` tokens) in USD at `model`'s prices (an unknown model, a
 *  fallback's, at the dearest known). */
export function costUsd(model, u) {
  const p = PRICES[model] ?? DEAREST;
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}

/** The request body for a turn: `messages` is the whole conversation, the new user turn last. */
export function requestBody({ model, effort, system, messages }) {
  return {
    model, max_tokens: MAX_TOKENS, stream: true,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    cache_control: { type: 'ephemeral' },
    output_config: { effort },
    fallbacks: 'default',
    messages,
  };
}

/** Server-sent events from a fetch body: `{event, data}` with `data` parsed. */
export async function* sse(body) {
  const reader = body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      let event = 'message', data = '';
      for (const l of block.split(/\r?\n/)) {
        if (l.startsWith('event:')) event = l.slice(6).trim();
        else if (l.startsWith('data:')) data += l.slice(5).trim();
      }
      if (data) yield { event, data: JSON.parse(data) };
    }
    if (done) return;
  }
}

/**
 * The reply's lines as they come: `push(text)` and `end()` return the complete lines so far, each `{line: object}` (a
 * JSON object) or `{bad: text}` (anything else but blank lines and code fences: reported back to the model).
 */
export function lineSplitter() {
  let buf = '';
  const one = (raw) => {
    const t = raw.trim();
    if (!t || t.startsWith('```')) return [];
    try {
      const o = JSON.parse(t);
      if (o && typeof o === 'object' && !Array.isArray(o)) return [{ line: o }];
    } catch { /* below */ }
    return [{ bad: t.slice(0, 200) }];
  };
  return {
    push(text) {
      buf += text;
      const parts = buf.split('\n');
      buf = parts.pop();
      return parts.flatMap(one);
    },
    end() { const rest = buf; buf = ''; return one(rest); },
  };
}

/** A message_delta's usage over what message_start said: its fields replace those it carries; with a fallback's
 *  `iterations` (each attempt's own usage), their sum, as each attempt is billed. */
function deltaUsage(prev, u) {
  if (Array.isArray(u.iterations) && u.iterations.length) {
    return u.iterations.map(usageOf).reduce((a, b) => ({ input: a.input + b.input, cacheRead: a.cacheRead + b.cacheRead,
      cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output }));
  }
  return { input: u.input_tokens ?? prev.input, cacheRead: u.cache_read_input_tokens ?? prev.cacheRead,
    cacheWrite: u.cache_creation_input_tokens ?? prev.cacheWrite, output: u.output_tokens ?? prev.output };
}

/** A reply's blocks as the next request echoes them: after a fallback, the declined attempt's thinking (and any tool
 *  use) before the last fallback block left out, as the API asks; everything else as it came. */
export function echoed(blocks) {
  const last = blocks.findLastIndex(b => b.type === 'fallback');
  return last < 0 ? blocks : blocks.filter((b, i) => i > last || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type));
}

/** The API's usage object as ours. */
const usageOf = (u = {}) => ({ input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 });

/**
 * The model as the session's brain. `turn({messages})` yields `{line}` and `{bad}` as the reply streams, then `{done:
 * {content, usage, usd, model}}`: the reply's content blocks for the history, its usage and cost. Throws on an API or
 * network error, a refusal or a timeout (nothing of a failed reply enters the history).
 */
export function modelBrain({ apiKey, model, effort, system, fetch: get = (...a) => fetch(...a), timeoutMs = TIMEOUT_MS }) {
  return {
    mock: false,
    async *turn({ messages }) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const res = await get(API_URL, {
          method: 'POST', signal: abort.signal,
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': API_VERSION, 'anthropic-beta': FALLBACK_BETA },
          body: JSON.stringify(requestBody({ model, effort, system, messages })),
        });
        if (!res.ok || !res.body) throw new ModelError(`the model answered ${res.status}`);
        const blocks = [], split = lineSplitter();
        let usage = usageOf(), served = model, stop = null, fellBack = false;
        try {
          for await (const { event, data } of sse(res.body)) {
            if (event === 'error' || data.type === 'error') throw new ModelError(`the model failed: ${data.error?.type ?? 'error'}`);
            if (data.type === 'message_start') {
              served = data.message?.model ?? served;
              usage = usageOf(data.message?.usage);
            } else if (data.type === 'content_block_start') {
              blocks[data.index] = structuredClone(data.content_block);
              if (data.content_block?.type === 'fallback') fellBack = true;
            } else if (data.type === 'content_block_delta') {
              const b = blocks[data.index], d = data.delta;
              if (!b) continue;
              if (d.type === 'text_delta') { b.text = (b.text ?? '') + d.text; if (b.type === 'text') yield* split.push(d.text); }
              else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking;
              else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature;
            } else if (data.type === 'message_delta') {
              usage = deltaUsage(usage, data.usage ?? {});
              if ((data.usage?.iterations ?? []).some(i => i?.type === 'fallback_message')) fellBack = true;
              stop = data.delta?.stop_reason ?? stop;
            } else if (data.type === 'content_block_stop') {
              if (blocks[data.index]?.type === 'text') yield* split.end();
            }
          }
        } catch (e) {
          // billed all the same, as far as it got
          const err = e instanceof ModelError ? e : new ModelError(e.name === 'AbortError' ? 'the model took too long' : 'the model stopped');
          err.usage = usage; err.served = fellBack ? null : served;
          throw err;
        }
        // (a fallback's tokens priced at the dearest known: which model served which part is not told here)
        if (fellBack) served = null;
        if (stop === 'refusal') throw new ModelError('the model declined this turn', { usage, served });
        yield { done: { content: echoed(blocks.filter(Boolean)), usage, usd: costUsd(served, usage), model: served } };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** A model failure the player may be told of (its message names no key, id or personal data). `usage`: what the call
 *  used all the same (a refusal is billed), when known. */
export class ModelError extends Error {
  constructor(message, { usage, served } = {}) { super(message); this.usage = usage; this.served = served; }
}
