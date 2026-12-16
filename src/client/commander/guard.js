// An abandoned game stops costing: the commander's link is set aside ("parked": closed, nothing sent, so no model call
// runs) when the tab has been hidden for `hiddenS`, or when nobody has touched the game for `idleS` while the commander
// drives, after a "Still there?" with `idleGraceS` to answer. Watching is fine: any tap, click, key or word resets the
// clock. The numbers are the relay's (GET /api/commander/config); these are only the defaults. Pure: the time comes in.

export const GUARD = { pingS: 20, hiddenS: 120, idleS: 600, idleGraceS: 60 };

/** The guard's numbers from the relay's config, each a sane positive number or the default. */
export function guardConfig(c = {}) {
  const n = (v, d, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return { pingS: n(c?.pingS, GUARD.pingS, 2, 300), hiddenS: n(c?.hiddenS, GUARD.hiddenS, 1, 86400),
    idleS: n(c?.idleS, GUARD.idleS, 1, 86400), idleGraceS: n(c?.idleGraceS, GUARD.idleGraceS, 1, 3600) };
}

export class Guard {
  constructor(cfg = GUARD, now = 0) { this.cfg = { ...GUARD, ...cfg }; this.lastInput = now; this.hiddenAt = null; }

  /** The player did something (a tap, a click, a key, an order, a word): the idle clock starts again. */
  input(now) { this.lastInput = now; }

  /** The page hidden (`on`) or shown. */
  hidden(on, now) { this.hiddenAt = on ? (this.hiddenAt ?? now) : null; }

  /**
   * What to do now: null; `{ask: seconds left}` ("Still there?"); or `{park: 'hidden' | 'idle'}`. The idle clock runs
   * only while the commander drives a running game (a paused game or the player driving: nothing is spent by waiting).
   */
  check(now, { drives, paused }) {
    const c = this.cfg;
    if (this.hiddenAt !== null && now - this.hiddenAt >= c.hiddenS * 1000) return { park: 'hidden' };
    if (paused || drives !== 'commander') { this.lastInput = now; return null; }
    const idle = now - this.lastInput, limit = (c.idleS + c.idleGraceS) * 1000;
    if (idle >= limit) return { park: 'idle' };
    if (idle >= c.idleS * 1000) return { ask: Math.max(1, Math.ceil((limit - idle) / 1000)) };
    return null;
  }
}
