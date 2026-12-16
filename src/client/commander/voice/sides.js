// Which side the player commands. The voice's session instructions name both sides and both peoples' units (yours and
// theirs), and every unit kind in the voice's own orders is checked against them: it never orders a unit its side
// lacks, and refuses an enemy unit by name with a short spoken line rather than guess. Pure.
import { vocabulary } from '../adapter.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (w) => /s$/i.test(w) ? w : w + 's';
const single = (w) => norm(w).replace(/^(the|our|my|more|some) /, '').replace(/ies$/, 'y').replace(/s$/, '');

/** Both peoples' unit names from the game's data tables (src/engine/pkg/data.js's default export):
 *  {me, them, mine, theirs}, e.g. sidesFor(data, 'Expedition', 'Kingdom'). */
export function sidesFor(data, me, them) {
  const side = (people) => {
    const v = vocabulary(data, people), fac = data.factions[v.key];
    const bl = [...new Set([...fac.buildBasic, ...fac.buildAdvanced])];
    return { name: v.people, units: [...new Set(bl.flatMap(b => data.buildings[b].trains ?? []))].map(k => data.units[k].name) };
  };
  const a = side(me), b = side(them);
  return { me: a.name, them: b.name, mine: a.units, theirs: b.units };
}

/** A unit kind checked against the sides: null when it is ours (or the sides are unknown), else {error, say}. */
export function sideCheck(unit, sides) {
  if (!sides || !unit) return null;
  const u = single(unit);
  if (sides.mine.some(n => single(n) === u)) return null;
  const theirs = sides.theirs.find(n => single(n) === u);
  if (theirs) return { error: `unit: ${theirs} is the enemy's, not ours`, say: `${plural(theirs)} are theirs, not ours.` };
  return { error: `unit: "${unit}" is not one of ours`, say: `We have no ${unit}.` };
}

/** The sides for the voice's instructions. */
export function sidesText(sides) {
  return `\n\n## Sides\n\nYou command the ${sides.me}; the enemy is the ${sides.them}. Your units (yours): ${sides.mine.join(', ')}.`
    + ` Their units (theirs): ${sides.theirs.join(', ')}. Only ever order yours; a unit of theirs you recognize, never train.`;
}
