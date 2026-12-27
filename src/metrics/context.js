import { SITE } from '../net/roomcode.js';
import { assistant, itchFrame, ownOrigin, validSource } from './schema.js';

export function endpoint(w, store) {
  if (store.get('dev') !== null || new URLSearchParams(w.location.search).has('bench')) return null;
  // Only an injected webdriver script on loopback can exercise the real beacon in CI.
  if (w.navigator.webdriver) {
    return w.__ebbfallTestCounters === true && ['127.0.0.1', 'localhost', '[::1]'].includes(w.location.hostname) ? '/m' : null;
  }
  if (ownOrigin(w.location.origin)) return '/m';
  return itchFrame(w.location.origin) ? SITE + '/m' : null;
}

function itchParent(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'itch.io' || url.hostname.endsWith('.itch.io') || itchFrame(url.origin));
  } catch { return false; }
}

function referrerHost(value) { try { return new URL(value).hostname; } catch { return ''; } }

export function deviceContext(w) {
  const short = Math.min(w.screen.width, w.screen.height);
  const long = Math.max(w.screen.width, w.screen.height);
  return { input: w.matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse',
    device: short < 600 ? 'phone' : short / long >= 0.64 && long <= 1366 ? 'tablet' : 'desktop' };
}

export function context(w) {
  const q = new URLSearchParams(w.location.search);
  const framed = w.top !== w && [w.document.referrer, ...Array.from(w.location.ancestorOrigins || [])].some(itchParent);
  return { build: typeof __COMMIT__ === 'string' ? __COMMIT__.slice(0, 7) : 'dev', ...deviceContext(w),
    source: framed ? 'itch' : assistant(q.get('utm_source')) || assistant(referrerHost(w.document.referrer)) || [q.get('utm_source'), q.get('from')].find(validSource) || 'direct' };
}
