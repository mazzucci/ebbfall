// The commander's model, OpenAI's provider (the default; COMMANDER_PROVIDER): the Responses API over fetch, streamed.
// The system prompt goes as `instructions`, first in the rendered prefix, and the conversation as input messages that
// only ever grow by appending, so OpenAI's prompt caching (implicit, a 30-minute prefix: prompt_cache_options) reads
// the instructions and the history so far from the cache each turn and writes only what the turn added. Nothing is
// stored at OpenAI (`store: false`). The reply's text is split into lines as it streams, each complete JSON line sent to
// the client at once; its text is what the history keeps. Unused while calls are off (config.js `mock`).
import { ModelError, lineSplitter, sse } from './model.js';
import { costUsd } from './prices.js';

export const OPENAI_URL = 'https://api.openai.com/v1/responses';
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 90000;

/** The request body for a turn: `messages` the whole conversation ({role, content: text}), the new turn last. */
export function openaiBody({ model, effort, system, messages }) {
  return {
    model, instructions: system, stream: true, store: false, max_output_tokens: MAX_TOKENS,
    reasoning: { effort },
    prompt_cache_options: { mode: 'implicit', ttl: '30m' },
    input: messages.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : textOf(m.content) })),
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
    async *turn({ messages }) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      let usage = openaiUsage(), served = model;
      try {
        let res;
        try {
          res = await get(OPENAI_URL, {
            method: 'POST', signal: abort.signal,
            headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(openaiBody({ model, effort, system, messages })),
          });
        } catch (e) { throw new ModelError(e.name === 'AbortError' ? 'the model took too long' : 'the model could not be reached'); }
        if (!res.ok || !res.body) throw new ModelError(`the model answered ${res.status}`);
        const split = lineSplitter();
        let text = '', refused = false;
        try {
          for await (const { event, data } of sse(res.body)) {
            const type = data.type ?? event;
            if (type === 'response.output_text.delta') {
              text += data.delta;
              yield* split.push(data.delta);
            } else if (type === 'response.output_text.done') {
              yield* split.end();
              text += '\n';
            } else if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
              refused = true;
            } else if (type === 'response.completed' || type === 'response.incomplete') {
              usage = openaiUsage(data.response?.usage);
              served = data.response?.model ?? served;
            } else if (type === 'response.failed') {
              usage = openaiUsage(data.response?.usage);
              throw new ModelError(`the model failed: ${data.response?.error?.code ?? 'error'}`);
            } else if (type === 'error') {
              throw new ModelError(`the model failed: ${data.code ?? 'error'}`);
            }
          }
          yield* split.end();
        } catch (e) {
          const err = e instanceof ModelError ? e : new ModelError(e.name === 'AbortError' ? 'the model took too long' : 'the model stopped');
          err.usage = usage; err.served = served;
          throw err;
        }
        if (refused) throw new ModelError('the model declined this turn', { usage, served });
        yield { done: { content: text.trim(), usage, usd: costUsd(served, usage), model: served } };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
