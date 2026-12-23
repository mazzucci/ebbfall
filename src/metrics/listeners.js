// A browser without WebAssembly can still show the menu and report a failed game load.
export const failureKind = (error, fallback) => typeof globalThis.WebAssembly?.RuntimeError === 'function'
  && error instanceof WebAssembly.RuntimeError ? 'wasm' : fallback;

/** A file of the page that failed to load (an element's error event): fixed words by its kind (schema.js
 *  `elementFailures`), or null for another site's file. Those are not the game's: Cloudflare's analytics beacon, which ad
 *  and tracker blockers and some crawlers stop and which an offline start cannot fetch, or the sign-in's script. */
export function elementFailure(el, origin) {
  const url = [el.currentSrc, el.src, el.href].find(u => typeof u === 'string' && u);
  try { if (url && new URL(url, origin).origin !== origin) return null; } catch { return null; }
  const tag = String(el.tagName).toUpperCase(), rel = String(el.rel || '').toLowerCase();
  if (tag === 'SCRIPT') return 'Failed to load script';
  if (tag === 'LINK') return rel === 'modulepreload' ? 'Failed to load module preload' : rel === 'stylesheet' ? 'Failed to load stylesheet' : 'Failed to load element';
  if (tag === 'IMG') return 'Failed to load image';
  return ['VIDEO', 'AUDIO', 'SOURCE', 'TRACK'].includes(tag) ? 'Failed to load media' : 'Failed to load element';
}

// Boot installs these before starting the renderer and WASM so a failed game load is counted too.
export function listen(w, counts) {
  function failure(error, message) {
    counts.error(failureKind(error, 'js'), error?.message ?? message);
  }
  w.addEventListener('error', e => {
    if (e.target !== w && e.target?.tagName) {
      const message = elementFailure(e.target, w.location.origin);
      if (message) counts.error('load', message);
    } else failure(e.error, e.message);
  }, true);
  // A person's first press or key (counters.js `touch`): what the page counted before it is sent then, never before.
  // (the browser's own input only: a page's script that dispatches one is no person)
  for (const type of ['pointerdown', 'touchstart', 'keydown']) w.addEventListener(type, (e) => { if (e.isTrusted !== false) counts.touch(); }, { capture: true, passive: true });
  w.addEventListener('unhandledrejection', e => failure(e.reason, ''));
  w.addEventListener('webglcontextlost', () => counts.error('webgl', 'WebGL context lost'), true);
  w.document.addEventListener('visibilitychange', () => { if (w.document.hidden) counts.hide(); });
  w.addEventListener('pagehide', () => counts.hide());
}
