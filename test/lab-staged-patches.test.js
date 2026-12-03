// Check worktree sources, including local edits. --check leaves them untouched.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const kind of ['prices', 'maps']) {
  test(`native lab ${kind} patch applies to the current sim`, () => {
    execFileSync('git', ['apply', '--no-index', '--check', `crates/endfall-lab/${kind}/staged.patch`], { cwd: root, stdio: 'inherit' });
  });
}
