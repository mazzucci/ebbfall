// The player's language (Stelian, Dec 16: the commander understands Romanian and replies in the language the player
// last spoke; English by default). The game's names stay English in every language ("Antrenez 5 Knights."). Here:
// telling Romanian from English in what was heard, the Romanian names players use for units and buildings (the voice
// translates its tool arguments; these catch a name it passed as said), and the app's own lines in either language.
// Pure.

export const LANGS = ['en', 'ro'];

const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\s+/g, ' ').trim();

// (Romanian words that are not English ones: function words, and the verbs and nouns of orders and questions)
// (never a word English has too: "am", "care", "robot", "turbine" told English players they spoke Romanian)
const RO_WORDS = new Set(('si sa nu este sunt cati cate avem unde cand cum ce pe la cu din spre langa '
  + 'construieste construiti antreneaza antrenati fa faceti ataca atacati opreste stai anuleaza continua randul tau '
  + 'mai multe doi doua trei patru cinci sase sapte opt noua zece mina minei baza bazei noastre nostri lor lui ei '
  + 'cazarma cazarmi cavaleri cavaler arcasi arcas tunuri eoliene eoliana roboti inamicul inamic armata armatei '
  + 'costa face poti putem trebuie vreau acum aici acolo te rog multumesc bine').split(' '));
// ("stop" and "ok" are both languages' words: they tell nothing)
const EN_WORDS = new Set(('the a an and to of is are how many much what where when build train attack our their '
  + 'we you your my can do does need cost more turn hold cancel that this it go ahead army mine base please').split(' '));

/** 'ro', 'en', or null when `text` does not tell (too short, numbers only, a word of both): Romanian letters, or two
 *  Romanian words and more of them than English ones; English with more English words. */
export function detectLang(text) {
  const raw = String(text ?? '');
  if (/[ăâîșşțţ]/i.test(raw)) return 'ro';
  const ws = fold(raw).split(' ').filter(Boolean);
  let ro = 0, en = 0;
  for (const w of ws) { if (RO_WORDS.has(w)) ro++; if (EN_WORDS.has(w)) en++; }
  if (ro > en && ro >= 2) return 'ro';
  if (en > ro) return 'en';
  return null;
}

/** Romanian names (diacritics folded, singular and plural stems) for each unit and building, by its English name. */
const RO_NAMES = {
  // the Kingdom
  Villager: ['satean', 'sateni', 'taran', 'tarani'], Guard: ['gardian', 'gardieni', 'paznic', 'paznici', 'straja', 'straji'],
  Archer: ['arcas', 'arcasi'], Rider: ['calaret', 'calareti'], Knight: ['cavaler', 'cavaleri', 'cavalerul', 'cavalerii'],
  Ballista: ['balista', 'baliste', 'balistele'], Cannon: ['tun', 'tunuri', 'tunul'], Balloon: ['balon', 'baloane', 'balonul'],
  Castle: ['castel', 'castele', 'castelul'], Barracks: ['cazarma', 'cazarmi', 'cazarmii', 'cazarma'], Cottage: ['casuta', 'casute', 'coliba', 'colibe'],
  Blacksmith: ['fierarie', 'fierarii', 'fierar'], Stables: ['grajd', 'grajduri', 'grajdul'], Watchtower: ['turn de veghe', 'turnuri de veghe', 'foisor'],
  Workshop: ['atelier', 'ateliere', 'atelierul'], Market: ['piata', 'piete', 'targ'],
  // the Expedition
  Bot: ['robot', 'roboti', 'botul', 'boti'], Sellsword: ['mercenar', 'mercenari'], Bruiser: ['batauș', 'bataus', 'batausi'],
  Drone: ['drona', 'drone', 'dronele'], Buggy: ['buggy', 'buggyuri'], Android: ['android', 'androizi'], Rover: ['rover', 'rovere'],
  'Data center': ['centru de date', 'centre de date', 'centrul de date'], 'Recruiting post': ['post de recrutare', 'posturi de recrutare'],
  Substation: ['substatie', 'substatii'], 'Sentry mast': ['catarg de paza', 'stalp de paza', 'turn de paza'], Factory: ['fabrica', 'fabrici'],
  Lab: ['laborator', 'laboratoare', 'laboratorul'], 'Wind turbine': ['turbina eoliana', 'turbine eoliene', 'turbina', 'turbine', 'eoliana', 'eoliene'],
  Uplink: ['uplink', 'antena', 'antene'], Portal: ['portal', 'portaluri', 'portalul'],
};
const BY_RO = new Map(Object.entries(RO_NAMES).flatMap(([en, ro]) => ro.map(r => [fold(r), en])));

/** The game's English name for a unit or building said in Romanian ("cinci cavaleri" -> "Knight"), else `name`. */
export function gameName(name) {
  const f = fold(name).replace(/^(un|o|niste|cinci|doi|doua|trei|patru|\d+) /, '');
  return BY_RO.get(f) ?? name;
}

/** The app's own lines, by language: an order routed without a word, the direct orders' words, stop and cancel, a
 *  refusal of a unit not ours, and a warning ("Under attack at <place>."). */
const LINES = {
  en: {
    routed: (gist) => gist ? `On it: ${gist}.` : 'On it.', stop: 'Stopping.', cancel: 'Cancelled.', resume: 'Carrying on.',
    nothing: 'Nothing to cancel.', failed: "Can't do that.",
    hold: 'Holding.', train: (n, unit) => `Training ${n} ${n > 1 && !/s$/i.test(unit) ? unit + 's' : unit}.`,
    theirs: (units) => `${units} are theirs, not ours.`, none: (unit) => `We have no ${unit}.`,
    attack: (place) => `Under attack at ${place}.`, attacks: (a, b) => `Attacks at ${a} and at ${b}.`,
  },
  ro: {
    routed: (gist) => gist ? `Am înțeles: ${gist}.` : 'Am înțeles.', stop: 'Opresc.', cancel: 'Anulat.', resume: 'Continui.',
    nothing: 'Nimic de anulat.', failed: 'Nu pot face asta.',
    hold: 'Rămânem pe poziții.', train: (n, unit) => `Antrenez ${n} ${n > 1 && !/s$/i.test(unit) ? unit + 's' : unit}.`,
    theirs: (units) => `${units} sunt ale lor, nu ale noastre.`, none: (unit) => `Nu avem ${unit}.`,
    attack: (place) => `Atac la ${placeRo(place)}.`, attacks: (a, b) => `Atacuri la ${placeRo(a)} și la ${placeRo(b)}.`,
  },
};

/** The note the model gets when the player's language changes (a system item: the session's instructions say "the
 *  language the player last spoke", and the app knows it from what was heard). */
export const langNote = (lang) => lang === 'ro'
  ? 'Reply in Romanian from now on: the player speaks Romanian. Keep the game\'s unit and building names in English.'
  : 'Reply in English from now on: the player speaks English.';

/** The language's name, for a tool result's `reply_in` (the item nearest the answer). */
export const LANG_NAMES = { en: 'English', ro: 'Romanian' };

/** The transcription's hint (no fixed language: either is heard): what the player speaks, and the game's words. */
export const TRANSCRIBE_PROMPT = 'A player giving orders and asking questions in a real-time strategy game, in English or Romanian. '
  + 'Game words: Villagers, Guards, Archers, Knights, Barracks, Castle, Bots, Sellswords, Data center, Wind turbine.';

/** The app's lines in `lang` (English for any other). */
export const linesFor = (lang) => LINES[lang] ?? LINES.en;

const COMPASS_RO = { north: 'nord', south: 'sud', east: 'est', west: 'vest', northeast: 'nord-est', northwest: 'nord-vest',
  southeast: 'sud-est', southwest: 'sud-vest' };
/** A place as the headlines name it ("your main base", "the east mine", "near your natural") in Romanian; a name it
 *  does not know stays as it is. */
export function placeRo(p) {
  let s = String(p ?? '');
  const near = /^near /.test(s);
  s = s.replace(/^near /, '').replace(/^~?(\d+) tiles (\w+) of /, (_, n, d) => `${n} pătrățele ${COMPASS_RO[d] ? 'la ' + COMPASS_RO[d] : d} de `);
  // (a direction from a place: "east of your main base")
  s = s.replace(/^(north|south|east|west|northeast|northwest|southeast|southwest) of /, (_, d) => `la ${COMPASS_RO[d]} de `);
  // (a mine by its role: "your natural mine")
  s = s.replace(/\byour main mine\b/, 'mina bazei noastre principale').replace(/\byour natural mine\b/, 'mina expansiunii noastre')
    .replace(/\btheir main mine\b/, 'mina bazei lor principale').replace(/\btheir natural mine\b/, 'mina expansiunii lor');
  s = s.replace(/\byour main base\b/, 'baza noastră principală').replace(/\byour natural\b/, 'expansiunea noastră')
    .replace(/\btheir main base\b/, 'baza lor principală').replace(/\btheir natural\b/, 'expansiunea lor')
    .replace(/\bthe (\w+) mine\b/, (m, d) => COMPASS_RO[d] ? `mina de ${COMPASS_RO[d]}` : m);
  return near ? `lângă ${s}` : s;
}
