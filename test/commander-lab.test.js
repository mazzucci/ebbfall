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
