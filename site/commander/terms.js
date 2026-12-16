// The account and commander terms: the version a player accepts (wrangler.toml's COMMANDER_TERMS_VERSION says the same; a test
// keeps them equal) and the page that carries it (tools/docs: /docs/terms/commander/, built from
// tools/docs/copy/terms-commander.html). A new version asks every player to accept again (POST /api/commander/terms).
export const TERMS_VERSION = '2026-12-16';
export const TERMS_URL = '/docs/terms/commander/';
/** The privacy notice: a section of the same page, at a stable anchor (the sign-in's [Privacy notice] link). */
export const PRIVACY_URL = TERMS_URL + '#privacy';
