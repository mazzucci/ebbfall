// Speech in, text out (Stelian, Dec 16): the voice's replies are one line in a bubble, terse by policy and enforced in
// the app (voice/terse.js), in the language the player last spoke (voice/lang.js: English or Romanian, the game's names
// in English), and the relay prices and checks a text session (site/commander/voice.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { terse, replyOf, narrates, ACK_MAX, REPLY_MAX } from '../src/client/commander/voice/terse.js';
import { detectLang, gameName, linesFor, placeRo } from '../src/client/commander/voice/lang.js';
import { directLines } from '../src/client/commander/voice/direct.js';
import { sidesFor, sideCheck } from '../src/client/commander/voice/sides.js';
import { voiceSessionConfig, priceOf, TRANSCRIBE } from '../src/client/commander/voice/server.js';
import { gapRate, repriced, audioOut } from '../site/commander/voice.js';

const built = existsSync(new URL('../src/engine/pkg/data.js', import.meta.url));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';
const n = (s) => s.split(/\s+/).filter(Boolean).length;

test('terse: acknowledgments cut to 2-5 words in either language, never ending on a dangling word', () => {
  assert.equal(ACK_MAX, 5);
  assert.equal(terse('Training 5 Knights.', 'ack'), 'Training 5 Knights.');
  assert.equal(terse('On it: building the recruiting post near our main base.', 'ack'), 'On it: building the recruiting.');
  assert.equal(terse('Antrenez cinci Knights acum la grajd.', 'ack'), 'Antrenez cinci Knights acum.');
  assert.equal(terse('Construiesc o cazarmă lângă mina de est, acum.', 'ack'), 'Construiesc o cazarmă.');
  for (const s of ['Got it.', 'Sure.', 'Building now.', 'Am înțeles.']) assert.equal(terse(s, 'ack'), s);
  for (const s of ['Sending the whole army to burn their main base right now, all of it.', 'Trimit toată armata la baza lor principală chiar acum.'])
    assert.ok(n(terse(s, 'ack')) <= ACK_MAX, terse(s, 'ack'));
});

test('terse: narration of checking or thinking taken out, in English and Romanian; nothing left, nothing shown', () => {
  for (const s of ['Let me check.', 'One moment.', 'Let me check the rules for that.', "Okay, let's look at what you need for a Portal.",
    "I'll check the rules.", 'Hold on a second.', 'Alright.', 'Hmm.', 'Checking.', 'Give me a sec.',
    'Calling up the rules for that unit.', 'Pulling that up.', 'Checking the rules.',
    'Stai să verific.', 'Un moment.', 'O clipă.', 'Verific acum.', 'Să vedem.', 'Mă uit acum.', 'Stai puțin.', 'Bine.'])
    assert.ok(narrates(s), s);
  for (const s of ['Five per finished Data center.', 'We have six Bots.', 'Poți construi cinci turbine.', 'Their Knights cost 325 gold.'])
    assert.ok(!narrates(s), s);
  assert.equal(terse('Let me check the rules for that. Five per finished Data center.'), 'Five per finished Data center.');
  assert.equal(terse('Stai să verific. Poți construi cinci turbine pe centru de date.'), 'Poți construi cinci turbine pe centru de date.');
  assert.equal(terse('Let me check.'), null);
  for (const s of ['I’ll check.', 'Let’s see.', 'I’m checking the rules.']) assert.equal(terse(s), null, s);
  assert.equal(terse('Un moment.', 'ack'), null);
});

test('terse: an answer one short sentence: a long one cut to its first sentence, then to the cap', () => {
  assert.equal(REPLY_MAX, 20);
  assert.equal(terse('We have six Bots. Two are mining.'), 'We have six Bots. Two are mining.');
  const long = 'We have six Bots, two of them mining at the main base and four of them busy building the new Recruiting post by the east mine. The rest wait.';
  const got = terse(long);
  assert.ok(n(got) <= REPLY_MAX && !/The rest/.test(got), got);
  assert.equal(terse('Under attack at the east mine by six Knights and two Ballistas right now.', 'warning'), 'Under attack at the east mine by six.');
});

test('warnings: the places shown are returned with the line (the ping goes to the first, never one still cooling down)', async () => {
  const { SpeechPolicy, warningOf } = await import('../src/client/commander/voice/policy.js');
  const p = new SpeechPolicy({ cooldownMs: 30000 });
  p.warn([warningOf('Under attack at your main base by 2 Knights.')], 0);
  const w = p.warn([warningOf('Under attack at your main base by 2 Knights.'), warningOf('Under attack at your natural by 1 Rider.')], 1000);
  assert.equal(w.text, 'Under attack at your natural.');
  assert.deepEqual(w.places, ['your natural']);
});

test('replyOf: only what the player prompted is shown (their words, or the lookup that answers them); an order\'s words are an acknowledgment', () => {
  assert.equal(replyOf({ text: 'Their army is moving north.', cause: 'none' }), null);
  assert.equal(replyOf({ text: 'Base looks fine.', cause: 'policy' }), null);
  assert.equal(replyOf({ text: 'Five per finished Data center.', cause: 'answer' }), 'Five per finished Data center.');
  assert.equal(replyOf({ text: 'Got it, building the Barracks by the east mine now.', cause: 'utterance', routed: true }), 'Got it, building the Barracks.');
  assert.equal(replyOf({ text: 'Knights are theirs, not ours.', cause: 'utterance' }), 'Knights are theirs, not ours.');
  assert.equal(replyOf({ text: 'Got it, let me set that up.', cause: 'utterance', routed: true }), null, 'narration only: the app acknowledges');
});

test('language: Romanian or English from what was heard; a word of both tells nothing', () => {
  for (const s of ['Câte turbine pot construi?', 'e rândul tău', 'construiește o cazarmă lângă mina de est', 'antreneaza cinci cavaleri', 'cat costa un cavaler'])
    assert.equal(detectLang(s), 'ro', s);
  for (const s of ['How many bots do we have?', 'Train five knights.', 'What does a Knight cost?', 'Cancel that.']) assert.equal(detectLang(s), 'en', s);
  for (const s of ['stop', 'Stop.', 'ok', '', '5']) assert.equal(detectLang(s), null, s);
  // (English that shares words with Romanian never reads as Romanian: "am", "care", "robot", "turbine")
  for (const s of ['Wind turbine', 'Another turbine', 'Robot', 'I am done', 'Am I winning?', "I don't care"]) assert.notEqual(detectLang(s), 'ro', s);
});

test("language: Romanian names read as the game's; the app's lines in either language, the names kept in English", () => {
  assert.equal(gameName('cavaleri'), 'Knight');
  assert.equal(gameName('cinci cavaleri'), 'Knight');
  assert.equal(gameName('o cazarmă'), 'Barracks');
  assert.equal(gameName('turbine eoliene'), 'Wind turbine');
  assert.equal(gameName('roboți'), 'Bot');
  assert.equal(gameName('Knights'), 'Knights', 'an English name stays as said');
  assert.equal(linesFor('ro').train(5, 'Knight'), 'Antrenez 5 Knights.');
  assert.equal(linesFor('fr').stop, 'Stopping.', 'another language: English');
  assert.equal(placeRo('the east mine'), 'mina de est');
  assert.equal(placeRo('near your main base'), 'lângă baza noastră principală');
  const header = { groups: {} };
  const ro = directLines({ kind: 'train', unit: 'cavaleri', n: 5 }, { header, nextId: () => 60001, lang: 'ro' });
  assert.deepEqual([JSON.parse(ro.lines[0]).train, ro.words], ['Knight', 'Antrenez 5 Knights.']);
  assert.equal(directLines({ kind: 'your_turn' }, { header, lang: 'ro' }).words, 'Continui.');
});

test("language: a Romanian enemy unit refused in Romanian, by the game's name", { skip }, async () => {
  const data = (await import('../src/engine/pkg/data.js')).default;
  const sides = sidesFor(data, 'Expedition', 'Kingdom');
  assert.equal(sideCheck('cavaleri', sides, 'ro').say, 'Knights sunt ale lor, nu ale noastre.');
  assert.equal(sideCheck('roboți', sides, 'ro'), null, 'ours');
  const k = sidesFor(data, 'Kingdom', 'Expedition');
  assert.equal(sideCheck('cavaleri', k, 'ro'), null);
});

test('the relay: a text session (no audio out), a response asking for audio hung up, the gap priced as text out', () => {
  const want = voiceSessionConfig({ model: 'gpt-realtime-2.1-mini' });
  assert.deepEqual(want.output_modalities, ['text']);
  assert.equal(want.audio.output, undefined);
  assert.equal(repriced({ output_modalities: ['text'] }, want), false);
  assert.equal(repriced({ output_modalities: ['audio'] }, want), true, 'switched to audio: another price');
  assert.equal(audioOut({ output_modalities: ['audio'] }, want), true);
  assert.equal(audioOut({ output_modalities: ['text'] }, want), false);
  assert.equal(audioOut({}, want), false, 'a response that does not say: not refused');
  const p = priceOf('gpt-realtime-2.1-mini');
  assert.equal(gapRate('gpt-realtime-2.1-mini'), 3 * (10 * p.audioIn + 20 * p.textOut) / 1e6 + TRANSCRIBE.perMinute / 60);
  assert.ok(gapRate('gpt-realtime-2.1-mini') < 3 * (10 * p.audioIn + 20 * p.audioOut) / 1e6, 'below the audio-out rate it replaces');
});
