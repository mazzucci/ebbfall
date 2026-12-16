// The voice's own orders (the fast path, arm (b) of the speed test): four kinds the voice model may carry out itself
// instead of handing them to the brain: stop (the gate's pause), hold, train N <unit>, your turn. Each becomes the same
// plan lines the brain would write, and goes through the same gate (epoch, idempotency, an order batch "undo that" can
// take back); the brain is shown them on its next call so it can correct them. Pure.

export const DIRECT_TOOLS = [
  {
    name: 'train',
    description: 'The player asks for a number of one unit kind ("train five guards", "make three villagers"): do it yourself.',
    parameters: {
      type: 'object',
      properties: {
        unit: { type: 'string', description: 'The unit kind as said, e.g. "Guard"' },
        n: { type: 'integer', description: '1 to 50' },
      },
      required: ['unit', 'n'],
    },
  },
  {
    name: 'hold',
    description: 'The player says "hold", "hold position", "hold there": the army holds where it stands.',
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

Four kinds of order you do yourself, without the commander: "stop" (call stop), "hold" (call hold), "train N <unit>"
(call train with the unit and the number) and "your turn" or "carry on" (call your_turn). Say two or three words with
it ("Five Guards.", "Holding.", "Carrying on."). Anything else, or anything with more to it ("train five knights and
attack"), goes to dispatch_order.`;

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
    return { lines: [JSON.stringify({ id: ctx.nextId(), train: order.unit, n: order.n, pos: 0 })],
      words: `Training ${order.n} ${order.n > 1 && !/s$/i.test(order.unit) ? order.unit + 's' : order.unit}.` };
  }
  if (order.kind === 'your_turn') {
    return { lines: [JSON.stringify({ op: 'drive', commander: 1 }), JSON.stringify({ op: 'resume' })], words: 'Carrying on.' };
  }
  if (order.kind === 'hold') {
    const lines = [];
    for (const [label, g] of Object.entries(ctx.header?.groups ?? {}).slice(0, 6)) {
      const tiles = g.units.map(ctx.unitTile).filter(Boolean);
      if (!tiles.length) continue;
      const tx = Math.round(tiles.reduce((a, t) => a + t[0], 0) / tiles.length);
      const ty = Math.round(tiles.reduce((a, t) => a + t[1], 0) / tiles.length);
      lines.push(JSON.stringify({ id: ctx.nextId(), hold: label, to: [tx, ty], r: Math.ceil(2 + Math.sqrt(tiles.length)) }));
    }
    if (!lines.length) return { error: 'hold: no army to hold' };
    return { lines, words: 'Holding.' };
  }
  return { error: `no direct order "${order.kind}"` };
}
