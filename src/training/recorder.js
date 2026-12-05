import { deviceContext } from '../metrics/context.js';
import { currentKey } from './key.js';
import { buildRecord, gzip } from './record.js';
import { trainingQueue } from './queue.js';

export function recordingMode(w) {
  if (new URLSearchParams(w.location.search).has('bench')) return null;
  if (!w.navigator.webdriver) return 'play';
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(w.location.hostname);
  return loopback && w.__ebbfallTestTraining === true ? 'test' : null;
}

const queue = () => trainingQueue(localStorage, fetch, navigator.locks);

export async function recordFinished(game, result, map) {
  try {
    const key = currentKey();
    if (!key) return;
    const mode = recordingMode(window);
    if (!mode) return;
    const build = typeof __COMMIT__ === 'string' ? __COMMIT__ : 'dev';
    const record = buildRecord(game, result, { ...deviceContext(window), map, build }, mode === 'test');
    if (record) await queue().submit(key, await gzip(record));
  } catch { /* Storage or compression may be unavailable. The end card still works. */ }
}

export async function retryTraining() {
  try {
    const key = currentKey();
    if (key && recordingMode(window)) await queue().retry(key);
  } catch { /* Storage is optional in private browsing. */ }
}
