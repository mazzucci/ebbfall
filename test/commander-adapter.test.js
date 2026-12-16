// The commander's model-facing JSON adapter (src/client/commander/adapter.js): every op, item and `when` to the wire
// numbers of world/commander/codec.rs, bad shapes refused with a reason, and every wire it makes decoded by the real
// sim (never "Malformed plan edit"). Skipped when src/engine/pkg/ has not been built (run `npm run build:wasm`); CI
// sets ENDFALL_REQUIRE_WASM=1 so a missing build fails instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';

let A, data, sim;
if (built) {
  A = await import('../src/client/commander/adapter.js');
  data = (await import(new URL('data.js', pkg))).default;
  sim = await import(new URL('endfall_sim.js', pkg));
  sim.initSync({ module: readFileSync(new URL('endfall_sim_bg.wasm', pkg)) });
}
const ctx = () => ({ vocab: A.vocabulary(data, 'kingdom'), plan: { items: [{ id: 1 }, { id: 2 }] }, groups: { g1: [7, 8] } });
const U = (k) => data.schema.unitKinds.indexOf(k), B = (k) => data.schema.bldgKinds.indexOf(k);
const wire = (o, c = ctx()) => {
  const r = A.adapt(typeof o === 'string' ? o : JSON.stringify(o), c);
  assert.ok(r.wire, `expected a wire for ${JSON.stringify(o)}, got ${JSON.stringify(r)}`);
  return Array.from(r.wire);
};
const error = (o, c = ctx()) => {
  const r = A.adapt(typeof o === 'string' ? o : JSON.stringify(o), c);
  assert.ok(r.error, `expected an error for ${JSON.stringify(o)}, got ${JSON.stringify(r)}`);
  return r.error;
};
const px = (t) => (t + 0.5) * 32;

test('every item kind becomes its wire body, inserted last by default', { skip }, () => {
  assert.deepEqual(wire({ id: 3, build: 'barracks', at: [40, 52] }), [2, 255, 3, 0, 0, B('barracks'), 40, 52, 0]);
  assert.deepEqual(wire({ id: 3, build: 'barracks', at: [40, 52], builder: 9 }), [2, 255, 3, 0, 0, B('barracks'), 40, 52, 9]);
  assert.deepEqual(wire({ id: 3, train: 'trooper', n: 5 }), [2, 255, 3, 0, 1, U('trooper'), 5, 0]);
  assert.deepEqual(wire({ id: 3, train: 'trooper', from: 40 }), [2, 255, 3, 0, 1, U('trooper'), 1, 40]);
  assert.deepEqual(wire({ id: 3, research: 'weapons' }), [2, 255, 3, 0, 2, data.schema.upgrades.indexOf('weapons')]);
  assert.deepEqual(wire({ id: 3, move: { units: [7, 9] }, to: [10, 20] }), [2, 255, 3, 0, 3, 0, 2, 7, 9, px(10), px(20)]);
  assert.deepEqual(wire({ id: 3, attack: 'g1', to: [90, 30] }), [2, 255, 3, 0, 4, 0, 2, 7, 8, 1, px(90), px(30)]);
  assert.deepEqual(wire({ id: 3, attack: { group: 'g1' }, target: 77 }), [2, 255, 3, 0, 4, 0, 2, 7, 8, 0, 77]);
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 43 }), [2, 255, 3, 0, 5, 1, 0, 0, 0, 0, 0, 43]);
  assert.deepEqual(wire({ id: 3, hold: 'g1', to: [5, 6], r: 3 }), [2, 255, 3, 0, 6, 0, 2, 7, 8, px(5), px(6), 3]);
  assert.deepEqual(wire({ id: 3, defend: [42, 117], r: 14 }), [2, 255, 3, 0, 7, px(42), px(117), 14]);
  assert.deepEqual(wire({ id: 3, rules: { retreat: 30, repairers: 2, focus: 'knight' } }), [2, 255, 3, 0, 8, U('knight') + 1, 30, 2]);
  assert.deepEqual(wire({ id: 3, rules: {} }), [2, 255, 3, 0, 8, 0, 0, 0]);
});

test('selectors carry kinds, a center in px, a radius in tiles and a count', { skip }, () => {
  assert.deepEqual(wire({ id: 3, attack: { select: { kinds: ['trooper', 'lancer'], near: [10, 10], r: 6, count: 8 } }, to: [1, 1] }),
    [2, 255, 3, 0, 4, 1, 2, U('trooper'), U('lancer'), px(10), px(10), 6, 8, 1, px(1), px(1)]);
  // near without r: 8 tiles
  assert.deepEqual(wire({ id: 3, move: { select: { near: [0, 0] } }, to: [1, 1] }).slice(5, 11), [1, 0, px(0), px(0), 8, 0]);
});

test('every when, and player names and plurals as kind aliases', { skip }, () => {
  const w = (when) => wire({ id: 3, train: 'trooper', when }).slice(3, -4);
  assert.deepEqual(w({ gold: 200 }), [1, 200]);
  assert.deepEqual(w({ ready: { kind: 'knight', n: 4 } }), [2, U('knight'), 4]);
  assert.deepEqual(w({ ready: { kind: 'knight' } }), [2, U('knight'), 1]);
  assert.deepEqual(w({ built: 'airfield' }), [3, B('airfield')]);
  assert.deepEqual(w({ built: 'Stables' }), [3, B('airfield')]);
  assert.deepEqual(w({ done: 2 }), [4, 2]);
  assert.deepEqual(w({ at: '4:30' }), [5, 270 * 30]);
  assert.deepEqual(w(undefined), [0]);
  assert.equal(wire({ id: 3, train: 'Guards' })[5], U('trooper'));
  // the names the stream and header use, upgrades too
  assert.equal(wire({ id: 3, build: 'Stables', at: [1, 1] })[5], B('airfield'));
  assert.equal(wire({ id: 3, research: 'Shield Wall' })[5], data.schema.upgrades.indexOf('entrenching'));
  assert.equal(wire({ id: 3, research: 'Horseshoes' })[5], data.schema.upgrades.indexOf('afterburners'));
  assert.equal(wire({ id: 3, build: 'Data center', at: [1, 1] }, { ...ctx(), vocab: A.vocabulary(data, 'expedition') })[5], B('conflux'));
  assert.equal(wire({ id: 3, train: 'siege tank' })[5], U('siegeTank'));
  // "factory" is the Kingdom's Workshop by key and the Expedition's Factory (kiln) by name: each people's own wins
  assert.equal(wire({ id: 3, build: 'factory', at: [1, 1] })[5], B('factory'));
  const exp = { ...ctx(), vocab: A.vocabulary(data, 'expedition') };
  assert.equal(wire({ id: 3, build: 'factory', at: [1, 1] }, exp)[5], B('kiln'));
  assert.equal(wire({ id: 3, train: 'sellsword' }, exp)[5], U('prism'));
});

test('every edit op', { skip }, () => {
  assert.deepEqual(wire({ op: 'insert', id: 3, train: 'trooper', pos: 0 }).slice(0, 3), [2, 0, 3]);
  assert.deepEqual(wire({ id: 3, train: 'trooper', before: 2 }).slice(0, 3), [2, 1, 3]);
  assert.deepEqual(wire({ op: 'replace', id: 2, train: 'lancer', n: 6 }), [3, 2, 2, 0, 1, U('lancer'), 6, 0]);
  assert.deepEqual(wire({ op: 'replace', id: 2, newId: 9, train: 'lancer' }).slice(0, 3), [3, 2, 9]);
  assert.deepEqual(wire({ op: 'cancel', id: 2 }), [4, 2]);
  assert.deepEqual(wire({ op: 'reorder', id: 2, pos: 0 }), [5, 2, 0]);
  assert.deepEqual(wire({ op: 'reorder', id: 2, before: 1 }), [5, 2, 0]);
  for (const [op, code] of [['clear', 6], ['pause', 7], ['resume', 8], ['on', 0], ['off', 1]]) assert.deepEqual(wire({ op }), [code]);
  assert.deepEqual(wire({ op: 'drive', commander: 1 }), [10, 1]);
  assert.deepEqual(wire({ op: 'drive', commander: 0 }), [10, 0]);
  assert.deepEqual(wire({ op: 'drive', commander: true }), [10, 1]);
  assert.match(error({ op: 'drive', commander: 2 }), /drive.commander/);
  assert.match(error({ op: 'drive' }), /drive.commander/);
  assert.deepEqual(A.adapt('{"say":"On it."}', ctx()), { say: 'On it.' });
});

test('bad shapes are refused with a reason', { skip }, () => {
  const cases = [
    ['not json', /not JSON/], ['[1,2]', /one JSON object/], [{}, /an item .* an "op" or a "say"/],
    [{ id: 3, train: 'knigt' }, /not one of the Kingdom's/], [{ id: 3, train: 'sellsword' }, /not one of the Kingdom's/],
    [{ id: 0, train: 'trooper' }, /id: a whole number 1 to 65535/], [{ id: 3.5, train: 'trooper' }, /id/],
    [{ train: 'trooper' }, /id/], [{ id: 3, train: 'trooper', n: 51 }, /train.n/], [{ id: 3, train: 'trooper', count: 5 }, /unknown key "count"/],
    [{ id: 3, train: 'trooper', build: 'depot', at: [1, 1] }, /one item kind per line/],
    [{ id: 3, build: 'depot' }, /needs "at"/], [{ id: 3, build: 'depot', at: [1.5, 2] }, /whole tiles/],
    [{ id: 3, build: 'depot', at: 'here' }, /a tile/], [{ id: 3, research: 'warp' }, /research/],
    [{ id: 3, move: 'g9', to: [1, 1] }, /no group "g9"/], [{ id: 3, move: { units: [] }, to: [1, 1] }, /1 to 255 unit ids/],
    [{ id: 3, move: { units: [1], select: {} }, to: [1, 1] }, /either "units" or "select"/],
    [{ id: 3, move: { select: { r: 4 } }, to: [1, 1] }, /give "near"/], [{ id: 3, move: 'g1' }, /needs "to"/],
    [{ id: 3, move: { select: { kinds: ['trooper', 'Guard'] } }, to: [1, 1] }, /a kind twice/],
    [{ id: 3, attack: 'g1' }, /either "to"/], [{ id: 3, attack: 'g1', to: [1, 1], target: 4 }, /either "to"/],
    [{ id: 3, gather: 'g1' }, /needs "mine"/], [{ id: 3, hold: 'g1', to: [1, 1], r: 200 }, /hold.r/],
    [{ id: 3, rules: { retreat: 100 } }, /rules.retreat/], [{ id: 3, rules: { flee: 1 } }, /unknown key "flee"/],
    [{ id: 3, train: 'trooper', when: { gold: 1, done: 2 } }, /when: one of/], [{ id: 3, train: 'trooper', when: { soon: 1 } }, /unknown condition/],
    [{ id: 3, train: 'trooper', when: { at: '4m' } }, /m:ss/], [{ id: 3, train: 'trooper', when: { gold: -1 } }, /when.gold/],
    [{ id: 3, train: 'trooper', pos: 1, before: 2 }, /not both/], [{ id: 3, train: 'trooper', before: 9 }, /no item #9/],
    [{ op: 'reorder', id: 2 }, /needs "pos"/], [{ op: 'cancel' }, /cancel.id/], [{ op: 'clear', id: 3 }, /unknown key "id"/],
    [{ op: 'release' }, /release: gone/], [{ op: 'jump' }, /unknown "jump"/], [{ say: 3 }, /say: text/],
  ];
  for (const [line, re] of cases) assert.match(error(line), re, JSON.stringify(line));
  // an insert with no place goes last without the plan (the sim reads a place past the end as last); `before` needs it
  assert.deepEqual(wire({ id: 3, train: 'trooper' }, { vocab: A.vocabulary(data, 'kingdom') }).slice(0, 3), [2, 255, 3]);
  assert.match(error({ id: 3, train: 'trooper', before: 1 }, { vocab: A.vocabulary(data, 'kingdom') }), /no plan status/);
  assert.equal(A.adapt(null, ctx()).error, 'a line is one JSON object');
});

test('the sim decodes every wire the adapter makes (never "Malformed plan edit")', { skip }, () => {
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  assert.equal(g.planEdit(new Float64Array([0])), '');
  const c = { vocab: A.vocabulary(data, 'kingdom'), plan: { items: [] }, groups: { g1: [1] } };
  const lines = [
    { id: 1, train: 'harvester', n: 2 }, { id: 2, build: 'depot', at: [40, 52], when: { gold: 100 } },
    { id: 3, research: 'weapons', when: { built: 'forge' } }, { id: 4, move: { select: {} }, to: [10, 10], when: { done: 1 } },
    { id: 5, attack: { select: { kinds: ['trooper'], near: [10, 10], r: 6, count: 3 } }, to: [90, 30], when: { at: '8:00' } },
    { id: 6, gather: { select: {} }, mine: 1 }, { id: 7, hold: { select: {} }, to: [5, 5], r: 3, when: { ready: { kind: 'trooper', n: 2 } } },
    { id: 8, defend: [42, 117], r: 14 }, { id: 9, rules: { retreat: 30, repairers: 2, focus: 'knight' } },
    { id: 10, attack: { units: [1] }, target: 2 }, { op: 'replace', id: 1, train: 'harvester', n: 3 }, { op: 'reorder', id: 2, pos: 0 },
    { op: 'cancel', id: 2 }, { op: 'pause' }, { op: 'resume' }, { op: 'drive', commander: 0 }, { op: 'drive', commander: 1 },
    { id: 11, train: 'Guard', n: 2 }, { id: 12, build: 'Cottage', at: [40, 52] }, { id: 13, research: 'Shield Wall' },
    { op: 'clear' }, { op: 'off' }, { op: 'on' },
  ];
  for (const l of lines) {
    c.plan = JSON.parse(g.planStatus());
    const r = A.adapt(JSON.stringify(l), c);
    assert.ok(r.wire, JSON.stringify(l) + ': ' + r.error);
    assert.notEqual(g.planEdit(r.wire), 'Malformed plan edit', JSON.stringify(l));
  }
  g.free();
});

test('reorder before an item later in the plan lands just before it (the sim takes the item out first)', { skip }, () => {
  const c = { ...ctx(), plan: { items: [{ id: 1 }, { id: 2 }, { id: 3 }] } };
  assert.deepEqual(wire({ op: 'reorder', id: 1, before: 3 }, c), [5, 1, 1]);
  assert.deepEqual(wire({ op: 'reorder', id: 3, before: 1 }, c), [5, 3, 0]);
  assert.deepEqual(wire({ op: 'reorder', id: 2, before: 2 }, c), [5, 2, 1]);
  assert.match(error({ op: 'reorder', id: 9, before: 1 }, c), /no item #9/);
  // through the sim: [1, 2, 3, 4], 1 before 4 gives [2, 3, 1, 4]; then 4 before 2 gives [4, 2, 3, 1]
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  g.planEdit(new Float64Array([0]));
  const live = () => ({ ...ctx(), plan: JSON.parse(g.planStatus()) });
  for (const id of [1, 2, 3, 4]) assert.equal(g.planEdit(A.adapt(JSON.stringify({ id, train: 'harvester' }), live()).wire), '');
  const order = () => JSON.parse(g.planStatus()).items.map(it => it.id);
  assert.equal(g.planEdit(A.adapt('{"op":"reorder","id":1,"before":4}', live()).wire), '');
  assert.deepEqual(order(), [2, 3, 1, 4]);
  assert.equal(g.planEdit(A.adapt('{"op":"reorder","id":4,"before":2}', live()).wire), '');
  assert.deepEqual(order(), [4, 2, 3, 1]);
  g.free();
});

test("a focus names the seat's own people's kind first, by its player name", { skip }, () => {
  const focus = (people, f) => wire({ id: 3, rules: { focus: f } }, { ...ctx(), vocab: A.vocabulary(data, people) })[5] - 1;
  assert.equal(focus('expedition', 'Medic'), U('halo'));
  assert.equal(focus('expedition', 'medic'), U('halo'));
  assert.equal(focus('kingdom', 'Healer'), U('medic'));
  assert.equal(focus('kingdom', 'medic'), U('medic'));
  assert.equal(focus('kingdom', 'Medic'), U('medic'));
  // the other people's kinds still resolve, by name or key
  assert.equal(focus('kingdom', 'Sellswords'), U('prism'));
  assert.equal(focus('expedition', 'knight'), U('knight'));
  assert.equal(focus('expedition', 'Healer'), U('medic'));
});

test('when.at stays within the wire\'s u32 tick', { skip }, () => {
  const at = (v) => A.adapt(JSON.stringify({ id: 3, train: 'trooper', when: { at: v } }), ctx());
  const last = Math.floor(A.TICK_MAX / 30 / 60);
  assert.deepEqual(Array.from(at(`${last}:00`).wire).slice(3, 5), [5, last * 60 * 30]);
  assert.match(at(`${last + 1}:00`).error, /when.at: at most/);
  assert.match(at('99999999:00').error, /when.at/);
  assert.match(at(2 ** 40).error, /when.at: at most/);
  assert.match(at(-5).error, /m:ss/);
});

const MINES = [{ id: 22, role: 'your main', tx: 114, ty: 34 }, { id: 84, role: 'your natural', tx: 104, ty: 56 },
  { id: 1, role: 'their main', tx: 8, ty: 82 }, { id: 2, role: 'their natural', tx: 20, ty: 80 }, { id: 3, tx: 60, ty: 60 }];
const withMines = () => ({ ...ctx(), mines: MINES });
const mid = (t) => (t + 1) * 32;

test('produce, wave, raze and build by a mine become bodies 10, 11, 12 and 9', { skip }, () => {
  const c = withMines();
  assert.deepEqual(wire({ id: 7, produce: { from: 'Barracks', mix: { Guard: 2, Archer: 1 }, supply: true, cap: 60, rally: [40, 60] } }, c).slice(4),
    [10, 1, B('barracks'), 2, U('trooper'), 2, U('lancer'), 1, 1, 60, 1, px(40), px(60)]);
  // defaults: every able building, supply on, no cap, no rally; a name alone weighs 1
  assert.deepEqual(wire({ id: 7, produce: { mix: 'Knight' } }, c).slice(4), [10, 0, 1, U('knight'), 1, 1, 0, 0]);
  assert.deepEqual(wire({ id: 7, produce: { from: [40, 41], mix: ['Guard', 'Archer'], supply: false } }, c).slice(4),
    [10, 2, 2, 40, 41, 2, U('trooper'), 1, U('lancer'), 1, 0, 0, 0]);
  assert.deepEqual(wire({ id: 7, produce: { from: 40, mix: { Guard: 1 }, rally: 'your natural' } }, c).slice(4),
    [10, 2, 1, 40, 1, U('trooper'), 1, 1, 0, 1, mid(104), mid(56)]);
  assert.deepEqual(wire({ id: 8, wave: { n: 16, to: 'their main', repeat: true } }, c).slice(4), [11, 0, 16, 1, mid(8), mid(82), 1]);
  assert.deepEqual(wire({ id: 8, wave: { n: 5, target: 99, pool: { select: { kinds: ['Knight'] } } } }, c).slice(4),
    [11, 1, 1, 1, U('knight'), 0, 0, 0, 0, 5, 0, 99, 0]);
  assert.deepEqual(wire({ id: 8, wave: { n: 5, to: [10, 10], pool: 'home' } }, c).slice(4), [11, 0, 5, 1, px(10), px(10), 0]);
  assert.deepEqual(wire({ id: 9, raze: { at: 'their natural', r: 12 } }, c).slice(4), [12, 0, mid(20), mid(80), 12]);
  assert.deepEqual(wire({ id: 9, raze: { at: [5, 5], group: 'g1' } }, c).slice(4), [12, 1, 0, 2, 7, 8, px(5), px(5), 12]);
  assert.deepEqual(wire({ id: 10, build: 'Castle', mine: 'your natural' }, c).slice(4), [9, B('core'), 84, 0]);
  assert.deepEqual(wire({ id: 10, build: 'Castle', mine: 3, builder: 9 }, c).slice(4), [9, B('core'), 3, 9]);
});

test('mine roles work wherever a point or a mine goes', { skip }, () => {
  const c = withMines();
  assert.deepEqual(wire({ id: 3, move: 'g1', to: 'Your Natural' }, c).slice(-2), [mid(104), mid(56)]);
  assert.deepEqual(wire({ id: 3, attack: 'g1', to: 'their main' }, c).slice(-3), [1, mid(8), mid(82)]);
  assert.deepEqual(wire({ id: 3, defend: 'your main', r: 10 }, c).slice(4), [7, mid(114), mid(34), 10]);
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 'your natural' }, c).slice(-1), [84]);
  assert.deepEqual(wire({ id: 3, move: { select: { near: 'your main', r: 6 } }, to: [1, 1] }, c).slice(7, 10), [mid(114), mid(34), 6]);
});

test('bad produce, wave, raze and mine lines are refused with a reason', { skip }, () => {
  const c = withMines();
  const cases = [
    [{ id: 3, produce: { mix: {} } }, /at least one unit/], [{ id: 3, produce: { mix: { Guard: 0 } } }, /weight above 0/],
    [{ id: 3, produce: { mix: { Guard: 1, trooper: 2 } } }, /a kind twice/], [{ id: 3, produce: { mix: { Guard: 256 } } }, /produce.mix.Guard/],
    [{ id: 3, produce: { mix: { Bot: 1 } } }, /not one of the Kingdom's/], [{ id: 3, produce: { mix: 'Guard', cap: 401 } }, /produce.cap/],
    [{ id: 3, produce: { mix: 'Guard', from: [] } }, /produce.from/], [{ id: 3, produce: { mix: 'Guard', supply: 'yes' } }, /true or false/],
    [{ id: 3, produce: { units: 'Guard' } }, /unknown key "units"/], [{ id: 3, produce: 'Guard' }, /produce: \{/],
    [{ id: 3, wave: { to: [1, 1] } }, /needs "n"/], [{ id: 3, wave: { n: 201, to: [1, 1] } }, /wave.n/],
    [{ id: 3, wave: { n: 5 } }, /either "to"/], [{ id: 3, wave: { n: 5, to: [1, 1], target: 3 } }, /either "to"/],
    [{ id: 3, wave: { n: 5, to: [1, 1], pool: 'g1' } }, /"home" or \{"select"/], [{ id: 3, wave: { n: 5, to: 'the middle' } }, /no mine "the middle"/],
    [{ id: 3, raze: { r: 4 } }, /needs "at"/], [{ id: 3, raze: { at: [1, 1], r: 200 } }, /raze.r/],
    [{ id: 3, build: 'Castle', mine: 'your third' }, /no mine "your third"/], [{ id: 3, build: 'Castle', at: [1, 1], mine: 3 }, /not both/],
    [{ id: 3, build: 'Castle', at: 'your natural' }, /use "mine"/], [{ id: 3, build: 'Castle' }, /or "mine"/],
  ];
  for (const [line, re] of cases) assert.match(error(line, c), re, JSON.stringify(line));
  // without the header's mines, a role cannot be found
  assert.match(error({ id: 3, move: 'g1', to: 'their main' }), /no mine roles known/);
});

test('the sim takes the new bodies the adapter makes', { skip }, () => {
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  g.planEdit(new Float64Array([0]));
  const h = JSON.parse(g.commanderHeader());
  const c = { vocab: A.vocabulary(data, 'kingdom'), mines: h.mines, groups: {} };
  const lines = [
    { id: 1, produce: { from: 'Barracks', mix: { Guard: 2, Archer: 1 }, cap: 60, rally: 'your main' } },
    { id: 2, wave: { n: 16, to: 'their main', repeat: true } }, { id: 3, raze: { at: 'their natural', r: 12 } },
    { id: 4, build: 'Castle', mine: 'your natural' }, { id: 5, wave: { n: 4, to: [10, 10], pool: { select: { kinds: ['Guard'] } } } },
  ];
  for (const l of lines) {
    const r = A.adapt(JSON.stringify(l), c);
    assert.ok(r.wire, JSON.stringify(l) + ': ' + r.error);
    assert.equal(g.planEdit(r.wire), '', JSON.stringify(l));
  }
  assert.deepEqual(JSON.parse(g.planStatus()).items.map(it => it.kind), ['produce', 'wave', 'raze', 'build', 'wave']);
  g.free();
});

test('train.from takes a building kind (the nearest finished one), a say may carry an id, and an unseen mine is fine', { skip }, () => {
  const c = { ...withMines(), home: { tx: 100, ty: 100 }, buildings: [
    { id: 40, name: 'Barracks', tx: 10, ty: 10, done: true }, { id: 41, name: 'Barracks', tx: 98, ty: 99, done: true },
    { id: 42, name: 'Barracks', tx: 100, ty: 100, done: false }, { id: 43, name: 'Castle', tx: 100, ty: 96, done: true }] };
  assert.equal(wire({ id: 3, train: 'Guard', from: 'Barracks' }, c).at(-1), 41);
  assert.equal(wire({ id: 3, train: 'Guard', from: 40 }, c).at(-1), 40);
  assert.match(error({ id: 3, train: 'Knight', from: 'Stables' }, c), /no finished Stables of yours yet/);
  assert.match(error({ id: 3, train: 'Guard', from: 'Portal' }, c), /not one of the Kingdom's/);
  assert.deepEqual(A.adapt('{"id":7,"say":"On it."}', c), { say: 'On it.' });
  // mines: roles and ids alike; one never seen (no gold on the header) is refused with the cause
  const seen = { ...c, mines: [{ id: 22, role: 'your main', tx: 1, ty: 1, gold: 9000 }, { id: 84, role: 'your natural', tx: 9, ty: 9, gold: null }] };
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 22 }, seen).slice(-1), [22]);
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 'your main' }, seen).slice(-1), [22]);
  // a mine not seen yet goes through: the sim waits for it and scouts it (batch 4)
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 'your natural' }, seen).slice(-1), [84]);
  assert.deepEqual(wire({ id: 3, gather: { select: {} }, mine: 84 }, seen).slice(-1), [84]);
  assert.match(error({ id: 3, gather: { select: {} }, mine: 'their third' }, seen), /no mine "their third"/);
  assert.match(error({ id: 3, gather: { select: {} }, mine: 99 }, seen), /no mine #99 on the header's list/);
  assert.deepEqual(wire({ id: 3, build: 'Castle', mine: 84 }, seen).slice(4), [9, B('core'), 84, 0]);
});

test('batch 3: defend min, scout, wave vs and stay, background spend items', { skip }, () => {
  const c = withMines();
  assert.deepEqual(wire({ id: 3, defend: [42, 117], r: 14 }, c).slice(4), [7, px(42), px(117), 14]);
  assert.deepEqual(wire({ id: 3, defend: 'your main', r: 14, min: 6 }, c).slice(4), [13, mid(114), mid(34), 14, 6]);
  assert.deepEqual(wire({ id: 3, scout: { places: 'unexplored' } }, c).slice(4), [14, 0, 0]);
  assert.deepEqual(wire({ id: 3, scout: 'unexplored' }, c).slice(4), [14, 0, 0]);
  assert.deepEqual(wire({ id: 3, scout: {} }, c).slice(4), [14, 0, 0]);
  assert.deepEqual(wire({ id: 3, scout: { group: 'g1', places: [[10, 20], 'their natural'] } }, c).slice(4),
    [14, 1, 0, 2, 7, 8, 1, 2, px(10), px(20), mid(20), mid(80)]);
  assert.deepEqual(wire({ id: 3, wave: { n: 20, to: 'their main', repeat: true } }, c).slice(4), [11, 0, 20, 1, mid(8), mid(82), 1]);
  assert.deepEqual(wire({ id: 3, wave: { n: 20, to: 'their main', repeat: true, vs: 1.5 } }, c).slice(4),
    [15, 0, 20, 1, mid(8), mid(82), 1, 150, 0]);
  assert.deepEqual(wire({ id: 3, wave: { n: 12, target: 9, stay: true } }, c).slice(4), [15, 0, 12, 0, 9, 0, 0, 1]);
  assert.deepEqual(wire({ id: 3, research: 'Weapons', background: true }, c).slice(2, 5), [3, 6, 0]);
  assert.deepEqual(wire({ id: 3, train: 'Guard', n: 2, background: true, when: { gold: 300 } }, c).slice(2, 6), [3, 6, 1, 300]);
  assert.deepEqual(wire({ id: 3, build: 'Castle', mine: 84, background: false }, c).slice(2, 5), [3, 0, 9]);
  for (const [line, re] of [
    [{ id: 3, defend: [1, 1], min: 0 }, /defend.min/], [{ id: 3, defend: [1, 1], min: 51 }, /defend.min/],
    [{ id: 3, scout: { places: [] } }, /scout.places/], [{ id: 3, scout: { where: 'x' } }, /unknown key "where"/],
    [{ id: 3, wave: { n: 5, to: [1, 1], vs: 11 } }, /wave.vs/], [{ id: 3, wave: { n: 5, to: [1, 1], stay: 'yes' } }, /true or false/],
    [{ id: 3, produce: { mix: 'Guard' }, background: true }, /background: only on build, train, research/],
    [{ id: 3, wave: { n: 5, to: [1, 1] }, background: true }, /background: only/],
  ]) assert.match(error(line, c), re, JSON.stringify(line));
});

test('the sim takes batch 3 forms the adapter makes', { skip }, () => {
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  g.planEdit(new Float64Array([0]));
  const h = JSON.parse(g.commanderHeader());
  const c = { vocab: A.vocabulary(data, 'kingdom'), mines: h.mines, groups: {} };
  const lines = [
    { id: 1, defend: 'your main', r: 14, min: 6 }, { id: 2, scout: { places: 'unexplored' } },
    { id: 3, scout: { places: ['their natural', [60, 60]] } }, { id: 4, wave: { n: 20, to: 'their main', repeat: true, vs: 1.5, stay: true } },
    { id: 5, research: 'Weapons', background: true }, { id: 6, train: 'Villager', n: 2, background: true, when: { gold: 100 } },
  ];
  for (const l of lines) {
    const r = A.adapt(JSON.stringify(l), c);
    assert.ok(r.wire, JSON.stringify(l) + ': ' + r.error);
    assert.equal(g.planEdit(r.wire), '', JSON.stringify(l));
  }
  assert.deepEqual(JSON.parse(g.planStatus()).items.map(it => it.kind), ['defend', 'scout', 'scout', 'wave', 'research', 'train']);
  g.free();
});

test('batch 4: produce with a share is body 16, and a point may be a mine id', { skip }, () => {
  const c = withMines();
  assert.deepEqual(wire({ id: 7, produce: { from: 'Barracks', mix: { Guard: 1 }, share: 60 } }, c).slice(4),
    [16, 1, B('barracks'), 1, U('trooper'), 1, 1, 0, 0, 60]);
  assert.deepEqual(wire({ id: 7, produce: { mix: { Guard: 1 } } }, c).slice(4, 5), [10]);
  assert.match(error({ id: 7, produce: { mix: 'Guard', share: 0 } }, c), /produce.share/);
  assert.match(error({ id: 7, produce: { mix: 'Guard', share: 101 } }, c), /produce.share/);
  assert.deepEqual(wire({ id: 3, defend: 84, r: 10 }, c).slice(4), [7, mid(104), mid(56), 10]);
  assert.deepEqual(wire({ id: 3, defend: 'your natural', r: 10 }, c).slice(4), [7, mid(104), mid(56), 10]);
  assert.match(error({ id: 3, defend: 99, r: 10 }, c), /no mine #99/);
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  g.planEdit(new Float64Array([0]));
  const h = JSON.parse(g.commanderHeader());
  const ctx2 = { vocab: A.vocabulary(data, 'kingdom'), mines: h.mines };
  for (const l of [{ id: 1, produce: { mix: { Guard: 2, Archer: 1 }, share: 70 } }, { id: 2, produce: { mix: { Archer: 1 }, share: 30 } },
    { id: 3, defend: h.mines[0].id, r: 12 }]) assert.equal(g.planEdit(A.adapt(JSON.stringify(l), ctx2).wire), '', JSON.stringify(l));
  g.free();
});

test('the sim takes a gather to a mine not seen yet and waits for it', { skip }, () => {
  const g = sim.Game.withSeats(1, 0, 0, 0, [0, 1], [], [0, 1], 0, 128);
  g.planEdit(new Float64Array([0]));
  const h = JSON.parse(g.commanderHeader());
  const unseen = h.mines.find(m => m.gold === null);
  assert.ok(unseen, 'a mine not seen yet');
  const r = A.adapt(JSON.stringify({ id: 1, gather: { select: {} }, mine: unseen.id }), { vocab: A.vocabulary(data, 'kingdom'), mines: h.mines });
  assert.ok(r.wire, r.error);
  assert.equal(g.planEdit(r.wire), '');
  for (let i = 0; i < 30; i++) g.step();
  const it = JSON.parse(g.planStatus()).items[0];
  assert.equal(it.state, 'waiting');
  assert.match(it.reason, /not seen yet/);
  g.free();
});
