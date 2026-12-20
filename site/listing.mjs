// The commander's listing switch (wrangler.toml [vars] COMMANDER_LISTED, which the Worker reads as config `listed`), read
// where the site is built, so the docs pages that go public with the commander follow it: while it is off they are
// kept out of search, out of /sitemap.xml and /llms.txt (tools/docs/build.mjs, at `npm run build`) and sent with
// X-Robots-Tag: noindex (dist/_headers: site/build.mjs, at deploy, through cache.js `headersFile`). Listing the
// commander brings them back with no other edit. Node only (it reads a file): the Worker reads its own env.
import { readFileSync } from 'node:fs';
import { on } from './commander/config.js';
import { TERMS_URL } from './commander/terms.js';

/** The docs pages of the commander: its guide and its account terms. */
export const COMMANDER_DOCS = ['/docs/lieutenant/', TERMS_URL];

/** Whether `toml` (a wrangler.toml's text) lists the commander: its [vars] COMMANDER_LISTED, read as the Worker reads
 *  it (config.js `on`: "on", unset or "off" is off). */
export function listedIn(toml) {
  const at = toml.search(/^\[vars\]\s*$/m);
  if (at < 0) return false;
  const vars = toml.slice(at).replace(/^\[vars\]\s*$/m, '').split(/^\[/m)[0];
  return on(vars.match(/^COMMANDER_LISTED\s*=\s*"([^"]*)"/m)?.[1]);
}

/** Whether the live site's wrangler.toml lists the commander now. */
export const commanderListed = () => listedIn(readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8'));

/** The pages kept out of search while the commander is unlisted (none once it is listed). */
export const unlistedDocs = (listed = commanderListed()) => (listed ? [] : [...COMMANDER_DOCS]);
