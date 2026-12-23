// A page left open across a deploy: its game's files (assets/, named by their content) are gone from the host, which
// keeps only the build it serves, so the game cannot load (src/boot.js). Once a load has failed, the page asks the host
// for its page again: when that names another build (its <meta name="build">), the page is stale and reloads into the
// new build, once per build in this tab (sessionStorage: every build it reloaded into, so a host that keeps failing, or
// answers with two builds in turn while a deploy spreads, never loops). The same build, or no answer (offline, a
// blocked request), or a page being left meanwhile (a tap on RELOAD, a link): nothing; RELOAD as before. Under
// the service worker the page's own copy answers (tools/offline/sw.js): its stored build never reloads itself.

/** The build a page's HTML names (vite.config.js writes it), or null. */
export const pageBuild = (html) => /<meta name="build" content="([0-9a-f]{7,40})"/.exec(String(html))?.[1] ?? null;

/** The tab's note of the builds it reloaded into after a failed load ('.'-joined, the last few). */
export const RELOADED = 'endfall.staleReload';
const KEPT = 6;

/**
 * After the game failed to load: reload into the host's newer build (`to()`: where to land) if it serves one and this
 * tab has not reloaded into it already. Resolves true when it reloads.
 */
export async function reloadIfStale(w, to) {
  const mine = w.document.querySelector('meta[name="build"]')?.getAttribute('content');
  if (!/^[0-9a-f]{7,40}$/.test(mine ?? '') || w.document.visibilityState === 'hidden') return false; // (a dev build: "dev"; a page being left: stay)
  let leaving = false;
  const leave = () => { leaving = true; };
  w.addEventListener('beforeunload', leave); w.addEventListener('pagehide', leave);
  let live;
  try {
    const res = await w.fetch(new URL('./', w.document.baseURI).href, { cache: 'no-store', credentials: 'same-origin' });
    live = res.ok ? pageBuild(await res.text()) : null;
  } catch { return false; }
  if (!live || live === mine || leaving || w.document.visibilityState === 'hidden') return false;
  try {
    const tried = (w.sessionStorage.getItem(RELOADED) || '').split('.').filter(Boolean);
    if (tried.includes(live)) return false;
    w.sessionStorage.setItem(RELOADED, [...tried, live].slice(-KEPT).join('.'));
  } catch { return false; } // (no session storage: no guard, so no reload)
  w.location.replace(to());
  return true;
}
