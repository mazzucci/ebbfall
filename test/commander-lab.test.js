// The commander lab (claude/commander-lab/): a new game and a few mock turns on a fixed seed give the same output twice,
// and the step path (the game rebuilt from its file each turn, state hashes checked) gives the same output as the auto
// path (the game kept live). Game directories go under target/commander-lab/ (on disk, git-ignored). Skipped without
// the WASM build, like the engine tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';

const pkg = new URL('../src/engine/pkg/', import.meta.url);
const built = existsSync(new URL('endfall_sim_bg.wasm', pkg));
if (!built && process.env.ENDFALL_REQUIRE_WASM) throw new Error('src/engine/pkg/ is missing: run npm run build:wasm');
const skip = !built && 'WASM not built';

const root = new URL('../target/commander-lab/', import.meta.url).pathname;
const TURNS = 5;
// (the first turn names the game's directory)
const outputs = (dir) => readFileSync(dir + '/turns.jsonl', 'utf8').trim().split('\n')
  .map(l => JSON.parse(l).output.replaceAll(dir, '<dir>'));

test('mock turns are deterministic, and a rebuilt game tells what the live one did', { skip }, async () => {
  const lab = await import('../claude/commander-lab/lab.mjs');
  const { mockTurn } = await import('../claude/commander-lab/mock.mjs');
  const { readFile } = await import('../claude/commander-lab/game.mjs');
  const dirs = [1, 2, 3].map(i => `${root}test-${process.pid}-${i}`);
  try {
    const opts = { seed: 11, people: 'kingdom', vs: 'easy', size: 128 };
    lab.auto(dirs[0], { ...opts, turns: TURNS, out: () => {} });
    lab.auto(dirs[1], { ...opts, turns: TURNS, out: () => {} });
    // the step path: rebuilt from the file every turn
    let r = lab.create(dirs[2], opts);
    r.live.lab.free();
    for (let t = 1; t < TURNS; t++) {
      const file = readFile(dirs[2] + '/game.json');
      const { lab: g, told } = (await import('../claude/commander-lab/game.mjs')).LabGame.rebuild(file);
      const lines = mockTurn({ turn: t, ...told, people: 'kingdom', size: file.settings.size });
      g.free();
      r = lab.step(dirs[2], lines.join('\n'));
      r.live.lab.free();
    }
    const [a, b, c] = dirs.map(outputs);
    assert.equal(a.length, TURNS);
    assert.deepEqual(a, b);
    assert.deepEqual(c, a);
    assert.match(a[1], /patches: said: Opening.* \| #100 ok/);
    assert.deepEqual(readFile(dirs[0] + '/game.json').turns, readFile(dirs[2] + '/game.json').turns);
    // the order-to-action timing too: the rebuilt game times its turns as the live one did
    const timing = (dir) => readFileSync(dir + '/turns.jsonl', 'utf8').trim().split('\n').flatMap(l => JSON.parse(l).timing ?? []);
    assert.ok(timing(dirs[0]).length > 0, 'some turn was timed');
    assert.deepEqual(timing(dirs[2]), timing(dirs[0]));
    // and every announced action with its item's type
    const actions = (dir) => readFileSync(dir + '/turns.jsonl', 'utf8').trim().split('\n').flatMap(l => JSON.parse(l).actions ?? []);
    assert.ok(actions(dirs[0]).length > 0, 'some action was announced');
    assert.deepEqual(actions(dirs[2]), actions(dirs[0]));
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
});

test('a rebuild that diverges into an early end throws, never spins', { skip }, async () => {
  const lab = await import('../claude/commander-lab/lab.mjs');
  const { LabGame, readFile } = await import('../claude/commander-lab/game.mjs');
  const dir = `${root}test-${process.pid}-end`;
  try {
    const r = lab.auto(dir, { seed: 5, people: 'kingdom', vs: 'easy', size: 128, out: () => {} });
    assert.ok(r.done, 'the mock game ends');
    // a turn logged past the game's end, as a diverged log would have
    const file = readFile(dir + '/game.json');
    file.turns.push({ tick: r.done.tick + 600, edits: [] });
    assert.throws(() => LabGame.rebuild(file), /Rebuild diverged before turn \d+: the game ended/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Hand-made turns: row i is turn i + 1; row i + 1's patches answer it, applied at row i's tick.
const turn = (tick, lines = [], patches = [], actions = []) => ({ turn: 0, tick, actions, patches: patches.map(p => ({ ...p })),
  output: ['== turn', 'you: Kingdom, gold 50', ...(lines.length ? ['stream:', ...lines.map(l => '  ' + l)] : []), 'plan: empty'].join('\n') });
const ok = (line) => ({ line: JSON.stringify(line), label: '#' + (line.id ?? '') });

test('play measures on hand-made turns: edits, items, actions, wakes, attack responses, quiet runs, samples', { skip }, async () => {
  const { measures, sampleTurns, lossesOf, attackedPlaces } = await import('../claude/commander-lab/measures.mjs');
  const rows = [
    turn(0, [], [], [[100, 'train'], [200, 'produce']]),
    turn(1800, ['0:50 ! done: Barracks 1,1 at your main base'], [ok({ id: 1, train: 'Villager' }), ok({ id: 2, produce: { mix: 'Guard' } }),
      { line: '{"say":"hi"}', say: 'hi' }], [[1900, 'produce'], [2000, 'produce'], [2100, 'wave'], [2200, 'build-by-mine']]),
    turn(2400, ['1:15 !! attacked: your main base by 3 Drones [enemy ids 5,6,7]'],
      [ok({ id: 3, build: 'Castle', mine: 'your natural' }), { line: '{"id":4,"train":"Bot"}', error: 'not yours' }]),
    turn(3000, ['1:38 !! lost: 2 Guards at your main base; attacked: your main base by 1 Drone; your expansion by 2 Drones [enemy ids 5]'],
      [{ line: '{"op":"cancel","id":9}', refused: 'No item #9' }], [[3000, 'defend']]),
    turn(3600, ['2:00 !! lost: 6 Guards at the enemy\'s main base'], []),
    turn(4200, [], [ok({ op: 'replace', id: 2, produce: { mix: 'Archer' } }), ok({ id: 5, wave: { n: 10, to: [1, 1] } })]),
    turn(4800, [], [ok({ op: 'pause' })]),
  ];
  const m = measures(rows, 5400);
  assert.equal(m.patchKinds.insert, 4);
  assert.equal(m.patchKinds.replace, 1);
  assert.equal(m.patchKinds.pause, 1);
  assert.equal(m.patchKinds.cancel, 0, 'a refused cancel changes nothing');
  assert.deepEqual([m.itemTypes.train, m.itemTypes.produce, m.itemTypes['build-by-mine'], m.itemTypes.wave], [1, 2, 1, 1]);
  assert.deepEqual(m.actions, { total: 7, standing: 5, oneOff: 2, standingShare: 0.71, perMinute: 2.3, peakMinute: 5 });
  // wakes at rows 2, 3, 4: answered by rows 3 (refused only), 4 (none), 5 (two changes)
  assert.deepEqual(m.wakes, { total: 3, changed: 1, share: 0.33 });
  // your main base attacked at 1:15 (75 s): the first change after it is row 5's, applied at row 4's tick (120 s)
  assert.deepEqual(m.attacks, [{ place: 'your main base', at: 75, response: 45 }, { place: 'your expansion', at: 98, response: 22 }]);
  assert.equal(m.attackResponse, 33.5);
  assert.equal(m.longestQuiet, 2);
  assert.equal(m.changesPerMinute, 2, "6 accepted changes over 3 minutes");
  assert.deepEqual(attackedPlaces('lost: 1 Guard at x; attacked: your main base by 1 Drone 2 Bots; your expansion by 1 Drone [enemy ids 1,2]'),
    ['your main base', 'your expansion']);
  assert.deepEqual(lossesOf('lost: 4 Archers at the enemy\'s main base, 1 Villager 2 Guards at your expansion; killed: 3 Drones at x'),
    [{ n: 4, place: "the enemy's main base" }, { n: 3, place: 'your expansion' }]);
  // samples: the first turn, the turn after the first attack, after the first lost fight (outside our bases), mid, last
  assert.deepEqual(sampleTurns(rows).map(x => [x.i, x.why]), [[0, 'the first turn'], [2, 'after the first enemy attack'],
    [3, 'mid-game'], [4, 'after the first lost fight'], [6, 'the last turn']]);
  assert.equal(sampleTurns(rows, 2).length, 2);
});

test('a mock game reports its play measures and samples', { skip }, async () => {
  const lab = await import('../claude/commander-lab/lab.mjs');
  const { summarize, samples } = await import('../claude/commander-lab/report.mjs');
  const dir = `${root}test-${process.pid}-measures`;
  try {
    lab.auto(dir, { seed: 11, people: 'kingdom', vs: 'easy', size: 128, turns: 8, out: () => {} });
    const g = summarize(dir), p = g.play;
    assert.equal(Object.values(p.patchKinds).reduce((a, b) => a + b, 0), g.accepted);
    assert.ok(p.itemTypes.produce >= 1 && p.itemTypes.wave >= 1 && p.itemTypes.build >= 1, JSON.stringify(p.itemTypes));
    assert.ok(p.actions.total > 0);
    assert.equal(p.actions.standing + p.actions.oneOff, p.actions.total);
    assert.ok(p.actions.peakMinute <= p.actions.total && p.actions.peakMinute > 0);
    assert.ok(p.wakes.changed <= p.wakes.total);
    const text = samples([dir]);
    assert.match(text, /--- turn 1 at 0:00: the first turn/);
    assert.match(text, /\{"id":104,"produce":.*-> ok/);
    assert.match(text, /the last turn/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('turn 1 names the opponent at the level and people the game was set up with', { skip }, async () => {
  const lab = await import('../claude/commander-lab/lab.mjs');
  const { OPPONENTS } = await import('../claude/commander-lab/opponents.mjs');
  for (const vs of ['easy', 'medium', 'hard']) for (const people of ['Kingdom', 'Expedition']) assert.ok(OPPONENTS[vs][people], vs + people);
  const dir = `${root}test-${process.pid}-opponent`;
  try {
    const r = lab.create(dir, { seed: 21, map: 8, vs: 'hard', people: 'expedition', size: 128 });
    r.live.lab.free();
    assert.match(r.output, /^opponent: Hard Kingdom: /m);
    assert.doesNotMatch(r.output, /Easy/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('the enemy army line: age, the largest seen, their production; none seen yet; no army seen there', async () => {
  const { enemyArmyLine } = await import('../claude/commander-lab/render.mjs');
  assert.equal(enemyArmyLine({ count: 22, value: 1650, units: { Guard: 14, Archer: 8 }, at: "the enemy's natural", seen: '9:20', age: 40,
    peak: { count: 20, value: 1000, seen: '6:12', age: 228 }, production: { Barracks: 2, Stables: 1 } }),
    "enemy army seen 0:40 ago: 22 (14 Guards 8 Archers) at the enemy's natural, value 1650 | largest seen ~1000 (20) at 6:12 | their production: 2 Barracks, 1 Stables");
  assert.equal(enemyArmyLine({ count: 0, value: 0, units: {}, at: "the enemy's main base", seen: '3:00', age: 0, peak: null, production: { Barracks: 1 } }),
    "enemy army no army seen there (the enemy's main base, seen now) | their production: 1 Barracks");
  assert.equal(enemyArmyLine({ count: 0, value: 0, units: {}, at: null, seen: null, age: null, peak: null, production: {} }), 'enemy army none seen yet');
});
