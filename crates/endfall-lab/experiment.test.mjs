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
  const manifest = { units: { umbra: { cost: 450, supply: 4 } }, bldgs: { eclipse: { time_x: 1.3 } },
    upgrades: { weapons: { cost: [100, 150, 200] }, trade: { time: [20, 30] } } };
  const custom = join(dir, 'test prices.json');
  writeFileSync(custom, JSON.stringify(manifest));
  run(...args, '--prices', custom);
  const { prices } = JSON.parse(readFileSync(file));
  assert.equal(prices.revision, execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim());
  assert.deepEqual(prices.manifest, manifest);
  assert.deepEqual(prices.resolved, {
    units: { umbra: { cost: { old: 525, new: 450 }, supply: { old: 5, new: 4 } } },
    bldgs: { eclipse: { time: { old: 60, new: 78 } } },
    upgrades: { weapons: { cost: { old: [100, 175, 250], new: [100, 150, 200] } },
      trade: { time: { old: [60, 75], new: [20, 30] } } },
  });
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
