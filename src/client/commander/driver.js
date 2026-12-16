// Who drives the seat (one driver at a time: ARCHITECTURE.md, "Commander"): the chip's words and what a tap on it
// does, from the plan's status, and when a player's selection takes control. Pure.
import { DRIVE_OP } from './adapter.js';

/** The chip for a plan status: null while the commander is off; else its text, its longer label (a screen reader's,
 *  and the title), who drives, and the drive edit a tap sends. */
export function chipState(status) {
  if (!status?.on) return null;
  if (status.driver === 'player') {
    return { text: 'You drive', drives: 'player', label: 'You drive. Tap to hand control back to the commander.', tap: Float64Array.from([DRIVE_OP, 1]) };
  }
  return { text: 'Commander drives', drives: 'commander', paused: !!status.paused,
    label: status.paused ? 'The commander drives, holding: type "your turn" to carry on. Tap to take control.' : 'The commander drives. Select a unit, give an order, or tap here to take control.',
    tap: Float64Array.from([DRIVE_OP, 0]) };
}

/** Whether a selection takes control from the commander: one of the player's own units in it while the commander
 *  drives (looking at an enemy, a mine or a building takes nothing; an order from a building does, in the sim). */
export const selectionTakes = (status, sel, me) => !!status?.on && status.driver !== 'player'
  && sel.some(e => e.kind === 'unit' && e.team === me && !e.dead);

/** The drive edit that takes control for the player. */
export const TAKE = Float64Array.from([DRIVE_OP, 0]);
