// A browser without WebAssembly can still show the menu and report a failed game load.
export const failureKind = (error, fallback) => typeof globalThis.WebAssembly?.RuntimeError === 'function'
  && error instanceof WebAssembly.RuntimeError ? 'wasm' : fallback;

// Boot installs these before starting the renderer and WASM so a failed game load is counted too.
export function listen(w, counts) {
  function failure(error, message) {
    counts.error(failureKind(error, 'js'), error?.message ?? message);
  }
  w.addEventListener('error', e => {
    if (e.target !== w && e.target?.tagName) counts.error('load', '');
    else failure(e.error, e.message);
  }, true);
  w.addEventListener('unhandledrejection', e => failure(e.reason, ''));
  w.addEventListener('webglcontextlost', () => counts.error('webgl', 'WebGL context lost'), true);
  w.document.addEventListener('visibilitychange', () => { if (w.document.hidden) counts.hide(); });
  w.addEventListener('pagehide', () => counts.hide());
}
