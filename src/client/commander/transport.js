// The commander's link to the relay (ARCHITECTURE.md, "Commander", the protocol): JSON text frames over a WebSocket,
// one socket per game. A transport is `{ send(msg), close(), listen(fn) }`; `fn` gets each relay frame as parsed here,
// and `{t: 'open'}` / `{t: 'closed', clean}` for the socket itself. The in-page mock (mock.js) has the same shape.

export const PROTO = 1;
/** The relay's error codes, and what the player reads for each (kindly: what happened and what to do). */
export const ERRORS = {
  auth: 'Sign in again to use the commander: OPTIONS, Commander.',
  limit: 'Daily limit reached: the commander is back tomorrow.',
  cap: 'The commander is not available right now.',
  off: 'The commander is not available right now.',
  busy: 'The commander is busy just now: try again soon.',
  proto: 'A newer version of Ebbfall is out: reload the page to use the commander.',
  model: 'The commander could not answer just now. Your plan carries on.',
  closed: 'The commander lost its connection. Your plan carries on.',
  notopen: "The commander isn't open yet.",
  terms: 'The terms changed: turn the commander on in OPTIONS to read and accept them.',
  maxtime: "The commander's time for this game is up.",
};
/** The codes after which this game's commander stops asking (reconnecting would get the same answer). Any refusal at
 *  hello is final too (turns.js), and so is a socket the relay closed with a code of its own (4000-4099: a refusal, or
 *  another tab taking the game over, which taking it back would only close); a `busy` without a close ("try again
 *  soon") and a later `proto` (one bad frame) are told and survived. */
export const FINAL = new Set(['auth', 'limit', 'cap', 'off', 'notopen', 'terms', 'maxtime']);
/** Whether a close code is the relay's own refusal (site/commander/session.js: 4000 + the refusal). */
export const refused = (code) => Number.isInteger(code) && code >= 4000 && code < 4100;
/** The refusal a relay's close code names (4000 + n: site/commander/session.js CLOSE). */
export const CLOSE_CODES = { 4001: 'auth', 4002: 'limit', 4003: 'cap', 4004: 'off', 4005: 'busy', 4006: 'proto', 4007: 'notopen', 4008: 'terms', 4009: 'maxtime' };

const whole = (v) => Number.isInteger(v) && v >= 0;

/** A relay frame (text) as an object the client knows, or null (not JSON, or not a frame of this protocol). */
export function parseFrame(text) {
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  switch (m.t) {
    // (`turn`, `seq`, `resumed`: the relay's last turn, its last frame number and whether it resumed this game)
    case 'ready': return { t: 'ready', mock: m.mock === true, today: m.today && typeof m.today === 'object' ? m.today : null,
      ...(whole(m.turn) ? { turn: m.turn } : {}), ...(whole(m.seq) ? { seq: m.seq } : {}), ...(typeof m.resumed === 'boolean' ? { resumed: m.resumed } : {}) };
    // (`s`: the frame's number, for a resumed link to skip what it had)
    case 'line': return whole(m.n) && m.line !== undefined && m.line !== null ? { t: 'line', n: m.n, line: m.line, ...(whole(m.s) ? { s: m.s } : {}) } : null;
    case 'done': return whole(m.n) ? { t: 'done', n: m.n, ...(m.usage ? { usage: m.usage } : {}), ...(whole(m.s) ? { s: m.s } : {}) } : null;
    case 'pong': return { t: 'pong' };
    // (frames `from`..`to` gone for good on a resume: the relay keeps only its last few)
    case 'gap': return whole(m.from) && whole(m.to) && m.to >= m.from ? { t: 'gap', from: m.from, to: m.to } : null;
    case 'error': return typeof m.code === 'string' ? { t: 'error', code: m.code, message: typeof m.message === 'string' ? m.message : '' } : null;
    default: return null;
  }
}

/** A client frame as text (the turn loop builds them: hello, turn, results, end). */
export const frameText = (msg) => JSON.stringify(msg);

/** A transport over a WebSocket at `url` (`WS`: the constructor, injectable for tests). Frames sent before the socket
 *  opens wait for it, in order. */
export function socketTransport(url, WS = WebSocket) {
  const fns = [], early = [];
  let ws = null, done = false;
  const tell = (m) => { for (const fn of fns) fn(m); };
  try { ws = new WS(url); } catch { queueMicrotask(() => tell({ t: 'closed', clean: false })); return { send() {}, close() {}, listen: (fn) => fns.push(fn) }; }
  ws.onopen = () => { for (const t of early.splice(0)) ws.send(t); tell({ t: 'open' }); };
  ws.onmessage = (e) => { const m = typeof e.data === 'string' ? parseFrame(e.data) : null; if (m) tell(m); };
  ws.onclose = (e) => { if (!done) { done = true; tell({ t: 'closed', clean: !!e?.wasClean, code: e?.code ?? 0 }); } };
  ws.onerror = () => {}; // (a close follows)
  return {
    send(msg) {
      if (done) return;
      const t = frameText(msg);
      if (ws.readyState === 1) ws.send(t); else early.push(t);
    },
    /** Closed on purpose (`reason`: 'parked', 'leaving'): no `closed` comes from it. */
    close(code = 1000, reason = '') { if (done) return; done = true; try { ws.close(code, reason); } catch { /* closing already */ } },
    listen: (fn) => fns.push(fn),
  };
}
