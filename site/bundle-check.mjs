// The fake sign-in never ships in the live site's Worker: the bundle wrangler would upload for ebbfall-site
// (wrangler.toml, `deploy --dry-run`) must hold none of FAKE_SIGNIN_MARKER (site/fake-signin.js), the `fake:`
// credential's prefix or the name `fakeVerify`, and the staging Worker's (wrangler.staging.toml) must hold them all, so
// the check cannot pass by looking in the wrong place. CI's build job runs it, with dist/ built (wrangler checks the
// assets' folder); nothing is published. (The live Worker refusing a fake credential at sign-in is
// test/site-staging.test.js's, on the same modules in Node.)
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

/** The fake sign-in's traces: its marker, its credential's prefix (as a string literal), its function's name. */
const TRACES = [FAKE_SIGNIN_MARKER, "'fake:'", 'fakeVerify'];

/** Which of TRACES the bundle wrangler would upload with `config` holds. */
function tracesIn(config) {
  const out = mkdtempSync(join(tmpdir(), 'ebbfall-bundle-'));
  try {
    execFileSync('npx', ['--yes', WRANGLER, 'deploy', '--dry-run', '--config', config, '--outdir', out], { cwd: SITE, stdio: ['ignore', 'ignore', 'inherit'] });
    const files = texts(out);
    if (!files.some(t => t.includes('CommanderGame'))) throw new Error(`no Worker bundle in wrangler's output for ${config}`);
    return TRACES.filter(m => files.some(t => t.includes(m) || t.includes(m.replaceAll("'", '"'))));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const site = tracesIn('wrangler.toml');
if (site.length) {
  console.error(`site/bundle-check.mjs: the site Worker's bundle holds the fake sign-in (${site.join(', ')}): worker.js must never import site/fake-signin.js`);
  process.exit(1);
}
const staging = tracesIn('wrangler.staging.toml');
if (staging.length !== TRACES.length) {
  console.error(`site/bundle-check.mjs: the staging Worker's bundle lacks ${TRACES.filter(m => !staging.includes(m)).join(', ')}: the check would see nothing`);
  process.exit(1);
}
console.log('site/bundle-check.mjs: the fake sign-in is in the staging Worker\'s bundle only');
