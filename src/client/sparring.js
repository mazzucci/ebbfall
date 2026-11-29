// One clock owns a sparring game. Wall time can expire an order, never advance a simulation tick.
import { onlineMap } from './maps.js';

export const decisionDefaults = { decide: 'events', decision: 15, checkin: 60 };
export const LEVELS = ['easy', 'medium', 'hard'];
const FACTION_KEYS = { expedition: 'vael', kingdom: 'humans' };

export const factions = Object.keys(FACTION_KEYS);
const sparKeys = ['spar', 'sparAs', 'sparVs', 'sparEvery', 'sparDecide', 'sparCheckin', 'sparRender', 'sparDeadline', 'sparCap'];
export function clearSparParams(q) {
  for (const key of sparKeys) q.delete(key);
}
export function sparParams(s) {
  return { spar: '1', sparAs: s.faction, sparVs: s.opponent, sparEvery: s.decision, sparDecide: s.decide,
    sparCheckin: s.checkin, sparRender: s.render ? 1 : 0, sparDeadline: s.deadline, sparCap: s.cap };
}

export function sparSettings(q) {
  if (q.get('spar') !== '1') return null;
  const faction = q.get('sparAs') ?? 'expedition', opponent = q.get('sparVs') ?? 'hard';
  const seconds = (key, fallback, max) => {
    const value = q.get(key);
    return value === null ? fallback : /^[1-9]\d*$/.test(value) && +value <= max ? +value : null;
  };
  const decision = seconds('sparEvery', decisionDefaults.decision, 1800), cap = seconds('sparCap', 1800, 1800);
  const deadline = seconds('sparDeadline', 120, 3600);
  const decide = q.get('sparDecide') ?? decisionDefaults.decide, checkin = seconds('sparCheckin', decisionDefaults.checkin, 1800);
  const render = q.get('sparRender') ?? '1';
  if (!['every','events'].includes(decide) || !checkin || !['0','1'].includes(render)) return null;
  if (!Object.hasOwn(FACTION_KEYS, faction) || !LEVELS.includes(opponent) || !decision || !deadline || !cap) return null;
  return { faction, opponent, decision, decide, checkin, render: render === '1', cap, deadline };
}

/** One seeded starting position, even on random-map slots and on maps with four or eight starts. */
export function sparSetup(plan, map) {
  const { faction, opponent } = plan.spar;
  const races = [FACTION_KEYS[faction], faction === 'expedition' ? 'humans' : 'vael'];
  return { ...onlineMap({ map, seed: plan.seed, races }), side: 0, races, diffs: [2, LEVELS.indexOf(opponent)] };
}

export function decisionClock(settings, { tick, over, advanceTo, observe, apply, receipt, now = Date.now }) {
  let round = 0, waiting = false, target = 0, expires = 0;
  let earliest = 0;
  const { decision, checkin, decide } = { ...decisionDefaults, ...settings };
  const events = decide === 'events';
  const interval = events ? Math.max(decision, checkin) : decision;
  const cap = settings.cap * 30;
  function resume() {
    waiting = false;
    earliest = tick() + decision * 30;
    target = Math.min(cap, tick() + interval * 30);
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
      const event = advanceTo(Math.min(target, tick() + 120), events ? earliest : undefined);
      if (over() || tick() >= cap || (!event && tick() !== target)) return;
      waiting = true;
      expires = now() + settings.deadline * 1000;
      observe(++round, expires, tick() === 0 ? 'opening' : event ? 'events' : 'check-in');
    },
    get finished() { return over() || tick() >= cap; },
    get waiting() { return waiting; },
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
