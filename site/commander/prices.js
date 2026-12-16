// What a model reply costs, in USD per million tokens at the providers' published standard prices:
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (cache writes 1.25x input)
//   OpenAI:    https://developers.openai.com/api/docs/pricing (read 2026-12-16, and each model's own page). Their cache
//              writes (a 30-minute prefix) are billed, and past 272,000 input tokens a request is billed at the
//              long-context rates.
// `input` is uncached input, `cacheRead` cached input read, `cacheWrite` input written to the cache, `output` output
// (reasoning included). A model not listed is priced at the dearest listed, so the cap is never passed by a guess.
export const PRICES = {
  'claude-sonnet-5-5': { input: 2, cacheRead: 0.10, cacheWrite: 2.5, output: 10 },
  'claude-opus-5-5': { input: 4, cacheRead: 0.20, cacheWrite: 5, output: 20 },
  'gpt-6-luna': { input: 0.10, cacheRead: 0.01, cacheWrite: 0.125, output: 0.50,
    long: { input: 0.20, cacheRead: 0.02, cacheWrite: 0.25, output: 0.75 } },
  'gpt-6.1-terra': { input: 1.00, cacheRead: 0.05, cacheWrite: 1.25, output: 5.00,
    long: { input: 2.00, cacheRead: 0.10, cacheWrite: 2.50, output: 7.50 } },
  'gpt-5.6-luna': { input: 0.20, cacheRead: 0.02, cacheWrite: 0.25, output: 1.20,
    long: { input: 0.40, cacheRead: 0.04, cacheWrite: 0.50, output: 1.80 } },
  'gpt-5.6-terra': { input: 2.00, cacheRead: 0.20, cacheWrite: 2.50, output: 12.00,
    long: { input: 4.00, cacheRead: 0.40, cacheWrite: 5.00, output: 18.00 } },
};
/** The longest reply a call may write (both providers' `max_output_tokens` / `max_tokens`). */
export const MAX_OUTPUT = 16000;

/** OpenAI's long-context threshold: more input tokens than this in one request bill at `long`. */
export const LONG_ABOVE = 272000;
/** The dearest listed, for a model not listed (dearest on output, which weighs most in a reply's cost, and on input). */
export const DEAREST = PRICES['claude-opus-5-5'];

/**
 * The usage of a call cut short before the provider said (an urgent turn cut a background one short, a dropped game):
 * about four characters a token, every input token as uncached input (the cache may have been cold), what streamed back
 * as output plus a margin for reasoning it never showed. On the dear side, so the cap is never passed by a guess.
 */
export const REASONING_MARGIN = 2000;
export function estimateUsage({ system = '', messages = [], streamed = '' }) {
  const chars = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')).length;
  const all = system.length + messages.reduce((n, m) => n + chars(m), 0);
  return { input: Math.ceil(all / 4), cacheRead: 0, cacheWrite: 0, output: Math.ceil(streamed.length / 4) + REASONING_MARGIN };
}

/** The price list's name for a reply `served` by a model (a provider may name a dated snapshot, "gpt-6.1-terra-2026-..."),
 *  else the model `requested`; null (the dearest) for neither. */
export function priceModel(served, requested) {
  if (served && PRICES[served]) return served;
  const prefix = served && Object.keys(PRICES).filter(k => served.startsWith(k + '-')).sort((a, b) => b.length - a.length)[0];
  if (prefix) return prefix;
  return PRICES[requested] ? requested : null;
}

/** A reply's usage (`{input, cacheRead, cacheWrite, output}` tokens) in USD at `model`'s prices. */
export function costUsd(model, u) {
  let p = PRICES[model] ?? DEAREST;
  if (p.long && u.input + u.cacheRead + u.cacheWrite > LONG_ABOVE) p = p.long;
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}
