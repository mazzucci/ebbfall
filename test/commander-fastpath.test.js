import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { adapt } from '../src/client/commander/adapter.js';

const built = existsSync(new URL('../src/engine/pkg/endfall_sim_bg.wasm', import.meta.url));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw Error('run npm run build:wasm');
const skip = !built && 'WASM not built';
let parse, FASTPATH_ENABLED, LabGame, newFile;
if (built) {
  ({ parse, FASTPATH_ENABLED } = await import('../src/client/commander/fastpath/index.js'));
  ({ LabGame, newFile } = await import('../claude/commander-lab/game.mjs'));
}
const corpus = JSON.parse(readFileSync(new URL('./fixtures/commander-fastpath.json', import.meta.url)));
const enabled = { enabled: true };

function fixture(people = 'kingdom') {
  const game = new LabGame(newFile({ seed: 3, people }));
  const worker = people === 'kingdom' ? 'Villager' : 'Bot';
  for (const id of [17, 31]) {
    const wire = adapt({ id, train: worker, n: 3 }, game.ctx()).wire;
    assert.equal(game.g.planEdit(wire), '');
  }
  const { header } = game.tell();
  return { game, ctx: { ...game.ctx(), sites: header.sites, landmarks: header.landmarks,
    nextItemId: 32, lastPlayerItemId: 17 } };
}

// The gold edits use two site descriptions to remain independent of the generator's coordinates.
function expectedEdit(edit, ctx) {
  const expected = structuredClone(edit);
  if (expected.op) return expected;
  if (expected.to === 'home landmark') {
    const p = ctx.landmarks.find(p => p.name === 'your main base');
    expected.to = [p.tx, p.ty];
  }
  if (expected.build && expected.at) {
    const sites = [...ctx.sites[expected.build]];
    if (expected.at === 'nearest to your main') {
      const mine = ctx.mines.find(m => m.role === 'your main');
      const d = s => (s.tx - mine.tx) ** 2 + (s.ty - mine.ty) ** 2;
      sites.sort((a, b) => d(a) - d(b));
    }
    expected.at = [sites[0].tx, sites[0].ty];
  }
  return { ...expected, id: 32, pos: 0 };
}

function commandOf(edit) {
  if (edit.op === 'pause') return 'stop';
  return edit.op ?? ['attack', 'raze', 'build', 'train', 'produce'].find(k => k in edit);
}

test('labeled utterances, exact plan edits, adapter acceptance and per-command precision/recall', { skip }, t => {
  const fixtures = { kingdom: fixture(), expedition: fixture('expedition') };
  t.after(() => Object.values(fixtures).forEach(({ game }) => game.free()));
  const results = new Map();
  for (const { intent, edit, people = 'kingdom', defer, phrases } of corpus) {
    const { ctx } = fixtures[people];
    for (const phrase of phrases) {
      const { text, confidence } = typeof phrase === 'string' ? { text: phrase } : phrase;
      const r = parse(text, ctx, confidence === undefined ? enabled : { ...enabled, recognizerConfidence: confidence });
      assert.ok(r.reason && Number.isFinite(r.score.total), text);
      let predicted = null;
      if (r.decision === 'fast') {
        assert.equal(r.lines.length, 1, text);
        for (const line of r.lines) {
          assert.equal(typeof line, 'string', text);
          assert.ok(adapt(line, ctx).wire, text);
        }
        predicted = commandOf(JSON.parse(r.lines[0]));
      } else {
        assert.equal(r.decision, 'model', text);
        assert.equal(r.lines, undefined, text);
      }
      for (const command of new Set([intent, predicted].filter(Boolean))) {
        const counts = results.get(command) ?? { tp: 0, fp: 0, fn: 0 };
        if (predicted === intent) counts.tp++;
        else if (command === predicted) counts.fp++;
        else counts.fn++;
        results.set(command, counts);
      }
      assert.equal(predicted, defer ? null : intent, text);
      if (edit) assert.deepEqual(JSON.parse(r.lines[0]), expectedEdit(edit, ctx), text);
    }
  }
  for (const [command, { tp, fp, fn }] of results) {
    assert.equal(fp, 0, command);
    t.diagnostic(`${command}: TP=${tp} FP=${fp} FN=${fn} precision=${(tp / (tp + fp)).toFixed(3)} recall=${(tp / (tp + fn)).toFixed(3)}`);
  }
});

test('flag, score parts, ASR risk thresholds and typed fallback', { skip }, t => {
  const { game, ctx } = fixture();
  t.after(() => game.free());
  assert.equal(FASTPATH_ENABLED, false);
  assert.equal(parse('stop', ctx).reason, 'disabled');
  assert.equal(parse('stop', ctx, { enabled: 'false' }).decision, 'model');
  const typed = parse('stop', ctx, enabled);
  assert.deepEqual(typed.score.parts, { recognizerConfidence: null, grammar: true, fullyConsumed: true,
    unhedged: true, short: true, command: 'stop', threshold: 0.6 });
  assert.equal(typed.score.total, 1);
  for (const recognizerConfidence of [undefined, null, NaN, Infinity, -0.1, 1.01, '1']) {
    const r = parse('stop', ctx, { enabled: true, recognizerConfidence });
    assert.equal(r.reason, 'invalid-confidence');
    assert.equal(r.score.total, 0);
  }
  assert.equal(parse('stop', ctx, { ...enabled, recognizerConfidence: 0.8 }).decision, 'fast');
  const attack = parse('attack their main', ctx, { ...enabled, recognizerConfidence: 0.8 });
  assert.equal(attack.decision, 'model');
  assert.equal(attack.score.total, 0.8);
  for (const text of ["don't attack their main", 'wait, no', 'maybe stop', 'actually undo that']) {
    assert.equal(parse(text, ctx, enabled).score.parts.unhedged, false);
  }
  for (const text of [null, '', 'stop '.repeat(25)]) assert.equal(parse(text, ctx, enabled).score.parts.short, false);
  assert.equal(parse('attack their ma in', ctx, enabled).score.parts.fullyConsumed, false);
});

test('undo uses live provenance, inserts require a fresh game-wide ID, and names must resolve uniquely', { skip }, t => {
  const { game, ctx } = fixture();
  t.after(() => game.free());
  for (const id of [undefined, 99, 0]) {
    assert.equal(parse('cancel last', { ...ctx, lastPlayerItemId: id }, enabled).decision, 'model');
  }
  for (const state of ['done', 'failed']) {
    const plan = { ...ctx.plan, items: [{ id: 17, state }, { id: 31, state: 'active' }] };
    assert.equal(parse('undo that', { ...ctx, plan }, enabled).decision, 'model');
  }
  for (const nextItemId of [undefined, 17, 30, 31, 65536, NaN]) {
    assert.equal(parse('train two guards', { ...ctx, nextItemId }, enabled).decision, 'model');
  }
  assert.equal(parse('train two guards', { ...ctx, plan: { ...ctx.plan, recent: [{ id: 32 }] } }, enabled).decision, 'model');
  const parseWith = (text, fields) => parse(text, { ...ctx, ...fields }, enabled);
  assert.equal(parseWith('attack their natural', { mines: [] }).decision, 'model');
  assert.equal(parseWith('raze their main', { landmarks: [{ name: "the enemy's main", tx: 10, ty: 8 }] }).decision, 'model');
  assert.equal(parseWith('build a cottage', { sites: {} }).decision, 'model');
  assert.equal(parseWith('train 3 villagers at castle', { buildings: [] }).decision, 'model');
  const marks = [{ name: "the enemy's expansion 2", tx: 19, ty: 21 }];
  const raze = parseWith('raze their expansion 2', { landmarks: marks });
  assert.deepEqual(JSON.parse(raze.lines[0]).raze, { at: [19, 21], r: 12 });
  assert.ok(adapt(raze.lines[0], ctx).wire);
});

test('pause, hand-back, insert, undo go through the adapter into the running plan', { skip }, t => {
  const { game, ctx } = fixture();
  t.after(() => game.free());
  const apply = text => {
    Object.assign(ctx, game.ctx());
    const r = parse(text, ctx, enabled);
    assert.equal(r.decision, 'fast', text);
    for (const line of r.lines) assert.equal(game.g.planEdit(adapt(line, ctx).wire), '', text);
    return r.lines.map(line => JSON.parse(line));
  };
  apply('hold fire');
  assert.ok(game.ctx().plan.paused);
  assert.deepEqual(apply('your turn'), [{ op: 'drive', commander: 1 }, { op: 'resume' }]);
  assert.equal(game.ctx().plan.paused, false);
  assert.deepEqual(apply('your turn'), [{ op: 'drive', commander: 1 }]);
  const [item] = apply('train two villagers at the castle');
  assert.equal(game.ctx().plan.items[0].id, item.id);
  ctx.lastPlayerItemId = item.id;
  apply('undo that');
  assert.deepEqual(game.ctx().plan.items.map(it => it.id), [17, 31]);
});
