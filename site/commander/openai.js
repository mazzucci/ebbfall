// The commander's model, OpenAI's provider (the default; COMMANDER_PROVIDER): the Responses API over fetch, streamed.
// The system prompt goes as `instructions`, first in the rendered prefix, and the conversation as input messages that
// only ever grow by appending, so OpenAI's prompt caching (implicit, a 30-minute prefix: prompt_cache_options) reads
// the instructions and the history so far from the cache each turn and writes only what the turn added. Nothing is
// stored at OpenAI (`store: false`). The reply's text is split into lines as it streams, each complete JSON line sent to
// the client at once; its text is what the history keeps. Unused while calls are off (config.js `mock`).
import { ModelError, lineSplitter, sse } from './model.js';
import { costUsd, estimateUsage, priceModel } from './prices.js';

export const OPENAI_URL = 'https://api.openai.com/v1/responses';
import { MAX_OUTPUT as MAX_TOKENS } from './prices.js';
const TIMEOUT_MS = 90000;

/**
 * The request body for a turn: `messages` the whole conversation ({role, content, effort?}), the new turn last. The
 * reasoning effort may change turn by turn (an urgent turn at less than a background one): the top-level effort stays
 * the first turn's for the whole game (changing it would rewrite the hidden instructions and so the cached prefix), and
 * each change is a `configuration_update` item before the turn that makes it, as OpenAI's caching guide asks. Every
 * item comes from the history alone, so the input only ever grows by appending.
 */
export function openaiBody({ model, effort, system, messages }) {
  const first = messages.find(m => m.role === 'user' && m.effort)?.effort ?? effort;
  const input = [];
  let current = first;
  for (const m of messages) {
    if (m.role === 'user' && m.effort && m.effort !== current) {
      input.push({ type: 'configuration_update', reasoning: { effort: m.effort } });
      current = m.effort;
    }
    input.push({ role: m.role, content: typeof m.content === 'string' ? m.content : textOf(m.content) });
  }
  return {
    model, instructions: system, stream: true, store: false, max_output_tokens: MAX_TOKENS,
    reasoning: { effort: first },
    prompt_cache_options: { mode: 'implicit', ttl: '30m' },
    input,
  };
}
/** An Anthropic reply's blocks as text (a history begun on the other provider). */
const textOf = (blocks) => (Array.isArray(blocks) ? blocks.filter(b => b.type === 'text').map(b => b.text).join('\n') : '');

/** OpenAI's usage as ours: uncached input, cache reads, cache writes, output (reasoning included). */
export function openaiUsage(u = {}) {
  const read = u.input_tokens_details?.cached_tokens ?? 0, write = u.input_tokens_details?.cache_write_tokens ?? 0;
  return { input: Math.max(0, (u.input_tokens ?? 0) - read - write), cacheRead: read, cacheWrite: write, output: u.output_tokens ?? 0 };
}

/**
 * The OpenAI model as the session's brain: as model.js `anthropicBrain`, `turn({messages})` yields `{line}` and `{bad}`
 * as the reply streams, then `{done: {content: text, usage, usd, model}}`; throws a ModelError (with the usage so far)
 * on an API error, a failed or refused response, or a timeout.
 */
export function openaiBrain({ apiKey, model, effort, system, fetch: get = (...a) => fetch(...a), timeoutMs = TIMEOUT_MS }) {
  return {
    mock: false,
    async *turn({ messages, signal }) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      const cancel = () => abort.abort();
      signal?.addEventListener('abort', cancel);
      let usage = null, served = model, text = '';
      // (cut short: the usage the provider never sent, estimated; any other failure: what it said, else the estimate)
      const fail = (e) => {
        const cancelled = !!signal?.aborted;
        const err = cancelled ? new ModelError('the turn was cut short', { cancelled: true })
          : e instanceof ModelError ? e : new ModelError(e?.name === 'AbortError' ? 'the model took too long' : 'the model stopped');
        err.usage = usage ?? estimateUsage({ system, messages, streamed: text });
        err.served = served;
        return err;
      };
      try {
        let res;
        try {
          res = await get(OPENAI_URL, {
            method: 'POST', signal: abort.signal,
            headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(openaiBody({ model, effort, system, messages })),
          });
        } catch (e) {
          if (signal?.aborted) throw fail(e);
          throw new ModelError(e.name === 'AbortError' ? 'the model took too long' : 'the model could not be reached');
        }
        if (!res.ok || !res.body) throw new ModelError(`the model answered ${res.status}`);
        const split = lineSplitter();
        let refused = false, finished = false;
        try {
          for await (const { event, data } of sse(res.body)) {
            const type = data.type ?? event;
            if (type === 'response.output_text.delta' && typeof data.delta === 'string') {
              text += data.delta;
              yield* split.push(data.delta);
            } else if (type === 'response.output_text.done') {
              yield* split.end();
              text += '\n';
            } else if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
              refused = true;
            } else if (type === 'response.completed' || type === 'response.incomplete') {
              finished = true;
              usage = data.response?.usage ? openaiUsage(data.response.usage) : null; // (no usage told: the estimate, below)
              served = priceModel(data.response?.model, model) ?? served;
            } else if (type === 'response.failed') {
              usage = data.response?.usage ? openaiUsage(data.response.usage) : null;
              throw new ModelError(`the model failed: ${data.response?.error?.code ?? 'error'}`);
            } else if (type === 'error') {
              throw new ModelError(`the model failed: ${data.code ?? data.error?.code ?? 'error'}`);
            }
          }
          yield* split.end();
          // (the stream ended without its last event: incomplete, charged the estimate, never at nothing)
          if (!finished) throw new ModelError('the model stopped early');
        } catch (e) {
          throw fail(e);
        }
        // (a last event without its usage: charged the estimate, never at nothing)
        usage ??= estimateUsage({ system, messages, streamed: text });
        if (refused) throw new ModelError('the model declined this turn', { usage, served });
        yield { done: { content: text.trim(), usage, usd: costUsd(served, usage), model: served } };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    },
  };
}
