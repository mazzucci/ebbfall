import { store } from '../client/store.js';
import { context, endpoint } from './context.js';
import { history, minuteBucket } from './history.js';
import { excerpt, validEvent } from './schema.js';

// Nothing a page counts by itself reaches the beacon before a person has pressed or typed something on it (`touch`,
// listeners.js) or started a game: until then its errors and an opened challenge are held, and sent at the first touch.
// A crawler or link preview that runs the page, a prerender, or a visit closed while the game still loads never touches
// it (a navigator.webdriver check misses those), and none of them is a player's failure. A few at most are held.
const HELD = 8;

export function makeCounters(w, storage, now = Date.now) {
  let clock = null, left = false, mode = null, preference, touched = false;
  const held = [];
  const setting = () => preference ?? (storage.get('counts') === 'off' ? 'off' : 'on');
  function send(fields, playing) {
    if (!w || setting() === 'off') return false;
    const path = endpoint(w, storage);
    if (!path) return false;
    try {
      const event = { ...context(w), ...history(storage, now(), playing), ...fields };
      if (!validEvent(event)) return false;
      return w.navigator.sendBeacon(path, JSON.stringify(event));
    } catch { return false; } // A closed page or full queue must never interrupt play.
  }
  /** `send` once the page has been touched, or a game is on; else held for the first touch. */
  function count(fields, playing) {
    if (touched || playing) return send(fields, playing);
    if (held.length < HELD) held.push([fields, playing]);
    return false;
  }
  /** A person's press or key on the page (or a game started): what was held goes now, and the rest at once. */
  function touch() {
    if (touched) return;
    touched = true;
    for (const [fields, playing] of held.splice(0)) send(fields, playing);
  }
  return {
    setting,
    touch,
    set(value) {
      if (value !== 'off' && value !== 'on') return;
      storage.set('counts', value);
      // Read the stored value on each send so a switch in another tab takes effect here.
      preference = storage.get('counts') === value ? undefined : value;
    },
    start(fields, seconds) {
      touch();
      left = false;
      clock = seconds; mode = fields.mode;
      send({ event: 'start', ...fields }, true);
    },
    end(result) {
      if (clock) send({ event: 'end', result, minutes: minuteBucket(clock()), mode }, true);
      clock = null;
    },
    /** A challenge link sent: `via` 'game' (after a game), 'now' (SEND NOW) or 'back' (CHALLENGE THEM BACK). */
    challengeShared(via) { send(via === 'back' ? { event: 'challenge_back' } : { event: 'challenge_shared', via }, false); },
    /** A challenge link that opened its challenge (a good code). */
    challengeOpened() { count({ event: 'challenge_opened' }, false); },
    /** A room opened from a challenge (PLAY THEM LIVE). */
    challengeLive() { send({ event: 'challenge_live' }, false); },
    hide() {
      if (clock && !left) {
        // Browsers can fire both visibilitychange and pagehide. A hidden game can still finish later.
        left = send({ event: 'left', minutes: minuteBucket(clock()) }, true);
      }
    },
    stop() { clock = null; },
    error(kind, message) { count({ event: 'error', kind, message: excerpt(kind, message) }, !!clock); },
  };
}

export const counters = makeCounters(globalThis.window, store);

// The sim supplies the resolved peoples and teams, including RANDOM seats. No room or seat names enter the event.
export function startFields(mode, world, size, ai, diffs, diff) {
  const computers = world.factions.flatMap((people, i) => ai[i] ? [String(diffs[i] ?? diff) + people[0]] : []).join('');
  return { mode, size, seats: world.factions.length, teams: new Set(world.teams).size,
    people: world.factions[world.me], computers };
}
