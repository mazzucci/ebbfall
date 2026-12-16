// The brain: the text commander that makes every plan edit (the voice layer only routes). A request carries the
// player's orders not yet carried out (in order, so a correction reads with what it corrects), the news since the
// last request, and, on the one automatic retry, the lines the game refused and why. It answers JSON lines in the
// text commander's format (claude/commander-lab/PROMPT.md), which the app sends through the gate.
//
//   think({orders: [{id, text}], news: [text], retry?: [result], header, status, tick}, signal) -> Promise<{lines}>
//
// The real brain is the relay's text commander (site/commander/, the relay agent's): `RelayBrain` documents the call.
// `MockBrain` stands in for key-free runs: the lab's phrase matcher on each order and its scripted play on news.

import { heard } from './mock.js';

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
/** Number words as digits ("train two villagers"), as a transcriber writes them and the phrase matcher can't read. */
export const digits = (t) => t.replace(/\b[a-z]+\b/g, (w) => NUMBERS.includes(w) ? String(NUMBERS.indexOf(w)) : w);

export class MockBrain {
  /**
   * @param {object} o
   * @param {(text: string, view: object) => string[]} o.order the phrase matcher (the lab's mockOrder)
   * @param {(view: object) => string[]} o.turn the scripted play (the lab's mockTurn)
   * @param {string} o.people  @param {number} o.size
   * @param {number} [o.latencyMs] a model's thinking time, so ordering hazards show
   */
  constructor({ order, turn, people, size, latencyMs = 0 }) {
    Object.assign(this, { orderFn: order, turnFn: turn, people, size, latencyMs });
    this.turns = 0;
    this.requests = 0;
  }

  async think(req, signal) {
    this.requests++;
    if (this.latencyMs) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, this.latencyMs);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(Error('aborted'), { name: 'AbortError' })); });
      });
    }
    const view = { turn: ++this.turns, tick: req.tick, lines: [], header: req.header, status: req.status, people: this.people,
      size: this.size };
    const lines = [];
    if (req.orders.length) for (const o of req.orders) lines.push(...this.orderFn(digits(heard(o.text).toLowerCase()), { ...view, turn: ++this.turns }));
    else lines.push(...this.turnFn(view));
    return { lines: lines.filter(l => !l.includes('"say"')), says: lines.filter(l => l.includes('"say"')).map(l => JSON.parse(l).say) };
  }
}

/**
 * The relay's text commander as the brain (not wired here: the relay agent owns site/commander/). The interface it is
 * expected to serve, so both sides can build to it:
 *   POST <relay>/commander/think  {game, orders: [{id, text}], news: [text], retry?: [text], turn: <the turn text the
 *     lab renders: header and plan>}  ->  {lines: [JSON line], says?: [text], usage?: {...}}
 * The request is cancellable (AbortSignal): a newer epoch aborts it.
 */
export class RelayBrain {
  constructor({ url, fetch = globalThis.fetch }) { this.url = url; this.fetch = fetch; }

  async think(req, signal) {
    const r = await this.fetch(this.url, { method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orders: req.orders, news: req.news, retry: req.retry, turn: req.turnText }) });
    if (!r.ok) throw Error(`brain: ${r.status}`);
    return r.json();
  }
}
