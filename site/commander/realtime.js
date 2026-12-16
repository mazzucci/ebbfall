// OpenAI's Realtime API as the relay uses it for the voice commander: the voice's shared server side
// (src/client/commander/voice/server.js: the session config with its tools and instructions, the call's creation with
// the server key, its hang-up, the prices, a Worker's connect), and the sideband's host. The game object keeps its own
// sideband (voice.js) rather than server.js's Sideband: its state lives in storage so an eviction loses no spend, and
// it also traces transcripts, hangs up on a change of model, and checks the switches and the owner-only stage.
import { voiceSessionConfig, createCall, hangup, usageCost, priceOf, PRICES, TRANSCRIBE, API, workerConnect } from '../../src/client/commander/voice/server.js';
import { OPENAI_REALTIME } from '../../src/client/commander/voice/openai-realtime.js';
import { PEOPLES } from './peoples.js';

export { createCall, hangup, usageCost, priceOf, PRICES, TRANSCRIBE, API, workerConnect };
export const WS_HOST = 'wss://api.openai.com';
export const VOICE_MODEL = OPENAI_REALTIME.model;

/** The voice session (the voice's own config: its tools, the four direct orders, their instructions, semantic voice
 *  detection at the default eagerness, noise reduction; answers from details on), for `model`, naming `sides` (sidesOf)
 *  when given. */
export const voiceSession = (model = VOICE_MODEL, sides = null) => voiceSessionConfig({ model, sides });

/** The two sides of a game for the voice (sides.js sidesFor's shape) from the peoples' keys ('kingdom', 'expedition'):
 *  the player's, and the enemy's (the other people when the game did not say); null for a people not known. */
export function sidesOf(people, them = null) {
  const a = PEOPLES[people], b = PEOPLES[them] ?? PEOPLES[Object.keys(PEOPLES).find(k => k !== people)];
  if (!a || !b) return null;
  return { me: a.name, them: b.name, mine: a.units, theirs: b.units, myWorker: a.worker, theirWorker: b.worker };
}
