// The watch scheduler's only simulation interface. An opening uses the replay's starting plan.
// Later changes go through the same Rust delta path as ordinary embedded games.
import { liveGame, advanceWatch, decisionDigest, planCode, planDelta, planNotes, setPlan } from '../engine/core.js';
import { decisionClock } from './sparring.js';

export function watchDecisions(settings, seat, post) {
  const game = liveGame();
  let trigger, observedRound;
  const clock = decisionClock(settings, {
    tick: () => game.tick(),
    over: () => game.over(),
    advanceTo: (target, eventFrom) => advanceWatch(target, eventFrom, settings.render === false),
    observe(round, expires, cause) {
      const digest = decisionDigest();
      trigger = cause === 'events' ? digest.key_events : [cause];
      observedRound = round;
      post('decision', { round, expires, tick: game.tick(), trigger, digest });
    },
    apply(code, opening) {
      const error = code && (opening ? setPlan : planDelta)(seat, code);
      return { ok: !error, ...(error && { error }), adjusted: code && !error ? planNotes() : [] };
    },
    receipt(r) {
      post('receipt', { ...(observedRound === r.round && { trigger }), plan: planCode(seat), adjusted: [], ...r });
    },
  });
  clock.frame();
  return clock;
}

// One bounded chunk per task. Yield even on a busy page so an order or expiry can run.
export async function runFast(clock) {
  while (!clock.finished) {
    clock.frame();
    if (clock.finished) break;
    if (!clock.waiting && globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, clock.waiting ? 16 : 0));
  }
}
