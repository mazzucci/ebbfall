// The commander's brain, provider-neutral: what play.mjs needs from a model, whoever serves it.
//   brain.name, brain.model
//   brain.estimate({instructions, input}) -> USD, an upper bound for the spend guard
//   await brain.reply({instructions, input, effort, cacheKey}) -> {text, status, tokens, cost, estimated, refused, code,
//     error, latency: {first, last, total}}
// OpenAI's Responses API is the one implementation today (openai.mjs); a Claude brain can come back behind the same shape.
import { costOf, estimateOf, MAX_OUTPUT, PRICES, respond, tokensOf } from './openai.mjs';

/** "openai:gpt-6.1-terra" as {provider, model}. */
export function parseModel(spec) {
  const m = /^([a-z]+):(.+)$/.exec(spec ?? '');
  if (!m) throw Error('--model <provider>:<id>, e.g. openai:gpt-6.1-terra');
  if (m[1] !== 'openai') throw Error(`No brain for provider ${m[1]} yet (openai only)`);
  if (!PRICES[m[2]]) throw Error(`No price for ${m[2]}: known ${Object.keys(PRICES).join(', ')}`);
  return { provider: m[1], model: m[2] };
}

const round = (x) => x === null || x === undefined ? null : Math.round(x);

/** An OpenAI model as the brain. `key` goes only into its requests. */
export function openaiBrain({ model, key, fetchImpl = fetch, maxOutput = MAX_OUTPUT }) {
  return {
    name: `openai:${model}`, model,
    estimate: (req) => estimateOf(model, req, maxOutput),
    async reply({ instructions, input, effort, cacheKey }) {
      const r = await respond({ key, model, effort, instructions, input, fetchImpl, cacheKey, maxOutput });
      const tokens = tokensOf(r.usage ?? {});
      // no usage though the request went out (a timeout, a broken stream, a failed response): charged the estimate;
      // an HTTP error response is refused before any generation and costs nothing
      const estimated = !r.usage && !r.refused;
      const cost = r.usage ? costOf(model, tokens) : estimated ? estimateOf(model, { instructions, input }, maxOutput) : 0;
      return { text: r.text ?? '', status: r.status, tokens, cost, estimated, refused: !!r.refused, code: r.code,
        error: r.error, latency: { first: round(r.firstLineMs), last: round(r.lastLineMs), total: round(r.totalMs) } };
    },
  };
}

/** The brain for a model spec. */
export function makeBrain(spec, { keys, fetchImpl } = {}) {
  const { provider, model } = parseModel(spec);
  if (provider === 'openai') return openaiBrain({ model, key: keys.openai, fetchImpl });
}

/** Whether a turn is urgent (a `!!` line: attacks, losses, failures, the hand-back; or a player's typed order) or
 *  background (the heartbeat, `!` news only). */
export function urgencyOf(turnText, { order = false } = {}) {
  return order || /^ {2}\d+:\d\d !! /m.test(turnText) ? 'urgent' : 'background';
}
