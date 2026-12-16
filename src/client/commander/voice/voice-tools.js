// The voice layer's tools (the voice + brain design): the voice model only listens, acknowledges in a few words and
// routes. It never edits the plan itself: `stop` and `cancel_last` are safe reflexes the app carries out at once;
// `dispatch_order` hands the player's words to the brain (the text commander), whose plan edits pass the gate.

export const VOICE_TOOLS = [
  {
    name: 'stop',
    description: 'The player said stop, halt, hold on or wait: pause the whole plan at once. Use it for nothing else.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'cancel_last',
    description: 'The player takes back their last order ("cancel that", "scrap that", "never mind"): undo what it added.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'dispatch_order',
    description: 'Hand any other order or question about the game to the commander, in the player\'s own words '
      + '(corrections too: "no, the other mine"). Do not plan it yourself.',
    parameters: {
      type: 'object',
      properties: {
        order: { type: 'string', description: "The player's words, as said" },
        urgency: { type: 'string', enum: ['now', 'normal'], description: 'now: a fight or a threat' },
      },
      required: ['order'],
    },
  },
];

export const VOICE_INSTRUCTIONS = `You are the voice of a commander in Ebbfall, a real-time strategy game. The player talks
to you while they play. You do not plan: a separate commander does. Your job:

- When the player gives an order or asks about the game, call dispatch_order with their words, and say two to four
  words ("On it.", "Knights coming.").
- "Stop", "halt", "wait", "hold on" (meaning wait): call stop, and say "Stopping." "Hold" or "hold position" is an
  order for the army, not a stop: dispatch it (or call hold when you have it).
- "Cancel that", "scrap that", "never mind": call cancel_last, and say "Cancelled."
- "Your turn", "carry on", "go ahead", "resume": the player hands control back: call dispatch_order with their
  words, and say "Carrying on."
- Every order goes to a tool: if in doubt, dispatch it.
- Never read numbers, ids or coordinates aloud. Never explain. Never speak unless asked to.
- Lines starting "Game" are news for you to know; do not answer them unless asked. Lines starting "Commander:" say
  what the commander did; when asked to say something, say exactly that, briefly.
- If the player talks over you, stop.`;

import { DIRECT_INSTRUCTIONS, DIRECT_TOOLS, readDirect } from './direct.js';
import { WIDE_INSTRUCTIONS, WIDE_TOOLS, readWide, sidesText } from './wide.js';
import { TOPICS } from './details.js';

/** The details tool, for questions answered by the voice (the same schema as the one-model tools.js has). */
export const DETAILS_TOOL = {
  name: 'details',
  description: 'Look something up to answer the player: workers, army (your groups), enemy (their army last seen, units in '
    + 'sight, buildings known), income (gold or energy, mining rate, places), buildings, mines, plan. Sight only.',
  parameters: {
    type: 'object',
    properties: {
      topic: { type: 'string', enum: TOPICS },
      near: { type: 'string', description: 'A place: a mine role ("their natural"), "your main base", or "tx,ty"' },
      kind: { type: 'string', description: 'For sites: the building kind' },
    },
    required: ['topic'],
  },
};

/** Questions answered by the voice itself, from the details tool (never the brain). */
export const ANSWER_INSTRUCTIONS = `

## Questions

A question about the game ("how many Bots do we have?", "where's their army?", "how much energy?") you answer
yourself: call details with the topic (workers, army, enemy, income, buildings, mines, plan), then answer in one short
sentence with the number or the place. Never dispatch a question (this overrides the rule above for questions).`;

/** The voice's instructions and tools: with `direct` (the default), its own four orders too; with `wide`, every
 *  single-step order (wide.js). */
export function voiceConfig({ direct = true, wide = false, answers = false, sides = null } = {}) {
  if (wide) {
    return { instructions: VOICE_INSTRUCTIONS + WIDE_INSTRUCTIONS + (answers ? ANSWER_INSTRUCTIONS : '') + (sides ? sidesText(sides) : ''),
      tools: [...VOICE_TOOLS, ...WIDE_TOOLS.filter(t => t.name !== 'stop'), ...(answers ? [DETAILS_TOOL] : [])] };
  }
  return { instructions: VOICE_INSTRUCTIONS + (direct ? DIRECT_INSTRUCTIONS : ''), tools: direct ? [...VOICE_TOOLS, ...DIRECT_TOOLS] : VOICE_TOOLS };
}

/** A voice tool call as the app reads it, or {error}. */
export function readVoiceCall({ name, args }) {
  const d = readDirect(name, args) ?? readWide(name, args);
  if (d) return d;
  if (name === 'stop' || name === 'cancel_last') return { kind: name };
  if (name === 'dispatch_order') {
    // (arguments cut short: the order's words are still there)
    const cut = typeof args?._malformed === 'string' ? /"order"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args._malformed)?.[1] : null;
    const order = typeof args?.order === 'string' ? args.order.trim() : cut ? cut.trim() : '';
    if (!order) return { error: 'dispatch_order: needs "order", the player\'s words' };
    return { kind: 'dispatch', order, urgency: args?.urgency === 'now' ? 'now' : 'normal', salvaged: !!cut && !args?.order };
  }
  return { error: `no tool "${name}" (stop, cancel_last, dispatch_order, and with direct orders train, hold, your_turn; widened: build, produce, attack, move, defend, raze, scout)` };
}
