// The voice's own orders (the fast path, arm (b) of the speed test): four kinds the voice model may carry out itself
// instead of handing them to the brain: stop (the gate's pause), hold, train N <unit>, your turn. Each becomes the same
// plan lines the brain would write, and goes through the same gate (epoch, idempotency, an order batch "undo that" can
// take back); the brain is shown them on its next call so it can correct them. Pure.

import { sideCheck } from './sides.js';
import { gameName, linesFor } from './lang.js';

/** The most a direct train takes; a larger count goes to the brain. */
export const DIRECT_MAX = 20;

export const DIRECT_TOOLS = [
  {
    name: 'train',
    description: 'The player asks for a number of one unit kind ("train five guards", "make three villagers"), at most 20: do it yourself. More than 20 goes to dispatch_order.',
    parameters: {
      type: 'object',
      properties: {
        unit: { type: 'string', description: 'The unit kind as said, e.g. "Guard"' },
        n: { type: 'integer', description: '1 to 20' },
      },
      required: ['unit', 'n'],
    },
  },
  {
    name: 'hold',
    description: 'The player says "hold", "hold position", "hold there": the army out in the field holds where it stands. ("Hold on" means wait: that is stop.)',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'your_turn',
    description: 'The player hands control back: "your turn", "carry on", "go ahead", "resume".',
    parameters: { type: 'object', properties: {}, required: [] },
  },
];

export const DIRECT_INSTRUCTIONS = `

## Orders you carry out yourself

Four kinds of order you carry out at once, with their own tools: "stop" or "hold on" (call stop), "hold" or "hold
position" (call hold), "train N <unit>" up to 20 (call train with the unit's English name and the number; "antrenează
cinci cavaleri": Knight, 5) and "your turn" or "carry on" ("e rândul tău": call your_turn). The app writes their
acknowledgment: write nothing yourself. Anything else, or anything with more to it ("train five knights and attack"),
goes to dispatch_order.`;

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20 };

/** A direct call's arguments checked: {kind, unit?, n?} or {error}. */
export function readDirect(name, args) {
  if (name === 'hold' || name === 'your_turn') return { kind: name };
  if (name !== 'train') return null;
  const unit = typeof args?.unit === 'string' ? args.unit.trim() : '';
  const raw = typeof args?.n === 'string' ? NUMBERS[args.n.toLowerCase()] ?? Number(args.n) : args?.n;
  if (!unit) return { error: 'train: needs "unit"' };
  if (!Number.isInteger(raw) || raw < 1 || raw > 50) return { error: 'train: "n" a whole number 1 to 50' };
  return { kind: 'train', unit, n: raw };
}

/**
 * The plan lines for a direct order. `ctx`: {header (commanderHeader), unitTile(id) -> [tx, ty] | null, nextId()}.
 * Returns {lines, words} (words: what the voice says if it said nothing), or {error}.
 */
export function directLines(order, ctx) {
  if (order.kind === 'train') {
    // (a unit our side lacks is refused by name, never guessed at: ctx.sides from sides.js)
    const bad = sideCheck(order.unit, ctx.sides, ctx.lang);
    if (bad) return bad;
    // (the game's name: the voice translates, and a Romanian one it passed as said is read here)
    const unit = gameName(order.unit), say = linesFor(ctx.lang);
    // (appended last, like any other order: a direct train jumps no queue)
    if (order.n > DIRECT_MAX) return { error: `train: more than ${DIRECT_MAX}: use dispatch_order`, toBrain: true };
    return { lines: [JSON.stringify({ id: ctx.nextId(), train: unit, n: order.n })], words: say.train(order.n, unit) };
  }
  if (order.kind === 'your_turn') {
    return { lines: [JSON.stringify({ op: 'drive', commander: 1 }), JSON.stringify({ op: 'resume' })], words: linesFor(ctx.lang).resume };
  }
  if (order.kind === 'hold') {
    const lines = [];
    // (the army out in the field: home stays home)
    for (const [label, g] of Object.entries(ctx.header?.groups ?? {}).filter(([l]) => l !== 'home').slice(0, 6)) {
      const tiles = g.units.map(ctx.unitTile).filter(Boolean);
      if (!tiles.length) continue;
      const tx = Math.round(tiles.reduce((a, t) => a + t[0], 0) / tiles.length);
      const ty = Math.round(tiles.reduce((a, t) => a + t[1], 0) / tiles.length);
      lines.push(JSON.stringify({ id: ctx.nextId(), hold: label, to: [tx, ty], r: Math.ceil(2 + Math.sqrt(tiles.length)) }));
    }
    if (!lines.length) return { error: 'hold: no army out to hold (it is at home)' };
    return { lines, words: linesFor(ctx.lang).hold };
  }
  return { error: `no direct order "${order.kind}"` };
}
