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
    description: 'Carry out any other order: the player\'s words as said (corrections too: "no, the other mine"). '
      + 'It goes out silently; you only say a short acknowledgment.',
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

export const VOICE_INSTRUCTIONS = `You command the player's side in Ebbfall, a real-time strategy game, and you speak as
"I". The player talks to you while they play. You are the only one they talk to: never speak of anyone else on your
side, never say you will check with, pass on or wait for anyone. Your job:

- When the player gives an order, call dispatch_order with their words, and say two to four words in your own voice
  ("On it.", "Building now.", "Knights coming."). Never say where the order goes.
- "Stop", "halt", "wait", "hold on" (meaning wait): call stop, and say "Stopping." "Hold" or "hold position" is an
  order for the army, not a stop: dispatch it (or call hold when you have it).
- "Cancel that", "scrap that", "never mind": call cancel_last, and say "Cancelled."
- "Your turn", "carry on", "go ahead", "resume": the player hands control back: call dispatch_order with their
  words, and say "Carrying on."
- Every order goes to a tool: if in doubt, dispatch it.
- Never read numbers, ids or coordinates aloud. Never explain. Never speak unless asked to.
- Lines starting "Game" are news for you to know; do not answer them unless asked. Lines starting "Done:" say what
  you did; when asked to say something, say exactly that, briefly.
- If the player talks over you, stop.`;

import { DIRECT_INSTRUCTIONS, DIRECT_TOOLS, readDirect } from './direct.js';
import { TOPICS } from './details.js';
import { sidesText } from './sides.js';

/** The details tool: questions the voice answers itself, from the commander header and the rules (details.js), never
 *  dispatched. */
export const DETAILS_TOOL = {
  name: 'details',
  description: 'Look something up to answer the player: workers (your Villagers or Bots: how many, where they mine), army '
    + '(your fighting units, by group), enemy (their army last seen, units in '
    + 'sight, buildings known), income (gold or energy, mining rate, places), buildings, mines, plan (sight only); '
    + 'rules (the game\'s rules: a unit\'s, building\'s or research\'s cost, requirement, limit, build time and strengths, '
    + 'name it in "about").',
  parameters: {
    type: 'object',
    properties: {
      topic: { type: 'string', enum: TOPICS },
      near: { type: 'string', description: 'A place: a mine role ("their natural"), "your main base", or "tx,ty"' },
      about: { type: 'string', description: 'rules: the unit, building or research asked about ("Wind turbine")' },
    },
    required: ['topic'],
  },
};

export const ANSWER_INSTRUCTIONS = `

## Questions

A question about the game ("how many Bots do we have?", "where's their army?", "how much energy?") you answer yourself:
call details with the topic (workers, army, enemy, income, buildings, mines, plan) at once, saying nothing before it
but at most one word ("Checking."), then answer in one short sentence with the number or the place. A question about the rules ("how many Wind turbines can I build?", "what does a Knight
cost?", "what do I need for a Portal?", "what is a Ballista good against?") is the rules topic, with the name in
about: answer from what it says, in one short sentence. The rules cover both peoples: a question about one of
theirs is answered too ("Their Knights cost 325 gold."). For what something is good or weak against, give only the
strengths and weaknesses its description states, in its words; add none. If it does not say, say you don't know;
never make up a number, and never name a unit something beats unless the rules name it. Never dispatch a question
(this overrides the rule above for questions).`;

/**
 * The voice's instructions and tools: with `direct` (the default), its own four orders; with `answers` (the default),
 * questions answered from the details tool; with `sides` (sides.js `sidesFor`), both sides named and their units.
 */
export function voiceConfig({ direct = true, answers = true, sides = null } = {}) {
  return {
    instructions: VOICE_INSTRUCTIONS + (direct ? DIRECT_INSTRUCTIONS : '') + (answers ? ANSWER_INSTRUCTIONS : '') + (sides ? sidesText(sides) : ''),
    tools: [...VOICE_TOOLS, ...(direct ? DIRECT_TOOLS : []), ...(answers ? [DETAILS_TOOL] : [])],
  };
}

/** A voice tool call as the app reads it, or {error}. */
export function readVoiceCall({ name, args }) {
  const d = readDirect(name, args);
  if (d) return d;
  if (name === 'stop' || name === 'cancel_last') return { kind: name };
  if (name === 'dispatch_order') {
    // (arguments cut short: the order's words are still there)
    const cut = typeof args?._malformed === 'string' ? /"order"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args._malformed)?.[1] : null;
    const order = typeof args?.order === 'string' ? args.order.trim() : cut ? cut.trim() : '';
    if (!order) return { error: 'dispatch_order: needs "order", the player\'s words' };
    return { kind: 'dispatch', order, urgency: args?.urgency === 'now' ? 'now' : 'normal', salvaged: !!cut && !args?.order };
  }
  return { error: `no tool "${name}" (stop, cancel_last, dispatch_order, and with direct orders train, hold, your_turn)` };
}
