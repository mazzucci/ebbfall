// Which side the player commands: a unit kind checked against both peoples' unit lists, so the voice never orders a
// unit its side lacks and refuses an enemy unit by name rather than guess. Pure; imported by direct.js and wide.js.
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (n, w) => n > 1 && !/s$/i.test(w) ? w + 's' : w;

const single = (w) => norm(w).replace(/^(the|our|my|more|some) /, '').replace(/ies$/, 'y').replace(/s$/, '');

/**
 * A unit kind checked against the sides (`sides`: {mine: [names], theirs: [names]}, the peoples' unit names): null when
 * it is ours (or the sides are unknown), else {error, say}. An enemy unit is refused by name, never guessed at.
 */
export function sideCheck(unit, sides) {
  if (!sides || !unit) return null;
  const u = single(unit);
  if (sides.mine.some(n => single(n) === u)) return null;
  const theirs = sides.theirs.find(n => single(n) === u);
  if (theirs) return { error: `unit: ${theirs} is the enemy's, not ours`, say: `${plural(2, theirs)} are theirs, not ours.` };
  return { error: `unit: "${unit}" is not one of ours`, say: `We have no ${unit}.` };
}

