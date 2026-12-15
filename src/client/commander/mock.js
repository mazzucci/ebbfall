// The in-page mock relay (`?commanderMock=1`, and the unit tests): the shared mock model answers each turn locally,
// line by line as a relay streams them, with the same frames as the real relay (transport.js). No network, no sign-in.
// (claude/commander-lab/mock.mjs: the relay's mock model too, until its logic moves to a shared module.)
import { mockTurn, mockOrder } from '../../../claude/commander-lab/mock.mjs';

/** People's keys as the mock's book has them. */
const PEOPLE = { kingdom: 'kingdom', humans: 'kingdom', expedition: 'expedition', vael: 'expedition' };

/** A mock transport; `gap` ms between streamed lines (0: each on the next task), `later` the scheduler. */
export function mockTransport({ gap = 120, later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const fns = [];
  let hello = null, closed = false, busy = Promise.resolve();
  const tell = (m) => { if (!closed) for (const fn of fns) fn(m); };
  const wait = (ms) => new Promise(r => later(r, ms));
  /** One turn's reply, in order after any still streaming (one turn in flight, as the relay keeps it). */
  const answer = (turn) => {
    busy = busy.then(async () => {
      const view = { turn: turn.n, tick: turn.header?.tick ?? 0, lines: turn.lines ?? [], header: turn.header,
        status: turn.header?.plan ?? { items: [] }, people: PEOPLE[String(hello.people).toLowerCase()] ?? 'kingdom', size: hello.size };
      let lines;
      try { lines = [...(turn.typed ? mockOrder(turn.typed, view) : []), ...mockTurn(view)]; } catch (e) { tell({ t: 'error', code: 'model', message: String(e?.message ?? e) }); return; }
      for (const text of lines) { await wait(gap); tell({ t: 'line', n: turn.n, line: JSON.parse(text) }); }
      await wait(gap);
      tell({ t: 'done', n: turn.n });
    });
  };
  later(() => tell({ t: 'open' }), 0);
  return {
    send(msg) {
      if (closed) return;
      if (msg.t === 'hello') { hello = msg; later(() => tell({ t: 'ready', mock: true, today: { games: 0, limit: 0 } }), 0); }
      else if (msg.t === 'turn' && hello && msg.header) answer(msg);
    },
    close() { closed = true; },
    listen: (fn) => fns.push(fn),
  };
}
