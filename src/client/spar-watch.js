// The watch scheduler's only simulation interface. An opening uses the replay's starting plan.
// Later changes go through the same Rust delta path as ordinary embedded games.
import { G, advanceWatch, decisionDigest, planCode, planDelta, planNotes, setPlan } from '../engine/core.js';
import { decisionClock } from './sparring.js';

export function watchDecisions(settings, seat, post) {
  const clock = decisionClock(settings, {
    tick: () => G.tick,
    over: () => G.over,
    advanceTo: advanceWatch,
    observe(round, expires) {
      post('decision', { round, expires, tick: G.tick, digest: decisionDigest() });
    },
    apply(code, opening) {
      const error = code && (opening ? setPlan : planDelta)(seat, code);
      return { ok: !error, ...(error && { error }), adjusted: code && !error ? planNotes() : [] };
    },
    receipt(r) {
      post('receipt', { plan: planCode(seat), adjusted: [], ...r });
    },
  });
  clock.frame();
  return clock;
}
