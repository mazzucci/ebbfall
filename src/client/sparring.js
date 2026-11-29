// One clock owns a sparring game. Wall time can expire an order, never advance a simulation tick.
import { onlineMap } from './maps.js';

export const LEVELS = ['easy', 'medium', 'hard'];
const FACTION_KEYS = { expedition: 'vael', kingdom: 'humans' };

export const factions = Object.keys(FACTION_KEYS);
const sparKeys = ['spar', 'sparAs', 'sparVs', 'sparEvery', 'sparDeadline', 'sparCap'];
export function clearSparParams(q) {
  for (const key of sparKeys) q.delete(key);
}
export function sparParams(s) {
  return { spar: '1', sparAs: s.faction, sparVs: s.opponent, sparEvery: s.decision, sparDeadline: s.deadline, sparCap: s.cap };
}

export function sparSettings(q) {
  if (q.get('spar') !== '1') return null;
  const faction = q.get('sparAs') ?? 'expedition', opponent = q.get('sparVs') ?? 'hard';
  const seconds = (key, fallback, max) => {
    const value = q.get(key);
    return value === null ? fallback : /^[1-9]\d*$/.test(value) && +value <= max ? +value : null;
  };
  const decision = seconds('sparEvery', 30, 1800), cap = seconds('sparCap', 1800, 1800);
  const deadline = seconds('sparDeadline', 120, 3600);
  if (!Object.hasOwn(FACTION_KEYS, faction) || !LEVELS.includes(opponent) || !decision || !deadline || !cap) return null;
  return { faction, opponent, decision, cap, deadline };
}

/** One seeded starting position, even on random-map slots and on maps with four or eight starts. */
export function sparSetup(plan, map) {
  const { faction, opponent } = plan.spar;
  const races = [FACTION_KEYS[faction], faction === 'expedition' ? 'humans' : 'vael'];
  return { ...onlineMap({ map, seed: plan.seed, races }), side: 0, races, diffs: [2, LEVELS.indexOf(opponent)] };
}

export function decisionClock(settings, { tick, over, advanceTo, observe, apply, receipt, now = Date.now }) {
  let round = 0, waiting = false, target = 0, expires = 0;
  const cap = settings.cap * 30;
  function resume() {
    waiting = false;
    target = Math.min(cap, tick() + settings.decision * 30);
  }
  function expire() {
    if (waiting && now() >= expires) {
      receipt({ round, tick: tick(), missed: true });
      resume();
    }
  }
  return {
    frame() {
      if (waiting) { expire(); return; }
      // Yield between chunks so the page and the parent can handle messages.
      advanceTo(Math.min(target, tick() + 120));
      if (over() || tick() >= cap || tick() !== target) return;
      waiting = true;
      expires = now() + settings.deadline * 1000;
      observe(++round, expires);
    },
    order(m) {
      expire();
      if (!waiting || m.round !== round) {
        receipt({ round: m.round, request_id: m.request_id, tick: tick(), ok: false, error: 'Decision is closed' });
        return;
      }
      const result = apply(m.code, tick() === 0);
      receipt({ ...result, round, request_id: m.request_id, tick: tick() });
      if (result.ok) resume();
    },
  };
}
