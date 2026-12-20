// The screen kept awake (the Screen Wake Lock API) while the player may only be watching: any game running in view
// (main.js, at the HUD's pace: `wake.set('game', screenAwake(...))`: single player, online and the guided game, the
// commander's games among them; a pause, the end card or the menu lets the screen sleep), or the voice's mic open
// (`wake.hold('voice')` / `wake.release('voice')`). Held while any reason is; each reason counts once, however often it
// is held, and one lock serves them all. The page hidden, the lock goes (the browser drops it too); it is asked for
// again once the page is visible and a reason still holds. Unsupported, refused or rejected: nothing happens, and
// nothing is logged or thrown (the game loop calls in).

/** Whether a game keeps the screen on: started, not over, nothing over it (the menu, the end card, the leave dialog,
 *  OPTIONS, the Home Screen card: main.js `overlay`) and not paused (the pause card: online too, where the game runs on
 *  under it). The help sheet leaves the game running, so it keeps the screen on. */
export const screenAwake = ({ started, over, card, paused }) => !!started && !over && !card && !paused;

/** A wake lock over `nav.wakeLock` and `doc`'s visibility (both injectable for the tests). */
export function wakeLock(nav = globalThis.navigator, doc = globalThis.document) {
  const api = typeof nav?.wakeLock?.request === 'function' ? nav.wakeLock : null;
  const reasons = new Set();
  let sentinel = null, asking = false;
  const visible = () => !doc || (doc.visibilityState ? doc.visibilityState === 'visible' : !doc.hidden);
  const quiet = (f) => { try { const p = f(); if (p && typeof p.then === 'function') p.then(null, () => {}); } catch { /* silent */ } };

  function acquire() {
    if (sentinel?.released) sentinel = null; // (dropped by the browser without our hearing of it)
    if (!api || sentinel || asking || !reasons.size || !visible()) return;
    asking = true;
    let p;
    try { p = api.request('screen'); } catch { asking = false; return; }
    Promise.resolve(p).then((s) => {
      asking = false;
      if (!s) return;
      if (!reasons.size || !visible()) { quiet(() => s.release()); return; } // (every reason went, or the page, while we asked)
      sentinel = s;
      quiet(() => s.addEventListener?.('release', () => { if (sentinel === s) sentinel = null; }));
    }, () => { asking = false; });
  }
  function drop() {
    const s = sentinel; sentinel = null;
    if (s) quiet(() => s.release());
  }
  const sync = () => { try { if (reasons.size) acquire(); else drop(); } catch { /* silent */ } };

  if (api && typeof doc?.addEventListener === 'function') {
    quiet(() => doc.addEventListener('visibilitychange', () => { try { if (visible()) sync(); else drop(); } catch { /* silent */ } }));
  }

  /** Keep the screen awake for `reason` (again: no change). */
  const hold = (reason) => { if (reasons.has(reason)) return; reasons.add(reason); sync(); };
  /** `reason` no longer needs it; the lock goes with the last reason. */
  const release = (reason) => { if (reasons.delete(reason)) sync(); };
  return {
    hold, release,
    /** Hold or release `reason` by `on` (cheap to call each frame). */
    set: (reason, on) => (on ? hold(reason) : release(reason)),
    /** Whether a lock is held now (the tests' read). */
    held: () => !!sentinel && !sentinel.released,
    /** The reasons holding it, sorted (the tests' read). */
    reasons: () => [...reasons].sort(),
  };
}

/** The page's wake lock. */
export const wake = wakeLock();
