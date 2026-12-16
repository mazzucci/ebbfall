// The widened fast path (arm B of the second speed test): the voice model carries out every single-step order itself,
// through plan-edit tools that map onto the existing plan items (no new sim commands). Places and groups are named, never
// tiles: the engine resolves them from the commander header (mine roles, landmarks, "the east mine"; the army, home, a
// unit kind, a group label), picks building spots from the header's candidate sites, and refuses (with a short line to
// say) anything it can't resolve, rather than guess. The lines go through the same gate as every edit (epoch,
// idempotency, undo), and the brain reviews them on its next turn. Pure.
import { DIRECT_TOOLS, DIRECT_MAX } from './direct.js';
import { sideCheck } from './sides.js';

export { sideCheck };

const placeArg = { type: 'string', description: 'A named place as said: "their natural", "their main", "our base", "our natural", "the east mine", a landmark' };
const groupArg = { type: 'string', description: 'Who: "army" (everyone), "home", a unit kind ("knights"), or a group label' };

export const WIDE_TOOLS = [
  ...DIRECT_TOOLS,
  { name: 'build', description: 'Build one building near a named place ("barracks by the east mine"): the game picks the spot.',
    parameters: { type: 'object', properties: { kind: { type: 'string', description: 'The building, e.g. "Barracks"' }, near: placeArg }, required: ['kind'] } },
  { name: 'produce', description: 'Keep making one unit kind ("keep making archers").',
    parameters: { type: 'object', properties: { unit: { type: 'string' } }, required: ['unit'] } },
  { name: 'attack', description: 'Attack-move a group to a named place ("attack their natural").',
    parameters: { type: 'object', properties: { group: groupArg, place: placeArg }, required: ['place'] } },
  { name: 'move', description: 'Move a group to a named place without fighting on the way ("pull back to our base").',
    parameters: { type: 'object', properties: { group: groupArg, place: placeArg }, required: ['place'] } },
  { name: 'defend', description: 'Defend a named place ("defend our natural").',
    parameters: { type: 'object', properties: { place: placeArg }, required: ['place'] } },
  { name: 'raze', description: 'Burn the enemy buildings at a named place ("burn their base").',
    parameters: { type: 'object', properties: { place: placeArg }, required: ['place'] } },
  { name: 'scout', description: 'Scout a named place, or the unexplored mines when none is named.',
    parameters: { type: 'object', properties: { place: placeArg }, required: [] } },
];

export const WIDE_INSTRUCTIONS = `

## Orders you carry out yourself

Every single-step order you do yourself, with one tool: stop ("stop", "hold on"), hold ("hold", "hold position"),
train ("train five guards", at most 20), produce ("keep making archers"), build ("a barracks by the east mine"),
attack, move, defend, raze ("burn their base"), scout, your_turn ("your turn", "carry on"). Two orders in one breath
("attack their natural, burn it") are two tools. Name places as said ("their natural", "their main", "our base", "our
natural", "the east mine") and groups as said ("army" when none is named). Say two or three words with it ("Barracks
going up.", "Attacking."). If a place, group or kind is unclear, ask in a few words; never guess. Anything with more
steps or a plan in it ("take their natural and hold it", "expand when it's safe") goes to dispatch_order.`;

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9, ]+/g, ' ').replace(/\s+/g, ' ').trim();
const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20 };
const DIRS = { east: (m) => m.tx, west: (m) => -m.tx, south: (m) => m.ty, north: (m) => -m.ty };
const ROLES = [
  [/^(the )?(their|enemy s|enemy|the enemy s) (natural|expansion)$/, 'their natural'],
  [/^(the )?(their|enemy s|enemy|the enemy s) (main|main base|base|home|town)$|^(the )?enemy base$/, 'their main'],
  [/^(the )?(our|your|my) (natural|expansion)$/, 'your natural'],
  [/^(the )?(our|your|my) (main|main base|base|home|town)$|^home$|^base$/, 'your main'],
];

/** A named place: {point (a role or a tile, as plan lines take it), tile (for spots and the cursor), mine?, name} or
 *  {error, say}. */
export function placeOf(header, said) {
  const s = norm(said).replace(/^(to|at|by|near|on) /, '');
  const fail = { error: `place: "${said}" is not one I know`, say: 'Which place?' };
  if (!s) return fail;
  const mineByRole = (role) => header.mines.find(m => m.role === role);
  for (const [re, role] of ROLES) {
    if (!re.test(s)) continue;
    const m = mineByRole(role);
    if (!m) return fail;
    return { point: role, tile: [m.tx, m.ty], mine: role, name: role };
  }
  let x = /^(the )?(east|west|north|south)(ern)? mine$/.exec(s);
  if (x) {
    // (a mine near our main base, the furthest that way)
    const me = header.landmarks.find(l => l.name === 'your main base') ?? header.starts.find(t => t.who === 'you');
    const near = header.mines.filter(m => (m.tx - me.tx) ** 2 + (m.ty - me.ty) ** 2 <= 40 * 40);
    if (!near.length) return fail;
    const m = [...near].sort((a, b) => DIRS[x[2]](b) - DIRS[x[2]](a) || a.id - b.id)[0];
    return { point: [m.tx, m.ty], tile: [m.tx, m.ty], mine: m.id, name: `the ${x[2]} mine` };
  }
  const mark = header.landmarks.find(l => norm(l.name) === s || norm(l.name).replace(/^the /, '') === s.replace(/^the /, ''));
  if (mark) return { point: [mark.tx, mark.ty], tile: [mark.tx, mark.ty], name: mark.name };
  x = /^(\d+) ?, ?(\d+)$/.exec(s);
  if (x) return { point: [Number(x[1]), Number(x[2])], tile: [Number(x[1]), Number(x[2])], name: s };
  return fail;
}

/** A named group: a plan group (a label, or a selector) or {error, say}. */
export function groupOf(header, said) {
  const s = norm(said);
  if (!s || /^(army|the army|everyone|everything|all|all units|troops|the troops|our army|forces)$/.test(s)) return { group: { select: {} } };
  if (s === 'home' || s === 'the home group') {
    return header.groups?.home ? { group: 'home' } : { error: 'group: nobody at home', say: 'Nobody at home.' };
  }
  if (header.groups?.[s]) return { group: s };
  // a unit kind ("knights", "the archers"): every one of them (the gate's adapter checks the kind)
  const kind = s.replace(/^(the|all|our|my) /, '');
  if (/^[a-z ]+$/.test(kind) && kind.split(' ').length <= 2) return { group: { select: { kinds: [kind] } } };
  return { error: `group: "${said}" is not one I know`, say: 'Which units?' };
}

/** A widened call's arguments as an order: {kind, ...} or null (not a widened tool). */
export function readWide(name, args) {
  const a = args ?? {};
  switch (name) {
    case 'build': return { kind: 'build', building: String(a.kind ?? '').trim(), near: a.near ?? 'our base' };
    case 'produce': return { kind: 'produce', unit: String(a.unit ?? '').trim() };
    case 'attack': case 'move': return { kind: name, group: a.group ?? 'army', place: a.place };
    case 'defend': case 'raze': return { kind: name, place: a.place };
    case 'scout': return { kind: 'scout', place: a.place ?? null };
    default: return null;
  }
}

const plural = (n, w) => n > 1 && !/s$/i.test(w) ? w + 's' : w;

/** The side lines for the voice's instructions. */
export function sidesText(sides) {
  return `\n\n## Sides\n\nYou command the ${sides.me}; the enemy is the ${sides.them}. Your units (yours): ${sides.mine.join(', ')}.`
    + ` Their units (theirs): ${sides.theirs.join(', ')}. Only ever order yours; a unit of theirs you recognize, never train.`
    + ' "Build more drones" or "more archers" is produce, a single-step order.';
}

/**
 * The plan lines for a widened order. `ctx`: {header, nextId()}. Returns {lines, words, target} (target: the tile the
 * cursor and camera go to) or {error, say}.
 */
export function wideLines(order, ctx) {
  const h = ctx.header, id = () => ctx.nextId();
  const placed = (p) => p && !p.error ? p : null;
  switch (order.kind) {
    case 'build': {
      if (!order.building) return { error: 'build: which building?', say: 'Build what?' };
      const place = placeOf(h, order.near);
      if (place.error) return place;
      const key = Object.keys(h.sites ?? {}).find(k => norm(k) === norm(order.building) || norm(k) + 's' === norm(order.building)
        || norm(k) === norm(order.building).replace(/^an? /, ''));
      if (!key) return { error: `build: no spot for "${order.building}" now`, say: `No spot for a ${order.building}.` };
      // a headquarters by a mine goes by the mine (the sim picks the spot); the rest take the nearest candidate site
      const hqByMine = place.mine !== undefined && (key === 'Castle' || key === 'Data center');
      if (hqByMine) return { lines: [JSON.stringify({ id: id(), build: key, mine: place.mine })], words: `${key} going up.`, target: place.tile };
      const d = (s) => (s.tx - place.tile[0]) ** 2 + (s.ty - place.tile[1]) ** 2;
      const site = [...h.sites[key]].sort((a, b) => d(a) - d(b))[0];
      return { lines: [JSON.stringify({ id: id(), build: key, at: [site.tx, site.ty] })], words: `${key} going up.`, target: [site.tx, site.ty] };
    }
    case 'produce': {
      if (!order.unit) return { error: 'produce: which unit?', say: 'Which units?' };
      const bad = sideCheck(order.unit, ctx.sides);
      if (bad) return bad;
      return { lines: [JSON.stringify({ id: id(), produce: { mix: { [order.unit.replace(/^(more|some) /i, '')]: 1 } } })], words: `Keeping ${plural(2, order.unit.replace(/^(more|some) /i, ''))} coming.`, target: null };
    }
    case 'attack': case 'move': {
      const place = placeOf(h, order.place);
      if (place.error) return place;
      const g = groupOf(h, order.group);
      if (g.error) return g;
      const kinds = g.group?.select?.kinds ?? [];
      for (const k of kinds) { const bad = sideCheck(k, ctx.sides); if (bad) return bad; }
      return { lines: [JSON.stringify({ id: id(), [order.kind]: g.group, to: place.point })],
        words: order.kind === 'attack' ? 'Attacking.' : 'Moving.', target: place.tile };
    }
    case 'defend': {
      const place = placeOf(h, order.place);
      if (place.error) return place;
      return { lines: [JSON.stringify({ id: id(), defend: place.point, r: 14 })], words: 'Defending.', target: place.tile };
    }
    case 'raze': {
      const place = placeOf(h, order.place);
      if (place.error) return place;
      return { lines: [JSON.stringify({ id: id(), raze: { at: place.point, r: 16 } })], words: 'Burning it.', target: place.tile };
    }
    case 'scout': {
      const place = order.place ? placed(placeOf(h, order.place)) : null;
      if (order.place && !place) return placeOf(h, order.place);
      return { lines: [JSON.stringify({ id: id(), scout: { places: place ? [place.point] : 'unexplored' } })], words: 'Scouting.',
        target: place?.tile ?? null };
    }
    default: return { error: `no widened order "${order.kind}"`, say: 'I can\'t do that.' };
  }
}

export { DIRECT_MAX, NUMBERS };
