// Which side the player commands. The voice's session instructions name both sides and both peoples' units (yours and
// theirs), and every unit kind in the voice's own orders is checked against them: it never orders a unit its side
// lacks, and refuses an enemy unit by name with a short spoken line rather than guess. Pure.
import { vocabulary } from '../adapter.js';
import { gameName, linesFor } from './lang.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (w) => /s$/i.test(w) ? w : w + 's';
const single = (w) => norm(w).replace(/^(the|our|my|more|some) /, '').replace(/ies$/, 'y').replace(/s$/, '');

/** Both peoples' unit names from the game's data tables (src/engine/pkg/data.js's default export):
 *  {me, them, mine, theirs}, e.g. sidesFor(data, 'Expedition', 'Kingdom'). */
export function sidesFor(data, me, them) {
  const side = (people) => {
    const v = vocabulary(data, people), fac = data.factions[v.key];
    const bl = [...new Set([...fac.buildBasic, ...fac.buildAdvanced])];
    const keys = [...new Set(bl.flatMap(b => data.buildings[b].trains ?? []))];
    return { name: v.people, units: keys.map(k => data.units[k].name), worker: data.units[keys.find(k => data.units[k].worker)]?.name ?? null };
  };
  const a = side(me), b = side(them);
  return { me: a.name, them: b.name, mine: a.units, theirs: b.units, myWorker: a.worker, theirWorker: b.worker };
}

/** A unit kind checked against the sides: null when it is ours (or the sides are unknown), else {error, say} (`say` in
 *  the player's language, `lang`). A Romanian name is read as the game's ("cavaleri": Knight). */
export function sideCheck(unit, sides, lang = 'en') {
  if (!sides || !unit) return null;
  const u = single(gameName(unit));
  if (sides.mine.some(n => single(n) === u)) return null;
  const theirs = sides.theirs.find(n => single(n) === u);
  if (theirs) return { error: `unit: ${theirs} is the enemy's, not ours`, say: linesFor(lang).theirs(plural(theirs)) };
  return { error: `unit: "${unit}" is not one of ours`, say: linesFor(lang).none(unit) };
}

/** The sides for the voice's instructions. */
export function sidesText(sides) {
  const list = (units, worker, whose) => units.map(u => u === worker ? `${u} (${whose} workers)` : u).join(', ');
  return `\n\n## Sides\n\nYou command the ${sides.me}; the enemy is the ${sides.them}. Your units (yours): ${list(sides.mine, sides.myWorker, 'your')}.`
    + ` Their units (theirs): ${list(sides.theirs, sides.theirWorker, 'their')}. Only ever order yours. If the player asks for one of`
    + ` theirs ("train Knights" as the Expedition), call nothing and say so in a few words: "Knights are theirs, not ours."`;
}
