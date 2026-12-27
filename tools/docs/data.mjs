// The docs' view of the game's data (tools/docs/build.mjs): every name and number from the sim's tables (pkg/data.js,
// written by `npm run build:wasm`) and the words of src/engine/constants.js, arranged as the docs pages show them: each
// people's buildings in its Build list's order, each with the units it trains under it. Nothing here is written per
// unit: a rebalance, a renamed unit or a new kind changes the pages at the next build.
import { UNITS, BUILDINGS, FACTIONS, POP_MAX, GRID_MAX, PUMP_RATE, RECOVERY_DELAY, RECOVERY_RATE, RADIO } from '../../src/engine/constants.js';
import { DIFF_NAMES } from '../../src/engine/util.js';

/** Each people's page: its URL slug, the page's title, and the sim's race key. */
const PAGES = { humans: 'kingdom', vael: 'expedition' };

/** "a Barracks", "an Uplink" (constants.js adds the same words to a description). */
export const aName = (n) => `${/^[AEIOU]/.test(n) ? 'an' : 'a'} ${n}`;

/** A kind's description without the "Needs a X." constants.js adds (the docs show it as a chip). */
export function plainDesc(d) {
  const tail = d.req ? ` Needs ${aName(BUILDINGS[d.req].name)}.` : '';
  return tail && d.desc.endsWith(tail) ? d.desc.slice(0, -tail.length) : d.desc;
}

/** The words of a line, for telling whether two lines say the same: lower case, without punctuation and small words. */
const SMALL = new Set(['a', 'an', 'and', 'the', 'with', 'by', 'its', 'it', 'itself', 'no', 'of', 'to']);
export const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9]+/g)?.filter(w => !SMALL.has(w)) || []);
const within = (a, b) => [...a].every(w => b.has(w));

/** The sentence a machine's description ends with (constants.js): it is slower without the signal. The docs say it once,
 *  on the building that makes machines, and mark each machine with the signal dot. */
export const SIGNAL = / Needs signal: [^.]*\./;

/**
 * The lines an entry shows, from its role line (`what`) and its description: both, unless one says no more than the
 * other (their words, without small ones, the same or one inside the other): then the one that says more, the role line
 * when they are the same. A machine's "Needs signal" sentence is left to its building and the dot.
 */
export function lines(what, desc) {
  desc = desc.replace(SIGNAL, '');
  const w = words(what), d = words(desc);
  if (!what) return { role: '', desc };
  if (within(d, w)) return { role: what, desc: '' };
  if (within(w, d)) return { role: '', desc };
  return { role: what, desc };
}

/** One entry of a people's list: what its chips and lines show (`supply`: a unit's places, a building's +places;
 *  `signal`: a machine, which is slower without the signal). */
function entry(k, d, kind) {
  return {
    key: k, kind, name: d.name, what: d.what || '', cost: d.cost[0], supply: d.supply || 0,
    needs: d.req ? BUILDINGS[d.req].name : null, desc: plainDesc(d), signal: kind === 'unit' && SIGNAL.test(d.desc),
    ...lines(d.what || '', plainDesc(d)),
  };
}

/** The signal note a building that makes machines carries (once, for all of them), from the machines' own sentence. */
export function signalNote(units) {
  const u = units.find(x => x.signal);
  if (!u) return '';
  const m = UNITS[u.key].desc.match(SIGNAL)[0].trim(); // "Needs signal: slower outside ..."
  return m.replace(/^Needs signal: slower/, 'Its machines need signal: they are slower');
}

/** A people: its facts strip and its buildings (headquarters first, then the Build list's basic and advanced pages),
 *  each with the units it trains. A kind trained nowhere (the two healers the sim keeps) is on no page. */
function people(race) {
  const f = FACTIONS[race], slug = PAGES[race];
  const keys = [...new Set([f.hq, ...f.buildBasic, ...f.buildAdvanced])];
  const buildings = keys.map(k => {
    const units = (BUILDINGS[k].trains || []).map(u => entry(u, UNITS[u], 'unit'));
    return { ...entry(k, BUILDINGS[k], 'building'), units, note: signalNote(units) };
  });
  return {
    race, slug, path: `/docs/${slug}/`, name: `The ${f.name}`, short: f.name,
    grid: !!f.grid, cap: f.grid ? 'GRID' : 'POP', money: f.money,
    facts: [
      ['Resource', f.money === 'gold' ? 'gold' : `${f.money}, from ${f.ore}`],
      ['Cap', f.grid ? `the grid, up to ${GRID_MAX}` : `population, up to ${POP_MAX}`],
      ['Headquarters', BUILDINGS[f.hq].name],
      ['Workers', `${UNITS[f.worker].name}s`],
    ],
    buildings,
  };
}

export const PEOPLES = Object.keys(PAGES).map(people);
/** The order the docs list the two peoples in (the home's tiles, llms.txt): the Expedition first, as single player
 *  starts as it. PEOPLES keeps the sim's race order (How to play's diagrams follow it). */
export const SHOWN = ['expedition', 'kingdom'].map(slug => PEOPLES.find(p => p.slug === slug));

/** The links that open a game against the computer with its side and level chosen (src/client/basic-link.js): the one
 *  list behind /docs/play-vs-computer/, How to play, the home page's text without scripts (index.html; a test compares
 *  them) and llms.txt. */
export const STARTS = SHOWN.flatMap(p => DIFF_NAMES.slice(0, 3).map((level, i) => ({ side: p.slug, name: p.name, level, href: `/?side=${p.slug}&level=${i + 1}` })));
/** Every unit and building on the docs, by people (what a page must list: test/docs.test.js and the e2e check it). */
export const ROSTER = PEOPLES.map(p => ({ slug: p.slug, buildings: p.buildings.map(b => b.key), units: p.buildings.flatMap(b => b.units.map(u => u.key)) }));

/**
 * The figures the pages' copy may name (`{{n key}}` in tools/docs/copy/, `{{w key}}` in words): from the data, never
 * typed in the text.
 */
export const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const K = FACTIONS.humans, X = FACTIONS.vael;
export const FIGURES = {
  recoveryDelay: RECOVERY_DELAY,
  recoverySeconds: Math.round(1 / RECOVERY_RATE),
  popMax: POP_MAX,
  gridMax: GRID_MAX,
  marketSeconds: Math.round(1 / PUMP_RATE),
  castlePop: BUILDINGS[K.hq].supply,
  cottagePop: BUILDINGS[K.supply].supply,
  dataCenterGrid: BUILDINGS[X.hq].supply,
  substationGrid: BUILDINGS[X.supply].supply,
  villagersPerMine: UNITS[K.worker].mineCap,
  botsPerMine: UNITS[X.worker].mineCap,
  turbinesPerHq: BUILDINGS[X.market].perHq,
  dataCenterArea: RADIO.areas[X.hq],
};
/** A figure in words when it is ten or less ("four"), else its digits. */
export const inWords = (n) => WORDS[n] ?? String(n);
/** A kind's name by key (`{{name trooper}}` in the copy). */
export const nameOf = (k) => (UNITS[k] || BUILDINGS[k])?.name;
