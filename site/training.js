import { addressKey } from '../relay/limits.js';
import { deviceHash, hex, isHash } from '../src/training/key.js';
import { readCapped } from './body.js';
import { validRecord } from './training-schema.js';

const answer = status => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

async function allowed(env, hash) {
  return (await env.TRAINING.get('allow:' + hash)) !== null;
}

async function reserve(env, action, hash) {
  const ns = env.TRAINING_BUDGET;
  const id = ns.idFromName(action === 'game' ? hash : 'pending');
  const res = await ns.get(id).fetch(new Request('https://budget/' + action, {
    method: 'POST', headers: { 'X-Device': hash },
  }));
  return res.ok && await res.json();
}

async function enroll(req, env) {
  if (req.method !== 'POST' || req.headers.get('Origin') !== new URL(req.url).origin) return answer(403);
  const key = addressKey(req.headers.get('CF-Connecting-IP')) || 'unknown';
  if (!(await env.TRAINING_ENROLL_LIMIT.limit({ key })).success) return answer(429);
  let hash;
  try {
    const raw = await readCapped(req, 128);
    if (raw === null) return answer(413);
    const body = JSON.parse(raw);
    if (!isHash(body?.hash) || Object.keys(body).length !== 1) return answer(403);
    hash = body.hash;
  } catch { return answer(403); }
  if (await allowed(env, hash)) return answer(204);
  const expiration = await reserve(env, 'pending', hash);
  if (!expiration) return answer(429);
  await env.TRAINING.put('pending:' + hash, '', { expiration });
  return answer(204);
}

async function storeGame(req, env) {
  const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.get('Authorization') || '');
  if (req.method !== 'POST' || !bearer) return answer(403);
  const hash = await deviceHash(bearer[1]);
  if (!await allowed(env, hash)) return answer(403);

  let record;
  try {
    const bytes = await readCapped(req, 2 * 1024 * 1024, { binary: true });
    if (!bytes) return answer(413);
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    // KV values are limited to 25 MiB. Bound inflation even for an authenticated sender.
    const json = await readCapped(new Response(stream), 25 * 1024 * 1024);
    if (json === null) return answer(413);
    record = JSON.parse(json);
    if (!validRecord(record)) return answer(403);
  } catch { return answer(403); }
  if (!await reserve(env, 'game', hash)) return answer(429);
  const { build, result, ticks } = record;
  const suffix = hex(crypto.getRandomValues(new Uint8Array(3)));
  await env.TRAINING.put('game:' + new Date().toISOString() + ':' + suffix, JSON.stringify(record), {
    expirationTtl: 90 * 86400, metadata: { device: hash.slice(0, 8), build, result, minutes: Math.round(ticks / 1800) },
  });
  return answer(204);
}

export async function training(req, env, path) {
  try {
    return path === '/api/training/enroll' ? await enroll(req, env) : await storeGame(req, env);
  } catch {
    // A busy or unavailable binding leaves the device's copy queued for another load.
    return answer(429);
  }
}
