// A session's ports (session.js) over the player's and the budget's objects, the same in the game's Durable Object
// (do.js) and the Node server: the hello counts the game for the player and checks the kill switch (and the cap for a
// model), each model call checks the budget first and adds its cost after, and the brain is the model while a key is
// set, else the mock.
import { call } from './rpc.js';
import { mockBrain } from './session.js';
import { modelBrain } from './model.js';
import SYSTEM from './prompt.js';

/** `s`: settings(env); `player`, `budget`: the objects' stubs; `fetch`: for the model (tests). */
export function sessionPorts({ s, player, budget, fetch, save, clear }) {
  const brain = s.mock ? mockBrain : modelBrain({ apiKey: s.apiKey, model: s.model, effort: s.effort, system: SYSTEM, fetch });
  return {
    brain, save, clear,
    async hello({ game, resume }) {
      if (!s.enabled) return { ok: false, code: 'off' };
      if (!brain.mock) {
        const b = await call(budget, 'check');
        if (!b.ok) return b;
      }
      return call(player, 'game', { game, limit: s.daily, resume });
    },
    allow: () => call(budget, 'check'),
    async spent({ usage, usd }) {
      await call(budget, 'spend', { usd });
      await call(player, 'usage', { ...usage, usd });
    },
  };
}
