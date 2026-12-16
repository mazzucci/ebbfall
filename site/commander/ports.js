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
import { costUsd, MAX_OUTPUT } from './prices.js';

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

/** What a call reserves before it goes out: its whole input (`chars` of history and turn, and the system prompt) as
 *  uncached at 2.5 characters a token (denser than any text it sends), and the longest reply it may write, at the
 *  model's prices: more than any one call can cost. */
export const CHARS_PER_TOKEN = 2.5;
export function reservation(s, chars) {
  return costUsd(s.model, { input: Math.ceil((chars + SYSTEM.length) / CHARS_PER_TOKEN), cacheRead: 0, cacheWrite: 0, output: MAX_OUTPUT });
}

/**
 * `s`: settings(env); `player`, `budget`: the objects' stubs; `fetch`: for the model (tests); `auth`: the socket's
 * sign-in as its cookie had it (`{g, e}`: the generation and expiry), checked against the player's row before every
 * turn, so a socket outlives no sign-out, deletion, expiry or new terms.
 */
export function sessionPorts({ s, player, budget, fetch, save, clear, trace = null, auth = null, seen = null }) {
  const brain = brainFor(s, { fetch });
  /** Whether the player may go on: null, or why not: `auth` (the socket's sign-in no longer holds: signed out, deleted,
   *  expired), `terms` (new terms not accepted yet) or `notopen` (the owner-only stage and not the owner). Checked on every frame and every turn. */
  const gate = async () => {
    const a = typeof auth === 'function' ? auth() : auth; // (a game object's: the socket of the moment's)
    if (!a && auth !== null) return 'auth'; // (a socket's lost sign-in; a session made without a socket: the tests')
    const row = await call(player, 'get');
    if (a && !(row && row.gen === a.g && a.e > Date.now() / 1000)) return 'auth';
    if (a && row.terms?.version !== s.termsVersion) return 'terms'; // (new terms: accepted again, then on)
    if (s.allow !== 'all' && !(await isOwner(s.owner, row ?? {}))) return 'notopen';
    return null;
  };
  const authorized = async () => (await gate()) === null;
  return {
    brain, save, clear, trace, model: s.model, efforts: s.efforts, authorized, gate,
    async hello({ resume }) {
      if (!s.enabled) return { ok: false, code: 'off' };
      // the sign-in, and the owner-only stage: no turn of any brain for anyone else (checked before the game counts)
      const why = await gate();
      if (why) return { ok: false, code: why };
      if (!brain.mock) {
        const b = await call(budget, 'check');
        if (!b.ok) return b;
      }
      const r = await call(player, 'game', { limit: s.daily, resume }); // (no game id: nothing links the game to the player)
      // (a new game: the player seen in the registry, once a UTC day; best effort, never holding the game up)
      if (r?.ok && !resume) Promise.resolve().then(() => seen?.()).catch(() => {});
      return r;
    },
    /** Reserve a conservative amount for call `id` (its input `chars`) before it goes out: `{ok}` or `{ok: false, code}`. */
    reserve: ({ id, chars }) => call(budget, 'reserve', { id, usd: reservation(s, chars) }),
    /** Settle call `id` at its cost (0: it never went out); the player's usage too. A failure leaves the reservation
     *  standing, charged in full later (budget.js). */
    async settle({ id, usage, usd }) {
      await call(budget, 'settle', { id, usd });
      if (usage) await call(player, 'usage', { ...usage, usd });
    },
  };
}
