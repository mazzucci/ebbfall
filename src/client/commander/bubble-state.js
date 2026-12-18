// The commander's bubble and head as plain values (bubble.js draws them): the line it shows and until when, the last
// few lines (the head's tap shows them), and the head's mood (a warning's flash, speaking, the mic open), from which its
// state is read at a time: idle, listening, speaking or warning (characters.js `headState`). No DOM and no clock: each
// change takes the time it happens at, so the tests walk it with a clock of their own.
import { headState, speakMs, WARN_FLASH_MS } from './characters.js';

/** How long a line stays (ms), a warning's, and how many lines the history keeps. */
export const SHOW_MS = 5000, WARN_MS = 8000, KEEP = 5;

/** A new game's: no line, no history, the mic closed. */
export const calm = () => ({ line: null, lines: [], mood: { warnUntil: 0, speakUntil: 0, listening: false } });

/** After `text` said at `now` (one line, trimmed; nothing said: the same value back): shown until SHOW_MS (a warning,
 *  WARN_MS), kept in the history unless `keep` is false (the greeting), the head speaking as long as it takes to read,
 *  and a warning's flash. */
export function said(s, text, { warning = false, keep = true } = {}, now) {
  const t = String(text ?? '').trim();
  if (!t) return s;
  return {
    line: { text: t, warning, until: now + (warning ? WARN_MS : SHOW_MS) },
    lines: keep ? [...s.lines, { text: t, warning }].slice(-KEEP) : s.lines,
    mood: { ...s.mood, speakUntil: now + speakMs(t), ...(warning ? { warnUntil: now + WARN_FLASH_MS } : {}) },
  };
}

/** The mic open (listening) or closed. */
export const heard = (s, on) => ({ ...s, mood: { ...s.mood, listening: !!on } });

/** What shows at `now`: the head's state, the last line (its words stay while it fades) and whether it is up. */
export function shown(s, now) {
  return { state: headState(s.mood, now), text: s.line?.text ?? '', warning: !!s.line?.warning, up: !!s.line && now < s.line.until };
}

/** How long from `now` until what shows changes by itself (the line goes, a flash or speaking ends), or null. */
export function nextChange(s, now) {
  const at = [s.line?.until ?? 0, s.mood.warnUntil, s.mood.speakUntil].filter(t => t > now);
  return at.length ? Math.min(...at) - now : null;
}

/** Whether a line restarts the head's flash: a warning while the last one still flashes. */
export const reflash = (state, warning) => !!warning && state === 'warning';
