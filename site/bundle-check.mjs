// The fake sign-in never ships in the live site's Worker: the bundle wrangler would upload for ebbfall-site
// (wrangler.toml, `deploy --dry-run`) must not hold FAKE_SIGNIN_MARKER (site/fake-signin.js), and the staging Worker's
// (wrangler.staging.toml) must, so the check cannot pass by looking in the wrong place. CI's build job runs it, with
// dist/ built (wrangler checks the assets' folder); nothing is published.
//
//   node site/bundle-check.mjs        (WRANGLER: the pinned wrangler, as CI's deploy)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_SIGNIN_MARKER } from './fake-signin.js';

const SITE = fileURLToPath(new URL('.', import.meta.url));
const WRANGLER = process.env.WRANGLER || 'wrangler@4.156.0';

/** Every file under `dir`, read as text. */
function texts(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? texts(p) : [readFileSync(p, 'utf8')];
  });
}

/** Whether the bundle wrangler would upload with `config` holds the marker. */
function bundleHasMarker(config) {
  const out = mkdtempSync(join(tmpdir(), 'ebbfall-bundle-'));
  try {
    execFileSync('npx', ['--yes', WRANGLER, 'deploy', '--dry-run', '--config', config, '--outdir', out], { cwd: SITE, stdio: ['ignore', 'ignore', 'inherit'] });
    const files = texts(out);
    if (!files.some(t => t.includes('CommanderGame'))) throw new Error(`no Worker bundle in wrangler's output for ${config}`);
    return files.some(t => t.includes(FAKE_SIGNIN_MARKER));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (bundleHasMarker('wrangler.toml')) {
  console.error('site/bundle-check.mjs: the site Worker\'s bundle holds the fake sign-in (site/fake-signin.js): worker.js must never import it');
  process.exit(1);
}
if (!bundleHasMarker('wrangler.staging.toml')) {
  console.error('site/bundle-check.mjs: the staging Worker\'s bundle has no fake sign-in marker: the check would see nothing');
  process.exit(1);
}
console.log('site/bundle-check.mjs: the fake sign-in is in the staging Worker\'s bundle only');
