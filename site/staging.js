// Ebbfall's staging Worker, ebbfall-staging at https://staging.ebbfall.com/ (wrangler.staging.toml; ARCHITECTURE.md
// "Staging"): the site's own Worker (worker.js) and the built game, for testing the commander on Cloudflare's runtime
// (its Durable Objects, its sockets, real model calls under its own cap) before the live site. Linked from nowhere.
// Behind Cloudflare Access (the owner's account, and a service token for agents), and checked again here on every
// request, pages included (run_worker_first = true): without a valid Access token (access.js; ACCESS_TEAM_DOMAIN and
// ACCESS_AUD set), 403. Then as the site: the files from the assets binding with the site's headers (cache.js; set
// here, as _headers rules are the directly served files'), the rest by worker.js, with one difference: the commander's
// sign-in also takes the fake credential (fake-signin.js) beside Google's, so an agent signs in without a Google
// account (tools/staging-signin.mjs). Feedback, training uploads and game counts are the live site's only: not found.
import site from './worker.js';
import { workerDeps, PREFIX as COMMANDER_PATH } from './commander/routes.js';
import { fakeVerify, isFake } from './fake-signin.js';
import { accessAllowed } from './access.js';
import { SECURITY, CSP_REPORT, cacheControl } from './cache.js';
import { MEDIA_PATH } from './media.js';
import { FEEDBACK_PATH } from './feedback.js';

export { CommanderPlayer, CommanderBudget, CommanderGame } from './worker.js';

const text = (status, body) => new Response(body, { status, headers: { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** The live site's alone (their bindings are not staging's): not found here. */
const closed = (path) => path === '/m' || path === FEEDBACK_PATH || path.startsWith('/api/training/');
/** What the site's Worker answers before any file. */
const workerFirst = (path) => path.startsWith(COMMANDER_PATH) || path.startsWith(MEDIA_PATH) || path === CSP_REPORT;

/**
 * The site's commander objects, with a sign-in that takes the fake credential too (Google's for any other), and the
 * config naming what is deployed here (`staging`: the branch or commit and its short SHA, STAGING_REF from the Staging
 * workflow's deploy; none when deployed by hand).
 */
function stagingDeps(env) {
  const deps = workerDeps(env);
  const ref = typeof env.STAGING_REF === 'string' && env.STAGING_REF ? { staging: env.STAGING_REF } : {};
  return { ...deps, verify: (token) => (isFake(token) ? fakeVerify(token) : deps.verify(token)), extraConfig: { ...(deps.extraConfig || {}), ...ref } };
}

/** A file from the assets, with the headers _headers gives it on the live site (SECURITY, and its Cache-Control). */
function withSiteHeaders(res, path) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
  const cache = res.status === 200 && cacheControl(path);
  if (cache) out.headers.set('Cache-Control', cache);
  return out;
}

export default {
  async fetch(req, env, ctx) {
    env = env || {};
    if (!(await accessAllowed(req, env))) return text(403, 'Forbidden\n');
    const path = new URL(req.url).pathname;
    if (closed(path)) return text(404, 'Not found\n');
    if (!workerFirst(path) && env.ASSETS) {
      const file = await env.ASSETS.fetch(req);
      if (file.status !== 404) return withSiteHeaders(file, path);
    }
    return site.fetch(req, env, ctx, stagingDeps);
  },
};
