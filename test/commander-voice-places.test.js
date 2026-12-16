// Places in words (Stelian, Dec 16): the voice's replies never show ids, tile coordinates or JSON, only places in
// words ("the east mine", "their main base", "your Barracks"). The details answers it reads carry place phrases
// (voice/places.js, details.js), and the app's last filter (`scrubIds`) rewrites what the model still writes, or drops
// its sentence. Counts and costs stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubIds, placesOf, minePhrase, tilePhrase, compass } from '../src/client/commander/voice/places.js';
import { details, placeOf, TOPICS } from '../src/client/commander/voice/details.js';
import { replyOf, terse } from '../src/client/commander/voice/terse.js';

/** A header as the game gives it: our main at 10,10, a natural, an unnamed mine east, the enemy's base far southeast. */
const H = {
  money: 'gold', gold: 420, income: 90, places: 2, workers: 9, army: 6, research: [], at: '4:10',
  mines: [
    { id: 43, role: 'your main', tx: 12, ty: 12, at: 'your main base', walk: 3, gold: 1500, workers: 6 },
    { id: 44, role: 'your natural', tx: 10, ty: 30, at: '~20 tiles S of your main base', walk: 22, gold: 1500, workers: 2 },
    { id: 47, tx: 40, ty: 12, at: '~30 tiles E of your main base', walk: 31, gold: null },
    { id: 45, role: 'their natural', tx: 80, ty: 70, at: 'their natural', walk: 90, gold: 1500 },
  ],
  landmarks: [{ name: 'your main base', tx: 10, ty: 10 }, { name: 'their main base', tx: 90, ty: 90 }],
  starts: [{ who: 'you', tx: 10, ty: 10 }, { who: 'them', tx: 90, ty: 90 }],
  groups: { g1: { what: '4 Guards', at: 'your main base', units: [7, 8, 9, 10], idle: 4 }, g2: { what: '2 Archers', at: 'their natural', units: [11, 12], idle: 0 } },
  buildings: [{ id: 501, name: 'Castle', tx: 10, ty: 10, done: true }, { id: 502, name: 'Barracks', tx: 14, ty: 9, done: false, progress: 0.4 }],
  sites: { Barracks: [{ tx: 15, ty: 8, at: 'your main base' }], Market: [{ tx: 41, ty: 13 }] },
  enemy: { army: { count: 5, seen: '4:05', age: 5, at: 'their natural', units: { Knight: 5 }, value: 1625, peak: null, production: { Stables: 1 } },
    units: [{ id: 301, name: 'Knight', tx: 78, ty: 69 }, { id: 302, name: 'Knight', tx: 79, ty: 70 }],
    buildings: [{ id: 901, name: 'Castle', tx: 90, ty: 90, done: true, seen: 'now' }] },
};
const STATUS = { on: true, driver: 'commander', paused: false, items: [{ id: 60001, what: 'build Barracks 14,9', state: 'active' },
  { id: 5, what: 'waves of 20 at 93,84', state: 'waiting', reason: 'gather at 12, 12' }], actions: { minute: 3, perMinute: 40 } };
/** What a player must never read: an id, a tile, a group's label, JSON. */
const RAW = /\bmine \d+|\b\d{1,3},\s?\d{1,3}\b(?!\s*(gold|energy|s\b))|\(ids?\b|\bg\d+\b|#\d+|[{}[\]]|\btx\b|\bty\b/;

test('places: a mine by its role, else its direction from our base; a tile near a mine or a landmark, else a direction', () => {
  assert.equal(compass({ tx: 10, ty: 10 }, { tx: 40, ty: 12 }), 'east');
  assert.equal(compass({ tx: 10, ty: 10 }, { tx: 10, ty: 0 }), 'north');
  assert.equal(compass({ tx: 10, ty: 10 }, { tx: 30, ty: 30 }), 'southeast');
  assert.equal(minePhrase(H, H.mines[0]), 'your main mine');
  assert.equal(minePhrase(H, H.mines[2]), 'the east mine');
  assert.equal(tilePhrase(H, 41, 13), 'near the east mine');
  assert.equal(tilePhrase(H, 88, 91), 'near their main base');
  assert.equal(tilePhrase(H, 60, 40), 'southeast of your main base');
  assert.equal(tilePhrase(null, 1, 2), null);
});

test('details: every topic answers in places, with no ids, tiles or group labels; a place said in words is understood', () => {
  for (const topic of TOPICS.filter(t => t !== 'rules')) {
    const a = details({ topic }, H, STATUS).answer;
    assert.ok(a, topic);
    assert.doesNotMatch(a, RAW, `${topic}: ${a}`);
  }
  assert.match(details({ topic: 'workers' }, H, STATUS).answer, /6 at your main mine, 2 at your natural mine/);
  assert.match(details({ topic: 'enemy' }, H, STATUS).answer, /2 Knights near their natural mine/);
  assert.match(details({ topic: 'buildings' }, H, STATUS).answer, /Barracks near your main mine, building 40%/);
  assert.match(details({ topic: 'plan' }, H, STATUS).answer, /build Barracks near your main mine: active; waves of 20 near their main base: waiting, gather near your main mine/);
  assert.match(details({ topic: 'mines' }, H, STATUS).answer, /the east mine \(~30 tiles E of your main base\), walk 31/);
  // (the model quotes these back as a place)
  assert.deepEqual(placeOf(H, 'the east mine'), { tx: 40, ty: 12, name: 'the east mine' });
  assert.deepEqual(placeOf(H, 'east mine'), { tx: 40, ty: 12, name: 'the east mine' });
  assert.equal(placeOf(H, 'your natural mine').tx, 10);
});

test('scrubIds: ids, tiles, group labels rewritten to places the game knows; dropped where none maps', () => {
  const places = placesOf(H), s = (t, lang = 'en') => scrubIds(t, { places, lang });
  assert.equal(s('Mining: 6 at mine 43 (your main).'), 'Mining: 6 at your main mine.');
  assert.equal(s('Workers at mine 47.'), 'Workers at the east mine.');
  assert.equal(s('Workers at mine 99 (their natural).'), 'Workers at their natural mine.', 'an unknown id with its role: the role');
  assert.equal(s('Workers at mine 99.'), null, 'an unknown id: dropped');
  assert.equal(s('Barracks going up at 41, 13.'), 'Barracks going up near the east mine.');
  assert.equal(s('Their army is at 79,70, 5 Knights.'), 'Their army is near their natural mine, 5 Knights.');
  assert.equal(s('Knights near 78,69 (ids 301, 302).'), 'Knights near their natural mine.');
  assert.equal(s('Sending g2 home.'), 'Sending your army at their natural home.');
  assert.equal(s('Sending g9 home.'), null, 'an unknown group: dropped');
  assert.equal(s('Attack #301 now.'), null);
  assert.equal(s('Unit id 301 is hurt.'), null);
  assert.equal(scrubIds('Barracks at 41, 13.', { places: placesOf(null) }), null, 'no header: a tile has no words, dropped');
  // (JSON never reaches a player: braces, brackets, quoted keys, tx/ty)
  for (const t of ['{"op":"drive"}', 'Done: [1, 2].', 'Set "train": 5.', "Set 'at': home.", 'Going to tx 40.', 'Moving, ty 12.'])
    assert.equal(s(t), null, t);
  // (only the bad sentence goes)
  assert.equal(s('Training 5 Knights. Placed at {"tx":40}.'), 'Training 5 Knights.');
});

test('scrubIds: counts, costs and measures stay, in English and Romanian', () => {
  const places = placesOf(H), s = (t, lang = 'en') => scrubIds(t, { places, lang });
  for (const t of ['A Knight costs 325 gold, 3 population and 75 s.', 'We banked 1,500 gold.', 'Training 5 Knights.',
    'Train 2, 3 and 4 Knights.', 'Waves of 20 at their natural.', 'The east mine, walk 31.', 'At 4:10 they had 5 Knights.',
    'Costă 325 gold și 75 s.', 'Gata în 3,5 secunde.', 'Avem 1,500 aur.'])
    assert.equal(s(t, /ă|ș|ț|î|â|Gata|Avem/.test(t) ? 'ro' : 'en'), t, t);
});

test('scrubIds: in Romanian, the places in Romanian', () => {
  const places = placesOf(H), s = (t) => scrubIds(t, { places, lang: 'ro' });
  assert.equal(s('Barăci la 41,13.'), 'Barăci lângă mina de est.');
  assert.equal(s('Mineri la mina 43.'), 'Mineri la mina bazei noastre principale.');
  assert.equal(s('Armata lor la 60,40.'), 'Armata lor la sud-est de baza noastră principală.');
  assert.equal(s('Trimit g9.'), null);
});

test('the reply filter: a model reply with ids or tiles shown in places, or dropped; the terse caps after it', () => {
  const scrub = (t) => scrubIds(t, { places: placesOf(H), lang: 'en' });
  assert.equal(replyOf({ text: 'Six workers. Six at mine 43 (your main).', cause: 'answer', scrub }), 'Six workers. Six at your main mine.');
  assert.equal(replyOf({ text: 'Barracks at 41,13 going up now, all good.', cause: 'utterance', routed: true, scrub }), 'Barracks near the east mine.');
  assert.equal(replyOf({ text: '{"train":"Knight"}', cause: 'answer', scrub }), null);
  assert.equal(terse('Let me check. Placed at 999,999.', 'answer', { scrub: (t) => scrubIds(t, { places: placesOf(null) }) }), null);
});
