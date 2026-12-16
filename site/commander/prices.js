// What a model reply costs, in USD per million tokens at the providers' published standard prices:
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (Sonnet 5.5, Opus 5.5; cache writes 1.25x input)
//   OpenAI:    https://developers.openai.com/api/docs/pricing (read 2026-12-16; the model pages agree: gpt-6-luna,
//              gpt-6.1-terra; the GPT-5.6 pair too). Their cache writes (a 30-minute prefix) are billed, and past
//              272,000 input tokens a request is billed at the long-context rates.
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
/** OpenAI's long-context threshold: more input tokens than this in one request bill at `long`. */
export const LONG_ABOVE = 272000;
/** The dearest listed, for a model not listed (output weighs most in a reply's cost; Opus is also dearest on input). */
export const DEAREST = PRICES['claude-opus-5-5'];

/** A reply's usage (`{input, cacheRead, cacheWrite, output}` tokens) in USD at `model`'s prices. */
export function costUsd(model, u) {
  let p = PRICES[model] ?? DEAREST;
  if (p.long && u.input + u.cacheRead + u.cacheWrite > LONG_ABOVE) p = p.long;
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}
