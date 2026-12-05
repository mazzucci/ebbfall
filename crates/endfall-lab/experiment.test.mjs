// End-to-end through the existing npm launcher. Keep the price sheets outside
// the staged workspace: paths belong to the caller of the lab.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const run = (...args) => execFileSync('npm', ['run', '--silent', 'lab', '--', ...args], {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
});
const sheet = name => join('crates/endfall-lab/prices', name + '.json');

test('empty staged sheet reproduces the ordinary report byte for byte; a treatment records exact prices', t => {
  const out = join(root, 'target/lab');
  mkdirSync(out, { recursive: true });
  const dir = mkdtempSync(join(out, 'price-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'result.json');
  const args = ['report', '--sizes', '96', '--levels', 'Medium', '--no-cross', '--no-mirrors',
    '--seeds', '1', '--cap', '1', '--threads', '1', '--out', file];
  run(...args);
  const plain = readFileSync(file);
  rmSync(file);
  run(...args, '--prices', sheet('current'));
  assert.deepEqual(readFileSync(file), plain);
  const manifest = { caps: { grid_max: 130 }, units: { umbra: { cost: 450, supply: 4 } },
    bldgs: { eclipse: { time_x: 1.3 } }, upgrades: { weapons: { cost: [100, 150, 200] }, trade: { time: [20, 30] } } };
  const custom = join(dir, 'test prices.json');
  writeFileSync(custom, JSON.stringify(manifest));
  run(...args, '--prices', custom);
  const { prices } = JSON.parse(readFileSync(file));
  assert.equal(prices.revision, execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim());
  assert.deepEqual(prices.manifest, manifest);
  assert.deepEqual(prices.resolved, {
    caps: { grid_max: { old: 150, new: 130 } },
    units: { umbra: { cost: { old: 525, new: 450 }, supply: { old: 5, new: 4 } } },
    bldgs: { eclipse: { time: { old: 60, new: 78 } } },
    upgrades: { weapons: { cost: { old: [100, 175, 250], new: [100, 150, 200] } },
      trade: { time: { old: [60, 75], new: [20, 30] } } },
  });
});

test('cap-k200 lets a Kingdom AI use more than 120 population in a long game', () => {
  const trace = run('trace', '--races', 'Kingdom,Kingdom,Kingdom,Kingdom', '--teams', '0,1,0,1',
    '--levels', 'Hard3', '--map', 'DeepFields', '--size', '128', '--seed', '3', '--cap', '45',
    '--every', '30', '--prices', sheet('cap-k200'));
  // A trace reports used/available. Count population already in use by a Kingdom seat.
  const peak = Math.max(...Array.from(trace.matchAll(/\bsup\s+(\d+)\//g), m => Number(m[1])));
  assert.ok(peak > 120 && peak <= 200, `Kingdom peak population was ${peak}`);
  console.log(`cap-k200, seed 3: Kingdom peak sampled population ${peak}`);
});

test('the Medium Portal opening completes its Portal and queues an Android on paired seeds', () => {
  for (const name of ['current', 'portal-250']) {
    const result = run('portal-check', '--prices', sheet(name));
    console.log(name + '\n' + result.trim());
    assert.equal(result.trim().split('\n').length, 3);
    for (const seed of [1, 2, 3]) {
      assert.match(result, new RegExp(`seed ${seed}: Portal finished at \\d+ s, Android queued at \\d+ s`));
    }
  }
});

test('map sheets shorten the adjacent rush, validate the final terrain and skip infeasible seeds', t => {
  const out = join(root, 'target/lab');
  mkdirSync(out, { recursive: true });
  const dir = mkdtempSync(join(out, 'map-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'map sheet.json');
  const file = join(dir, 'report.json');
  const args = ['report', '--sizes', '128', '--levels', 'Medium', '--no-cross', '--no-mirrors',
    '--threads', '1', '--seeds', '1', '--cap', '1', '--out', file];
  run(...args);
  const plain = readFileSync(file);
  rmSync(file);
  run(...args, '--map-sheet', sheet('current'));
  assert.deepEqual(readFileSync(file), plain, 'an empty map sheet reproduces the unpatched batch byte for byte');

  function report(manifest, ...flags) {
    writeFileSync(input, JSON.stringify(manifest));
    rmSync(file, { force: true });
    run(...args, '--cap', '0', '--map-sheet', input, ...flags);
    const report = JSON.parse(readFileSync(file));
    assert.deepEqual(report.map_sheet.manifest, manifest);
    return report;
  }
  const path = starts => {
    const { realized, skipped } = report({ duel_starts: starts }).map_sheet;
    assert.deepEqual(skipped, []);
    assert.equal(realized.length, 1);
    const tiles = realized[0].values.hq_path_tiles;
    console.log(`Standard 128 seed 1, ${starts}: ${tiles} tiles HQ-to-HQ`);
    return tiles;
  };
  assert.ok(path('adjacent') < path('across'));

  // On a four-start map, rotating one ring step puts seat 0 on the old seat 1 start.
  writeFileSync(input, JSON.stringify({ duel_starts: 'adjacent', center_field: 'off' }));
  const summary = (...flags) => JSON.parse(run('summary', '--size', '96', '--seed', '1',
    '--map', 'EtherStorm', '--cap', '0', '--map-sheet', input, ...flags)).map_sheet;
  const origin = summary().realized[0].values;
  assert.equal(origin.center_field, false);
  assert.deepEqual(summary('--side', '5').realized[0].values.seat_starts[0], origin.seat_starts[1]);
  assert.match(summary('--races', 'Kingdom,Kingdom,Kingdom').skipped[0].reason, /two seats/);

  const manifest = { natural_distance: [26, 32], natural_pocket: true, gold_per_mine: 6000,
    center_field: 'on', rock_threshold: 0.7, chokes: 1 };
  const combined = report(manifest, '--maps', 'EtherStorm', '--prices', sheet('portal-250'));
  assert.equal(combined.prices.resolved.bldgs.eclipse.cost.new, 250);
  assert.deepEqual(combined.map_sheet.skipped, []);
  assert.deepEqual(combined.map_sheet.realized.map(row => row.map), ['Standard', 'EtherStorm']);
  for (const { values } of combined.map_sheet.realized) {
    assert.equal(values.natural_distance.length, 8);
    assert.ok(values.natural_distance.every(d => d >= 26 && d <= 32));
    assert.equal(values.pocket_exits, 1);
    assert.equal(values.chokes_total, 8);
    assert.equal(values.chokes, 1);
    assert.equal(values.center_field, true);
    assert.equal(values.rock_threshold, 0.7);
    assert.ok(values.gold.length > 8 && values.gold.every(g => g === 6000));
  }

  const impossible = report({ natural_distance: [500, 500] }, '--seeds', '2');
  assert.deepEqual(impossible.map_sheet.realized, []);
  assert.deepEqual(impossible.map_sheet.skipped.map(x => x.seed), [1, 2]);
  assert.ok(impossible.map_sheet.skipped.every(x => x.reason.includes('natural')));
  assert.ok(impossible.cells.every(c => c.records.length === 0 && c.timeouts === 0));
});
