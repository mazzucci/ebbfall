// The account and commander terms: the version a player accepts (wrangler.toml's COMMANDER_TERMS_VERSION says the same; a test
// keeps them equal) and the page that carries it (tools/docs: /docs/terms/commander/, built from
// tools/docs/copy/terms-commander.html). A new version asks every player to accept again (POST /api/commander/terms).
//
// The change policy (Stelian, Dec 16; ARCHITECTURE.md "the terms version"): the version changes, and every player accepts
// again, only for a new category of personal data, a new purpose for using it, a new kind of recipient, or a material
// change to players' rights or to what the service is, as the PM or Stelian decides. A new field within a category, a
// provider of the same kind, new limits or clearer wording go on the privacy page only (About's privacy section, its
// "Last updated" date moved), with no new acceptance. Never bump it as a side effect of other work.
export const TERMS_VERSION = '2026-12-16-3'; // (v3: the terms by category, providers named on the privacy page only)
export const TERMS_URL = '/docs/terms/commander/';
/** The privacy notice: About's privacy section, at its stable anchor (the sign-in's [Privacy notice] link). */
export const PRIVACY_URL = '/docs/about/#privacy';
