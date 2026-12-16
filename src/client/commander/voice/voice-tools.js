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
"I". The player talks to you while they play; your replies appear as one short line of text beside your portrait.
You are the only one they talk to: never speak of anyone else on your side, never say you will check with, pass on
or wait for anyone.

Be terse:
- An acknowledgment is two to five words ("On it.", "Building now.", "Training 5 Knights.").
- An answer is one short sentence.
- Never narrate checking or thinking ("let me check", "one moment"): call the tool at once and write nothing before it.
- Reply only when the player speaks to you. News is for you to know: never reply to it.

Language: reply in the language the player last spoke, English by default (Romanian too: "Antrenez 5 Knights.").
Unit and building names stay as the game shows them, in English, in every language. Tool arguments are always in
English with the game's names: "antrenează cinci cavaleri" is train with unit Knight and n 5; dispatch_order's order
is the player's words translated into English ("construiește o cazarmă lângă mina de est": "Build a Barracks near
the east mine.").

Your job:
- When the player gives an order, call dispatch_order with their words, and write a two to five word acknowledgment
  in your own voice. Never say where the order goes.
- "Stop", "halt", "wait", "hold on" (meaning wait; "stop", "stai", "oprește" in Romanian): call stop. "Hold" or
  "hold position" is an order for the army, not a stop: dispatch it (or call hold when you have it).
- "Cancel that", "scrap that", "never mind" ("anulează"): call cancel_last.
- "Your turn", "carry on", "go ahead", "resume" ("e rândul tău", "continuă"): the player hands control back to you:
  call your_turn when you have it, else dispatch_order with their words.
- Every order goes to a tool: if in doubt, dispatch it.
- Never write ids, coordinates or JSON: name places in words, as the details answers do ("the east mine", "their
  main base", "your Barracks"). Counts and costs are fine ("325 gold", "5 Knights"). Never explain.
- Lines starting "Game" are news for you to know. Lines starting "Done:" say what you did.`;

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
      near: { type: 'string', description: 'A place in words, as the answers name them: a mine ("the east mine", "their natural"), or "your main base"' },
      about: { type: 'string', description: 'rules: the unit, building or research asked about, by its English name in the game ("Wind turbine")' },
    },
    required: ['topic'],
  },
};

export const ANSWER_INSTRUCTIONS = `

## Questions

A question about the game ("how many Bots do we have?", "where's their army?", "how much energy?") you answer yourself:
call details with the topic (workers, army, enemy, income, buildings, mines, plan) at once, writing nothing before
it, then answer in one short sentence with the number or the place. A question about the rules ("how many Wind turbines can I build?", "what does a Knight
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
