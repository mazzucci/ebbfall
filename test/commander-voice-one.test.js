// One voice (Stelian, Dec 16): the player only ever hears one entity. The voice speaks as "I", never of a commander,
// a brain, a planner or a teammate, and never says it will ask or hand off; an order goes out silently with a short
// acknowledgment, and a rules question is answered from the game's own tables (voice/rules.js), never routed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { voiceConfig, VOICE_TOOLS, DETAILS_TOOL } from '../src/client/commander/voice/voice-tools.js';
import { DIRECT_TOOLS, directLines } from '../src/client/commander/voice/direct.js';
import { sidesFor, sideCheck } from '../src/client/commander/voice/sides.js';
import { SpeechPolicy, ackFor } from '../src/client/commander/voice/policy.js';
import { details } from '../src/client/commander/voice/details.js';
import { rulesBook, rulesAnswer } from '../src/client/commander/voice/rules.js';
import { linesFor, LANGS } from '../src/client/commander/voice/lang.js';

const built = existsSync(new URL('../src/engine/pkg/data.js', import.meta.url));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';
const tables = async () => {
  const c = await import('../src/engine/constants.js');
  return { units: c.UNITS, buildings: c.BUILDINGS, upgrades: c.UPGRADES, factions: c.FACTIONS };
};

/** Another entity on our side, named (English and Romanian: "comandant", "creier"; \b is ASCII-only, so the Romanian
 *  words are bounded by letters). */
const OTHER = /\b(commanders?|brains?|planners?|teammates?)\b|(?<![\p{L}])(comandant\w*|creier\w*)(?![\p{L}])/iu;
/** Asking anywhere in a line the voice says ("întreb", "întrebăm": asking someone, in Romanian). */
const ASK = /\bask(s|ed|ing)?\b|(?<![\p{L}])[îi]ntreb(?!ar)\p{L}*/iu;
/** Handing off, in the instructions' prose: allowed only in a sentence that forbids it. */
const HANDOFF = /\b(ask(s|ed|ing)?\s+(the |a |my |our )?(\w+ )?(commander|brain|planner|team|teammate|someone|anyone|others?|him|her|them)|(i'll|i will|let me|going to|we'll)\s+ask|check(s|ed|ing)? with|hand(s|ed|ing)? (it |them )?(off|over|to)|pass(es|ed|ing)? (it |them )?(on|along)|wait(s|ed|ing)? for (someone|anyone|the))\b/i;

/** Every word the model is told: instructions and tool descriptions, under each config. */
async function told() {
  const out = [];
  const data = built ? (await import('../src/engine/pkg/data.js')).default : null;
  const sideSets = [null, ...(data ? [sidesFor(data, 'Kingdom', 'Expedition'), sidesFor(data, 'Expedition', 'Kingdom')] : [])];
  for (const direct of [true, false]) for (const answers of [true, false]) for (const sides of sideSets) {
    const c = voiceConfig({ direct, answers, sides });
    out.push(c.instructions);
    for (const t of c.tools) {
      out.push(t.description);
      for (const p of Object.values(t.parameters?.properties ?? {})) out.push(p.description ?? '');
    }
  }
  return out;
}

/** The example lines in a text: what it quotes. */
const quoted = (text) => [...text.matchAll(/"([^"]+)"/g)].map(m => m[1]);

test('one voice: the instructions and tool descriptions never name another entity on our side, nor hand off', async () => {
  const texts = await told();
  for (const text of texts) {
    assert.doesNotMatch(text, OTHER, text.slice(0, 200));
    for (const sentence of text.split(/(?<=[.:!?])\s+|\n-\s+/)) {
      if (HANDOFF.test(sentence)) assert.match(sentence, /\bnever\b|\bnot\b|\bno one\b/i, `a hand-off: ${sentence}`);
    }
  }
  assert.match(voiceConfig().instructions, /speak as\s+"I"/, 'it speaks as "I"');
  assert.match(voiceConfig().instructions, /only one they talk to/);
});

test('one voice: the example lines in the instructions never ask anyone or name another entity', async () => {
  const examples = (await told()).flatMap(quoted);
  assert.ok(examples.length > 20, `examples found: ${examples.length}`);
  for (const e of examples) { assert.doesNotMatch(e, OTHER, e); assert.doesNotMatch(e, ASK, e); }
});

/** What the app has the voice say, or hands it to read back, in its own words. */
async function scripted() {
  const lines = [];
  // (the app's own lines in each language: stop, cancel, the direct orders, refusals, acknowledgments, warnings)
  for (const lang of LANGS) {
    const l = linesFor(lang);
    lines.push(l.stop, l.cancel, l.resume, l.hold, l.train(5, 'Knight'), l.theirs('Knights'), l.none('Dragons'), l.routed('Barracks'),
      l.routed(''), l.attack('your main base'), l.attack('near the east mine'), l.attacks('your natural', 'the north mine'));
    for (const o of ['build a barracks by the east mine', 'attack their natural', 'make 3 knights', '', 'how many turbines can i build'])
      lines.push(ackFor(o, lang));
  }
  // (voice-run.js's tool results and other words: read from the source, so a new line there is scanned too)
  const run = readFileSync(new URL('../src/client/commander/voice-run.js', import.meta.url), 'utf8');
  const toolPart = run.slice(run.indexOf('  wire(s) {'), run.indexOf('  nextDirectId()'));
  assert.ok(toolPart.includes('linesFor(lang)'), 'voice-run.js takes its own lines from lang.js');
  lines.push(...[...toolPart.matchAll(/'([^'\n]{3,})'/g)].map(m => m[1]).filter(s => /\s/.test(s)));
  const header = { groups: { g1: { units: [7] }, home: { units: [9] } } };
  for (const lang of LANGS) {
    const ctx = { header, unitTile: () => [10, 10], nextId: () => 60001, lang };
    for (const o of [{ kind: 'train', unit: 'Guard', n: 3 }, { kind: 'train', unit: 'Guard', n: 40 }, { kind: 'your_turn' }, { kind: 'hold' }]) {
      const r = directLines(o, ctx);
      lines.push(r.words ?? '', r.error ?? '', r.say ?? '');
    }
  }
  const p = new SpeechPolicy();
  lines.push(p.warn([{ text: 'Under attack at your main base.', place: 'your main base' }], 0)?.text ?? '');
  lines.push(p.warn([{ text: 'a', place: 'the north mine' }, { text: 'b', place: 'your natural' }], 1)?.text ?? '');
  lines.push(p.afterBatch({ key: 'k', fromOrder: true, status: 'refused', results: ['line 1 refused: no room for a Castle there.'] }, 2)?.text ?? '');
  lines.push(p.afterBatch({ key: 'k2', fromOrder: true, status: 'ok', results: [], summary: 'Barracks going up by the east mine.', items: 1 }, 3)?.text ?? '');
  lines.push(details({ topic: 'plan' }, { mines: [], landmarks: [] }, { on: false }).answer);
  if (built) {
    const data = (await import('../src/engine/pkg/data.js')).default;
    for (const [me, them] of [['Kingdom', 'Expedition'], ['Expedition', 'Kingdom']]) {
      const sides = sidesFor(data, me, them);
      for (const lang of LANGS) {
        for (const u of sides.theirs) { const r = sideCheck(u, sides, lang); lines.push(r?.say ?? '', r?.error ?? ''); }
        lines.push(sideCheck('Dragon', sides, lang)?.say ?? '');
      }
    }
    const book = rulesBook(await tables());
    for (const people of Object.keys(book)) {
      lines.push(...book[people].lines.map(l => l.text));
      lines.push(rulesAnswer(book, { people, about: 'dragons' }).answer);
    }
  }
  return lines.filter(Boolean);
}

test('one voice: the scan itself catches English and Romanian hand-offs', () => {
  for (const bad of ['I will ask the commander.', 'Întreb comandantul.', 'Îl întreb pe creier.', 'Let me ask.', 'The brain says no.', 'Comandantul decide.'])
    assert.ok(OTHER.test(bad) || ASK.test(bad), bad);
  for (const ok of ['Antrenez 5 Knights.', 'On it: Barracks.', 'Atac la baza noastră principală.', 'Am înțeles.'])
    assert.ok(!OTHER.test(ok) && !ASK.test(ok), ok);
});

test("one voice: the app's scripted replies and the tool results it reads never name another entity nor ask", async () => {
  const lines = await scripted();
  assert.ok(lines.length > 20);
  for (const l of lines) { assert.doesNotMatch(l, OTHER, l); assert.doesNotMatch(l, ASK, l); }
});

test('one voice: the tools teach a silent dispatch and rules answered from details, never routed', () => {
  const dispatch = VOICE_TOOLS.find(t => t.name === 'dispatch_order');
  assert.match(dispatch.description, /silently/);
  assert.ok(DETAILS_TOOL.parameters.properties.topic.enum.includes('rules'));
  assert.ok(DETAILS_TOOL.parameters.properties.about);
  const answers = voiceConfig().instructions;
  assert.match(answers, /how many Wind turbines can I build\?/);
  assert.match(answers, /never make up a\s+number/);
  assert.match(answers, /Never dispatch a question/);
  assert.equal(DIRECT_TOOLS.length, 3);
});

test('rules: limits, costs and requirements from the tables, ours by the money, theirs said as theirs', { skip }, async () => {
  const t = await tables();
  const book = rulesBook(t);
  assert.deepEqual(Object.keys(book).sort(), ['Expedition', 'Kingdom']);
  const turbine = rulesAnswer(book, { about: 'wind turbines', money: 'energy' }).answer;
  const per = t.buildings.spire.perHq;
  assert.ok(per > 0);
  assert.match(turbine, new RegExp(`^Wind turbine: ${t.buildings.spire.cost[0]} energy, built in ${t.buildings.spire.build} s; needs an? ${t.buildings[t.buildings.spire.req].name}; at most ${per} per finished Data center`), turbine);
  const knight = rulesAnswer(book, { about: 'the Knights', money: 'gold' }).answer;
  assert.match(knight, new RegExp(`^Knight: ${t.units.knight.cost[0]} gold, ${t.units.knight.supply} population, ${t.units.knight.build} s at a Stables`), knight);
  assert.match(rulesAnswer(book, { about: 'Knight', money: 'energy' }).answer, /^The enemy's \(the Kingdom\), answer it: Knight:/);
  // (the details tool: the rules topic with or without a game, ours by the header's money)
  assert.match(details({ topic: 'rules', about: 'Wind turbine' }, { money: 'energy' }, null, book).answer, /^Wind turbine:/);
  assert.match(details({ topic: 'rules' }, null, null, book).answer, /^The (Kingdom|Expedition): /);
  assert.ok(details({ topic: 'rules' }, null, null, null).error, 'no book: an error the voice reads');
  assert.match(rulesAnswer(book, { about: 'dragons', money: 'gold' }).answer, /^No unit, building or research called "dragons"\. Ours: Castle/);
});

test('rules: a unit\'s line names no other unit (no matchups: only what the tables say)', { skip }, async () => {
  const t = await tables();
  const book = rulesBook(t);
  const names = Object.values(t.units).map(u => u.name);
  for (const { lines } of Object.values(book)) {
    for (const l of lines) {
      const own = l.text.split(':')[0];
      if (!names.includes(own)) continue;
      for (const n of names) if (n !== own) assert.doesNotMatch(l.text, new RegExp(`\\b${n}s?\\b`), `${own} names ${n}: ${l.text}`);
    }
  }
});
