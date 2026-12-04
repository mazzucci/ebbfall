// Shared staging for native lab and bot WASM experiments. Extract build inputs from one pinned tree.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveMapSheet } from './map-sheet.mjs';
import { expectedData, priceLookup, resolveSheet } from './price-sheet.mjs';

const lab = dirname(fileURLToPath(import.meta.url));
const root = resolve(lab, '../..');
const sha = input => createHash('sha256').update(input).digest('hex');
const read = path => readFileSync(path, 'utf8');
const capture = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] };
const git = (...args) => execFileSync('git', args, { cwd: root, ...capture }).trim();
const executable = process.platform === 'win32' ? 'endfall-lab.exe' : 'endfall-lab';

// Compile into ready, then publish the whole artifact atomically on a cache miss.
function staged(ctx, directory, resolved, compile, { maps = false, wasm = false } = {}) {
  if (existsSync(directory)) return;
  // Separate source and Cargo target per builder. Publish a complete directory
  // in one rename, including when two invocations miss the same cache entry.
  const stage = mkdtempSync(join(ctx.cache, 'build-'));
  try {
    const archive = join(stage, 'workspace.tar');
    execFileSync('git', ['archive', '-o', archive, ctx.revision, 'Cargo.toml', 'Cargo.lock',
      'rust-toolchain.toml', 'crates/endfall-sim', 'crates/endfall-lab',
      ...(wasm ? ['package.json', 'scripts/build-wasm.mjs'] : [])], { cwd: root, stdio: 'inherit' });
    execFileSync('tar', ['-xf', archive, '-C', stage], { stdio: 'inherit' });
    // Apply only to the extracted files. The real worktree surrounds target/.
    const apply = file => execFileSync('git', ['apply', '--no-index', join(lab, file)], {
      cwd: stage, stdio: 'inherit', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(stage) },
    });
    apply('prices/staged.patch');
    writeFileSync(join(stage, 'crates/endfall-sim/src/data/lab_prices.rs'), priceLookup(resolved));
    if (maps) {
      apply('maps/staged.patch');
      copyFileSync(join(lab, 'maps/terrain.rs'), join(stage, 'crates/endfall-sim/src/lab_terrain.rs'));
    }
    const ready = join(stage, 'ready');
    mkdirSync(ready);
    compile(stage, ready);
    try {
      renameSync(ready, directory);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code) || !existsSync(directory)) throw error;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function build(ctx, manifest, resolved, expected, maps = false) {
  const hash = sha(JSON.stringify(maps ? [manifest, 'maps'] : manifest));
  const directory = join(ctx.cache, hash);
  staged(ctx, directory, resolved, (stage, ready) => {
    const active = Object.keys(manifest).length > 0;
    const out = join(root, 'target/lab');
    const target = join(stage, 'target');
    const cargoEnv = {
      ...process.env,
      EBBFALL_PRICE_COMMIT: ctx.short,
      EBBFALL_PRICE_OUTPUT: active ? join(out, 'prices', hash) : out,
    };
    if (active) cargoEnv.EBBFALL_PRICE_METADATA = JSON.stringify({ revision: ctx.revision, manifest, resolved });
    else delete cargoEnv.EBBFALL_PRICE_METADATA;
    if (maps) cargoEnv.EBBFALL_LAB_MAP_BUILD = '1';
    else delete cargoEnv.EBBFALL_LAB_MAP_BUILD;
    // Use the pinned toolchain's native host even with a cross-target Cargo configuration.
    const host = execFileSync('rustc', ['--print', 'host-tuple'], { cwd: stage, ...capture }).trim();
    execFileSync('cargo', ['build', '--locked', '--release', '-p', 'endfall-lab', '--bin', 'endfall-lab',
      '--target', host, '--target-dir', target], { cwd: stage, stdio: 'inherit', env: cargoEnv });

    const built = join(ready, executable);
    copyFileSync(join(target, host, 'release', executable), built);
    if (expected) deepStrictEqual(catalog(built), expected);
  }, { maps });
  return join(directory, executable);
}

function catalog(binary) {
  return JSON.parse(execFileSync(binary, ['--lab-price-data'], capture));
}

function takeSheet(args, flag) {
  const at = args.indexOf(flag);
  if (at < 0) return {};
  if (at !== args.lastIndexOf(flag) || !args[at + 1] || args[at + 1].startsWith('--')) {
    throw new Error('expected one ' + flag + ' FILE');
  }
  const [, path] = args.splice(at, 2);
  return JSON.parse(read(path));
}

function context() {
  const revision = git('rev-parse', 'HEAD');
  const short = git('rev-parse', '--short', revision);
  const inputs = ['experiment.mjs', 'price-sheet.mjs', 'prices/staged.patch',
    'map-sheet.mjs', 'maps/staged.patch', 'maps/terrain.rs']
    .map(file => sha(readFileSync(join(lab, file)))).join('');
  const generator = sha(inputs + process.platform + process.arch);
  const cache = join(root, 'target/lab/builds', revision, generator);
  mkdirSync(cache, { recursive: true });
  return { revision, short, generator, cache };
}

function prepareSheet(ctx, sheet) {
  const data = Object.keys(sheet ?? {}).length ? catalog(build(ctx, {}, {}, null)) : {};
  const { manifest, resolved } = resolveSheet(sheet, data);
  const expected = Object.keys(manifest).length ? expectedData(data, resolved) : null;
  return { manifest, resolved, expected };
}

// A replay locates the cached package from its recorded inputs, independent of the sheet file or current HEAD.
export function wasmPricePackage({ revision, generator, manifest }) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) || !/^[a-f0-9]{64}$/.test(generator)) {
    throw Error('Invalid price build identifier');
  }
  return join(root, 'target/lab/builds', revision, generator, 'wasm-' + sha(JSON.stringify(manifest)));
}

export function prepareWasmPrices(file) {
  const sheet = JSON.parse(read(file));
  const ctx = context();
  const { manifest, resolved, expected } = prepareSheet(ctx, sheet);
  const prices = { name: basename(file), revision: ctx.revision, generator: ctx.generator, manifest, resolved };
  staged(ctx, wasmPricePackage(prices), resolved, (stage, ready) => {
    // The pinned shipping script writes only inside the extracted tree. Reuse installed bindgen tools if present.
    const tools = join(root, '.tools');
    if (existsSync(tools)) cpSync(tools, join(stage, '.tools'), { recursive: true, dereference: true });
    execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: stage, stdio: ['ignore', 2, 2] });
    const pkg = join(stage, 'src/engine/pkg');
    if (expected) {
      const { schema, ...compiled } = createRequire(import.meta.url)(join(pkg, 'data.js')).default;
      deepStrictEqual(compiled, expected);
    }
    renameSync(pkg, ready);
  }, { wasm: true });
  return prices;
}

function run(args) {
  const sheet = takeSheet(args, '--prices');
  const maps = resolveMapSheet(takeSheet(args, '--map-sheet'));
  const mapped = Object.keys(maps).length > 0;
  const ctx = context();
  const { short, revision } = ctx;
  const { manifest, resolved, expected } = prepareSheet(ctx, sheet);
  const active = Object.keys(manifest).length > 0;
  const binary = build(ctx, manifest, resolved, expected, mapped);
  const env = { ...process.env };
  delete env.EBBFALL_MAP_OUTPUT;
  if (mapped) {
    env.EBBFALL_MAP_SHEET = JSON.stringify(maps);
    env.EBBFALL_MAP_OUTPUT = join(root, 'target/lab/maps', sha(JSON.stringify([maps, manifest])));
    env.EBBFALL_MAP_REVISION = revision;
  }
  // Match the ordinary CLI's existing commit field in the empty control, even
  // while developing the lab in a worktree with tracked edits.
  env.EBBFALL_PRICE_LABEL = !active && !mapped && git('status', '--porcelain', '--untracked-files=no') ? short + '+dirty' : short;
  const child = spawnSync(binary, args, { stdio: 'inherit', env });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error('lab:', error.message);
    process.exitCode = 2;
  }
}
