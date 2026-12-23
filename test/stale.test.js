import test from 'node:test';
import assert from 'node:assert/strict';
import { pageBuild, reloadIfStale, RELOADED } from '../src/client/stale.js';

const A = 'a7aaca725fb931cdd08c95bc114afc7c6109fa43', B = '329c05490000000000000000000000000000beef';
const html = (build) => `<!doctype html><head><meta charset="utf-8">\n  <meta name="build" content="${build}">\n  </head><body></body>`;

/** A page of build `mine` whose host now serves `live` (a string: its page; an Error: the fetch fails). */
function page(mine, live, { hidden = false, session = new Map(), status = 200, leave = null } = {}) {
  const asked = [], went = [], on = {};
  const w = {
    addEventListener: (type, fn) => { on[type] = fn; },
    document: { baseURI: 'https://ebbfall.com/?seed=4', visibilityState: hidden ? 'hidden' : 'visible',
      querySelector: (q) => (q === 'meta[name="build"]' && mine ? { getAttribute: () => mine } : null) },
    fetch: async (url, init) => { asked.push([url, init.cache]); if (live instanceof Error) throw live; if (leave) on[leave]?.(); return { ok: status === 200, text: async () => html(live) }; },
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v) },
    location: { replace: (u) => went.push(u) },
  };
  return { w, asked, went, session };
}

test("a page's build: the one its HTML names, a commit's hash only", () => {
  assert.equal(pageBuild(html(A)), A);
  assert.equal(pageBuild(html('dev')), null);
  assert.equal(pageBuild('<p>no page</p>'), null);
});

test('a failed load reloads into a newer build once per build, and never for the same build, a dev build or no answer', async () => {
  const p = page(A, B);
  assert.equal(await reloadIfStale(p.w, () => 'https://ebbfall.com/r/BCDFGH'), true);
  assert.deepEqual(p.asked, [['https://ebbfall.com/', 'no-store']], "the page's own address, past the HTTP cache");
  assert.deepEqual(p.went, ['https://ebbfall.com/r/BCDFGH'], 'where the page was (a room, a challenge)');
  assert.equal(p.session.get(RELOADED), B);

  const again = page(A, B, { session: p.session });
  assert.equal(await reloadIfStale(again.w, () => 'x'), false, 'reloaded into B already, and still failing: no loop');
  assert.deepEqual(again.went, []);
  const C = '1111111111111111111111111111111111111111';
  const newer = page(A, C, { session: p.session });
  assert.equal(await reloadIfStale(newer.w, () => 'y'), true, 'a newer deploy since: once more');
  assert.equal(p.session.get(RELOADED), `${B}.${C}`);
  assert.equal(await reloadIfStale(page(C, B, { session: p.session }).w, () => 'y'), false, 'two builds in turn (a deploy spreading): no loop');

  for (const [why, q] of [['the same build: not stale (a network failure)', page(A, A)], ['a dev build', page('dev', B)],
    ['no build', page(null, B)], ['offline', page(A, new TypeError('Failed to fetch'))], ['an error page', page(A, B, { status: 503 })],
    ['a page being left', page(A, B, { hidden: true })], ['a tap on RELOAD meanwhile', page(A, B, { leave: 'beforeunload' })],
    ['a link followed meanwhile', page(A, B, { leave: 'pagehide' })]]) {
    assert.equal(await reloadIfStale(q.w, () => 'z'), false, why);
    assert.deepEqual(q.went, [], why);
  }
  const nosession = page(A, B);
  nosession.w.sessionStorage = { getItem() { throw new Error('denied'); } };
  assert.equal(await reloadIfStale(nosession.w, () => 'z'), false, 'no session storage: no guard, so no reload');
});
