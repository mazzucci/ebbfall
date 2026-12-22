// A challenge link's code (src/client/challenge.js; PLAY A FRIEND and the end card's CHALLENGE A FRIEND, its card in
// site/preview.js): a setup and its sender's result (won in, lasted, or not played) into a short code and back exactly,
// the sides numbered as they first appear and the side modulo what moves the starts; version 1 links still read (a
// win), links are made in version 2 only; nothing but a code the game makes is read (hostile, overlong, non-canonical
// and other versions are not challenges); a game's setup as START GAME seated it (a RANDOM race as drawn); the words,
// made from the values only; and the sender's first name (src/client/firstname.js): letters of any script and one inner
// hyphen, twelve at most, in the link's fragment only, never on the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARAM, MAX_SECS, MAX_CODE, encode, decode, fromSetup, mapOf, clock, card, shareText, link, opponents, yourSide, against, challengeTitle, theirResult, versus } from '../src/client/challenge.js';
import { MAX_FIRST, firstName, firstNameOf, senderName, byHash, nameFromHash } from '../src/client/firstname.js';
import { MAPS, MAP_KINDS, seatsOf, mapName } from '../src/client/maps.js';
import { RACES, raceTitle, startSetup, validRows, SPOTS } from '../src/client/seats.js';
import { DIFF, DIFF_NAMES } from '../src/engine/constants.js';
import { DIFF_NAMES as UTIL_DIFF_NAMES, DIFF_TIPS, mulberry, clock as gameClock } from '../src/engine/util.js';

const at = (name) => MAPS.find(m => m.name === name).id;
const RANDOM_96 = MAPS.find(m => m.random && m.size === 96).id, RANDOM_128 = MAPS.find(m => m.random && m.size === 128).id;
const you = (race = 'humans', team = 0) => ({ race, team });
const ai = (race, team, diff) => ({ race, team, diff });
/** Eight spots from a list (the rest empty). */
const spots = (...rs) => Array.from({ length: SPOTS }, (_, i) => rs[i] ?? null);
const SAFE = /^[^<>&"'\u0000-\u001f]*$/;
const won = (secs) => ({ result: 'won', secs }), lost = (secs) => ({ result: 'lost', secs }), none = { result: 'none', secs: 0 };

test('a setup and its result round-trip through its code: a duel, three Hard AIs, teams, gaps on the board, a random map; won, lost, not played', () => {
  const cases = [
    [{ map: at('Dust Quarter'), side: 1, ...won(754), spots: spots(you(), ai('vael', 1, 2)) }, '2.4.1.wky.h00v12'],
    [{ map: at('Dust Quarter'), side: 1, ...lost(754), spots: spots(you(), ai('vael', 1, 2)) }, '2.4.1.lky.h00v12'],
    [{ map: at('Dust Quarter'), side: 1, ...none, spots: spots(you(), ai('vael', 1, 2)) }, '2.4.1.n.h00v12'],
    [{ map: at('Iron Compass'), side: 5, ...won(754), spots: spots(you(), ai('vael', 1, 2), ai('vael', 2, 2), ai('vael', 3, 2)) }, '2.8.5.wky.h00v12v22v32'],
    [{ map: at('Dust Quarter'), side: 2, ...lost(61), spots: spots(you('vael'), null, ai('humans', 0, 1), ai('vael', 1, 1)) }, '2.4.2.l1p.v00xh01v11'],
    [{ map: RANDOM_96, side: 0, ...won(3600), spots: spots(you(), ai('humans', 1, 0)), kind: 4, seed: 123456789 }, '2.7.0.w2s0.h00h10.4.21i3v9'],
    [{ map: RANDOM_96, side: 0, ...none, spots: spots(you(), ai('humans', 1, 0)), kind: 4, seed: 123456789 }, '2.7.0.n.h00h10.4.21i3v9'],
    [{ map: RANDOM_128, side: 63, ...lost(MAX_SECS), spots: spots(...[you(), ...Array.from({ length: 7 }, (_, i) => ai(i % 2 ? 'vael' : 'humans', i < 3 ? 0 : 1, [0, 1, 2][i % 3]))]), kind: 5, seed: 0xffffffff }, null],
  ];
  for (const [c, want] of cases) {
    const code = encode(c);
    if (want) assert.equal(code, want);
    assert.match(code, /^[0-9a-z.]+$/, 'letters, digits and dots');
    assert.match(code, /[0-9a-z]$/, 'never a dot at the end (a chat would leave it out of the link)');
    assert.ok(code.length <= 53, `short: ${code} (eight players on a random map: the longest)`);
    assert.deepEqual(decode(code), c, code);
  }
});

test('version 1 links still read, as a win in their time; links are made in version 2', () => {
  const v1 = [
    ['1.4.1.ky.h00v12', '2.4.1.wky.h00v12'], ['1.8.5.ky.h00v12v22v32', '2.8.5.wky.h00v12v22v32'], ['1.4.2.1p.v00xh01v11', '2.4.2.w1p.v00xh01v11'],
    ['1.7.0.2s0.h00h10.4.21i3v9', '2.7.0.w2s0.h00h10.4.21i3v9'],
  ];
  for (const [old, now] of v1) {
    const c = decode(old);
    assert.equal(c.result, 'won', old);
    assert.equal(encode(c), now, old);
    assert.deepEqual(decode(now), c);
  }
  // The published Gray Warrens challenge still resolves to the original layout.
  const gray = decode('1.a.5.ky.h00v12');
  assert.equal(gray.map, 10);
  assert.equal(encode(gray), '2.a.5.wky.h00v12');
  assert.deepEqual(mapOf(gray), { name: 'Gray Warrens', seed: 2, kind: 4, size: 128 });
});

test('the code is canonical: sides numbered as they first appear, the side modulo starts x players, trailing spots dropped', () => {
  const c = { map: at('Iron Compass'), side: 8 * 3 + 5, ...won(100), spots: spots(you('humans', 4), ai('vael', 7, 2), ai('vael', 4, 1)) };
  const code = encode(c);
  assert.equal(code, '2.8.5.w2s.h00v12v01');
  assert.deepEqual(decode(code).spots.slice(0, 3), [you(), ai('vael', 1, 2), ai('vael', 0, 1)]);
  // (the same game: seats.js seats it the same whatever the sides' numbers)
  const a = startSetup(c.spots), b = startSetup(decode(code).spots);
  assert.deepEqual([a.teams, a.spots, a.diffs], [b.teams, b.spots, b.diffs]);
  assert.equal(encode({ ...c, side: 5 }), code, 'the side modulo 8 starts x 3 players');
  assert.equal(encode({ ...c, spots: [...c.spots.slice(0, 3)] }), code, 'a short list is the same board');
  // A decoded board is a good board for the menu.
  assert.deepEqual(validRows(decode(code).spots), decode(code).spots);
});

test('only a code the game makes is a challenge: hostile, malformed, non-canonical, overlong and unknown versions are not', () => {
  const good = '2.8.5.wky.h00v12v22v32', good1 = '1.8.5.ky.h00v13v23v33';
  assert.ok(decode(good)); assert.ok(decode(good1));
  assert.ok(decode('2.4.0.n.h00v12v22'), 'three on four starts: a game the menu plays');
  const bad = [
    undefined, null, 7, {}, [], '', ' ', good + ' ', ' ' + good, good.toUpperCase(), good + '.', good + 'x', good + '.0.1',
    '3.8.5.wky.h00v12v22v32', '0.8.5.wky.h00v12v22v32', '2.8.11.wky.h00v12v22v32', '2', '2.8', '2.8.11.wky', '2.8.11.wky.', '2..11.wky.h00v12',
    '2.08.5.wky.h00v12v22v32', '2.8.05.wky.h00v12v22v32', '2.8.5.w0ky.h00v12v22v32', // (leading zeros)
    // (the result: a letter and a time, or `n` alone)
    '2.8.5.ky.h00v12v22v32', '2.8.5.x1.h00v12v22v32', '2.8.5.w.h00v12v22v32', '2.8.5.l.h00v12v22v32', '2.8.5.n1.h00v12v22v32', '2.8.5.nky.h00v12v22v32',
    '2.8.5.w0.h00v12v22v32', '2.8.5.l0.h00v12v22v32', '2.8.5.w7ps0.h00v12v22v32', '2.8.5.W1.h00v12v22v32', '2.8.5.n.n.h00v12',
    '2.f.0.n.h00v12', '2.z.0.n.h00v12', // (no such map)
    '2.0.0.n.h00v12', '2.3.0.n.h00v12.4.2', '2.c.0.n.h00v12', '2.d.0.n.h00v12.6.2', // (a retired slot: only version 1 had them)
    '2.4.0.n.h00v12v22v32h12', // (five on four starts)
    '2.4.0.n.h00', '2.4.0.n.h00x', '2.4.0.n.xh00v12', // (alone; you not in spot 0)
    '2.4.0.n.h01v12', // (your level: none)
    '2.4.0.n.h00v02', // (everyone on one side)
    '2.4.0.n.h00v22', '2.8.0.n.h00v12v32', // (sides not numbered as they first appear)
    '2.4.0.n.h00v14', '2.4.0.n.h00r12', '2.4.0.n.h00v82', '2.4.0.n.h00V12', // (no such level, race, side)
    '2.4.8.n.h00v12', // (side past starts x players)
    '2.4.0.n.h00v12x', '2.4.0.n.h00v12xxxxxx', // (trailing empty spots)
    '2.4.0.n.h00v12.4.2', // (a fixed map with a seed)
    '2.7.0.n.h00v12', '2.7.0.n.h00v12.6.2', '2.7.0.n.h00v12.4', '2.7.0.n.h00v12.4.1z141z4', '2.7.0.n.h00v12.4.02', // (a random map: kind and seed)
    '2.4.0.n.h00v12&x=1', '2.4.0.n.h00v12<script>', '<script>alert(1)</script>', '2.4.0.n.h00v12%00', '2.4.0.n.h00v12\n', '2.4.0.n.h00v12#by=Ana',
    '2.4.0.n.h00v1３', '2.4.0.n.h00v12'.padEnd(MAX_CODE + 1, 'x'), 'x'.repeat(5000), '2.4.0.n.' + 'h00'.repeat(9),
  ];
  for (const b of bad) assert.equal(decode(b), null, JSON.stringify(b));
  // A fuzz of codes from the code's own alphabet: whatever decodes encodes back to itself (in version 2), and makes plain words.
  const r = mulberry(7), rnd = (n) => Math.floor(r() * n);
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz.hvxwln';
  let found = 0;
  for (let k = 0; k < 30000; k++) {
    const base = [good, good1, '2.7.0.n.h00h10.4.21i3v9', '2.4.1.lky.h00v12'][rnd(4)];
    const s = rnd(3) ? base.replace(/./g, (ch) => (rnd(8) ? ch : chars[rnd(chars.length)])) : Array.from({ length: 6 + rnd(30) }, () => chars[rnd(chars.length)]).join('');
    const c = decode(s);
    if (!c) continue;
    found++;
    assert.deepEqual(decode(encode(c)), c); // (as it is, but a Hard of Nov 11 to 13, 3, read as today's, 2; a version 1 code a win)
    for (const v of [...Object.values(card(c)), shareText(c)]) assert.match(v, SAFE); // (the card's words: safe in its page as they are)
    for (const v of [challengeTitle(''), theirResult(c, ''), versus(true, 10, c, ''), yourSide(c), against(c)]) assert.match(v, /^[^<>&\u0000-\u001f]*$/); // (the game's: shown as text)
  }
  assert.ok(found > 10, `some mutated codes are still good ones (${found})`);
});

test('three levels at launch: a link of Nov 11 to 13 with Hard as the sim\'s 3 plays and reads as today\'s Hard (2)', () => {
  const c = decode('1.0.1.4z.v00h13');
  assert.equal(c.spots[1].diff, 2);
  assert.equal(encode(c), '2.4.1.w4z.v00h12');
  assert.equal(opponents(c), 'Hard');
  assert.equal(decode('1.0.1.4z.v00h12').spots[1].diff, 2, 'an older link\'s Hard (2) as it was');
  assert.equal(decode('2.4.1.w4z.v00h13'), null, 'version 2 names Hard 2 only: one code for one game');
});

test('encode refuses what the menu never plays (and fromSetup with it)', () => {
  const ok = { map: 4, side: 0, ...won(10), spots: spots(you(), ai('vael', 1, 0)) };
  assert.ok(encode(ok));
  assert.ok(encode({ ...ok, ...none }));
  assert.ok(encode({ ...ok, result: 'none', secs: undefined }));
  for (const c of [null, {}, { ...ok, map: 99 }, { ...ok, map: -1 }, { ...ok, map: 0.5 }, { ...ok, map: 0 }, { ...ok, map: 13 }, { ...ok, side: -1 }, { ...ok, side: 1.5 },
    { ...ok, secs: 0 }, { ...ok, secs: MAX_SECS + 1 }, { ...ok, secs: NaN }, { ...ok, result: undefined }, { ...ok, result: 'conceded' }, { ...ok, result: 'none' }, { ...ok, ...lost(0) },
    { ...ok, spots: 'h00v13' }, { ...ok, spots: [...ok.spots, null] }, { ...ok, spots: spots(you('random'), ai('vael', 1, 0)) },
    { ...ok, spots: spots(you(), ai('random', 1, 0)) }, { ...ok, spots: spots(you(), ai('vael', 1, 4)) }, { ...ok, spots: spots(you(), ai('vael', 1)) },
    { ...ok, spots: spots(you(), ai('vael', '1', 0)) }, { ...ok, spots: spots(you(), ai('vael', 0, 0)) }, { ...ok, spots: spots(null, ai('vael', 1, 0)) },
    { ...ok, map: RANDOM_96 }, { ...ok, map: RANDOM_96, kind: MAP_KINDS.length, seed: 1 }, { ...ok, map: RANDOM_96, kind: 0, seed: 2 ** 32 }, { ...ok, map: RANDOM_96, kind: 0, seed: -1 }]) {
    assert.equal(encode(c), null, JSON.stringify(c));
  }
});

test("a game's challenge: the menu's setup as START GAME seated it, a RANDOM race as drawn, its result, the time in whole seconds", () => {
  const board = spots(you('random'), ai('vael', 1, 2), null, ai('random', 0, 1));
  const races = ['vael', 'humans', 'vael']; // (seat order: you, your ally from spot 3, the AI in spot 1)
  const s = startSetup(board, (r) => (r === 'random' ? races.shift() : r)); // (drawn in seat order)
  assert.deepEqual(s.spots, [0, 3, 1]);
  const setup = { map: at('Dust Quarter'), kind: 0, seed: 1291, side: 9, board, ...s };
  const c = fromSetup(setup, 'won', 754.4);
  assert.deepEqual(c, { map: at('Dust Quarter'), side: 9, ...won(754), spots: spots(you('vael'), ai('vael', 1, 2), null, ai('humans', 0, 1)) });
  assert.deepEqual(fromSetup(setup, 'lost', 61), { ...c, ...lost(61) });
  assert.deepEqual(fromSetup(setup, 'none'), { ...c, ...none }, 'SEND NOW: not played');
  assert.equal(fromSetup(setup, 'won', 0.2).secs, 1, 'a second at least');
  assert.equal(fromSetup(setup, 'won', 263.9).secs, 263, 'cut, as the game\'s clock and the end card cut it (4:23, not 4:24)');
  assert.equal(clock(fromSetup(setup, 'lost', 263.99).secs), '4:23');
  const r = fromSetup({ map: RANDOM_96, kind: 2, seed: 99, side: 1, board: spots(you(), ai('vael', 1, 0)), races: ['humans', 'vael'], spots: [0, 1] }, 'won', 30);
  assert.deepEqual([r.kind, r.seed], [2, 99], "a random map's character and seed");
  assert.deepEqual(mapOf(r), { seed: 99, kind: 2, name: mapName(99), size: 96 });
  assert.deepEqual(mapOf(c), { seed: 1291, kind: 0, name: 'Dust Quarter', size: 96 });
  assert.equal(fromSetup({ map: 4, side: 0, board: spots(you(), ai('vael', 0, 0)), races: [], spots: [] }, 'won', 30), null, 'nobody to beat');
  assert.equal(fromSetup({ map: 4, side: 0 }, 'won', 30), null);
});

test('the words: the card, the share line, the challenge screen and the end card, from the values only', () => {
  const duel = decode('2.4.1.wmo.v00h12');
  assert.equal(clock(duel.secs), '13:36');
  assert.deepEqual(card(duel), { title: 'You’ve been challenged to a game of Ebbfall', description: 'Won against Hard on Dust Quarter in 13:36. Can you beat that? Free, in your browser.' });
  assert.equal(shareText(duel), 'I won against Hard on Dust Quarter in 13:36 in Ebbfall. Can you beat that?');
  const lasted = decode('2.4.1.lo8.v00h12');
  assert.equal(card(lasted).description, 'Lasted 14:32 against Hard on Dust Quarter. Can you do better? Free, in your browser.');
  assert.equal(shareText(lasted), 'I lasted 14:32 against Hard on Dust Quarter in Ebbfall. Can you do better?');
  const fresh = decode('2.4.1.n.v00h12');
  assert.equal(card(fresh).description, 'Can you beat Hard on Dust Quarter? Free, in your browser.');
  assert.equal(shareText(fresh), 'Can you beat Hard on Dust Quarter in Ebbfall?');
  const three = decode('2.8.5.wky.h00v12v22v32');
  assert.equal(card(three).description, 'Won against 3 Hard AIs on Iron Compass in 12:34. Can you beat that? Free, in your browser.');
  const team = decode('2.4.2.w1p.v00xh01v12h11');
  assert.equal(opponents(team), '2 AIs up to Hard with an AI ally');
  assert.deepEqual([yourSide(team), against(team)], ['Expedition and Kingdom, with an AI ally', '2 AIs up to Hard · Expedition and Kingdom']);
  assert.deepEqual([yourSide(duel), against(duel)], ['Expedition', 'Hard · Kingdom']);
  assert.equal(card(decode('2.7.0.n.h00h10.4.21i3v9')).description, `Can you beat Easy on ${mapName(123456789)}? Free, in your browser.`);
  // The challenge screen.
  assert.deepEqual([challengeTitle('Ștefan'), challengeTitle('')], ['Ștefan challenges you…', 'A friend challenges you…']);
  assert.deepEqual([theirResult(duel, 'Ștefan'), theirResult(lasted, ''), theirResult(fresh, 'Ana-Maria'), theirResult(fresh, '')],
    ['Ștefan won in 13:36', 'They lasted 14:32', "Ana-Maria hasn't played it yet", "They haven't played it yet"]);
  // The end card after a challenge: every pair of yours and theirs, only the result and the time.
  const o = decode('2.4.1.wo8.v00h12');
  assert.deepEqual([
    versus(true, 730, o, ''), versus(true, 730, o, 'José'), versus(true, 730, lasted, ''), versus(true, 730, fresh, ''), versus(true, 730, fresh, 'José'),
    versus(false, 545, o, ''), versus(false, 545, lasted, 'José'), versus(false, 545, fresh, ''),
  ], [
    'You won in 12:10; they took 14:32', 'You won in 12:10; José took 14:32', 'You won in 12:10; they lasted 14:32', "You won in 12:10; they haven't played it yet", "You won in 12:10; José hasn't played it yet",
    'You lasted 9:05; they won in 14:32', 'You lasted 9:05; José lasted 14:32', "You lasted 9:05; they haven't played it yet",
  ]);
  assert.deepEqual([clock(0), clock(5), clock(65), clock(754), clock(3599), clock(3600), clock(4512), clock(MAX_SECS), clock(263.99)], ['0:00', '0:05', '1:05', '12:34', '59:59', '1:00:00', '1:15:12', '99:59:59', '4:23']);
  assert.equal(clock, gameClock, 'one formatter: the top bar\'s, the end card\'s and a challenge\'s');
});

test("the link: on the site the card address, elsewhere the game's page; the name only in the fragment", () => {
  const three = decode('2.8.5.wky.h00v12v22v32');
  assert.equal(link(three, 'https://ebbfall.com'), 'https://ebbfall.com/vs/2.8.5.wky.h00v12v22v32', "on the site: the challenge's card address (site/preview.js)");
  assert.equal(link(three, 'https://ebbfall.com', '/', 'Ștefan'), 'https://ebbfall.com/vs/2.8.5.wky.h00v12v22v32#by=%C8%98tefan');
  assert.equal(link(three, 'https://ebbfall.com', '/', 'R2-D2'), 'https://ebbfall.com/vs/2.8.5.wky.h00v12v22v32', 'not a first name: none');
  for (const origin of ['http://127.0.0.1:5173', 'http://192.168.1.4:5173', 'https://www.ebbfall.com', 'http://ebbfall.com']) {
    assert.equal(link(three, origin), `${origin}/?${PARAM}=2.8.5.wky.h00v12v22v32`, `${origin}: no Worker there, the game's page`);
  }
  assert.equal(link(three, 'http://127.0.0.1:4173', '/index.html', 'José'), `http://127.0.0.1:4173/index.html?${PARAM}=2.8.5.wky.h00v12v22v32#by=Jos%C3%A9`);
  for (const c of [three, decode('2.4.1.n.v00h12')]) for (const v of Object.values(card(c))) assert.doesNotMatch(v, /Ștefan|José|by=/);
});

test('"Without my name": the link carries no name at all; with it off, the first name of the name remembered', () => {
  const c = decode('2.4.1.n.v00h12');
  for (const origin of ['https://ebbfall.com', 'http://127.0.0.1:4173']) {
    for (const name of ['Ștefan M', 'Ana-Maria Pop', 'José', 'R2D2', '']) {
      const url = link(c, origin, '/', senderName(name, true));
      assert.doesNotMatch(url, /#|by=|tefan|Ana|Jos/, `${origin} ${name}: ${url}`);
      assert.equal(url, link(c, origin), 'the same link as one with no name remembered');
    }
  }
  assert.equal(link(c, 'https://ebbfall.com', '/', senderName('Ștefan M', false)), 'https://ebbfall.com/vs/2.4.1.n.v00h12#by=%C8%98tefan');
  assert.deepEqual(['Ana Pop', 'R2 D2', ''].map(n => senderName(n, false)), ['Ana', '', '']);
  assert.deepEqual(['Ana Pop', 'R2 D2', ''].map(n => senderName(n, true)), ['', '', '']);
});

test('a first name: letters of any script, one inner hyphen, twelve at most, NFC; nothing else', () => {
  for (const n of ['Ștefan', 'Ana-Maria', 'José', 'Zoë', 'Łukasz', 'Ольга', 'Δήμητρα', '李雷', 'محمد', 'שירה', 'Nguyễn', 'Jean-Luc', 'abcdefghijkl', 'A']) assert.equal(firstName(n), n.normalize('NFC'), n);
  assert.equal(firstName('Ștefan'), 'Ștefan', 'decomposed: composed (NFC)');
  assert.equal(firstName('José'), 'José');
  assert.equal(firstName('á'.repeat(12)), 'á'.repeat(12), 'twelve, once composed');
  for (const bad of ['', ' ', 'Ana ', ' Ana', 'Ana Maria', 'R2D2', 'Ana1', '007', 'Ana-Maria-Ioana', 'Ana--Maria', '-Ana', 'Ana-', '-', 'abcdefghijklm', 'Ana-Mariaabcd',
    'Ana😀', '😀', '👩‍🚀', "O'Neil", 'Ana.', 'Ana_Maria', 'Ana,', '<b>', 'Ana\u0000', 'Ana\n', '‮Ana', 'Ana​', 'A‍B', '́Ana', 'ǅ'.repeat(13), '\u3164\u3164', 'Ana\uffa0', '\u115f', 'x'.repeat(5000), null, 7, {}]) {
    assert.equal(firstName(bad), '', JSON.stringify(bad));
  }
  assert.equal(MAX_FIRST, 12);
  assert.deepEqual(['Ana Pop', '  José  Luis ', 'R2 D2', '', 'Ana-Maria Ionescu', 'Bob99'].map(firstNameOf), ['Ana', 'José', '', '', 'Ana-Maria', '']);
  // The fragment: written percent-encoded, read as any app may have left it, the name checked again.
  assert.deepEqual(['Ștefan', 'Ana-Maria', 'José', '', 'R2'].map(byHash), ['#by=%C8%98tefan', '#by=Ana-Maria', '#by=Jos%C3%A9', '', '']);
  for (const [hash, name] of [['#by=%C8%98tefan', 'Ștefan'], ['#by=%c8%98tefan', 'Ștefan'], ['#by=Ștefan', 'Ștefan'], ['by=Jos%C3%A9', 'José'], ['#by=S%CC%A6tefan', 'Ștefan'],
    ['', ''], ['#', ''], ['#by=', ''], ['#by=Ana+Maria', ''], ['#by=Ana%20Maria', ''], ['#by=%3Cscript%3E', ''], ['#by=%E0%A4%A', ''], ['#name=Ana', ''], ['#by=Ana&by=Bo', 'Ana'],
    [`#by=${'a'.repeat(300)}`, ''], [null, '']]) {
    assert.equal(nameFromHash(hash), name, JSON.stringify(hash));
  }
});

test("the code's races and levels are the game's", () => {
  assert.deepEqual(RACES, ['humans', 'vael'], 'a race the code has a letter for (h, v), each');
  for (const r of RACES) assert.equal(yourSide(decode(`2.4.0.wa.${r[0]}00${r[0]}10`)), raceTitle(r));
  assert.equal(DIFF_NAMES, UTIL_DIFF_NAMES, 'one list (constants.js passes util.js\'s on)');
  assert.equal(DIFF_NAMES.length, DIFF.length, "a name for each of the sim's levels");
  // (each level's chip tells its gathering bonus as the sim has it: the multiplier applies once, to every load and paying
  // building, since Dec 2; a level with none says so)
  for (let d = 0; d < DIFF.length; d++) {
    const more = Math.round((DIFF[d].income - 1) * 100);
    if (more) assert.match(DIFF_TIPS[d], new RegExp(`gathers ${more}% faster than you`), `level ${d}`);
    else assert.doesNotMatch(DIFF_TIPS[d], /faster than you/, `level ${d}`);
  }
  for (let d = 0; d < DIFF.length; d++) assert.ok(decode(`1.0.0.a.h00v1${d}`), `level ${d}`);
  assert.equal(decode(`1.0.0.a.h00v1${DIFF.length}`), null);
  for (const m of MAPS) {
    const i = m.id;
    const code = encode({ map: i, side: 0, ...won(1), spots: spots(you(), ai('vael', 1, 0)), ...(m.random ? { kind: m.kind ?? 0, seed: 1 } : {}) });
    assert.ok(decode(code), `map ${i}: ${m.name}`);
    assert.equal(mapOf(decode(code)).size, m.size);
    assert.ok(seatsOf(i) >= 2);
  }
});

test('version 1 challenges on retired slots keep the board and clock on Dust Quarter', () => {
  for (const [slot, tail] of [['0', ''], ['1', ''], ['2', ''], ['3', '.4.z'], ['c', ''], ['d', '.6.z']]) {
    const c = decode(`1.${slot}.1.ky.h00v12${tail}`);
    assert.equal(encode(c), '2.4.1.wky.h00v12');
    assert.deepEqual(mapOf(c), { name: 'Dust Quarter', seed: 1291, kind: 0, size: 96 });
  }
});
