// The maps the menus offer (single player and the multiplayer lobby): fixed ones with made-up names and hidden
// characters (MapKind in the sim; the end screen tells the story), and a random one generated each time, at each size
// the menus offer. Every map offered is there whatever the players: the chosen map decides the size, and it seats them if
// it has a start for each (a duel on an eight-start map leaves six free); with more players than its starts, the
// smallest map with enough starts is used.
import catalog from '../../crates/endfall-sim/menu-maps.json' with { type: 'json' };
import { mulberry } from '../engine/util.js';

/** Map characters, in the sim's MapKind order, with the story the end screen tells. */
export const MAP_KINDS = [
  { story: 'Old farm country: balanced fields and winding passes.' }, // Standard
  { story: 'The gold here ran ten times deeper than anywhere else.' }, // DeepFields
  { story: 'The richest ground lies in the middle, for whoever can hold it.' }, // EtherStorm (Heartland in player text)
  { story: 'Barely any rock to hide behind, so the attacks came fast.' }, // OpenPlains
  { story: 'Rock and narrow passes, made for holding chokepoints.' }, // Labyrinth
  { story: 'Picked nearly clean long ago: small fields, expand or starve.' }, // Barren
];
export const RANDOM_KINDS = MAP_KINDS.length;
export const SIZES = [{ size: 96, seats: 4 }, { size: 128, seats: 8 }];
/** The most players a game may have. */
export const MAX_PLAYERS = SIZES.at(-1).seats;

/** The maps: always the same layout (like the maps of 1998), plus a random one per size, generated each time. IDs
 *  are permanent wire values. Retired IDs 0–3 and 12–13 stay reserved. */
export const MAPS = catalog.filter(m => m.replacement === undefined);
/** One line per size for the field manual and in-game help. */
export const menuMapLines = SIZES.map(({ size, seats }) => {
  const names = MAPS.filter(m => m.size === size).map(m => m.name);
  return `${size}×${size} (up to ${seats} players): ${names.join(', ')}.`;
});

/** The map a new game opens on (single player's first visit, a new room): Dust Quarter, the standard character at
 *  96x96, two players on its four starts. */
export const DEFAULT_MAP = 4;
export const mapById = id => catalog.find(m => m.id === id);
export const retiredMap = id => [0, 1, 2, 3, 12, 13].includes(id);
/** Tiles across of the smallest offered size that seats `players`. */
export const sizeFor = (players) => (SIZES.find(s => s.seats >= players) || SIZES.at(-1)).size;
/** How many players map `i` seats (its starts). */
export const seatsOf = (i) => SIZES.find(s => s.size === mapById(i).size).seats;
export const fits = (i, players) => !!mapById(i) && seatsOf(i) >= players;
/** Map `i` if it seats `players`; else the smallest offered size's that does: its random map for a
 *  random one, else its first. */
export function fitMap(i, players) {
  if (fits(i, players)) return i;
  const size = sizeFor(players), random = mapById(i)?.random === true;
  return MAPS.find(m => m.size === size && (!random || m.random)).id;
}
/** Every start of a map from the menu's preview (engine `mapPreview`: one byte a tile, 4 over each start's 4x4 tiles):
 *  the tile at each block's middle, in reading order. The same whoever is seated where. */
export function startsOf(preview, w, h) {
  const out = [], at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? preview[y * w + x] : 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y) === 4 && at(x - 1, y) !== 4 && at(x, y - 1) !== 4) out.push({ tx: x + 2, ty: y + 2 });
  return out;
}

/** A map's line in the menus' list: its name and the players it seats ("Iron Compass · up to 8"). */
export const mapLabel = (i) => `${mapById(i).name} · up to ${seatsOf(i)}`;
/** What the menus say when map `i` is chosen: its label, and its line if it has one. */
export const mapNoteOf = (i) => `Map: ${mapLabel(i).replace(' · ', ' (')})`;

/** The team splits offered beyond FREE FOR ALL ('ffa'), by the number of players: even splits of allies in consecutive
 *  seats, which sit side by side on the map (the sim's seat_starts). Three, five and seven play free for all. */
const SPLITS = { 4: ['2v2'], 6: ['3v3'], 8: ['4v4', '2v2v2v2'] };
/** The teams a game of `players` may choose from, FREE FOR ALL first. */
export const teamsFor = (players) => ['ffa', ...(SPLITS[players] || [])];
/** The team of each seat for a choice of teams (empty: each its own): '2v2' with four is seats 0 and 1 against 2 and 3,
 *  '2v2v2v2' with eight four pairs, '4v4' the first four against the last four. */
export function teamList(players, teams) {
  if (teams === 'ffa' || !teamsFor(players).includes(teams)) return [];
  const size = +teams[0];
  return Array.from({ length: players }, (_, s) => Math.floor(s / size));
}

const FIRST = ['Ashen', 'Glass', 'Hollow', 'Iron', 'Sunken', 'Cinder', 'Pale', 'Shattered', 'Silent', 'Rust', 'Frozen', 'Amber', 'Broken', 'Ember', 'Gray', 'Last'];
const SECOND = ['Basin', 'Ridge', 'Reach', 'Mesa', 'Hollows', 'Expanse', 'Crossing', 'Wastes', 'Divide', 'Plateau', 'Gorge', 'Flats', 'Rim', 'Fields', 'Shelf', 'Sink'];
/** A name for a random map, the same every time for its seed. */
export function mapName(seed) { const r = mulberry(seed ^ 0x5bd1e995); return FIRST[Math.floor(r() * FIRST.length)] + ' ' + SECOND[Math.floor(r() * SECOND.length)]; }

/** The map a room's setup plays: its map if it seats the room's players (else `fitMap`'s: the relay never starts one
 *  that does not), a fixed one's layout or, for a random one, the room's seed (a character from it); and its size, the
 *  map's own. Every client derives the same from the setup. */
export function onlineMap(setup, m = mapById(fitMap(setup.map, setup.races.length))) {
  // The two-seat bot lab can supply a resolved map definition with its own fixed kind and terrain seed.
  return m.random ? { seed: setup.seed, kind: m.kind ?? setup.seed % RANDOM_KINDS, name: mapName(setup.seed), size: m.size } : { seed: m.seed, kind: m.kind, name: m.name, size: m.size };
}
