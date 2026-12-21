import { addressKey } from '../relay/limits.js';
import { itchFrame, ownOrigin, validEvent } from '../src/metrics/schema.js';
import { readCapped } from './body.js';

// Stable column positions across kinds. Stats reads the same layout, even when a field is absent.
export const blobs = ['build', 'input', 'device', 'source', 'age', 'days', 'games', 'mode', 'people', 'computers',
  'result', 'minutes', 'kind', 'message', 'via'];
const doubles = ['size', 'seats', 'teams'];

export async function metrics(req, env) {
  const origin = req.headers.get('Origin');
  const allowed = ownOrigin(origin) || itchFrame(origin);
  const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (allowed) Object.assign(headers, {
    'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Credentials': 'true',
  });
  const empty = () => new Response(null, { status: 204, headers });
  if (!allowed || req.method !== 'POST') return empty();
  try {
    const key = addressKey(req.headers.get('CF-Connecting-IP'));
    if (!key || !(await env.METRICS_LIMIT.limit({ key })).success) return empty();
    const raw = await readCapped(req, 2048);
    if (raw !== null) {
      const event = JSON.parse(raw);
      if (validEvent(event)) env.METRICS.writeDataPoint({
        indexes: [event.event], blobs: blobs.map(key => event[key] ?? ''), doubles: doubles.map(key => event[key] ?? 0),
      });
    }
  } catch { /* Malformed input and binding failures have the same empty reply as a counted event. */ }
  return empty();
}
