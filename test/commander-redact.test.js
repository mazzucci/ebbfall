// The commander's one redaction policy (site/commander/scrub.js `redact`), end to end: synthetic personal data and
// credentials pushed through the trace serializer itself (trace.js, every kind of row it sends to Braintrust, read off
// a fake Braintrust's request bodies), the operational log's cleaner (log.js) and the voice's error lines (voice.js)
// come out with none of it left, while names (the terms cover them) and game talk stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tracer, BRAINTRUST_API } from '../site/commander/trace.js';
import { settings } from '../site/commander/config.js';
import { redact, scrub, gameRecord } from '../site/commander/scrub.js';
import { clean } from '../site/commander/log.js';
import { diagnose } from '../site/commander/voice.js';

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

/** Synthetic secrets: each as written, and the fragments of it that must not survive. */
const SECRETS = [
  ['ada.l+rts@example.co.uk', ['ada.l+rts', 'example.co.uk']],
  ['grace at example dot com', ['grace at example']],
  ['+1 (617) 555-0142', ['555-0142', '0142']],
  ['06 12 34 56 78', ['34 56 78']],
  ['203.0.113.42', ['203.0.113', '113.42']],
  ['198.51.100.7', ['198.51.100']],
  ['2001:db8:85a3::8a2e:370:7334', ['85a3', '8a2e:370']],
  ['fe80::1', ['fe80']],
  ['::ffff:192.0.2.1', ['ffff', '192.0.2']],
  ['2001:0db8:0000:0000:0000:ff00:0042:8329', ['0db8', 'ff00:0042']],
  ['Bearer abc.DEF-123_xyz', ['abc.DEF-123_xyz']],
  ['authorization: bearer t0k3nV4lue', ['t0k3nV4lue']],
  ['Basic dXNlcjpwYXNzd29yZDEyMw==', ['dXNlcjpwYXNzd29yZDEyMw']],
  ['sk-proj-AbC123dEf456GhI789', ['AbC123dEf456', 'sk-proj']],
  ['sk-ant-api03-Zq7wErTy', ['Zq7wErTy']],
  ['sk-proj-****abcd', ['****', 'abcd']],
  ['bt-1a2b3c4d5e', ['1a2b3c4d5e']],
  ['api_key=QWERTY12345', ['QWERTY12345']],
  ['password: hunter2', ['hunter2']],
  ['ghp_' + 'aB3'.repeat(12), ['aB3aB3aB3']],
  ['AKIAIOSFODNN7EXAMPLE', ['IOSFODNN7']],
  [JWT, ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c', 'eyJzdWIi']],
  ['Zx9Qp2Lm7Rt4Vb8Nc1Kd5Hs3Jf6Gw0Ya', ['Zx9Qp2Lm7Rt4']],
  ['https://bob:s3cr3t!@10.0.0.1/', ['s3cr3t', 'bob:']],
  ['https://user:p!ss@host.example/x', ['p!ss']],
  ['Authorization: Basic YTpi', ['YTpi']],
  ['authorization: basic dXNlcjpwYXNzd29yZA==', ['dXNlcjpwYXNzd29yZA']],
  ['{"api_key": "abcd1234efgh"}', ['abcd1234efgh']],
  ['{"apiKey":"hunter3"}', ['hunter3']],
  ['refresh_token=rT0k3n99 secret_key=sK99zz private_key=pK77yy', ['rT0k3n99', 'sK99zz', 'pK77yy']],
  ['password: "correct horse battery"', ['correct', 'horse battery']],
  ['ip:2001:db8::1 remote:fe80::1 ip.2001:db8::2', ['db8::1', 'fe80', 'db8::2']],
  ['ek_68a1b2c3d4e5f6', ['68a1b2c3d4e5f6']],
];
/** What stays: a name (the terms cover names in free text) and game talk. */
const KEPT = ['Ada Lovelace', 'build a barracks at 40,60', 'attack at 3:42', 'regroup at 3:42:10', 'train 12 knights',
  'hold [42, 117] r 10', 'waves of 20 at 8:30, cap 60', 'game 2026-12-15'];
const text = (i) => `note ${i}: ${SECRETS[i][0]} then`;
const all = SECRETS.map(([s]) => s).join(' and ');

function assertClean(out, where) {
  for (const [s, parts] of SECRETS) for (const p of [s, ...parts]) assert.ok(!out.includes(p), `${where}: "${p}" (of "${s}") left in ${out.slice(0, 400)}`);
}

/** A Braintrust that records every request body. */
function fakeBraintrust() {
  const bodies = [];
  const fetch = async (url, init) => {
    bodies.push(init.body);
    if (url === BRAINTRUST_API + '/project') return Response.json({ id: 'proj-1' });
    return Response.json({ row_ids: [] });
  };
  return { fetch, bodies };
}

test('redact: each synthetic secret out on its own and all together; names and game talk kept', () => {
  SECRETS.forEach((_, i) => assertClean(redact(text(i)), `alone ${i}`));
  assertClean(redact(all), 'together');
  for (const keep of KEPT) assert.equal(redact(keep), keep);
  assert.equal(redact('from 2001:db8::1 and 10.0.0.1 with Bearer x.y'), 'from [ip] and [ip] with Bearer [key]');
  assert.equal(redact('hash a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6 ok'), 'hash a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6 ok', 'a hex id is no opaque key');
  // what is no credential and stays: words that start like a prefix, the bearer of news, versions, a provider's request
  // and call ids, a model's id
  for (const keep of ['the bt-tower and pk-fire', 'the bearer of bad news', 'wrangler v1.64.1.2', 'req_9aB7cD5eF3gH1iJ0kL2mN4oP6qR8sT',
    'call_9aB7cD5eF3gH1iJ0kL2mN4oP6qR8sTu', 'gpt-6.3-astra-preview-9aB7cD5eF3gH1iJ0kL2mN4oP6q'])
    assert.equal(redact(keep), keep);
  // the game's own scrub is unchanged: emails and phones only
  assert.equal(scrub('pay sk-proj-AbC123'), 'pay sk-proj-AbC123');
});

test('redact stays linear on long input', () => {
  const long = 'a'.repeat(50_000), t = Date.now();
  redact(long + ' ' + 'a1-'.repeat(20_000) + ' ' + '1:'.repeat(20_000) + ' ' + '1.'.repeat(20_000) + ' eyJ' + 'x'.repeat(20_000));
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
});

test('the trace serializer sends Braintrust none of it, in any row: turns, voice, results, closes', async () => {
  const bt = fakeBraintrust();
  const tr = tracer(settings({ COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'bt-trace-key', BRAINTRUST_PROJECT: 'p' }), { fetch: bt.fetch });
  const root = tr.game({ game: 'g1', people: 'kingdom', level: 'easy', map: 8, size: 128 });
  const span = tr.turn(root, { game: 'g1', ns: [1], why: 'typed', text: `0:30 the player said: ${all}`,
    typed: SECRETS.map((_, i) => text(i)), lines: [{ say: all }, { id: 1, train: 'Villager', n: 4 }],
    bad: [all], error: all, usage: null, usd: 0, model: 'm', start: 0, end: 1 });
  tr.results(root, span, [{ line: JSON.stringify({ say: all }), ok: false, reason: all }]);
  const call = tr.voiceCall(root, { game: 'g1', model: 'v' });
  tr.voiceEvent(root, call, { game: 'g1', kind: 'heard', text: all, usd: 0, usage: null, at: 1 });
  tr.voiceEvent(root, call, { game: 'g1', kind: 'reply', text: all, usd: 0, usage: null, at: 2 });
  tr.voiceEnd(root, call, { why: all, usd: 0, end: 3 });
  tr.closed(root, { game: 'g1', code: 1006, reason: all, side: 'client', ageS: 5, turns: 1 });
  await tr.flush();
  const rows = bt.bodies.slice(1).flatMap(b => JSON.parse(b).events);
  assert.equal(rows.length, 8, 'every row sent');
  const sent = bt.bodies.join('\n');
  assertClean(sent, 'trace');
  for (const k of ['[email]', '[phone]', '[ip]', '[key]', '[token]']) assert.ok(sent.includes(k), `${k} marks what was taken`);
  // a name and game talk go as they are
  const bt2 = fakeBraintrust();
  const tr2 = tracer(settings({ COMMANDER_TRACE: 'on', BRAINTRUST_API_KEY: 'k', BRAINTRUST_PROJECT: 'p-kept' }), { fetch: bt2.fetch });
  tr2.voiceEvent('r', 'c', { game: 'g', kind: 'heard', text: KEPT.join('; '), usd: 0, usage: null, at: 1 });
  await tr2.flush();
  assert.equal(JSON.parse(bt2.bodies[1]).events[0].input.transcript, KEPT.join('; '));
});

test('the operational log and the voice\'s error lines: the same policy', () => {
  assertClean(clean(all, 5000), 'log');
  const lines = [], error = console.error;
  console.error = (l) => lines.push(l);
  try { diagnose('call', { status: 400, code: all, type: 'x', message: all }); } finally { console.error = error; }
  assertClean(lines.join('\n'), 'voice diagnose');
  assertClean(JSON.stringify(gameRecord({ game: 'g', setup: { people: 'kingdom', level: 'easy', map: 8, size: 128 },
    turns: [{ n: 1, at: '0:00', why: 'typed', typed: [all], said: [{ text: all }], lines: [all], reply: [all] }], result: 'won' })), 'game record');
});
