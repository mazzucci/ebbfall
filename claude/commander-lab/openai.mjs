// An OpenAI text model as the commander: one streamed Responses API call a turn, its cost at OpenAI's published prices.
// Plain `fetch` (no SDK); the key comes from keys.mjs and never leaves the request's Authorization header.
import { redact } from './keys.mjs';

/** USD per 1M tokens, standard tier, short context (up to 272,000 input tokens), and long context above that.
 *  Source: https://developers.openai.com/api/docs/pricing (read 2026-12-16). Cache writes bill at 1.25x the input rate
 *  for the default 30-minute lifetime and 2.5x for 12 hours (https://developers.openai.com/api/docs/guides/prompt-caching).
 *  Reasoning tokens are part of `output_tokens`. */
export const PRICES = {
  'gpt-6-luna': { input: 0.10, cached: 0.01, output: 0.50, long: { input: 0.20, cached: 0.02, output: 0.75 } },
  'gpt-6.1-terra': { input: 1.00, cached: 0.05, output: 5.00, long: { input: 2.00, cached: 0.10, output: 7.50 } },
  'gpt-6.2-sol': { input: 2.00, cached: 0.10, output: 10.00, long: { input: 4.00, cached: 0.20, output: 15.00 } },
  'gpt-6.3-astra': { input: 8.00, cached: 0.40, output: 40.00, long: { input: 16.00, cached: 0.80, output: 60.00 } },
  'gpt-5.6-luna': { input: 0.20, cached: 0.02, output: 1.20, long: { input: 0.40, cached: 0.04, output: 1.80 } },
  'gpt-5.6-terra': { input: 2.00, cached: 0.20, output: 12.00, long: { input: 4.00, cached: 0.40, output: 18.00 } },
};
export const LONG_CONTEXT = 272000;
export const ENDPOINT = 'https://api.openai.com/v1/responses';
/** The most a reply may take (reasoning included): it bounds one call's cost. */
export const MAX_OUTPUT = 16000;

/** A call's tokens from the Responses API's `usage`. */
export function tokensOf(usage = {}) {
  const inD = usage.input_tokens_details ?? {}, outD = usage.output_tokens_details ?? {};
  const w = inD.cache_write_tokens_details ?? {};
  return { input: usage.input_tokens ?? 0, cached: inD.cached_tokens ?? 0, written: inD.cache_write_tokens ?? 0,
    written12h: w.ttl_12h_tokens ?? 0, output: usage.output_tokens ?? 0, reasoning: outD.reasoning_tokens ?? 0 };
}

/** A call's cost in USD: uncached input, cache reads and writes, output (reasoning included). Throws for a model with
 *  no price, so nothing runs without a spend guard. */
export function costOf(model, t) {
  const p0 = PRICES[model];
  if (!p0) throw Error(`No price for ${model}: add it to PRICES from OpenAI's pricing page`);
  const p = t.input > LONG_CONTEXT ? p0.long : p0;
  const w12 = t.written12h, w30 = Math.max(0, t.written - w12);
  const plain = Math.max(0, t.input - t.cached - t.written);
  return (plain * p.input + t.cached * p.cached + w30 * 1.25 * p.input + w12 * 2.5 * p.input + t.output * p.output) / 1e6;
}

/** A call's cost before it is made, an upper bound: the request's size (about 3.5 characters a token, no cache discount)
 *  at the model's input price, plus `maxOutput` tokens at its output price. The guard checks it, and a call that ends
 *  with no usage reported (a timeout, a broken stream, a failed response) is charged it. */
export function estimateOf(model, { instructions = '', input = [] }, maxOutput = MAX_OUTPUT) {
  const p0 = PRICES[model];
  if (!p0) throw Error(`No price for ${model}`);
  const tokens = Math.ceil((instructions.length + JSON.stringify(input).length) / 3.5);
  const p = tokens > LONG_CONTEXT ? p0.long : p0;
  return (tokens * p.input + maxOutput * p.output) / 1e6;
}

/** The server-sent events of a streamed response body: each `data:` line's JSON. */
async function* events(body) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch { /* a partial or foreign line: skip */ }
    }
  }
}

/** One streamed reply: `{text, usage, status, firstLineMs, lastLineMs, totalMs}` or `{error, status}` (redacted).
 *  `input` is the whole conversation so far (append-only, so the prompt cache holds); `instructions` the system prompt. */
export async function respond({ key, model, effort, instructions, input, fetchImpl = fetch, timeoutMs = 180000,
  maxOutput = MAX_OUTPUT, cacheKey, now = () => performance.now() }) {
  const t0 = now();
  const body = { model, instructions, input, stream: true, store: false, max_output_tokens: maxOutput };
  if (effort) body.reasoning = { effort };
  if (cacheKey) body.prompt_cache_key = cacheKey;
  let res;
  try {
    res = await fetchImpl(ENDPOINT, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  } catch (e) {
    return { error: redact(`request failed: ${e.message}`, key), status: 'network' };
  }
  if (!res.ok) {
    let text = '';
    try { text = await res.text(); } catch { /* none */ }
    let code = '';
    try { code = JSON.parse(text).error?.code ?? ''; } catch { /* not JSON */ }
    return { error: redact(`HTTP ${res.status}${code ? ' ' + code : ''}: ${text.slice(0, 300)}`, key), status: res.status, code,
      refused: true };
  }
  let text = '', firstLineMs = null, lastLineMs = null, usage = null, status = 'incomplete', error = null;
  try {
    for await (const e of events(res.body)) {
      if (e.type === 'response.output_text.delta' && typeof e.delta === 'string') {
        text += e.delta;
        if (firstLineMs === null && /\S[^\n]*\n/.test(text)) firstLineMs = now() - t0;
        lastLineMs = now() - t0;
      } else if (e.type === 'response.completed' || e.type === 'response.incomplete' || e.type === 'response.failed') {
        usage = e.response?.usage ?? usage;
        status = e.type.slice(9);
        if (e.type === 'response.failed') error = redact(e.response?.error?.message ?? 'response failed', key);
      } else if (e.type === 'error') {
        error = redact(e.message ?? e.error?.message ?? 'stream error', key);
      }
    }
  } catch (e) {
    error = redact(`stream broke: ${e.message}`, key);
  }
  if (firstLineMs === null && text.trim()) firstLineMs = lastLineMs;
  return { text, usage, status, error, firstLineMs, lastLineMs, totalMs: now() - t0 };
}
