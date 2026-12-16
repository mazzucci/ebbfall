// A session's ports (session.js) over the player's and the budget's objects, the same in the game's Durable Object
// (do.js) and the Node server: the hello counts the game for the player and checks the kill switch (and the cap for a
// model), each model call checks the budget first and adds its cost after, and the brain is the model while a key is
// set, else the mock.
import { call } from './rpc.js';
import { mockBrain } from './session.js';
import { anthropicBrain } from './model.js';
import { openaiBrain } from './openai.js';
import SYSTEM from './prompt.js';
import { isOwner } from './owner.js';

/**
 * The brain settings `s` call for: the mock unless model calls are on (config.js `mock`), then the provider's. Every
 * brain has one interface, whatever the provider (openai.js, model.js; a new one plugs in here):
 *   turn({messages, view, typed, effort, signal}) yields {line} and {bad} as the reply streams, then {done: {content,
 *   usage, usd, model}}; throws a ModelError (with `usage`, estimated when the provider never said, and `cancelled`
 *   when `signal` aborted it). `messages` is the provider-neutral history: {role: 'user', content: text, effort} and
 *   {role: 'assistant', content}; each brain turns it into its own request, append-only.
 */
export function brainFor(s, { fetch } = {}) {
  if (s.mock) return mockBrain;
  const make = s.provider === 'anthropic' ? anthropicBrain : openaiBrain;
  return make({ apiKey: s.apiKey, model: s.model, effort: s.efforts.background, system: SYSTEM, fetch });
}

/** `s`: settings(env); `player`, `budget`: the objects' stubs; `fetch`: for the model (tests). */
export function sessionPorts({ s, player, budget, fetch, save, clear, trace = null }) {
  const brain = brainFor(s, { fetch });
  return {
    brain, save, clear, trace, model: s.model, efforts: s.efforts,
    async hello({ resume }) {
      if (!s.enabled) return { ok: false, code: 'off' };
      // the owner-only stage: no turn of any brain for anyone else (checked before the game counts)
      if (s.allow !== 'all' && !(await isOwner(s.owner, (await call(player, 'get'))?.email))) return { ok: false, code: 'notopen' };
      if (!brain.mock) {
        const b = await call(budget, 'check');
        if (!b.ok) return b;
      }
      return call(player, 'game', { limit: s.daily, resume }); // (no game id: nothing links the game to the player)
    },
    allow: () => call(budget, 'check'),
    async spent({ usage, usd }) {
      await call(budget, 'spend', { usd });
      await call(player, 'usage', { ...usage, usd });
    },
  };
}
