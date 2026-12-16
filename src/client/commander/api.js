// The commander's account calls (the relay's HTTP side, same origin: /api/commander/...), and where the relay is. On a
// loopback page `?commanderRelay=<origin>` points at a local relay on another loopback origin (a dev server). Pure but
// for `location` and `fetch`, both injectable: no engine, no renderer (OPTIONS loads it from the menu's small graph).

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const PATH = '/api/commander/';

/** The relay's origin: this page's, or `?commanderRelay=` when both it and this page are on loopback. */
export function relayBase(loc = location) {
  const asked = new URLSearchParams(loc.search).get('commanderRelay');
  if (asked && LOOPBACK.test(loc.hostname)) {
    try {
      const u = new URL(asked);
      if (LOOPBACK.test(u.hostname) && (u.protocol === 'http:' || u.protocol === 'https:')) return u.origin;
    } catch { /* not an address: this page's origin */ }
  }
  return loc.origin;
}

/** The game's socket on the relay. */
export const socketUrl = (base) => base.replace(/^http/, 'ws') + PATH + 'ws';

/** `?commanderMock=1`: the in-page mock model, no relay and no sign-in (development and tests). */
export const mockAsked = (loc = location) => new URLSearchParams(loc.search).get('commanderMock') === '1';
/** `?commander=1`: the owner's test stage (the config's `allow: "owner"`): the toggle shows only on a page opened with
 *  it, remembered for the browser session. */
export function ownerAsked(loc = location, session = globalThis.sessionStorage) {
  const asked = new URLSearchParams(loc.search).get('commander') === '1';
  try {
    if (asked) session.setItem('endfall.commanderOwner', '1');
    return asked || session.getItem('endfall.commanderOwner') === '1';
  } catch { return asked; }
}
/** Whether the toggle is offered: always while it is on (so it can be turned off), on a `?commander=1` page, or once
 *  the config was read, is open to all (`allow` "all", or none: a relay from before the owner stage) and is listed
 *  (`listed` not false: until "enable for real", the toggle shows only on a `?commander=1` page). */
export const offered = (config, { on = false, owner = false, mock = false } = {}) =>
  mock || on || owner || (!!config && config.allow !== 'owner' && config.listed !== false);
/** `?commander=debug`: the plan's queue in a small panel (the player never sees it otherwise). */
export const debugAsked = (loc = location) => new URLSearchParams(loc.search).get('commander') === 'debug';

/** The sign-in's body from the sheet's state, or why it cannot go: the 18-and-terms box is required, the updates box
 *  optional (false unless ticked). */
export function signinBody({ credential, adult, updates, terms }) {
  if (adult !== true) return { error: 'Tick the box: you must be 18 or older and agree to the Terms.' };
  if (typeof credential !== 'string' || !credential) return { error: 'Google sign-in did not finish. Try again.' };
  if (terms === undefined || terms === null || terms === '') return { error: 'The commander terms could not be read. Try again later.' };
  return { body: { credential, adult: true, terms, updates: updates === true } };
}

/** Whether the config lets the commander be offered: on (no kill switch) and a Google client id. */
export const available = (config) => !!config && config.enabled === true && typeof config.clientId === 'string' && !!config.clientId;

/** The account calls; each answers `{status, ok, data}` (`data`: the JSON body, null without one; status 0 when the
 *  request itself failed: offline, or no relay). */
export function accountApi(base = relayBase(), f = (...a) => fetch(...a)) {
  const call = async (path, body) => {
    const init = body === undefined ? { credentials: 'include' }
      : { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    let r;
    try { r = await f(base + PATH + path, init); } catch { return { status: 0, ok: false, data: null }; }
    let data = null;
    try { data = await r.json(); } catch { /* no JSON body */ }
    return { status: r.status, ok: r.ok, data };
  };
  return {
    config: () => call('config'),
    me: () => call('me'),
    nonce: () => call('nonce'),
    signin: (body) => call('signin', body),
    terms: (terms) => call('terms', { terms, adult: true }),
    updates: (updates) => call('updates', { updates: !!updates }),
    signout: () => call('signout', {}),
    remove: () => call('delete', {}),
  };
}
