// Visible play's choreography (pure): the steps a player takes to give each kind of order through the real HUD, and
// when each lands in the time the sim gives the action (its lead: a quarter of a second or so a step, the sim's
// `lead`). The cursor glides to a step's target, then clicks: the units or the building selected (the panel and the
// command card show them), a command card button pressed, the build menu opened, the target clicked with the ripple.

/**
 * The steps for an announced action of `kind` ('train', 'research', 'hold', 'attack', 'build', 'move', 'gather',
 * 'repair'), what it makes `key`, and what the HUD shows now: `units` (the action has units: else a building's),
 * `selected` (they are the selection already: a repeat needs no new selection), `advanced` (a build on the build menu's
 * second page). Each step: `{to, act}`, `to` 'units', 'bldg', 'button' (with its `id`, the command card's `data-id`)
 * or 'target'; `act` 'select', 'mode' (the card's page: `mode`), 'press', or 'click' (the order's ripple).
 */
export function stepsOf(kind, key, { units = false, selected = false, advanced = false } = {}) {
  const pick = selected ? [] : [{ to: units ? 'units' : 'bldg', act: 'select' }];
  switch (kind) {
    case 'train': return [...pick, { to: 'button', id: 't_' + key, act: 'press' }];
    case 'research': return [...pick, { to: 'button', id: 'r_' + key, act: 'press' }];
    case 'hold': return [...pick, { to: 'button', id: 'hold', act: 'press' }];
    case 'attack': return [...pick, { to: 'button', id: 'attack', act: 'press' }, { to: 'target', act: 'click' }];
    case 'build': return [...pick, { to: 'button', id: 'build', act: 'mode', mode: 'build' },
      ...(advanced ? [{ to: 'button', id: 'build2', act: 'mode', mode: 'build2' }] : []),
      { to: 'button', id: 'b_' + key, act: 'press', ghost: true }, { to: 'target', act: 'click' }];
    default: return [...pick, { to: 'target', act: 'click' }]; // (move, gather, repair: a right click on the spot)
  }
}

/** The share of a step the cursor glides; it rests on its target for the rest, then clicks. */
export const GLIDE = 0.6;

/** When each of `n` steps clicks, in ms from the action's start, over `total` ms: evenly, the last as the sim carries
 *  the action out (never under 120 ms a step: a fast-forward's late announcement is drawn at a readable pace). */
export function stepTimes(n, total) {
  const T = Math.max(120 * n, total);
  return Array.from({ length: n }, (_, i) => (T * (i + 1)) / n);
}

/** Where step `i` is at `k` ms in (`times` from stepTimes): its index, the glide's progress 0..1, and whether its click
 *  has come. Past the last: the last step, done. */
export function phaseAt(times, k) {
  const i = times.findIndex(t => k < t);
  if (i < 0) return { i: times.length - 1, glide: 1, clicked: true };
  const from = i ? times[i - 1] : 0, span = times[i] - from;
  return { i, glide: Math.min(1, Math.max(0, (k - from) / (GLIDE * span))), clicked: false };
}
