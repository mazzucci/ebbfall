// Entry point for the native CLI's --prices flag. Only Cargo inputs from the
// pinned git tree and the lab's experiment generator enter a staged build.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expectedData, overrideLookup, resolveSheet } from './price-sheet.mjs';

const lab = dirname(fileURLToPath(import.meta.url));
const root = resolve(lab, '../..');
const sha = input => createHash('sha256').update(input).digest('hex');
const read = path => readFileSync(path, 'utf8');
const capture = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] };
const git = (...args) => execFileSync('git', args, { cwd: root, ...capture }).trim();
const executable = process.platform === 'win32' ? 'endfall-lab.exe' : 'endfall-lab';

function patchDefinitions(stage, resolved) {
  const dir = join(stage, 'crates/endfall-sim/src/data');
  for (const [group, kinds] of Object.entries(resolved)) {
    const file = join(dir, group === 'upgrades' ? 'upgrades.rs' : 'mod.rs');
    let source = read(file);
    // Each generated arm must still return its definition from the original lookup.
    const lookup = group === 'upgrades'
      ? `pub fn def(self) -> &'static UpgradeDef {
        match self {`
      : `pub fn def(self) -> &'static $Def {
                match self {
                    $($Kind::$V => &$D),*
                }
            }`;
    if (!source.includes(lookup)) throw new Error(`price patch no longer applies cleanly: ${group} def`);
    for (const [key, changes] of Object.entries(kinds)) {
      source = overrideLookup(source, group, key, changes);
    }
    writeFileSync(file, source);
  }
}

function build(ctx, manifest, resolved, expected) {
  const hash = sha(JSON.stringify(manifest));
  const directory = join(ctx.cache, hash);
  const binary = join(directory, executable);
  if (existsSync(binary)) return binary;

  // Separate source and Cargo target per builder. Publish a complete directory
  // in one rename, including when two invocations miss the same cache entry.
  const stage = mkdtempSync(join(ctx.cache, 'build-'));
  try {
    const archive = join(stage, 'workspace.tar');
    execFileSync('git', ['archive', '-o', archive, ctx.revision, 'Cargo.toml', 'Cargo.lock',
      'rust-toolchain.toml', 'crates/endfall-sim', 'crates/endfall-lab'], { cwd: root, stdio: 'inherit' });
    execFileSync('tar', ['-xf', archive, '-C', stage], { stdio: 'inherit' });
    patchDefinitions(stage, resolved);

    const src = join(stage, 'crates/endfall-lab/src');
    // Apply only to the extracted files. The real worktree surrounds target/.
    execFileSync('git', ['apply', '--no-index', join(lab, 'prices/staged.patch')], {
      cwd: stage, stdio: 'inherit', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(stage) },
    });
    copyFileSync(join(lab, 'prices/portal_check.rs'), join(src, 'portal_check.rs'));
    const active = Object.keys(manifest).length > 0;
    const metadata = active ? { revision: ctx.revision, manifest, resolved } : null;
    writeFileSync(join(src, 'prices.json'), JSON.stringify(metadata));
    const out = join(root, 'target/lab');
    const target = join(stage, 'target');
    const cargoEnv = {
      ...process.env,
      EBBFALL_PRICE_COMMIT: ctx.short,
      EBBFALL_PRICE_OUTPUT: active ? join(out, 'prices', hash) : out,
    };
    // Use the pinned toolchain's native host even with a cross-target Cargo configuration.
    const host = execFileSync('rustc', ['--print', 'host-tuple'], { cwd: stage, ...capture }).trim();
    execFileSync('cargo', ['build', '--locked', '--release', '-p', 'endfall-lab', '--bin', 'endfall-lab',
      '--target', host, '--target-dir', target], { cwd: stage, stdio: 'inherit', env: cargoEnv });

    const ready = join(stage, 'ready');
    mkdirSync(ready);
    const built = join(ready, executable);
    copyFileSync(join(target, host, 'release', executable), built);
    if (expected) deepStrictEqual(catalog(built), expected);
    try {
      renameSync(ready, directory);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code) || !existsSync(binary)) throw error;
    }
    return binary;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function catalog(binary) {
  return JSON.parse(execFileSync(binary, ['--lab-price-data'], capture));
}

function run(args) {
  const at = args.indexOf('--prices');
  if (at < 0 || at !== args.lastIndexOf('--prices') || !args[at + 1] || args[at + 1].startsWith('--')) {
    throw new Error('expected one --prices FILE');
  }
  const [, path] = args.splice(at, 2);
  const sheet = JSON.parse(read(path));
  const revision = git('rev-parse', 'HEAD');
  const short = git('rev-parse', '--short', revision);
  const generator = ['experiment.mjs', 'price-sheet.mjs', 'prices/staged.patch', 'prices/portal_check.rs']
    .map(file => sha(readFileSync(join(lab, file)))).join('');
  const cache = join(root, 'target/lab/builds', revision, sha(generator + process.platform + process.arch));
  mkdirSync(cache, { recursive: true });
  const ctx = { revision, short, cache };
  const base = build(ctx, {}, {}, null);
  const data = catalog(base);
  const { manifest, resolved } = resolveSheet(sheet, data);
  const active = Object.keys(manifest).length > 0;
  const binary = active ? build(ctx, manifest, resolved, expectedData(data, resolved)) : base;
  const env = { ...process.env };
  // Match the ordinary CLI's existing commit field in the empty control, even
  // while developing the lab in a worktree with tracked edits.
  env.EBBFALL_PRICE_LABEL = !active && git('status', '--porcelain', '--untracked-files=no') ? short + '+dirty' : short;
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
